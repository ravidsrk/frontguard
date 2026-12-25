/**
 * A person has the best plan of the teams they own. It changes together with what they own: when the database fails at
 * any point, both change or neither does, and the same request can be sent again (R-702).
 */
import { afterEach, describe as describeBase, expect, it, vi } from 'vitest';
import { hashKey } from '../src/auth/keys.js';
import type { D1Database, D1PreparedStatement } from '../src/db/d1-store.js';
import { getMemoryStore, resetMemoryStore } from '../src/db/factory.js';
import { InMemoryStore, type Store } from '../src/db/store.js';
import { app } from '../src/index.js';
import { setupApp } from './helpers/d1-app.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const at = '2026-01-01T00:00:00Z';
const describe = nodeSqliteAvailable ? describeBase : describeBase.skip;
afterEach(() => void vi.restoreAllMocks());

/** A database whose call with the number `fault.at` fails. */
function failing(db: D1Database, fault: { at: number; calls: number }): D1Database {
  const call = <T>(run: () => Promise<T>) => (++fault.calls === fault.at ? Promise.reject(new Error('D1 is down')) : run());
  const wrapped = new WeakMap<object, D1PreparedStatement>();
  const wrap = (stmt: D1PreparedStatement): D1PreparedStatement => {
    const mine = {
      bind: (...values: unknown[]) => wrap(stmt.bind(...values)),
      first: () => call(() => stmt.first()),
      all: () => call(() => stmt.all()),
      run: () => call(() => stmt.run()),
    } as D1PreparedStatement;
    wrapped.set(mine, stmt);
    return mine;
  };
  return {
    prepare: (query: string) => wrap(db.prepare(query)),
    batch: (all: D1PreparedStatement[]) => call(() => db.batch(all.map((stmt) => wrapped.get(stmt)!))),
  } as D1Database;
}

/** Ann and Bob own the Business team t, and Bob a Pro team as well. */
async function setup(bobOwns = true) {
  const ctx = await setupApp();
  if (bobOwns) await ctx.store.updateMemberRole('t', 'bob', 'owner');
  await ctx.store.createTeam({ id: 'pro', name: 'P', plan: 'pro', createdAt: at }, 'bob');
  await ctx.store.createApiKey({ keyHash: await hashKey('fg_ann'), userId: 'ann', name: 'k', createdAt: at });
  return ctx;
}
const WAYS: Array<[string, boolean, (send: (method: string, path: string, body?: object) => Promise<Response>) => Promise<Response>, string, string]> = [
  ['an owner becomes a member', true, (send) => send('PATCH', '/v1/teams/t/members/bob', { role: 'member' }), 'business', 'pro'],
  ['an owner is removed', true, (send) => send('DELETE', '/v1/teams/t/members/bob'), 'business', 'pro'],
  ['a member becomes an owner', false, (send) => send('PATCH', '/v1/teams/t/members/bob', { role: 'owner' }), 'pro', 'business'],
  ['the team is deleted', true, (send) => send('DELETE', '/v1/teams/t'), 'business', 'pro'],
];

describe.each(WAYS)('when %s', (_what, bobOwns, change, before, after) => {
  it('the plan changes with it or neither does, whichever call fails', async () => {
    for (const method of ['log', 'warn', 'error'] as const) vi.spyOn(console, method).mockImplementation(() => {});
    for (let failsAt = 0, calls = 1; failsAt <= calls; failsAt++) {
      const ctx = await setup(bobOwns);
      if (!bobOwns) ctx.raw.exec(`UPDATE users SET plan = 'pro' WHERE id = 'bob'`);
      const fault = { at: failsAt, calls: 0 };
      const env = { ...ctx.env, ENVIRONMENT: 'production', DB: failing(ctx.db, fault) };
      const headers = { Authorization: 'Bearer fg_ann', 'Content-Type': 'application/json' };
      const send = async (method: string, path: string, body?: object) => app.request(path, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) }, env);
      const owns = async () => ((await ctx.store.getMember('t', 'bob'))?.role ?? 'none') === 'owner';
      const plan = async () => (await ctx.store.getUser('bob'))!.plan;
      await change(send);
      if (failsAt === 0) calls = fault.calls;
      const changed = (await owns()) !== bobOwns;
      expect(await plan(), `call ${failsAt}`).toBe(changed ? after : before);
      if (failsAt === 0) expect(changed).toBe(true);
      // Sent again, it is done.
      await change(send);
      expect(await owns()).toBe(!bobOwns);
      expect(await plan()).toBe(after);
      // Ann has nothing but this team.
      expect((await ctx.store.getUser('ann'))!.plan).toBe((await ctx.store.getTeam('t')) ? 'business' : 'free');
    }
  });
});

describeBase.each(nodeSqliteAvailable ? ['D1', 'memory'] : ['memory'])('the plan of an owner (%s)', (kind) => {
  async function store(): Promise<Store> {
    if (kind === 'D1') return (await setupApp()).store;
    resetMemoryStore();
    const memory = getMemoryStore() as InMemoryStore;
    for (const id of ['ann', 'bob']) await memory.createUser({ id, plan: 'business', createdAt: at });
    await memory.createTeam({ id: 't', name: 'Acme', plan: 'business', createdAt: at }, 'ann');
    await memory.addMember({ teamId: 't', userId: 'bob', role: 'member', createdAt: at });
    return memory;
  }
  const planOf = async (db: Store, id: string) => (await db.getUser(id))!.plan;

  it('stays when the last owner cannot go, and when somebody without a say in it changes', async () => {
    const db = await store();
    expect(await db.updateMemberRole('t', 'ann', 'member')).toBe(false);
    expect(await db.removeMember('t', 'ann')).toBe(false);
    expect(await planOf(db, 'ann')).toBe('business');
    expect(await db.updateMemberRole('t', 'bob', 'admin')).toBe(true);
    expect(await db.removeMember('t', 'bob')).toBe(true);
    expect(await planOf(db, 'bob')).toBe('business');
  });

  it('is the best one of what is left', async () => {
    const db = await store();
    for (const [id, plan] of [['a', 'pro'], ['b', 'business'], ['c', 'free']] as const) await db.createTeam({ id, name: id, plan, createdAt: at }, 'ann');
    expect(await db.deleteTeam('t')).toBe(true);
    expect(await planOf(db, 'ann')).toBe('business');
    await db.deleteTeam('b');
    expect(await planOf(db, 'ann')).toBe('pro');
    await db.deleteTeam('a');
    expect(await planOf(db, 'ann')).toBe('free');
  });
});
