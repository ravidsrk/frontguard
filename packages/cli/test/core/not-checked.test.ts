/** No page with a baseline is left out of a run in silence, whatever the crawl, the config or a plugin do. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runPruneBaselines } from '../../src/cli/prune-baselines.js';
import { runReview, writeReviewManifest } from '../../src/cli/review-command.js';
import { runPipeline, updateBaselines } from '../../src/core/pipeline.js';
import type { FrontguardPlugin, RunResult } from '../../src/core/types.js';
import { createMonitorPlugin } from '../../src/plugins/monitor.js';
import { createTextSnapshotPlugin } from '../../src/plugins/text-snapshot.js';
import { app, errorOf, git, load, quiet, run, save, setUp, start, statusOf } from '../fixtures/page-app.js';
import { writeFiles } from '../fixtures/helpers.js';
import { setLogLevel } from '../../src/utils/logger.js';

const pages = (): string[] => Object.keys((JSON.parse(git('show', 'frontguard-baselines:manifest.json')) as { routes: object }).routes).sort();
const commits = (): number => Number(git('rev-list', '--count', 'frontguard-baselines'));
const reasons = (result: RunResult): Record<string, string> => result.notCheckedReasons ?? {};
async function prune(options: object = {}): Promise<{ exit: number; text: string }> {
  const lines: string[] = [];
  const exit = await runPruneBaselines({ cwd: app.dir, apply: true, stdout: (text) => lines.push(text), ...options });
  return { exit, text: lines.join('\n') };
}
const settings = (extra: object): void => {
  writeFiles(app.dir, { 'frontguard.config.json': JSON.stringify({ baseUrl: app.baseUrl, viewports: [400], browsers: ['chromium'], pageTimeout: 1500, discover: { startUrl: '/' }, ...extra }) });
  git('add', '-A');
  git('commit', '-qm', 'settings');
};
const commit = (files: Record<string, string>): void => {
  writeFiles(app.dir, files);
  git('add', '-A');
  git('commit', '-qm', 'change');
};

beforeEach(start);

describe('onlyChanged', () => {
  it.each([['crawl', 404, 'and has no link'], ['crawl', 404, ''], ['crawl', 500, ''], ['files', 404, ''], ['files', 500, '']] as const)('does not skip a page found by %s that answers %i %s', async (source, status, noLink) => {
    git('checkout', '-qb', 'main');
    app.site = { '/': { links: ['/b', '/c'] }, '/b': {}, '/c': {} };
    commit({ 'package.json': '{"dependencies":{"next":"15","react":"19"}}', 'app/layout.tsx': 'export default 1' });
    setUp('files', { onlyChanged: true, ...(source === 'crawl' ? { discover: { startUrl: '/' } } : {}) }, ['/', '/b', '/c']);
    await save(source);
    git('checkout', '-qb', 'work');
    commit({ 'app/c/page.tsx': 'export default 2' });
    expect((await run(source)).notChecked?.sort()).toEqual(['/', '/b']);
    app.site['/b'] = { status };
    if (noLink) app.site['/'] = { links: ['/c'] };
    const result = await run(source);
    expect(result.notChecked).toEqual(['/']);
    expect(errorOf(result, '/b')).toContain(`HTTP ${status}`);
    expect(result.exit).toBe(2);
  });
});

describe('the folder of a crawl', () => {
  it('is the whole host when baseUrl leads out of its folder', async () => {
    app.site = { '/docs': { to: '/en' }, '/en': { links: ['/about'] }, '/about': {} };
    setUp('crawl', { baseUrl: `${app.baseUrl}/docs`, discover: undefined });
    await save('crawl');
    expect(pages()).toContain('/about');
    app.site['/en'] = {};
    app.site['/about'] = { status: 404 };
    expect(errorOf(await run('crawl'), '/about')).toContain('HTTP 404');
    expect((await prune({ confirmGone: true })).text).toMatch(/removed from the tip:\n {2}\/about/);
  });

  it('names a page that is outside of it now', async () => {
    app.site = { '/': { links: ['/docs', '/about'] }, '/docs': {}, '/about': {} };
    setUp('crawl');
    await save('crawl');
    settings({ baseUrl: `${app.baseUrl}/docs`, discover: undefined });
    const result = await run('crawl');
    expect(reasons(result)).toEqual({ '/': expect.stringContaining('outside /docs/'), '/about': 'it is outside /docs/, where the crawl looks for pages' });
    const { text } = await prune();
    expect(text).toContain('Kept, because it is outside /docs/');
    expect(pages()).toEqual(['/', '/about', '/docs']);
  });
});

/** Everything that an error tells people to do has to work as it is written. */
describe('the advice for a page that is gone', () => {
  /** A page `/new` of the branch feat, and what main and the app look like then. */
  async function newOnFeat(answer: object = { status: 404 }): Promise<void> {
    app.site = { '/': { links: ['/a'] }, '/a': {} };
    git('checkout', '-qb', 'main');
    writeFiles(app.dir, { 'package.json': '{"dependencies":{"express":"5"}}', 'server.js': 'one\n' });
    setUp('crawl');
    await save('crawl');
    git('checkout', '-qb', 'feat');
    commit({ 'routes/new.js': 'the page' });
    app.site = { '/': { links: ['/a', '/new'] }, '/a': {}, '/new': {} };
    await save('crawl');
    git('checkout', '-q', 'main');
    app.site = { '/': { links: ['/a'] }, '/a': {}, '/new': answer };
  }
  /** Runs the command that the text names, with the options that it names. */
  async function type(text: string): Promise<void> {
    const command = /`npx -p @frontguard\/cli frontguard prune-baselines((?: --[a-z-]+)+)`/.exec(text);
    expect(command, text).not.toBeNull();
    const options = command![1]!.trim().split(' ');
    expect(options.filter((option) => !['--apply', '--confirm-gone'].includes(option))).toEqual([]);
    expect((await prune({ apply: options.includes('--apply'), confirmGone: options.includes('--confirm-gone') })).exit).toBe(0);
  }

  it('works for a page of another branch, when no file proves that it is new there', async () => {
    await newOnFeat();
    const error = errorOf(await run('crawl'), '/new');
    expect(error).toContain('saved on branch feat, which is not merged');
    // A prune without the option keeps it, and says which option it needs.
    expect((await prune()).text).toContain('Add --confirm-gone');
    expect(pages()).toContain('/new');
    const named = /discover\.exclude: (\[.*?"\])/.exec(error!)!;
    settings({ discover: { startUrl: '/', exclude: JSON.parse(named[1]!) } });
    expect((await run('crawl')).exit).toBe(0);
    settings({});
    expect((await run('crawl')).exit).toBe(2);
    await type(error!);
    expect(pages()).toEqual(['/', '/a']);
    expect((await run('crawl')).exit).toBe(0);
  });

  it('leaves out only that page, and says which pages a setting leaves out', async () => {
    await newOnFeat();
    app.site!['/'] = { links: ['/a', '/news', '/news/today'] };
    Object.assign(app.site!, { '/news': {}, '/news/today': {} });
    await save('crawl');
    const error = errorOf(await run('crawl'), '/new');
    settings({ discover: { startUrl: '/', exclude: JSON.parse(/discover\.exclude: (\[.*?"\])/.exec(error)![1]!) } });
    app.site!['/news'] = { text: 'It is broken '.repeat(30) };
    const result = await run('crawl');
    expect(statusOf(result, '/news')).toBe('regression');
    expect(reasons(result)).toEqual({ '/new': 'discover.exclude leaves it out' });
    // A person wrote a pattern that takes more than they meant.
    settings({ discover: { startUrl: '/', exclude: ['/new'] } });
    expect(reasons(await run('crawl'))).toEqual(Object.fromEntries(['/new', '/news', '/news/today'].map((page) => [page, 'discover.exclude leaves it out'])));
    expect((await prune({ apply: false })).text).toMatch(/\/news 400 chromium \w+, because discover\.exclude leaves it out/);
  }, 60_000); // Six runs.

  it('works when that branch is merged', async () => {
    await newOnFeat();
    expect(errorOf(await run('crawl'), '/new')).toContain('merge feat');
    git('merge', '-q', '--no-edit', 'feat');
    app.site = { '/': { links: ['/a', '/new'] }, '/a': {}, '/new': {} };
    await save('crawl');
    expect((await run('crawl')).exit).toBe(0);
  });

  it.each([
    ['both branches changed a file', () => { commit({ 'routes/new.js': 'another' }); }, 'can be merged in part'],
    ['the commit is not here', () => { git('branch', '-qD', 'feat'); git('reflog', 'expire', '--expire=now', '--all'); git('gc', '-q', '--prune=now'); }, 'fetch-depth: 0'],
    ['its branch is merged', () => { git('merge', '-q', '--no-edit', 'feat'); }, 'If it is gone on purpose'],
  ])('works when %s', async (_name, change, words) => {
    await newOnFeat();
    change();
    const error = errorOf(await run('crawl'), '/new');
    expect(error).toContain(words);
    await type(error!);
    expect(pages()).toEqual(['/', '/a']);
    expect((await run('crawl')).exit).toBe(0);
  });

  it('works for a page that main got after this branch began', async () => {
    await newOnFeat();
    git('checkout', '-qb', 'work');
    git('checkout', '-q', 'main');
    git('merge', '-q', '--ff-only', 'feat');
    git('branch', '-qD', 'feat');
    git('checkout', '-q', 'work');
    commit({ 'mine.txt': 'x' });
    const error = errorOf(await run('crawl'), '/new');
    expect(error).toContain('Merge main into this branch.');
    expect(error).not.toContain('prune-baselines');
    expect((await prune({ confirmGone: true })).text).toContain('Merge main into this branch first');
    expect(pages()).toContain('/new');
    git('merge', '-q', '--no-edit', 'main');
    app.site = { '/': { links: ['/a', '/new'] }, '/a': {}, '/new': {} };
    await save('crawl');
    expect((await run('crawl')).exit).toBe(0);
  });

  it('is in the note of a regression too, when the app answers for a page that it does not have', async () => {
    await newOnFeat({ text: 'Nothing here '.repeat(30) });
    const result = await run('crawl');
    expect(statusOf(result, '/new')).toBe('regression');
    const note = result.diffs.find(({ route }) => route.path === '/new')!.dimensionNote!;
    expect(note).toContain('Nothing here leads to this page.');
    expect(note).toContain('merge feat');
    expect(result.diffs.filter(({ dimensionNote }) => dimensionNote)).toHaveLength(1);
    // The page answers, so a prune alone would find nothing to remove.
    expect(note).toMatch(/gone for good, leave it out with that setting, and then run/);
    settings({ discover: { startUrl: '/', exclude: JSON.parse(/discover\.exclude: (\[.*?"\])/.exec(note)![1]!) } });
    await type(note);
    expect(pages()).toEqual(['/', '/a']);
  });
});

describe('a page of a branch that is not merged', () => {
  beforeEach(async () => {
    app.site = { '/': {}, '/a': {} };
    git('checkout', '-qb', 'main');
    writeFiles(app.dir, { 'package.json': '{"dependencies":{"next":"15","react":"19"}}', 'app/page.tsx': '1' });
    setUp('crawl');
    app.site['/'] = { links: ['/a'] };
    await save('crawl');
    git('checkout', '-qb', 'feat');
    commit({ 'app/new/page.tsx': 'the page' });
    app.site['/'] = { links: ['/a', '/new'] };
    app.site['/new'] = {};
    await save('crawl');
    git('checkout', '-q', 'main');
    app.site['/'] = { links: ['/a'] };
    app.site['/new'] = { status: 404 };
  });
  const reason = 'its baseline was saved on branch feat, which is not merged';

  it('is named on main, and neither fails the run nor gets pruned', async () => {
    const result = await run('crawl');
    expect(result.exit).toBe(0);
    expect(reasons(result)).toEqual({ '/new': reason });
    expect(statusOf(result, '/a')).toBe('pass');
    const { text } = await prune({ confirmGone: true });
    expect(text).toContain(`Kept, because ${reason}:\n  /new`);
    settings({ discover: undefined, routes: ['/', '/a'] });
    expect((await prune()).text).toContain(`Kept, because ${reason}:\n  /new`);
    expect(pages()).toContain('/new');
  });

  it('fails on main with a 500, on its own branch, and once it is merged', async () => {
    app.site!['/new'] = { status: 500 };
    expect((await run('crawl')).exit).toBe(2);
    app.site!['/new'] = { status: 404 };
    git('checkout', '-q', 'feat');
    expect((await run('crawl')).exit).toBe(2);
    git('checkout', '-q', 'main');
    git('merge', '-q', '--squash', 'feat');
    git('commit', '-qm', 'feat (#1)');
    const result = await run('crawl');
    expect(result.exit).toBe(2);
    expect(errorOf(result, '/new')).not.toContain('branch');
  });

  it('fails with a hint when its commit is not in this clone', async () => {
    git('branch', '-qD', 'feat');
    git('reflog', 'expire', '--expire=now', '--all');
    git('gc', '-q', '--prune=now');
    const result = await run('crawl');
    expect(result.exit).toBe(2);
    expect(errorOf(result, '/new')).toMatch(/saved on branch feat from commit \w{7}.*fetch-depth: 0/);
    expect((await prune()).text).toContain('or add --confirm-gone');
    expect(pages()).toContain('/new');
  });
});

it('follows the links of a page, but does not check it, when a redirect leads to an excluded address', async () => {
  app.site = { '/': { links: ['/account', '/b'] }, '/account': { to: '/admin/home' }, '/admin/home': { links: ['/c'] }, '/b': {}, '/c': {} };
  setUp('crawl', { discover: { startUrl: '/', exclude: ['/admin/**'] } });
  await save('crawl');
  expect(pages()).toEqual(['/', '/b']);
});

describe('a page that only a secret tells from another one', () => {
  const invite = (...tokens: string[]): string[] => ['/', ...tokens.map((token) => `/invite?token=${token}`)];
  beforeEach(() => {
    app.site = { '/': {}, '/invite': {} };
  });

  it.each([
    ['one more is listed', ['one'], ['one', 'two'], 2],
    ['one less is listed', ['one', 'two'], ['one'], 1],
    ['a secret is replaced', ['one', 'two'], ['one', 'three'], 1],
  ])('is not taken for a new page when %s', async (_, before, after, renamed) => {
    setUp('routes', { routes: invite(...before) });
    await save('routes');
    settings({ discover: undefined, routes: invite(...after) });
    const result = await run('routes');
    expect(result.exit).toBe(2);
    expect(result.diffs.filter(({ error }) => error?.startsWith('Only a secret in its address'))).toHaveLength(renamed);
    expect(result.diffs.some(({ status }) => status === 'new')).toBe(false);
    await save('routes');
    expect((await run('routes')).exit).toBe(0);
  });

  it('has the baseline that a person accepted from a report', async () => {
    setUp('routes', { routes: ['/'], outputDir: 'report' });
    await save('routes');
    settings({ discover: undefined, routes: invite('one'), outputDir: 'report' });
    mkdirSync('report/images', { recursive: true });
    const report = (result: RunResult): void => {
      writeReviewManifest(result, 'report');
      const { shots } = JSON.parse(readFileSync('report/review.json', 'utf8')) as { shots: { route: string; current: string }[] };
      writeFileSync(join('report', shots.find(({ route }) => route === '/invite')!.current), result.diffs.find(({ route }) => route.path === '/invite')!.currentImage!);
    };
    await runPipeline(await load('routes'), { ...quiet, onComplete: report });
    const out = await runReview({ cwd: app.dir, reportDir: 'report', confirmBaselines: true, all: true, config: await load('routes') });
    expect(out.written).toEqual(['/invite']);
    expect((await run('routes')).exit).toBe(0);
  });

  it('is not asked for without its secret, which can answer 404 while the page is there', async () => {
    const page = '/invite/ghp_abcdefghijklmnopqrstuvwxyz0123456789';
    app.site = { '/': { links: [page, '/b'] }, '/b': {}, [page]: {} };
    setUp('crawl');
    await save('crawl');
    expect(pages()).toEqual(['/', '/b', '/invite/:secret']);
    expect((await run('crawl')).exit).toBe(0);
    app.site['/'] = { links: ['/b'] };
    expect(reasons(await run('crawl'))).toEqual({ '/invite/:secret': expect.stringContaining('has a secret that is not saved') });
    expect((await prune()).text).toContain('cannot open them');
    expect(pages()).toHaveLength(3);
    expect((await prune({ confirmGone: true })).exit).toBe(0);
    expect(pages()).toEqual(['/', '/b']);
  });

  it('is new when it really is', async () => {
    setUp('routes', { routes: invite('one') });
    await save('routes');
    app.site!['/other'] = {};
    settings({ discover: undefined, routes: [...invite('one'), '/other?token=x'] });
    expect((await run('routes')).diffs.map(({ status }) => status).sort()).toEqual(['new', 'pass', 'pass']);
  });

  it('keeps its name in a crawl, which checks each path once', async () => {
    app.site!['/'] = { links: invite('one') };
    setUp('crawl');
    await save('crawl');
    app.site!['/'] = { links: invite('two', 'one') };
    expect((await run('crawl')).diffs.map(({ route, status }) => [route.path, status])).toEqual([['/', 'pass'], ['/invite', 'pass']]);
  });
});

it('says how many links the crawl had no room for', async () => {
  app.site = { '/': { links: Array.from({ length: 120 }, (_, i) => `/p${i}`) } };
  for (let i = 0; i < 120; i++) app.site[`/p${i}`] = {};
  setUp('crawl', { discover: { startUrl: '/', maxRoutes: 2 } });
  await save('crawl');
  expect(reasons(await run('crawl'))).toMatchObject({ '21 more linked pages': 'the crawl stops after 100 addresses' });
});

describe('prune-baselines without a list of pages', () => {
  const prepare = async (): Promise<void> => {
    app.site = { '/': { links: ['/a', '/b', '/c'], text: 'Shop' }, '/a': {}, '/b': {}, '/c': {} };
    setUp('crawl');
    await save('crawl');
  };

  it('removes nothing when most pages are gone, until a person says so', async () => {
    await prepare();
    app.site = { '/': {}, '/a': {} };
    // With one more page gone, only the start page would be left.
    app.site['/b'] = { status: 404 };
    delete app.site['/a'];
    const { exit, text } = await prune();
    expect(exit).toBe(2);
    expect(text).toContain(`Nothing was removed. 3 of 4 pages with a baseline are gone at ${app.baseUrl}`);
    expect(pages()).toHaveLength(4);
    expect((await prune({ apply: false })).exit).toBe(0);
    expect((await prune({ confirmGone: true })).exit).toBe(0);
    expect(pages()).toEqual(['/']);
  });

  it('removes a few without a question', async () => {
    await prepare();
    delete app.site!['/a'];
    expect((await prune()).exit).toBe(0);
    expect(pages()).toEqual(['/', '/b', '/c']);
  });
});

describe('a plugin', () => {
  const withPlugin = async (plugin: Partial<FrontguardPlugin>) => {
    const config = await load('crawl');
    config.plugins = [{ name: 'test', ...plugin }];
    return config;
  };
  beforeEach(() => {
    app.site = { '/': { links: ['/b'] }, '/b': {}, '/invite': {} };
    setUp('crawl');
  });

  it.each(['afterDiscover', 'beforeRender'] as const)('gets no secret of an address into git from %s', async (hook) => {
    const add = { path: '/invite?token=s3cretvalue123' };
    const plugin: Partial<FrontguardPlugin> =
      hook === 'afterDiscover' ? { afterDiscover: (routes) => [...routes, add] } : { beforeRender: (input) => ({ ...input, routes: [...input.routes, add] }) };
    const config = await withPlugin(plugin);
    await updateBaselines(config, quiet);
    expect(pages()).toEqual(['/', '/b', '/invite']);
    expect(git('ls-tree', '-r', '--name-only', 'frontguard-baselines') + git('show', 'frontguard-baselines:manifest.json')).not.toContain('s3cret');
    expect(statusOf(await runPipeline(config, quiet), '/invite')).toBe('pass');
  });

  it('saves the text of a page without the tokens in its links', async () => {
    app.site!['/'] = { links: ['/b', '/invite?token=s3cretvalue123'] };
    const config = await withPlugin(createTextSnapshotPlugin({ aria: true }));
    await updateBaselines(config, quiet);
    const text = git('ls-tree', '-r', '--name-only', 'frontguard-baselines').split('\n').filter((name) => name.endsWith('.aria.txt')).map((name) => git('show', `frontguard-baselines:${name}`)).join('\n');
    expect(text).toContain('/invite?token=[REDACTED]');
    app.site!['/'] = { links: ['/b', '/invite?token=another456'] };
    const { textSnapshots } = await runPipeline(config, quiet);
    expect(textSnapshots?.map(({ status }) => status)).toEqual(['match', 'match', 'match']);
  });

  it.each(['afterDiscover', 'beforeRender'] as const)('is not said to leave out a page that it adds in %s', async (hook) => {
    const add = { path: '/invite?token=s3cretvalue123' };
    const plugin: Partial<FrontguardPlugin> =
      hook === 'afterDiscover' ? { afterDiscover: (routes) => [...routes, add] } : { beforeRender: (input) => ({ ...input, routes: [...input.routes, add] }) };
    const config = await withPlugin(plugin);
    await updateBaselines(config, quiet);
    const result = await runPipeline(config, quiet);
    expect(statusOf(result, '/invite')).toBe('pass');
    expect(result.notChecked).toBeUndefined();
  });

  it('does not take a page with a baseline out in silence', async () => {
    await save('crawl');
    const result = await runPipeline(await withPlugin({ afterDiscover: (routes) => routes.filter(({ path }) => path === '/') }), quiet);
    expect(reasons(result)).toEqual({ '/b': 'a plugin took it out' });
  });
});

describe('a story with a baseline', () => {
  const index = (...ids: string[]): void => {
    const entries = Object.fromEntries(ids.map((id) => [id, { id, type: 'story', title: 'Button', name: id, importPath: './b.stories.ts' }]));
    app.site = { '/': {}, '/index.json': { json: { v: 5, entries } }, '/iframe.html': { text: '<p id="storybook-root">story</p>' } };
  };

  it('is named when it is not in the index any more, and pruned', async () => {
    index('button--one', 'button--two', 'button--three');
    setUp('routes', { routes: undefined, storybook: { url: app.baseUrl } });
    await save('routes');
    const path = (id: string): string => `/iframe.html?id=${id}&viewMode=story`;
    expect(pages()).toContain(path('button--three'));
    index('button--one', 'button--two');
    expect(reasons(await run('routes'))).toEqual({ [path('button--three')]: 'it is not in Storybook any more' });
    const log = vi.spyOn(console, 'log').mockImplementation((...args) => void app.printed.push(args.join(' ')));
    setLogLevel('info');
    expect((await prune()).exit).toBe(0);
    log.mockRestore();
    expect(app.printed.join('\n')).not.toContain('found 0 stories');
    expect(pages()).toEqual([path('button--one'), path('button--two')].sort());
    index('other--one');
    expect((await prune()).exit).toBe(2);
    expect(pages()).toHaveLength(2);
  });
});

it('does not trip over the baseline of a page that `monitor` watches', async () => {
  app.site = { '/': {} };
  setUp('crawl');
  const config = await load('crawl');
  config.plugins = [createMonitorPlugin({ urls: [`${app.baseUrl}/`] })];
  await updateBaselines(config, quiet);
  expect(pages()).toEqual([`${app.baseUrl}/`]);
  await save('crawl');
  const result = await run('crawl');
  expect(result.exit).toBe(0);
  expect(result.notChecked).toBeUndefined();
});

it('makes no commit when a save changes nothing', async () => {
  app.site = { '/': { links: ['/b'] }, '/b': {} };
  setUp('crawl');
  await save('crawl');
  const before = commits();
  await save('crawl');
  expect(commits()).toBe(before);
  app.site['/b'] = { text: 'Something else' };
  await save('crawl');
  expect(commits()).toBe(before + 1);
});

it('signs in with the login in baseUrl, and prints none of it', async () => {
  app.site = { '/': { links: ['/b', '/c', '/d'] }, '/b': {}, '/c': {}, '/d': {} };
  setUp('crawl', { baseUrl: app.baseUrl.replace('://', '://user:pa55word@') });
  await save('crawl');
  delete app.site['/d'];
  const { exit, text } = await prune();
  expect(exit).toBe(0);
  expect(text).not.toContain('pa55word');
  expect(pages()).toEqual(['/', '/b', '/c']);
  expect(app.logins).toContain(`Basic ${Buffer.from('user:pa55word').toString('base64')}`);
});
