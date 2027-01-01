/** A page with a baseline is checked until somebody prunes it. The answers it can give are in page-answers.test.ts. */
import { describe, expect, it, vi } from 'vitest';
import { runPruneBaselines } from '../../src/cli/prune-baselines.js';
import { Discovery, lostPages } from '../../src/core/pipeline-pages.js';
import { runPipeline } from '../../src/core/pipeline.js';
import type { BaselineManifest } from '../../src/core/types.js';
import { logger } from '../../src/utils/logger.js';
import { app, errorOf, git, load, quiet, run, save, setUp, start, statusOf, type Source } from '../fixtures/page-app.js';
import { writeFiles } from '../fixtures/helpers.js';

describe('a page with a baseline', () => {
  const saved = async (source: Source, extra?: object): Promise<void> => {
    start();
    setUp(source, extra);
    await save(source);
  };

  it('is checked although no link leads to it anymore, or the limit of the crawl leaves it out', async () => {
    await saved('crawl');
    app.links = [];
    expect(statusOf(await run('crawl'), '/b')).toBe('pass');
    app.links = ['/b'];
    writeFiles(app.dir, { 'frontguard.config.json': JSON.stringify({ baseUrl: app.baseUrl, viewports: [400], browsers: ['chromium'], discover: { startUrl: '/', maxRoutes: 1 } }) });
    const result = await run('crawl');
    expect(statusOf(result, '/b')).toBe('pass');
    expect(result.notChecked).toBeUndefined();
  });

  it('is not checked when discover.exclude names it, or for a size that it has no baseline for', async () => {
    await saved('crawl');
    writeFiles(app.dir, { 'frontguard.config.json': JSON.stringify({ baseUrl: app.baseUrl, viewports: [400], browsers: ['chromium'], discover: { startUrl: '/', exclude: ['/b'] } }) });
    expect((await run('crawl')).diffs.map(({ route }) => route.path)).toEqual(['/']);
    app.links = [];
    writeFiles(app.dir, { 'frontguard.config.json': JSON.stringify({ baseUrl: app.baseUrl, viewports: [500], browsers: ['chromium'], discover: { startUrl: '/' } }) });
    expect((await run('crawl')).diffs.map(({ route }) => route.path)).toEqual(['/']);
  });

  it('names the pages beyond the limit that have none', async () => {
    start();
    setUp('crawl', { discover: { startUrl: '/', maxRoutes: 1 } });
    await save('crawl');
    expect((await run('crawl')).notCheckedReasons).toEqual({ '/b': 'discover.maxRoutes is 1' });
  });

  // R-1389
  it('is not named among the pages that are too many links away, because it is checked', async () => {
    await saved('crawl');
    const note = vi.spyOn(logger, 'note').mockImplementation(() => {});
    try {
      const manifest = JSON.parse(git('show', 'frontguard-baselines:manifest.json')) as BaselineManifest;
      const config = await load('crawl');
      for (const [pages, said] of [[['/b'], []], [['/b', '/c'], [expect.stringContaining('Not opened, because more than 1 link from /: /c. ')]]] as const) {
        const found = Object.assign(new Discovery(), { via: 'crawl', deeper: { pages: new Set(pages), limit: 1, start: '/' } });
        expect(lostPages([{ path: '/' }], manifest, config, found, () => undefined).map(({ path }) => path)).toEqual(['/b']);
        expect(note.mock.calls.flat()).toEqual(said);
      }
    } finally {
      note.mockRestore();
    }
  });

  it('keeps the settings of a plugin that adds it', async () => {
    await saved('crawl');
    app.links = [];
    const config = await load('crawl');
    config.plugins = [{ name: 'adds', afterDiscover: (routes) => [...routes, { path: '/b', label: 'From the plugin' }] }];
    const result = await runPipeline(config, quiet);
    expect(result.diffs.map(({ route }) => route.label)).toContain('From the plugin');
    expect(result.diffs).toHaveLength(2);
  });

  describe.each(['crawl', 'files'] as const)('found by %s', (source) => {
    const prune = async (options: object = {}): Promise<string> => {
      const lines: string[] = [];
      expect(await runPruneBaselines({ cwd: app.dir, apply: true, stdout: (text) => lines.push(text), ...options })).toBe(0);
      return lines.join('\n');
    };
    const pages = (): string[] => Object.keys((JSON.parse(git('show', 'frontguard-baselines:manifest.json')) as { routes: object }).routes).sort();

    it('is pruned when it answers 404, and only then', async () => {
      await saved(source);
      app.links = [];
      for (app.answer of [500, 'timeout', 'crash', 200] as const) expect(await prune()).toContain('Stale shots: none');
      // The app does not run, or something else answers there.
      expect(await prune({ url: 'http://127.0.0.1:1' })).toContain('Nothing answers at http://127.0.0.1:1/');
      expect(await prune({ url: `${app.baseUrl}/nowhere/` })).toMatch(source === 'files' ? /answers 404 for every page/ : /Stale shots: none/);
      expect(pages()).toEqual(['/', '/b']);

      app.links = ['/b'];
      app.answer = 404;
      expect((await run(source)).exit).toBe(2);
      // Only the start page is left, so a person has to say so.
      expect(await prune({ confirmGone: true })).toMatch(/Stale shots removed from the tip:\n {2}\/b 400 chromium/);
      expect(pages()).toEqual(['/']);
      expect((await run(source)).exit).toBe(0);
    }, 60_000);
  });
});

describe('a listed page that answers with an error on purpose', () => {
  it('is saved and compared with status', async () => {
    start();
    setUp('routes', { routes: ['/', { path: '/b', status: 404 }] });
    app.answer = 404;
    await save('routes');
    expect((await run('routes')).exit).toBe(0);
    app.answer = 200;
    expect(errorOf(await run('routes'), '/b')).toBe('The page answered HTTP 200, and its route has status: 404.');
  });

  it('still passes without status when it looks like the baseline that it has', async () => {
    start();
    setUp('routes', { routes: ['/', { path: '/b', status: 404 }] });
    app.answer = 404;
    await save('routes');
    writeFiles(app.dir, { 'frontguard.config.json': JSON.stringify({ baseUrl: app.baseUrl, viewports: [400], browsers: ['chromium'], routes: ['/', '/b'] }) });
    expect((await run('routes')).exit).toBe(0);
    expect(app.printed.join('\n')).toContain('/b looks like its baseline, but it answered HTTP 404');
  });
});

it('prunes by the names that runs save, not by the paths in the config', async () => {
  start();
  setUp('routes', { baseUrl: `${app.baseUrl}/?plan=pro`, routes: ['/', '/b?token=abc'] });
  await save('routes');
  const lines: string[] = [];
  expect(await runPruneBaselines({ cwd: app.dir, apply: false, stdout: (text) => lines.push(text) })).toBe(0);
  expect(lines.join('\n')).toContain('Stale shots: none');
  expect((await run('routes')).diffs.map(({ route }) => route.path)).toEqual(['/?plan=pro', '/b']);
});
