import { chromium } from 'playwright';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FrontguardConfig, Route } from '../../src/core/types.js';
import { UnreachableBaseUrlError } from '../../src/core/pipeline-errors.js';
import { CaptureEnvironmentMismatchError, renderPages } from '../../src/render/playwright.js';
import { logger } from '../../src/utils/logger.js';

/** What a page does when it is opened: how long it takes, and how it ends. */
type Behavior = { ms?: number; fails?: string | ((attempt: number) => string | undefined); scale?: number };

describe('the queue of captures', () => {
  let behaviors: Record<string, Behavior>;
  /** Every start and end, in order. */
  let log: string[];
  let open: number;
  let mostOpen: number;
  let contexts: number;
  const closeBrowser = vi.fn(async () => {});

  beforeEach(() => {
    behaviors = {};
    log = [];
    open = 0;
    mostOpen = 0;
    contexts = 0;
    closeBrowser.mockClear();
    const attempts: Record<string, number> = {};
    const newContext = async () => {
      contexts++;
      mostOpen = Math.max(mostOpen, ++open);
      let path = '';
      const page = {
        on: vi.fn(),
        goto: async (url: string) => {
          path = new URL(url).pathname;
          log.push(`start ${path}`);
          const { ms = 1, fails } = behaviors[path] ?? {};
          await new Promise((done) => setTimeout(done, ms));
          const failure = typeof fails === 'function' ? fails((attempts[path] = (attempts[path] ?? 0) + 1)) : fails;
          log.push(`end ${path}`);
          if (failure) throw new Error(failure);
          return { status: () => 200 };
        },
        // Only the probe of the environment looks at this. The page has no hidden parts.
        evaluate: async (script: unknown) => String(script).includes('showHiddenPartsInPage') ? undefined : ({ devicePixelRatio: behaviors[path]?.scale ?? 1 }),
        screenshot: async () => Buffer.from(path),
        content: async () => `<p>${path}</p>`,
      };
      return { newPage: async () => page, close: async () => void open-- };
    };
    vi.spyOn(chromium, 'launch').mockResolvedValue({ newContext, close: closeBrowser } as never);
    vi.spyOn(logger, 'error').mockImplementation(() => {});
    vi.spyOn(logger, 'warn').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  const render = (paths: string[], settings: Partial<FrontguardConfig> = {}, discoveredVia: Route['discoveredVia'] = 'config', onProgress?: Parameters<typeof renderPages>[2]) =>
    renderPages(
      paths.map((path) => ({ path: discoveredVia === 'monitor' ? `http://localhost:3000${path}` : path, label: path, discoveredVia })),
      {
        version: 1, baseUrl: 'http://localhost:3000', viewports: [375], browsers: ['chromium'], threshold: 0.1, ignore: [],
        smartRender: false, workers: 2, pageTimeout: 5000, maxHeight: 0, outputDir: './report', ...settings,
      } as FrontguardConfig,
      onProgress,
    );
  const errors = (): string[] => vi.mocked(logger.error).mock.calls.map(([text]) => String(text));

  it('does not let a slow page hold up the others, and keeps their order', async () => {
    behaviors['/slow'] = { ms: 150 };
    const progress: string[] = [];
    const results = await render(['/slow', '/a', '/b', '/c', '/d'], {}, 'config', (done, total, task) => progress.push(`${done}/${total} ${task.route.path}`));
    expect(log.indexOf('start /d')).toBeLessThan(log.indexOf('end /slow'));
    expect(results.map((result) => result.buffer.toString())).toEqual(['/slow', '/a', '/b', '/c', '/d']);
    expect(progress).toEqual(['1/5 /a', '2/5 /b', '3/5 /c', '4/5 /d', '5/5 /slow']);
    expect(mostOpen).toBe(2);
    expect(contexts).toBe(5);
    expect(closeBrowser).toHaveBeenCalledTimes(1);
  });

  it('starts no more workers than there are pages', async () => {
    expect(await render(['/a'], { workers: 8 })).toHaveLength(1);
    expect(contexts).toBe(1);
  });

  it('reports failures in the order of the pages, not of the time', async () => {
    behaviors['/late'] = { ms: 80, fails: 'late broke' };
    behaviors['/early'] = { fails: 'early broke' };
    const results = await render(['/late', '/early', '/fine']);
    expect(errors()).toEqual([
      expect.stringMatching(/^\/late @ 375px in chromium: late broke/),
      expect.stringMatching(/^\/early @ 375px in chromium: early broke/),
    ]);
    expect(results.map(({ route, consoleErrors }) => [route.path, consoleErrors])).toEqual([
      ['/late', ['Render error: late broke']],
      ['/early', ['Render error: early broke']],
      ['/fine', []],
    ]);
  });

  it('tries a page again as often as renderRetries says', async () => {
    behaviors['/shaky'] = { fails: (attempt) => (attempt < 3 ? 'not yet' : undefined) };
    const results = await render(['/shaky', '/a'], { renderRetries: 2 });
    expect(results.map((result) => result.buffer.toString())).toEqual(['/shaky', '/a']);
    expect(log.filter((line) => line === 'start /shaky')).toHaveLength(3);
  });

  it('stops after the first pages when none of them is reached', async () => {
    const dead = 'net::ERR_CONNECTION_REFUSED at http://localhost:3000/';
    for (const path of ['/a', '/b', '/c', '/d']) behaviors[path] = { fails: dead, ms: path === '/b' ? 60 : 1 };
    await expect(render(['/a', '/b', '/c', '/d'])).rejects.toThrow(UnreachableBaseUrlError);
    expect(contexts).toBe(2);
    expect(errors()).toEqual([]);
    expect(closeBrowser).toHaveBeenCalledTimes(1);
  });

  it('goes on when one of the first pages answers, or when each page is on a host of its own', async () => {
    const dead = 'net::ERR_CONNECTION_REFUSED at http://localhost:3000/';
    behaviors['/a'] = { fails: dead };
    behaviors['/b'] = { ms: 40 };
    expect((await render(['/a', '/b', '/c'])).map((result) => result.buffer.toString())).toEqual(['', '/b', '/c']);
    behaviors = { '/a': { fails: dead }, '/b': { fails: dead } };
    expect(await render(['/a', '/b', '/c'], {}, 'monitor')).toHaveLength(3);
  });

  it('stops when the browser is not set up as asked, and closes what is open', async () => {
    behaviors['/wrong'] = { scale: 2 };
    behaviors['/b'] = { ms: 40 };
    await expect(render(['/wrong', '/b', '/c', '/d'])).rejects.toThrow(CaptureEnvironmentMismatchError);
    expect(contexts).toBe(2);
    expect(open).toBe(0);
    expect(closeBrowser).toHaveBeenCalledTimes(1);
  });
});
