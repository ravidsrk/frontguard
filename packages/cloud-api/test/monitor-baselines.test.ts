/** What a monitor compares with, and what is left when it is deleted. */
import { afterEach, beforeEach, describe as describeBase, expect, it, vi } from 'vitest';
import { approveRun } from '../src/approve-run.js';
import worker from '../src/index.js';
import { deleteLeftoverMonitorRuns } from '../src/monitor-cleanup.js';
import { executeRun } from '../src/run-pipeline.js';
import { runMonitor } from '../src/scheduler.js';
import type { Monitor } from '../src/db/monitors.js';
import type { RunResult } from '../src/types.js';
import { image, makeMonitor, makeRun, result, sandboxAnswer, setupApp } from './helpers/d1-app.js';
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

type Images = ReturnType<typeof image>[];
/** Checks the monitor once a day, and says how it ended and which images it compared with. */
async function check(day: number, results: RunResult[], images: Images) {
  executeInSandbox.mockResolvedValue(sandboxAnswer(results, images));
  const monitor = (await ctx.store.getMonitor('m'))!;
  const at = new Date(Date.UTC(2026, 4, day));
  const { run, alerts } = await runMonitor(ctx.env, ctx.store, monitor, at, async () => new Response('ok'));
  const given: Array<{ route: string; r2Key: string }> = executeInSandbox.mock.lastCall![0].baselineRestore?.baselines ?? [];
  return {
    status: run.status,
    runId: run.runId!,
    alerts: alerts.length,
    comparedWith: given.map((b) => [b.route, ctx.bucket.images.get(b.r2Key)![0]]),
  };
}
const captured = (byte: number, viewport?: number): [RunResult[], Images] =>
  [[result('/', 'new', viewport)], [image('/', 'current', byte, viewport)]];
const compared = (status: string, before: number, now: number): [RunResult[], Images] =>
  [[result('/', status)], [image('/', 'baseline', before), image('/', 'current', now), image('/', 'diff', 99)]];
const approve = async (runId: string) =>
  expect(await approveRun(ctx.store, (await ctx.store.getRun(runId))!, 'ann')).toMatchObject({ approved: true });

describe('what a monitor compares with', () => {
  it('keeps comparing with the last good check while the page is broken', async () => {
    await ctx.store.createMonitor(makeMonitor());
    expect(await check(1, ...captured(1))).toMatchObject({ status: 'passed', comparedWith: [] });
    expect(await check(2, ...compared('regression', 1, 2))).toMatchObject({ status: 'regression', comparedWith: [['/', 1]] });
    expect(await check(3, ...compared('regression', 1, 2))).toMatchObject({ status: 'regression', comparedWith: [['/', 1]] });
    // One image per page: the new one of the check that passed.
    await check(4, ...compared('pass', 1, 3));
    expect(await check(5, ...compared('pass', 3, 4))).toMatchObject({ comparedWith: [['/', 3]] });
  });

  it('compares with the regression once a person accepted it', async () => {
    await ctx.store.createMonitor(makeMonitor());
    await check(1, ...captured(1));
    const { runId } = await check(2, ...compared('regression', 1, 2));
    await approve(runId);
    expect(await check(3, ...compared('pass', 2, 2))).toMatchObject({ comparedWith: [['/', 2]] });
  });

  it('uses its own history for pages that the project has no baseline for', async () => {
    executeInSandbox.mockResolvedValueOnce(sandboxAnswer(...captured(1)));
    await ctx.store.createRun(makeRun('r1', { projectId: 'p' }), 'ann');
    await executeRun(ctx.env, 'r1', ctx.store);
    await approve('r1');

    await ctx.store.createMonitor(makeMonitor({ projectId: 'p', viewports: [375] }));
    expect(await check(1, ...captured(5, 375))).toMatchObject({ status: 'passed', alerts: 0, comparedWith: [] });
    expect(await check(2, ...captured(5, 375))).toMatchObject({ comparedWith: [['/', 5]] });

    await ctx.store.updateMonitor('m', { viewports: [375, 1440] });
    expect((await check(3, ...captured(5, 375))).comparedWith).toEqual([['/', 1], ['/', 5]]);
  });

  it('does not forget what it compares with when old history is removed', async () => {
    await ctx.store.createMonitor(makeMonitor());
    await check(1, ...captured(1));
    const { runId } = await check(2, ...compared('regression', 1, 2));
    await approve(runId);
    await check(3, ...compared('pass', 2, 3));
    await check(4, ...compared('regression', 2, 4));
    expect(await ctx.store.pruneMonitorRuns('ann', '2026-12-01T00:00:00.000Z')).toBe(2);
    expect((await check(5, ...compared('pass', 2, 2))).comparedWith).toEqual([['/', 2]]);
  });
});

describe('deleting a monitor', () => {
  const deleteInBrowser = () => ctx.visit('ann', '/dashboard/monitors/m/delete', {});
  const count = () => Number((ctx.raw.prepare('SELECT COUNT(*) AS n FROM runs').get() as { n: number }).n);
  const create = (over: Partial<Monitor> = {}) => ctx.store.createMonitor(makeMonitor(over));

  it('deletes its runs and images, and leaves other runs', async () => {
    await create();
    await check(1, ...captured(1));
    const { runId } = await check(2, ...compared('regression', 1, 2));
    await approve(runId);
    await ctx.store.createRun(makeRun('other', { status: 'completed' }), 'ann');
    expect((await deleteInBrowser()).status).toBe(302);
    expect(await ctx.store.getMonitor('m')).toBeNull();
    expect(count()).toBe(1);
    expect([...ctx.bucket.images.keys()]).toEqual([]);
  });

  it('keeps a run whose image is a baseline of the project', async () => {
    await create({ projectId: 'p' });
    const { runId } = await check(1, ...captured(1));
    await approve(runId);
    await check(2, ...compared('pass', 1, 1));
    await deleteInBrowser();
    expect(count()).toBe(1);
    expect((await ctx.store.listProjectBaselineScreenshots('p')).map((s) => s.runId)).toEqual([runId]);
    expect(await ctx.store.listLeftoverMonitorRuns(10)).toEqual([]);
  });

  it('leaves what one request cannot delete to the cron trigger', async () => {
    await create();
    for (let i = 0; i < 30; i++) {
      await ctx.store.createRun(makeRun(`r${i}`, { status: 'completed' }), 'ann', undefined, { monitorId: 'm' });
    }
    await deleteInBrowser();
    expect(count()).toBe(5);
    const pending: Promise<unknown>[] = [];
    await worker.scheduled({ cron: '*/15 * * * *', scheduledTime: Date.now() }, ctx.env, {
      waitUntil: (work: Promise<unknown>) => void pending.push(work),
    });
    await Promise.all(pending);
    expect(count()).toBe(0);
  });

  it('tries again when an image could not be deleted', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await create();
    await check(1, ...captured(1));
    vi.spyOn(ctx.bucket, 'delete').mockRejectedValueOnce(new Error('R2 down'));
    await deleteInBrowser();
    expect(count()).toBe(1);
    expect(await deleteLeftoverMonitorRuns(ctx.env, ctx.store)).toBe(1);
    expect(ctx.bucket.images.size).toBe(0);
  });
});
