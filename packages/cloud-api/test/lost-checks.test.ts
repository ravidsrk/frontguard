/** Checks that begin and never end, because the Worker dies each time: the monitor must not stay "Passed" (R-616). */
import { afterEach, beforeEach, describe as describeBase, expect, it, vi } from 'vitest';
import type { RunQueueBatch } from '../src/queue.js';
import worker from '../src/index.js';
import { getMemoryStore, resetMemoryStore } from '../src/db/factory.js';
import type { Store } from '../src/db/store.js';
import { app } from '../src/index.js';
import { hashKey } from '../src/auth/keys.js';
import { browserFor, image, makeMonitor, result, sandboxAnswer, setupApp } from './helpers/d1-app.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const executeInSandbox = vi.hoisted(() => vi.fn());
vi.mock('../src/daytona-runner.js', async (original) => ({ ...(await original<object>()), executeInSandbox }));

const describe = nodeSqliteAvailable ? describeBase : describeBase.skip;
const MINUTE = 60_000;
const answers = async () => sandboxAnswer([result('/', 'new')], [image('/', 'current', 1)]);
const passes = async () => sandboxAnswer([result('/', 'pass')], []);
/** The Worker ends in the middle, so nothing that comes after it happens. */
const dies = () => (hangs(), new Promise<never>(() => {}));
/** Called when a check does not go on, so that nobody waits for it. */
let hangs = () => {};

let sent: string[];
let queue: unknown[];
let env: Parameters<typeof worker.queue>[1];
let store: Store;
let clock: number;

beforeEach(() => {
  for (const method of ['log', 'warn', 'error'] as const) vi.spyOn(console, method).mockImplementation(() => {});
  clock = Date.UTC(2026, 4, 1);
  vi.useFakeTimers({ toFake: ['Date'], now: clock });
  sent = [];
  queue = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (String(url).includes('/dns-query')) return Response.json({ Status: 0, Answer: String(url).includes('type=28') ? [] : [{ type: 1, data: '93.184.216.34' }] });
    sent.push(String(init?.body));
    return new Response('ok');
  });
  executeInSandbox.mockReset().mockImplementation(answers);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function boot(kind: 'D1' | 'memory', hasQueue: boolean) {
  const ctx = await setupApp();
  if (kind === 'D1') store = ctx.store;
  else {
    resetMemoryStore();
    store = getMemoryStore();
    await store.createUser({ id: 'ann', plan: 'business', createdAt: '2026-01-01T00:00:00Z' });
  }
  env = { ...ctx.env, ...(kind === 'memory' ? { DB: undefined } : {}), ...(hasQueue ? { RUN_QUEUE: { send: async (message: unknown) => void queue.push(message) } } : {}) } as never;
  await store.createMonitor(makeMonitor({ alerts: { slack: 'https://hooks.slack.com/services/T/B/x' } }));
}
const settled = () => new Promise((done) => setTimeout(done, 10));
/** A cron tick, and the messages that wait. Work that never ends is left behind, as Cloudflare does. */
async function tick(minutes = 15, delivers = true) {
  vi.setSystemTime((clock += minutes * MINUTE));
  const hanging = new Promise<void>((done) => (hangs = done));
  await Promise.race([
    (async () => {
      const work: Promise<unknown>[] = [];
      await worker.scheduled({ cron: '', scheduledTime: clock } as never, env, { waitUntil: (promise: Promise<unknown>) => void work.push(promise) } as never);
      await Promise.all(work);
      if (delivers) while (queue.length > 0) await worker.queue({ messages: [{ body: queue.shift(), ack() {}, retry() {} }] } as unknown as RunQueueBatch, env);
    })(),
    hanging.then(settled),
  ]);
}
const history = async () => (await store.listMonitorRuns('m')).map(({ status, error }) => [status, ...(error ? [error] : [])]);
const LOST = expect.stringMatching(/^The check did not finish\b.*twice[^.]*\.$/);

describe.each([['D1', true], ['D1', false], ['memory', true], ['memory', false]] as const)('a monitor whose checks never finish (%s, queue: %s)', (kind, hasQueue) => {
  beforeEach(async () => {
    await boot(kind, hasQueue);
    await tick();
    expect(await history()).toEqual([['passed']]);
  });

  it('is tried once more, and then says so once, on its page, in the API and to its channels', async () => {
    executeInSandbox.mockClear().mockImplementation(dies);
    await tick(60);
    expect(executeInSandbox).toHaveBeenCalledTimes(1);
    // The next one begins at the first tick after the lease, which is 10 or 15 minutes long, and nobody hears of it yet.
    for (let i = 0; i < 2 && executeInSandbox.mock.calls.length < 2; i++) await tick();
    expect(executeInSandbox).toHaveBeenCalledTimes(2);
    expect([await history(), sent]).toEqual([[['passed']], []]);
    for (let i = 0; i < 2; i++) await tick();
    expect(await history()).toEqual([['error', LOST], ['passed']]);
    expect((await store.listMonitorRuns('m'))[0]).toMatchObject({ attempts: 2, regressionsCount: 0 });
    expect(await store.getMonitor('m')).toMatchObject({ lastStatus: 'error', enabled: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/The check did not finish\..* It is tried again at the next check\./);

    // It is the same problem for as long as it lasts, and checks go on at their usual time.
    for (let i = 0; i < 20; i++) await tick();
    expect((await history()).filter(([status]) => status === 'error').length).toBeGreaterThan(1);
    expect(sent).toHaveLength(1);
    expect(executeInSandbox.mock.calls.length).toBeLessThan(10);

    executeInSandbox.mockImplementation(passes);
    for (let i = 0; i < 5; i++) await tick();
    expect((await history())[0]).toEqual(['passed']);
    expect(sent).toHaveLength(2);
  });

  it('says nothing after a single lost check, however often that happens', async () => {
    for (let i = 0; i < 4; i++) {
      executeInSandbox.mockImplementation(dies);
      await tick(60);
      executeInSandbox.mockImplementation(passes);
      await tick(30);
    }
    expect(await history()).toEqual(Array(5).fill(['passed']));
    expect(sent).toEqual([]);
  });

  it('forgets lost checks when somebody pauses or changes the monitor meanwhile', async () => {
    executeInSandbox.mockImplementation(dies);
    await tick(60);
    await tick(30);
    await store.updateMonitor('m', { enabled: false });
    await store.updateMonitor('m', { enabled: true });
    await tick();
    expect((await history()).flat()).not.toContainEqual(LOST);
    expect(sent).toEqual([]);
  });
});

describe('a check that only waits or is slow', () => {
  it('is no lost check while it has its lease, or when its turn never came', async () => {
    await boot('D1', true);
    await tick();
    // The queue delivers nothing for hours.
    for (let i = 0; i < 40; i++) await tick(15, false);
    queue.splice(0, queue.length - 1);
    let finish!: () => void;
    executeInSandbox.mockImplementation(async () => {
      hangs();
      await new Promise<void>((done) => (finish = done));
      return passes();
    });
    await tick(5);
    vi.setSystemTime((clock += 14 * MINUTE));
    await tick(0);
    expect(await history()).toEqual([['passed']]);
    finish();
    await settled();
    expect(await history()).toEqual([['passed'], ['passed']]);
    expect(sent).toEqual([]);
  });

  it('is said on the page and by the API once two were lost', async () => {
    await boot('D1', true);
    await tick();
    executeInSandbox.mockImplementation(dies);
    await tick(60);
    for (let i = 0; i < 4; i++) await tick();
    await store.createApiKey({ keyHash: await hashKey('fg_ann'), userId: 'ann', name: 'k', createdAt: '2026-01-01T00:00:00Z' });
    const headers = { Authorization: 'Bearer fg_ann' };
    const api = await (await app.request('/v1/monitors', { headers }, { ...env, ENVIRONMENT: 'production' } as never)).text();
    expect(api).toContain('"lastStatus":"error"');
    expect(api).not.toContain('unfinishedChecks');
    const open = async () => (await browserFor(env as never)('ann', '/dashboard/monitors/m')).text();
    const page = await open();
    expect(page).toContain('The check did not finish');
    // In the notice only, not in the row of the check.
    expect(page.split('It is tried again at the next check.')).toHaveLength(2);
    expect(page).toContain('See the last finished run');
    await store.updateMonitor('m', { enabled: false });
    const paused = await open();
    expect(paused).toContain('The last check failed. The check did not finish.');
    expect(paused).not.toContain('tried again');
    await store.updateMonitor('m', { enabled: true });
    executeInSandbox.mockImplementation(passes);
    for (let i = 0; i < 3; i++) await tick();
    const later = await open();
    expect(later).toContain('The check did not finish');
    expect(later).not.toContain('tried again');
  });
});
