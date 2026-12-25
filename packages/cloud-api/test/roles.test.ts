/** What each role of a team may destroy. A right to run tests must not lead to the loss of what a reviewer decides about. */
import { beforeEach, describe as describeBase, expect, it } from 'vitest';
import { hashKey } from '../src/auth/keys.js';
import { app } from '../src/index.js';
import type { TeamRole } from '../src/db/teams.js';
import { makeRun, setupApp } from './helpers/d1-app.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const describe = nodeSqliteAvailable ? describeBase : describeBase.skip;
let ctx: Awaited<ReturnType<typeof setupApp>>;
beforeEach(async () => {
  ctx = await setupApp();
  for (const id of ['ann', 'bob']) {
    await ctx.store.createApiKey({ keyHash: await hashKey(`fg_${id}`), userId: id, name: 'k', createdAt: '2026-01-01T00:00:00Z' });
  }
});

const remove = async (user: string, path: string) => {
  const res = await app.request(path, { method: 'DELETE', headers: { Authorization: `Bearer fg_${user}` } }, { ...ctx.env, ENVIRONMENT: 'production' } as never);
  return { status: res.status, body: await res.json() };
};
const PROJECT = '/v1/teams/t/projects/p';

describe('deleting a project', () => {
  it.each(['viewer', 'member'] as TeamRole[])('is refused to a %s, and nothing is lost', async (role) => {
    await ctx.store.updateMemberRole('t', 'bob', role);
    // Who reviews baselines may take one back, but not remove the project with all of them.
    await ctx.store.setReviewer('t', 'bob', true);
    await ctx.store.createRun(makeRun('r', { projectId: 'p', status: 'completed' }), 'bob');
    expect((await remove('bob', PROJECT)).status).toBe(403);
    expect(await ctx.store.getProjectById('p')).not.toBeNull();
    expect(await ctx.store.getRun('r')).not.toBeNull();
    expect(await ctx.store.listActivity('t', 10)).toEqual([]);
  });

  it.each(['admin', 'owner'] as TeamRole[])('is allowed to an %s, and the team sees who did it', async (role) => {
    await ctx.store.updateMemberRole('t', 'bob', role);
    expect(await remove('bob', PROJECT)).toEqual({ status: 200, body: { deleted: true } });
    const activity = await ctx.store.listActivity('t', 10);
    expect(activity).toMatchObject([{ action: 'project.deleted', target: 'p', userId: 'bob' }]);
    expect(JSON.parse(activity[0]!.metadata!)).toEqual({ name: 'shop' });
    // Nothing happened the second time.
    expect((await remove('bob', PROJECT)).body).toEqual({ deleted: false });
    expect(await ctx.store.listActivity('t', 10)).toHaveLength(1);
  });

  it('is not recorded or done for the project of another team', async () => {
    await ctx.store.createTeam({ id: 't2', name: 'Bobs', plan: 'business', createdAt: '2026-01-01T00:00:00Z' }, 'bob');
    expect((await remove('bob', '/v1/teams/t2/projects/p')).body).toEqual({ deleted: false });
    expect(await ctx.store.getProjectById('p')).not.toBeNull();
    expect(await ctx.store.listActivity('t2', 10)).toEqual([]);
  });
});

describe('deleting a run of a project', () => {
  beforeEach(() => ctx.store.createRun(makeRun('r', { projectId: 'p', status: 'completed' }), 'bob'));

  it('is refused to the member who started it once its screenshots are baselines', async () => {
    await ctx.store.updateRun('r', { baselinesApproved: true });
    expect(await remove('bob', '/v1/runs/r')).toMatchObject({ status: 403, body: { error: expect.stringContaining('baselines') } });
    expect(await ctx.store.getRun('r')).not.toBeNull();
    // A reviewer may take baselines back, so may also remove their run.
    await ctx.store.setReviewer('t', 'bob', true);
    expect((await remove('bob', '/v1/runs/r')).body).toEqual({ deleted: true });
  });

  it.each([true, false])('of somebody else says who can delete it, also to a reviewer (%s)', async (reviewer) => {
    await ctx.store.setReviewer('t', 'bob', reviewer);
    await ctx.store.createRun(makeRun('of-ann', { projectId: 'p', status: 'completed', baselinesApproved: true }), 'ann');
    const error = 'The screenshots of this run are baselines. Only the person who started it, or an admin or owner of the team, can delete it.';
    expect(await remove('bob', '/v1/runs/of-ann')).toEqual({ status: 403, body: { error } });
    expect(await ctx.store.getRun('of-ann')).not.toBeNull();
  });

  it('is allowed to that member while nobody approved it, and to an admin always', async () => {
    expect((await remove('bob', '/v1/runs/r')).body).toEqual({ deleted: true });
    await ctx.store.createRun(makeRun('r2', { projectId: 'p', status: 'completed', baselinesApproved: true }), 'bob');
    expect((await remove('ann', '/v1/runs/r2')).body).toEqual({ deleted: true });
  });
});
