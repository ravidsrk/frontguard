/** Pages that only answer with a slash at the end: found, saved, compared and pruned under one name. */
import { expect, it, vi } from 'vitest';
import { runPruneBaselines } from '../../src/cli/prune-baselines.js';
import { MISSING_FINGERPRINT_WARNING } from '../../src/core/fingerprint.js';
import { runPipeline } from '../../src/core/pipeline.js';
import { app, errorOf, git, load, quiet, run, save, setUp, start, statusOf } from '../fixtures/page-app.js';

it('saves and compares pages that only answer with a slash at the end', async () => {
  start();
  app.site = { '/': { links: ['/docs/', '/other/'] }, '/docs/': { links: ['deep/'] }, '/docs/deep/': {}, '/other/': {} };
  setUp('crawl');
  expect((await save('crawl')).baselineRefusal).toBeUndefined();
  expect(Object.keys(JSON.parse(git('show', 'frontguard-baselines:manifest.json')).routes).sort()).toEqual(['/', '/docs/', '/docs/deep/', '/other/']);
  expect(await run('crawl')).toMatchObject({ exit: 0, summary: { total: 4, passed: 4 } });
  // It is gone: one error, and no second row under another name.
  delete app.site['/other/'];
  const broken = await run('crawl');
  expect(broken.exit).toBe(2);
  expect(statusOf(broken, '/other/')).toBe('error');
  expect(errorOf(broken, '/other/')).toContain('404');
  expect(broken.notChecked ?? []).toEqual([]);
});

it('goes on with a baseline that was saved without the slash', async () => {
  start();
  app.site = { '/': { links: ['/docs'] }, '/docs': {}, '/docs/': { text: '/docs' } };
  setUp('crawl');
  await save('crawl');
  app.site['/'] = { links: ['/docs/'] };
  const result = await run('crawl');
  expect(result).toMatchObject({ exit: 0, summary: { total: 2, passed: 2 } });
  app.site = { '/': { links: ['/docs/'] } };
  const gone = await run('crawl');
  expect(statusOf(gone, '/docs')).toBe('error');
  expect(gone.notChecked ?? []).toEqual([]);
});

/** A dev server for several HTML files: it answers `/docs` with the start page. */
const devServer = (link: string, docs: object): Record<string, object> => {
  const start = { links: [link], text: 'Home' };
  return { '/': start, '/docs': start, '/docs/': docs };
};

it('opens a page as it is linked, also when its baseline has the name without the slash', async () => {
  start();
  app.site = { '/': { links: ['/docs'], text: 'Home' }, '/docs': { text: 'Docs' } };
  setUp('crawl');
  await save('crawl');
  app.site = devServer('/docs/', { text: 'Docs' });
  expect(await run('crawl')).toMatchObject({ exit: 0, summary: { total: 2, passed: 2 } });
  app.site = devServer('/docs/', { text: 'Something else' });
  const changed = await run('crawl');
  expect(changed.exit).toBe(1);
  expect(statusOf(changed, '/docs')).toBe('regression');
  await save('crawl');
  expect(await run('crawl')).toMatchObject({ exit: 0, summary: { total: 2, passed: 2 } });
  expect(Object.keys(JSON.parse(git('show', 'frontguard-baselines:manifest.json')).routes).sort()).toEqual(['/', '/docs']);
});

it('keeps the name of a page that fails', async () => {
  start();
  app.site = devServer('/docs/', { text: 'Docs' });
  setUp('crawl');
  await save('crawl');
  app.site = devServer('/docs/', { status: 500 });
  await expect(save('crawl')).rejects.toThrow('/docs/: The page answered HTTP 500');
  const failed = await run('crawl');
  expect(failed.exit).toBe(2);
  expect(statusOf(failed, '/docs/')).toBe('error');
  app.site = devServer('/docs/', { text: 'Docs' });
  expect(await run('crawl')).toMatchObject({ exit: 0, summary: { total: 2, passed: 2 } });
});

const manifestPages = (): string[] => Object.keys(JSON.parse(git('show', 'frontguard-baselines:manifest.json')).routes).sort();
const prune = (): Promise<number> => runPruneBaselines({ cwd: app.dir, apply: true, stdout: () => {} });

it('prunes no baseline of a page that the app now links in the other form', async () => {
  start();
  app.site = { '/': { links: ['/about/', '/docs', '/a', '/b'] }, '/about/': { text: 'About' }, '/docs': { text: 'Docs' }, '/a': {}, '/b': {} };
  setUp('crawl');
  await save('crawl');
  app.site = { '/': { links: ['/about', '/docs/', '/a', '/b'] }, '/about': { text: 'About' }, '/docs/': { text: 'Docs' }, '/a': {}, '/b': {} };
  expect((await run('crawl')).exit).toBe(0);
  expect(await prune()).toBe(0);
  expect(manifestPages()).toEqual(['/', '/a', '/about/', '/b', '/docs']);
  expect((await run('crawl')).exit).toBe(0);
  // Gone in both forms.
  delete app.site['/docs/'];
  app.site['/']!.links = ['/about', '/a', '/b'];
  expect(await prune()).toBe(0);
  expect(manifestPages()).toEqual(['/', '/a', '/about/', '/b']);
});

it('takes a listed page for the one that was saved in the other form', async () => {
  start();
  app.site = { '/': {}, '/docs': { text: 'Docs' }, '/docs/': { text: 'Docs' }, '/a': {} };
  setUp('files', { routes: ['/', '/docs/', '/a'] });
  await save('files');
  setUp('files', { routes: ['/', '/docs', '/a'] });
  app.printed = [];
  expect(await run('files')).toMatchObject({ exit: 0, summary: { total: 3, passed: 3 } });
  expect(app.printed.join('\n')).not.toContain(MISSING_FINGERPRINT_WARNING);
  expect(await prune()).toBe(0);
  expect(manifestPages()).toEqual(['/', '/a', '/docs/']);
  vi.restoreAllMocks();
});

it('opens a page that no link leads to any more in the form that the app has', async () => {
  start();
  app.site = { '/': { links: ['/docs', '/a'] }, '/docs': { text: 'Docs' }, '/a': {} };
  setUp('crawl');
  await save('crawl');
  app.site = { '/': { links: ['/docs', '/a'] }, '/docs/': { text: 'Docs' }, '/a': {} };
  app.site['/']!.links = ['/a'];
  const result = await run('crawl');
  expect(result).toMatchObject({ exit: 0, summary: { total: 3, passed: 3 } });
  expect(statusOf(result, '/docs')).toBe('pass');
  delete app.site['/docs/'];
  expect(statusOf(await run('crawl'), '/docs')).toBe('error');
});

it('opens a page behind the limit of the crawl as it is linked', async () => {
  start();
  app.site = { '/': { links: ['/a', '/docs'], text: 'Home' }, '/a': {}, '/docs': { text: 'Docs' } };
  setUp('crawl', { discover: { maxRoutes: 3 } });
  await save('crawl');
  app.site = { ...devServer('/docs/', { text: 'Docs' }), '/a': {}, '/b': {} };
  app.site['/'] = { links: ['/a', '/b', '/docs/'], text: 'Home' };
  const result = await run('crawl');
  expect(statusOf(result, '/docs')).toBe('pass');
  expect(result.notChecked ?? []).not.toContain('/docs/');
});

it('takes a page that a plugin adds for the one that was saved in the other form', async () => {
  start();
  app.site = { '/': { links: ['/dash'] }, '/dash': { text: 'Dash' }, '/dash/': { text: 'Dash' } };
  setUp('crawl');
  await save('crawl');
  app.site['/'] = {};
  const config = await load('crawl');
  config.plugins = [{ name: 'dash', afterDiscover: (routes) => [...routes, { path: '/dash/', discoveredVia: 'config' }] }];
  expect(await runPipeline(config, quiet)).toMatchObject({ summary: { total: 2, passed: 2 } });
});
