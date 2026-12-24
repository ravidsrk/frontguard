/** Who used what of a team's pool, who hears when it runs low, and runs that were cut off. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getPlan } from '../src/billing/plans.js';
import { hashKey } from '../src/auth/keys.js';
import { evaluateSpendCap } from '../src/billing/spend-cap.js';
import { D1Store } from '../src/db/d1-store.js';
import { getMemoryStore, resetMemoryStore } from '../src/db/factory.js';
import { migrate } from '../src/db/migrate.js';
import { currentMonth, InMemoryStore, type Store } from '../src/db/store.js';
import { failStaleRuns } from '../src/run-pipeline.js';
import { app } from '../src/index.js';
import { makeRun, setupApp } from './helpers/d1-app.js';
import { createNodeSqliteD1, nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const month = currentMonth();
const at = '2026-01-01T00:00:00Z';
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

afterEach(() => vi.restoreAllMocks());

describe.each(stores)('%s store', (_kind, create) => {
  async function proTeam(emails: Record<string, string | undefined>) {
    const store = await create();
    for (const [id, email] of Object.entries(emails)) await store.createUser({ id, email, plan: 'pro', createdAt: at });
    await store.createTeam({ id: 't', name: 'Acme', plan: 'pro', createdAt: at }, 'owner');
    await store.addMember({ teamId: 't', userId: 'member', role: 'member', createdAt: at });
    return store;
  }

  it("shows each member's share of a paid team's pool", async () => {
    const store = await proTeam({ owner: undefined, member: undefined });
    await store.incrementUsage('member', month, 9, 90); // personal runs are not the team's
    await store.addTeamMemberUsage('t', 'member', month, 1, 4);
    await store.addTeamMemberUsage('t', 'member', month, 1, 6);
    await store.addTeamMemberUsage('t', 'member', month, -1, -4);
    await store.addTeamMemberUsage('t', 'owner', month, -1, -4);
    const share = async () =>
      Object.fromEntries((await store.getTeamUsage('t', month)).perMember.map((m) => [m.userId, [m.runsCount, m.screenshotsCount]]));
    expect(await share()).toEqual({ owner: [0, 0], member: [1, 6] });
    // A free team has no pool.
    await store.applyStripeEvent('t', { type: 'x', plan: 'free', cancel: true });
    expect(await share()).toEqual({ owner: [0, 0], member: [9, 90] });
  });

  it('warns the owners of a team once per level, whoever submits', async () => {
    const store = await proTeam({ owner: 'owner@acme.example', member: 'member@acme.example' });
    const sent: string[][] = [];
    const mail = (async (_url: string, init: RequestInit) => {
      sent.push((JSON.parse(String(init.body)) as { to: string[] }).to);
      return new Response('{}');
    }) as unknown as typeof fetch;
    const submit = async (id: string) =>
      (await evaluateSpendCap({ RESEND_API_KEY: 'k' }, store, (await store.getUser(id))!, getPlan('pro'), month, new Date(), mail, 't')).reason;
    await store.incrementTeamUsage('t', month, 400, 0);
    expect([await submit('member'), await submit('owner'), await submit('member')]).toEqual(['sent', 'unchanged', 'unchanged']);
    await store.incrementTeamUsage('t', month, 80, 0);
    expect([await submit('owner'), await submit('member')]).toEqual(['sent', 'unchanged']);
    expect(sent).toEqual([['owner@acme.example'], ['owner@acme.example']]);
  });

  it('writes to the submitter when no owner has an address, and waits when nobody has one', async () => {
    const store = await proTeam({ owner: undefined, member: undefined });
    await store.incrementTeamUsage('t', month, 400, 0);
    const mail = vi.fn(async () => new Response('{}'));
    const submit = (email?: string) =>
      evaluateSpendCap({ RESEND_API_KEY: 'k' }, store, { id: 'member', email, plan: 'pro', createdAt: at }, getPlan('pro'), month, new Date(), mail as never, 't');
    expect((await submit()).reason).toBe('no-email');
    expect((await submit('member@acme.example')).reason).toBe('sent');
    expect(mail).toHaveBeenCalledTimes(1);
  });
});

describe('GET /v1/usage', () => {
  beforeEach(() => resetMemoryStore());
  const get = async (path: string) => {
    const res = await app.request(path, { headers: { Authorization: 'Bearer usage-key' } });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  it('shows the pool that runs of the key count against', async () => {
    const store = getMemoryStore();
    expect((await get('/v1/usage')).body).toMatchObject({ plan: 'free', runs: 0 });
    const [userId] = [...(store as unknown as { users: Map<string, unknown> }).users.keys()];
    await store.createTeam({ id: 't', name: 'Acme', plan: 'pro', createdAt: at }, userId!);
    await store.updateUserPlan(userId!, 'pro');
    await store.incrementTeamUsage('t', month, 7, 21);
    const pool = { plan: 'pro', teamId: 't', runs: 7, screenshots: 21, limits: { runs: 500 } };
    expect((await get('/v1/usage')).body).toMatchObject(pool);
    expect((await get('/v1/usage?teamId=t')).body).toMatchObject(pool);
    expect((await get('/v1/usage?teamId=other')).status).toBe(403);
  });
});

describe.runIf(nodeSqliteAvailable)('what is shown as used after an upgrade', () => {
  it('is the pool of the paid team, not the runs its owner made before', async () => {
    const { store, env, visit } = await setupApp();
    await store.updateTeam('t', { plan: 'pro' });
    await store.updateUserPlan('ann', 'pro');
    await store.incrementUsage('ann', month, 50, 200);
    await store.incrementTeamUsage('t', month, 3, 9);
    await store.createApiKey({ keyHash: await hashKey('fg_ann'), userId: 'ann', name: 'k', createdAt: at });
    const production = { ...env, ENVIRONMENT: 'production' };
    const billing = async (query = '') =>
      (await app.request(`/v1/billing/usage${query}`, { headers: { Authorization: 'Bearer fg_ann' } }, production)).json();
    const pool = { plan: 'pro', usage: { runs: 3, screenshots: 9 } };
    expect(await billing()).toMatchObject(pool);
    expect(await billing('?teamId=t')).toMatchObject(pool);
    expect(await (await visit('ann', '/dashboard')).text()).toContain('<strong>3 of 500</strong> runs, Pro');

    // The members of a free team each have their own.
    await store.updateTeam('t', { plan: 'free' });
    await store.updateUserPlan('ann', 'free');
    const own = { plan: 'free', usage: { runs: 50, screenshots: 200 } };
    expect(await billing()).toMatchObject(own);
    expect(await billing('?teamId=t')).toMatchObject(own);
  });
});

describe.runIf(nodeSqliteAvailable)('on the real database', () => {
  it('counts a run for the member who submitted it, and gives it back when it is cut off', async () => {
    const { store, env, raw } = await setupApp();
    const job = { teamId: 't', month, screenshots: 3, aiCalls: 0, allowAi: true };
    await store.incrementTeamUsage('t', month, 1, 3);
    await store.addTeamMemberUsage('t', 'bob', month, 1, 3);
    await store.createRun(makeRun('r'), 'bob', job);
    expect(await failStaleRuns(env)).toBe(1);
    expect(raw.prepare('SELECT runs_count, screenshots_count FROM team_member_usage').get()).toEqual({ runs_count: 0, screenshots_count: 0 });
    expect(await store.getTeamUsage('t', month)).toMatchObject({ runsCount: 0, screenshotsCount: 0 });
  });

  it('cleans up the other cut off runs when the team of one was deleted, or one fails', async () => {
    const { store, env } = await setupApp();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const job = { month, screenshots: 1, aiCalls: 0, allowAi: true };
    await store.incrementUsage('ann', month, 1, 1);
    await store.createRun(makeRun('a', { createdAt: '2026-05-01T00:00:00.000Z' }), 'ann', { ...job, teamId: 'gone' });
    await store.createRun(makeRun('b', { createdAt: '2026-05-02T00:00:00.000Z' }), 'ann', job);
    expect(await failStaleRuns(env)).toBe(2);
    expect(log).not.toHaveBeenCalled();
    expect((await store.getUsage('ann', month)).runsCount).toBe(0);

    await store.createRun(makeRun('c', { createdAt: '2026-05-01T00:00:00.000Z' }), 'ann', job);
    await store.createRun(makeRun('d', { createdAt: '2026-05-02T00:00:00.000Z' }), 'ann', job);
    vi.spyOn(D1Store.prototype, 'incrementUsage').mockRejectedValueOnce(new Error('D1 down'));
    expect(await failStaleRuns(env)).toBe(2);
    expect((await store.listBackgroundFailures()).map((f) => f.sourceId).sort()).toEqual(['a', 'b', 'c', 'd']);
  });
});
