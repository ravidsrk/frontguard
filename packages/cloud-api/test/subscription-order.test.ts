/** Stripe sends events in any order, some twice. The plan of a team must not depend on it. */
import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getStore, resetMemoryStore } from '../src/db/factory.js';
import { migrate } from '../src/db/migrate.js';
import { app } from '../src/index.js';
import { apiRateLimiter } from '../src/rate-limit.js';
import { createNodeSqliteD1, nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';
import { answerFromStripe, type FakeSubscription } from './helpers/stripe.js';

const settings = { STRIPE_SECRET_KEY: 'sk_test', STRIPE_WEBHOOK_SECRET: 'whsec', STRIPE_PRICE_PRO: 'pp', STRIPE_PRICE_BUSINESS: 'pb' };
const START = 1_790_000_000;
const metadata = { team_id: 't1', plan: 'pro' };

type Subscription = [status: string, price: string];
/** An event, and the subscription as it is from that second on. */
interface Step { at: number; id: string; state?: Subscription; event: object }

let events = 0;
const step = (at: number, id: string, type: string, object: object, state?: Subscription): Step =>
  ({ at, id, state, event: { id: `evt_${events++}`, created: START + at, type, data: { object } } });
const changed = (at: number, type: string, status: string, price: string, id = 's1') =>
  step(at, id, `customer.subscription.${type}`, { id, customer: 'cus', status, metadata, items: { data: [{ price: { id: price } }] } }, [status, price]);
const paid = (at: number, plan: string, id = 's1', payment = 'paid', type = 'completed') =>
  step(at, id, `checkout.session.${type}`, { client_reference_id: 't1', customer: 'cus', subscription: id, payment_status: payment, metadata: { team_id: 't1', plan } });
const failed = (at: number, next: number | null) =>
  step(at, 's1', 'invoice.payment_failed', { customer: 'cus', next_payment_attempt: next, parent: { subscription_details: { subscription: 's1', metadata } } });

const histories: Array<[string, () => Step[], [plan: string, subscription: string | undefined]]> = [
  ['a purchase', () => [changed(9, 'created', 'incomplete', 'pp'), paid(10, 'pro'), changed(10, 'updated', 'active', 'pp')], ['pro', 's1']],
  ['an upgrade', () => [changed(9, 'created', 'active', 'pp'), paid(10, 'pro'), changed(100, 'updated', 'active', 'pb')], ['business', 's1']],
  ['two changes in one second', () => [paid(10, 'pro'), changed(10, 'created', 'active', 'pp'), changed(100, 'updated', 'active', 'pp'), changed(100, 'updated', 'active', 'pb')], ['business', 's1']],
  ['a payment that fails and then works', () => [paid(10, 'pro'), changed(100, 'updated', 'active', 'pb'), failed(200, 1), changed(200, 'updated', 'past_due', 'pb'), changed(250, 'updated', 'active', 'pb')], ['business', 's1']],
  ['a payment that is tried again', () => [paid(10, 'pro'), changed(100, 'updated', 'active', 'pb'), failed(200, 1), changed(200, 'updated', 'past_due', 'pb')], ['business', 's1']],
  ['a payment that fails for good', () => [paid(10, 'pro'), failed(200, 1), changed(200, 'updated', 'past_due', 'pp'), failed(300, null), changed(300, 'updated', 'unpaid', 'pp')], ['free', 's1']],
  ['a payment after it failed for good', () => [paid(10, 'pro'), failed(300, null), changed(300, 'updated', 'unpaid', 'pp'), changed(400, 'updated', 'active', 'pp')], ['pro', 's1']],
  ['an end', () => [changed(9, 'created', 'active', 'pp'), paid(10, 'pro'), changed(300, 'updated', 'active', 'pp'), changed(300, 'deleted', 'canceled', 'pp')], ['free', undefined]],
  ['an end and a new subscription', () => [paid(10, 'pro'), changed(300, 'deleted', 'canceled', 'pp'), paid(400, 'business', 's2'), changed(400, 'created', 'active', 'pb', 's2')], ['business', 's2']],
  ['a second subscription before the end of the first', () => [paid(10, 'pro'), changed(200, 'created', 'active', 'pb', 's2'), paid(200, 'business', 's2'), changed(300, 'deleted', 'canceled', 'pp')], ['business', 's2']],
  ['a second subscription that is late when the first ends', () => [paid(10, 'business'), changed(200, 'created', 'active', 'pp', 's2'), changed(250, 'updated', 'past_due', 'pp', 's2'), changed(300, 'deleted', 'canceled', 'pb')], ['pro', 's2']],
  ['a second subscription that is unpaid when the first ends', () => [paid(10, 'pro'), changed(200, 'created', 'active', 'pb', 's2'), changed(250, 'updated', 'unpaid', 'pb', 's2'), changed(300, 'deleted', 'canceled', 'pp')], ['free', 's2']],
  // R-1187
  ['a second subscription that is paid when the first is not any more', () => [paid(10, 'pro'), changed(200, 'created', 'active', 'pb', 's2'), changed(300, 'updated', 'unpaid', 'pp')], ['business', 's2']],
  // R-1199
  ['a second subscription that is paid when the first stays late for good', () => [paid(10, 'pro'), changed(200, 'created', 'active', 'pb', 's2'), changed(300, 'updated', 'past_due', 'pp'), failed(301, null)], ['business', 's2']],
  // R-1218
  ['a second subscription that ends when the first stays late for good', () => [paid(10, 'business'), changed(200, 'created', 'active', 'pp', 's2'), changed(300, 'updated', 'past_due', 'pb'), failed(301, null), changed(400, 'deleted', 'canceled', 'pp', 's2')], ['free', 's1']],
  ['a second subscription that was never paid', () => [paid(10, 'pro'), changed(200, 'created', 'incomplete', 'pb', 's2'), changed(300, 'deleted', 'canceled', 'pp')], ['free', undefined]],
  ['a bank debit', () => [changed(9, 'created', 'active', 'pp'), paid(10, 'pro', 's1', 'unpaid'), paid(900, 'pro', 's1', 'paid', 'async_payment_succeeded')], ['pro', 's1']],
];

const orders = <T,>(list: T[]): T[][] =>
  list.length < 2 ? [list] : list.flatMap((first, i) => orders([...list.slice(0, i), ...list.slice(i + 1)]).map((rest) => [first, ...rest]));

/** The subscriptions at a moment. One that nothing was said about yet was bought with the first price. */
function subscriptionsAt(steps: Step[], second: number): FakeSubscription[] {
  const found = new Map<string, FakeSubscription>();
  for (const { at, id, state, event } of steps) {
    if (at > second) continue;
    const [status, price] = state ?? [found.get(id)?.status ?? 'active', undefined];
    const items = price ? { data: [{ price: { id: price } }] } : (found.get(id)?.items ?? { data: [{ price: { id: 'pp' } }] });
    const { type, data } = event as { type: string; data: { object: object } };
    const latest_invoice = type === 'invoice.payment_failed' ? data.object : found.get(id)?.latest_invoice;
    found.set(id, { id, status, items, latest_invoice, created: START + Number(id.slice(1)), customer: 'cus', metadata });
  }
  return [...found.values()];
}

function deliver(event: object, env: object): Promise<Response> {
  apiRateLimiter.reset();
  const body = JSON.stringify(event);
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac('sha256', settings.STRIPE_WEBHOOK_SECRET).update(`${t}.${body}`).digest('hex');
  return Promise.resolve(app.request('/v1/billing/webhook', { method: 'POST', headers: { 'stripe-signature': `t=${t},v1=${v1}` }, body }, env));
}

const databases: Array<[string, () => Promise<object>]> = [
  ['memory', async () => (resetMemoryStore(), {})],
  ...(nodeSqliteAvailable
    ? [['D1', async () => {
        const { db } = createNodeSqliteD1();
        await migrate(db);
        return { DB: slowly(db) };
      }] as [string, () => Promise<object>]]
    : []),
];

async function seed(env: object) {
  const store = getStore(env as never);
  await store.createUser({ id: 'u1', plan: 'free', createdAt: '2026-01-01T00:00:00Z' });
  await store.createTeam({ id: 't1', name: 'Acme', plan: 'free', createdAt: '2026-01-01T00:00:00Z' }, 'u1');
  return store;
}

/** The store of a database whose answers overtake each other, as those of a real one can. */
let wait = () => 0;
const slowly = <T extends object>(target: T): T =>
  new Proxy(target, {
    get(object, name) {
      const value = Reflect.get(object, name) as unknown;
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        const result = value.apply(object, args) as unknown;
        if (name === 'runNow') return result;
        if (name === 'prepare' || name === 'bind') return slowly(result as object);
        return Promise.resolve(result).then(async (answered) => {
          for (let turns = wait(); turns > 0; turns--) await new Promise((done) => setImmediate(done));
          return answered;
        });
      };
    },
  });

let subscriptions: () => FakeSubscription[] = () => [];
let answer: (() => Response) | undefined;
/** What a test does. One that takes too long goes on after its end, so the next one waits until it noticed. */
let running: Promise<void> | undefined;
beforeEach(() => {
  answer = undefined;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const response = answer?.() ?? answerFromStripe(url, init, subscriptions());
    if (!response) throw new Error(`Unexpected request: ${init?.method} ${url}`);
    return response;
  });
});
afterEach(async () => {
  await running?.catch(() => {});
  running = undefined;
  wait = () => 0;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each(databases)('events of Stripe in every order (%s)', (_kind, open) => {
  describe.each([
    ['late, when all has happened', () => Infinity],
    ['at once', (seen: Step[]) => Math.max(...seen.map(({ at }) => at))],
  ])('%s', (_when, now) => {
    it.for(histories)('%s', { timeout: 120_000 }, ([, history, [plan, subscription]], { signal }) => (running = (async () => {
      const env = { ...settings, ...(await open()) };
      const store = await seed(env);
      const steps = history();
      const wrong: string[] = [];
      for (const [run, order] of orders(steps).entries()) {
        signal.throwIfAborted();
        await store.updateTeam('t1', { plan: 'free', stripeSubscriptionId: undefined, stripeCustomerId: undefined, stripeLastEventCreated: 0 });
        for (const [i, { event }] of order.entries()) {
          subscriptions = () => subscriptionsAt(steps, now(order.slice(0, i + 1)));
          const sent = { ...event, id: `evt_${run}_${i}` };
          for (const _ of [1, 2]) expect((await deliver(sent, env)).status).toBe(200);
        }
        const [team, owner] = [await store.getTeam('t1'), await store.getUser('u1')];
        const got = [team?.plan, team?.stripeSubscriptionId, owner?.plan];
        if (JSON.stringify(got) !== JSON.stringify([plan, subscription, plan])) wrong.push(`${order.map((s) => steps.indexOf(s)).join('')}: ${got}`);
      }
      expect(wrong).toEqual([]);
    })()));
  });

  it.for(histories)('gives the same when all come at once and every answer takes its time: %s', { timeout: 120_000 }, ([, history, [plan, subscription]], { signal }) => (running = (async () => {
    const env = { ...settings, ...(await open()) };
    const store = await seed(env);
    const steps = history();
    subscriptions = () => subscriptionsAt(steps, Infinity);
    let answers = 0;
    wait = () => (answers++ * 7) % 23;
    vi.stubGlobal('fetch', slowly({ fetch: globalThis.fetch }).fetch);
    const wrong: string[] = [];
    for (let run = 0; run < 20; run++) {
      signal.throwIfAborted();
      await store.updateTeam('t1', { plan: 'free', stripeSubscriptionId: undefined, stripeCustomerId: undefined, stripeLastEventCreated: 0 });
      await Promise.all(steps.map(async ({ event }, i) => {
        // Stripe sends an event again until it is taken.
        while ((await deliver({ ...event, id: `evt_${run}_${i}` }, env)).status !== 200) signal.throwIfAborted();
      }));
      const [team, owner] = [await store.getTeam('t1'), await store.getUser('u1')];
      const got = [team?.plan, team?.stripeSubscriptionId, owner?.plan];
      if (JSON.stringify(got) !== JSON.stringify([plan, subscription, plan])) wrong.push(`${run}: ${got}`);
    }
    expect(wrong).toEqual([]);
  })()));

  it('gives the owner the plan that the team has in the end, when two events overtake each other', async () => {
    const env = { ...settings, ...(await open()) };
    const store = await seed(env);
    const steps = [changed(10, 'created', 'active', 'pp'), changed(20, 'updated', 'active', 'pb')];
    let second = 10;
    subscriptions = () => subscriptionsAt(steps, second);
    const type = Object.getPrototypeOf(store) as typeof store;
    const save = type.updateUserPlan;
    vi.spyOn(type, 'updateUserPlan').mockImplementationOnce(async function (this: typeof store, ...args) {
      // The upgrade is handled while the owner is about to get the plan from before it.
      second = 20;
      await deliver(steps[1]!.event, env);
      return save.apply(this, args);
    });
    await deliver(steps[0]!.event, env);
    expect([(await store.getTeam('t1'))?.plan, (await store.getUser('u1'))?.plan]).toEqual(['business', 'business']);
  });

  it('asks Stripe to send the event again when it does not say how the subscription is', async () => {
    const env = { ...settings, ...(await open()) };
    const store = await seed(env);
    const { event } = paid(10, 'pro');
    subscriptions = () => subscriptionsAt([changed(10, 'created', 'active', 'pp')], 10);
    answer = () => Response.json({}, { status: 500 });
    expect((await deliver(event, env)).status).toBe(503);
    expect(await store.getTeam('t1')).toMatchObject({ plan: 'free' });
    answer = undefined;
    expect(await (await deliver(event, env)).json()).toMatchObject({ handled: true, plan: 'pro' });
    expect(await store.getTeam('t1')).toMatchObject({ plan: 'pro', stripeSubscriptionId: 's1', stripeCustomerId: 'cus' });
  });

  it('takes the event as it is when the key may not read subscriptions', async () => {
    const env = { ...settings, ...(await open()) };
    const store = await seed(env);
    answer = () => Response.json({}, { status: 403 });
    expect((await deliver(paid(10, 'pro').event, env)).status).toBe(200);
    expect(await store.getTeam('t1')).toMatchObject({ plan: 'pro', stripeSubscriptionId: 's1' });
    expect(String(vi.mocked(console.error).mock.calls[0]?.[0])).toContain('permission to read subscriptions');
  });

  it('reads the subscription again when another event was handled in between', async () => {
    const env = { ...settings, ...(await open()) };
    const store = await seed(env);
    let reads = 0;
    subscriptions = () => subscriptionsAt([changed(10, 'created', 'active', 'pp'), changed(20, 'updated', 'active', 'pb')], reads ? 20 : 10);
    const stub = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const response = await stub(url, init);
      // The first answer is on its way while the upgrade is saved.
      if (reads++ === 0) await deliver(changed(20, 'updated', 'active', 'pb').event, env);
      return response;
    });
    expect(await (await deliver(changed(10, 'created', 'active', 'pp').event, env)).json()).toMatchObject({ plan: 'business' });
    expect(await store.getTeam('t1')).toMatchObject({ plan: 'business' });
  });

  it('writes to the log when a team pays for two', async () => {
    const env = { ...settings, ...(await open()) };
    await seed(env);
    const steps = [changed(10, 'created', 'active', 'pp'), changed(20, 'created', 'active', 'pb', 's2')];
    for (const order of [steps, [...steps].reverse()]) {
      vi.mocked(console.error).mockClear();
      subscriptions = () => subscriptionsAt(steps, 20);
      for (const [i, { event }] of order.entries()) await deliver({ ...event, id: `evt_${order[0]!.id}_${i}` }, env);
      expect(String(vi.mocked(console.error).mock.calls.at(-1)?.[0])).toContain('has subscription s1, but Stripe also reports s2');
    }
  });
});
