/** Runs in the browser dashboard, on the real database: what is listed, accepted and rejected. */
import { afterEach, beforeEach, describe as describeBase, expect, it, vi } from 'vitest';
import { approveRun } from '../src/approve-run.js';
import { executeRun } from '../src/run-pipeline.js';
import { image, makeRun, result, sandboxAnswer, setupApp } from './helpers/d1-app.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const executeInSandbox = vi.hoisted(() => vi.fn());
vi.mock('../src/daytona-runner.js', async (original) => ({ ...(await original<object>()), executeInSandbox }));

const describe = nodeSqliteAvailable ? describeBase : describeBase.skip;
let ctx: Awaited<ReturnType<typeof setupApp>>;
beforeEach(async () => {
  executeInSandbox.mockReset();
  ctx = await setupApp();
});
afterEach(() => vi.restoreAllMocks());

const pictures = [image('/', 'baseline', 1), image('/', 'current', 2), image('/', 'diff', 3)];
async function finishedRun(id: string, status: string, images = pictures, over = {}) {
  executeInSandbox.mockResolvedValueOnce(sandboxAnswer([result('/', status)], images));
  await ctx.store.createRun(makeRun(id, { projectId: 'p', ...over }), 'ann');
  await executeRun(ctx.env, id, ctx.store);
}
const diffOf = async (id: string) => (await ctx.store.listScreenshots(id)).find((s) => s.type === 'diff')!.id;

describe('a first run', () => {
  it('can be accepted in the browser', async () => {
    await finishedRun('r1', 'new', [image('/', 'current', 1)]);
    expect((await ctx.store.getRun('r1'))?.status).toBe('failed');
    expect(await (await ctx.visit('ann', '/dashboard/runs/r1')).text()).toContain('Save as baselines');
    await ctx.visit('ann', '/dashboard/runs/r1/approve', { whole_run: '1' });
    expect((await ctx.store.getRun('r1'))?.baselinesApproved).toBe(true);
    expect(await (await ctx.visit('ann', '/dashboard/runs/r1')).text()).not.toContain('Save as baselines');
  });

  it('is not offered for acceptance when it failed for another reason', async () => {
    await finishedRun('r1', 'new', [image('/', 'current', 1)]);
    await ctx.store.updateRun('r1', { error: 'The sandbox stopped' });
    expect(await (await ctx.visit('ann', '/dashboard/runs/r1')).text()).not.toContain('Save as baselines');
  });
});

describe('recent runs', () => {
  it('lists the runs of team projects for every member, and for nobody else', async () => {
    await ctx.store.createRun(makeRun('team', { projectId: 'p', url: 'https://team-run.example' }), 'ann');
    for (const [user, seen] of [['ann', true], ['bob', true], ['eve', false]] as const) {
      expect((await (await ctx.visit(user, '/dashboard')).text()).includes('team-run.example'), user).toBe(seen);
    }
  });
});

describe('rejecting a change of a run that was accepted', () => {
  it('takes its images out of the baselines and tells the team', async () => {
    await finishedRun('r1', 'regression');
    const change = `/dashboard/runs/r1/diffs/${await diffOf('r1')}`;
    expect(await (await ctx.visit('ann', `${change}/accept`, {})).json()).toMatchObject({ promoted: true });
    expect(await (await ctx.visit('ann', `${change}/reject`, {})).json()).toMatchObject({ ok: true, revoked: true });

    expect(await ctx.store.listProjectBaselineScreenshots('p')).toEqual([]);
    expect((await ctx.store.listApprovals('r1'))[0]).toMatchObject({ status: 'rejected', reviewerUserId: 'ann' });
    expect((await ctx.store.listActivity('t')).map((a) => a.action)).toContain('baseline.rejected');
    expect(await (await ctx.visit('ann', '/dashboard/runs/r1')).text()).not.toContain('Accepted as the new baselines');

    // Accepting it again brings them back.
    expect(await (await ctx.visit('ann', `${change}/accept`, {})).json()).toMatchObject({ promoted: true });
    expect(await ctx.store.listProjectBaselineScreenshots('p')).toHaveLength(1);
  });

  it('records no review for a run that was never accepted', async () => {
    await finishedRun('r1', 'regression');
    await ctx.visit('ann', `/dashboard/runs/r1/diffs/${await diffOf('r1')}/reject`, {});
    expect(await ctx.store.listApprovals('r1')).toEqual([]);
  });
});

it.runIf(nodeSqliteAvailable)('can be accepted again when saving the baselines failed half way', async () => {
  await finishedRun('r1', 'new', [image('/', 'current', 1)]);
  vi.spyOn(ctx.store, 'addScreenshot').mockRejectedValueOnce(new Error('D1 down'));
  const run = (await ctx.store.getRun('r1'))!;
  await expect(approveRun(ctx.store, run, 'ann')).rejects.toThrow('D1 down');
  expect((await ctx.store.getRun('r1'))?.baselinesApproved).toBe(false);
  expect(await ctx.store.listApprovals('r1')).toEqual([]);
  expect(await approveRun(ctx.store, run, 'ann')).toMatchObject({ approved: true });
});
