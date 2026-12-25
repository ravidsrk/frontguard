/** When monitors run, what they compare with and what their owner hears (C-11, C-12, C-28, C-41). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { allocateDemoUserId } from '../src/auth/demo-user.js';
import { rejectRun } from '../src/approve-run.js';
import * as alerts from '../src/alerts/index.js';
import { D1Store } from '../src/db/d1-store.js';
import { getMemoryStore, getStore, resetMemoryStore } from '../src/db/factory.js';
import { migrate } from '../src/db/migrate.js';
import type { Monitor, MonitorRun } from '../src/db/monitors.js';
import { currentMonth, InMemoryStore, type Store } from '../src/db/store.js';
import { app } from '../src/index.js';
import { consumeRunQueue } from '../src/queue.js';
import * as processor from '../src/processor.js';
import { MONITORS_PER_TICK, runMonitor, runScheduledChecks } from '../src/scheduler.js';
import { createNodeSqliteD1, nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const noon = new Date('2026-01-01T12:00:00.000Z');
const minutes = (n: number, ms = 0) => new Date(noon.getTime() + n * 60_000 + ms);

function makeMonitor(over: Partial<Monitor> = {}): Monitor {
  return {
    id: 'm1',
    userId: 'u1',
    name: 'Home',
    url: 'https://example.com',
    routes: ['/'],
    viewports: [1440],
    intervalMinutes: 15,
    alertThreshold: 0.05,
    enabled: true,
    createdAt: '2026-01-01T00:00:00Z',
    ...over,
  };
}

const stores: Array<[string, () => Promise<Store>]> = [
  ['memory', async () => new InMemoryStore()],
  ...(nodeSqliteAvailable
    ? [['D1', async () => {
        const { db } = createNodeSqliteD1();
        await migrate(db);
        return new D1Store(db);
      }] as [string, () => Promise<Store>]]
    : []),
];

beforeEach(() => resetMemoryStore());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe.each(stores)('%s store', (_kind, create) => {
  it('gives a monitor its turn at every tick, even one that starts a little early', async () => {
    const store = await create();
    await store.createUser({ id: 'u1', plan: 'business', createdAt: '2026-01-01T00:00:00Z' });
    await store.createMonitor(makeMonitor());
    const missed: number[] = [];
    for (let i = 0; i < 300; i++) {
      // Odd milliseconds are where comparing fractions of a day went wrong.
      const last = minutes(i * 7, i * 37);
      await store.updateMonitor('m1', { lastRunAt: last.toISOString(), leasedUntil: undefined });
      const next = new Date(last.getTime() + 15 * 60_000 - (i % 2) * 900);
      if (!(await store.tryClaimDueMonitor('m1', next, 1000))) missed.push(i);
    }
    expect(missed).toEqual([]);
    await store.updateMonitor('m1', { lastRunAt: noon.toISOString(), leasedUntil: undefined });
    expect(await store.tryClaimDueMonitor('m1', minutes(13), 1000)).toBeNull();
    expect(await store.listDueMonitors(minutes(13))).toEqual([]);
  });

  it('gives a monitor its turn again after one in which nothing was checked', async () => {
    const store = await create();
    await store.createUser({ id: 'u1', plan: 'business', createdAt: '2026-01-01T00:00:00Z' });
    await store.createMonitor(makeMonitor({ intervalMinutes: 10_080 }));
    const entry = async (at: Date, attempts: number) => {
      await store.addMonitorRun({ id: at.toISOString(), monitorId: 'm1', userId: 'u1', status: attempts ? 'passed' : 'error', regressionsCount: 0, attempts, createdAt: at.toISOString() });
      await store.updateMonitor('m1', { lastRunAt: at.toISOString(), lastStatus: attempts ? 'passed' : 'error', leasedUntil: undefined });
    };
    const due = async (at: Date) => [(await store.listDueMonitors(at)).length, (await store.tryClaimDueMonitor('m1', at, 1000)) ? 1 : 0];
    await entry(noon, 1);
    expect(await due(minutes(15))).toEqual([0, 0]);
    await entry(minutes(30), 0);
    expect(await due(minutes(45))).toEqual([1, 1]);
    await entry(minutes(60), 1);
    expect(await due(minutes(75))).toEqual([0, 0]);
    await entry(minutes(90), 0);
    await store.updateMonitor('m1', { enabled: false });
    expect(await due(minutes(105))).toEqual([0, 0]);
  });

  it('has no outcomes of a monitor that was not checked since its address changed', async () => {
    const store = await create();
    await store.createUser({ id: 'u1', plan: 'business', createdAt: '2026-01-01T00:00:00Z' });
    await store.createMonitor(makeMonitor());
    await store.addMonitorRun({ id: 'old', monitorId: 'm1', userId: 'u1', status: 'regression', regressionsCount: 1, attempts: 1, createdAt: noon.toISOString() });
    expect([...await store.listRecentOutcomes('u1', 30)]).toEqual([['m1', [{ status: 'regression', attempts: 1, createdAt: noon.toISOString() }]]]);
    await store.updateMonitor('m1', { url: 'https://other.example' });
    expect([...await store.listRecentOutcomes('u1', 30)]).toEqual([]);
  });

  it('lets one delivery of a queued monitor start, as long as its lease lasts', async () => {
    const store = await create();
    await store.createUser({ id: 'u1', plan: 'business', createdAt: '2026-01-01T00:00:00Z' });
    await store.createMonitor(makeMonitor());
    const lease = (await store.tryClaimDueMonitor('m1', noon, 60 * 60_000))!.leasedUntil!;
    expect(await store.startCheck('m1', lease, minutes(61), 1000)).toBeNull();
    const starts = await Promise.all([1, 2].map(() => store.startCheck('m1', lease, minutes(5), 15 * 60_000)));
    expect(starts.filter(Boolean)).toHaveLength(1);
    expect((await store.getMonitor('m1'))?.leasedUntil).toBe(minutes(20).toISOString());
    await store.updateMonitor('m1', { enabled: false });
    expect(await store.startCheck('m1', minutes(20).toISOString(), minutes(6), 1000)).toBeNull();
  });

  it('finds what to compare with behind any number of failed checks', async () => {
    const store = await create();
    await store.createUser({ id: 'u1', plan: 'business', createdAt: '2026-01-01T00:00:00Z' });
    await store.createMonitor(makeMonitor());
    const screenshots = [{ route: '/', r2Key: 'u1/r/1.png', viewport: 1440, browser: 'chromium', type: 'baseline' as const }];
    const run = (id: string, at: Date, over: Partial<MonitorRun>): Promise<void> =>
      store.addMonitorRun({
        id, monitorId: 'm1', userId: 'u1', status: 'passed', regressionsCount: 0, attempts: 1, createdAt: at.toISOString(), ...over,
      });
    await run('approved', minutes(-60), { runId: 'r-approved', status: 'regression', screenshots });
    await run('good', minutes(0), { runId: 'r-good', screenshots });
    for (let i = 1; i <= 30; i++) await run(`e${i}`, minutes(i), { status: 'error', screenshots: i % 2 ? undefined : [] });
    await store.createRun(
      { id: 'r-approved', url: 'https://example.com', routes: ['/'], viewports: [1440], browsers: ['chromium'], status: 'completed', baselinesApproved: true, createdAt: noon.toISOString() },
      'u1',
    );
    await store.addApproval({ id: 'a1', runId: 'r-approved', reviewerUserId: 'u1', status: 'approved', createdAt: noon.toISOString() });
    const found = await store.listMonitorBaselines('m1');
    expect(found.passed.map((r) => r.id)).toEqual(['good']);
    expect(found.approved.map((r) => r.id)).toEqual(['approved']);
  });

  it('does not compare with a check that used a project baseline rejected since', async () => {
    const store = await create();
    const createdAt = noon.toISOString();
    await store.createUser({ id: 'u1', plan: 'business', createdAt });
    await store.createTeam({ id: 't', name: 'T', plan: 'business', createdAt }, 'u1');
    await store.createProject({ id: 'p', teamId: 't', name: 'P', createdAt });
    await store.createMonitor(makeMonitor({ projectId: 'p' }));
    const shoot = async (id: string, route: string) => {
      await store.createRun(
        { id, url: 'https://example.com', routes: [{ path: route }], viewports: [1440], browsers: ['chromium'], status: 'completed', threshold: 0.01, ai: null, results: [], reportUrl: null, projectId: 'p', createdAt },
        'u1',
      );
      await store.addScreenshot({ id: `s-${id}`, runId: id, route, viewport: 1440, browser: 'chromium', type: 'current', r2Key: id, createdAt });
    };
    const passed = async (id: string, route: string, minute: number) => {
      await shoot(id, route);
      await store.addMonitorRun({
        id, runId: id, monitorId: 'm1', userId: 'u1', status: 'passed', regressionsCount: 0, attempts: 1, createdAt: minutes(minute).toISOString(),
        screenshots: [{ route, r2Key: id, viewport: 1440, browser: 'chromium', type: 'current' }],
      });
    };
    const ids = async () => (await store.listMonitorBaselines('m1')).passed.map((r) => r.id).sort();
    await shoot('base', '/');
    await passed('before', '/', 0);
    await store.addApproval({ id: 'a', runId: 'base', reviewerUserId: 'u1', status: 'approved', createdAt: minutes(10).toISOString() });
    await store.updateRun('base', { baselinesApproved: true });
    await passed('during', '/', 20);
    await passed('other-page', '/x', 20);
    expect(await ids()).toEqual(['during', 'other-page']);
    vi.useFakeTimers({ now: minutes(30), toFake: ['Date'] });
    await rejectRun(store, (await store.getRun('base'))!, 'u1');
    vi.useRealTimers();
    expect(await ids()).toEqual(['before', 'other-page']);
    await passed('after', '/', 40);
    expect(await ids()).toEqual(['after', 'other-page']);
  });
});

it('refuses intervals shorter than the cron trigger', async () => {
  const res = await app.request('/v1/monitors', {
    method: 'POST',
    headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'x', url: 'https://example.com', intervalMinutes: 5 }),
  });
  expect(res.status).toBe(400);
  expect(JSON.stringify(await res.json())).toContain('15');
});

it('does not check a page once the sandbox minutes of the plan are used up', async () => {
  const store = getMemoryStore();
  await store.createUser({ id: 'u1', plan: 'business', createdAt: '2026-01-01T00:00:00Z' });
  await store.addSandboxMinutes('u1', currentMonth(noon), 3000);
  await store.createMonitor(makeMonitor());
  const processRun = vi.spyOn(processor, 'processRun');
  const { run } = await runMonitor({}, store, makeMonitor(), noon);
  expect(processRun).not.toHaveBeenCalled();
  expect(run).toMatchObject({ status: 'error', attempts: 0 });
  expect(run.error).toContain('3000 sandbox minutes');
  expect((await store.getUsage('u1', currentMonth(noon))).runsCount).toBe(0);
});

describe('a monitor whose minutes were used up at its turn', () => {
  const at = (iso: string) => new Date(iso);
  async function skipped(over: Partial<Monitor> = {}) {
    const store = getMemoryStore();
    await store.createUser({ id: 'u1', plan: 'business', createdAt: '2026-01-01T00:00:00Z' });
    await store.addSandboxMinutes('u1', '2026-01', 3000);
    await store.createMonitor(makeMonitor({ intervalMinutes: 10_080, ...over }));
    const processRun = vi.spyOn(processor, 'processRun').mockImplementation(async (run) => {
      Object.assign(run, { status: 'completed', results: [{ route: '/', viewport: 1440, browser: 'chromium', status: 'pass', diffPercentage: 0, timestamp: '' }] });
    });
    await runScheduledChecks({}, at('2026-01-30T12:00:00Z'));
    expect(await store.listMonitorRuns('m1')).toMatchObject([{ attempts: 0 }]);
    return { store, processRun };
  }

  it('is checked at the first tick of the next month, and then waits for its interval', async () => {
    const { store, processRun } = await skipped();
    for (const tick of ['2026-01-30T12:15:00Z', '2026-01-31T23:45:00Z']) {
      expect(await runScheduledChecks({}, at(tick))).toMatchObject({ processed: 0, skipped: 1 });
    }
    // One entry, not one for every tick.
    expect(await store.listMonitorRuns('m1')).toHaveLength(1);
    expect(await runScheduledChecks({}, at('2026-02-01T00:00:00Z'))).toMatchObject({ processed: 1, skipped: 0 });
    expect(await store.getMonitor('m1')).toMatchObject({ lastStatus: 'passed' });
    expect(await runScheduledChecks({}, at('2026-02-01T00:15:00Z'))).toMatchObject({ checked: 0 });
    expect(processRun).toHaveBeenCalledTimes(1);
  });

  it('is checked at the next tick when its plan has more minutes', async () => {
    // The team of its project pays, and has fewer minutes.
    const team = { id: 't', name: 'T', plan: 'pro', createdAt: '2026-01-01T00:00:00Z' };
    await getMemoryStore().createTeam(team, 'u1');
    await getMemoryStore().createProject({ id: 'p', name: 'P', teamId: 't', createdAt: '2026-01-01T00:00:00Z' });
    await getMemoryStore().addTeamSandboxMinutes('t', '2026-01', 500);
    const { store, processRun } = await skipped({ projectId: 'p' });
    expect(await runScheduledChecks({}, at('2026-01-30T12:15:00Z'))).toMatchObject({ processed: 0, skipped: 1 });
    await store.updateTeam('t', { plan: 'business' });
    await runScheduledChecks({}, at('2026-01-30T12:30:00Z'));
    expect(processRun).toHaveBeenCalledTimes(1);
  });

  it('still has an entry for each interval without minutes', async () => {
    const { store } = await skipped({ intervalMinutes: 60 });
    for (const tick of ['12:15', '12:30', '13:00']) await runScheduledChecks({}, at(`2026-01-30T${tick}:00Z`));
    expect(await store.listMonitorRuns('m1')).toHaveLength(2);
  });
});

it('tells the owner when a monitor is switched off', async () => {
  const store = getMemoryStore();
  const monitor = makeMonitor({ projectId: 'gone', alerts: { pagerduty: 'key' } });
  await store.createMonitor(monitor);
  const bodies: string[] = [];
  const send = (async (_url: string, init: RequestInit) => {
    bodies.push(String(init.body));
    return new Response('{}', { status: 202 });
  }) as unknown as typeof fetch;
  const { run } = await runMonitor({}, store, monitor, noon, send);
  expect((await store.getMonitor('m1'))?.enabled).toBe(false);
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toContain(run.error);
});

describe('with a queue', () => {
  const count = MONITORS_PER_TICK * 4;
  async function tick(send: (body: unknown) => Promise<void>) {
    const store = getMemoryStore();
    await store.createUser({ id: 'u1', plan: 'business', createdAt: '2026-01-01T00:00:00Z' });
    for (let i = 0; i < count; i++) await store.createMonitor(makeMonitor({ id: `m${i}` }));
    const now = new Date();
    return { store, now, summary: await runScheduledChecks({ RUN_QUEUE: { send } } as never, now) };
  }

  it('hands over all due monitors and checks each once', async () => {
    vi.spyOn(alerts, 'tellNews').mockResolvedValue({ reason: 'sent', deliveries: [] });
    const sent: never[] = [];
    const { store, summary } = await tick(async (body) => void sent.push(body as never));
    expect(summary).toMatchObject({ processed: count, deferred: 0 });
    expect(sent).toHaveLength(count);

    const message = { body: sent[0]!, ack: vi.fn(), retry: vi.fn() };
    // Queues can deliver a message twice, also at the same time.
    await Promise.all([1, 2].map(() => consumeRunQueue({ messages: [message, message] }, {} as never)));
    expect(message.ack).toHaveBeenCalledTimes(4);
    expect(await store.listMonitorRuns('m0')).toHaveLength(1);
    expect((await store.getMonitor('m0'))?.leasedUntil).toBeUndefined();
  });

  it('leaves monitors due when the queue does not take them', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { store, now, summary } = await tick(async () => Promise.reject(new Error('queue down')));
    expect(summary.errors).toBe(count);
    expect(await store.listDueMonitors(now)).toHaveLength(count);
    expect((await store.getMonitor('m0'))?.leasedUntil).toBeUndefined();
  });
});

describe.each([
  ['memory', async () => ({})],
  ...(nodeSqliteAvailable
    ? [['D1', async () => {
        const { db } = createNodeSqliteD1();
        await migrate(db);
        return { DB: db };
      }] as [string, () => Promise<object>]]
    : []),
])('an incident of a monitor that is not checked any more (%s)', (_kind, open) => {
  async function setup() {
    const env = { ...(await open()), DAYTONA_API_KEY: 'k' };
    const store = getStore(env as never);
    const owner = await allocateDemoUserId(store, 'ann');
    await store.createUser({ id: owner, plan: 'business', createdAt: '2026-01-01T00:00:00Z' });
    await store.createMonitor(makeMonitor({ userId: owner, alerts: { pagerduty: 'key-1' } }));
    let n = 0;
    vi.spyOn(processor, 'processRun').mockImplementation(async (run) => {
      run.status = 'failed';
      run.error = `Installing the browsers failed (exit code 1): log ${n++}`;
    });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const world = { sent: [] as string[], status: 200 };
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      world.sent.push((JSON.parse(String(init.body)) as { event_action: string }).event_action);
      return new Response('{}', { status: world.status });
    });
    let tick = 0;
    const taken = () => world.sent.splice(0);
    const check = async () => {
      await runScheduledChecks(env as never, minutes(20 * tick++));
      return taken();
    };
    const patch = (body: object) =>
      app.request('/v1/monitors/m1', { method: 'PATCH', headers: { Authorization: 'Bearer ann', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, env);
    expect(await check()).toEqual(['trigger']);
    expect(await check()).toEqual([]);
    return { store, owner, world, taken, check, patch };
  }

  /** The owner of the monitor may only look at its project from now on. */
  async function loseAccess(store: Store, owner: string) {
    await store.createUser({ id: 'boss', plan: 'business', createdAt: '2026-01-01T00:00:00Z' });
    await store.createTeam({ id: 't', name: 'T', plan: 'business', createdAt: '2026-01-01T00:00:00Z' }, 'boss');
    await store.createProject({ id: 'p', teamId: 't', name: 'shop', createdAt: '2026-01-01T00:00:00Z' });
    await store.addMember({ teamId: 't', userId: owner, role: 'viewer', createdAt: '2026-01-01T00:00:00Z' });
    await store.updateMonitor('m1', { projectId: 'p' });
  }

  it('is closed when somebody pauses it, and opens again when the problem is still there afterwards', async () => {
    const { taken, check, patch } = await setup();
    expect((await patch({ enabled: false })).status).toBe(200);
    expect(taken()).toEqual(['resolve']);
    expect(await check()).toEqual([]);
    await patch({ enabled: true });
    expect(await check()).toEqual(['trigger']);
  });

  it('is closed at a later tick when PagerDuty does not answer', async () => {
    const { world, taken, check, patch } = await setup();
    world.status = 503;
    await patch({ enabled: false });
    expect(taken()).toEqual(['resolve']);
    expect(await check()).toEqual(['resolve']);
    world.status = 200;
    expect(await check()).toEqual(['resolve']);
    expect(await check()).toEqual([]);
  });

  it('is opened again when the check goes on before anybody knows whether it was closed', async () => {
    const { world, taken, check, patch } = await setup();
    world.status = 503;
    await patch({ enabled: false });
    taken();
    world.status = 200;
    await patch({ enabled: true });
    expect(await check()).toEqual(['trigger']);
    expect(await check()).toEqual([]);
  });

  it('stays open when it says that the monitor was turned off, until somebody acts', async () => {
    const { store, owner, world, taken, check, patch } = await setup();
    await loseAccess(store, owner);
    expect(await check()).toEqual(['trigger', 'resolve']);
    expect((await store.getMonitor('m1'))?.enabled).toBe(false);
    expect([await check(), await check()]).toEqual([[], []]);
    await store.updateUserPlan(owner, 'free');
    expect(await check()).toEqual([]);
    await store.updateUserPlan(owner, 'business');
    // Turned off already, so this is no answer to it.
    await patch({ enabled: false });
    expect(taken()).toEqual([]);
    await patch({ enabled: true });
    expect(taken()).toEqual(['resolve']);
    expect(await check()).toEqual(['trigger']);
    // Now it is an incident like any other, which ends with a pause.
    world.status = 503;
    await patch({ enabled: false });
    world.status = 200;
    taken();
    expect(await check()).toEqual(['resolve']);
  });

  it('that says the monitor was turned off is closed by a resume, or else by a pause after it, also at the third try', async () => {
    const { store, owner, world, taken, check, patch } = await setup();
    await loseAccess(store, owner);
    expect(await check()).toEqual(['trigger', 'resolve']);
    world.status = 503;
    await patch({ enabled: true });
    expect(taken()).toEqual(['resolve']);
    await patch({ enabled: false });
    expect(taken()).toEqual(['resolve']);
    world.status = 200;
    expect(await check()).toEqual(['resolve']);
  });

  it('does not hold up the checks when PagerDuty hangs', async () => {
    const { store, check } = await setup();
    await store.createUser({ id: 'late', plan: 'free', createdAt: '2026-01-01T00:00:00Z' });
    const incidents = [1, 2].map((n) => ({ routingKey: 'hangs', key: `k${n}` }));
    for (let i = 0; i < 9; i++) {
      await store.createMonitor(makeMonitor({ id: `stopped-${i}`, userId: 'late', alerts: { pagerduty: 'hangs' } }));
      await store.setAlertState({ monitorId: `stopped-${i}`, told: { channels: {}, incidents } });
    }
    await store.updateMonitor('m1', { alerts: {} });
    let checkedAt: number | undefined;
    let asked = 0;
    const ran = vi.mocked(processor.processRun).getMockImplementation()!;
    vi.mocked(processor.processRun).mockImplementation(async (...args) => {
      checkedAt ??= Date.now();
      return ran(...args);
    });
    vi.useFakeTimers({ toFake: ['Date'], now: 0 });
    vi.stubGlobal('fetch', async () => {
      asked++;
      // Until the check was done, or for ever if it waits for this.
      for (let i = 0; i < 200 && checkedAt === undefined; i++) await new Promise((done) => setImmediate(done));
      vi.setSystemTime(Date.now() + 10_000);
      throw new Error('timeout');
    });
    try {
      await check();
      expect(checkedAt).toBe(0);
      expect(asked).toBeLessThanOrEqual(3);
      expect((await store.getMonitor('m1'))?.lastRunAt).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives way to one that says so when the plan ends, also one from before each channel had its record', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: minutes(0) });
    const { store, owner, check } = await setup();
    await store.setAlertState({ monitorId: 'm1', told: undefined });
    await store.updateUserPlan(owner, 'free');
    // Noted by one tick, and told by the next.
    expect(await check()).toEqual([]);
    expect(await check()).toEqual(['trigger', 'resolve']);
    expect(await check()).toEqual([]);
    await store.updateUserPlan(owner, 'business');
    expect(await check()).toEqual(['trigger', 'resolve']);
  });
});
