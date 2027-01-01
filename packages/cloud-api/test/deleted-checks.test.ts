/** What GitHub hears of a run that is deleted before it has a result. A check that never compared anything must not let a change through. */
import { afterEach, beforeEach, describe as describeBase, expect, it, vi } from 'vitest';
import { hashKey } from '../src/auth/keys.js';
import { D1Store } from '../src/db/d1-store.js';
import { currentMonth, InMemoryStore, type Store } from '../src/db/store.js';
import { migrate, rollbackLatest } from '../src/db/migrate.js';
import worker, { app } from '../src/index.js';
import { executeRun } from '../src/run-pipeline.js';
import { image, makeRun, result, sandboxAnswer, setupApp } from './helpers/d1-app.js';
import { createNodeSqliteD1, nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const executeInSandbox = vi.hoisted(() => vi.fn());
vi.mock('../src/daytona-runner.js', async (original) => ({ ...(await original<object>()), executeInSandbox }));

const describe = nodeSqliteAvailable ? describeBase : describeBase.skip;
const month = currentMonth();
let ctx: Awaited<ReturnType<typeof setupApp>>;
let env: Parameters<typeof worker.scheduled>[1];
let told: Array<{ checkRunId: string; conclusion: string; title: string; summary: string; owner: string; commitSha: string }>;
let isAppUp: boolean;

beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ['Date'], now: new Date() });
  ctx = await setupApp();
  await ctx.store.createApiKey({ keyHash: await hashKey('fg_ann'), userId: 'ann', name: 'k', createdAt: '2026-01-01T00:00:00Z' });
  env = { ...ctx.env, ENVIRONMENT: 'production', GITHUB_APP_URL: 'https://app.test', FRONTGUARD_CALLBACK_SECRET: 's'.repeat(40) } as never;
  told = [];
  isAppUp = true;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (!isAppUp) return new Response('down', { status: 503 });
    told.push({ checkRunId: url.split('/').at(-2)!, ...JSON.parse(String(init?.body)) });
    return new Response('ok');
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const remove = async (path: string) => {
  const res = await app.request(path, { method: 'DELETE', headers: { Authorization: 'Bearer fg_ann' } }, env);
  expect(res.status).toBe(200);
};
const tick = async (minutes = 0) => {
  vi.setSystemTime(Date.now() + minutes * 60_000);
  const work: Promise<unknown>[] = [];
  await worker.scheduled({ cron: '', scheduledTime: Date.now() } as never, env, { waitUntil: (promise: Promise<unknown>) => void work.push(promise) } as never);
  await Promise.all(work);
};
const github = { owner: 'o', repo: 'r', commitSha: 'a'.repeat(40), prNumber: 1 };
const queue = (id: string, checkRunId = 7, over = {}) =>
  ctx.store.createRun(makeRun(id, { projectId: 'p', createdAt: new Date().toISOString(), github, ...over } as never), 'ann', { teamId: 't', month, screenshots: 1, aiCalls: 0, checkRunId, installationId: 3 } as never);
/** `/` is compared with something in the project. */
const saveBaseline = async (projectId: string | undefined = 'p') => {
  await ctx.store.createRun(makeRun('base', { projectId, status: 'completed', results: [result('/', 'new')], baselinesApproved: true }), 'ann');
  await ctx.store.addScreenshot({ id: 's', runId: 'base', route: '/', viewport: 1440, browser: 'chromium', type: 'current', r2Key: 'ann/base/x.png', createdAt: '2026-01-01T00:00:00Z' });
};
const rows = (table: string) => (ctx.raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

const PLACES = [['run', '/v1/runs/r'], ['project', '/v1/teams/t/projects/p'], ['team', '/v1/teams/t'], ['account', '/v1/account']] as const;

describe.each(PLACES)('a queued run that is deleted with its %s', (what, path) => {
  beforeEach(async () => {
    if (what === 'account') await ctx.store.removeMember('t', 'bob');
  });

  it('blocks the change when there is a baseline, and says that somebody deleted it', async () => {
    await saveBaseline();
    await queue('r');
    await remove(path);
    expect(told).toMatchObject([{ checkRunId: '7', conclusion: 'failure', title: 'Nothing was compared, because the run was deleted' }]);
    expect(told[0]!.summary).toContain('Somebody deleted this run before it had a result. Start another one.');
    expect(told[0]!.summary).not.toContain('The problem is with the Frontguard service');
  });

  it('does not block it when there is no baseline', async () => {
    await queue('r');
    await remove(path);
    expect(told).toMatchObject([{ conclusion: 'neutral', title: 'Nothing was compared, because the run was deleted' }]);
  });

  it('blocks it also when the GitHub App hears of it later', async () => {
    await saveBaseline();
    await queue('r');
    isAppUp = false;
    await remove(path);
    await tick(15);
    isAppUp = true;
    for (let i = 0; i < 3; i++) await tick(15);
    expect(told).toMatchObject([{ checkRunId: '7', conclusion: 'failure', owner: 'o', commitSha: github.commitSha }]);
    expect([rows('runs') - (what === 'run' ? 1 : 0), rows('checks_of_erased_runs')]).toEqual([0, 0]);
  });

  it('blocks it when the run had begun and its Worker ended', async () => {
    await saveBaseline();
    await queue('r');
    await ctx.store.startRun('r', new Date().toISOString());
    await remove(path);
    await tick(5);
    // It can still have a result of its own.
    expect(told).toEqual([]);
    await tick(30);
    expect(told).toMatchObject([{ checkRunId: '7', conclusion: 'failure' }]);
    await tick(15);
    expect(told).toHaveLength(1);
  });
});

describe('an erased account', () => {
  beforeEach(() => ctx.store.removeMember('t', 'bob'));

  it('has all its queued runs told, however many there are, and keeps nothing of them', async () => {
    for (let i = 0; i < 130; i++) await queue(`r${i}`, i + 1);
    await remove('/v1/account');
    for (let i = 0; i < 4; i++) await tick(15);
    expect(new Set(told.map(({ checkRunId }) => checkRunId)).size).toBe(130);
    expect([told.length, rows('checks_of_erased_runs')]).toEqual([130, 0]);
  }, 30_000);

  it('leaves only what a check needs, and that for a day at most', async () => {
    await saveBaseline();
    await queue('r', 7, { url: 'https://ann.example/private', routes: [{ path: '/of-ann' }] });
    isAppUp = false;
    await remove('/v1/account');
    const [row] = ctx.raw.prepare('SELECT * FROM checks_of_erased_runs').all();
    expect(JSON.stringify(row)).not.toMatch(/ann/);
    await tick(25 * 60);
    expect(rows('checks_of_erased_runs')).toBe(0);
  });

  it('has the result of a finished run told that GitHub did not hear yet', async () => {
    await queue('r');
    await ctx.store.updateRun('r', { status: 'completed', results: [result('/of-ann', 'regression'), result('/', 'pass')] });
    await remove('/v1/account');
    expect(told).toMatchObject([{ checkRunId: '7', conclusion: 'failure', title: '1 visual regression' }]);
  });

  it('gives the queued runs back to a team that stays', async () => {
    await ctx.store.addMember({ teamId: 't', userId: 'bob', role: 'owner', createdAt: '2026-01-01T00:00:00Z' });
    for (let i = 0; i < 105; i++) {
      await ctx.store.tryReserveTeamRun('t', month, 1000);
      await queue(`r${i}`, i + 1);
    }
    await ctx.store.tryReserveTeamRun('t', month, 1000);
    await remove('/v1/account');
    expect((await ctx.store.getTeamUsage('t', month)).runsCount).toBe(1);
  }, 30_000);

  it('does not hold its queue while the GitHub App is asked', async () => {
    await queue('r');
    const order: string[] = [];
    vi.stubGlobal('fetch', async () => (order.push('asked'), new Response('ok')));
    const erase = D1Store.prototype.eraseAccount;
    vi.spyOn(D1Store.prototype, 'eraseAccount').mockImplementation(async function (this: D1Store, ...args) {
      return erase.apply(this, args).finally(() => order.push('erased'));
    });
    await remove('/v1/account');
    expect(order).toEqual(['erased', 'asked']);
  });
});

it.runIf(nodeSqliteAvailable)('a running run that finishes after its account was erased is told as deleted, and only once', async () => {
  await ctx.store.removeMember('t', 'bob');
  await queue('r');
  executeInSandbox.mockImplementation(async () => {
    await remove('/v1/account');
    return sandboxAnswer([result('/', 'pass')], [image('/', 'current', 1)]);
  });
  await saveBaseline();
  ctx.bucket.images.set('ann/base/x.png', new Uint8Array(1));
  await executeRun(env, 'r', ctx.store);
  await tick(40);
  expect(told).toMatchObject([{ conclusion: 'failure', title: 'Nothing was compared, because the run was deleted' }]);
});

describe.each(PLACES)('a running run that is deleted with its %s', (what, path) => {
  /** The sandbox answers after the deletion, so that nothing can be stored. */
  const runAndDelete = async (status: string) => {
    if (what === 'account') await ctx.store.removeMember('t', 'bob');
    await queue('r');
    executeInSandbox.mockImplementation(async () => {
      await remove(path);
      return sandboxAnswer([result('/', status)], [image('/', 'current', 1)]);
    });
    await executeRun(env, 'r', ctx.store);
  };

  it.each([['up', true], ['down', false]])('says so as for a queued one, without a baseline (GitHub App %s)', async (_how, up) => {
    isAppUp = up;
    await runAndDelete('new');
    isAppUp = true;
    for (let i = 0; i < 3; i++) await tick(15);
    expect(told).toMatchObject([{ checkRunId: '7', conclusion: 'neutral', title: 'Nothing was compared, because the run was deleted' }]);
    expect(told[0]!.summary).toMatch(/^Somebody deleted this run before it had a result\. Start another one\./);
    expect([rows('runs'), rows('background_failures')]).toEqual([0, 0]);
  });

  it('blocks the change when there is a baseline', async () => {
    await saveBaseline();
    ctx.bucket.images.set('ann/base/x.png', new Uint8Array(1));
    await runAndDelete('pass');
    expect(told).toMatchObject([{ conclusion: 'failure', title: 'Nothing was compared, because the run was deleted' }]);
  });
});

const stores: Array<[string, () => Promise<Store>]> = [
  ['memory', async () => new InMemoryStore()],
  ...(nodeSqliteAvailable
    ? [['D1', async () => { const { db } = createNodeSqliteD1(); await migrate(db); return new D1Store(db); }] as [string, () => Promise<Store>]]
    : []),
];
describeBase.each(stores)('the %s store', (_name, create) => {
  let store: Store;
  beforeEach(async () => {
    store = await create();
    await store.createUser({ id: 'ann', plan: 'business', createdAt: '2026-01-01T00:00:00Z' });
    await store.createTeam({ id: 't', name: 'T', plan: 'business', createdAt: '2026-01-01T00:00:00Z' }, 'ann');
    await store.createProject({ id: 'p', teamId: 't', name: 'P', createdAt: '2026-01-01T00:00:00Z' });
    await store.createRun(makeRun('r', { projectId: 'p' }), 'ann');
  });

  it.each(['project', 'team', 'run'])('knows of a baseline after the %s is gone', async (what) => {
    await store.rememberPages({ projectId: 'p' }, ['1440 chromium /']);
    if (what === 'project') await store.deleteProject('p', 't');
    else if (what === 'team') await store.deleteTeam('t');
    else await store.hideRun('r');
    expect((await store.getStoredRun('r'))!.run.hasBaseline).toBe(true);
  });

  it('does not begin a run whose project was deleted', async () => {
    await store.deleteProject('p', 't');
    expect(await store.startRun('r', '2026-05-01T00:00:00Z')).toBe(false);
  });

  it('knows no baseline of a site that has none, also when another site of the person has', async () => {
    await store.rememberPages({ userId: 'ann', site: 'https://other.example' }, ['1440 chromium /']);
    await store.hideRun('r');
    expect((await store.getStoredRun('r'))!.run.hasBaseline).toBeUndefined();
  });

  it('keeps the checks of an erased account until they are told', async () => {
    const job = { month, screenshots: 1, aiCalls: 0, allowAi: false, checkRunId: 7, installationId: 3 };
    await store.createRun(makeRun('own', { github, url: 'https://site.example' } as never), 'ann', job);
    await store.rememberPages({ userId: 'ann', site: 'o/r' }, ['1440 chromium /']);
    expect(await store.eraseAccount('ann')).toMatchObject({ erased: true });
    const [check, ...others] = await store.listChecksOfErasedRuns(new Date().toISOString(), 10);
    expect(others).toEqual([]);
    expect(check).toMatchObject({ id: 'own', status: 'failed', hasBaseline: true, checkRunId: 7, installationId: 3, github: { owner: 'o', repo: 'r', commitSha: github.commitSha } });
    await store.setCheckDue('own', '2030-01-01T00:00:00.000Z');
    expect(await store.listChecksOfErasedRuns(new Date().toISOString(), 10)).toEqual([]);
    await store.setCheckDue('own', null);
    expect(await store.listChecksOfErasedRuns('2031-01-01T00:00:00Z', 10)).toEqual([]);
  });
});

it.runIf(nodeSqliteAvailable)('the table of waiting checks goes with a rollback', async () => {
  const { db, raw } = createNodeSqliteD1();
  await migrate(db);
  const has = () => raw.prepare(`SELECT 1 FROM sqlite_master WHERE name = 'checks_of_erased_runs'`).all().length;
  expect(has()).toBe(1);
  await rollbackLatest(db);
  expect(has()).toBe(0);
  await migrate(db);
  expect(has()).toBe(1);
});
