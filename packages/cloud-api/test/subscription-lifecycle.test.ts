/** One subscription per team, from checkout to deletion (C-10, C-25, C-49, C-50). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { allocateDemoUserId } from '../src/auth/demo-user.js';
import { interpretStripeEvent, STRIPE_API_VERSION, type BillingEvent } from '../src/billing/stripe.js';
import { D1Store } from '../src/db/d1-store.js';
import { getMemoryStore, resetMemoryStore } from '../src/db/factory.js';
import { migrate } from '../src/db/migrate.js';
import { InMemoryStore, type Store } from '../src/db/store.js';
import { deleteHiddenRuns } from '../src/deletions.js';
import { app } from '../src/index.js';
import { makeRun, MemoryBucket } from './helpers/d1-app.js';
import { answerFromStripe, type FakeSubscription } from './helpers/stripe.js';
import { createNodeSqliteD1, nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const env = { STRIPE_SECRET_KEY: 'sk_test', STRIPE_WEBHOOK_SECRET: 'whsec', STRIPE_PRICE_PRO: 'price_pro' };
const headers = { Authorization: 'Bearer owner', 'Content-Type': 'application/json' };
const at = '2026-01-01T00:00:00Z';
type Call = { url: string; init: RequestInit };

/** What Stripe says about a subscription. Without one it does not know it. */
let atStripe: FakeSubscription[] = [];

function stripe(status = 200) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const read = answerFromStripe(url, init, atStripe);
    if (read) return read;
    calls.push({ url, init });
    return Response.json({ id: 'sess_1', url: 'https://stripe.test/session' }, { status });
  });
  return calls;
}

async function seedTeam(patch: { stripeSubscriptionId?: string; stripeCustomerId?: string } = {}) {
  const store = getMemoryStore();
  const owner = await allocateDemoUserId(store, 'owner');
  await store.createUser({ id: owner, plan: 'pro', createdAt: at });
  await store.createTeam({ id: 't1', name: 'Acme', plan: 'pro', createdAt: at, ...patch }, owner);
  if (patch.stripeSubscriptionId) atStripe = [{ id: patch.stripeSubscriptionId, status: 'active' }];
  return { store, owner };
}
const subscribed = { stripeSubscriptionId: 'sub_1', stripeCustomerId: 'cus_1' };
const checkout = (body: unknown) =>
  app.request('/v1/billing/checkout', { method: 'POST', headers, body: JSON.stringify(body) }, env);

beforeEach(() => {
  resetMemoryStore();
  atStripe = [];
  stripe();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function signed(event: unknown) {
  const raw = JSON.stringify(event);
  const t = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(env.STRIPE_WEBHOOK_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}.${raw}`));
  const v1 = Buffer.from(mac).toString('hex');
  return app.request('/v1/billing/webhook', { method: 'POST', headers: { 'stripe-signature': `t=${t},v1=${v1}` }, body: raw }, env);
}

describe('events of another subscription', () => {
  it('do not change the plan', async () => {
    const { store } = await seedTeam(subscribed);
    atStripe = [{ id: 'sub_1', status: 'active' }, { id: 'sub_2', status: 'active', created: 201 }];
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const deleted = await signed({
      id: 'evt_1', created: 200, type: 'customer.subscription.deleted',
      data: { object: { id: 'sub_old', customer: 'cus_1', metadata: { team_id: 't1' } } },
    });
    expect(await deleted.json()).toMatchObject({ handled: false, reason: 'other_subscription' });
    expect(log).not.toHaveBeenCalled();

    await signed({
      id: 'evt_2', created: 201, type: 'checkout.session.completed',
      data: { object: { subscription: 'sub_2', customer: 'cus_2', payment_status: 'paid', metadata: { team_id: 't1', plan: 'pro' } } },
    });
    expect(String(log.mock.calls[0]?.[0])).toContain('sub_2');
    expect(await store.getTeam('t1')).toMatchObject({ plan: 'pro', ...subscribed });
  });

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
  it.each(stores)('are not applied by the %s store, whatever the caller checked', async (_kind, create) => {
    const store = await create();
    await store.createUser({ id: 'u', plan: 'free', createdAt: at });
    await store.createTeam({ id: 't', name: 'T', plan: 'free', createdAt: at }, 'u');
    const event = (patch: Partial<BillingEvent>): BillingEvent => ({ type: 'x', created: 1, ...patch });
    expect(await store.applyStripeEvent('t', event({ plan: 'pro', subscriptionId: 'sub_1' }))).toBe('applied');
    expect(await store.applyStripeEvent('t', event({ created: 2, plan: 'free', cancel: true, subscriptionId: 'sub_old' }))).toBe('stale');
    expect(await store.getTeam('t')).toMatchObject({ plan: 'pro', stripeSubscriptionId: 'sub_1' });
    expect(await store.applyStripeEvent('t', event({ created: 2, plan: 'free', cancel: true, subscriptionId: 'sub_1' }))).toBe('applied');
    expect(await store.applyStripeEvent('t', event({ created: 3, plan: 'business', subscriptionId: 'sub_2' }))).toBe('applied');
    expect(await store.getTeam('t')).toMatchObject({ plan: 'business', stripeSubscriptionId: 'sub_2' });
  });

  it.each(stores)('do not bring back a subscription that ended in the same second (%s store)', async (_kind, create) => {
    const store = await create();
    await store.createUser({ id: 'u', plan: 'free', createdAt: at });
    await store.createTeam({ id: 't', name: 'T', plan: 'free', createdAt: at }, 'u');
    const updated: BillingEvent = { type: 'customer.subscription.updated', created: 20, plan: 'pro', subscriptionId: 'sub_1' };
    const started: BillingEvent = { ...updated, type: 'customer.subscription.created' };
    const checkout: BillingEvent = { type: 'checkout.session.completed', created: 20, plan: 'pro', subscriptionId: 'sub_1' };
    // Stripe counts in seconds and can send either of these first.
    expect(await store.applyStripeEvent('t', updated)).toBe('applied');
    expect(await store.applyStripeEvent('t', checkout)).toBe('applied');
    expect(await store.applyStripeEvent('t', updated)).toBe('applied');
    expect(await store.applyStripeEvent('t', { type: 'customer.subscription.deleted', created: 20, plan: 'free', cancel: true, subscriptionId: 'sub_1' })).toBe('applied');
    expect(await store.applyStripeEvent('t', updated)).toBe('stale');
    expect(await store.applyStripeEvent('t', started)).toBe('stale');
    expect(await store.getTeam('t')).toMatchObject({ plan: 'free', stripeSubscriptionId: undefined });
    // The team may subscribe again at once.
    expect(await store.applyStripeEvent('t', { ...checkout, subscriptionId: 'sub_2' })).toBe('applied');
  });

  it.each(stores)('that change no plan do not hide an earlier one that does (%s store)', async (_kind, create) => {
    const store = await create();
    await store.createUser({ id: 'u', plan: 'free', createdAt: at });
    await store.createTeam({ id: 't', name: 'T', plan: 'free', createdAt: at }, 'u');
    expect(await store.applyStripeEvent('t', { type: 'invoice.payment_failed', created: 20, paymentFailed: true, subscriptionId: 'sub_1' })).toBe('applied');
    expect(await store.applyStripeEvent('t', { type: 'checkout.session.completed', created: 10, plan: 'pro', subscriptionId: 'sub_1' })).toBe('applied');
    expect(await store.getTeam('t')).toMatchObject({ plan: 'pro', stripeSubscriptionId: 'sub_1', stripeLastEventCreated: 10 });
  });

  it.each(stores)('about a payment that failed for good do not start a subscription (%s store)', async (_kind, create) => {
    const store = await create();
    await store.createUser({ id: 'u', plan: 'free', createdAt: at });
    await store.createTeam({ id: 't', name: 'T', plan: 'free', createdAt: at }, 'u');
    await store.applyStripeEvent('t', { type: 'invoice.payment_failed', created: 1, plan: 'free', paymentFailed: true, subscriptionId: 'sub_1' });
    expect((await store.getTeam('t'))?.stripeSubscriptionId).toBeUndefined();
  });

  it('finds the subscription of an invoice in current and older API versions', () => {
    const invoice = (object: object) =>
      interpretStripeEvent({ type: 'invoice.payment_failed', data: { object: { next_payment_attempt: null, ...object } } });
    const current = { parent: { subscription_details: { subscription: 'sub_1', metadata: { team_id: 't1' } } } };
    expect(invoice(current)).toMatchObject({ subscriptionId: 'sub_1', teamId: 't1', plan: 'free' });
    expect(invoice({ subscription: 'sub_1' })).toMatchObject({ subscriptionId: 'sub_1', plan: 'free' });
    // An unpaid one-off invoice does not end a subscription.
    expect(invoice({ customer: 'cus_1' })).toMatchObject({ ignoredReason: 'no_subscription' });
  });
});

describe('a payment that takes days', () => {
  const session = (type: string, payment_status: string, created: number) =>
    signed({ id: `evt_${created}`, created, type, data: { object: { subscription: 'sub_1', customer: 'cus_1', status: 'complete', payment_status, client_reference_id: 't1', metadata: { team_id: 't1', plan: 'pro' } } } });

  it.each([
    ['succeeded', 'paid', ['pro', 'sub_1']],
    ['failed', 'unpaid', ['free', undefined]],
  ])('counts once it %s', async (end, status, expected) => {
    const { store } = await seedTeam();
    await store.updateTeam('t1', { plan: 'free' });
    expect(await (await session('checkout.session.completed', 'unpaid', 1)).json()).toMatchObject({ handled: false, reason: 'payment_status:unpaid' });
    expect(await store.getTeam('t1')).toMatchObject({ plan: 'free' });
    await session(`checkout.session.async_payment_${end}`, status, 2);
    const team = await store.getTeam('t1');
    expect([team?.plan, team?.stripeSubscriptionId]).toEqual(expected);
  });

  it.each([['active', 'pro'], ['trialing', 'pro'], ['incomplete', undefined]])('reads a new subscription that is %s', (status, plan) => {
    const event = { type: 'customer.subscription.created', data: { object: { id: 'sub_1', status, metadata: { team_id: 't1', plan: 'pro' } } } };
    expect(interpretStripeEvent(event)).toMatchObject({ subscriptionId: 'sub_1', teamId: 't1' });
    expect(interpretStripeEvent(event)?.plan).toBe(plan);
  });
});

describe('a payment for a team that was deleted', () => {
  const paid = (metadata: object) =>
    signed({ id: 'evt_1', created: 1, type: 'checkout.session.completed', data: { object: { subscription: 'sub_1', customer: 'cus_1', payment_status: 'paid', metadata: { team_id: 'gone', plan: 'pro', ...metadata } } } });
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('ends its subscription', async () => {
    const calls = stripe();
    expect(await (await paid({ installation: await getMemoryStore().getInstallationId() })).json()).toMatchObject({ handled: true, cancelled: true });
    expect(calls.map((c) => `${c.init.method} ${c.url}`)).toEqual(['DELETE https://api.stripe.com/v1/subscriptions/sub_1']);
  });

  it('ends what else is charged for that team, also when the event is the end of another one', async () => {
    const calls = stripe();
    const metadata = { team_id: 'gone', plan: 'pro', installation: await getMemoryStore().getInstallationId() };
    atStripe = [
      { id: 'sub_2', status: 'active', metadata },
      { id: 'sub_elsewhere', status: 'active', metadata: { ...metadata, installation: 'other' } },
    ];
    const ended = () => signed({ id: 'evt_9', created: 9, type: 'customer.subscription.deleted', data: { object: { id: 'sub_1', status: 'canceled', customer: 'cus_1', metadata } } });
    expect(await (await ended()).json()).toMatchObject({ handled: true, cancelled: true });
    expect(calls.map((c) => `${c.init.method} ${c.url}`)).toEqual(['DELETE https://api.stripe.com/v1/subscriptions/sub_2']);
    // The search can still have those that ended a moment ago. That is nothing to refund.
    vi.mocked(console.error).mockClear();
    const found = atStripe;
    const now = found.map((s) => ({ ...s, status: 'canceled' }));
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => answerFromStripe(url, init, url.includes('/search') ? found : now) ?? Response.json({}, { status: 404 }));
    expect(await (await ended()).json()).toMatchObject({ handled: false, reason: 'team_not_resolved' });
    expect(console.error).not.toHaveBeenCalled();
  });

  it('ends one that is unpaid', async () => {
    const calls = stripe();
    const metadata = { team_id: 'gone', plan: 'pro', installation: await getMemoryStore().getInstallationId() };
    await signed({ id: 'evt_9', created: 9, type: 'customer.subscription.updated', data: { object: { id: 'sub_1', status: 'unpaid', customer: 'cus_1', metadata } } });
    expect(calls.map((c) => c.init.method)).toEqual(['DELETE']);
  });

  // Such an event changes no plan, but the money is owed all the same.
  it.each([
    ['a checkout with a price that is not configured', { type: 'checkout.session.completed', object: { subscription: 'sub_1', payment_status: 'paid', line_items: { data: [{ price: { id: 'price_new' } }] } } }],
    ['a checkout that is paid in some days', { type: 'checkout.session.completed', object: { subscription: 'sub_1', payment_status: 'unpaid' } }],
    ['a subscription with a price that is not configured', { type: 'customer.subscription.updated', object: { id: 'sub_1', status: 'active', items: { data: [{ price: { id: 'price_new' } }] } } }],
    ['a subscription whose payment is late', { type: 'customer.subscription.updated', object: { id: 'sub_1', status: 'past_due' } }],
  ])('ends it also after %s', async (_what, { type, object }) => {
    const calls = stripe();
    const send = async (metadata: object) =>
      (await signed({ id: 'evt_7', created: 7, type, data: { object: { ...object, customer: 'cus_1', metadata: { plan: 'pro', installation: await getMemoryStore().getInstallationId(), ...metadata } } } })).json();
    expect(await send({ team_id: 'gone' })).toMatchObject({ handled: true, cancelled: true, reason: 'team_deleted' });
    expect(calls.map((c) => `${c.init.method} ${c.url}`)).toEqual(['DELETE https://api.stripe.com/v1/subscriptions/sub_1']);
    // Not one of another installation, and not that of a team that is there.
    await seedTeam();
    expect(await send({ team_id: 'gone', installation: 'other' })).toMatchObject({ handled: false });
    expect(await send({ team_id: 't1' })).toMatchObject({ handled: false, reason: expect.stringMatching(/^(unknown_price|payment_status|subscription_status):/) });
    expect(calls).toHaveLength(1);
  });

  it('asks Stripe to send the event again when that fails', async () => {
    stripe(500);
    expect((await paid({ installation: await getMemoryStore().getInstallationId() })).status).toBe(503);
  });

  it('ends it when the address of the installation has changed since the checkout', async () => {
    const calls = stripe();
    await seedTeam();
    await app.request('/v1/billing/checkout', { method: 'POST', headers, body: JSON.stringify({ plan: 'pro', teamId: 't1' }) }, { ...env, PUBLIC_BASE_URL: 'https://old.example' });
    const session = new URLSearchParams(String(calls[0]!.init.body));
    const installation = session.get('metadata[installation]');
    expect(session.get('subscription_data[metadata][installation]')).toBe(installation);
    expect(await (await paid({ installation })).json()).toMatchObject({ cancelled: true });
  });

  it.skipIf(!nodeSqliteAvailable)('knows its installation by an id that the database keeps', async () => {
    const { db } = createNodeSqliteD1();
    await migrate(db);
    const ids = await Promise.all([1, 2].map(() => new D1Store(db).getInstallationId()));
    expect(new Set([...ids, await new D1Store(db).getInstallationId()]).size).toBe(1);
    expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('leaves the subscription of another installation with the same Stripe account alone', async () => {
    const calls = stripe();
    expect(await (await paid({ installation: await new InMemoryStore().getInstallationId() })).json()).toMatchObject({ handled: false, reason: 'team_not_resolved' });
    await paid({});
    expect(calls).toEqual([]);
  });
});

describe('checkout', () => {
  it.each([
    [{}, ['http://localhost/dashboard?billing=paid', 'http://localhost/dashboard?billing=cancelled', 'http://localhost/dashboard']],
    [{ PUBLIC_BASE_URL: 'https://fg.example/', BILLING_SUCCESS_URL: '', BILLING_CANCEL_URL: '' }, ['https://fg.example/dashboard?billing=paid', 'https://fg.example/dashboard?billing=cancelled', 'https://fg.example/dashboard']],
    [{ PUBLIC_BASE_URL: 'https://fg.example', BILLING_SUCCESS_URL: 'https://a.example/ok', BILLING_CANCEL_URL: 'https://a.example/no' }, ['https://a.example/ok', 'https://a.example/no', 'https://fg.example/dashboard']],
  ])('returns people to a page that exists, with %j', async (settings, [paidAt, cancelledAt, portalAt]) => {
    const calls = stripe();
    const { store } = await seedTeam();
    const pay = () => app.request('/v1/billing/checkout', { method: 'POST', headers, body: JSON.stringify({ plan: 'pro', teamId: 't1' }) }, { ...env, ...settings });
    await pay();
    await store.updateTeam('t1', { stripeSubscriptionId: 'sub_1', stripeCustomerId: 'cus_1' } as never);
    await pay();
    const [session, portal] = calls.map((c) => new URLSearchParams(String(c.init.body)));
    expect([session!.get('success_url'), session!.get('cancel_url'), portal!.get('return_url')]).toEqual([paidAt, cancelledAt, portalAt]);
  });


  it('opens the billing portal for a team that already pays', async () => {
    const calls = stripe();
    await seedTeam(subscribed);
    const res = await checkout({ plan: 'business', teamId: 't1' });
    expect(await res.json()).toEqual({ url: 'https://stripe.test/session', sessionId: 'sess_1', portal: true });
    expect(calls.map((c) => c.url)).toEqual(['https://api.stripe.com/v1/billing_portal/sessions']);
    expect(String(calls[0]!.init.body)).toContain('customer=cus_1');
  });

  it.each([
    ['invoice.payment_failed', { subscription: 'sub_1', customer: 'cus_1', next_payment_attempt: null }],
    ['customer.subscription.updated', { id: 'sub_1', customer: 'cus_1', status: 'unpaid', metadata: { team_id: 't1' } }],
  ])('leads to the open subscription after %s, not to a second one', async (type, object) => {
    const calls = stripe();
    const { store } = await seedTeam(subscribed);
    const plan = { team_id: 't1', plan: 'pro' };
    atStripe = [{ id: 'sub_1', status: 'unpaid', metadata: plan }];
    await signed({ id: 'evt_1', created: 10, type, data: { object } });
    expect(await store.getTeam('t1')).toMatchObject({ plan: 'free', ...subscribed });
    expect(await (await checkout({ plan: 'pro', teamId: 't1' })).json()).toMatchObject({ portal: true });
    expect(calls.map((c) => c.url)).toEqual(['https://api.stripe.com/v1/billing_portal/sessions']);

    // Stripe reports the payment, or the end of the subscription.
    atStripe = [{ id: 'sub_1', status: 'active', metadata: plan }];
    await signed({
      id: 'evt_2', created: 20, type: 'customer.subscription.updated',
      data: { object: { id: 'sub_1', customer: 'cus_1', status: 'active', metadata: { team_id: 't1', plan: 'pro' } } },
    });
    expect((await store.getTeam('t1'))?.plan).toBe('pro');
    await signed({ id: 'evt_3', created: 30, type: 'customer.subscription.deleted', data: { object: { id: 'sub_1', customer: 'cus_1', metadata: { team_id: 't1' } } } });
    expect((await store.getTeam('t1'))?.stripeSubscriptionId).toBeUndefined();
  });

  it('pins the API version and repeats the idempotency key only for the same request', async () => {
    vi.useFakeTimers({ now: new Date('2026-06-01T12:00:00Z') });
    try {
      const calls = stripe();
      await seedTeam();
      await checkout({ plan: 'pro', teamId: 't1' });
      await checkout({ plan: 'pro', teamId: 't1' });
      await checkout({ plan: 'pro', teamId: 't1', email: 'a@example.com' });
      const sent = calls.map((c) => c.init.headers as Record<string, string>);
      expect(sent[0]!['Stripe-Version']).toBe(STRIPE_API_VERSION);
      expect(sent[0]!['Idempotency-Key']).toMatch(/^[0-9a-f]{64}$/);
      expect(sent[1]!['Idempotency-Key']).toBe(sent[0]!['Idempotency-Key']);
      expect(sent[2]!['Idempotency-Key']).not.toBe(sent[0]!['Idempotency-Key']);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([null, {}, { plan: 'pro' }, { plan: 'pro', teamId: 5 }, { plan: 'free', teamId: 't1' }])(
    'answers 400 to %j',
    async (body) => {
      const res = await checkout(body);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toMatch(/^(plan must|teamId is)/);
    },
  );
});

describe.each([
  ['deleting the team', '/v1/teams/t1'],
  ['erasing its only member', '/v1/account'],
])('%s', (_what, path) => {
  const remove = (bindings: object = env) => app.request(path, { method: 'DELETE', headers }, bindings);

  it('cancels the subscription first', async () => {
    const calls = stripe();
    const { store } = await seedTeam(subscribed);
    expect((await remove()).status).toBe(200);
    expect(calls.map((c) => `${c.init.method ?? 'GET'} ${c.url}`)).toEqual([
      'GET https://api.stripe.com/v1/checkout/sessions?status=open&limit=100',
      'DELETE https://api.stripe.com/v1/subscriptions/sub_1',
    ]);
    expect(await store.getTeam('t1')).toBeNull();
  });

  it('cancels every subscription of the team that has not ended, and none of another installation', async () => {
    const calls = stripe();
    const { store } = await seedTeam(subscribed);
    const metadata = { team_id: 't1', installation: await store.getInstallationId() };
    atStripe = [
      { id: 'sub_1', status: 'active', metadata },
      { id: 'sub_2', status: 'active', metadata },
      { id: 'sub_late', status: 'past_due', metadata: { team_id: 't1' } },
      { id: 'sub_ended', status: 'canceled', metadata },
      { id: 'sub_elsewhere', status: 'active', metadata: { ...metadata, installation: 'other' } },
    ];
    expect((await remove()).status).toBe(200);
    expect(calls.filter((c) => c.init.method === 'DELETE').map((c) => c.url.split('/').at(-1)).sort()).toEqual(['sub_1', 'sub_2', 'sub_late']);
    expect(await store.getTeam('t1')).toBeNull();
  });

  it.each([500, 403])('changes nothing when Stripe answers %i to which subscriptions there are', async (status) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { store } = await seedTeam(subscribed);
    const cancelled: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      if (url.includes('/subscriptions/search')) return Response.json({}, { status });
      if (init.method === 'DELETE') cancelled.push(url);
      return Response.json({ data: [] });
    });
    const res = await remove();
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain('could not be cancelled');
    expect(cancelled).toEqual([]);
    expect(await store.getTeam('t1')).toMatchObject(subscribed);
  });

  it('does not need the search for a team that never paid', async () => {
    const { store } = await seedTeam();
    vi.stubGlobal('fetch', async (url: string) => Response.json({ data: [] }, { status: url.includes('/search') ? 500 : 200 }));
    expect((await remove()).status).toBe(200);
    expect(await store.getTeam('t1')).toBeNull();
  });

  it('closes the checkouts of the team that are still open, on every page of the list', async () => {
    const { store } = await seedTeam();
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      calls.push(`${init.method ?? 'GET'} ${url.replace('https://api.stripe.com/v1/checkout/sessions', '')}`);
      if (init.method) return Response.json({});
      return Response.json(
        url.includes('starting_after')
          ? { data: [{ id: 'cs_3', client_reference_id: 't1' }], has_more: false }
          : { data: [{ id: 'cs_1', client_reference_id: 't1' }, { id: 'cs_2', client_reference_id: 'other' }], has_more: true },
      );
    });
    expect((await remove()).status).toBe(200);
    // The two are closed at the same time, in any order.
    expect([...calls.slice(0, 2), ...calls.slice(2).sort()]).toEqual(['GET ?status=open&limit=100', 'GET ?status=open&limit=100&starting_after=cs_2', 'POST /cs_1/expire', 'POST /cs_3/expire']);
    expect(await store.getTeam('t1')).toBeNull();
  });

  it('cancels a subscription that was paid while the images were being deleted', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const calls = stripe();
    const { store, owner } = await seedTeam();
    await store.createProject({ id: 'p1', teamId: 't1', name: 'shop', createdAt: at });
    await store.createRun(makeRun('r', { projectId: 'p1' }), owner);
    const bucket = new MemoryBucket();
    await bucket.put(`${owner}/r/x.png`, new ArrayBuffer(1));
    const list = bucket.list.bind(bucket);
    vi.spyOn(bucket, 'list').mockImplementation(async (options) => {
      const metadata = { team_id: 't1', plan: 'pro', installation: await store.getInstallationId() };
      atStripe = [{ id: 'sub_9', status: 'active', metadata }];
      await signed({
        id: 'evt_9', created: 10, type: 'checkout.session.completed',
        data: { object: { subscription: 'sub_9', customer: 'cus_9', payment_status: 'paid', metadata } },
      });
      return list(options);
    });
    expect((await remove({ ...env, SCREENSHOTS: bucket })).status).toBe(200);
    expect(calls.map((c) => c.url)).toContain('https://api.stripe.com/v1/subscriptions/sub_9');
  });

  it('is not stopped by images that cannot be deleted: the account stays as it was, and the images of a team go later', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const calls = stripe();
    const { store, owner } = await seedTeam(subscribed);
    await store.createProject({ id: 'p1', teamId: 't1', name: 'shop', createdAt: at });
    await store.createRun(makeRun('r', { projectId: 'p1' }), owner);
    const bucket = new MemoryBucket();
    await bucket.put(`${owner}/r/x.png`, new ArrayBuffer(1));
    vi.spyOn(bucket, 'delete').mockRejectedValueOnce(new Error('R2 down'));
    const res = await remove({ ...env, SCREENSHOTS: bucket });
    if (path === '/v1/account') {
      expect(res.status).toBe(503);
      expect(((await res.json()) as { error: string }).error).toContain('nothing else was');
      expect(calls).toEqual([]);
      expect(await store.getTeam('t1')).toMatchObject({ stripeSubscriptionId: 'sub_1' });
      expect((await remove({ ...env, SCREENSHOTS: bucket })).status).toBe(200);
    } else {
      expect([res.status, bucket.images.size]).toEqual([200, 1]);
      await deleteHiddenRuns({ SCREENSHOTS: bucket } as never, store);
    }
    expect([calls.map((c) => c.init.method ?? 'GET'), bucket.images.size, await store.getTeam('t1')]).toEqual([['GET', 'DELETE'], 0, null]);
  });

  it.each<[string, (url: string) => Response | undefined, RegExp]>([
    ['does not show the subscription', (url) => (url.endsWith('/sub_1') ? Response.json({}, { status: 404 }) : undefined), /key it was paid with/],
    ['is down', () => Response.json({}, { status: 500 }), /Try again later/],
    ['does not let this key search', (url) => (url.includes('/search') ? Response.json({}, { status: 403 }) : undefined), /STRIPE_SECRET_KEY/],
  ])('deletes no image when Stripe %s', async (_what, answer, expected) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { store, owner } = await seedTeam(subscribed);
    const deleted: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const own = answer(url);
      if (own) return own;
      if (init.method === 'DELETE') deleted.push(url);
      return answerFromStripe(url, init, atStripe) ?? Response.json({ data: [] });
    });
    const bucket = new MemoryBucket();
    await bucket.put(`${owner}/r/x.png`, new ArrayBuffer(1));
    const res = await remove({ ...env, SCREENSHOTS: bucket });
    expect(res.status).toBe(409);
    const { error } = (await res.json()) as { error: string };
    expect(error).toMatch(expected);
    expect(error).not.toContain('deleted already');
    expect([bucket.images.size, deleted]).toEqual([1, []]);
    expect(await store.accountWritesClosed(owner)).toBe(false);
  });

  it('says that Stripe failed, and for an account that its images are gone', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    stripe(500);
    await seedTeam(subscribed);
    const { error } = (await (await remove()).json()) as { error: string };
    expect(error).toMatch(path === '/v1/account' ? /could not be cancelled.*Its screenshots are deleted already.*Try again/ : /could not be cancelled, so the team still exists\. Try again/);
  });

  it('goes on when a checkout was never paid and has expired, which Stripe does not cancel', async () => {
    const { store } = await seedTeam(subscribed);
    const metadata = { team_id: 't1', installation: await store.getInstallationId() };
    atStripe.push({ id: 'sub_2', status: 'incomplete_expired', metadata });
    const cancelled: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const read = answerFromStripe(url, init, atStripe);
      if (read) return read;
      if (init.method !== 'DELETE') return Response.json({ data: [] });
      const id = url.split('/').at(-1)!;
      if (atStripe.find((s) => s.id === id)?.status === 'incomplete_expired') return Response.json({ error: {} }, { status: 400 });
      cancelled.push(id);
      return Response.json({});
    });
    expect((await remove()).status).toBe(200);
    expect(cancelled).toEqual(['sub_1']);
    expect(await store.getTeam('t1')).toBeNull();
  });

  it('goes on when the subscription that the team is linked to has expired unpaid', async () => {
    const { store } = await seedTeam(subscribed);
    atStripe = [{ id: 'sub_1', status: 'incomplete_expired' }]; // the search does not show it
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) =>
      answerFromStripe(url, init, atStripe) ?? (init.method === 'DELETE' ? Response.json({ error: {} }, { status: 400 }) : Response.json({ data: [] })));
    expect((await remove()).status).toBe(200);
    expect(await store.getTeam('t1')).toBeNull();
  });

  it.each([['canceled', 200], ['active', 409], ['not shown', 409]])('goes on after a 404 only when Stripe shows that it has ended: %s', async (status, expected) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { store } = await seedTeam(subscribed);
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (init.method === 'DELETE' || url.endsWith('/subscriptions/sub_1')) {
        return init.method === 'DELETE' || status === 'not shown' ? Response.json({ error: {} }, { status: 404 }) : Response.json({ id: 'sub_1', status });
      }
      return Response.json({ data: [] }); // a key of the other mode finds nothing
    });
    const res = await remove();
    expect(res.status).toBe(expected);
    if (expected === 200) return expect(await store.getTeam('t1')).toBeNull();
    const { error } = (await res.json()) as { error: string };
    if (status === 'active') expect(error).toMatch(/Try again later\. If that does not help, .*STRIPE_SECRET_KEY/);
    else expect(error).toMatch(/^The (team|account) still exists\. Stripe does not show the subscription of team "Acme" to the key set here\. Set the key it was paid with, delete the \1, then change the key back\.$/);
    expect(await store.getTeam('t1')).toMatchObject({ stripeSubscriptionId: 'sub_1' });
  });

  it.each([
    ['Stripe fails', env, 500],
    ['billing is not configured', {}, 200],
  ])('changes nothing when %s', async (_why, bindings, status) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    stripe(status);
    const { store, owner } = await seedTeam(subscribed);
    const res = await remove(bindings);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain('Acme');
    expect(await store.getTeam('t1')).not.toBeNull();
    expect(await store.getUser(owner)).not.toBeNull();
    expect(await store.accountWritesClosed(owner)).toBe(false);
  });
});

it('does not cancel anything for an erasure that is refused', async () => {
  const calls = stripe();
  const { store } = await seedTeam(subscribed);
  await store.createUser({ id: 'u2', plan: 'free', createdAt: at });
  await store.addMember({ teamId: 't1', userId: 'u2', role: 'member', createdAt: at });
  const res = await app.request('/v1/account', { method: 'DELETE', headers }, env);
  expect(await res.json()).toMatchObject({ erased: false, reason: 'sole-owner' });
  expect(calls).toEqual([]);
});

it.skipIf(!nodeSqliteAvailable)('opens the account again when the database fails during an erasure', async () => {
  const { db } = createNodeSqliteD1();
  await migrate(db);
  const store = new D1Store({ ...db, batch: async () => Promise.reject(new Error('D1_ERROR: internal error')) });
  await store.createUser({ id: 'u1', plan: 'free', createdAt: at });
  await expect(store.eraseAccount('u1')).rejects.toThrow('internal error');
  expect(await store.accountWritesClosed('u1')).toBe(false);
});
