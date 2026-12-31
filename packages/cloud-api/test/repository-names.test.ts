/** R-1153: a repository keeps its baselines when it gets another name or owner on GitHub. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { hashKey } from '../src/auth/keys.js';
import { D1Store } from '../src/db/d1-store.js';
import { migrate, rollbackLatest } from '../src/db/migrate.js';
import { InMemoryStore, type Store } from '../src/db/store.js';
import { app } from '../src/index.js';
import { runIdentity } from '../src/run-identity.js';
import { setupApp } from './helpers/d1-app.js';
import { createNodeSqliteD1, nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

vi.mock('../src/daytona-runner.js', async (original) => ({ ...(await original<object>()), executeInSandbox: vi.fn(async () => { throw new Error('No sandbox'); }) }));

describe.each(['memory', ...(nodeSqliteAvailable ? ['d1'] : [])])('the name of a repository (%s)', (kind) => {
  let store: Store;
  beforeEach(async () => {
    store = new InMemoryStore();
    if (kind === 'd1') {
      const { db } = createNodeSqliteD1();
      await migrate(db);
      store = new D1Store(db);
    }
    for (const id of ['ann', 'bob']) await store.createUser({ id, plan: 'free', createdAt: '2026-01-01T00:00:00Z' });
  });

  it('stays the one of its first run', async () => {
    expect(await store.nameOfRepository('ann', 1, 'o/r')).toBe('o/r');
    expect(await store.nameOfRepository('ann', 1, 'o/shop')).toBe('o/r');
    expect(await store.nameOfRepository('ann', 1, 'other/R')).toBe('o/r');
  });

  it('is not given to another repository that takes the old name', async () => {
    await store.nameOfRepository('ann', 1, 'o/r');
    expect(await store.nameOfRepository('ann', 2, 'o/r')).toBe('o/r#2');
    expect(await store.nameOfRepository('ann', 2, 'o/new')).toBe('o/r#2');
    expect(await store.nameOfRepository('bob', 2, 'o/r')).toBe('o/r');
  });
});

describe.skipIf(!nodeSqliteAvailable)('a run of a repository', () => {
  it('belongs to the same repository after a rename', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const ctx = await setupApp();
    await ctx.store.createUser({ id: 'cid', plan: 'free', createdAt: '2026-01-01T00:00:00Z' });
    await ctx.store.createApiKey({ keyHash: await hashKey('fg_cid'), userId: 'cid', name: 'k', createdAt: '2026-01-01T00:00:00Z' });
    const start = async (owner: string, repo: string, repositoryId?: number, projectId: string | undefined = `${owner}/${repo}`) => {
      const res = await app.request('/v1/run', {
        method: 'POST', headers: { Authorization: 'Bearer fg_cid', 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: 'https://preview.example.com', projectId, github: { owner, repo, repositoryId } }),
      }, ctx.env);
      expect(res.status).toBe(202);
      return runIdentity((await ctx.store.getRun(((await res.json()) as { id: string }).id))!);
    };
    expect(await start('o', 'r', 7)).toBe('o/r');
    expect(await start('o', 'shop', 7)).toBe('o/r');
    expect(await start('new-owner', 'Shop', 7)).toBe('o/r');
    expect(await start('o', 'r', 8)).toBe('o/r#8');
    expect(await start('o', 'shop')).toBe('o/shop');
  });

  it('is known again after a rollback, as is the name that Stripe has', async () => {
    const { db } = createNodeSqliteD1();
    await migrate(db);
    const store = new D1Store(db);
    await store.createUser({ id: 'ann', plan: 'free', createdAt: '2026-01-01T00:00:00Z' });
    await store.nameOfRepository('ann', 1, 'o/r');
    const id = await store.getInstallationId();
    await rollbackLatest(db);
    await migrate(db);
    expect([await store.nameOfRepository('ann', 1, 'o/shop'), await store.getInstallationId()]).toEqual(['o/r', id]);
  });
});
