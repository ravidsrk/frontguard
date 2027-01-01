/** `/über` and `/%C3%BCber` are one page. Rows from before names had one spelling keep the one they were stored with. */
import { beforeEach, describe as describeBase, expect, it, vi } from 'vitest';
import { baselineStoragePath, sanitizeRoutePath as fileOfCli } from '../../cli/src/storage/baseline-path.js';
import { approveRun, rejectDifference } from '../src/approve-run.js';
import { readableName } from '../src/cli/discovery/story-url.js';
import type { RunRequest } from '../src/daytona-runner.js';
import { InMemoryStore, type Store } from '../src/db/store.js';
import { shotKey } from '../src/expected-pages.js';
import { matchRouteFromSlug, pageOf } from '../src/monitor-screenshots.js';
import { listPages, pagesOfRun } from '../src/run-identity.js';
import { executeRun, masksForRun } from '../src/run-pipeline.js';
import { picturesOfRun } from '../src/run-pictures.js';
import { runMonitor } from '../src/scheduler.js';
import { orphanBaselinePath, routeSlug, sanitizeRoutePath } from '../src/storage/screenshots.js';
import { app } from '../src/index.js';
import { issueApiKey } from '../src/auth/keys.js';
import { image, makeMonitor, makeRun, result, sandboxAnswer, setupApp } from './helpers/d1-app.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const executeInSandbox = vi.hoisted(() => vi.fn());
vi.mock('../src/daytona-runner.js', async (original) => ({ ...(await original<object>()), executeInSandbox }));
const describe = nodeSqliteAvailable ? describeBase : describeBase.skip;

const older = ['/über', '/%C3%BCber', '/%c3%bcber', '/über mich', '/über%20mich', '/%C3%BCber%20mich', '/über–uns', '/%c3%bcber?q=%C3%A9%2F'];

let ctx: Awaited<ReturnType<typeof setupApp>>;
/** Pages that look different from their baseline. */
const differs = new Set<string>();
beforeEach(async () => {
  ctx = await setupApp();
  differs.clear();
  executeInSandbox.mockReset().mockImplementation(async ({ routes, baselineRestore }: RunRequest) => {
    const answers = routes.map(({ path }) => {
      const hasBaseline = baselineRestore?.baselines.some((baseline) => baseline.route === path);
      const status = !hasBaseline ? 'new' : differs.has(path) ? 'regression' : 'pass';
      return { path, status };
    });
    return sandboxAnswer(
      answers.map(({ path, status }) => result(path, status)),
      answers.filter(({ status }) => status !== 'pass').map(({ path }, i) => ({ ...image('/x', 'current', i + 1), route: path })),
    );
  });
});

/** Writes `name` as `old` wherever it is stored. */
function storedAs(old: string, name = readableName(old)): void {
  const places = [
    ['runs', 'config'], ['runs', 'results'], ['screenshots', 'route'], ['known_pages', 'page'], ['monitors', 'routes'],
    ['monitor_runs', 'screenshots'], ['monitor_pages_awaiting_yes', 'page'], ['masks', 'route'],
  ];
  for (const [table, column] of places) ctx.raw.prepare(`UPDATE ${table} SET ${column} = replace(${column}, ?, ?)`).run(name, old);
}

/** Runs a page as the API starts it. */
async function run(id: string, path: string, projectId?: string, day = 1) {
  const { url, routes } = pagesOfRun({ url: 'https://example.com', projectId }, [{ path }]);
  await ctx.store.createRun(makeRun(id, { url, routes, projectId, createdAt: `2026-06-0${day}T00:00:00.000Z` }), 'ann');
  await executeRun(ctx.env, id, ctx.store);
  return (await ctx.store.getRun(id))!;
}
const statuses = (of: { results?: Array<{ route: string; status: string }> | null }) => of.results!.map(({ route, status }) => [route, status]);

describe.each(older)('a page stored as %s', (old) => {
  const name = readableName(old);

  it.each([['of a project', 'p'], ['of a site', undefined]])('keeps its baseline in the next run %s', async (_kind, projectId) => {
    await approveRun(ctx.store, await run('old', old, projectId), 'ann');
    storedAs(old);
    expect(statuses(await run('new', old, projectId, 2))).toEqual([[name, 'pass']]);
    expect(statuses((await ctx.store.getRun('old'))!)).toEqual([[name, 'new']]);
  });

  it.each([['of a project', 'p'], ['of a site', undefined]])('is not new when only its name is remembered, in a run %s', async (_kind, projectId) => {
    await approveRun(ctx.store, await run('old', old, projectId), 'ann');
    storedAs(old);
    ctx.raw.exec("DELETE FROM screenshots");
    expect(statuses(await run('new', old, projectId, 2))).toEqual([[name, 'error']]);
  });

  const check = async (hour: number) => (await runMonitor(ctx.env, ctx.store, (await ctx.store.getMonitor('m'))!, new Date(Date.UTC(2026, 5, 1, hour)), async () => new Response('ok'))).run;
  const latest = async () => (await ctx.store.getRun((await ctx.store.listMonitorRuns('m', 1))[0]!.runId!))!;
  /** The pictures that the last check was compared with. */
  const compared = () => (executeInSandbox.mock.lastCall![0] as RunRequest).baselineRestore?.baselines.map(({ route, r2Key }) => [route, r2Key]);

  it('keeps its picture in the next check of a monitor', async () => {
    await ctx.store.createMonitor(makeMonitor({ routes: [old] }));
    const first = await check(0);
    const [shot] = await ctx.store.listScreenshots(first.runId!);
    storedAs(old);
    expect((await check(2)).status).toBe('passed');
    expect(statuses(await latest())).toEqual([[name, 'pass']]);
    expect(compared()).toEqual([[name, shot!.r2Key]]);
  });

  it('keeps the picture that somebody approved for a monitor', async () => {
    await ctx.store.createMonitor(makeMonitor({ routes: [old], projectId: 'p' }));
    await approveRun(ctx.store, await run('old', old, 'p'), 'ann');
    storedAs(old);
    // Its picture has the old spelling in its key as well.
    const key = `ann/old/${routeSlug(old)}-1440-chromium-current.png`;
    ctx.raw.prepare('UPDATE screenshots SET r2_key = ?').run(key);
    await ctx.bucket.put(key, new Uint8Array([1]));
    await check(2);
    expect(statuses(await latest())).toEqual([[name, 'pass']]);
  });

  it('stays rejected until somebody says yes', async () => {
    await ctx.store.createMonitor(makeMonitor({ routes: [old] }));
    const first = await check(0);
    const store = ctx.store;
    const [shot] = await store.listScreenshots(first.runId!);
    await rejectDifference(store, (await store.getRun(first.runId!))!, shot!, 'ann');
    storedAs(old);
    expect([...(await store.listPagesAwaitingYes('m'))]).toEqual([pageOf({ route: name, viewport: 1440 })]);
    expect([...(await store.listAllPagesAwaitingYes('ann')).get('m')!]).toEqual([pageOf({ route: name, viewport: 1440 })]);
    await check(2);
    expect(statuses(await latest())).toEqual([[name, 'error']]);
    expect((await ctx.visit('ann', '/dashboard/monitors/m').then((res) => res.text()))).toContain('1 page not compared');

    expect(await approveRun(store, await latest(), 'ann', { saveNotCompared: true })).toMatchObject({ approved: true });
    expect([...(await store.listPagesAwaitingYes('m'))]).toEqual([]);
    await check(4);
    expect(statuses(await latest())).toEqual([[name, 'pass']]);
  });

  it('keeps its ignored regions', async () => {
    for (const projectId of ['p', undefined]) {
      const drawnOn = await run(`old-${projectId}`, old, projectId);
      const region = { route: name, viewport: '1440', x: '1', y: '2', width: '30', height: '40', run: drawnOn.id };
      expect((await ctx.visit('ann', '/dashboard/masks', region)).status).toBe(200);
      storedAs(old);
      expect(await masksForRun(ctx.store, (await ctx.store.getRun(drawnOn.id))!, 'ann')).toMatchObject([{ route: name, x: 1 }]);
      await run(`new-${projectId}`, old, projectId, 2);
      expect((executeInSandbox.mock.lastCall![0] as RunRequest).masks).toMatchObject([{ route: name, x: 1 }]);
    }
  });

  // A key cannot be read back, so codes in capitals next to codes in small letters are not found.
  it.skipIf(old.startsWith('/%c3%bcber?'))('is found by the name of a picture from before pages were stored with it', () => {
    expect(matchRouteFromSlug(routeSlug(old), ['/', name])).toBe(name);
  });
});

describe('two spellings of one page', () => {
  it('have the newest picture as their baseline', async () => {
    for (const [i, old] of ['/%C3%BCber', '/über'].entries()) {
      await approveRun(ctx.store, await run(`run-${i}`, '/x', 'p', i + 1), 'ann');
      ctx.raw.exec('DELETE FROM known_pages');
      storedAs(old, '/x');
    }
    const saved = await ctx.store.listProjectBaselineScreenshots('p', 'ann');
    expect(saved.map(({ route, runId }) => [route, runId])).toEqual([['/über', 'run-1']]);
  });

  it('are one row on the page of a run, with the newest result and picture', async () => {
    const results = [{ ...result('/%C3%BCber', 'new'), timestamp: '2026-06-01T00:00:01Z' }, { ...result('/über', 'regression'), timestamp: '2026-06-01T00:00:02Z' }, result('/', 'pass')];
    await ctx.store.createRun(makeRun('r', { status: 'completed', results, routes: ['/%C3%BCber', '/über', '/'].map((path) => ({ path })) }), 'ann');
    await ctx.store.addScreenshots(
      ['/%C3%BCber', '/über'].map((route, i) => ({ id: `s${i}`, runId: 'r', route, viewport: 1440, browser: 'chromium', type: 'current' as const, r2Key: `ann/r/${i}.png`, createdAt: `2026-06-01T00:00:0${i}Z` })),
    );
    const stored = (await ctx.store.getRun('r'))!;
    expect(statuses(stored)).toEqual([['/über', 'regression'], ['/', 'pass']]);
    const pages = picturesOfRun(stored, await ctx.store.listScreenshots('r'));
    expect(pages.map(({ shots, isChange }) => [shots.map(({ id }) => id), isChange])).toEqual([[['s1'], true]]);
  });

  it('are listed once in a new run and a monitor, which open the first of them as it was typed', () => {
    const paths = ['/%c3%bcber', '/über', '/%C3%BCber'];
    expect(listPages('https://example.com', paths)).toEqual(['/%c3%bcber']);
    const named = pagesOfRun({ url: 'https://example.com', projectId: 'p' }, paths.map((path) => ({ path })));
    expect(named).toMatchObject({ routes: [{ path: '/über' }], opens: { paths: ['/%c3%bcber'] } });
  });

  it('are no change of what a monitor checks', async () => {
    await ctx.store.createMonitor(makeMonitor({ routes: ['/über'], lastRunAt: '2026-06-01T00:00:00Z', lastStatus: 'passed' }));
    await ctx.store.updateMonitor('m', { routes: ['/%C3%BCber'] });
    expect(await ctx.store.getMonitor('m')).toMatchObject({ routes: ['/über'], lastStatus: 'passed' });
  });
});

describe('a request that is sent again after the update', () => {
  it('gets the run that it started before', async () => {
    const { apiKey } = (await issueApiKey(ctx.store, 'ann', 'k'))!;
    const send = (path: string) =>
      app.request('/v1/run', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'one' },
        body: JSON.stringify({ url: 'https://93.184.216.34', routes: [{ path }] }),
      }, { ...ctx.env, ENVIRONMENT: 'production', RUN_QUEUE: { send: async () => {} } });
    const { id } = (await (await send('/%C3%BCber')).json()) as { id: string };
    storedAs('/%C3%BCber');
    ctx.raw.exec("UPDATE runs SET job = json_remove(job, '$.opens')");
    const again = await send('/%C3%BCber');
    expect([again.status, ((await again.json()) as { id: string }).id]).toEqual([202, id]);
    expect((await send('/other')).status).toBe(409);
  });
});

describe('a baseline in the sandbox', () => {
  const pages = [...older, '/ü', '/ä', '/製品', '/', '/a/b/', '/a?b=c', '/v1.2', `/${'a'.repeat(252)}`, `/${'ü'.repeat(42)}`];
  it.each(pages)('is where the CLI looks for it: %s', (page) => {
    expect(sanitizeRoutePath(page)).toBe(fileOfCli(page));
    expect(orphanBaselinePath(page, 1440, 'chromium')).toBe(baselineStoragePath(page, 1440, 'chromium'));
  });
  it('is another one for each page', () => {
    expect(new Set(['/ü', '/ä', '/製', '/品'].map(sanitizeRoutePath)).size).toBe(4);
  });
});

describe('the store in memory', () => {
  it('keeps one spelling as well', async () => {
    const store: Store = new InMemoryStore();
    await store.createUser({ id: 'ann', plan: 'free', createdAt: 'x' });
    await store.createMonitor(makeMonitor());
    const history = { monitorId: 'm' };
    const [coded, named] = ['/%C3%BCber', '/über'].map((route) => ({ route, viewport: 1440, browser: 'chromium' }));
    await store.rememberPages(history, ['1440 chromium /%C3%BCber']);
    expect([...(await store.listKnownPages([history]))]).toEqual([shotKey(named!)]);
    await store.awaitYes(new Map([['m', ['1440 /%C3%BCber']]]), '2026-06-01', 'r');
    expect([...(await store.listPagesAwaitingYes('m'))]).toEqual([pageOf(named!)]);
    await store.stopAwaitingYes(new Map([['m', [pageOf(coded!)]]]));
    expect([...(await store.listPagesAwaitingYes('m'))]).toEqual([]);
    await store.createMask({ id: 'k', userId: 'ann', route: '/%C3%BCber', viewport: 1440, x: 0, y: 0, width: 1, height: 1, createdAt: 'x' });
    expect(await store.listMasksForTargets('ann', ['/über'], [1440])).toHaveLength(1);
  });
});
