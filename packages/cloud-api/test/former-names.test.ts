/** Erasing an account also finds the addresses and logins that the person had before. */
import { beforeEach, describe, expect, it } from 'vitest';
import { D1Store } from '../src/db/d1-store.js';
import { migrate, rollbackLatest } from '../src/db/migrate.js';
import { InMemoryStore, type Store } from '../src/db/store.js';
import { makeMonitor } from './helpers/d1-app.js';
import { createNodeSqliteD1, nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const at = '2026-01-01T00:00:00Z';
const stores: Array<[string, () => Promise<Store>]> = [
  ['memory', async () => new InMemoryStore()],
  ...(nodeSqliteAvailable
    ? [['D1', async () => { const { db } = createNodeSqliteD1(); await migrate(db); return new D1Store(db); }] as [string, () => Promise<Store>]]
    : []),
];

describe.each(stores)('erasing somebody whose address and login changed (%s)', (_name, create) => {
  let store: Store;
  const invite = (id: string, to: { email?: string; githubLogin?: string }) =>
    store.createInvitation({ id, teamId: 't', role: 'member', token: `token-${id}`, createdAt: at, expiresAt: '2099-01-01T00:00:00Z', ...to } as never);
  const note = (id: string, target: string) => store.recordActivity({ id, teamId: 't', userId: 'ann', action: 'member.invited', target, createdAt: at } as never);

  beforeEach(async () => {
    store = await create();
    await store.createUser({ id: 'ann', githubId: '1', email: 'ann@x.test', githubLogin: 'ann', plan: 'business', createdAt: at });
    await store.createUser({ id: 'zoe', githubId: '2', email: 'Zoe@Old.test', githubLogin: 'zoe-old', plan: 'business', createdAt: at });
    await store.createTeam({ id: 't', name: 'T', plan: 'business', createdAt: at }, 'ann');
    await store.addMember({ teamId: 't', userId: 'zoe', role: 'member', createdAt: at });
    await store.createProject({ id: 'p', teamId: 't', name: 'P', createdAt: at });
    await invite('1', { email: 'zoe@old.test' });
    await invite('2', { githubLogin: 'Zoe-Old' });
    await invite('3', { email: 'zoe@new.test' });
    await invite('4', { email: 'other@x.test' });
    for (const [i, target] of ['zoe@old.test', 'zoe-old', 'zoe@new.test', 'other@x.test'].entries()) await note(`n${i}`, target);
    await store.createMonitor(makeMonitor({ userId: 'zoe', projectId: 'p', alerts: { email: ['zoe@OLD.test', 'team@x.test'] } }));
  });
  const left = async () => ({
    invitations: (await store.listInvitations('t')).map((i) => i.email ?? i.githubLogin).sort(),
    targets: (await store.listActivity('t', 50)).filter(({ action }) => action === 'member.invited').map(({ target }) => target).sort(),
    alerts: (await store.getMonitor('m'))?.alerts?.email,
  });

  it('leaves nothing of the earlier ones, and nobody else loses anything', async () => {
    await store.updateUserIdentity('zoe', { email: 'zoe@middle.test' });
    await store.updateUserIdentity('zoe', { email: 'zoe@new.test', githubLogin: 'zoe-new' });
    expect(await store.eraseAccount('zoe')).toMatchObject({ erased: true });
    expect(await left()).toEqual({ invitations: ['other@x.test'], targets: ['[erased]', '[erased]', '[erased]', 'other@x.test'], alerts: ['team@x.test'] });
  });

  it('keeps what belongs to the person who has the earlier address and login now', async () => {
    await store.createUser({ id: 'kim', githubId: '3', email: 'kim@x.test', githubLogin: 'kim', plan: 'free', createdAt: at });
    await store.updateUserIdentity('kim', { email: 'zoe@old.test', githubLogin: 'zoe-old' });
    await store.updateUserIdentity('zoe', { email: 'zoe@new.test', githubLogin: 'zoe-new' });
    await store.eraseAccount('zoe');
    expect((await left()).invitations).toEqual(['Zoe-Old', 'other@x.test', 'zoe@old.test']);
    // Kim had them last.
    await store.eraseAccount('kim');
    expect((await left()).invitations).toEqual(['other@x.test']);
  });

  it('does not show the earlier ones', async () => {
    await store.updateUserIdentity('zoe', { email: 'zoe@new.test' });
    expect(JSON.stringify(await store.getUser('zoe'))).not.toMatch(/old\.test/i);
  });
});

it.runIf(nodeSqliteAvailable)('the column goes with a rollback', async () => {
  const { db, raw } = createNodeSqliteD1();
  await migrate(db);
  const has = () => (raw.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>).some(({ name }) => name === 'former_names');
  expect(has()).toBe(true);
  await rollbackLatest(db);
  expect(has()).toBe(false);
});
