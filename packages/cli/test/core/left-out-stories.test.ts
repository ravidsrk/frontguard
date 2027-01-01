/** A story that the settings leave out: a run names it, a prune says why it goes, and what a run compares stays. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runPruneBaselines } from '../../src/cli/prune-baselines.js';
import { runPipeline } from '../../src/core/pipeline.js';
import { runJudgePipeline } from '../../src/core/pipeline-judge.js';
import type { FrontguardPlugin, RunResult } from '../../src/core/types.js';
import { ConsoleReporter } from '../../src/report/console.js';
import { chance } from '../fixtures/chance.js';
import { app, git, load, quiet, run, save, setUp, start } from '../fixtures/page-app.js';
import { writeFiles } from '../fixtures/helpers.js';

beforeEach(start);
const pages = (): string[] => Object.keys((JSON.parse(git('show', 'frontguard-baselines:manifest.json')) as { routes: object }).routes).sort();
const reasons = (result: RunResult): Record<string, string> => result.notCheckedReasons ?? {};
const checked = (result: RunResult): string[] => result.diffs.map(({ route }) => route.path).sort();

const RUNNERS = {
  storybook: (id: string) => `/iframe.html?id=${id}&viewMode=story`,
  ladle: (id: string) => `/?story=${id}&mode=preview`,
  histoire: (id: string) => `/__sandbox.html?storyId=${id.split('--')[0]}&variantId=${id}`,
};
type Runner = keyof typeof RUNNERS;
const runners = Object.keys(RUNNERS) as Runner[];

/** The stories of the app, such as `button--one`, which has the title `Button` and the name `one`. */
function stories(...ids: string[]): void {
  const all = ids.map((id) => ({ id, title: id[0]!.toUpperCase() + id.split('--')[0]!.slice(1), name: id.split('--')[1]! }));
  app.site = {
    '/': { text: '<b data-storyloaded>story</b>' },
    '/iframe.html': { text: '<p id="storybook-root">story</p>' },
    '/__sandbox.html': { text: 'story' },
    '/index.json': { json: { v: 5, entries: Object.fromEntries(all.map((story) => [story.id, { ...story, type: 'story', importPath: './b.stories.ts' }])) } },
    '/meta.json': { json: { stories: Object.fromEntries(all.map(({ id, title, name }) => [id, { name, levels: [title] }])) } },
    '/histoire.json': { json: { stories: [...new Set(all.map(({ title }) => title))].map((title) => ({ id: title.toLowerCase(), title, variants: all.filter((story) => story.title === title).map(({ id, name }) => ({ id, title: name })) })) } },
  };
}
const settings = (runner: Runner, extra: object = {}): void =>
  writeFiles(app.dir, { 'frontguard.config.json': JSON.stringify({ baseUrl: app.baseUrl, viewports: [400], browsers: ['chromium'], pageTimeout: 1500, [runner]: { url: app.baseUrl, ...extra } }) });
async function prune(confirmGone = false, configPath?: string): Promise<{ exit: number; text: string }> {
  const text: string[] = [];
  const exit = await runPruneBaselines({ cwd: app.dir, apply: true, confirmGone, ...(configPath ? { configPath } : {}), stdout: (line) => text.push(line) });
  return { exit, text: text.join('\n') };
}

describe.each(runners)('a story of %s', (runner) => {
  const path = RUNNERS[runner];
  beforeEach(async () => {
    stories('button--one', 'button--two', 'card--one');
    setUp('routes', { routes: undefined, [runner]: { url: app.baseUrl } });
    await save('routes');
    expect(pages()).toHaveLength(3);
  });

  it('is named when a setting leaves it out, and pruned with that reason', async () => {
    settings(runner, { stories: ['Button/*'], exclude: ['button--two'] });
    const result = await run('routes');
    expect(result.exit).toBe(0);
    expect(checked(result)).toEqual([path('button--one')]);
    expect(reasons(result)).toEqual({ [path('button--two')]: `${runner}.exclude leaves it out`, [path('card--one')]: `${runner}.stories does not name it` });
    const lines: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((...args) => void lines.push(args.join(' ')));
    void new ConsoleReporter().onComplete(result);
    log.mockRestore();
    expect(lines.join('\n')).toContain(`because ${runner}.exclude leaves it out: ${path('button--two')}`);

    const { exit, text } = await prune();
    expect(exit).toBe(0);
    expect(text).toMatch(new RegExp(`button--two\\S* 400 chromium \\w+, because ${runner}\\.exclude leaves it out`));
    expect(text).toMatch(new RegExp(`card--one\\S* 400 chromium \\w+, because ${runner}\\.stories does not name it`));
    expect(pages()).toEqual([path('button--one')]);
    expect(text).toContain('Stories with frontguard.skip are in the index too, so their baselines stay.');
  });

  it('is an error when none is left, and then nothing is pruned', async () => {
    settings(runner, { stories: ['Typo/*'] });
    const result = await run('routes');
    expect(result.exit).toBe(2);
    expect(result.diffs[0]!.error).toContain(`leave out every story`);
    const { text } = await prune();
    expect(text).toContain('leave out every story');
    expect(text).toContain('Stale shots: none');
    expect(pages()).toHaveLength(3);
  });

  it('stays when a plugin puts it back', async () => {
    const id = 'card--one';
    writeFiles(app.dir, { 'with-plugin.mjs': `export default { baseUrl: ${JSON.stringify(app.baseUrl)}, viewports: [400], ${runner}: { url: ${JSON.stringify(app.baseUrl)}, exclude: ['Card'] }, plugins: [{ name: 'x', afterDiscover: (routes) => routes }] }` });
    const config = await load('routes');
    config[runner]!.exclude = ['Card'];
    config.plugins = [{ name: 'x', afterDiscover: (routes) => [...routes, { ...routes[0]!, path: path(id) }] } as FrontguardPlugin];
    const result = await runPipeline(config, quiet);
    expect(checked(result)).toContain(path(id));
    expect(reasons(result)).toEqual({});
    expect((await prune(false, 'with-plugin.mjs')).text).toContain(`${runner}.exclude leaves them out, but a plugin can add them again`);
    expect(pages()).toContain(path(id));
  });
});

it('a story that its own settings skip is named, and keeps its baseline', async () => {
  stories('button--one', 'button--two');
  setUp('routes', { routes: undefined, ladle: { url: app.baseUrl } });
  await save('routes');
  const { stories: all } = app.site!['/meta.json']!.json as { stories: Record<string, object> };
  Object.assign(all['button--two']!, { meta: { frontguard: { skip: true } } });
  expect(reasons(await run('routes'))).toEqual({ [RUNNERS.ladle('button--two')]: 'frontguard.skip is set on it' });
  await prune();
  expect(pages()).toHaveLength(2);
});

const [from = 1, to = 9] = (process.env.FRONTGUARD_MODEL_SEEDS ?? '').split('-').filter(Boolean).map(Number);
it.each(Array.from({ length: to - from + 1 }, (_, i) => from + i))('random stories and patterns: seed %i', async (seed) => {
  const { some, is, one } = chance(seed);
  const runner = one(runners);
  const IDS = ['button--one', 'button--two', 'card--one', 'card--two', 'menu--one'];
  stories(...IDS);
  setUp('routes', { routes: undefined, [runner]: { url: app.baseUrl } });
  await save('routes');
  const all = pages();
  const now = some(IDS, 0.8);
  stories(...now);
  const PATTERNS = ['Button', 'button--*', '*/one', 'Card/*', 'card--two', 'Menu/one', '**', 'x'];
  settings(runner, { ...(is(0.5) ? { stories: some(PATTERNS, 0.4) } : {}), exclude: some(PATTERNS.slice(0, 6), 0.3) });
  const result = await run('routes');
  const context = JSON.stringify({ seed, runner, now, reasons: reasons(result) });
  if (result.exit === 2) {
    expect(result.diffs[0]!.error, context).toMatch(/leave out every story/);
    await prune();
    expect(pages(), context).toEqual(all);
    return;
  }
  const compared = checked(result);
  const left = Object.keys(reasons(result));
  expect([...compared, ...left].sort(), context).toEqual(all);
  await prune(is(0.5));
  expect(compared.filter((page) => !pages().includes(page)), context).toEqual([]);
}, 60_000);

it('judge mode names patterns that match nothing, and does not judge a page that is left out', async () => {
  app.site = { '/': { links: ['/a'] }, '/a': {} };
  setUp('crawl', { discover: { startUrl: '/', exclude: ['/a', '^/typo/.*'] }, ai: { provider: 'openai' } });
  vi.stubGlobal('fetch', async () => new Response('{"error":{"message":"no"}}', { status: 400 }));
  await runJudgePipeline(await load('crawl'), quiet);
  const warned = app.printed.filter((line) => line.includes('leaves out nothing'));
  expect(warned).toHaveLength(1);
  expect(warned[0]).toContain('"^/typo/.*"');

  const config = await load('crawl');
  config.discover!.exclude = ['/'];
  const { judgements } = await runJudgePipeline(config, quiet);
  vi.unstubAllGlobals();
  expect(judgements!.map(({ error }) => error).join()).toContain('leaves out every page');
});

// R-1091
it.each(runners)('keeps a story of %s whose id has letters outside ASCII, and prunes one that is gone', async (runner) => {
  const path = RUNNERS[runner];
  stories('größe--one', 'größe--two', 'кнопка--one', 'button--one');
  setUp('routes', { routes: undefined, [runner]: { url: app.baseUrl } });
  await save('routes');
  const saved = ['größe--one', 'größe--two', 'кнопка--one', 'button--one'].map(path).sort();
  expect(pages()).toEqual(saved);
  expect((await prune()).text).toContain('Stale shots: none');
  expect(pages()).toEqual(saved);
  expect((await run('routes')).exit).toBe(0);
  settings(runner, { exclude: ['größe--two'] });
  expect((await prune()).text).toMatch(new RegExp(`größe--two\\S* 400 chromium \\w+, because ${runner}\\.exclude leaves it out`));
  settings(runner);
  stories('größe--one', 'button--one');
  await prune();
  expect(pages()).toEqual(['größe--one', 'button--one'].map(path).sort());
});
