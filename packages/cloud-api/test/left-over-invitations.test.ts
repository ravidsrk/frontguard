import { describe, expect, it } from 'vitest';
import { D1Store } from '../src/db/d1-store.js';
import { migrate } from '../src/db/migrate.js';
import { InMemoryStore, type Store, type TeamRole } from '../src/db/store.js';
import { findInvitation } from '../src/teams/accept-invitation.js';
import { createNodeSqliteD1, nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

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

// R-1399: an older invitation brought removed people back, and gave others their old role again.
describe.each(stores)('invitations left over, %s store', (_kind, create) => {
  async function team() {
    const store = await create();
    await store.createUser({ id: 'ann', email: 'ann@acme.test', plan: 'pro', createdAt: at });
    await store.createUser({ id: 'eve', email: 'Eve@acme.test', githubLogin: 'Eve-Codes', plan: 'free', createdAt: at });
    for (const id of ['t', 'other']) await store.createTeam({ id, name: id, plan: 'pro', createdAt: at }, 'ann');
    const invite = (token: string, to: { email?: string; githubLogin?: string }, teamId = 't', role: TeamRole = 'admin') =>
      store.createInvitation({ id: token, token, teamId, role, ...to, createdAt: at, expiresAt: '2999-01-01T00:00:00Z' });
    const open = async (id = 't') => (await store.listInvitations(id)).map((i) => i.token).sort();
    const join = (token: string) => store.acceptInvitation(token, at, { userId: 'eve', memberLimit: 10 });
    return { store, invite, open, join };
  }

  it('close when the person joins, and only those of the same person and team', async () => {
    const { invite, open, join } = await team();
    await invite('a', { email: 'eve@acme.test' });
    await invite('b', { email: 'EVE@acme.test' });
    await invite('c', { githubLogin: 'eve-codes' });
    await invite('bob', { email: 'bob@acme.test' });
    await invite('there', { email: 'eve@acme.test' }, 'other');
    expect((await join('b'))?.acceptedAt).toBe(at);
    expect([await open(), await open('other')]).toEqual([['bob'], ['there']]);
    expect(await join('a')).toBeNull();
  });

  // R-1411
  it('stay open with a higher role, and a closed one still tells a member that they are in', async () => {
    const { store, invite, open, join } = await team();
    await invite('viewer', { email: 'eve@acme.test' }, 't', 'viewer');
    await invite('again', { githubLogin: 'eve-codes' }, 't', 'viewer');
    await invite('admin', { email: 'eve@acme.test' });
    expect(await join('viewer')).not.toBeNull();
    expect(await open()).toEqual(['admin']);
    expect(await findInvitation(store, 'eve', 'again')).toMatchObject({ ok: false, isIn: { team: 't', role: 'viewer' } });
    expect(await join('admin')).not.toBeNull();
    expect((await store.getMember('t', 'eve'))?.role).toBe('admin');
  });

  it('stay when the person could not join', async () => {
    const { store, invite, open } = await team();
    await invite('a', { email: 'eve@acme.test' });
    await invite('b', { githubLogin: 'eve-codes' });
    expect(await store.acceptInvitation('a', at, { userId: 'eve', memberLimit: 1 })).toBeNull();
    expect(await open()).toEqual(['a', 'b']);
  });

  it('close when a member is removed or gets another role, and a new one works', async () => {
    const { store, invite, open, join } = await team();
    await store.addMember({ teamId: 't', userId: 'eve', role: 'admin', createdAt: at });
    await invite('a', { email: 'eve@acme.test' });
    expect(await store.updateMemberRole('t', 'eve', 'viewer')).toBe(true);
    expect(await open()).toEqual([]);
    await invite('b', { githubLogin: 'eve-codes' });
    expect(await store.removeMember('t', 'eve')).toBe(true);
    expect(await join('b')).toBeNull();
    await invite('c', { email: 'eve@acme.test' }, 't', 'member');
    expect(await join('c')).not.toBeNull();
    expect((await store.getMember('t', 'eve'))?.role).toBe('member');
  });

  it('stay when the last owner could not leave', async () => {
    const { store, invite, open } = await team();
    await invite('a', { email: 'ann@acme.test' });
    expect([await store.removeMember('t', 'ann'), await store.updateMemberRole('t', 'ann', 'viewer')]).toEqual([false, false]);
    expect(await open()).toEqual(['a']);
  });
});
