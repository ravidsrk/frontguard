/** A checkout that is paid, and linked to its team, between the end of the old subscription and the deletion of the team. */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe as describeBase, expect, it, vi } from 'vitest';
import { hashKey } from '../src/auth/keys.js';
import { D1Store } from '../src/db/d1-store.js';
import worker, { app } from '../src/index.js';
import { InMemoryStore } from '../src/db/store.js';
import { setupApp } from './helpers/d1-app.js';
import { answerFromStripe, type FakeSubscription } from './helpers/stripe.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const describe = nodeSqliteAvailable ? describeBase : describeBase.skip;
let ctx: Awaited<ReturnType<typeof setupApp>>;
let env: Parameters<typeof worker.scheduled>[1];
let atStripe: FakeSubscription[];
let ended: string[];
let isStripeUp: boolean;

beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  ctx = await setupApp();
  await ctx.store.createApiKey({ keyHash: await hashKey('fg_ann'), userId: 'ann', name: 'k', createdAt: '2026-01-01T00:00:00Z' });
  await ctx.store.removeMember('t', 'bob');
  await ctx.store.updateTeam('t', { stripeCustomerId: 'cus_1', stripeSubscriptionId: 'sub_1' });
  env = { ...ctx.env, ENVIRONMENT: 'production', STRIPE_SECRET_KEY: 'sk_test_stubbed' } as never;
  [atStripe, ended, isStripeUp] = [[{ id: 'sub_1', status: 'active', metadata: { team_id: 't' } }], [], true];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (!isStripeUp) return new Response('', { status: 500 });
    if (init?.method === 'DELETE') {
      const id = url.split('/').at(-1)!;
      ended.push(id);
      atStripe = atStripe.map((s) => (s.id === id ? { ...s, status: 'canceled' } : s));
      return Response.json({ id });
    }
    return answerFromStripe(url, init, atStripe) ?? Response.json({ data: [] });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const remove = (path: string) => app.request(path, { method: 'DELETE', headers: { Authorization: 'Bearer fg_ann' } }, env);
const tick = async () => {
  const work: Promise<unknown>[] = [];
  await worker.scheduled({ cron: '', scheduledTime: Date.now() } as never, env, { waitUntil: (promise: Promise<unknown>) => void work.push(promise) } as never);
  await Promise.all(work);
};
/** Right before the rows go. */
const payMeanwhile = (then = () => {}) => {
  const batch = ctx.db.batch.bind(ctx.db);
  const { prepare } = ctx.db;
  let isDeletion = false;
  vi.spyOn(ctx.db, 'prepare').mockImplementation((query) => {
    if (query.includes('INSERT') && query.includes('INTO teams')) isDeletion = true;
    return prepare.call(ctx.db, query);
  });
  vi.spyOn(ctx.db, 'batch').mockImplementation(async (statements) => {
    if (isDeletion) {
      isDeletion = false;
      atStripe.push({ id: 'sub_2', status: 'active', metadata: { team_id: 't' } });
      ctx.raw.exec(`UPDATE teams SET stripe_subscription_id = 'sub_2', version = version + 1 WHERE id = 't'`);
      then();
    }
    return batch(statements);
  });
};

it.runIf(nodeSqliteAvailable)('stops asking for a subscription whose link the operator has cleared', async () => {
  payMeanwhile();
  const answer = globalThis.fetch;
  const asked: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    asked.push(url);
    return url.endsWith('/sub_2') ? new Response('{}', { status: 404 }) : answer(url, init);
  });
  await remove('/v1/teams/t');
  asked.length = 0;
  await tick();
  expect(asked.length).toBeGreaterThan(0);
  const [, sql] = /--command "(UPDATE teams SET [^"]+)"/.exec(readFileSync(new URL('../README.md', import.meta.url), 'utf8'))!;
  ctx.raw.exec(sql!.replace('sub_…', 'sub_2'));
  asked.length = 0;
  await tick();
  expect(asked).toEqual([]);
  expect(ctx.raw.prepare('SELECT id FROM teams').all()).toEqual([]);
});

describe.each([['team', '/v1/teams/t'], ['account', '/v1/account']])('deleting a paid %s', (_what, path) => {
  it('ends a subscription that was linked in the last moment', async () => {
    payMeanwhile();
    expect((await remove(path)).status).toBe(200);
    expect(ended).toEqual(['sub_1', 'sub_2']);
    await tick();
    expect(ctx.raw.prepare('SELECT id FROM teams').all()).toEqual([]);
  });

  it('tries again with the cron trigger when Stripe does not answer', async () => {
    payMeanwhile(() => (isStripeUp = false));
    expect((await remove(path)).status).toBe(200);
    expect(ended).toEqual(['sub_1']);
    await tick();
    isStripeUp = true;
    await tick();
    await tick();
    expect(ended).toEqual(['sub_1', 'sub_2']);
    expect(ctx.raw.prepare('SELECT id FROM teams').all()).toEqual([]);
  });

  it('does not forget it when the key is of the other mode', async () => {
    let isOtherMode = false;
    const answer = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) =>
      isOtherMode && url.includes('/subscriptions/') && !url.includes('search') ? new Response('{}', { status: 404 }) : answer(url, init));
    payMeanwhile(() => (isStripeUp = false));
    await remove(path);
    [isOtherMode, isStripeUp] = [true, true];
    await tick();
    isOtherMode = false;
    await tick();
    expect(ended).toEqual(['sub_1', 'sub_2']);
  });

  it('asks Stripe once when nothing happens meanwhile', async () => {
    await remove(path);
    await tick();
    expect(ended).toEqual(['sub_1']);
  });
});

it.runIf(nodeSqliteAvailable)('does not end the subscription of a new team with the same id', async () => {
  payMeanwhile(() => (isStripeUp = false));
  await remove('/v1/teams/t');
  isStripeUp = true;
  vi.restoreAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await ctx.store.createTeam({ id: 't', name: 'New', plan: 'pro', stripeSubscriptionId: 'sub_3', createdAt: '2026-02-01T00:00:00Z' }, 'ann');
  atStripe.push({ id: 'sub_3', status: 'active', metadata: { team_id: 't' } });
  // No event can find the deleted one.
  expect(await ctx.store.getTeamByStripeSubscriptionId('sub_2')).toBeNull();
  await tick();
  expect(ended).toEqual(['sub_1', 'sub_2']);
});

describeBase.each([['memory', async () => new InMemoryStore()], ...(nodeSqliteAvailable ? [['D1', async () => (await setupApp()).store] as const] : [])] as Array<[string, () => Promise<InMemoryStore | D1Store>]>)('the %s store', (_name, create) => {
  it('remembers what a deleted team was subscribed to until it has ended', async () => {
    const store = await create();
    await store.createUser({ id: 'kim', plan: 'free', createdAt: '2026-01-01T00:00:00Z' });
    await store.createTeam({ id: 'x', name: 'X', plan: 'pro', stripeSubscriptionId: 'sub_9', createdAt: '2026-01-01T00:00:00Z' }, 'kim');
    await store.deleteTeam('x');
    expect(await store.getTeamByStripeSubscriptionId('sub_9')).toBeNull();
    const [found] = await store.listSubscriptionsOfDeletedTeams(10);
    expect(found).toMatchObject({ subscriptionId: 'sub_9' });
    expect(await store.listEmptyDeletedTeams(10)).toEqual([]);
    await store.unlinkSubscription(found!.teamId, 'other');
    expect(await store.listEmptyDeletedTeams(10)).toEqual([]);
    await store.unlinkSubscription(found!.teamId, 'sub_9');
    expect(await store.listEmptyDeletedTeams(10)).toEqual([found!.teamId]);
  });
});
