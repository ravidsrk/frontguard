/**
 * A monitor that Frontguard itself turns off: each channel hears of it once, also when it does not answer at first, and the
 * incident about it stays until somebody turns the monitor on or deletes it.
 */
import { afterEach, beforeEach, describe as describeBase, expect, it, vi } from 'vitest';
import type { MonitorAlertState } from '../src/db/monitors.js';
import { getMemoryStore, resetMemoryStore, type Bindings } from '../src/db/factory.js';
import type { Store } from '../src/db/store.js';
import { deleteMonitorAndRuns } from '../src/monitor-cleanup.js';
import { runScheduledChecks } from '../src/scheduler.js';
import { hashKey } from '../src/auth/keys.js';
import { app } from '../src/index.js';
import { apiRateLimiter } from '../src/rate-limit.js';
import { browserFor, image, makeMonitor, MemoryBucket, result, sandboxAnswer, SESSION_SECRET, setupApp } from './helpers/d1-app.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const executeInSandbox = vi.hoisted(() => vi.fn());
vi.mock('../src/daytona-runner.js', async (original) => ({ ...(await original<object>()), executeInSandbox }));

const SLACK = 'https://hooks.slack.com/services/T/B/one';
const STOP = /monitor disabled|is not available on the/;
type Kind = 'slack' | 'email' | 'pagerduty';
/** `lost`: it arrives, and nobody hears the answer. */
type Answer = number | 'lost';

let env: Bindings & { DAYTONA_API_KEY: string };
let store: Store;
let clock: number;
let isBroken: boolean;
let answers: Partial<Record<Kind, Answer>>;
/** What arrived, and the incidents that are open: by key, what they say. */
let heard: Array<{ kind: Kind; what: 'stopped' | 'broken' | 'fine' | 'resolve'; id?: string }>;
let open: Map<string, string>;
let sent: Record<Kind, number>;

async function setup(kind: string): Promise<void> {
  if (kind === 'd1') {
    ({ env, store } = await setupApp());
    await store.updateMemberRole('t', 'bob', 'member');
  } else {
    resetMemoryStore();
    store = getMemoryStore();
    const createdAt = '2026-01-01T00:00:00Z';
    for (const id of ['ann', 'bob']) await store.createUser({ id, plan: 'business', createdAt });
    await store.createTeam({ id: 't', name: 'Acme', plan: 'business', createdAt }, 'ann');
    await store.addMember({ teamId: 't', userId: 'bob', role: 'member', createdAt });
    await store.createProject({ id: 'p', teamId: 't', name: 'shop', createdAt });
    env = { SCREENSHOTS: new MemoryBucket(), DAYTONA_API_KEY: 'k', DASHBOARD_SESSION_SECRET: SESSION_SECRET } as unknown as typeof env;
  }
  Object.assign(env, { RESEND_API_KEY: 'only-for-tests' });
  for (const userId of ['ann', 'bob']) await store.createApiKey({ keyHash: await hashKey(`fg_${userId}`), userId, name: 'k', createdAt: '2026-01-01T00:00:00Z' });
  await store.createMonitor(makeMonitor({ userId: 'bob', projectId: 'p', alerts: { slack: SLACK, email: ['bob@x.test'], pagerduty: 'key' } }));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  clock = Date.UTC(2026, 4, 1);
  [isBroken, answers, heard, open, sent] = [false, {}, [], new Map(), { slack: 0, email: 0, pagerduty: 0 }];
  for (const method of ['warn', 'error'] as const) vi.spyOn(console, method).mockImplementation(() => {});
  executeInSandbox.mockReset().mockImplementation(async ({ baselineRestore }) => {
    const status = !baselineRestore?.baselines.length ? 'new' : isBroken ? 'regression' : 'pass';
    return sandboxAnswer([result('/', status)], status === 'new' ? [image('/', 'current', 1)] : []);
  });
  const mails = new Map<string, string>();
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (String(url).includes('/dns-query')) return Response.json({ Status: 0, Answer: String(url).includes('type=28') ? [] : [{ type: 1, data: '93.184.216.34' }] });
    const kind: Kind = String(url).includes('pagerduty') ? 'pagerduty' : String(url).includes('resend') ? 'email' : 'slack';
    sent[kind]++;
    const answer = answers[kind] ?? 200;
    if (typeof answer === 'number' && answer !== 200) return new Response('', { status: answer });
    const text = String(init.body);
    const body = JSON.parse(text);
    // Resend answers a repeated key as it did the first time, and sends nothing. With another text it refuses it.
    const key = new Headers(init.headers).get('Idempotency-Key');
    if (key && (mails.get(key) ?? text) !== text) return new Response('', { status: 409 });
    if (kind !== 'email' || !key || !mails.has(key)) {
      const what = body.event_action === 'resolve' ? 'resolve' : text.includes('fine again') ? 'fine' : STOP.test(text) ? 'stopped' : 'broken';
      heard.push({ kind, what, ...(kind === 'pagerduty' ? { id: open.get(body.dedup_key) } : {}) });
      if (kind === 'pagerduty') {
        if (what === 'resolve') open.delete(body.dedup_key);
        else open.set(body.dedup_key, what);
      }
    }
    if (key) mails.set(key, text);
    if (answer === 'lost') throw new Error('timeout');
    return Response.json({});
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const MINUTE = 60_000;
async function tick(minutes = 15): Promise<void> {
  clock += minutes * MINUTE;
  vi.setSystemTime(clock);
  await runScheduledChecks(env, new Date(clock));
}
const monitor = async () => (await store.getMonitor('m'))!;
const setRole = (role: 'viewer' | 'member') => store.updateMemberRole('t', 'bob', role);
const api = (who: string, method: string, path: string, body?: object) =>
  app.request(path, { method, headers: { Authorization: `Bearer fg_${who}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }, { ...env, ENVIRONMENT: 'production' } as never);
/** Turns it on or off as its owner does. */
const toggle = async (how: 'dashboard' | 'api') => {
  const { enabled } = await monitor();
  const res = how === 'dashboard' || !env.DB // a production API needs a database
    ? await browserFor(env)('bob', '/dashboard/monitors/m/toggle', {})
    : await api('bob', 'PATCH', '/v1/monitors/m', { enabled: !enabled });
  expect(res.status).toBeLessThan(303);
};
const stops = (kind: Kind) => heard.filter((h) => h.kind === kind && h.what === 'stopped').length;
/** Checks once, and then the owner may not look at the project any more. */
async function stop(how: typeof answers = {}): Promise<void> {
  await tick(60);
  await setRole('viewer');
  answers = how;
  await tick(60);
  expect((await monitor()).enabled).toBe(false);
}

const stores = ['memory', ...(nodeSqliteAvailable ? ['d1'] : [])];

describeBase.each(stores)('an alert that a monitor was turned off (%s)', (kind) => {
  beforeEach(() => setup(kind));

  it.each(['slack', 'email', 'pagerduty'] as const)('reaches %s later when it does not answer at first, and the others not again', async (down) => {
    await stop({ [down]: 503 });
    expect(stops(down)).toBe(0);
    answers = {};
    for (let i = 0; i < 20; i++) await tick();
    expect((['slack', 'email', 'pagerduty'] as const).map(stops)).toEqual([1, 1, 1]);
    expect([...open.values()]).toEqual(['stopped']);
  });

  it('arrives once by email and at PagerDuty when only the answer is lost', async () => {
    await stop({ email: 'lost', pagerduty: 'lost' });
    answers = {};
    for (let i = 0; i < 20; i++) await tick();
    expect([stops('email'), open.size]).toEqual([1, 1]);
  });

  it('is given up after a day, and not tried at every tick', async () => {
    await stop({ slack: 503, pagerduty: 503 });
    for (let i = 0; i < 100; i++) await tick();
    expect(sent.slack).toBeGreaterThanOrEqual(6);
    expect(sent.slack).toBeLessThanOrEqual(9);
    const before = { ...sent };
    answers = {};
    for (let i = 0; i < 100; i++) await tick();
    expect(sent).toEqual(before);
    expect((await store.getAlertState('m'))!.stop?.nextTryAt).toBeUndefined();
  });

  it('is not tried again for a channel that refuses it', async () => {
    await stop({ slack: 404 });
    for (let i = 0; i < 10; i++) await tick();
    expect(sent.slack).toBe(1);
  });

  it.each(['dashboard', 'api'] as const)('is not sent any more once somebody turned the monitor on (%s)', async (how) => {
    await stop({ slack: 503 });
    await toggle(how);
    answers = {};
    await toggle(how);
    for (let i = 0; i < 10; i++) await tick();
    expect(stops('slack')).toBe(0);
    expect(open.size).toBe(0);
  });

  it('stays an incident next to one that PagerDuty does not close at once', async () => {
    await tick(60);
    isBroken = true;
    await tick(60);
    expect([...open.values()]).toEqual(['broken']);
    // The trigger is taken, and the end of the other one is not.
    await setRole('viewer');
    const before = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => (String(init?.body).includes('"resolve"') ? new Response('', { status: 429 }) : before(url, init)));
    await tick(60);
    vi.stubGlobal('fetch', before);
    expect([...open.values()].sort()).toEqual(['broken', 'stopped']);
    for (let i = 0; i < 5; i++) await tick();
    expect([...open.values()]).toEqual(['stopped']);
  });
});

/** Everything that ends the checks of a monitor other than its owner. All but the first need the API or the queries of a database. */
const ENDS: Record<string, { act: () => Promise<unknown>; reason: string }> = {
  'its owner may only look': { act: () => setRole('viewer'), reason: 'Monitor owner is no longer authorized for this project; monitor disabled.' },
  'its owner is removed': { act: () => api('ann', 'DELETE', '/v1/teams/t/members/bob'), reason: 'Monitor owner is no longer in the team of this project; monitor disabled.' },
  'its owner leaves': { act: () => api('bob', 'DELETE', '/v1/teams/t/members/bob'), reason: 'Monitor owner is no longer in the team of this project; monitor disabled.' },
  'its owner goes, by another way': { act: () => store.removeMember('t', 'bob'), reason: 'Monitor owner is no longer in the team of this project; monitor disabled.' },
  'the account goes, and the team pays for nothing': {
    act: async () => {
      await store.updateTeam('t', { plan: 'free' });
      expect(await store.eraseAccount('bob')).toMatchObject({ erased: true });
    },
    reason: 'Monitor owner deleted their account and the team has no paid plan; monitor disabled.',
  },
  'the plan ends': { act: () => store.updateUserPlan('bob', 'free'), reason: 'Not checked: production monitoring is not available on the Free plan.' },
};
const NEEDS_API = ['its owner is removed', 'its owner leaves'];

describeBase.each(stores.flatMap((kind) => Object.keys(ENDS).filter((how) => kind === 'd1' || !NEEDS_API.includes(how)).map((how) => [kind, how] as const)))(
  'a monitor stops (%s): %s',
  (kind, how) => {
    const { act, reason } = ENDS[how]!;
    beforeEach(() => setup(kind));
    const errors = async () => (await store.listMonitorRuns('m')).filter((check) => check.status === 'error').map((check) => check.error);

    // R-536: a removal said nothing, and closed the incident as if the page were fine again.
    it.each([false, true])('every channel hears of it once, and an open incident gives way to the one that says so (page broken: %s)', async (broken) => {
      await tick(60);
      isBroken = broken;
      await tick(60);
      expect([...open.values()]).toEqual(broken ? ['broken'] : []);
      heard = [];
      await act();
      for (let i = 0; i < 12; i++) await tick();
      // Its email went to the person whose account is gone.
      const emails = how.startsWith('the account') && !(await monitor()).alerts?.email ? 0 : 1;
      expect((['slack', 'email', 'pagerduty'] as const).map(stops)).toEqual([1, emails, 1]);
      expect(heard.filter(({ what }) => what === 'fine' || what === 'broken')).toEqual([]);
      expect(heard.filter(({ kind }) => kind === 'pagerduty').map(({ what }) => what)).toEqual(broken ? ['stopped', 'resolve'] : ['stopped']);
      expect([...open.values()]).toEqual(['stopped']);
      expect(await errors()).toEqual([reason]);
      expect((await monitor()).enabled).toBe(how === 'the plan ends');
    });

    it('nobody hears of it when its owner has paused it before', async () => {
      await tick(60);
      await toggle('dashboard');
      await act();
      for (let i = 0; i < 12; i++) await tick();
      expect(heard).toEqual([]);
      expect(await errors()).toEqual([]);
      expect((await monitor()).enabled).toBe(false);
    });

    it('it can be renamed between two tries of the email', async () => {
      await tick(60);
      if (how.startsWith('the account')) await store.updateMonitor('m', { alerts: { email: ['ops@x.test'] } });
      await act();
      answers = { email: 'lost' };
      await tick();
      heard = [];
      await store.updateMonitor('m', { name: 'Renamed' });
      answers = {};
      for (let i = 0; i < 12; i++) await tick();
      expect(stops('email')).toBe(1);
    });
  },
);

describeBase.each(stores)('a monitor whose plan ended (%s)', (kind) => {
  beforeEach(() => setup(kind));
  const plan = (name: string) => store.updateUserPlan('bob', name);

  it('goes on by itself with the plan, and the channels hear that all is well', async () => {
    await tick(60);
    await plan('free');
    await tick();
    expect([...open.values()]).toEqual(['stopped']);
    heard = [];
    await plan('business');
    await tick(60);
    expect(heard.map(({ kind, what }) => `${kind} ${what}`).sort()).toEqual(['email fine', 'pagerduty resolve', 'slack fine']);
    expect(open.size).toBe(0);
    // The next end is news again.
    await plan('free');
    heard = [];
    for (let i = 0; i < 12; i++) await tick();
    expect(stops('slack')).toBe(1);
  });

  it('closes its incident when it is paused', async () => {
    await tick(60);
    await plan('free');
    await tick();
    await toggle('dashboard');
    expect(open.size).toBe(0);
    for (let i = 0; i < 12; i++) await tick();
    expect(open.size).toBe(0);
  });

  it('says nothing about one that has not been checked for a long time', async () => {
    await tick(60);
    await plan('free');
    clock += 4 * 24 * 60 * MINUTE;
    for (let i = 0; i < 4; i++) await tick();
    expect(heard).toEqual([]);
    expect(await store.listMonitorRuns('m')).toHaveLength(1);
  });
});

describeBase.each(stores)('a monitor that Frontguard turned off (%s)', (kind) => {
  beforeEach(() => setup(kind));

  it('is news again the next time, also before a check has passed', async () => {
    await stop();
    await toggle('dashboard');
    await store.updateMonitor('m', { projectId: 'p' });
    for (let i = 0; i < 6; i++) await tick();
    expect(stops('slack')).toBe(2);
    expect([...open.values()]).toEqual(['stopped']);
  });

  it('is stopped for good for a check that was under way, which says nothing any more', async () => {
    await tick(60);
    isBroken = true;
    const check = executeInSandbox.getMockImplementation()!;
    executeInSandbox.mockImplementationOnce(async (...args) => {
      await store.stopMonitor('m', { reason: 'Gone; monitor disabled.', since: new Date(clock).toISOString(), tries: 0, nextTryAt: new Date(clock).toISOString() });
      return check(...args);
    });
    await tick(60);
    expect(heard.filter(({ what }) => what === 'broken')).toEqual([]);
    for (let i = 0; i < 6; i++) await tick();
    expect(stops('slack')).toBe(1);
    expect((await monitor()).enabled).toBe(false);
  });

  it('says why on its page', async () => {
    await stop();
    const html = await (await browserFor(env)('bob', '/dashboard/monitors/m')).text();
    expect(html).toContain('Frontguard turned this monitor off. Monitor owner is no longer authorized for this project; monitor disabled.');
  });
});

(nodeSqliteAvailable ? describeBase : describeBase.skip)('removing a member', () => {
  it('says how many monitors stop, in the answer and in the activity of the team', async () => {
    await setup('d1');
    await store.createMonitor(makeMonitor({ id: 'm2', userId: 'bob', projectId: 'p', alerts: undefined }));
    await store.createMonitor(makeMonitor({ id: 'paused', userId: 'bob', projectId: 'p', enabled: false, alerts: undefined }));
    await store.createMonitor(makeMonitor({ id: 'own', userId: 'bob', alerts: undefined }));
    const res = await api('ann', 'DELETE', '/v1/teams/t/members/bob');
    expect(await res.json()).toEqual({ removed: true, monitorsStopped: 2 });
    const activity = (await store.listActivity('t')).find(({ action }) => action === 'member.removed');
    expect(JSON.parse(activity!.metadata!)).toEqual({ monitorsStopped: 2 });
    const now = (await store.listMonitors('bob')).map(({ id, enabled, projectId }) => [id, enabled, projectId]).sort();
    expect(now).toEqual([['m', false, undefined], ['m2', false, undefined], ['own', true, undefined], ['paused', false, undefined]]);
  });
});

describeBase.each(stores)('an incident about an earlier stop (%s)', (kind) => {
  it('is closed later when PagerDuty does not close it at once', async () => {
    await setup(kind);
    await tick(60);
    await store.updateUserPlan('bob', 'free');
    await tick();
    await store.updateUserPlan('bob', 'business');
    await setRole('viewer');
    const before = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => (String(init?.body).includes('"resolve"') ? new Response('', { status: 503 }) : before(url, init)));
    await tick(60);
    vi.stubGlobal('fetch', before);
    expect(open.size).toBe(2);
    for (let i = 0; i < 3; i++) await tick();
    expect(open.size).toBe(1);
    expect((await store.getAlertState('m'))!.told!.incidents).toMatchObject([{ isAboutStop: true }]);
  });
});

function randomFrom(seed: number): () => number {
  let state = seed * 2654435761;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** Random histories, against a model with one rule: the incident about a stop ends when somebody turns the monitor on or deletes it. */
async function play(kind: string, seed: number): Promise<void> {
  apiRateLimiter.reset();
  await setup(kind);
  [isBroken, answers, heard, open] = [false, {}, [], new Map()];
  const random = randomFrom(seed);
  const pick = <T>(from: readonly T[]): T => from[Math.floor(random() * from.length)]!;
  const log: string[] = [];
  const say = () => `${kind}, seed ${seed}: ${log.join(', ')}`;
  /** Frontguard turned it off, and nobody has turned it on since. */
  let isStopped = false;
  let mayRun = true;
  let isPaid = true;
  const run = async (what: string, step: () => Promise<unknown>) => {
    log.push(what);
    heard = [];
    const wasStopped = isStopped;
    const wasOn = (await monitor()).enabled;
    await step();
    if (what.startsWith('tick') && wasOn && !(await monitor()).enabled) isStopped = true;
    if (what.startsWith('turn')) isStopped = false;
    // Nothing but a person ends it. Only one about an earlier stop, which PagerDuty did not close at once, can still end.
    if (wasStopped && isStopped && heard.some(({ id, what }) => id === 'stopped' && what === 'resolve')) expect([...open.values()], say()).toContain('stopped');
  };
  const link = async () => store.updateMonitor('m', { projectId: 'p' });

  for (let i = 0; i < 30; i++) {
    const dice = random();
    const { enabled, projectId } = await monitor();
    if (dice < 0.5) await run('tick', () => tick(pick([15, 60, 60])));
    else if (dice < 0.6) await run((isBroken = !isBroken) ? 'breaks' : 'works', async () => {});
    else if (dice < 0.75) {
      const answer = pick([200, 200, 503, 429, 'lost'] as const);
      await run(`PagerDuty ${answer}`, async () => void (answers = { pagerduty: answer }));
    } else if (dice < 0.8) await run((isPaid = !isPaid) ? 'plan' : 'no plan', () => store.updateUserPlan('bob', isPaid ? 'business' : 'free'));
    else if (dice < 0.9) await run(enabled ? 'turn off' : 'turn on', () => toggle(pick(['dashboard', 'api'])));
    else await run((mayRun = !mayRun) ? 'member' : 'viewer', async () => { await setRole(mayRun ? 'member' : 'viewer'); if (mayRun && enabled && !projectId) await link(); });
  }

  // PagerDuty works again: what is open is what is true.
  await run('PagerDuty 200', async () => void (answers = {}));
  for (let i = 0; i < 100 && (i < 3 || (await store.getAlertState('m'))?.stop?.nextTryAt); i++) await run('tick', () => tick(60));
  const state: MonitorAlertState | null = await store.getAlertState('m');
  const { enabled } = await monitor();
  const isNotChecked = isStopped || (enabled && !isPaid);
  const wasGivenUp = isNotChecked && open.size === 0;
  if (!wasGivenUp) expect([...open.values()], say()).toEqual(isNotChecked ? ['stopped'] : enabled && isBroken ? ['broken'] : []);
  // Given up only after trying for most of a day, which these histories can last.
  if (wasGivenUp) expect(log.filter((l) => l === 'tick').length, say()).toBeGreaterThan(5);
  if (isNotChecked && !wasGivenUp) expect(state!.told!.incidents, say()).toMatchObject([{ isAboutStop: true }]);
  await deleteMonitorAndRuns(env, store, 'm', 'bob');
  expect([...open], say()).toEqual([]);
}

describeBase.each(stores)('the incident about a stop, in any history (%s)', (kind) => {
  it('ends when somebody turns the monitor on or deletes it, and not before', { timeout: 120_000 }, async () => {
    for (let seed = 1; seed <= 60; seed++) await play(kind, seed);
  });
});
