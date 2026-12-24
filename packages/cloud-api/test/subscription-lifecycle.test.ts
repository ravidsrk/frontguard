/** One subscription per team, from checkout to deletion (C-10, C-25, C-49, C-50). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { allocateDemoUserId } from '../src/auth/demo-user.js';
import { interpretStripeEvent, STRIPE_API_VERSION, type BillingEvent } from '../src/billing/stripe.js';
import { D1Store } from '../src/db/d1-store.js';
import { getMemoryStore, resetMemoryStore } from '../src/db/factory.js';
import { migrate } from '../src/db/migrate.js';
import { InMemoryStore, type Store } from '../src/db/store.js';
import { app } from '../src/index.js';
import { makeRun, MemoryBucket } from './helpers/d1-app.js';
import { createNodeSqliteD1, nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const env = { STRIPE_SECRET_KEY: 'sk_test', STRIPE_WEBHOOK_SECRET: 'whsec', STRIPE_PRICE_PRO: 'price_pro' };
const headers = { Authorization: 'Bearer owner', 'Content-Type': 'application/json' };
const at = '2026-01-01T00:00:00Z';
type Call = { url: string; init: RequestInit };

function stripe(status = 200) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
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
  return { store, owner };
}
const subscribed = { stripeSubscriptionId: 'sub_1', stripeCustomerId: 'cus_1' };
const checkout = (body: unknown) =>
  app.request('/v1/billing/checkout', { method: 'POST', headers, body: JSON.stringify(body) }, env);

beforeEach(() => resetMemoryStore());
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
    const checkout: BillingEvent = { type: 'checkout.session.completed', created: 20, plan: 'pro', subscriptionId: 'sub_1' };
    // Stripe counts in seconds and can send either of these first.
    expect(await store.applyStripeEvent('t', updated)).toBe('applied');
    expect(await store.applyStripeEvent('t', checkout)).toBe('applied');
    expect(await store.applyStripeEvent('t', updated)).toBe('applied');
    expect(await store.applyStripeEvent('t', { type: 'customer.subscription.deleted', created: 20, plan: 'free', cancel: true, subscriptionId: 'sub_1' })).toBe('applied');
    expect(await store.applyStripeEvent('t', updated)).toBe('stale');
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

describe('checkout', () => {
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
    await signed({ id: 'evt_1', created: 10, type, data: { object } });
    expect(await store.getTeam('t1')).toMatchObject({ plan: 'free', ...subscribed });
    expect(await (await checkout({ plan: 'pro', teamId: 't1' })).json()).toMatchObject({ portal: true });
    expect(calls.map((c) => c.url)).toEqual(['https://api.stripe.com/v1/billing_portal/sessions']);

    // Stripe reports the payment, or the end of the subscription.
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
    expect(calls.map((c) => [c.init.method, c.url])).toEqual([['DELETE', 'https://api.stripe.com/v1/subscriptions/sub_1']]);
    expect(await store.getTeam('t1')).toBeNull();
  });

  it('keeps the subscription when the images cannot be deleted', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const calls = stripe();
    const { store, owner } = await seedTeam(subscribed);
    await store.createProject({ id: 'p1', teamId: 't1', name: 'shop', createdAt: at });
    await store.createRun(makeRun('r', { projectId: 'p1' }), owner);
    const bucket = new MemoryBucket();
    await bucket.put(`${owner}/r/x.png`, new ArrayBuffer(1));
    vi.spyOn(bucket, 'delete').mockRejectedValueOnce(new Error('R2 down'));
    const res = await remove({ ...env, SCREENSHOTS: bucket });
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toContain('nothing else was');
    expect(calls).toEqual([]);
    expect(await store.getTeam('t1')).toMatchObject({ stripeSubscriptionId: 'sub_1' });
    expect((await remove({ ...env, SCREENSHOTS: bucket })).status).toBe(200);
    expect([calls.length, bucket.images.size, await store.getTeam('t1')]).toEqual([1, 0, null]);
  });

  it('says that the images are gone when Stripe fails after they were deleted', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    stripe(500);
    await seedTeam(subscribed);
    const { error } = (await (await remove()).json()) as { error: string };
    expect(error).toMatch(/could not be cancelled.*Its screenshots are deleted already.*Try again/);
  });

  it('goes on when Stripe no longer has the subscription', async () => {
    stripe(404);
    const { store } = await seedTeam(subscribed);
    expect((await remove()).status).toBe(200);
    expect(await store.getTeam('t1')).toBeNull();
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
