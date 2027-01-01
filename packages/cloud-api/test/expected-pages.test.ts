/** What came back from the sandbox, held against what was asked for (R-353). */
import { afterEach, beforeEach, describe as describeBase, expect, it, vi } from 'vitest';
import { approveRun } from '../src/approve-run.js';
import { issueApiKey } from '../src/auth/keys.js';
import { BASELINE_GONE, BASELINE_NOT_RESTORED, judgeResults, renamedPages } from '../src/expected-pages.js';
import { app } from '../src/index.js';
import { screenshotKey } from '../src/storage/screenshots.js';
import { runVerdict } from '../src/outcome.js';
import { parseSandboxCliOutput } from '../src/daytona-runner.js';
import { executeRun } from '../src/run-pipeline.js';
import { runScheduledChecks } from '../src/scheduler.js';
import type { RunResult } from '../src/types.js';
import { image, makeMonitor, makeRun, result, sandboxAnswer, setupApp } from './helpers/d1-app.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const executeInSandbox = vi.hoisted(() => vi.fn());
vi.mock('../src/daytona-runner.js', async (original) => ({ ...(await original<object>()), executeInSandbox }));

const describe = nodeSqliteAvailable ? describeBase : describeBase.skip;
let ctx: Awaited<ReturnType<typeof setupApp>>;
beforeEach(async () => {
  for (const method of ['error', 'warn'] as const) vi.spyOn(console, method).mockImplementation(() => {});
  ctx = await setupApp();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const errorsOf = (results: readonly RunResult[] | null) => results!.map((r) => [r.route, r.status, r.error]);

describe('what a sandbox answered', () => {
  const run = { routes: [{ path: '/' }], viewports: [1440, 375], browsers: ['chromium', 'webkit'] };
  const row = (viewport: number, browser: string, status = 'pass') => ({ ...result('/', status, viewport), browser });
  const all = [row(1440, 'chromium'), row(1440, 'webkit'), row(375, 'chromium'), row(375, 'webkit')];
  const baseline = { route: '/', viewport: 375, browser: 'webkit', r2Key: 'k' };

  it('is left alone when every picture is there', () => {
    expect(judgeResults(run, all, { baselines: [baseline] })).toEqual(all);
  });

  it('gets an error for each picture that is missing, by size and browser', () => {
    expect(judgeResults(run, all.slice(0, 3), undefined).at(-1)).toMatchObject({
      route: '/', viewport: 375, browser: 'webkit', status: 'error', error: 'The sandbox sent no result for this page',
    });
  });

  it('says why the CLI left a page out, when it says so', () => {
    const rows = judgeResults(run, all.slice(0, 2), undefined, [], undefined, { '/': 'the app answered HTTP 404' });
    expect(rows.slice(2).map((r) => r.error)).toEqual(Array(2).fill('This page was not checked, because the app answered HTTP 404'));
  });

  it.each(['new', 'new_baseline', 'odd'])('is no answer when a page with a baseline is %s', (status) => {
    const answer = [...all.slice(0, 3), row(375, 'webkit', status)];
    expect(judgeResults(run, answer, { baselines: [baseline] }).at(-1)).toMatchObject({ status: 'error', error: BASELINE_NOT_RESTORED });
  });

  // R-1197: a monitor kept the login page of a host as its first baseline, and passed.
  it('is no answer when a page without a baseline led to another site', () => {
    const landed = { ...row(375, 'webkit', 'new'), landed: 'https://login.example.com/start' };
    const judged = judgeResults(run, [...all.slice(0, 3), landed], undefined).at(-1);
    expect(judged).toMatchObject({ status: 'error', error: expect.stringMatching(/^This address led to another site, https:\/\/login\.example\.com\/start,/) });
    // Somebody said yes to this one.
    expect(judgeResults(run, [...all.slice(0, 3), { ...landed, status: 'pass' }], { baselines: [baseline] }).at(-1)).toMatchObject({ status: 'pass' });
    expect(parseSandboxCliOutput(JSON.stringify({ diffs: [{ route: '/', viewport: 1440, status: 'new', landed: 'https://x.test/login' }] }))).toMatchObject([{ landed: 'https://x.test/login' }]);
  });

  it('is no answer when its status is unknown', () => {
    expect(judgeResults(run, [...all.slice(0, 3), row(375, 'webkit', 'odd')], undefined).at(-1)).toMatchObject({ status: 'error' });
  });

  it('is no answer for a page whose baseline is not there, whatever it says', () => {
    const missing = [{ route: '/', viewport: 375, browser: 'webkit', reason: 'gone' }];
    expect(judgeResults(run, all, { baselines: [], missing }).at(-1)).toMatchObject({ status: 'error', error: 'gone' });
  });
});

/** Does a run of the project `p`, and says how it ended. */
async function run(id: string, results: RunResult[], images: ReturnType<typeof image>[], routes = ['/', '/x'], opens?: string[]) {
  executeInSandbox.mockResolvedValue(sandboxAnswer(results, images));
  await ctx.store.createRun(makeRun(id, { projectId: 'p', routes: routes.map((path) => ({ path })), createdAt: `2026-05-0${id.at(-1)}T00:00:00Z` }), 'ann', {
    month: '2026-05', screenshots: 2, aiCalls: 0, allowAi: false, ...(opens ? { opens: { url: 'https://example.com', paths: opens } } : {}),
  });
  await executeRun(ctx.env, id, ctx.store);
  return (await ctx.store.getRun(id))!;
}
/** Saves every picture of a run, also of pages that were not compared. */
const approve = async (id: string) => expect(await approveRun(ctx.store, (await ctx.store.getRun(id))!, 'ann', { saveNotCompared: true })).toMatchObject({ approved: true });
const bothNew = (): [RunResult[], ReturnType<typeof image>[]] => [[result('/', 'new'), result('/x', 'new')], [image('/', 'current', 1), image('/x', 'current', 1)]];

describe('a run', () => {
  it('fails for a page that the sandbox left out, and does not show the report that knows nothing of it', async () => {
    await run('r1', ...bothNew());
    await approve('r1');
    const { results, reportHtml, ...rest } = await run('r2', [result('/', 'pass')], []);
    expect(errorsOf(results)).toEqual([['/', 'pass', undefined], ['/x', 'error', 'The sandbox sent no result for this page']]);
    expect(runVerdict({ ...rest, results })).toMatchObject({ conclusion: 'failure', title: '1 screenshot could not be compared' });
    expect(reportHtml).not.toBe('<p>report</p>');
  });

  it('says that a baseline is gone, until somebody saves a new one', async () => {
    await run('r1', ...bothNew());
    await approve('r1');
    for (const key of ctx.bucket.images.keys()) if (key.includes('/x-')) ctx.bucket.images.delete(key);
    const broken = await run('r2', [result('/', 'pass'), result('/x', 'new')], [image('/x', 'current', 2)]);
    expect(broken.status).toBe('completed');
    expect(errorsOf(broken.results)).toEqual([['/', 'pass', undefined], ['/x', 'error', BASELINE_GONE]]);
    expect(runVerdict(broken).conclusion).toBe('failure');
    await approve('r2');
    expect((await run('r3', [result('/', 'pass'), result('/x', 'pass')], [])).results!.map((r) => r.status)).toEqual(['pass', 'pass']);
  });

  it('can be saved when all its baselines are gone', async () => {
    await run('r1', ...bothNew());
    await approve('r1');
    ctx.bucket.images.clear();
    const lost = await run('r2', ...bothNew());
    expect(runVerdict(lost)).toMatchObject({ conclusion: 'failure', firstRun: false, errors: 2 });
    await approve('r2');
    expect(runVerdict(await run('r3', [result('/', 'pass'), result('/x', 'pass')], [])).conclusion).toBe('success');
  });

  it('does not ask for a picture that could not be stored', async () => {
    await run('r1', ...bothNew());
    await approve('r1');
    ctx.bucket.images.clear();
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((work: () => void) => queueMicrotask(work)) as never);
    vi.spyOn(ctx.bucket, 'put').mockRejectedValue(new Error('R2 is down'));
    const lost = await run('r2', ...bothNew());
    for (const { status, error } of lost.results!) {
      expect([status, error]).toEqual(['error', 'The new screenshot of this page could not be stored, so there is nothing to save as its baseline']);
    }
  });

  it('is no first run when no picture could be stored', async () => {
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((work: () => void) => queueMicrotask(work)) as never);
    vi.spyOn(ctx.bucket, 'put').mockRejectedValue(new Error('R2 is down'));
    const first = await run('r1', ...bothNew());
    expect(runVerdict(first)).toMatchObject({ conclusion: 'failure', firstRun: false });
    expect(first.error).toContain('could not be stored');
  });

  it('says that the baseline of a page is lost because its secret was replaced', async () => {
    const named = (hash: string) => ['/invite', `/invite#${hash}`];
    const answer = (hash: string, status: string): [RunResult[], ReturnType<typeof image>[]] => [
      named(hash).map((route) => result(route, status)), status === 'new' ? named(hash).map((route) => image(route, 'current', 1)) : [],
    ];
    await run('r1', ...answer('0123abcd', 'new'), named('0123abcd'), ['/invite?token=a', '/invite?token=b']);
    await approve('r1');
    const rotated = await run('r2', [result('/invite', 'pass'), result('/invite#4567cdef', 'new')], [image('/invite#4567cdef', 'current', 1)], named('4567cdef'), ['/invite?token=a', '/invite?token=c']);
    expect(rotated.results![1]).toMatchObject({ status: 'error', error: expect.stringContaining('No baseline has its name now') });
    // Pages that are really called so have no secret that could change.
    const other = await run('r3', [result('/invite', 'pass'), result('/invite#89abcdef', 'new')], [image('/invite#89abcdef', 'current', 1)], named('89abcdef'));
    expect(other.results![1]!.status).toBe('new');
  });

  // The names of such pages depend on which others are listed. An earlier version gave the first of them no hash.
  it.each([
    ['gets a hash', ['/a'], ['/a#0123abcd', '/a#4567cdef'], ['/a?token=1', '/a?token=2']],
    ['loses its hash', ['/a#0123abcd', '/a#4567cdef'], ['/a'], ['/a?token=1']],
  ])('does not call a page new whose name %s', async (_what, before, now, opened) => {
    const taken = (routes: string[]): [RunResult[], ReturnType<typeof image>[]] => [routes.map((route) => result(route, 'new')), routes.map((route) => image(route, 'current', 1))];
    await run('r1', ...taken(['/', ...before]), ['/', ...before]);
    await approve('r1');
    const [, pictures] = taken(now);
    const next = await run('r2', [result('/', 'pass'), ...now.map((route) => result(route, 'new'))], pictures, ['/', ...now], ['/', ...opened]);
    expect(next.results!.slice(1).map((r) => r.status)).toEqual(now.map(() => 'error'));
    await approve('r2');
    const saved = await run('r3', ['/', ...now].map((route) => result(route, 'pass')), [], ['/', ...now], ['/', ...opened]);
    expect(runVerdict(saved).conclusion).toBe('success');
  });

  it('calls a page new that has no secret of its own, whatever the address of the site has', async () => {
    const opens = (day: string) => ({ url: 'https://example.com/?_vercel_share=abcdefghij1234567890', paths: ['/', `/news-${day}`] });
    const shots = (day: string) => ['/', `/news-${day}`].map((route) => ({ route, viewport: 1440, browser: 'chromium' }));
    expect(renamedPages(shots('20261224'), opens('20261224'), new Set(), shots('20261217').slice(1))).toEqual([]);
    // The one with a secret is still known by its own path.
    const invite = shots('x').map((shot, i) => (i ? { ...shot, route: '/invite#4567cdef' } : shot));
    const saved = [{ ...invite[1]!, route: '/invite#0123abcd' }];
    expect(renamedPages(invite, { ...opens('x'), paths: ['/', '/invite?token=c'] }, new Set(), saved).map((page) => page.route)).toEqual(['/invite#4567cdef']);
  });

  it('calls a page new that only shares its path with one that has a baseline', async () => {
    const pages = ['/', '/a#0123abcd'];
    await run('r1', pages.map((route) => result(route, 'new')), pages.map((route) => image(route, 'current', 1)), pages);
    await approve('r1');
    const next = await run('r2', [result('/', 'pass'), result('/a', 'new')], [image('/a', 'current', 1)], ['/', '/a'], ['/', '/a']);
    expect(next.results![1]!.status).toBe('new');
  });
});

describe('a monitor', () => {
  const check = async (hour: number, results: RunResult[], images: ReturnType<typeof image>[]) => {
    executeInSandbox.mockResolvedValue(sandboxAnswer(results, images));
    // What the owner changes between two checks happens on the same clock.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 4, 1, hour) });
    await runScheduledChecks(ctx.env, new Date());
    const [last] = await ctx.store.listMonitorRuns('m');
    return last!;
  };

  it('does not take the picture of a page that was not compared as its baseline', async () => {
    await ctx.store.createMonitor(makeMonitor({ routes: ['/', '/x'] }));
    await check(1, ...bothNew());
    const lost = await check(3, [result('/', 'pass'), result('/x', 'new')], [image('/x', 'current', 2)]);
    expect(lost).toMatchObject({ status: 'error', error: expect.stringContaining(BASELINE_NOT_RESTORED) });
    await check(5, [result('/', 'pass'), result('/x', 'pass')], []);
    const given = executeInSandbox.mock.lastCall![0].baselineRestore.baselines as Array<{ route: string; r2Key: string }>;
    expect(given.map((b) => [b.route, ctx.bucket.images.get(b.r2Key)![0]]).sort()).toEqual([['/', 1], ['/x', 1]]);
  });

  it('says so when a page lost its baseline with its secret, until somebody saves a new one', async () => {
    await ctx.store.createMonitor(makeMonitor({ routes: ['/invite?token=a', '/invite?token=b'] }));
    const routes = async () => (await ctx.store.getMonitor('m'))!.routes;
    const pictures = async (): Promise<[RunResult[], ReturnType<typeof image>[]]> => [
      (await routes()).map((route) => result(route, 'new')), (await routes()).map((route) => image(route, 'current', 1)),
    ];
    expect(await check(1, ...(await pictures()))).toMatchObject({ status: 'passed' });
    await ctx.store.updateMonitor('m', { routes: ['/invite?token=a', '/invite?token=c'] });
    const [first, second] = await routes();
    const lost = [result(first!, 'pass'), result(second!, 'new')];
    expect(await check(3, lost, [image(second!, 'current', 2)])).toMatchObject({ status: 'error', error: expect.stringContaining('No baseline has its name now') });
    const again = await check(5, lost, [image(second!, 'current', 2)]);
    expect(again.status).toBe('error');
    await approve(again.runId!);
    expect(await check(7, [result(first!, 'pass'), result(second!, 'pass')], [])).toMatchObject({ status: 'passed' });
  });
});

it.skipIf(!nodeSqliteAvailable)('accepts a run with a very long path, and stores its picture under a key that R2 takes (R-355, R-793)', async () => {
  const path = `/${'a'.repeat(2000)}`;
  const { apiKey } = (await issueApiKey(ctx.store, 'ann', 'k'))!;
  const res = await app.request('/v1/run?teamId=t', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'https://93.184.216.34', routes: [{ path }] }),
  }, { ...ctx.env, ENVIRONMENT: 'production', RUN_QUEUE: { send: async () => {} } });
  expect(res.status).toBe(202);
  const keys = [path, `${path}b`].map((route) => screenshotKey(crypto.randomUUID(), crypto.randomUUID(), 'baseline', route, 1440, 'chromium').split('/').pop()!);
  expect(keys[0]).not.toBe(keys[1]);
  expect(Math.max(...keys.map((key) => key.length))).toBeLessThan(900);
});
