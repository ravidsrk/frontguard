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
import { afterEach, describe, it, expect, vi } from 'vitest';
import { createServer as createHttpServer } from 'node:http';
import { createServer, type AddressInfo } from 'node:net';
import { chromium, firefox } from 'playwright';
import {
  isUnreachableHostError,
  UnreachableBaseUrlError,
  runPipeline,
} from '../../src/core/pipeline.js';
import { MissingBrowserError } from '../../src/core/pipeline-errors.js';
import { renderPages } from '../../src/render/playwright.js';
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

describe('renderPages: setup problems', () => {
  afterEach(() => vi.restoreAllMocks());

  it('stops with one error when nothing answers for the listed routes', async () => {
    const baseUrl = `http://127.0.0.1:${await getClosedPort()}`;
    const error = vi.spyOn(logger, 'error').mockImplementation(() => {});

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
    const url = `http://127.0.0.1:${await getClosedPort()}/`;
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
