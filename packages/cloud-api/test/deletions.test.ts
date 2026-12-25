/** Deleting a run, project, team or account: however much there is, and when a run still waits for its turn. */
import { afterEach, beforeEach, describe as describeBase, expect, it, vi } from 'vitest';
import { hashKey } from '../src/auth/keys.js';
import { currentMonth } from '../src/db/store.js';
import { migrate, rollbackLatest } from '../src/db/migrate.js';
import worker, { app } from '../src/index.js';
import { executeRun } from '../src/run-pipeline.js';
import { countedD1, D1_LIMIT } from './helpers/counted-d1.js';
import { image, makeMonitor, makeRun, result, sandboxAnswer, setupApp } from './helpers/d1-app.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const executeInSandbox = vi.hoisted(() => vi.fn());
vi.mock('../src/daytona-runner.js', async (original) => ({ ...(await original<object>()), executeInSandbox }));

const describe = nodeSqliteAvailable ? describeBase : describeBase.skip;
const SECRET = 's'.repeat(40);
let ctx: Awaited<ReturnType<typeof setupApp>>;
let d1: ReturnType<typeof countedD1>;
let env: Parameters<typeof worker.scheduled>[1];
/** What the GitHub App was told, and what it answers. */
let told: Array<{ checkRunId: string; conclusion: string; title: string }>;
let isAppUp: boolean;

beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  ctx = await setupApp();
  await ctx.store.createApiKey({ keyHash: await hashKey('fg_ann'), userId: 'ann', name: 'k', createdAt: '2026-01-01T00:00:00Z' });
  d1 = countedD1(ctx.db, D1_LIMIT);
  env = { ...ctx.env, DB: d1.DB, ENVIRONMENT: 'production', GITHUB_APP_URL: 'https://app.test', FRONTGUARD_CALLBACK_SECRET: SECRET } as never;
  told = [];
  isAppUp = true;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (!isAppUp) return new Response('down', { status: 503 });
    const { conclusion, title } = JSON.parse(String(init?.body)) as { conclusion: string; title: string };
    told.push({ checkRunId: url.split('/').at(-2)!, conclusion, title });
    return new Response('ok');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const api = (method: string, path: string) => app.request(path, { method, headers: { Authorization: 'Bearer fg_ann' } }, env);
const remove = async (path: string) => {
  d1.count.statements = 0;
  const res = await api('DELETE', path);
  expect([res.status, await res.json()]).toMatchObject([200, path === '/v1/account' ? { erased: true } : { deleted: true }]);
  return d1.count.statements;
};
const tick = async () => {
  d1.count.statements = 0;
  const work: Promise<unknown>[] = [];
  await worker.scheduled({ cron: '', scheduledTime: Date.now() } as never, env, { waitUntil: (promise: Promise<unknown>) => void work.push(promise) } as never);
  await Promise.all(work);
  return d1.count.statements;
};
const rows = (table: string, where = '1') => (ctx.raw.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get() as { n: number }).n;

const PLACES = [
  ['project', '/v1/teams/t/projects/p'],
  ['team', '/v1/teams/t'],
  ['account', '/v1/account'],
] as const;

describe.each(PLACES)('a %s with 5,000 runs', (what, path) => {
  it('is gone at once, and its runs and images go in a few invocations that each stay far below the limit of D1', async () => {
    await ctx.store.createProject({ id: 'p2', teamId: 't', name: 'blog', createdAt: '2026-01-01T00:00:00Z' });
    if (what === 'account') await ctx.store.removeMember('t', 'bob');
    const insert = `INSERT INTO runs (id, user_id, project_id, status, config, routes_count, regressions_count, baselines_approved, created_at)
      SELECT 'r' || value, CASE value % 2 WHEN 0 THEN 'ann' ELSE 'bob' END, 'p', 'completed', '{}', 1, 0, 0, '2026-05-01T00:00:00Z' FROM generated`;
    ctx.raw.exec(`WITH RECURSIVE generated(value) AS (SELECT 0 UNION ALL SELECT value + 1 FROM generated WHERE value < 4999) ${insert}`);
    ctx.raw.exec(`INSERT INTO screenshots (id, run_id, route, viewport, browser, type, r2_key, created_at)
      SELECT 's' || id, id, '/', 1440, 'chromium', 'current', user_id || '/' || id || '/x.png', created_at FROM runs`);
    // An attachment is in the folder of who uploaded it.
    ctx.raw.exec(`INSERT INTO run_attachments (id, run_id, kind, name, r2_key, created_at)
      SELECT 'a' || id, id, 'trace', 'trace.zip', 'eve/' || id || '/trace.zip', created_at FROM runs WHERE id LIKE '%7'`);
    for (const table of ['screenshots', 'run_attachments']) {
      for (const { r2_key } of ctx.raw.prepare(`SELECT r2_key FROM ${table}`).all() as Array<{ r2_key: string }>) ctx.bucket.images.set(r2_key, new Uint8Array(1));
    }
    await ctx.store.createRun(makeRun('other', { projectId: 'p2', status: 'completed' }), 'bob');
    const stay = ['bob/other/x.png', 'eve/own/x.png', 'cas/eve/x.png'];
    for (const key of [...stay, 'cas/t/x.png']) ctx.bucket.images.set(key, new Uint8Array(1));

    const counts = [await remove(path)];
    expect(await ctx.store.getRun('r1')).toBeNull();
    expect(await ctx.store.getRunOwner('r1')).toBeNull();
    expect(await ctx.store.listRuns('bob', { teamIds: ['t'] })).toHaveLength(what === 'project' ? 1 : 0);
    let ticks = 0;
    for (; rows('teams', 'deleted_at IS NOT NULL') > 0 && ticks < 30; ticks++) counts.push(await tick());
    expect([rows('runs', "project_id = 'p' OR project_id IS NULL"), rows('screenshots'), rows('team_projects', "id = 'p'")]).toEqual([0, 0, 0]);
    expect(rows('runs')).toBe(what === 'project' ? 1 : 0);
    expect([...ctx.bucket.images.keys()].sort()).toEqual((what === 'project' ? [...stay, 'cas/t/x.png'] : stay.slice(1)).sort());
    expect(ticks).toBeLessThanOrEqual(18);
    expect(Math.max(...counts), counts.join()).toBeLessThan(D1_LIMIT / 8);
  }, 60_000);
});

const month = currentMonth();
const used = async () => (await ctx.store.getTeamUsage('t', month)).runsCount;
/** A run whose place in the quota of the team is taken, and that a GitHub check waits for. */
const queue = async (id: string, checkRunId = 7) => {
  await ctx.store.tryReserveTeamRun('t', month, 100);
  await ctx.store.createRun(
    makeRun(id, { projectId: 'p', createdAt: new Date().toISOString(), github: { owner: 'o', repo: 'r', commitSha: 'a'.repeat(40), prNumber: 1 } } as never),
    'ann',
    { teamId: 't', month, screenshots: 0, aiCalls: 0, checkRunId, installationId: 3 } as never,
    { idempotencyKey: `key-${id}` },
  );
};

describe('a run that is deleted before it began', () => {
  it.each([['run', '/v1/runs/r'], ['project', '/v1/teams/t/projects/p']])('with its %s gives back what it reserved and tells its check', async (_what, path) => {
    await queue('r');
    expect(await used()).toBe(1);
    await remove(path);
    expect([await used(), told]).toMatchObject([0, [{ checkRunId: '7' }]]);
    expect(rows('runs')).toBe(0);
    await executeRun(env, 'r', ctx.store);
    expect(executeInSandbox).not.toHaveBeenCalled();
  });

  it.each([['team', '/v1/teams/t'], ['account', '/v1/account']])('with its %s tells its check', async (_what, path) => {
    await ctx.store.removeMember('t', 'bob');
    await queue('r');
    await remove(path);
    expect([told, rows('runs')]).toMatchObject([[{ checkRunId: '7' }], 0]);
  });

  it.each([['run', '/v1/runs/r'], ['project', '/v1/teams/t/projects/p'], ['team', '/v1/teams/t']])(
    'with its %s is out of sight at once, and goes once the check was told',
    async (_what, path) => {
      await queue('r');
      isAppUp = false;
      await remove(path);
      await tick();
      expect([(await api('GET', '/v1/runs/r')).status, await ctx.store.listRuns('ann', { teamIds: ['t'] })]).toEqual([404, []]);
      expect(await ctx.store.getRunByIdempotencyKey('ann', 'key-r')).toBeNull();
      expect(rows('runs')).toBe(1);
      isAppUp = true;
      await tick();
      await tick();
      expect([told, rows('runs'), rows('teams', 'deleted_at IS NOT NULL')]).toMatchObject([[{ checkRunId: '7' }], 0, 0]);
    },
  );

  it('is given back by the cron trigger when there are too many for one request', async () => {
    for (let i = 0; i < 70; i++) await queue(`r${i}`, i + 1);
    const counts = [await remove('/v1/teams/t/projects/p')];
    expect(rows('runs')).toBe(30);
    for (let i = 0; i < 4; i++) counts.push(await tick());
    expect([await used(), new Set(told.map(({ checkRunId }) => checkRunId)).size, told.length, rows('runs')]).toEqual([0, 70, 70, 0]);
    expect(Math.max(...counts), counts.join()).toBeLessThan(D1_LIMIT / 2);
  });

  it('does not begin when its message comes from the queue before the cron trigger', async () => {
    await queue('r');
    await ctx.store.deleteProject('p', 't');
    await executeRun(env, 'r', ctx.store);
    expect(executeInSandbox).not.toHaveBeenCalled();
    expect([await used(), told.length]).toEqual([0, 1]);
  });
});

describe('a run that is deleted while it takes screenshots', () => {
  it.each([['run', '/v1/runs/r'], ['project', '/v1/teams/t/projects/p'], ['team', '/v1/teams/t']])('with its %s tells its check, is not given back and stays hidden', async (what, path) => {
    await queue('r');
    executeInSandbox.mockImplementation(async () => {
      await remove(path);
      return sandboxAnswer([result('/', 'new')], [image('/', 'current', 1)]);
    });
    await executeRun(env, 'r', ctx.store);
    expect([told.length, ctx.bucket.images.size]).toEqual([1, 0]);
    if (what !== 'team') expect(await used()).toBe(1);
    expect([await ctx.store.getRun('r'), await ctx.store.listRuns('ann', { teamIds: ['t'] })]).toEqual([null, []]);
    await tick();
    expect([rows('runs'), rows('teams', 'deleted_at IS NOT NULL')]).toEqual([0, 0]);
  });
});

it.runIf(nodeSqliteAvailable)('a team can have the id of a deleted one, and keeps its own images', async () => {
  vi.spyOn(ctx.bucket, 'delete').mockRejectedValue(new Error('R2 down'));
  ctx.bucket.images.set('ann/r/x.png', new Uint8Array(1));
  await ctx.store.createRun(makeRun('r', { projectId: 'p', status: 'completed' }), 'ann');
  await remove('/v1/teams/t');
  vi.mocked(ctx.bucket.delete).mockRestore();
  await ctx.store.createTeam({ id: 't', name: 'New', plan: 'free', createdAt: '2026-02-01T00:00:00Z' }, 'ann');
  ctx.bucket.images.set('cas/t/new.png', new Uint8Array(1));
  await tick();
  expect([[...ctx.bucket.images.keys()], await ctx.store.getTeam('t'), rows('runs')]).toMatchObject([['cas/t/new.png'], { name: 'New' }, 0]);
});

it.runIf(nodeSqliteAvailable)('what is still to be deleted is known again after a rollback and an upgrade', async () => {
  await queue('r');
  isAppUp = false;
  await remove('/v1/teams/t/projects/p');
  expect(await rollbackLatest(ctx.db)).toBe('011');
  await migrate(ctx.db);
  expect([await ctx.store.getRun('r'), rows('teams', 'deleted_at IS NOT NULL')]).toEqual([null, 1]);
});

it.runIf(nodeSqliteAvailable)('a monitor goes on without its deleted project', async () => {
  await ctx.store.createMonitor(makeMonitor({ projectId: 'p' }));
  await remove('/v1/teams/t/projects/p');
  const monitor = await ctx.store.getMonitor('m');
  expect([monitor?.enabled, monitor?.projectId]).toEqual([true, undefined]);
});
