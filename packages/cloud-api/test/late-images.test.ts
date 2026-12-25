/**
 * Images that a Worker stored while what they belong to was being deleted. It deletes them itself, but it can end before that,
 * and nothing in the database points to them any more.
 */
import { afterEach, beforeEach, describe as describeBase, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { allocateDemoUserId } from '../src/auth/demo-user.js';
import { hashKey } from '../src/auth/keys.js';
import type { D1Store } from '../src/db/d1-store.js';
import { resetMemoryStore, getMemoryStore } from '../src/db/factory.js';
import type { Store } from '../src/db/store.js';
import worker, { app } from '../src/index.js';
import { casMemoryStore, resetCasMemoryStore } from '../src/storage/cas-memory.js';
import { makeRun, MemoryBucket, setupApp } from './helpers/d1-app.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const MINUTE = 60_000;
const PNG = new ArrayBuffer(8);
const at = '2026-01-01T00:00:00Z';
let store: Store;
let env: Record<string, unknown>;
let bucket: MemoryBucket;
const keys = () => [...bucket.images.keys()].sort();
const remove = (path: string) => app.request(path, { method: 'DELETE', headers: { Authorization: 'Bearer fg_leo' } }, env as never);
async function tick(minutes: number) {
  vi.setSystemTime(Date.now() + minutes * MINUTE);
  const work: Promise<unknown>[] = [];
  await worker.scheduled({ cron: '', scheduledTime: Date.now() }, env as never, { waitUntil: (promise) => void work.push(promise) });
  await Promise.all(work);
}

const describe = describeBase.each(nodeSqliteAvailable ? ['D1', 'memory'] : ['memory']);
describe('images of a Worker that ended (%s)', (kind) => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-05-10T12:00:00Z') });
    for (const method of ['log', 'warn', 'error'] as const) vi.spyOn(console, method).mockImplementation(() => {});
    vi.stubGlobal('fetch', async () => new Response('{}'));
    bucket = new MemoryBucket();
    resetCasMemoryStore();
    if (kind === 'D1') {
      const ctx = await setupApp();
      store = ctx.store;
      env = { ...ctx.env, ENVIRONMENT: 'production', SCREENSHOTS: bucket };
    } else {
      resetMemoryStore();
      store = getMemoryStore();
      env = { SCREENSHOTS: bucket };
      await store.createUser({ id: 'ann', plan: 'free', createdAt: at });
    }
    // Without a database the user is made from the key.
    const user = { id: 'leo', plan: 'free', createdAt: at };
    await store.createUser(user);
    await store.createApiKey({ keyHash: await hashKey('fg_leo'), userId: 'leo', name: 'k', createdAt: at });
    await store.createTeam({ id: 'x', name: 'X', plan: 'pro', createdAt: at }, 'ann');
    await store.addMember({ teamId: 'x', userId: 'leo', role: 'admin', createdAt: at });
    await store.createProject({ id: 'px', teamId: 'x', name: 'shop', createdAt: at });
    await store.createRun(makeRun('shared', { projectId: 'px', status: 'completed' }), 'leo');
    await store.createRun(makeRun('busy', { status: 'running' }), 'leo');
    for (const key of ['leo/shared/a.png', 'leo/busy/a.png', 'leonard/r/a.png']) await bucket.put(key, PNG);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('are deleted half an hour after the erasure of the account, but for those of its team', async () => {
    expect(await store.eraseAccount('leo', { deleteMany: (all) => bucket.delete([...all]), deletePrefix: async () => bucket.delete(['leo/busy/a.png']) })).toMatchObject({ erased: true });
    const kept = ['leo/shared/a.png', 'leonard/r/a.png'];
    expect(keys()).toEqual(kept);
    const late = ['cas/leo/abc', 'leo/busy/b.png', 'leo/shared/attachments/x'];
    for (const key of late) await bucket.put(key, PNG);
    await tick(20);
    expect(keys()).toEqual([...late, ...kept].sort());
    // Until the storage answers.
    vi.spyOn(bucket, 'delete').mockRejectedValueOnce(new Error('R2 down'));
    await tick(15);
    expect(keys()).toEqual([...late, ...kept].sort());
    await tick(15);
    expect(keys()).toEqual(kept);
    // Once is enough.
    const list = vi.spyOn(bucket, 'list');
    await tick(15);
    expect(list.mock.calls.filter(([options]) => options?.prefix === 'leo/')).toEqual([]);
  });

  it('is nothing to look for after an erasure that was refused', async () => {
    await store.updateMemberRole('x', 'leo', 'owner');
    await store.updateMemberRole('x', 'ann', 'member');
    expect(await store.eraseAccount('leo')).toMatchObject({ erased: false });
    expect(await store.listAccountsToSweep('2099-01-01T00:00:00Z', 10)).toEqual([]);
  });

  it('are deleted half an hour after their team, unless it exists again', async () => {
    await store.createTeam({ id: 'y', name: 'Y', plan: 'pro', createdAt: at }, 'ann');
    for (const id of ['x', 'y']) {
      await store.deleteTeam(id);
      await bucket.put(`cas/${id}/early`, PNG);
    }
    await tick(1);
    expect(keys().filter((key) => key.startsWith('cas/'))).toEqual([]);
    const late = ['cas/x/late', 'cas/xy/of-another-team', 'cas/y/late'];
    for (const key of late) await bucket.put(key, PNG);
    await store.createTeam({ id: 'y', name: 'Y', plan: 'pro', createdAt: at }, 'ann');
    await tick(20);
    expect(keys().filter((key) => key.startsWith('cas/'))).toEqual(late);
    await tick(15);
    expect(keys().filter((key) => key.startsWith('cas/'))).toEqual(late.slice(1));
    // Once is enough, and the id is free.
    expect(await store.listAccountsToSweep('2099-01-01T00:00:00Z', 10)).toEqual([]);
  });

  it.each(['bucket', 'memory'])('are deleted by the upload itself when its team or account went meanwhile (%s)', async (place) => {
    if (place === 'memory') env = { ...env, SCREENSHOTS: undefined };
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 9]);
    const hash = createHash('sha256').update(png).digest('hex');
    // The last call before the image is stored.
    const Kind = store.constructor as typeof D1Store;
    const during = (method: 'addTeamMemberUsage' | 'tryReserveScreenshots', act: () => Promise<unknown>) => {
      const reserve = Kind.prototype[method];
      vi.spyOn(Kind.prototype, method).mockImplementationOnce(async function (this: D1Store, ...args) {
        const reserved = await reserve.apply(this, args as never);
        await act();
        return reserved;
      });
    };
    const upload = (query = '') =>
      app.request(`/v1/cas/blobs/${hash}${query}`, { method: 'PUT', headers: { Authorization: 'Bearer fg_leo', 'Content-Type': 'image/png' }, body: png }, env as never);
    const left = () => [...keys(), ...casMemoryStore.keys()].filter((key) => key.startsWith('cas/'));
    const [{ userId: member }] = (await store.listMembers('x')).filter(({ role }) => role === 'admin');
    if (kind === 'memory') {
      // Without a database the user is made from the key.
      const res = await app.request('/v1/teams', { headers: { Authorization: 'Bearer fg_leo' } }, env as never);
      expect(res.status).toBe(200);
      const demo = await allocateDemoUserId(store, 'fg_leo');
      await store.addMember({ teamId: 'x', userId: demo, role: 'admin', createdAt: at });
    } else expect(member).toBe('leo');

    during('addTeamMemberUsage', () => store.deleteTeam('x'));
    const team = await upload('?teamId=x');
    expect([team.status, await team.json()]).toEqual([404, { error: 'The team was deleted' }]);
    expect(left()).toEqual([]);

    const me = kind === 'memory' ? await allocateDemoUserId(store, 'fg_leo') : 'leo';
    during('tryReserveScreenshots', () => store.closeAccountWrites(me));
    expect((await upload()).status).toBe(409);
    expect(left()).toEqual([]);
  });

  it.runIf(kind === 'D1')('are deleted with the run that somebody deleted while it was running', async () => {
    expect(await (await remove('/v1/runs/busy')).json()).toEqual({ deleted: true });
    expect(await (await remove('/v1/runs/busy')).json()).toEqual({ deleted: false });
    await bucket.put('leo/busy/b.png', PNG);
    await tick(15);
    // The Worker can still be at work.
    expect(keys()).toContain('leo/busy/b.png');
    await tick(15);
    await tick(15);
    expect(keys().filter((key) => key.startsWith('leo/busy/'))).toEqual([]);
    expect(await store.getStoredRun('busy')).toBeNull();
  });
});
