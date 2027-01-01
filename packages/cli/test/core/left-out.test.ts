/** `discover.exclude`: what a run checks, what it calls left out, and what a prune removes have to agree. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runPruneBaselines } from '../../src/cli/prune-baselines.js';
import { checkConfig } from '../../src/cli/doctor.js';
import type { RunResult } from '../../src/core/types.js';
import { runPipeline } from '../../src/core/pipeline.js';
import { buildConfig } from '../../src/cli/index.js';
import { resultExitCode } from '../../src/report/verdict.js';
import { isLeftOut, excludeSetting } from '../../src/discovery/left-out.js';
import { chance } from '../fixtures/chance.js';
import { app, errorOf, git, quiet, run, save, setUp, start, type SitePage } from '../fixtures/page-app.js';
import { writeFiles } from '../fixtures/helpers.js';

const LEFT_OUT = 'discover.exclude leaves it out';
const pages = (): string[] => Object.keys((JSON.parse(git('show', 'frontguard-baselines:manifest.json')) as { routes: object }).routes);
const checked = (result: RunResult): string[] => [...new Set(result.diffs.map(({ route }) => route.path))].sort();
const leftOut = (result: RunResult): string[] => Object.entries(result.notCheckedReasons ?? {}).filter(([, why]) => why === LEFT_OUT).map(([page]) => page).sort();
const settings = (extra: object): void =>
  writeFiles(app.dir, { 'frontguard.config.json': JSON.stringify({ baseUrl: app.baseUrl, viewports: [400], browsers: ['chromium'], pageTimeout: 1500, ...extra }) });
async function prune(confirmGone = false): Promise<string> {
  const text: string[] = [];
  await runPruneBaselines({ cwd: app.dir, apply: true, confirmGone, stdout: (line) => text.push(line) });
  return text.join('\n');
}

beforeEach(start);

// R-1047
it('says how to save the other pages when one that the search found never opens', async () => {
  app.site = { '/': { links: ['/loop', '/a'] }, '/a': {}, '/loop': { to: '/loop' } };
  setUp('crawl');
  await expect(save('crawl')).rejects.toThrow(/captures? failed\nTo save the other pages, leave \/loop out with discover\.exclude: \[/);
});

/** A server that keeps folders under their name with a slash. */
const folders = (): Record<string, SitePage> => ({
  '/': { links: ['/docs', '/docs/one/', '/a'], text: 'Home' },
  '/a': {},
  '/docs': { to: '/docs/', status: 301 },
  '/docs/': { links: ['/docs/one'] },
  '/docs/one': { to: '/docs/one/', status: 301 },
  '/docs/one/': {},
});

describe('a page whose name has a last slash', () => {
  beforeEach(async () => {
    app.site = folders();
    setUp('crawl');
    await save('crawl');
    expect(pages().sort()).toEqual(['/', '/a', '/docs/', '/docs/one/']);
  });

  it('is left out the same way when it works and when it is gone', async () => {
    settings({ discover: { startUrl: '/', exclude: ['/docs/*'] } });
    const works = await run('crawl');
    delete app.site!['/docs'];
    delete app.site!['/docs/'];
    const gone = await run('crawl');
    for (const result of [works, gone]) {
      expect(checked(result)).toEqual(['/', '/a']);
      expect(leftOut(result)).toEqual(['/docs/', '/docs/one/']);
    }
    settings({ discover: { startUrl: '/' } });
    expect((await run('crawl')).exit).toBe(2);
  });

  it('keeps its baseline while a run compares it', async () => {
    settings({ discover: { startUrl: '/', exclude: ['^/docs/one$'] } });
    expect(leftOut(await run('crawl'))).toEqual(['/docs/one/']);
    await prune();
    expect(pages().sort()).toEqual(['/', '/a', '/docs/']);
    expect(checked(await run('crawl'))).toEqual(['/', '/a', '/docs/']);
  });

  it('is left out by the pattern that the advice names', async () => {
    app.site!['/']!.links!.push('/v1.2', '/v1_2');
    Object.assign(app.site!, { '/v1.2': {}, '/v1_2': { to: '/v1_2/', status: 301 }, '/v1_2/': {}, '/v1.2/': {} });
    app.site!['/v1.2'] = { to: '/v1.2/', status: 301 };
    settings({ discover: { startUrl: '/' } });
    const error = await run('crawl').then((result) => result.diffs.map((diff) => diff.error).join('\n'), String);
    const exclude = JSON.parse(/discover\.exclude: (\[.*?"\])/.exec(error)?.[1] ?? 'null') as string[];
    expect(exclude, error).toHaveLength(1);
    settings({ discover: { startUrl: '/', exclude } });
    const result = await run('crawl');
    expect(checked(result).filter((page) => page.includes('v1'))).toHaveLength(1);
  });
});

it('the start page can be left out, and its links are still followed', async () => {
  app.site = folders();
  setUp('crawl', { discover: { startUrl: '/' } });
  await save('crawl');
  settings({ discover: { startUrl: '/', exclude: ['^/$'] } });
  const result = await run('crawl');
  expect(checked(result)).toEqual(['/a', '/docs/', '/docs/one/']);
  expect(leftOut(result)).toEqual(['/']);
  await prune();
  expect(pages()).not.toContain('/');
});

it('a run with nothing left to check fails', async () => {
  app.site = folders();
  for (const [source, extra] of [['crawl', { startUrl: '/' }], ['files', {}]] as const) {
    setUp(source, { discover: { ...extra, exclude: ['/'] } });
    if (source === 'crawl') settings({ discover: { startUrl: '/' } });
    if (source === 'crawl') await save(source);
    settings({ discover: { ...extra, exclude: ['/'] } });
    const result = await run(source);
    expect(result.exit).toBe(2);
    expect(result.diffs[0]!.error).toContain('discover.exclude leaves out every page');
    await expect(save(source)).rejects.toThrow('leaves out every page');
    if (source !== 'crawl') continue;
    const before = pages();
    expect(await prune()).toContain('To remove the baselines of all of them, add --confirm-gone');
    expect(pages()).toEqual(before);
  }
});

it('a page that a plugin puts back is compared, and its baseline stays', async () => {
  app.site = folders();
  setUp('crawl');
  await save('crawl');
  settings({ discover: { startUrl: '/', exclude: ['^/a$'] } });
  const plugin = `export default { baseUrl: ${JSON.stringify(app.baseUrl)}, viewports: [400], discover: { startUrl: '/', exclude: ['^/a$'] }, plugins: [{ name: 'x', afterDiscover: (routes) => [...routes, { path: '/a', discoveredVia: 'crawl' }] }] }`;
  writeFiles(app.dir, { 'with-plugin.mjs': plugin });
  const result = await runPipeline(await buildConfig({ config: 'with-plugin.mjs' }), quiet);
  expect(checked(result)).toContain('/a');
  expect(leftOut(result)).toEqual([]);
  const text: string[] = [];
  await runPruneBaselines({ cwd: app.dir, apply: true, configPath: 'with-plugin.mjs', stdout: (line) => text.push(line) });
  expect(pages()).toContain('/a');
  expect(text.join('\n')).toContain('a plugin can add them again');
});

describe('the advice, typed as it is', () => {
  /** Puts the setting that a text names into the config, or into the file that it names. */
  function type(text: string): void {
    const file = /a new file frontguard\.config\.json: (\{.*?\}\})/.exec(text)?.[1];
    const setting = /"discover": (\{.*?\}) in your config/.exec(text)?.[1];
    const inList = /discover\.exclude: (\[.*?"\])/.exec(text)?.[1];
    if (file) writeFiles(app.dir, { 'frontguard.config.json': file });
    else if (setting) settings({ discover: JSON.parse(setting) as object });
    else settings({ discover: { startUrl: '/', exclude: JSON.parse(inList!) as string[] } });
  }

  it.each(['crawl', 'files', 'no config'] as const)('leaves out one page of another branch: %s', async (kind) => {
    const files = (names: string[]) => (kind === 'files' ? { 'next.config.js': '', ...Object.fromEntries(names.map((name) => [`app${name}/page.tsx`, ''])) } : {});
    app.site = { '/': { links: ['/a'] }, '/a': {}, '/alone': {} };
    writeFiles(app.dir, { 'x.txt': 'x', ...files(['', '/a', '/alone']) });
    if (kind !== 'no config') settings(kind === 'crawl' ? { discover: { startUrl: '/' } } : {});
    git('add', '-A');
    git('commit', '-qm', 'app');
    git('branch', '-M', 'main');
    git('checkout', '-qb', 'feat');
    app.site['/new'] = {};
    app.site['/']!.links = ['/a', '/new'];
    writeFiles(app.dir, { 'other.txt': 'x', ...files(['/new']) });
    git('add', '-A');
    git('commit', '-qm', 'feat');
    const options = kind === 'no config' ? { url: app.baseUrl } : {};
    const check = async () => {
      const result = await runPipeline(await buildConfig(options), quiet);
      return { ...result, exit: resultExitCode(result) };
    };
    const { updateBaselines } = await import('../../src/core/pipeline.js');
    await updateBaselines(await buildConfig(options), quiet);
    // Without the branch, nothing proves that the page is new there.
    git('checkout', '-q', 'main');
    git('checkout', '-qb', 'work');
    writeFiles(app.dir, { 'other.txt': 'y' });
    git('add', '-A');
    git('commit', '-qm', 'work');
    delete app.site['/new'];
    app.site['/']!.links = ['/a'];
    const before = await check();
    expect(before.exit).toBe(2);
    type(errorOf(before, '/new'));
    const after = await check();
    expect(after.exit, JSON.stringify(after.diffs.map(({ route, viewport, status, error, diffPercentage }) => [route.path, viewport, status, error, diffPercentage]))).toBe(0);
    expect(leftOut(after)).toEqual(['/new']);
    // The way to find pages is the same as before: nothing links to this one.
    expect(checked(after)).toEqual(kind === 'files' ? ['/', '/a', '/alone'] : ['/', '/a']);
  });

  it('does not count for a page that the config lists: it is always checked', async () => {
    app.site = { '/v1.2': {} };
    setUp('--routes');
    settings({ routes: ['/v1.2'], discover: { exclude: ['^/v1[.]2$'] } });
    await save('routes');
    expect(checked(await run('routes'))).toEqual(['/v1.2']);
    await prune();
    expect(pages()).toEqual(['/v1.2']);
  });
});

it('a pattern that matches no page is named, in a run and by the doctor', async () => {
  app.site = { '/': { links: ['/a', '/api/x', '/b'] }, '/a': {}, '/b': {} };
  for (const source of ['crawl', 'files'] as const) {
    setUp(source, { discover: { ...(source === 'crawl' ? { startUrl: '/' } : {}), exclude: ['/a', '^/typo/.*'] } }, ['/', '/a', '/b']);
    app.printed = [];
    await run(source);
    const warned = app.printed.filter((line) => line.includes('leaves out nothing'));
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain('"^/typo/.*"');
    expect(warned[0]).toContain('It can stay if it is for pages that appear only at times');
    expect(warned[0]).not.toContain('remove');
  }
  expect(await checkConfig(app.dir)).toMatchObject({ status: 'warn', message: expect.stringContaining('"^/typo/.*"') as string });
  settings({ discover: { exclude: ['/a'] } });
  expect(await checkConfig(app.dir)).toMatchObject({ status: 'pass' });
  settings({ routes: ['/'], discover: { exclude: ['/a'] } });
  expect(await checkConfig(app.dir)).toMatchObject({ status: 'warn', message: expect.stringContaining('routes') as string });
});

const [from = 1, to = 12] = (process.env.FRONTGUARD_MODEL_SEEDS ?? '').split('-').filter(Boolean).map(Number);
describe('random sites and patterns', () => {
  it.each(Array.from({ length: to - from + 1 }, (_, i) => from + i))('seed %i', async (seed) => {
    const { is, one, some } = chance(seed);
    vi.stubEnv('CI', '');
    const NAMES = ['/docs', '/docs/one', '/docs/two', '/a', '/ab', '/a.b', '/shop', '/shop/x'];
    const paths = some(NAMES, 0.6);
    const isFolder = new Set(some(paths, 0.5));
    const link = (path: string): string => path + (is(0.3) ? '/' : '') + (is(0.1) ? '?q=1' : '') + (is(0.1) ? '#top' : '');
    const site: Record<string, SitePage> = { '/': { links: [...paths.map(link), ...some(['/#/one', '/#/two/'], 0.3)], text: 'Home' } };
    for (const path of paths) {
      if (isFolder.has(path)) site[path] = { to: `${path}/`, status: 301 };
      site[`${path}/`] = isFolder.has(path) ? { links: some(paths, 0.3).map(link) } : { to: path };
      if (!isFolder.has(path)) site[path] = { links: some(paths, 0.3).map(link) };
    }
    if (is(0.2) && paths.length > 0) site['/old'] = { to: one(paths) };
    if (site['/old']) site['/']!.links!.push('/old');
    app.site = site;
    const startUrl = is(0.2) && paths.length > 0 ? link(one(paths)).replace('#top', '') : '/';
    setUp('crawl', { discover: { startUrl } });
    await save('crawl');
    const all = pages();

    const isAdvice = is(0.5) && all.length > 1;
    const target = one(all);
    const exclude = isAdvice
      ? (JSON.parse(/discover\.exclude: (.*)$/.exec(excludeSetting(target, all, { baseUrl: app.baseUrl, discover: { maxDepth: 3, maxRoutes: 50, exclude: [] } }))![1]!) as string[])
      : some(['/docs/*', '^/docs/$', '^/docs$', '/docs/', '^/$', '/a', '^/a.*', '/shop/**', '*/', '^/#/.*', '/#/one', '/two$', '\\?q', '^/(a|shop)/?$', '/old', '*b'], 0.2);
    settings({ discover: { startUrl, exclude } });
    const gone = some(Object.keys(site).filter((path) => path !== '/' && !path.startsWith(startUrl.split('?')[0]!)), is(0.4) ? 0.3 : 0);
    for (const path of gone) delete site[path];
    const context = JSON.stringify({ seed, exclude, startUrl, all, gone, site });

    const result = await run('crawl');
    if (/leaves out every page/.test(result.diffs[0]?.error ?? '')) {
      expect(all.filter((page) => !isLeftOut(page, { baseUrl: app.baseUrl, discover: { maxDepth: 3, maxRoutes: 50, exclude } } as never) && !gone.some((path) => page.startsWith(path))), context).toEqual([]);
      return;
    }
    const compared = checked(result);
    const left = leftOut(result);
    expect(compared.filter((page) => left.includes(page)), context).toEqual([]);
    // Every page with a baseline is compared or named.
    expect(all.filter((page) => !compared.includes(page) && !(result.notChecked ?? []).includes(page)), context).toEqual([]);
    if (isAdvice) expect(left, context).toEqual([target]);
    // A page that a run could not open is no pass.
    const broken = compared.filter((page) => result.diffs.some((diff) => diff.route.path === page && diff.status === 'error'));
    if (broken.length > 0) expect(result.exit, context).toBe(2);

    await prune(is(0.5));
    const kept = pages();
    expect(compared.filter((page) => all.includes(page) && !broken.includes(page) && !kept.includes(page)), `pruned. ${context}`).toEqual([]);
  }, 90_000);
});
