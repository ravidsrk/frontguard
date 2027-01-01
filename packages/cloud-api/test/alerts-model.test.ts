/**
 * One promise that holds after any history of a monitor: an open problem is told exactly once to each channel,
 * and its end too. The world outside remembers what it was told, and it is compared with what is true.
 */
import { afterEach, describe as describeBase, expect, it, vi } from 'vitest';
import { endIncidentsAfterToggle, sendTestAlert } from '../src/alerts/index.js';
import type { executeInSandbox as Sandbox } from '../src/daytona-runner.js';
import { deleteMonitorAndRuns } from '../src/monitor-cleanup.js';
import { runScheduledChecks } from '../src/scheduler.js';
import { getScreenshotStore } from '../src/storage/screenshots.js';
import type { RunResult } from '../src/types.js';
import { SandboxError, stepError } from '../src/sandbox-error.js';
import { image, makeMonitor, result, sandboxAnswer, setupApp } from './helpers/d1-app.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const executeInSandbox = vi.hoisted(() => vi.fn());
vi.mock('../src/daytona-runner.js', async (original) => ({ ...(await original<object>()), executeInSandbox }));
const describe = nodeSqliteAvailable ? describeBase : describeBase.skip;
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const SEQUENCES = 60;
const STEPS = 40;
const ROUTES = ['/', '/cart'];
const LOOKS = ['fine', 'fine', 'different', 'very different', 'broken'] as const;
/** A check that fails as a whole. Its text is another one each time, as that of a real log. */
/** What the channels hear when the plan of the owner ends. */
const NO_PLAN = 'is not available on the';
const OUTAGES: Record<string, (n: number) => Error> = {
  'no install': (n) => stepError('Installing the Frontguard CLI', 1, `: npm error A complete log of this run can be found in: /root/.npm/_logs/2026-05-01T0${n % 10}_41_07_${n}Z-debug-0.log`),
  'a crash': (n) => stepError('frontguard run', n % 2 ? 1 : 134, `: Error: listen EADDRINUSE 127.0.0.1:${40_000 + n}\n at /tmp/frontguard-${n}/index.js`),
  'no sandbox': (n) => new Error(n % 2 ? `Request 4f${n} failed with status code 502` : `Sandbox sb-${n} did not start within ${n}s`),
};
const SLACK = ['https://hooks.slack.com/services/T/B/one', 'https://hooks.slack.com/services/T/B/two', undefined];
const EMAILS = ['ann@x.test', 'cat@x.test', 'Dan@x.test'];
const PAGERS = ['key-1', 'key-2', undefined];

function randomFrom(seed: number): () => number {
  let state = seed * 2654435761;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

async function play(seed: number): Promise<void> {
  const random = randomFrom(seed);
  const pick = <T>(from: readonly T[]): T => from[Math.floor(random() * from.length)]!;
  const { store, env } = await setupApp();
  for (const id of ['ann', 'bob']) await store.updateUserIdentity(id, { email: `${id}@x.test` });
  await store.updateMemberRole('t', 'bob', 'owner');
  const worker = { ...env, RESEND_API_KEY: 'only-for-tests' };
  const log: string[] = [];
  const say = () => `seed ${seed}: ${log.join(', ')}`;
  let hour = 0;
  const now = () => new Date(Date.UTC(2026, 4, 1, hour));
  vi.useFakeTimers({ toFake: ['Date'], now: now() });
  const monitor = async () => (await store.getMonitor('m'))!;

  const site = new Map<string, (typeof LOOKS)[number]>(ROUTES.map((route) => [route, 'fine']));
  let outage: string | undefined;
  let tries = 0;
  const problem = (): string | undefined => outage ?? (ROUTES.flatMap((route) => (site.get(route) === 'fine' ? [] : [`${route} ${site.get(route)}`])).join(', ') || undefined);
  executeInSandbox.mockImplementation(async ({ routes, baselineRestore }: Parameters<typeof Sandbox>[0]) => {
    if (outage) throw new SandboxError(OUTAGES[outage]!(tries++).message, 1000);
    const known = new Set(baselineRestore?.baselines.map(({ route }) => route));
    const results = routes.map(({ path }): RunResult => {
      const looks = site.get(path)!;
      if (looks === 'broken') return { ...result(path, 'error'), error: 'HTTP 500' };
      if (!known.has(path)) return result(path, 'new');
      return looks === 'fine' ? result(path, 'pass') : { ...result(path, 'regression'), diffPercentage: looks === 'different' ? 6 : 50 };
    });
    return sandboxAnswer(results, results.filter(({ status }) => status !== 'error').map(({ route }) => image(route, 'current', 1)));
  });

  /** What each webhook and address believes to be wrong, and the incidents that are open. */
  const believes = new Map<string, string>();
  const incidents = new Map<string, string>();
  const down = new Set<string>();
  let isSnoozed = false;
  /** What is wrong with a message. The code under test catches what is thrown while it sends one, so it is kept for later. */
  const wrong: unknown[] = [];
  function hear(channel: string, isOver: boolean, what = problem()): void {
    try {
      hearOrThrow(channel, isOver, what);
    } catch (err) {
      wrong.push(err);
    }
  }
  function hearOrThrow(channel: string, isOver: boolean, what: string | undefined): void {
    // That it is not checked any more is told all the same.
    expect(isSnoozed && what !== NO_PLAN, `${say()}: ${channel} is told while snoozed`).toBe(false);
    if (isOver) {
      expect(believes.has(channel), `${say()}: ${channel} hears of the end of something it did not know`).toBe(true);
      believes.delete(channel);
    } else {
      expect(believes.get(channel), `${say()}: ${channel} is told twice`).not.toBe(what);
      believes.set(channel, what!);
    }
  }
  /** The next stop is news again, also to those that did not hear that this one is over. */
  function endStop(): void {
    for (const [channel, what] of believes) if (what === NO_PLAN) believes.set(channel, 'an earlier stop');
  }
  const outside = (async (address: string, init: RequestInit) => {
    if (String(address).includes('/dns-query')) {
      return Response.json({ Status: 0, Answer: String(address).includes('type=28') ? [] : [{ type: 1, data: '93.184.216.34' }] });
    }
    const body = JSON.parse(String(init.body));
    const isTest = JSON.stringify(body).includes('(test alert)');
    const kind = String(address).includes('pagerduty') ? 'pagerduty' : String(address).includes('resend') ? 'email' : 'slack';
    const what = JSON.stringify(body).includes(NO_PLAN) ? NO_PLAN : problem();
    if (down.has(kind)) return new Response('', { status: 503 });
    if (kind === 'pagerduty') {
      const incident = `${body.routing_key} ${body.dedup_key}`;
      if (body.event_action === 'trigger') incidents.set(incident, isTest ? 'test' : what!);
      else incidents.delete(incident);
      // It arrived, and nobody knows.
      if (down.has('answer of pagerduty')) throw new Error('timeout');
    } else if (!isTest) {
      const isOver = JSON.stringify(body).includes('fine again');
      for (const channel of kind === 'email' ? body.to.map((to: string) => to.toLowerCase()) : [address]) hear(channel, isOver, what);
    }
    return Response.json({});
  }) as typeof fetch;
  vi.stubGlobal('fetch', outside);

  const channelsNow = async () => {
    const { alerts } = await monitor();
    return [...(alerts?.slack ? [alerts.slack] : []), ...(alerts?.email ?? []).map((email) => email.toLowerCase())];
  };
  let isPlanPaid = true;
  async function check(): Promise<void> {
    hour += 2;
    vi.setSystemTime(now());
    const { processed, errors } = await runScheduledChecks(worker, now(), outside);
    if (wrong.length > 0) throw wrong[0];
    const { enabled, alerts } = await monitor();
    expect(processed, say()).toBe(enabled && isPlanPaid ? 1 : 0);
    const channels = await channelsNow();
    // One that was taken off is a new one when it comes back, but not to a monitor that was paused all the time.
    if (enabled) for (const channel of [...believes.keys()]) if (!channels.includes(channel)) believes.delete(channel);
    if (processed === 0) {
      // Nobody checks it now, so nobody would close them. Only that its plan ended stays open, and what it takes the place of
      // until that has arrived. The rest is told once the checks go on.
      if (down.size === 0 && !(enabled && (await store.getAlertState('m'))?.news?.nextTryAt)) expect([...incidents.values()].filter((what) => !enabled || what !== NO_PLAN), `${say()}: incidents of a stopped monitor`).toEqual([]);
      return;
    }
    if (isSnoozed || down.size > 0) endStop();
    // A check with a broken page is recorded as a failure too, but nothing else may go wrong.
    if (!outage && ![...site.values()].includes('broken')) expect(errors, say()).toBe(0);
    if (isSnoozed || down.size > 0) return;
    for (const channel of channels) expect(believes.get(channel), `${say()}: what ${channel} believes`).toBe(problem());
    const open = [...incidents].map(([incident, what]) => `${incident.split(' ')[0]} ${what}`);
    expect(open, `${say()}: open incidents`).toEqual(alerts?.pagerduty && problem() ? [`${alerts.pagerduty} ${problem()}`] : []);
  }

  await store.createMonitor(makeMonitor({ projectId: 'p', routes: ROUTES }));
  await check();
  let isHandedOver = false;
  const setAlerts = async (change: object) => {
    const { alerts } = await monitor();
    await store.updateMonitor('m', { alerts: { ...alerts, ...change } });
  };
  const steps: Array<[weight: number, step: () => Promise<string>]> = [
    [8, async () => { const [route, looks] = [pick(ROUTES), pick(LOOKS)]; site.set(route, looks); return `${route} is ${looks}`; }],
    [4, async () => { outage = outage && random() < 0.7 ? undefined : pick(Object.keys(OUTAGES)); return outage ?? 'the service works'; }],
    [2, async () => { outage = undefined; for (const route of ROUTES) site.set(route, 'fine'); return 'all is fine'; }],
    [3, async () => { const slack = pick(SLACK); await setAlerts({ slack }); return `Slack ${slack?.at(-1) ?? 'off'}`; }],
    [3, async () => { const email = EMAILS.filter((address) => random() < 0.5 && !(isHandedOver && address === 'ann@x.test')); await setAlerts({ email }); return `emails to ${email.length}`; }],
    [3, async () => { const pagerduty = pick(PAGERS); await setAlerts({ pagerduty }); return `PagerDuty ${pagerduty ?? 'off'}`; }],
    [3, async () => { const what = pick(['slack', 'email', 'pagerduty', 'answer of pagerduty']); if (!down.delete(what)) down.add(what); return `${what} ${down.has(what) ? 'fails' : 'works'}`; }],
    [2, async () => { down.clear(); return 'all channels work'; }],
    [2, async () => { const { enabled } = await monitor(); await store.updateMonitor('m', { enabled: !enabled }); if (!enabled) endStop(); await endIncidentsAfterToggle(store, await monitor(), !enabled); return enabled ? 'paused' : 'resumed'; }],
    [2, async () => { isSnoozed = !isSnoozed; await store.setAlertState({ monitorId: 'm', snoozedUntil: isSnoozed ? '2027-01-01T00:00:00Z' : undefined }); return isSnoozed ? 'snoozed' : 'not snoozed'; }],
    [1, async () => { isPlanPaid = !isPlanPaid; for (const id of ['ann', 'bob']) if (await store.getUser(id)) await store.updateUserPlan(id, isPlanPaid ? 'business' : 'free'); return isPlanPaid ? 'plan back' : 'plan ends'; }],
    [1, async () => { const before = incidents.size; await sendTestAlert(worker, await monitor(), [{ url: 'x', route: '/', viewport: 1440, diffPercentage: 6, threshold: 0.05 }], outside); if (down.size === 0) expect(incidents.size, say()).toBe(before); for (const [key, what] of incidents) if (what === 'test') incidents.delete(key); return 'test alert'; }],
    [1, async () => {
      if (isHandedOver) return 'nothing';
      isHandedOver = true;
      const [before, after] = [await channelsNow(), async () => (await store.eraseAccount('ann', getScreenshotStore(env.SCREENSHOTS))).erased];
      const { pagerduty } = (await monitor()).alerts ?? {};
      expect(await after(), say()).toBe(true);
      believes.delete('ann@x.test');
      expect(JSON.stringify(await store.getAlertState('m')), say()).not.toContain('ann@x.test');
      const wasAlone = before.length === 1 && before[0] === 'ann@x.test' && !pagerduty;
      expect(await channelsNow(), say()).toEqual(wasAlone ? ['bob@x.test'] : before.filter((channel) => channel !== 'ann@x.test'));
      return 'handed over';
    }],
  ];
  const bag = steps.flatMap(([weight, step]) => Array.from({ length: weight }, () => step));
  for (let i = 0; i < STEPS; i++) {
    log.push(await pick(bag)());
    if (random() < 0.6) {
      log.push('check');
      await check();
    }
  }

  // Everything works again: whoever is told now knows what is true, and in the end nothing stays open.
  log.push('everything works');
  down.clear();
  isSnoozed = false;
  isPlanPaid = true;
  await store.setAlertState({ monitorId: 'm', snoozedUntil: undefined });
  await store.updateMonitor('m', { enabled: true });
  for (const id of ['ann', 'bob']) if (await store.getUser(id)) await store.updateUserPlan(id, 'business');
  await check();
  if (random() < 0.5) {
    outage = undefined;
    for (const route of ROUTES) site.set(route, 'fine');
    await check();
  }
  log.push('deleted');
  await deleteMonitorAndRuns(env, store, 'm', isHandedOver ? 'bob' : 'ann');
  expect([...incidents], say()).toEqual([]);
}

describe('any history of a monitor', () => {
  it(`tells each channel once of a problem and once of its end, in ${SEQUENCES} histories`, async () => {
    for (const method of ['warn', 'error', 'log'] as const) vi.spyOn(console, method).mockImplementation(() => {});
    const first = Number(process.env.ALERT_SEED ?? 1);
    for (let seed = first; seed < first + (process.env.ALERT_SEED ? 1 : Number(process.env.ALERT_SEEDS ?? SEQUENCES)); seed++) await play(seed);
  }, 120_000);
});
