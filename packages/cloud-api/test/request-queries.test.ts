/** How many statements one request sends to D1 when there is a lot of everything. It may not depend on how much that is. */
import { afterEach, beforeEach, describe as describeBase, expect, it, vi } from 'vitest';
import { hashKey } from '../src/auth/keys.js';
import { newStop } from '../src/db/monitors.js';
import worker, { app } from '../src/index.js';
import { countedD1, D1_LIMIT } from './helpers/counted-d1.js';
import { browserFor, makeMonitor, makeRun, setupApp } from './helpers/d1-app.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

vi.mock('../src/daytona-runner.js', async (original) => ({ ...(await original<object>()), executeInSandbox: async () => { throw new Error('no sandbox'); } }));

const describe = nodeSqliteAvailable ? describeBase : describeBase.skip;
const at = '2026-01-01T00:00:00Z';
const MANY = 300;
const LIMIT = D1_LIMIT / 10;
/** With the look at the baselines of 50 monitors, eight statements each. */
const LIMIT_OF_LIST = D1_LIMIT / 2;

let ctx: Awaited<ReturnType<typeof setupApp>>;
let d1: ReturnType<typeof countedD1>;
let env: Parameters<typeof worker.queue>[1];
beforeEach(async () => {
  for (const method of ['log', 'warn', 'error'] as const) vi.spyOn(console, method).mockImplementation(() => {});
  vi.stubGlobal('fetch', async () => new Response('ok'));
  ctx = await setupApp();
  await ctx.store.createApiKey({ keyHash: await hashKey('fg_ann'), userId: 'ann', name: 'k', createdAt: at });
  await ctx.store.createApiKey({ keyHash: await hashKey('fg_bob'), userId: 'bob', name: 'k', createdAt: at });
  d1 = countedD1(ctx.db);
  env = { ...ctx.env, DB: d1.DB, ENVIRONMENT: 'production' } as never;
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const count = async (request: () => Promise<Response>, status = 200) => {
  d1.count.statements = 0;
  const res = await request();
  expect(res.status, await res.clone().text()).toBe(status);
  return { statements: d1.count.statements, body: await res.text() };
};
const api = (method: string, path: string, body?: object, user = 'ann') =>
  app.request(path, { method, headers: { Authorization: `Bearer fg_${user}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }, env);
const visit = (path: string) => browserFor(env as never)('ann', path);
const rows = (from: string) => (ctx.raw.prepare(`SELECT COUNT(*) AS n FROM ${from}`).get() as { n: number }).n;
const times = async (work: (i: number) => Promise<unknown>, howMany = MANY) => {
  ctx.raw.exec('BEGIN');
  for (let i = 0; i < howMany; i++) await work(i);
  ctx.raw.exec('COMMIT');
};
/** Each monitor has a project of its own. A third was turned off, and the pages of another third wait for a yes. */
const manyMonitors = async (userId: string) => {
  await times(async (i) => {
    await ctx.store.createProject({ id: `p${i}`, teamId: 't', name: `shop ${i}`, createdAt: at });
    await ctx.store.createMonitor(makeMonitor({ id: `m${i}`, userId, projectId: `p${i}` }));
  });
  for (let i = 0; i < MANY; i += 3) await ctx.store.stopMonitor(`m${i}`, newStop('It was stopped.', new Date(at)));
  await ctx.store.awaitYes(new Map(Array.from({ length: MANY / 3 }, (_, i) => [`m${3 * i + 1}`, ['1440 /']])), at, 'r');
};

describe('a request of somebody with 300 monitors, each in a project of its own', () => {
  beforeEach(() => manyMonitors('ann'));

  it.each([
    ['the dashboard', () => visit('/dashboard'), LIMIT_OF_LIST, '100 of 300 sites need a look'],
    ['the list of monitors', () => api('GET', '/v1/monitors'), LIMIT, 'It was stopped.'],
  ])('for %s says which are not checked', async (_what, request, limit, text) => {
    const { statements, body } = await count(request);
    expect(body).toContain(text);
    expect(statements).toBeLessThan(limit);
  });

  it('says so when the minutes are used up', async () => {
    await ctx.store.addTeamSandboxMinutes('t', new Date().toISOString().slice(0, 7), 10_000_000);
    const { statements, body } = await count(() => api('GET', '/v1/monitors'));
    expect(body.match(/minutes for this month are used up/g)).toHaveLength(200);
    expect(statements).toBeLessThan(LIMIT);
  });

  it('erases the account', async () => {
    await ctx.store.removeMember('t', 'bob');
    expect((await count(() => api('DELETE', '/v1/account'))).statements).toBeLessThan(LIMIT);
  });
});

it.runIf(nodeSqliteAvailable)('the ignored regions of many projects are listed with a few statements', async () => {
  await times(async (i) => {
    await ctx.store.createProject({ id: `p${i}`, teamId: 't', name: `shop ${i}`, createdAt: at });
    await ctx.store.createMask({ id: `k${i}`, userId: 'ann', route: '/', viewport: 1440, x: 0, y: 0, width: 1, height: 1, createdAt: at, scope: `p${i}` });
  });
  const { statements, body } = await count(() => visit('/dashboard/settings/masks'));
  expect(body).toContain('shop 299');
  expect(statements).toBeLessThan(LIMIT);
});

it.runIf(nodeSqliteAvailable)('a member with many monitors is removed with a few statements', async () => {
  await manyMonitors('bob');
  const { statements, body } = await count(() => api('DELETE', '/v1/teams/t/members/bob'));
  expect([JSON.parse(body), statements < LIMIT]).toEqual([{ removed: true, monitorsStopped: 200 }, true]);
  const monitors = await ctx.store.listMonitors('bob');
  expect(monitors.filter((m) => m.enabled || m.projectId)).toEqual([]);
});

describe('a team with many owners', () => {
  beforeEach(() =>
    times(async (i) => {
      await ctx.store.createUser({ id: `u${i}`, plan: 'business', createdAt: at });
      await ctx.store.addMember({ teamId: 't', userId: `u${i}`, role: 'owner', createdAt: at });
    }),
  );

  it('is deleted with a few statements, and nobody keeps its plan', async () => {
    await ctx.store.createTeam({ id: 't2', name: 'Other', plan: 'pro', createdAt: at }, 'u7');
    expect((await count(() => api('DELETE', '/v1/teams/t'))).statements).toBeLessThan(LIMIT);
    expect([(await ctx.store.getUser('u7'))?.plan, (await ctx.store.getUser('u299'))?.plan, (await ctx.store.getUser('bob'))?.plan]).toEqual(['pro', 'free', 'business']);
  });
});

it.runIf(nodeSqliteAvailable)('somebody who is alone in many teams is erased with a few statements', async () => {
  await ctx.store.removeMember('t', 'bob');
  for (let i = 0; i < MANY; i++) await ctx.store.createTeam({ id: `t${i}`, name: 'T', plan: 'free', createdAt: at }, 'ann');
  expect((await count(() => api('DELETE', '/v1/account'))).statements).toBeLessThan(2 * MANY);
});

it.runIf(nodeSqliteAvailable)('a run of a project with many monitors is approved and rejected with a few statements', async () => {
  await ctx.store.createRun(makeRun('r', { projectId: 'p', status: 'completed', createdAt: '2026-02-01T00:00:00Z' }), 'ann');
  await ctx.store.addScreenshots([{ id: 's', runId: 'r', route: '/', viewport: 1440, browser: 'chromium', type: 'current', r2Key: 'ann/r/x.png', createdAt: '2026-02-01T00:00:00Z' }]);
  // Each has a later check that was compared with the run.
  await times(async (i) => {
    await ctx.store.createMonitor(makeMonitor({ id: `m${i}`, projectId: 'p' }));
    const shot = { r2Key: `k${i}`, route: '/', viewport: 1440, browser: 'chromium', type: 'current', comparedWith: 'r' };
    await ctx.store.addMonitorRun({ id: `c${i}`, monitorId: `m${i}`, userId: 'ann', runId: `of${i}`, status: 'passed', regressionsCount: 0, attempts: 1, screenshots: [shot], createdAt: `2026-02-02T00:00:00Z` } as never);
  });
  const yes = await count(() => api('POST', '/v1/baselines/r/approve', { confirmHumanReview: true }));
  const no = await count(() => api('POST', '/v1/teams/t/projects/p/runs/r/review', { status: 'rejected' }), 201);
  expect(rows(`monitor_runs, json_each(screenshots) shot WHERE json_extract(shot.value, '$.rejected') = 1`)).toBe(MANY);
  expect(rows('monitor_pages_awaiting_yes')).toBe(MANY);
  expect([yes.statements < LIMIT, no.statements < LIMIT], `${yes.statements}, ${no.statements}`).toEqual([true, true]);
});
