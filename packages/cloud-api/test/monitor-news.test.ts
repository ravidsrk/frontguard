/**
 * What the channels of a monitor hear of its checks. It is saved together with the result, so nothing that fails afterwards
 * can lose it, and a change of the monitor makes an earlier result one that does not count any more.
 */
import { afterEach, beforeEach, describe as describeBase, expect, it, vi } from 'vitest';
import { hashKey } from '../src/auth/keys.js';
import { D1Store } from '../src/db/d1-store.js';
import { getMemoryStore, resetMemoryStore, type Bindings } from '../src/db/factory.js';
import type { Monitor } from '../src/db/monitors.js';
import type { Store } from '../src/db/store.js';
import { app } from '../src/index.js';
import { apiRateLimiter } from '../src/rate-limit.js';
import { runScheduledChecks } from '../src/scheduler.js';
import { browserFor, image, makeMonitor, MemoryBucket, result, sandboxAnswer, SESSION_SECRET, setupApp } from './helpers/d1-app.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const executeInSandbox = vi.hoisted(() => vi.fn());
vi.mock('../src/daytona-runner.js', async (original) => ({ ...(await original<object>()), executeInSandbox }));

type Kind = 'slack' | 'email' | 'pagerduty';
const KINDS: Kind[] = ['slack', 'email', 'pagerduty'];
const WEEK = 7 * 24 * 60;
const SHOP = 'https://shop.test';
const OTHER = 'https://other.test';
const ALERTS = { slack: 'https://hooks.slack.com/services/T/B/one', email: ['ann@x.test'], pagerduty: 'key' };

let env: Bindings & { DAYTONA_API_KEY: string };
let store: Store;
let clock: number;
/** How each address looks: a byte for each page, 1 when nothing is said. */
let site: Map<string, number>;
let opened: string[];
let answers: Partial<Record<Kind, number>>;
/** What each channel heard, and the incidents that are open. */
let heard: Record<Kind, string[]>;
let open: Map<string, string>;
/** Where each email links to. */
let links: (string | undefined)[];
/** How many checks somebody pays for. */
let usage: () => Promise<number>;

/** Counts the calls to the store, and fails the ones that are meant. */
const fault = { calls: 0, isMeant: (_call: number) => false, log: [] as string[] };

function failStoreCalls(): void {
  const of = store instanceof D1Store ? D1Store.prototype : store;
  const names = new Set([...Object.getOwnPropertyNames(Object.getPrototypeOf(store)), ...Object.getOwnPropertyNames(D1Store.prototype)]);
  for (const name of names as Set<keyof Store>) {
    if ((name as string) === 'constructor' || typeof of[name] !== 'function' || of[name].constructor.name !== 'AsyncFunction') continue;
    const real = of[name] as (...args: unknown[]) => Promise<unknown>;
    vi.spyOn(of, name).mockImplementation(async function (this: Store, ...args: unknown[]) {
      fault.log.push(name);
      if (fault.isMeant(++fault.calls)) throw new Error(`${name} failed`);
      return real.apply(this, args);
    } as never);
  }
}

async function setup(kind: string, monitor: Partial<Monitor> = {}): Promise<void> {
  if (kind === 'd1') ({ env, store } = await setupApp());
  else {
    resetMemoryStore();
    store = getMemoryStore();
    await store.createUser({ id: 'ann', plan: 'business', createdAt: '2026-01-01T00:00:00Z' });
    env = { SCREENSHOTS: new MemoryBucket(), DAYTONA_API_KEY: 'k', DASHBOARD_SESSION_SECRET: SESSION_SECRET } as unknown as typeof env;
  }
  Object.assign(env, { RESEND_API_KEY: 'only-for-tests' });
  [site, opened, answers, heard, open] = [new Map(), [], {}, { slack: [], email: [], pagerduty: [] }, new Map()];
  links = [];
  usage = async () => (kind === 'd1' ? await store.getTeamUsage('t', '2026-05') : await store.getUsage('ann', '2026-05')).runsCount;
  await store.createApiKey({ keyHash: await hashKey('fg_ann'), userId: 'ann', name: 'k', createdAt: '2026-01-01T00:00:00Z' });
  await store.createMonitor(makeMonitor({ url: SHOP, alerts: ALERTS, intervalMinutes: WEEK, createdAt: new Date(clock).toISOString(), ...monitor }));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  clock = Date.UTC(2026, 4, 1);
  vi.setSystemTime(clock);
  Object.assign(fault, { calls: 0, isMeant: () => false, log: [] });
  for (const method of ['warn', 'error'] as const) vi.spyOn(console, method).mockImplementation(() => {});
  executeInSandbox.mockReset().mockImplementation(async ({ url, routes, viewports, baselineRestore }) => {
    opened.push(url);
    const pages = [];
    for (const { path } of routes) for (const viewport of viewports) {
      const baseline = baselineRestore?.baselines.find((b: { route: string; viewport: number }) => b.route === path && b.viewport === viewport);
      const before = baseline && new Uint8Array(await (await env.SCREENSHOTS!.get(baseline.r2Key))!.arrayBuffer())[0]!;
      const now = site.get(`${url}${path}`) ?? 1;
      const status = before === undefined ? 'new' : before === now ? 'pass' : 'regression';
      pages.push({
        result: result(path, status, viewport),
        images: status === 'pass' ? [] : [image(path, 'current', now, viewport), ...(status === 'new' ? [] : [image(path, 'baseline', before!, viewport), image(path, 'diff', 99, viewport)])],
      });
    }
    return sandboxAnswer(pages.map((p) => p.result), pages.flatMap((p) => p.images));
  });
  const mails = new Map<string, string>();
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (String(url).includes('/dns-query')) return Response.json({ Status: 0, Answer: String(url).includes('type=28') ? [] : [{ type: 1, data: '93.184.216.34' }] });
    const kind: Kind = String(url).includes('pagerduty') ? 'pagerduty' : String(url).includes('resend') ? 'email' : 'slack';
    if ((answers[kind] ?? 200) !== 200) return new Response('', { status: answers[kind] });
    const text = String(init.body);
    const body = JSON.parse(text);
    // Resend sends a repeated key only once, and refuses it with another text.
    const key = new Headers(init.headers).get('Idempotency-Key');
    if (key && mails.has(key)) return new Response('', { status: mails.get(key) === text ? 200 : 409 });
    if (key) mails.set(key, text);
    if (kind === 'email') links.push(/href="([^"]*)"/.exec(body.html)?.[1]);
    const address = text.includes(OTHER) ? 'other' : 'shop';
    const what = body.event_action === 'resolve' ? 'resolve'
      : text.includes('fine again') ? 'fine' : text.includes('monitor disabled') || text.includes('is not available on the') ? 'stopped' : `${address} broken`;
    heard[kind].push(what);
    if (kind === 'pagerduty') {
      if (what === 'resolve') open.delete(body.dedup_key);
      else open.set(body.dedup_key, what);
    }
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
/** The first check, and then one that finds a broken page. */
async function breakPage(before = async () => {}): Promise<void> {
  await tick();
  site.set(`${SHOP}/`, 2);
  await before();
  await tick(WEEK);
}
const monitor = async () => (await store.getMonitor('m'))!;
const api = (method: string, path: string, body?: object) =>
  app.request(path, { method, headers: { Authorization: 'Bearer fg_ann', 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }, { ...env, ENVIRONMENT: 'production' } as never);
const toggle = async () => void expect((await browserFor(env)('ann', '/dashboard/monitors/m/toggle', {})).status).toBe(302);

const stores = ['memory', ...(nodeSqliteAvailable ? ['d1'] : [])];

describeBase.each(stores)('what a check found (%s)', (kind) => {
  it.each(KINDS)('reaches %s with the next tick when it does not answer at first, and the others not again', async (down) => {
    await setup(kind);
    await breakPage(async () => void (answers = { [down]: 503 }));
    expect(heard[down]).toEqual([]);
    answers = {};
    for (let i = 0; i < 4; i++) await tick();
    expect(heard).toEqual({ slack: ['shop broken'], email: ['shop broken'], pagerduty: ['shop broken'] });

    // The same goes for its end.
    site.clear();
    answers = { [down]: 503 };
    await tick(WEEK);
    answers = {};
    for (let i = 0; i < 4; i++) await tick();
    expect(heard).toEqual({ slack: ['shop broken', 'fine'], email: ['shop broken', 'fine'], pagerduty: ['shop broken', 'resolve'] });
  });

  // R-733
  it('links to the run of the check, also when it is told by a later tick', async () => {
    await setup(kind);
    Object.assign(env, { PUBLIC_BASE_URL: 'https://app.test' });
    await breakPage(async () => void (answers = { email: 503 }));
    answers = {};
    for (let i = 0; i < 4; i++) await tick();
    const [check] = await store.listMonitorRuns('m', 1);
    expect(check!.runId).toBeTruthy();
    expect(links).toEqual([`https://app.test/dashboard/runs/${check!.runId}`]);
  });

  // R-757
  it('links to a run that everybody in the team of the project can open, also when the check failed', async () => {
    if (kind !== 'd1') return;
    await setup(kind, { projectId: 'p' });
    Object.assign(env, { PUBLIC_BASE_URL: 'https://app.test' });
    await breakPage();
    executeInSandbox.mockRejectedValue(new Error('the site is down'));
    await tick(WEEK);
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(link).toContain('https://app.test/dashboard/runs/');
      for (const who of ['ann', 'bob']) expect((await browserFor(env)(who, new URL(link!).pathname)).status, who).toBe(200);
      expect((await browserFor(env)('eve', new URL(link!).pathname)).status).toBe(404);
    }
  });

  it('is told after any one call to the store failed, once, and the check is paid for', async () => {
    const positions = { from: 1, to: 200 };
    for (let at = positions.from; at < positions.to; at++) {
      vi.restoreAllMocks();
      for (const method of ['warn', 'error'] as const) vi.spyOn(console, method).mockImplementation(() => {});
      vi.setSystemTime((clock = Date.UTC(2026, 4, 1)));
      await setup(kind);
      let counts = false;
      await breakPage(async () => {
        failStoreCalls();
        fault.calls = 0;
        fault.log = [];
        // Only after the check itself. What fails before that ends it, and it is done again.
        fault.isMeant = (call) => {
          counts ||= fault.log[call - 1] === 'addMonitorRun';
          return counts && fault.log.length - fault.log.indexOf('addMonitorRun') === at + 1;
        };
      });
      const failed = fault.log[fault.log.indexOf('addMonitorRun') + at];
      if (!failed) positions.to = at;
      const say = `call ${at}, ${failed}`;
      fault.isMeant = () => false;
      if (!/usage|sandboxminutes|writesclosed/i.test(failed ?? '')) expect(await usage(), say).toBe(2);
      for (let i = 0; i < 4; i++) await tick();
      expect(heard, say).toEqual({ slack: ['shop broken'], email: ['shop broken'], pagerduty: ['shop broken'] });
      expect(opened, `${say}: no check is done again`).toHaveLength(2);
    }
    expect(positions.to).toBeGreaterThan(8);
  });

  it('is replaced by what a newer check finds, so nobody hears an old state', async () => {
    await setup(kind, { intervalMinutes: 15 });
    await tick();
    site.set(`${SHOP}/`, 2);
    answers = { slack: 503 };
    await tick();
    expect(heard.email).toEqual(['shop broken']);
    site.clear();
    answers = {};
    // The check and the message are due at the same moment, so the old one can go out just before the check ends.
    await store.setAlertState({ monitorId: 'm', news: { ...(await store.getAlertState('m'))!.news!, nextTryAt: new Date(clock + 20 * MINUTE).toISOString() } });
    await tick();
    for (let i = 0; i < 4; i++) await tick();
    expect(heard.slack).toEqual([]);
    expect(heard.email).toEqual(['shop broken', 'fine']);
  });

  it('is given up for a channel that refuses it, and after eight tries', async () => {
    await setup(kind);
    let asked = 0;
    const send = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (String(url).startsWith(ALERTS.slack)) asked++;
      return send(url, init);
    });
    await breakPage(async () => void (answers = { slack: 404 }));
    for (let i = 0; i < 20; i++) await tick();
    expect(asked).toBe(1);
    // Until its owner puts the channel right.
    answers = { slack: 503 };
    await store.updateMonitor('m', { alerts: { ...ALERTS, slack: `${ALERTS.slack}2` } });
    for (let i = 0; i < 200; i++) await tick();
    expect(asked).toBe(9);
    answers = {};
    await store.updateMonitor('m', { alerts: ALERTS });
    for (let i = 0; i < 3; i++) await tick();
    expect(heard).toEqual({ slack: ['shop broken'], email: ['shop broken'], pagerduty: ['shop broken'] });
  });

  it.each([['ends', 5], ['is lifted', 0]] as const)('is told after a snooze %s', async (_how, after) => {
    await setup(kind);
    await breakPage(async () => store.setAlertState({ monitorId: 'm', snoozedUntil: new Date(clock + (WEEK + 5 * 60) * MINUTE).toISOString() }));
    for (let i = 0; i < 4; i++) await tick();
    expect(heard.slack).toEqual([]);
    if (!after) await store.setAlertState({ monitorId: 'm', snoozedUntil: undefined });
    await tick(after * 60 || 15);
    await tick();
    expect(heard).toEqual({ slack: ['shop broken'], email: ['shop broken'], pagerduty: ['shop broken'] });
  });

  it('is not said any more once its owner paused the monitor, also when nothing else works at that moment', async () => {
    await setup(kind);
    await breakPage(async () => void (answers = { slack: 503 }));
    const pagedBefore = open.size;
    failStoreCalls();
    fault.isMeant = (call) => ['startTelling', 'saveTold', 'setAlertState', 'getAlertState'].includes(fault.log[call - 1]!);
    await toggle();
    fault.isMeant = () => false;
    answers = {};
    for (let i = 0; i < 4; i++) await tick();
    expect(heard.slack).toEqual([]);
    expect([pagedBefore, open.size]).toEqual([1, 0]);
  });

  it('comes once when two Workers tell it at the same moment', async () => {
    await setup(kind);
    await breakPage(async () => void (answers = { slack: 503, email: 503, pagerduty: 503 }));
    answers = {};
    clock += 15 * MINUTE;
    vi.setSystemTime(clock);
    await Promise.all([1, 2, 3].map(() => runScheduledChecks(env, new Date(clock))));
    expect(heard).toEqual({ slack: ['shop broken'], email: ['shop broken'], pagerduty: ['shop broken'] });
  });
});

describeBase.each(stores)('a lease (%s)', (kind) => {
  it('is given back only by the check that has it', async () => {
    await setup(kind);
    const first = (await store.tryClaimDueMonitor('m', new Date(clock), 60_000))!;
    await store.releaseLease('m', 'another one');
    expect((await monitor()).leasedUntil).toBe(first.leasedUntil);
    await store.releaseLease('m', first.leasedUntil);
    expect((await monitor()).leasedUntil).toBeUndefined();
  });
});

describeBase.each(stores)('a monitor that its owner changes (%s)', (kind) => {
  it.each<[string, Partial<Monitor>]>([['address', { url: OTHER }], ['pages', { routes: ['/', '/x'] }], ['viewports', { viewports: [375] }]])(
    'has no result and is checked at once after a change of its %s', async (_what, change) => {
      await setup(kind);
      await tick();
      const { changedAt } = await monitor();
      await store.updateMonitor('m', change);
      const changed = await monitor();
      expect(changed).toMatchObject({ enabled: true });
      expect([changed.lastStatus, changed.lastRunAt, changedAt]).toEqual([undefined, undefined, undefined]);
      opened = [];
      await tick();
      expect(opened).toEqual([changed.url]);
      expect((await monitor()).lastStatus).toBe('passed');
      await tick();
      expect(opened).toHaveLength(1);
    });

  it('keeps its result when nothing of that changes', async () => {
    await setup(kind, { routes: ['/', '/x'] });
    await tick();
    opened = [];
    const before = await monitor();
    for (const change of [{ name: 'New' }, { url: SHOP }, { url: `${SHOP}/` }, { routes: ['/x', '/'] }, { viewports: [1440] }, { enabled: true }, { alerts: { email: ['bob@x.test'] } }, { alertThreshold: 0.1 }, { intervalMinutes: 60 }]) {
      await store.updateMonitor('m', change);
      const { lastRunAt, lastStatus, changedAt } = await monitor();
      expect({ lastRunAt, lastStatus, changedAt }, JSON.stringify(change)).toEqual({ lastRunAt: before.lastRunAt, lastStatus: 'passed', changedAt: undefined });
    }
    await tick();
    expect(opened).toEqual([]);
    // The shorter time between two checks counts at once.
    await tick(45);
    expect(opened).toHaveLength(1);
  });

  it('is not compared with pictures of its earlier address, and what was wrong there is over', async () => {
    await setup(kind);
    site.set(`${OTHER}/`, 7);
    await breakPage();
    await store.updateMonitor('m', { url: OTHER });
    await tick();
    expect(await monitor()).toMatchObject({ url: OTHER, lastStatus: 'passed' });
    expect(heard).toEqual({ slack: ['shop broken', 'fine'], email: ['shop broken', 'fine'], pagerduty: ['shop broken', 'resolve'] });
    // It watches the new one from then on.
    site.set(`${OTHER}/`, 8);
    await tick(WEEK);
    expect(heard.slack.at(-1)).toBe('other broken');
    expect([...open.values()]).toEqual(['other broken']);
  });

  it('goes on with its pictures when only a secret in its address changes', async () => {
    await setup(kind, { url: `${SHOP}/?token=one` });
    await tick();
    await store.updateMonitor('m', { url: `${SHOP}/?token=two` });
    executeInSandbox.mockClear();
    await tick();
    expect(executeInSandbox).toHaveBeenCalledTimes(1);
    expect(executeInSandbox.mock.calls[0]![0].baselineRestore.baselines).toHaveLength(1);
  });

  it('hears nothing from a check of the earlier address that was under way', async () => {
    await setup(kind);
    const check = executeInSandbox.getMockImplementation()!;
    await breakPage(async () => {
      executeInSandbox.mockImplementationOnce(async (...args) => {
        const answer = await check(...args);
        await store.updateMonitor('m', { url: OTHER });
        return answer;
      });
    });
    expect(heard.slack).toEqual([]);
    expect((await monitor()).lastStatus).toBeUndefined();
    await tick();
    expect(await monitor()).toMatchObject({ url: OTHER, lastStatus: 'passed' });
    expect(heard).toEqual({ slack: [], email: [], pagerduty: [] });
  });

  it('is news again when the new address has the same problem', async () => {
    await setup(kind);
    for (const url of [SHOP, OTHER]) site.set(`${url}/`, 404);
    const check = executeInSandbox.getMockImplementation()!;
    executeInSandbox.mockImplementation(async (config) => {
      const answer = await check(config);
      return sandboxAnswer(answer.results.map((r: object) => ({ ...r, status: 'error', error: 'HTTP 404' })), []);
    });
    await tick();
    await store.updateMonitor('m', { url: OTHER });
    await tick();
    expect(heard.slack).toEqual(['shop broken', 'other broken']);
    expect([...open.values()]).toEqual(['other broken']);
  });
});

describeBase.skipIf(!nodeSqliteAvailable)('PATCH /v1/monitors/:id', () => {
  it('answers without the old result after a new address, and with it after a new name', async () => {
    await setup('d1');
    await tick();
    expect(await (await api('PATCH', '/v1/monitors/m', { name: 'New' })).json()).toMatchObject({ lastStatus: 'passed' });
    const res = await api('PATCH', '/v1/monitors/m', { url: 'https://93.184.216.34' });
    expect(res.status).toBe(200);
    const body = await res.json() as Record<string, unknown>;
    expect(Object.keys(body)).not.toEqual(expect.arrayContaining(['lastStatus']));
    for (const key of ['lastStatus', 'lastRunAt', 'leasedUntil', 'changedAt', 'addressSince']) expect(body).not.toHaveProperty(key);
  });

  // R-982
  it('takes a monitor out of its project with null, and leaves it there without the field', async () => {
    await setup('d1');
    const owner = (await store.getMonitor('m'))!.userId;
    await store.createTeam({ id: 'crew', name: 'Crew', plan: 'free', createdAt: '2026-01-01T00:00:00.000Z' }, owner);
    await store.createProject({ id: 'crew-site', teamId: 'crew', name: 'Site', createdAt: '2026-01-01T00:00:00.000Z' });
    expect(await (await api('PATCH', '/v1/monitors/m', { projectId: 'crew-site' })).json()).toMatchObject({ projectId: 'crew-site' });
    await api('PATCH', '/v1/monitors/m', { name: 'Same' });
    expect((await store.getMonitor('m'))!.projectId).toBe('crew-site');
    const res = await api('PATCH', '/v1/monitors/m', { projectId: null });
    expect(res.status).toBe(200);
    expect(await res.json()).not.toHaveProperty('projectId');
    expect((await store.getMonitor('m'))!.projectId).toBeUndefined();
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

/**
 * Random histories with edits, channels that do not answer and calls to the store that fail. Once all works again, every
 * channel hears the state that the last check found within the time of the retries, whatever the interval, and nothing twice.
 */
async function play(kind: string, seed: number): Promise<void> {
  apiRateLimiter.reset();
  vi.restoreAllMocks();
  for (const method of ['warn', 'error'] as const) vi.spyOn(console, method).mockImplementation(() => {});
  const random = randomFrom(seed);
  const pick = <T>(from: readonly T[]): T => from[Math.floor(random() * from.length)]!;
  await setup(kind, { intervalMinutes: pick([15, 60, WEEK]) });
  const log: string[] = [];
  const say = () => `${kind}, seed ${seed}: ${log.join(', ')}`;
  let isPaid = true;
  let hasFaults = false;
  const heardBefore: Partial<Record<Kind, string>> = {};
  failStoreCalls();
  /** An act of a person who tries again when it does not work, so it happens in the end. */
  const surely = async (act: () => Promise<unknown>) => {
    const { isMeant } = fault;
    fault.isMeant = () => false;
    await act();
    fault.isMeant = isMeant;
  };
  const edit = (change: Partial<Monitor>) => surely(() => store.updateMonitor('m', change));

  const act = async (): Promise<void> => {
    const dice = random();
    if (dice < 0.2) {
      const [url, looks] = [pick([SHOP, OTHER]), pick([1, 1, 2, 3])];
      site.set(`${url}/`, looks);
      log.push(`${url === SHOP ? 'shop' : 'other'} looks like ${looks}`);
    } else if (dice < 0.4) {
      const [down, answer] = [pick(KINDS), pick([200, 200, 429, 500])];
      answers[down] = answer;
      log.push(`${down} ${answer}`);
    } else if (dice < 0.5) {
      const url = pick([SHOP, OTHER]);
      log.push(`address ${url === SHOP ? 'shop' : 'other'}`);
      await edit({ url });
    } else if (dice < 0.57) {
      const routes = pick([['/'], ['/', '/x'], ['/x', '/']]);
      log.push(`pages ${routes}`);
      await edit({ routes });
    } else if (dice < 0.62) {
      const intervalMinutes = pick([15, 60, WEEK]);
      log.push(`every ${intervalMinutes}`);
      await edit({ intervalMinutes });
    } else if (dice < 0.68) {
      const off = pick([undefined, ...KINDS]);
      log.push(`channels without ${off}`);
      await edit({ alerts: { ...ALERTS, ...(off ? { [off]: undefined } : {}) } });
      // One that comes back hears the state, unless it was away so shortly that it knows it.
      if (off && off !== 'pagerduty') {
        heardBefore[off] = heard[off].at(-1) ?? heardBefore[off];
        heard[off] = [];
      }
    } else if (dice < 0.75) {
      log.push('toggle');
      await surely(toggle);
    } else if (dice < 0.8) {
      const hours = pick([0, 0, 3]);
      log.push(`snooze ${hours}`);
      await surely(() => store.setAlertState({ monitorId: 'm', snoozedUntil: hours ? new Date(clock + hours * 60 * MINUTE).toISOString() : undefined }));
    } else if (dice < 0.85) {
      isPaid = !isPaid;
      log.push(isPaid ? 'plan' : 'no plan');
      await surely(() => store.updateUserPlan('ann', isPaid ? 'business' : 'free'));
    } else {
      const one = random() < 0.5;
      const at = fault.calls + 1 + Math.floor(random() * 60);
      hasFaults = true;
      log.push(one ? `call ${at - fault.calls} fails` : 'calls fail');
      fault.isMeant = one ? (call) => call === at : () => random() < 0.05;
    }
  };

  const check = executeInSandbox.getMockImplementation()!;
  executeInSandbox.mockImplementation(async (...args) => {
    const answer = await check(...args);
    if (random() < 0.15) {
      log.push('[during the check]');
      await act();
    }
    return answer;
  });
  try {
    for (let i = 0; i < 30; i++) {
      await act();
      log.push('tick');
      await tick(pick([15, 15, 60])).catch(() => undefined);
    }
    log.push('all works');
    answers = {};
    fault.isMeant = () => false;
    executeInSandbox.mockImplementation(check);
    // Less than the longest pause between two tries and one more tick. No other check may be needed for it.
    for (let i = 0; i < 90; i++) await tick();
  } finally {
    executeInSandbox.mockImplementation(check);
  }

  const { enabled, lastStatus, url, alerts, leasedUntil } = await monitor();
  const state = await store.getAlertState('m');
  if (!enabled) return void expect([...open], say()).toEqual([]);
  // Tried so often that it was given up: the histories can last for longer than the tries.
  if (state?.news && !state.news.nextTryAt && state.news.tries >= 8) return;
  const now = !isPaid ? 'stopped' : lastStatus !== 'passed' ? `${url === SHOP ? 'shop' : 'other'} broken` : 'fine';
  if (isPaid) expect([lastStatus, (leasedUntil ?? '') < new Date(clock).toISOString()], say()).toEqual([expect.any(String), true]);
  for (const channel of ['slack', 'email'] as const) {
    if (!alerts?.[channel]) continue;
    expect(heard[channel].at(-1) ?? (heardBefore[channel] === now ? now : 'fine'), `${say()}: what ${channel} believes`).toBe(now);
    if (!hasFaults) heard[channel].forEach((what, i) => what === 'fine' && expect(heard[channel][i - 1], `${say()}: ${channel} hears twice that it is fine`).not.toBe('fine'));
  }
  expect([...open.values()], `${say()}: open incidents`).toEqual(alerts?.pagerduty && now !== 'fine' ? [now] : []);
  const before = JSON.stringify(heard);
  for (let i = 0; i < 20; i++) await tick();
  expect(JSON.stringify(heard), `${say()}: says it again`).toBe(before);
}

describeBase.each(stores)('every channel, in any history (%s)', (kind) => {
  it('knows the state of the monitor in the end, and hears nothing twice', { timeout: 300_000 }, async () => {
    const inSandbox = executeInSandbox.getMockImplementation()!;
    const [from, count] = [Number(process.env.NEWS_SEED ?? 1), Number(process.env.NEWS_SEEDS ?? 60)];
    for (let seed = from; seed < from + count; seed++) {
      executeInSandbox.mockImplementation(inSandbox);
      await play(kind, seed);
    }
  });
});
