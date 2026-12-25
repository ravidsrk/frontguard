/**
 * How many statements one cron tick sends to D1. Cloudflare refuses more than 1,000 in one invocation on Workers Free
 * (10,000 on Workers Paid), so nothing may send one for each monitor, account or run that there is.
 */
import { afterEach, beforeEach, describe as describeBase, expect, it, vi } from 'vitest';
import { D1Store } from '../src/db/d1-store.js';
import type { RunQueueMessage } from '../src/db/factory.js';
import { migrate } from '../src/db/migrate.js';
import type { Monitor } from '../src/db/monitors.js';
import worker from '../src/index.js';
import { countedD1, D1_LIMIT } from './helpers/counted-d1.js';
import { makeMonitor, makeRun } from './helpers/d1-app.js';
import { createNodeSqliteD1, nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

vi.mock('../src/daytona-runner.js', async (original) => ({ ...(await original<object>()), executeInSandbox: async () => { throw new Error('no sandbox'); } }));

const describe = nodeSqliteAvailable ? describeBase : describeBase.skip;
const NOW = new Date('2026-05-10T12:00:00Z');
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000).toISOString();

beforeEach(() => {
  for (const method of ['log', 'warn', 'error'] as const) vi.spyOn(console, method).mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  vi.stubGlobal('fetch', async () => new Response('ok'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function setup() {
  const { db, raw } = createNodeSqliteD1();
  await migrate(db);
  const store = new D1Store(db);
  const { DB, count } = countedD1(db);
  /** One cron tick. Answers with the number of statements, and with the monitors that went to the queue. */
  async function tick(now = NOW, queue = true) {
    vi.setSystemTime(now);
    const before = count.statements;
    const queued: string[] = [];
    const send = async (message: RunQueueMessage) => void ('monitorId' in message && queued.push(message.monitorId));
    const work: Promise<unknown>[] = [];
    const env = { DB, DAYTONA_API_KEY: 'k', GITHUB_APP_URL: 'https://app.test', FRONTGUARD_CALLBACK_SECRET: 's', ...(queue ? { RUN_QUEUE: { send } } : {}) };
    await worker.scheduled({ cron: '', scheduledTime: now.getTime() }, env, { waitUntil: (promise) => void work.push(promise) });
    await Promise.all(work);
    return { statements: count.statements - before, queued };
  }
  const user = (id: string, plan = 'business') => store.createUser({ id, plan, createdAt: '2026-01-01T00:00:00Z' });
  const monitor = (id: string, userId: string, over: Partial<Monitor> = {}) => store.createMonitor(makeMonitor({ id, userId, ...over }));

  const things: Record<Thing, (i: number) => Promise<void>> = {
    'monitors without minutes, each with a payer of its own': async (i: number) => {
      await user(`skip${i}`);
      await store.addSandboxMinutes(`skip${i}`, '2026-05', 3000);
      await skipped(`skip${i}`, `skip${i}`);
    },
    'monitors without minutes of one person': async (i: number) => {
      if (i === 0) await user('one');
      if (i === 0) await store.addSandboxMinutes('one', '2026-05', 3000);
      await skipped(`one${i}`, 'one');
    },
    'due monitors': async (i: number) => {
      await user(`due${i}`);
      await monitor(`due${i}`, `due${i}`, { lastRunAt: at(-600 - i) });
    },
    'monitors whose plan ended': async (i: number) => {
      await user(`ended${i}`, 'free');
      if (i === 0) raw.prepare('INSERT INTO teams (id, name, created_at) VALUES (?, ?, ?)').run('ended', 'E', at(-9000));
      if (i === 0) await store.createProject({ id: 'ended', teamId: 'ended', name: 'E', createdAt: at(-9000) });
      await store.addMember({ teamId: 'ended', userId: `ended${i}`, role: 'member', createdAt: at(-9000) });
      await monitor(`ended${i}`, `ended${i}`, { lastRunAt: at(-600), createdAt: at(-600), projectId: 'ended' });
    },
    'monitors that wait for a plan': async (i: number) => {
      await user(`wait${i}`, 'free');
      await monitor(`wait${i}`, `wait${i}`, { lastRunAt: at(-9000), createdAt: at(-9000) });
      raw.prepare('INSERT INTO monitor_alert_state (monitor_id, stop) VALUES (?, ?)').run(`wait${i}`, JSON.stringify({ reason: 'x', since: at(-9000) }));
    },
    'news to tell': async (i: number) => {
      await user(`news${i}`);
      await monitor(`news${i}`, `news${i}`, { lastRunAt: at(-1), alerts: { slack: 'https://hooks.slack.com/services/T/B/x' } });
      const alerts = [{ url: 'https://x.test', route: '/', viewport: 1440, diffPercentage: 1, threshold: 0.05 }];
      raw.prepare('INSERT INTO monitor_alert_state (monitor_id, news) VALUES (?, ?)').run(`news${i}`, JSON.stringify({ id: `n${i}`, tries: 0, nextTryAt: at(-5), alerts }));
    },
    'incidents of stopped monitors': async (i: number) => {
      await user(`page${i}`, 'free');
      await monitor(`page${i}`, `page${i}`, { enabled: false, alerts: { pagerduty: 'R'.repeat(32) } });
      raw.prepare('INSERT INTO monitor_alert_state (monitor_id, told) VALUES (?, ?)').run(`page${i}`, JSON.stringify({ channels: {}, incidents: [{ routingKey: 'R'.repeat(32), key: 'k' }] }));
    },
    'runs that never finished': async (i: number) => {
      if (i === 0) await user('runs');
      await store.createRun(makeRun(`stale${i}`, { createdAt: '2026-01-01T00:00:00Z' }), 'runs');
    },
    'checks that wait for their result': async (i: number) => {
      if (i === 0) await user('checks');
      await store.createRun(makeRun(`check${i}`, { createdAt: at(-30) }), 'checks', { checkRunId: i + 1, installationId: 1 } as never);
      raw.prepare(`UPDATE runs SET status = 'completed', results = '[]', check_due = ? WHERE id = ?`).run(at(-10), `check${i}`);
    },
    'runs of deleted monitors': async (i: number) => {
      if (i === 0) await user('left');
      await store.createRun(makeRun(`left${i}`, { createdAt: '2026-01-01T00:00:00Z' }), 'left', undefined, { monitorId: 'gone' });
      raw.prepare(`UPDATE runs SET status = 'completed' WHERE id = ?`).run(`left${i}`);
    },
    'runs of deleted projects': async (i: number) => {
      if (i === 0) await user('deleted');
      if (i === 0) raw.prepare('INSERT INTO teams (id, name, created_at, deleted_at) VALUES (?, ?, ?, ?)').run('deleted p', '', at(-10), at(-10));
      if (i === 0) raw.prepare('INSERT INTO team_projects (id, team_id, name, created_at) VALUES (?, ?, ?, ?)').run('deleted p', 'deleted p', '', at(-10));
      await store.createRun(makeRun(`hidden${i}`, { createdAt: at(-20) }), 'deleted');
      raw.prepare('UPDATE runs SET project_id = ?, status = ? WHERE id = ?').run('deleted p', i % 10 ? 'completed' : 'queued', `hidden${i}`);
    },
    'erased accounts': async (i: number) => {
      raw.prepare('INSERT INTO account_write_locks (user_id, closed_at, sweep_due) VALUES (?, ?, ?)').run(`gone${i}`, at(-60), at(-30));
    },
    'deleted teams without runs': async (i: number) => {
      raw.prepare('INSERT INTO teams (id, name, created_at, deleted_at) VALUES (?, ?, ?, ?)').run(`deleted t${i}`, '', at(-10), at(-10));
    },
  };
  /** Its last turn found no minutes, and the next one is in a week. */
  async function skipped(id: string, userId: string, over: Partial<Monitor> = {}) {
    const lastRunAt = at(-60);
    await monitor(id, userId, { ...over, intervalMinutes: 10_080, lastRunAt, lastStatus: 'error' });
    await store.addMonitorRun({ id: `r-${id}`, monitorId: id, userId, status: 'error', regressionsCount: 0, attempts: 0, createdAt: lastRunAt });
  }
  async function add(thing: Thing, howMany: number) {
    raw.exec('BEGIN');
    for (let i = 0; i < howMany; i++) await things[thing](i);
    raw.exec('COMMIT');
  }
  return { store, raw, add, tick, user, monitor, skipped };
}
const THINGS = [
  'monitors without minutes, each with a payer of its own', 'monitors without minutes of one person', 'due monitors', 'monitors whose plan ended', 'monitors that wait for a plan',
  'news to tell', 'incidents of stopped monitors', 'runs that never finished', 'checks that wait for their result', 'runs of deleted monitors',
  'runs of deleted projects', 'deleted teams without runs', 'erased accounts',
] as const;
type Thing = (typeof THINGS)[number];

describe('one cron tick', () => {
  it.each(THINGS)('sends no more statements to D1 for more %s', async (thing) => {
    const counts: number[] = [];
    for (const howMany of [400, 1000]) {
      const { add, tick } = await setup();
      await add(thing, howMany);
      counts.push((await tick()).statements);
    }
    expect(counts[1]).toBe(counts[0]);
    expect(counts[0]).toBeLessThan(D1_LIMIT / 4);
  });

  it.each([['with', true], ['without', false]] as const)('stays below the limit of D1 when all of them come together, %s a queue', async (_how, queue) => {
    const { add, tick } = await setup();
    for (const thing of THINGS) await add(thing, 400);
    const { statements } = await tick(NOW, queue);
    expect(statements).toBeGreaterThan(100);
    expect(statements).toBeLessThan(D1_LIMIT);
  }, 30_000);

  it('gives every due monitor its turn, the one that waits longest first', async () => {
    const { add, tick } = await setup();
    await add('monitors without minutes, each with a payer of its own', 300);
    await add('due monitors', 450);
    const ticks = [];
    for (const minutes of [0, 15, 30]) ticks.push((await tick(new Date(at(minutes)))).queued);
    expect(ticks.map((queued) => queued.length)).toEqual([200, 200, 50]);
    expect(ticks.flat()).toEqual(Array.from({ length: 450 }, (_, i) => `due${449 - i}`));
  });

  it.each([
    ['failUnfinishedRun', 'runs that never finished', `SELECT count(*) AS n FROM runs WHERE status = 'failed'`, 5],
    ['deleteRun', 'runs of deleted monitors', `SELECT 45 - count(*) AS n FROM runs`, 5],
  ] as const)('gets to the others behind many runs that %s cannot change', async (method, thing, done, others) => {
    const { raw, add, tick } = await setup();
    await add(thing, 45);
    const real = D1Store.prototype[method] as (...args: unknown[]) => Promise<boolean>;
    vi.spyOn(D1Store.prototype, method).mockImplementation(function (this: D1Store, id: string, ...rest: unknown[]) {
      return Number(id.replace(/\D/g, '')) < 45 - others ? Promise.reject(new Error('stuck')) : real.call(this, id, ...rest);
    } as never);
    for (let i = 0; i < 40; i++) await tick();
    expect(raw.prepare(done).get()).toEqual({ n: others });
  });

  it('knows for each skipped monitor who pays, and checks those that have minutes again', async () => {
    const { store, tick, user, skipped } = await setup();
    const team = (id: string, plan: string, owner: string) => store.createTeam({ id, name: id, plan, createdAt: '2026-01-01T00:00:00Z' }, owner);
    for (const id of ['ann', 'bob', 'cy']) await user(id);
    // Ann pays with a team of hers, Bob for himself, and Cy's project with the team of somebody else.
    await team('of-ann', 'pro', 'ann');
    await team('free-of-bob', 'free', 'bob');
    await team('of-ann-2', 'pro', 'ann');
    await store.addMember({ teamId: 'of-ann-2', userId: 'cy', role: 'member', createdAt: '2026-01-01T00:00:00Z' });
    await store.createProject({ id: 'p', teamId: 'of-ann-2', name: 'P', createdAt: '2026-01-01T00:00:00Z' });
    await skipped('m-ann', 'ann');
    await skipped('m-bob', 'bob');
    await skipped('m-cy', 'cy', { projectId: 'p' });
    const useUp = {
      ann: () => store.addTeamSandboxMinutes('of-ann', '2026-05', 500),
      bob: () => store.addSandboxMinutes('bob', '2026-05', 3000),
      cy: () => store.addTeamSandboxMinutes('of-ann-2', '2026-05', 500),
    };
    for (const use of Object.values(useUp)) await use();
    expect((await tick()).queued).toEqual([]);
    await store.updateTeam('of-ann', { plan: 'business' });
    expect((await tick(new Date(at(15)))).queued).toEqual(['m-ann']);
    await store.updateTeam('of-ann-2', { plan: 'business' });
    expect((await tick(new Date(at(30)))).queued).toEqual(['m-cy']);
    expect((await tick(new Date('2026-06-01T00:00:00Z'))).queued).toContain('m-bob');
  });
});
