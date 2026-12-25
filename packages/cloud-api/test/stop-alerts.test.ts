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
const STOP = 'monitor disabled';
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
  await store.createApiKey({ keyHash: await hashKey('fg_bob'), userId: 'bob', name: 'k', createdAt: '2026-01-01T00:00:00Z' });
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
  const mails = new Set<string>();
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (String(url).includes('/dns-query')) return Response.json({ Status: 0, Answer: String(url).includes('type=28') ? [] : [{ type: 1, data: '93.184.216.34' }] });
    const kind: Kind = String(url).includes('pagerduty') ? 'pagerduty' : String(url).includes('resend') ? 'email' : 'slack';
    sent[kind]++;
    const answer = answers[kind] ?? 200;
    if (typeof answer === 'number' && answer !== 200) return new Response('', { status: answer });
    const text = String(init.body);
    const body = JSON.parse(text);
    // Resend answers a repeated key as it did the first time, and sends nothing.
    const key = new Headers(init.headers).get('Idempotency-Key');
    if (kind !== 'email' || !key || !mails.has(key)) {
      const what = body.event_action === 'resolve' ? 'resolve' : text.includes('fine again') ? 'fine' : text.includes(STOP) ? 'stopped' : 'broken';
      heard.push({ kind, what, ...(kind === 'pagerduty' ? { id: open.get(body.dedup_key) } : {}) });
      if (kind === 'pagerduty') {
        if (what === 'resolve') open.delete(body.dedup_key);
        else open.set(body.dedup_key, what);
      }
    }
    if (key) mails.add(key);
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
/** Turns it on or off as its owner does. */
const toggle = async (how: 'dashboard' | 'api') => {
  const { enabled } = await monitor();
  const res = how === 'dashboard' || !env.DB // a production API needs a database
    ? await browserFor(env)('bob', '/dashboard/monitors/m/toggle', {})
    : await app.request('/v1/monitors/m', { method: 'PATCH', headers: { Authorization: 'Bearer fg_bob', 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: !enabled }) }, { ...env, ENVIRONMENT: 'production' } as never);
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
    expect((await store.getAlertState('m'))!.told!.stop).toBeUndefined();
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
  const run = async (what: string, step: () => Promise<unknown>) => {
    log.push(what);
    heard = [];
    const wasStopped = isStopped;
    const wasOn = (await monitor()).enabled;
    await step();
    if (what.startsWith('tick') && wasOn && !(await monitor()).enabled) isStopped = true;
    if (what.startsWith('turn')) isStopped = false;
    // Nothing but a person ends it.
    if (wasStopped && isStopped) expect(heard.filter(({ id }) => id === 'stopped').filter(({ what }) => what === 'resolve'), say()).toEqual([]);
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
    } else if (dice < 0.88) await run(enabled ? 'turn off' : 'turn on', () => toggle(pick(['dashboard', 'api'])));
    else await run((mayRun = !mayRun) ? 'member' : 'viewer', async () => { await setRole(mayRun ? 'member' : 'viewer'); if (mayRun && enabled && !projectId) await link(); });
  }

  // PagerDuty works again: what is open is what is true.
  await run('PagerDuty 200', async () => void (answers = {}));
  for (let i = 0; i < 100 && (i < 3 || (await store.getAlertState('m'))?.told?.stop); i++) await run('tick', () => tick(60));
  const state: MonitorAlertState | null = await store.getAlertState('m');
  const { enabled } = await monitor();
  const wasGivenUp = isStopped && open.size === 0;
  if (!wasGivenUp) expect([...open.values()], say()).toEqual(isStopped ? ['stopped'] : enabled && isBroken ? ['broken'] : []);
  // Given up only after trying for most of a day, which these histories can last.
  if (wasGivenUp) expect(log.filter((l) => l === 'tick').length, say()).toBeGreaterThan(5);
  if (isStopped && !wasGivenUp) expect(state!.told!.incidents, say()).toMatchObject([{ isAboutStop: true }]);
  await deleteMonitorAndRuns(env, store, 'm', 'bob');
  expect([...open], say()).toEqual([]);
}

describeBase.each(stores)('the incident about a stop, in any history (%s)', (kind) => {
  it('ends when somebody turns the monitor on or deletes it, and not before', { timeout: 120_000 }, async () => {
    for (let seed = 1; seed <= 60; seed++) await play(kind, seed);
  });
});
