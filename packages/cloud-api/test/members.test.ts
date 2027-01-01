/** Invitations, roles, keys and malformed bodies (C-23, C-25, C-36, C-40, C-42). */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { allocateDemoUserId } from '../src/auth/demo-user.js';
import { D1Store } from '../src/db/d1-store.js';
import { getMemoryStore, resetMemoryStore } from '../src/db/factory.js';
import { migrate } from '../src/db/migrate.js';
import { InMemoryStore, type Store } from '../src/db/store.js';
import type { TeamRole } from '../src/db/teams.js';
import { app } from '../src/index.js';
import { MAX_PROJECTS_PER_TEAM } from '../src/limits.js';
import { createNodeSqliteD1, nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const at = '2026-01-01T00:00:00.000Z';
const later = '2099-01-01T00:00:00.000Z';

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

async function fill(store: Store, members: Record<string, TeamRole>) {
  for (const id of [...Object.keys(members), 'guest']) await store.createUser({ id, plan: 'free', createdAt: at });
  await store.createTeam({ id: 't', name: 'T', plan: 'pro', createdAt: at }, 'owner');
  for (const [userId, role] of Object.entries(members)) {
    if (userId !== 'owner') await store.addMember({ teamId: 't', userId, role, createdAt: at });
  }
}
const invite = (store: Store, token: string, role: TeamRole) =>
  store.createInvitation({ id: token, teamId: 't', email: 'g@example.com', role, token, createdAt: at, expiresAt: later });

describe.each(stores)('%s store', (_kind, create) => {
  it('joins and uses up the invitation together, or does neither', async () => {
    const store = await create();
    await fill(store, { owner: 'owner', two: 'member' });
    await invite(store, 'a', 'member');
    expect(await store.acceptInvitation('a', at, { userId: 'guest', memberLimit: 2 })).toBeNull();
    expect(await store.getMember('t', 'guest')).toBeNull();
    expect((await store.getInvitationByToken('a'))?.acceptedAt).toBeUndefined();

    expect(await store.acceptInvitation('a', at, { userId: 'guest', memberLimit: 3 })).toMatchObject({ acceptedAt: at });
    expect(await store.getMember('t', 'guest')).toMatchObject({ role: 'member' });
    expect(await store.acceptInvitation('a', at, { userId: 'two', memberLimit: null })).toBeNull();

    // A full team can still change the role of someone who is in it, upwards only.
    await invite(store, 'b', 'admin');
    await store.acceptInvitation('b', at, { userId: 'guest', memberLimit: 3 });
    await invite(store, 'c', 'viewer');
    expect(await store.acceptInvitation('c', at, { userId: 'guest', memberLimit: 3 })).not.toBeNull();
    expect((await store.getMember('t', 'guest'))?.role).toBe('admin');
  });

  it('always keeps an owner', async () => {
    const store = await create();
    await fill(store, { owner: 'owner', two: 'owner' });
    expect(await store.updateMemberRole('t', 'two', 'admin')).toBe(true);
    expect(await store.updateMemberRole('t', 'owner', 'member')).toBe(false);
    expect(await store.removeMember('t', 'owner')).toBe(false);
    expect((await store.getMember('t', 'owner'))?.role).toBe('owner');
  });

  it('adds up the usage of a team', async () => {
    const store = await create();
    await fill(store, { owner: 'owner', two: 'member' });
    await store.addTeamMemberUsage('t', 'two', '2026-01', 3, 9);
    await store.addTeamMemberUsage('t', 'two', '2026-02', 5, 5);
    const usage = await store.getTeamUsage('t', '2026-01');
    expect(usage.memberCount).toBe(2);
    expect(usage.perMember).toEqual(
      expect.arrayContaining([
        { userId: 'owner', runsCount: 0, screenshotsCount: 0 },
        { userId: 'two', runsCount: 3, screenshotsCount: 9 },
      ]),
    );
  });
});

describe('routes', () => {
  beforeEach(() => resetMemoryStore());
  const call = (method: string, path: string, body?: string, token = 'owner') =>
    app.request(path, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body });

  async function team(members: Record<string, TeamRole>, plan = 'pro') {
    const store = getMemoryStore();
    const ids: Record<string, string> = {};
    for (const token of ['owner', ...Object.keys(members)]) {
      ids[token] = await allocateDemoUserId(store, token);
      await store.createUser({ id: ids[token], plan: token === 'owner' ? plan : 'free', email: `${token}@example.com`, createdAt: at });
    }
    await store.createTeam({ id: 't', name: 'T', plan, createdAt: at }, ids.owner!);
    for (const [token, role] of Object.entries(members)) {
      await store.addMember({ teamId: 't', userId: ids[token]!, role, createdAt: at });
    }
    return { store, ids };
  }

  it('lets everyone leave, except the last owner', async () => {
    const { store, ids } = await team({ m: 'member', v: 'viewer', a: 'admin' });
    const remove = (who: string, by: string) => call('DELETE', `/v1/teams/t/members/${ids[who]}`, undefined, by);
    expect((await remove('v', 'm')).status).toBe(403);
    for (const who of ['m', 'v', 'a']) {
      expect(await (await remove(who, who)).json(), who).toEqual({ removed: true, monitorsStopped: 0 });
    }
    expect((await remove('owner', 'owner')).status).toBe(409);
    expect((await remove('owner', 'm')).status).toBe(404);
    expect((await store.listMembers('t')).map((m) => m.role)).toEqual(['owner']);
  });

  it('lets an owner promote, demote and remove another owner, with their plan', async () => {
    const { store, ids } = await team({ bob: 'admin' });
    const role = (value: string) => call('PATCH', `/v1/teams/t/members/${ids.bob}`, JSON.stringify({ role: value }));
    expect((await role('owner')).status).toBe(200);
    expect((await store.getUser(ids.bob!))?.plan).toBe('pro');
    expect((await role('member')).status).toBe(200);
    expect((await store.getUser(ids.bob!))?.plan).toBe('free');
    await role('owner');
    expect(await (await call('DELETE', `/v1/teams/t/members/${ids.bob}`)).json()).toEqual({ removed: true, monitorsStopped: 0 });
    expect((await store.getUser(ids.bob!))?.plan).toBe('free');
  });

  it('still keeps admins away from owners and other admins', async () => {
    const { ids } = await team({ bob: 'admin', eve: 'admin' });
    for (const target of [ids.owner, ids.eve]) {
      expect((await call('PATCH', `/v1/teams/t/members/${target}`, '{"role":"viewer"}', 'bob')).status).toBe(403);
      expect((await call('DELETE', `/v1/teams/t/members/${target}`, undefined, 'bob')).status).toBe(403);
    }
  });

  it('checks the member limit again when an invitation is accepted', async () => {
    const { store, ids } = await team({}, 'free');
    const guest = await allocateDemoUserId(store, 'guest');
    await store.createUser({ id: guest, plan: 'free', email: 'guest@example.com', createdAt: at });
    await store.createInvitation({ id: 'i', teamId: 't', email: 'guest@example.com', role: 'member', token: 'tok', createdAt: at, expiresAt: later });
    const accept = () => call('POST', '/v1/teams/invitations/accept', '{"token":"tok"}', 'guest');
    const refused = await accept();
    expect(refused.status).toBe(402);
    expect(await refused.json()).toMatchObject({ error: 'The Free plan has room for 1 member, and the team is full.' });
    expect((await store.getInvitationByToken('tok'))?.acceptedAt).toBeUndefined();
    await store.updateTeam('t', { plan: 'pro' });
    expect(await (await accept()).json()).toEqual({ joined: true, teamId: 't', role: 'member' });
    expect(ids.owner).toBeDefined();
  });

  it('limits the projects of a team', async () => {
    const { store } = await team({});
    vi.spyOn(store, 'listProjects').mockResolvedValue(Array(MAX_PROJECTS_PER_TEAM).fill({}));
    expect((await call('POST', '/v1/teams/t/projects', '{"name":"one more"}')).status).toBe(409);
    vi.restoreAllMocks();
  });

  it.each([
    ['/v1/keys', '{"name":123}'],
    ['/v1/keys', 'null'],
    ['/v1/keys', '{oops'],
    ['/v1/teams/invitations/accept', 'null'],
    ['/v1/teams/invitations/accept', '{"token":5}'],
    ['/v1/integrations/vercel/install', 'null'],
    ['/v1/integrations/vercel/install', '{"configurationId":{}}'],
  ])('answers 400 to POST %s with %s', async (path, body) => {
    const res = await call('POST', path, body);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toEqual(expect.any(String));
  });

  it('creates a key without a body, and revokes it only by its whole id', async () => {
    const created = (await (await call('POST', '/v1/keys')).json()) as { id: string; name: string };
    expect(created.name).toBe('API key');
    for (const id of ['', created.id.slice(0, 1), created.id.slice(0, 11), `${created.id}0`]) {
      expect((await call('DELETE', `/v1/keys/${id}`)).status).toBe(404);
    }
    expect(await (await call('DELETE', `/v1/keys/${created.id}`)).json()).toEqual({ deleted: true });
  });
});
