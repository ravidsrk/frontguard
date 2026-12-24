/** Something is deleted while a run in it is still taking screenshots: no image stays behind. */
import { afterEach, beforeEach, describe as describeBase, expect, it, vi } from 'vitest';
import { hashKey } from '../src/auth/keys.js';
import { D1Store } from '../src/db/d1-store.js';
import { app } from '../src/index.js';
import { executeRun } from '../src/run-pipeline.js';
import { image, makeRun, result, sandboxAnswer, setupApp } from './helpers/d1-app.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const executeInSandbox = vi.hoisted(() => vi.fn());
vi.mock('../src/daytona-runner.js', async (original) => ({ ...(await original<object>()), executeInSandbox }));

const describe = nodeSqliteAvailable ? describeBase : describeBase.skip;
let ctx: Awaited<ReturnType<typeof setupApp>>;
beforeEach(async () => {
  ctx = await setupApp();
  await ctx.store.removeMember('t', 'bob');
  await ctx.store.createApiKey({ keyHash: await hashKey('fg_ann'), userId: 'ann', name: 'k', createdAt: '2026-01-01T00:00:00Z' });
  await ctx.store.createRun(makeRun('r', { projectId: 'p' }), 'ann');
});
afterEach(() => void vi.restoreAllMocks());

const remove = async (path: string) => {
  const res = await app.request(path, { method: 'DELETE', headers: { Authorization: 'Bearer fg_ann' } }, { ...ctx.env, ENVIRONMENT: 'production' } as never);
  expect(res.status).toBe(200);
};

const PATHS = [
  ['run', '/v1/runs/r', 'deleteRun'],
  ['project', '/v1/teams/t/projects/p', 'deleteProject'],
  ['team', '/v1/teams/t', 'deleteTeam'],
  ['account', '/v1/account', 'closeAccountWrites'],
] as const;

describe.each(PATHS)('a run whose %s is deleted', (_what, path, method) => {
  it('stores no image once it is gone', async () => {
    let finish!: () => void;
    const started = new Promise<void>((sandboxStarted) => {
      executeInSandbox.mockImplementation(async () => {
        sandboxStarted();
        await new Promise<void>((done) => (finish = done));
        return sandboxAnswer([result('/', 'new')], [image('/', 'current', 1)]);
      });
    });
    const run = executeRun(ctx.env, 'r', ctx.store);
    await started;
    await remove(path);
    finish();
    await run;
    expect(await ctx.store.getRun('r')).toBeNull();
    expect([...ctx.bucket.images.keys()]).toEqual([]);
  });

  it('keeps no image that was stored during the deletion', async () => {
    const real = D1Store.prototype[method] as (...args: string[]) => Promise<never>;
    vi.spyOn(D1Store.prototype, method).mockImplementation(async function (this: D1Store, ...args: string[]) {
      await ctx.bucket.put('ann/r/late.png', new ArrayBuffer(1));
      return real.apply(this, args);
    } as never);
    await remove(path);
    expect([...ctx.bucket.images.keys()]).toEqual([]);
  });
});
