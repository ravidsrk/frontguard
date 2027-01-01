/** Pages that only answer with a slash at the end: found, saved, compared and pruned under one name. */
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { runPruneBaselines } from '../../src/cli/prune-baselines.js';
import { createAccessibilityPlugin } from '../../src/plugins/accessibility.js';
import { createMonitorPlugin } from '../../src/plugins/monitor.js';
import { createTextSnapshotPlugin } from '../../src/plugins/text-snapshot.js';
import { runReview } from '../../src/cli/review-command.js';
import { HTMLReporter } from '../../src/report/html.js';
import { MISSING_FINGERPRINT_WARNING, createFingerprintAccum, emptyBaselineManifest, noteComparedFingerprint, stampBaselineManifest } from '../../src/core/fingerprint.js';
import { runPipeline } from '../../src/core/pipeline.js';
import { noteTakenOut } from '../../src/core/pipeline-pages.js';
import type { Discovery } from '../../src/core/pipeline-pages.js';
import type { ScreenshotResult } from '../../src/core/types.js';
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

const savedRoutes = (): Record<string, { lastSlash?: boolean }> => JSON.parse(git('show', 'frontguard-baselines:manifest.json')).routes;
const START = { links: ['/a'], text: 'Home' };

/** The baseline is `/docs`, and the app now has the page only at `/docs/`, without a link to it. */
async function movedPage(docs: object): Promise<void> {
  start();
  app.site = { '/': { links: ['/docs', '/a'], text: 'Home' }, '/docs': docs, '/a': {} };
  setUp('crawl');
  await save('crawl');
  app.site = { '/': START, '/docs/': docs, '/a': {} };
}

it('gives plugins the address that was opened', async () => {
  await movedPage({ text: 'Docs' });
  const config = await load('crawl');
  config.plugins = [createTextSnapshotPlugin({ aria: true })];
  const result = await runPipeline(config, quiet);
  expect(result.textSnapshots!.find(({ route }) => route === '/docs')!.body).toContain('Docs');
  expect(result.diffs.find(({ route }) => route.path === '/docs')!.route).toMatchObject({ path: '/docs', lastSlash: true });
});

it('finds the violations of the page that was opened', async () => {
  await movedPage({ text: 'Docs<img src="x.png">' });
  const config = await load('crawl');
  config.plugins = [createAccessibilityPlugin({ failOnViolation: true, rules: ['image-alt'] } as never)];
  expect((await runPipeline(config, quiet)).accessibilityFailure).toContain('image-alt');
});

it('opens a page of --routes as the last save did', async () => {
  await movedPage({ text: 'Docs' });
  const named = async () => {
    const config = await load('--routes', '/docs');
    return runPipeline(config, quiet);
  };
  expect(await named()).toMatchObject({ summary: { total: 1, passed: 1 } });
  // The same picture, but the baseline now knows its address, so a dev server that shows its start page is no problem.
  await save('crawl');
  expect(savedRoutes()['/docs']).toMatchObject({ lastSlash: true });
  app.site = { ...devServer('/docs/', { text: 'Docs' }), '/a': {} };
  expect(await named()).toMatchObject({ summary: { total: 1, passed: 1 } });
  expect(savedRoutes()['/a']!.lastSlash).toBeUndefined();
});

it('opens the page and not the start page, when a dev server answers the name of the page with that', async () => {
  await movedPage({ text: 'Docs' });
  // The start page changed too, so nothing that is saved can tell.
  app.site = { ...devServer('/docs/', { text: 'Docs, new' }), '/a': {} };
  for (const path of ['/', '/docs']) app.site[path] = { links: ['/a'], text: 'Home, new' };
  expect(statusOf(await run('crawl'), '/docs')).toBe('regression');
  await save('--routes', '/docs');
  expect(savedRoutes()['/docs']).toMatchObject({ lastSlash: true });
  expect(git('show', 'frontguard-baselines:manifest.json')).toContain('"/docs"');
  const [docs, start] = ['docs', '_root'].map((name) => git('rev-parse', `frontguard-baselines:baselines/${name}/400/chromium.png`));
  await save('--routes', '/');
  expect(docs).not.toBe(git('rev-parse', 'frontguard-baselines:baselines/_root/400/chromium.png'));
  expect(docs).not.toBe(start);
  expect(await run('crawl')).toMatchObject({ exit: 0 });
});

it.each(['/docs', '/docs/'])('finds %s of --routes at the right address, also without a baseline and with one by the other name', async (typed) => {
  start();
  app.site = { ...devServer('/docs/', { text: 'Docs' }), '/a': {} };
  setUp('crawl');
  await save('--routes', typed);
  const shot = () => git('rev-parse', 'frontguard-baselines:baselines/docs/400/chromium.png');
  const right = shot();
  app.site['/docs/'] = { text: 'Docs, new' };
  await save('--routes', typed === '/docs' ? '/docs/' : '/docs');
  expect(shot()).not.toBe(right);
  app.site['/docs/'] = { text: 'Docs' };
  await save('--routes', typed);
  expect(shot()).toBe(right);
  expect(Object.keys(savedRoutes())).toEqual([typed]);
  await save('--routes', '/');
  expect(await run('--routes', typed)).toMatchObject({ exit: 0 });
});

it('saves a page that is meant to look like the start page', async () => {
  start();
  app.site = { '/': { links: ['/home'], text: 'Home' }, '/home': { links: ['/home'], text: 'Home' } };
  setUp('crawl');
  await save('crawl');
  app.site = { '/': { links: ['/home'], text: 'Home, new' }, '/home': { links: ['/home'], text: 'Home, new' } };
  await save('--routes', '/');
  await save('--routes', '/home');
  expect(savedRoutes()['/home']!.lastSlash).toBeUndefined();
  expect(await run('crawl')).toMatchObject({ exit: 0, summary: { passed: 2 } });
});

it('opens a page at the right address when a plugin made new objects for the pages', async () => {
  await movedPage({ text: 'Docs' });
  const config = await load('crawl');
  config.plugins = [{ name: 'rebuild', afterDiscover: (routes) => routes.map(({ path, label, discoveredVia }) => ({ path, label, discoveredVia })) }];
  expect(statusOf(await runPipeline(config, quiet), '/docs')).toBe('pass');
});

it('reviews a page at the address that was opened, with its settings', async () => {
  start();
  const fixed = [{ type: 'click', selector: '#ok' }];
  app.site = { '/': { text: 'Home' }, '/docs/': { text: 'Docs' }, '/docs': { status: 404, text: 'Not found<img src="x.png">' } };
  setUp('files', { routes: ['/', '/docs/'] });
  await save('files');
  setUp('files', { routes: ['/', { path: '/docs', actions: fixed }] });
  // Only a click makes it right, and `/docs/` no longer answers.
  const broken = `<img id="x" src="x.png"><button id="ok" onclick="document.getElementById('x').remove()">OK</button>`;
  app.site = { '/': { text: 'Home' }, '/docs': { text: `Docs, new${broken}` }, '/docs/': { status: 404, text: 'Not found<img src="x.png">' } };
  const config = await load('files');
  config.plugins = [createAccessibilityPlugin({ failOnViolation: true, rules: ['image-alt'] } as never)];
  const reportDir = join(app.dir, 'frontguard-report');
  const result = await runPipeline(config, { ...quiet, onComplete: (done) => new HTMLReporter().writeReport(done, reportDir) });
  expect(result.accessibilityFailure).toBeUndefined();
  expect(statusOf(result, '/docs/')).toBe('regression');
  const outcome = await runReview({ cwd: app.dir, reportDir, all: true, confirmBaselines: true, config, ask: async () => 'accept' });
  expect(outcome).toMatchObject({ exitCode: 0, written: ['/docs/'] });
  expect(savedRoutes()['/docs/']).toMatchObject({ lastSlash: false });
});

it.each([['/docs', '/docs/'], ['http://localhost:1/docs', 'http://localhost:1/docs/']])('knows the baseline of %s for %s', (saved, opened) => {
  const shot = (path: string) => ({ route: { path }, viewport: 400, browser: 'chromium', buffer: Buffer.from('x') }) as ScreenshotResult;
  const manifest = stampBaselineManifest(emptyBaselineManifest(), [shot(saved)]);
  const accum = createFingerprintAccum();
  noteComparedFingerprint(accum, manifest, true, shot(opened));
  expect(accum).toMatchObject({ compared: 1, withFingerprint: 1 });
  const found = { leftOut: new Map<string, string>() } as Discovery;
  noteTakenOut([{ path: saved }], [{ path: opened }], manifest, found);
  expect([...found.leftOut]).toEqual([]);
});

it.each([['/docs', '/docs'], ['/docs', '/docs/'], ['/docs/', '/docs']])('finds the page saved as --routes %s when routes lists %s', async (typed, listed) => {
  start();
  // Each answer of the start page has another token.
  const home = { text: 'Home <i hidden data-token="$random"></i>' };
  const vite = { '/': home, '/docs': home, '/docs/': { text: 'Docs' } };
  const strict = { '/': home, '/docs/': { text: 'Docs' } };
  for (const site of [vite, strict]) {
    app.site = site;
    setUp('files', { routes: ['/'] });
    await save('files');
    await save('--routes', typed);
    setUp('files', { routes: ['/', listed] });
    expect(await run('files'), listed).toMatchObject({ exit: 0, summary: { total: 2, passed: 2 } });
    await save('files');
    app.site = { ...site, '/docs/': { text: 'Broken' } };
    expect(statusOf(await run('files'), typed)).toBe('regression');
    app.site = { '/': home };
    expect(errorOf(await run('files'), typed)).toContain('404');
  }
});

it('opens a listed page as it is listed when both forms are pages', async () => {
  start();
  app.site = { '/': { text: 'Home' }, '/docs': { status: 404 }, '/docs/': { text: 'Docs' } };
  setUp('files', { routes: ['/'] });
  await save('files');
  await save('--routes', '/docs');
  app.site['/docs'] = { text: 'Another page' };
  setUp('files', { routes: ['/', '/docs'] });
  expect(statusOf(await run('files'), '/docs')).toBe('regression');
  await save('files');
  expect(savedRoutes()['/docs']).toMatchObject({ lastSlash: false });
  expect(await run('files')).toMatchObject({ exit: 0 });
});

it('checks the accessibility of a page with a secret in its address at that address', async () => {
  start();
  app.site = { '/': { text: 'Home' }, '/invite': { status: 403, text: 'No<img src="x.png">' }, '/invite?token=sekret123': { text: 'Welcome' } };
  setUp('files', { routes: ['/', '/invite?token=sekret123'] });
  await save('files');
  app.site['/invite?token=sekret123'] = { text: 'Welcome, new' };
  const config = await load('files');
  config.plugins = [createAccessibilityPlugin({ failOnViolation: true, rules: ['image-alt'] } as never)];
  const reportDir = join(app.dir, 'frontguard-report');
  const result = await runPipeline(config, { ...quiet, onComplete: (done) => new HTMLReporter().writeReport(done, reportDir) });
  const page = result.diffs.find(({ status }) => status === 'regression')!.route.path;
  const review = () => runReview({ cwd: app.dir, reportDir, all: true, confirmBaselines: true, config });
  config.routes = ['/'];
  expect(await review()).toMatchObject({ exitCode: 2, message: expect.stringContaining('has a secret and is not in routes') });
  config.routes = ['/', '/invite?token=sekret123'];
  expect(await review()).toMatchObject({ exitCode: 0, written: [page] });
  expect(page).not.toContain('sekret123');
});

it('saves a monitored page with a secret in its address, when routes has the address', async () => {
  start();
  app.site = { '/': { text: 'Home' }, '/invite?token=sekret123': { text: 'Welcome' }, '/invite': { status: 403, text: 'No<img src="x.png">' } };
  setUp('files', { routes: ['/', '/invite?token=sekret123'] });
  const config = await load('files');
  config.plugins = [createAccessibilityPlugin({ failOnViolation: true, rules: ['image-alt'] } as never)];
  const listed = config.routes;
  const monitor = createMonitorPlugin({ urls: [`${config.baseUrl}/invite?token=sekret123`] });
  const reportDir = join(app.dir, 'frontguard-report');
  await runPipeline({ ...config, routes: undefined, plugins: [monitor, ...config.plugins] }, { ...quiet, onComplete: (done) => new HTMLReporter().writeReport(done, reportDir) });
  const review = () => runReview({ cwd: app.dir, reportDir, all: true, confirmBaselines: true, config });
  config.routes = undefined;
  expect(await review()).toMatchObject({ exitCode: 2, message: expect.stringContaining('add the path with its whole query to routes, and then run `monitor`') });
  config.routes = listed;
  expect(await review()).toMatchObject({ exitCode: 0, written: [`${config.baseUrl}/invite`] });
});

it('says that a listed page is gone when its baseline was made from that very form', async () => {
  start();
  app.site = { '/': { links: ['/docs/'] }, '/docs': { text: 'Docs' }, '/docs/': { text: 'Docs' } };
  setUp('crawl');
  await save('crawl');
  setUp('routes', { routes: ['/', '/docs'] });
  await save('routes');
  expect(savedRoutes()['/docs/']).toMatchObject({ lastSlash: false });
  delete app.site['/docs'];
  const gone = await run('routes');
  expect(gone.exit).toBe(2);
  expect(errorOf(gone, '/docs/')).toContain('404');
});

it('compares the listed form when a host answers both with 404', async () => {
  start();
  app.site = { '/': { links: ['/docs/'] }, '/docs': { text: 'Docs' }, '/docs/': { text: 'Docs' } };
  setUp('crawl');
  await save('crawl');
  // The baseline shows `/docs/`. Now only `/docs` draws the page, and the host says 404 for every page of the app.
  app.site['/docs'] = { text: 'Docs', status: 404 };
  app.site['/docs/'] = { text: 'Not found', status: 404 };
  setUp('routes', { routes: ['/', '/docs'] });
  expect(statusOf(await run('routes'), '/docs/')).toBe('pass');
});

it('knows the start page of a dev server by its clock standing still or not', async () => {
  start();
  const home = { links: ['/docs/'], text: 'Home $clock' };
  app.site = { '/': home, '/docs': { text: 'Docs' }, '/docs/': { text: 'Docs' } };
  setUp('crawl', { ignore: [{ selector: 'h1' }] });
  await save('crawl');
  app.site['/docs'] = home;
  setUp('routes', { routes: ['/docs'] });
  // The clock goes on at another answer each time.
  for (const ticks of [0, 1, 2]) {
    app.ticks = ticks;
    expect((await run('routes')).diffs[0]!.route, String(ticks)).toMatchObject({ path: '/docs/', lastSlash: true });
  }
});
