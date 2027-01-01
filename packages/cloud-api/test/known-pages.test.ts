/** A page is new once. Whatever takes its baseline away, it then waits for a yes and is never adopted silently. */
import { beforeEach, afterEach, describe as describeBase, expect, it, vi } from 'vitest';
import { D1Store } from '../src/db/d1-store.js';
import { migrate } from '../src/db/migrate.js';
import { InMemoryStore, type Store } from '../src/db/store.js';
import { hashKey } from '../src/auth/keys.js';
import { app } from '../src/index.js';
import { runVerdict } from '../src/outcome.js';
import { executeRun } from '../src/run-pipeline.js';
import { runMonitor } from '../src/scheduler.js';
import { image, makeMonitor, makeRun, result, sandboxAnswer, setupApp } from './helpers/d1-app.js';
import { press } from './helpers/forms.js';
import { createNodeSqliteD1, nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const executeInSandbox = vi.hoisted(() => vi.fn());
vi.mock('../src/daytona-runner.js', async (original) => ({ ...(await original<object>()), executeInSandbox }));
const describe = nodeSqliteAvailable ? describeBase : describeBase.skip;

let ctx: Awaited<ReturnType<typeof setupApp>>;
/** What each page looks like, one byte for each. */
let site: Record<string, number>;
let hour = 0;
beforeEach(async () => {
  ctx = await setupApp();
  site = { '/': 1, '/b': 1, '/new': 1 };
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  // Compares like the CLI does: a page without a baseline is new.
  executeInSandbox.mockImplementation(async ({ routes, baselineRestore }) => {
    const baselines: Array<{ route: string; r2Key: string }> = baselineRestore?.baselines ?? [];
    const pages = (routes as Array<{ path: string }>).map(({ path }) => {
      const was = baselines.filter(({ route }) => route === path).map(({ r2Key }) => ctx.bucket.images.get(r2Key)![0]!)[0];
      return { path, was, status: was === undefined ? 'new' : was === site[path] ? 'pass' : 'regression' };
    });
    return sandboxAnswer(
      pages.map(({ path, status }) => result(path, status)),
      pages.flatMap(({ path, was, status }) => [
        ...(status === 'regression' ? [image(path, 'baseline', was!), image(path, 'diff', 0)] : []),
        ...(status === 'pass' ? [] : [image(path, 'current', site[path]!)]),
      ]),
    );
  });
});
afterEach(() => void vi.restoreAllMocks());

/** A run of the project, and what it says about each page. */
async function ci(routes = ['/', '/b'], user = 'ann') {
  const id = `ci-${++hour}`;
  await ctx.store.createRun(makeRun(id, { projectId: 'p', routes: routes.map((path) => ({ path })), createdAt: new Date(Date.UTC(2026, 4, 1, hour)).toISOString() }), user);
  await executeRun(ctx.env, id, ctx.store);
  const run = (await ctx.store.getRun(id))!;
  return { id, conclusion: runVerdict(run).conclusion, pages: Object.fromEntries(run.results!.map(({ route, status }) => [route, status])) };
}
async function check() {
  const { run } = await runMonitor(ctx.env, ctx.store, (await ctx.store.getMonitor('m'))!, new Date(Date.UTC(2026, 4, 1, ++hour)), async () => new Response('ok'));
  const { results } = (await ctx.store.getRun(run.runId!))!;
  return { id: run.runId!, status: run.status, pages: Object.fromEntries(results!.map((r) => [r.route, r.status])) };
}
const page = (id: string) => `/dashboard/runs/${id}`;
const say = async (id: string, button: string, choose?: (label: string) => boolean) =>
  expect((await press(ctx.visit, 'ann', page(id), button, choose)).status).toBe(302);
async function sayNo(id: string, route: string) {
  const diff = (await ctx.store.listScreenshots(id)).find((shot) => shot.type === 'diff' && shot.route === route)!;
  expect((await ctx.visit('ann', `${page(id)}/diffs/${diff.id}/reject`, {})).status).toBe(302);
}
/** The page stays unsaved until somebody saves it, and then the run is green. */
async function waitsForAYes(route: string) {
  site[route] = 200;
  expect(await ci()).toMatchObject({ conclusion: 'failure', pages: { [route]: 'error' } });
  site[route] = 1;
  const again = await ci();
  expect(again).toMatchObject({ conclusion: 'failure', pages: { [route]: 'error' } });
  await say(again.id, 'Save as baselines');
  expect(await ci()).toMatchObject({ conclusion: 'success', pages: { '/': 'pass', '/b': 'pass' } });
}

describe('a page of a project that had a baseline', () => {
  let saved: string;
  beforeEach(async () => {
    const first = await ci(undefined, 'bob');
    saved = first.id;
    expect(first).toMatchObject({ pages: { '/': 'new', '/b': 'new' } });
    await say(first.id, 'Save as baselines');
  });

  it('keeps it when somebody says no to another page of the same run', async () => {
    site['/'] = site['/b'] = 50;
    const both = await ci();
    await say(both.id, 'Accept selected');
    await ctx.store.deleteRun(saved, 'bob');
    await sayNo(both.id, '/');
    expect((await ctx.store.listProjectBaselineScreenshots('p', 'ann')).map(({ route }) => route)).toEqual(['/b']);
    expect(await ci()).toMatchObject({ conclusion: 'failure', pages: { '/': 'error', '/b': 'pass' } });
  });

  it.each([
    ['is taken back', (id: string) => say(id, 'Take back')],
    ['is deleted with its run', async (id: string) => void (await ctx.store.deleteRun(id, 'bob'))],
    ['has no image any more', async () => void ctx.bucket.images.clear()],
  ])('waits for a yes when it %s', async (_how, lose) => {
    await lose(saved);
    await waitsForAYes('/b');
  });

  it('keeps it when the member who made the run deletes their account', async () => {
    await ctx.store.createApiKey({ keyHash: await hashKey('fg_bob'), userId: 'bob', name: 'k', createdAt: '2026-01-01T00:00:00Z' });
    const res = await app.request('/v1/account', { method: 'DELETE', headers: { Authorization: 'Bearer fg_bob' } }, { ...ctx.env, ENVIRONMENT: 'production' });
    expect(await res.json()).toMatchObject({ erased: true, runs: 0, baselines: 0 });
    site['/b'] = 200;
    expect(await ci()).toMatchObject({ conclusion: 'failure', pages: { '/': 'pass', '/b': 'regression' } });
  });

  it('is compared with it again after it was left out for a while', async () => {
    expect(await ci(['/'])).toMatchObject({ conclusion: 'success' });
    site['/b'] = 200;
    expect(await ci()).toMatchObject({ pages: { '/b': 'regression' } });
  });

  it('is new in another project', async () => {
    await ctx.store.createProject({ id: 'p2', teamId: 't', name: 'other', createdAt: '2026-01-01T00:00:00Z' });
    await ctx.store.createRun(makeRun('other', { projectId: 'p2' }), 'ann');
    await executeRun(ctx.env, 'other', ctx.store);
    expect((await ctx.store.getRun('other'))!.results).toMatchObject([{ status: 'new' }]);
  });
});

describe('a page added to a monitor', () => {
  it('gets its first picture while another page is broken, and keeps it', async () => {
    await ctx.store.createMonitor(makeMonitor());
    await check();
    await ctx.store.updateMonitor('m', { routes: ['/', '/new'] });
    site['/'] = 50;
    expect(await check()).toMatchObject({ status: 'regression', pages: { '/new': 'new' } });
    expect(await check()).toMatchObject({ status: 'regression', pages: { '/new': 'pass' } });
    // The old history goes, and the first picture stays.
    await ctx.store.pruneMonitorRuns('ann', '2027-01-01T00:00:00Z');
    site = { '/': 1, '/new': 200 };
    expect(await check()).toMatchObject({ status: 'regression', pages: { '/': 'pass', '/new': 'regression' } });
  });
});

describe.each(['d1', 'memory'])('the record of known pages (%s)', (kind) => {
  async function open(): Promise<Store> {
    if (kind === 'memory') return new InMemoryStore();
    const { db } = createNodeSqliteD1();
    await migrate(db);
    return new D1Store(db);
  }

  it('is kept apart for each history, and goes with it', async () => {
    const store = await open();
    const createdAt = '2026-01-01T00:00:00Z';
    for (const id of ['ann', 'bob']) await store.createUser({ id, plan: 'business', createdAt });
    await store.createTeam({ id: 't', name: 'T', plan: 'business', createdAt }, 'ann');
    for (const id of ['p', 'p2', 'p3']) await store.createProject({ id, teamId: 't', name: id, createdAt });
    for (const id of ['m', 'm2']) await store.createMonitor(makeMonitor({ id, userId: id === 'm' ? 'ann' : 'bob' }));
    const histories = [{ projectId: 'p' }, { projectId: 'p3' }, { monitorId: 'm' }, { monitorId: 'm2' }, { userId: 'bob', site: 'a/b' }, { userId: 'ann', site: 'a/b' }];
    for (const [i, history] of histories.entries()) for (const page of [`${i}`, 'x']) await store.rememberPages(history, [page, page]);
    const known = async (...of: number[]) => [...(await store.listKnownPages(of.map((i) => histories[i]!)))].sort();
    expect(await known(0)).toEqual(['0', 'x']);
    expect(await known(0, 2)).toEqual(['0', '2', 'x']);
    expect(await store.listKnownPages([{ projectId: 'p2' }])).toEqual(new Set());

    await store.deleteProject('p', 't');
    await store.deleteMonitor('m', 'ann');
    await store.eraseAccount('bob');
    expect(await known(0, 2, 3, 4)).toEqual([]);
    expect(await known(1, 5)).toEqual(['1', '5', 'x']);
    await store.deleteTeam('t');
    expect(await known(1)).toEqual([]);
    // Late news about something that is gone.
    for (const history of histories.slice(0, 5)) await store.rememberPages(history, ['late']);
    expect(await known(0, 1, 2, 3, 4)).toEqual([]);
  });
});
