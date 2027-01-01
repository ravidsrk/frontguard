/**
 * Tests for the bail-out when the base URL is unreachable or a browser is missing.
 *
 * Regression: when discovery failed with ECONNREFUSED we previously fell back
 * to `/` and proceeded to render, producing one identical ECONNREFUSED per
 * viewport (`× viewports + 1`). Frontguard now detects connection failures at
 * discovery time and throws a single `UnreachableBaseUrlError` instead. With
 * routes listed in the config, discovery opens nothing, so the first captures
 * detect it.
 */
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { createServer as createHttpServer } from 'node:http';
import { createServer, type AddressInfo } from 'node:net';
import { chromium, firefox } from 'playwright';
import {
  isUnreachableHostError,
  UnreachableBaseUrlError,
  runPipeline,
} from '../../src/core/pipeline.js';
import { isOutOfMemoryError, MissingBaselinesError, MissingBrowserError, pagesNotFound, SetupError } from '../../src/core/pipeline-errors.js';
import { discoverRoutes } from '../../src/discovery/crawler.js';
import { renderPages } from '../../src/render/playwright.js';
import { createReporter } from '../../src/report/factory.js';
import { HTMLReporter } from '../../src/report/html.js';
import { GitOrphanStorage } from '../../src/storage/git-orphan.js';
import { logger } from '../../src/utils/logger.js';
import type { FrontguardConfig, Reporter, RunResult, PipelineStage } from '../../src/core/types.js';

// ---------------------------------------------------------------------------
// isUnreachableHostError — pure helper
// ---------------------------------------------------------------------------

describe('isUnreachableHostError', () => {
  it('matches ECONNREFUSED', () => {
    expect(
      isUnreachableHostError('connect ECONNREFUSED 127.0.0.1:9999'),
    ).toBe(true);
  });

  it('matches ENOTFOUND', () => {
    expect(
      isUnreachableHostError('getaddrinfo ENOTFOUND no-such-host.invalid'),
    ).toBe(true);
  });

  it('matches Playwright net::ERR_CONNECTION_REFUSED', () => {
    expect(
      isUnreachableHostError(
        'page.goto: net::ERR_CONNECTION_REFUSED at http://localhost:9999/',
      ),
    ).toBe(true);
  });

  it('matches net::ERR_NAME_NOT_RESOLVED', () => {
    expect(
      isUnreachableHostError(
        'page.goto: net::ERR_NAME_NOT_RESOLVED at https://nope.invalid/',
      ),
    ).toBe(true);
  });

  it('does NOT match unrelated errors (timeouts, parse failures)', () => {
    expect(isUnreachableHostError('Timeout 30000ms exceeded')).toBe(false);
    expect(isUnreachableHostError('SyntaxError: invalid regex')).toBe(false);
    expect(isUnreachableHostError('')).toBe(false);
  });
});

describe('isOutOfMemoryError', () => {
  it.each([
    'browserType.launch: Target closed\n[pid=4711] <process did exit: exitCode=137, signal=null>',
    'The container exited with code 137',
    'exit status 137',
    'Killed by the OOM killer',
    'page.goto: net::ERR_OUT_OF_MEMORY at http://localhost:3000/',
  ])('matches %j', (message) => {
    expect(isOutOfMemoryError(new Error(message))).toBe(true);
  });

  it.each([
    'page.goto: net::ERR_CONNECTION_REFUSED at http://localhost:8137/',
    'page.goto: Timeout 30000ms exceeded, navigating to http://localhost:3000/orders/1137',
    'page.goto: net::ERR_CONNECTION_RESET at http://localhost:3000/ROOMS',
    '[pid=137] <process did exit: exitCode=1, signal=null>',
  ])('does not mistake %j for it', (message) => {
    expect(isOutOfMemoryError(new Error(message))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// UnreachableBaseUrlError
// ---------------------------------------------------------------------------

describe('UnreachableBaseUrlError', () => {
  it('exposes the unreachable URL and an actionable message', () => {
    const err = new UnreachableBaseUrlError('http://localhost:9999');
    expect(err.baseUrl).toBe('http://localhost:9999');
    expect(err.name).toBe('UnreachableBaseUrlError');
    expect(err.message).toContain('http://localhost:9999');
    expect(err.message).toMatch(/dev server|--url/i);
  });

  it('preserves the underlying cause when provided', () => {
    const cause = new Error('connect ECONNREFUSED 127.0.0.1:9999');
    const err = new UnreachableBaseUrlError('http://localhost:9999', cause);
    expect((err as Error & { cause?: unknown }).cause).toBe(cause);
  });
});

// ---------------------------------------------------------------------------
// runPipeline integration — discovery against a closed port
// ---------------------------------------------------------------------------

/**
 * Returns a port number we are confident nothing else is listening on.
 *
 * We open and immediately close a server on an ephemeral port; the kernel
 * assigns the port and we trust it stays free for the few milliseconds we need.
 */
async function getClosedPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close();
        reject(new Error('Could not bind ephemeral port'));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

function recordingReporter(): Reporter & { stages: Array<{ stage: PipelineStage; phase: 'start' | 'complete'; detail?: string }> } {
  const stages: Array<{ stage: PipelineStage; phase: 'start' | 'complete'; detail?: string }> = [];
  return {
    stages,
    onStageStart(stage, detail) {
      stages.push({ stage, phase: 'start', detail });
    },
    onStageProgress() {},
    onStageComplete(stage, detail) {
      stages.push({ stage, phase: 'complete', detail });
    },
    onComplete(_result: RunResult) {},
    onError(_error: Error) {},
  };
}

function testConfig(overrides: Partial<FrontguardConfig>): FrontguardConfig {
  return {
    version: 1,
    baseUrl: 'http://127.0.0.1:1',
    viewports: [375, 768, 1440],
    browsers: ['chromium'],
    threshold: 0.1,
    ignore: [],
    smartRender: false,
    workers: 1,
    pageTimeout: 5_000,
    maxHeight: 1_000,
    outputDir: './frontguard-report',
    ...overrides,
  };
}

describe('runPipeline: unreachable base URL', () => {
  it('throws UnreachableBaseUrlError without progressing to render', async () => {
    const port = await getClosedPort();
    const baseUrl = `http://127.0.0.1:${port}`;

    // Crawl from `/` to force a real network attempt during discovery.
    const config = testConfig({ baseUrl, discover: { startUrl: '/', maxDepth: 1 } });

    const reporter = recordingReporter();

    await expect(runPipeline(config, reporter)).rejects.toBeInstanceOf(
      UnreachableBaseUrlError,
    );

    // We must NOT have started the render stage — if we had, the user would
    // see one ECONNREFUSED per viewport, which is exactly what this guard
    // exists to prevent.
    expect(reporter.stages.some((s) => s.stage === 'render')).toBe(false);

    // Discovery must have started and reported a single failure line.
    const discoverComplete = reporter.stages.find(
      (s) => s.stage === 'discover' && s.phase === 'complete',
    );
    expect(discoverComplete).toBeDefined();
    expect(discoverComplete?.detail).toMatch(/unreachable/i);
  }, 30_000);
});

// R-834
describe('runPipeline: the search for pages fails', () => {
  it.each([
    ['cannot start', 'http://elsewhere.test/', 'differs from baseUrl origin'],
    ['meets a server that fails', '/', 'Server returned 500'],
  ])('stops, because new pages would be missed, when it %s', async (_what, startUrl, message) => {
    const app = createHttpServer((_req, res) => res.writeHead(500).end());
    await new Promise<void>((done) => app.listen(0, '127.0.0.1', done));
    try {
      const reporter = recordingReporter();
      const run = runPipeline(testConfig({ baseUrl: `http://127.0.0.1:${(app.address() as AddressInfo).port}`, discover: { startUrl, maxDepth: 1, maxRoutes: 5, exclude: [] } }), reporter);
      await expect(run).rejects.toThrow(message);
      await expect(run).rejects.toThrow('nothing was checked');
      await expect(run).rejects.toBeInstanceOf(SetupError);
      expect(reporter.stages.some((s) => s.stage === 'render')).toBe(false);
    } finally {
      app.close();
    }
  }, 30_000);
});

it('has no color codes in the reason, which can go to a file', () => {
  expect(pagesNotFound(new Error('Timeout 5ms exceeded.\u001b[2m  - navigating\u001b[22m')).message).toBe('The pages could not be found, so nothing was checked. Timeout 5ms exceeded.  - navigating');
});

// R-834, R-852 to R-854: a crawl that finds too few pages looks like a run that passes.
describe('discoverRoutes: the links of the start page', () => {
  const NEXT = '<a href="/new">New</a>';
  const crawl = async (pages: Record<string, string>, pageTimeout = 20_000, slow: Record<string, number> = {}, more: Partial<FrontguardConfig> = {}): Promise<string[]> => {
    const app = createHttpServer((req, res) => {
      const address = req.url!.replace(/\?.*/, '');
      const body = pages[address];
      setTimeout(() => res.writeHead(body === undefined ? 404 : 200, { 'content-type': req.url!.endsWith('.js') ? 'text/javascript' : 'text/html' }).end(body), slow[address] ?? 0);
    });
    await new Promise<void>((done) => app.listen(0, '127.0.0.1', done));
    try {
      return (await discoverRoutes(testConfig({ baseUrl: `http://127.0.0.1:${(app.address() as AddressInfo).port}`, pageTimeout, discover: { startUrl: '/', maxDepth: 1, maxRoutes: 5, exclude: [] }, ...more }))).map(({ path }) => path);
    } finally {
      app.closeAllConnections();
      app.close();
    }
  };

  it('are read when the page needs longer than ten seconds, each time', async () => {
    expect(await crawl({ '/': `<script src="/s.js"></script>${NEXT}`, '/s.js': '', '/new': 'New' }, 20_000, { '/s.js': 10_500 })).toEqual(['/', '/new']);
  }, 40_000);

  it.each([
    ['sends the browser on with a tag', '<meta http-equiv="refresh" content="0;url=/en/">'],
    ['sends the browser on with a script', "<script>setTimeout(() => location.replace('/en/'), 60)</script>"],
    ['draws them after a script', "<script type=module>await import('/late.js')</script>"],
    ['draws them after a request', "<script>fetch('/en/').then((r) => r.text()).then((text) => setTimeout(() => { document.body.innerHTML = text; }, 30))</script>"],
  ])('are read when the page %s', async (_what, html) => {
    const pages = { '/': `<body>${html}</body>`, '/en/': NEXT, '/late.js': `document.body.innerHTML = '${NEXT}'`, '/new': 'New' };
    for (let i = 0; i < 3; i++) expect(await crawl(pages, 20_000, { '/en/': 80, '/late.js': 80 })).toContain('/new');
  }, 40_000);

  // R-880, R-881, R-884
  const POLL = "<script>(async () => { for (;;) await fetch('/poll?' + Math.random()); })()</script>";
  it('are read without waiting for what blockUrls names', async () => {
    const from = Date.now();
    expect(await crawl({ '/': POLL + NEXT, '/new': POLL, '/poll': '' }, 20_000, { '/poll': 60_000 }, { blockUrls: ['/poll'] })).toEqual(['/', '/new']);
    expect(Date.now() - from).toBeLessThan(6_000);
  }, 40_000);

  it('are read once a page has loaded for as long as a capture may take, with a warning, and later pages wait two seconds', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const from = Date.now();
    expect(await crawl({ '/': `<script>fetch('/poll')</script>${NEXT}<a href="/b">B</a>`, '/new': "<script>fetch('/poll')</script>", '/b': "<script>fetch('/poll')</script>", '/poll': '' }, 4_000, { '/poll': 60_000 })).toEqual(['/', '/new', '/b']);
    expect(Date.now() - from).toBeLessThan(11_000);
    expect(warn.mock.calls.map(String)).toContain('/new, /b still loaded it too when their links were read, so links can be missing');
    expect(warn.mock.calls.map(String).filter((line) => /^\/ still loads http:.*\/poll\. Links that appear only after that are not found\. .*blockUrls/.test(line))).toHaveLength(1);
  }, 40_000);

  // R-898: apps can have one address for all of their data.
  it('are read on the pages after one whose request was slow', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const app = createHttpServer((req, res) => {
      const { pathname, searchParams } = new URL(req.url!, 'http://x');
      const from = searchParams.get('from');
      if (pathname === '/data') return void setTimeout(() => res.end(from === '/' ? ['slow', 'a', 'b', 'c'].map((name) => `<a href="/${name}">${name}</a>`).join('') : `<a href="${from}/more">more</a>`), from === '/slow' ? 60_000 : 300);
      res.setHeader('content-type', 'text/html').end(/more/.test(pathname) ? 'More' : `<body><h1>Loading</h1><script>fetch('/data?from=${pathname}').then((r) => r.text()).then((text) => { document.body.innerHTML = text; })</script>`);
    });
    await new Promise<void>((done) => app.listen(0, '127.0.0.1', done));
    try {
      const found = await discoverRoutes(testConfig({ baseUrl: `http://127.0.0.1:${(app.address() as AddressInfo).port}`, pageTimeout: 4_000, discover: { startUrl: '/', maxDepth: 2, maxRoutes: 20, exclude: [] } }));
      expect(found.map(({ path }) => path)).toEqual(['/', '/slow', '/a', '/b', '/c', '/a/more', '/b/more', '/c/more']);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      app.closeAllConnections();
      app.close();
    }
  }, 40_000);

  // R-1371
  it('names the pages that are too many links away', async () => {
    const note = vi.spyOn(logger, 'note').mockImplementation(() => {});
    try {
      const pages = { '/': '<a href="/a">A</a>', '/a': '<a href="/">Start</a><a href="/a/b">B</a><a href="/api/x">X</a><a href="/f.zip">F</a>', '/a/b': '<a href="/a/b/c">C</a>', '/a/b/c': 'C' };
      expect(await crawl(pages)).toEqual(['/', '/a']);
      expect(note.mock.calls.flat()).toEqual([expect.stringContaining('more than 1 link from /: /a/b. ')]);
      note.mockClear();
      expect(await crawl(pages, 20_000, {}, { discover: { startUrl: '/', maxDepth: 3, maxRoutes: 9, exclude: [] } })).toHaveLength(4);
      expect(note).not.toHaveBeenCalled();
    } finally {
      note.mockRestore();
    }
  }, 40_000);

  // R-899: Chrome can leave out the idle callback of a page that has painted.
  it('are read soon after the data of a page is there', async () => {
    const page = "<body><h1>Loading</h1><script>fetch('/data').then((r) => r.text()).then((text) => { document.body.innerHTML = text; })</script>";
    const links = Array.from({ length: 12 }, (_, i) => `/p${i}`);
    const from = Date.now();
    await crawl({ '/': `${links.map((link) => `<a href="${link}">p</a>`).join('')}`, ...Object.fromEntries(links.map((link) => [link, page])), '/data': 'Data' }, 20_000, { '/data': 60 }, { discover: { startUrl: '/', maxDepth: 1, maxRoutes: 20, exclude: [] } });
    expect(Date.now() - from).toBeLessThan(12_000);
  }, 40_000);

  // R-902
  it('are read while the page asks for news all the time', async () => {
    const from = Date.now();
    expect(await crawl({ '/': `<script>setInterval(() => fetch('/news'), 200)</script>${NEXT}`, '/new': 'New', '/news': '' })).toEqual(['/', '/new']);
    expect(Date.now() - from).toBeLessThan(12_000);
  }, 40_000);

  it('are read after a script that keeps a slow machine busy', async () => {
    const busy = "<script>addEventListener('DOMContentLoaded', () => setTimeout(() => { const end = Date.now() + 900; while (Date.now() < end); fetch('/en/').then((r) => r.text()).then((text) => { document.body.innerHTML = text; }); }, 80))</script>";
    expect(await crawl({ '/': '<a href="/a">A</a>', '/a': `<body>${busy}</body>`, '/en/': NEXT, '/new': 'New' }, 20_000, {}, { discover: { startUrl: '/', maxDepth: 2, maxRoutes: 5, exclude: [] } })).toContain('/new');
  }, 40_000);

  // R-883
  it('leave out a page that a script sends to another site', async () => {
    const other = createHttpServer((_req, res) => res.setHeader('content-type', 'text/html').end('<h1>Shop</h1>'));
    await new Promise<void>((done) => other.listen(0, '127.0.0.1', done));
    try {
      expect(await crawl({ '/': `<a href="/out">Out</a>${NEXT}`, '/out': `<script>setTimeout(() => location.replace('http://127.0.0.1:${(other.address() as AddressInfo).port}/'), 50)</script>`, '/new': 'New' })).toEqual(['/', '/new']);
    } finally {
      other.closeAllConnections();
      other.close();
    }
  }, 40_000);

  it('are missed when the page goes to another site by itself, so that is an error', async () => {
    const other = createHttpServer((_req, res) => res.setHeader('content-type', 'text/html').end('<h1>Sign in</h1>'));
    await new Promise<void>((done) => other.listen(0, '127.0.0.1', done));
    try {
      await expect(crawl({ '/': `<script>setTimeout(() => location.replace('http://127.0.0.1:${(other.address() as AddressInfo).port}/'), 60)</script>` })).rejects.toThrow('redirected off-origin');
    } finally {
      other.closeAllConnections();
      other.close();
    }
  }, 40_000);
});

describe('renderPages: setup problems', () => {
  afterEach(() => vi.restoreAllMocks());

  it('stops with one error when nothing answers for the listed routes', async () => {
    const baseUrl = `http://127.0.0.1:${await getClosedPort()}`;
    const error = vi.spyOn(logger, 'error').mockImplementation(() => {});
    // The repository of this test has no baselines, and in CI that would stop the run first.
    vi.spyOn(GitOrphanStorage.prototype, 'init').mockResolvedValue(undefined);

    await expect(
      runPipeline(testConfig({ baseUrl, routes: ['/', '/pricing'] }), recordingReporter()),
    ).rejects.toMatchObject({ name: 'UnreachableBaseUrlError', baseUrl });
    // The CLI prints the thrown error. Anything logged here would repeat it.
    expect(error).not.toHaveBeenCalled();
  }, 30_000);

  it('keeps going when the first page crashes its connection but the app is up', async () => {
    vi.spyOn(logger, 'error').mockImplementation(() => {});
    const app = createHttpServer((req, res) => {
      if (req.url === '/broken') req.socket.resetAndDestroy();
      else res.setHeader('content-type', 'text/html').end('<h1>Fine</h1>');
    });
    await new Promise<void>((done) => app.listen(0, '127.0.0.1', done));
    try {
      const baseUrl = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
      const [broken, fine] = await renderPages(
        [{ path: '/broken' }, { path: '/' }],
        testConfig({ baseUrl, viewports: [375] }),
      );
      expect(broken.consoleErrors[0]).toContain('ERR_CONNECTION_RESET');
      expect(fine.buffer.length).toBeGreaterThan(0);
    } finally {
      app.closeAllConnections();
      app.close();
    }
  }, 30_000);

  it('reports a monitored page that is down instead of stopping', async () => {
    vi.spyOn(logger, 'error').mockImplementation(() => {});
    // 137 is also the exit code of a browser that ran out of memory.
    const url = `http://127.0.0.1:${await getClosedPort()}/orders/137`;
    const [shot] = await renderPages(
      [{ path: url, discoveredVia: 'monitor' }],
      testConfig({ viewports: [375] }),
    );
    expect(shot.buffer).toHaveLength(0);
    expect(shot.consoleErrors[0]).toContain('ERR_CONNECTION_REFUSED');
  }, 30_000);

  it('gives the install command when no browser is installed', async () => {
    const notInstalled = new Error("browserType.launch: Executable doesn't exist at /cache/chrome");
    vi.spyOn(chromium, 'launch').mockRejectedValue(notInstalled);
    vi.spyOn(firefox, 'launch').mockRejectedValue(notInstalled);

    const render = renderPages([{ path: '/' }], testConfig({ browsers: ['chromium', 'firefox'] }));
    await expect(render).rejects.toBeInstanceOf(MissingBrowserError);
    await expect(render).rejects.toThrow('npx -p @frontguard/cli playwright install chromium firefox');
  });
});

describe('runPipeline: no baselines in CI', () => {
  afterEach(() => vi.restoreAllMocks());

  it('stops with one error before it takes screenshots', async () => {
    const missing = new MissingBaselinesError('frontguard-baselines', 'origin');
    vi.spyOn(GitOrphanStorage.prototype, 'init').mockRejectedValue(missing);
    const launch = vi.spyOn(chromium, 'launch');
    const reporter = recordingReporter();

    await expect(runPipeline(testConfig({ routes: ['/', '/pricing'] }), reporter)).rejects.toBe(missing);
    expect(launch).not.toHaveBeenCalled();
    expect(reporter.stages.some(({ stage }) => stage === 'render')).toBe(false);
  });
});

describe('runPipeline: a run that cannot start, when someone waits for the result', () => {
  beforeEach(() => {
    vi.spyOn(logger, 'error').mockImplementation(() => {});
    vi.spyOn(GitOrphanStorage.prototype, 'init').mockResolvedValue(undefined);
    vi.spyOn(GitOrphanStorage.prototype, 'readManifest').mockRejectedValue(new Error('no baselines'));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it.each([
    ['with routes from the config', { routes: ['/', '/pricing'] }, 2],
    ['after a crawl', { discover: { startUrl: '/', maxDepth: 1 } }, 1],
  ])('says on every page that nothing answers, %s', async (_name, overrides, pages) => {
    const baseUrl = `http://127.0.0.1:${await getClosedPort()}`;
    const reporter = { ...recordingReporter(), needsResult: true, onComplete: vi.fn() };

    const result = await runPipeline(testConfig({ baseUrl, viewports: [375], ...overrides }), reporter);

    expect(result.summary).toMatchObject({ total: pages, errors: pages });
    for (const diff of result.diffs) expect(diff.error).toContain(`Nothing answers at ${baseUrl}`);
    expect(reporter.onComplete).toHaveBeenCalledExactlyOnceWith(result);
  }, 30_000);

  it('hands a plugin that sends alerts a result when the browser is missing', async () => {
    vi.spyOn(chromium, 'launch').mockRejectedValue(
      new Error("browserType.launch: Executable doesn't exist at /cache/chrome"),
    );
    const afterRun = vi.fn();

    await runPipeline(
      testConfig({ routes: ['/'], viewports: [375], plugins: [{ name: 'alerts', afterRun }] }),
      recordingReporter(),
    );

    const [result] = afterRun.mock.calls[0] as [RunResult];
    expect(result.diffs).toHaveLength(1);
    expect(result.diffs[0]).toMatchObject({
      status: 'error',
      error: expect.stringContaining('npx -p @frontguard/cli playwright install chromium'),
    });
  });

  it('gives missing baselines as the reason for every shot', async () => {
    vi.spyOn(GitOrphanStorage.prototype, 'init').mockRejectedValue(new MissingBaselinesError('frontguard-baselines', 'origin'));
    const launch = vi.spyOn(chromium, 'launch');
    const reporter = { ...recordingReporter(), needsResult: true, onComplete: vi.fn() };

    const result = await runPipeline(testConfig({ routes: ['/', '/pricing'], viewports: [375, 1440] }), reporter);

    expect(result.summary).toMatchObject({ total: 4, errors: 4 });
    for (const diff of result.diffs) expect(diff.error).toContain('This repository has no baselines yet');
    expect(reporter.onComplete).toHaveBeenCalledExactlyOnceWith(result);
    // Screenshots would only take time, because there is nothing to compare them with.
    expect(launch).not.toHaveBeenCalled();
    expect(reporter.stages.some(({ stage }) => stage === 'render')).toBe(false);
    expect(reporter.stages).toContainEqual({ stage: 'compare', phase: 'complete', detail: 'Failed: nothing to compare' });
  });

  it('knows who waits: scripts and pull requests do, a person at the terminal does not', async () => {
    vi.stubEnv('GITHUB_ACTIONS', '');
    expect(new HTMLReporter(await createReporter('json')).needsResult).toBe(true);
    expect(new HTMLReporter(await createReporter('console')).needsResult).toBeFalsy();

    vi.stubEnv('GITHUB_ACTIONS', 'true');
    vi.stubEnv('GITHUB_TOKEN', 'token');
    vi.stubEnv('GITHUB_REPOSITORY', 'acme/shop');
    vi.stubEnv('GITHUB_REF', 'refs/pull/7/merge');
    expect(new HTMLReporter(await createReporter('console')).needsResult).toBe(true);
  });
});
