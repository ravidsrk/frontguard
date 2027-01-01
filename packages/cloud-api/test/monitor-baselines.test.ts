/** What a monitor compares with, and what is left when it is deleted. */
import { afterEach, beforeEach, describe as describeBase, expect, it, vi } from 'vitest';
import { approveRun, rejectRun } from '../src/approve-run.js';
import { hashKey } from '../src/auth/keys.js';
import worker, { app } from '../src/index.js';
import { deleteLeftoverMonitorRuns } from '../src/monitor-cleanup.js';
import { executeRun } from '../src/run-pipeline.js';
import { runMonitor } from '../src/scheduler.js';
import type { Monitor } from '../src/db/monitors.js';
import { D1Store } from '../src/db/d1-store.js';
import { InMemoryStore } from '../src/db/store.js';
import type { RunResult } from '../src/types.js';
import { image, makeMonitor, makeRun, result, sandboxAnswer, setupApp } from './helpers/d1-app.js';
import { press } from './helpers/forms.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const executeInSandbox = vi.hoisted(() => vi.fn());
vi.mock('../src/daytona-runner.js', async (original) => ({ ...(await original<object>()), executeInSandbox }));

const describe = nodeSqliteAvailable ? describeBase : describeBase.skip;
let ctx: Awaited<ReturnType<typeof setupApp>>;
beforeEach(async () => {
  executeInSandbox.mockReset();
  ctx = await setupApp();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

type Images = ReturnType<typeof image>[];
const onDay = (day: number) => new Date(Date.UTC(2026, 4, day));
/** Checks the monitor once a day, and says how it ended and which images it compared with. */
async function check(day: number, results: RunResult[], images: Images) {
  executeInSandbox.mockResolvedValue(sandboxAnswer(results, images));
  const monitor = (await ctx.store.getMonitor('m'))!;
  const at = onDay(day);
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
  expect(await approveRun(ctx.store, (await ctx.store.getRun(runId))!, 'ann', { saveNotCompared: true })).toMatchObject({ approved: true });

/** Deletes something with an API key of `user`. */
async function remove(user: string, path: string): Promise<number> {
  await ctx.store.createApiKey({ keyHash: await hashKey(`fg_${user}`), userId: user, name: 'k', createdAt: '2026-01-01T00:00:00Z' });
  const headers = { Authorization: `Bearer fg_${user}` };
  return (await app.request(path, { method: 'DELETE', headers }, { ...ctx.env, ENVIRONMENT: 'production' } as never)).status;
}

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

describe('an answer about one small change on the dashboard', () => {
  it('decides whether the monitor compares with that page, and can be changed', async () => {
    await ctx.store.createMonitor(makeMonitor({ routes: ['/', '/x'] }));
    const changed = (before: [number, number], now: [number, number]): [RunResult[], Images] => [
      [result('/', 'changed'), result('/x', 'changed')],
      ['/', '/x'].flatMap((page, i) => [image(page, 'baseline', before[i]!), image(page, 'current', now[i]!), image(page, 'diff', 99)]),
    ];
    const nothing: [RunResult[], Images] = [[result('/', 'pass'), result('/x', 'pass')], []];
    await check(1, [result('/', 'new'), result('/x', 'new')], [image('/', 'current', 1), image('/x', 'current', 2)]);
    const { runId, status } = await check(2, ...changed([1, 2], [3, 4]));
    expect(status).toBe('passed');
    await check(3, ...changed([3, 4], [5, 6]));
    const diff = (await ctx.store.listScreenshots(runId)).find((s) => s.type === 'diff' && s.route === '/x')!;
    const say = async (answer: string) =>
      expect((await ctx.visit('ann', `/dashboard/runs/${runId}/diffs/${diff.id}/${answer}`, {})).status).toBe(302);

    // Picture 6 was only compared with the rejected picture 4, so it goes as well.
    await say('reject');
    expect((await check(4, ...nothing)).comparedWith).toEqual([['/', 5], ['/x', 2]]);
    await say('accept');
    expect((await check(5, ...nothing)).comparedWith).toEqual([['/', 5], ['/x', 6]]);
  });

  const same: [RunResult[], Images] = [[result('/', 'pass')], []];
  /** Answers for the one difference of a check. */
  async function say(answer: 'accept' | 'reject', runId: string) {
    const diff = (await ctx.store.listScreenshots(runId)).find((s) => s.type === 'diff')!;
    expect((await ctx.visit('ann', `/dashboard/runs/${runId}/diffs/${diff.id}/${answer}`, {})).status).toBe(302);
  }
  /** Day 2 shows a small bug, and somebody says so. */
  async function smallBug(): Promise<string> {
    await ctx.store.createMonitor(makeMonitor());
    await check(1, ...captured(1));
    const { runId } = await check(2, ...compared('changed', 1, 2));
    await say('reject', runId);
    return runId;
  }

  it('that is no holds until the bug is fixed, however small it is', async () => {
    await smallBug();
    for (const day of [3, 4]) {
      const again = await check(day, ...compared('changed', 1, 2));
      expect(again).toMatchObject({ status: 'passed', alerts: 0, comparedWith: [['/', 1]] });
      // Still listed, and nobody has answered for it.
      expect(await (await ctx.visit('ann', '/dashboard/monitors/m')).text()).toContain(again.runId);
      const page = await (await ctx.visit('ann', `/dashboard/runs/${again.runId}`)).text();
      expect(page).toContain('Meant to look like this?');
      expect(page).toContain('class="diff-select"');
      expect(page).not.toContain('class="group-decision');
    }
    expect((await check(5, ...same)).comparedWith).toEqual([['/', 1]]);
    await check(6, ...compared('changed', 1, 3));
    expect((await check(7, ...same)).comparedWith).toEqual([['/', 3]]);
  });

  it('that is no holds until somebody says yes to a later check', async () => {
    await smallBug();
    // With another change in the same check, the yes is for this page only, and the run is not approved.
    await ctx.store.updateMonitor('m', { viewports: [1440, 375] });
    await check(3, [result('/', 'pass', 375)], [image('/', 'current', 7, 375)]);
    const { runId } = await check(4, [result('/', 'changed'), result('/', 'changed', 375)], [
      ...compared('changed', 1, 2)[1],
      image('/', 'baseline', 7, 375), image('/', 'current', 8, 375), image('/', 'diff', 99, 375),
    ]);
    await say('accept', runId);
    const wide = async (day: number, now: number) =>
      (await check(day, [result('/', 'changed'), result('/', 'pass', 375)], compared('changed', 2, now)[1])).comparedWith.map(([, byte]) => byte);
    expect(await wide(5, 3)).toContain(2);
    expect(await wide(6, 4)).toContain(3);
  });

  it('that is no holds although old history and the run it was about are deleted', async () => {
    const runId = await smallBug();
    expect(await remove('ann', `/v1/runs/${runId}`)).toBe(200);
    await ctx.store.pruneMonitorRuns('ann', '2026-12-01T00:00:00.000Z');
    await check(3, ...compared('changed', 1, 2));
    expect((await check(4, ...same)).comparedWith).toEqual([['/', 1]]);
  });

  it('that comes while a check is running counts for that check too', async () => {
    await ctx.store.createMonitor(makeMonitor());
    await check(1, ...captured(1));
    const { runId } = await check(2, ...compared('regression', 1, 2));
    const add = ctx.store.addMonitorRun.bind(ctx.store);
    vi.spyOn(ctx.store, 'addMonitorRun').mockImplementationOnce(async (run) => {
      await say('reject', runId);
      await add(run);
    });
    await check(3, ...compared('changed', 1, 2));
    expect((await check(4, ...same)).comparedWith).toEqual([['/', 1]]);
  });

  it('is not overwritten by a check that is just being finished', async () => {
    await smallBug();
    const list = ctx.store.listPagesAwaitingYes.bind(ctx.store);
    // Another no came while the check was stored, and so did a yes to the check itself.
    let calls = 0;
    vi.spyOn(ctx.store, 'listPagesAwaitingYes').mockImplementation(async (id) => {
      if (calls++ === 0) return new Set();
      const [{ runId }] = await ctx.store.listMonitorRuns('m');
      const pages = await list(id);
      await say('accept', runId!);
      return pages;
    });
    await check(3, ...compared('changed', 1, 2));
    vi.mocked(ctx.store.listPagesAwaitingYes).mockRestore();
    const [{ screenshots }] = await ctx.store.listMonitorRuns('m');
    expect(screenshots).toEqual(screenshots!.map((shot) => expect.objectContaining({ ...(shot as object), answer: 'yes' })));
    expect(JSON.stringify(screenshots)).not.toContain('rejected');
  });

  it('that is no is not ended by a check that was compared with the rejected picture', async () => {
    await ctx.store.createMonitor(makeMonitor());
    await check(1, ...captured(1));
    const { runId } = await check(2, ...compared('changed', 1, 2));
    executeInSandbox.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      await say('reject', runId);
      return sandboxAnswer(...same);
    });
    await runMonitor(ctx.env, ctx.store, (await ctx.store.getMonitor('m'))!, onDay(3), async () => new Response('ok'));
    await check(4, ...compared('changed', 1, 2));
    expect((await check(5, ...same)).comparedWith).toEqual([['/', 1]]);
  });
});

describe('a monitor keeps a baseline of every page', () => {
  const two = { routes: ['/', '/x'] };

  it('also of those that did not change in the last check that passed', async () => {
    await ctx.store.createMonitor(makeMonitor(two));
    await check(1, [result('/', 'new'), result('/x', 'new')], [image('/', 'current', 1), image('/x', 'current', 7)]);
    // The CLI sends pictures only of pages that differ, here by less than the limit.
    const small: [RunResult[], Images] = [
      [result('/', 'changed'), result('/x', 'pass')],
      [image('/', 'baseline', 1), image('/', 'current', 2), image('/', 'diff', 99)],
    ];
    await check(2, ...small);
    expect((await check(3, ...small)).comparedWith).toEqual([['/', 2], ['/x', 7]]);
    await ctx.store.pruneMonitorRuns('ann', '2026-12-01T00:00:00.000Z');
    expect((await check(4, ...small)).comparedWith).toEqual([['/', 2], ['/x', 7]]);
  });

  it('and says so when a page is broken in the first check, without losing the others', async () => {
    await ctx.store.createMonitor(makeMonitor(two));
    const broken: [RunResult[], Images] = [[result('/', 'new'), result('/x', 'error')], [image('/', 'current', 1)]];
    expect(await check(1, ...broken)).toMatchObject({ status: 'error', alerts: 1 });
    const [{ error }] = await ctx.store.listMonitorRuns('m');
    expect(error).toBe('1 of 2 screenshots could not be compared: /x');
    expect((await check(2, [result('/', 'pass'), result('/x', 'new')], [image('/x', 'current', 7)])).comparedWith).toEqual([['/', 1]]);
    expect((await check(3, [result('/', 'pass'), result('/x', 'pass')], [])).comparedWith).toEqual([['/x', 7], ['/', 1]]);
  });

  it('names the page and the reason when one with a baseline does not load and another is new', async () => {
    await ctx.store.createMonitor(makeMonitor());
    await check(1, ...captured(1));
    await ctx.store.updateMonitor('m', { routes: ['/', '/x'] });
    const down = { ...result('/', 'error'), error: 'page.goto: net::ERR_CONNECTION_REFUSED\nCall log: x' };
    expect(await check(2, [down, result('/x', 'new')], [image('/x', 'current', 7)])).toMatchObject({ status: 'error', alerts: 1 });
    expect((await ctx.store.listMonitorRuns('m'))[0]!.error).toBe(
      '1 of 2 screenshots could not be compared: / (page.goto: net::ERR_CONNECTION_REFUSED)',
    );
  });

  /** The page can be broken by now, so its picture is not used until somebody saves it. */
  async function waitsForAYes(reviewer = 'ann') {
    expect(await check(2, ...captured(9))).toMatchObject({ status: 'error', alerts: 1, comparedWith: [] });
    expect((await ctx.store.listMonitorRuns('m'))[0]!.error).toContain('This page was checked before and has no baseline now.');
    const again = await check(2, ...captured(2));
    expect(again).toMatchObject({ status: 'error', alerts: 1, comparedWith: [] });
    await approveRun(ctx.store, (await ctx.store.getRun(again.runId))!, reviewer, { saveNotCompared: true });
    expect(await check(3, [result('/', 'pass')], [])).toMatchObject({ comparedWith: [['/', 2]] });
  }

  it('waits for a yes when the run with its baseline is deleted', async () => {
    await ctx.store.createMonitor(makeMonitor());
    const { runId } = await check(1, ...captured(1));
    expect(await remove('ann', `/v1/runs/${runId}`)).toBe(200);
    expect(await ctx.store.getRun(runId)).toBeNull();
    await waitsForAYes();
  });

  it.each([
    ['project', () => remove('ann', '/v1/teams/t/projects/p')],
    ['team', () => remove('ann', '/v1/teams/t')],
    ['account of the last team member', async () => {
      await ctx.store.removeMember('t', 'bob');
      return remove('ann', '/v1/account');
    }],
  ])('waits for a yes when its %s is deleted', async (_what, deleteIt) => {
    await ctx.store.createMonitor(makeMonitor({ userId: 'bob', projectId: 'p' }));
    await check(1, ...captured(1));
    await ctx.store.updateMonitor('m', { projectId: undefined });
    expect(await deleteIt()).toBe(200);
    expect(ctx.bucket.images.size).toBe(0);
    expect((await ctx.store.listMonitorBaselines('m')).passed).toEqual([]);
    await waitsForAYes('bob');
  });

  it('does not start again by itself when the image is gone from the store', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await ctx.store.createMonitor(makeMonitor());
    await check(1, ...captured(1));
    ctx.bucket.images.clear();
    // The page can be broken by now, so its new picture is not used until somebody saves it.
    await check(2, ...captured(9));
    const again = await check(2, ...captured(2));
    expect(again).toMatchObject({ status: 'error', alerts: 1, comparedWith: [] });
    const [{ error }] = await ctx.store.listMonitorRuns('m');
    expect(error).toContain('The saved baseline of this page is gone from the image storage. Save the new screenshot as its baseline.');
    await approve(again.runId);
    expect(await check(3, [result('/', 'pass')], [])).toMatchObject({ comparedWith: [['/', 2]] });
  });
});

describe('taking an approval back', () => {
  /** The clock matters here: a check belongs to an approval while that one stands. */
  const at = (day: number) => vi.useFakeTimers({ now: onDay(day), toFake: ['Date'] });
  const reject = async (runId: string) => rejectRun(ctx.store, (await ctx.store.getRun(runId))!, 'ann');

  it('also drops the checks that were compared with it', async () => {
    await ctx.store.createMonitor(makeMonitor());
    at(1);
    await check(1, ...captured(1));
    at(2);
    const { runId } = await check(2, ...compared('regression', 1, 2));
    at(3);
    await approve(runId);
    at(4);
    await check(4, ...compared('changed', 2, 3));
    at(5);
    await reject(runId);
    at(6);
    expect((await check(6, ...compared('regression', 1, 3))).comparedWith).toEqual([['/', 1]]);
    // Taking back is a no as well: a small change needs a yes until the page looks like its baseline again.
    at(7);
    await check(7, ...compared('changed', 1, 3));
    at(8);
    expect((await check(8, [result('/', 'pass')], [])).comparedWith).toEqual([['/', 1]]);
    at(9);
    await check(9, ...compared('changed', 1, 4));
    expect((await check(10, ...compared('pass', 4, 4))).comparedWith).toEqual([['/', 4]]);
  });

  it('keeps the checks after a regression that was only rejected', async () => {
    await ctx.store.createMonitor(makeMonitor());
    at(1);
    await check(1, ...captured(1));
    at(2);
    const { runId } = await check(2, ...compared('regression', 1, 2));
    at(3);
    await check(3, ...compared('changed', 1, 5));
    at(4);
    await reject(runId);
    expect((await check(5, ...compared('pass', 5, 5))).comparedWith).toEqual([['/', 5]]);
  });

  it('of the project also drops the checks that were compared with it', async () => {
    await ctx.store.createMonitor(makeMonitor({ projectId: 'p', routes: ['/', '/x'] }));
    const accept = async (day: number, id: string, images: Images) => {
      at(day);
      executeInSandbox.mockResolvedValueOnce(sandboxAnswer(images.map((i) => result(i.route, 'new')), images));
      await ctx.store.createRun(makeRun(id, { projectId: 'p', createdAt: onDay(day).toISOString() }), 'ann');
      await executeRun(ctx.env, id, ctx.store);
      await approve(id);
    };
    at(1);
    await check(1, [result('/', 'new'), result('/x', 'new')], [image('/', 'current', 1), image('/x', 'current', 7)]);
    await accept(2, 'r2', [image('/', 'current', 2)]);
    at(3);
    expect((await check(3, ...compared('changed', 2, 3))).comparedWith).toEqual([['/', 2], ['/x', 7]]);
    // This page has nothing to do with what is taken back.
    at(4);
    await check(4, [result('/', 'pass'), result('/x', 'changed')], [image('/x', 'baseline', 7), image('/x', 'current', 8), image('/x', 'diff', 99)]);
    at(5);
    await reject('r2');
    at(6);
    const small: [RunResult[], Images] = [[result('/', 'changed'), result('/x', 'pass')], compared('changed', 1, 5)[1]];
    expect((await check(6, ...small)).comparedWith).toEqual(expect.arrayContaining([['/', 1], ['/x', 8]]));
    at(7);
    expect((await check(7, [result('/', 'pass')], [])).comparedWith).toEqual(expect.arrayContaining([['/', 1], ['/x', 8]]));
    at(8);
    await check(8, ...small);
    await ctx.store.pruneMonitorRuns('ann', '2026-12-01T00:00:00.000Z');
    expect((await check(9, ...small)).comparedWith).toEqual(expect.arrayContaining([['/', 5], ['/x', 8]]));
  });

  // R-990, R-991
  describe('in a project that the monitor has left', () => {
    /** Somebody saves a picture of `/` as the baseline of the project. */
    const saveInProject = async (day: number, id: string, byte: number) => {
      at(day);
      executeInSandbox.mockResolvedValueOnce(sandboxAnswer(...captured(byte)));
      await ctx.store.createRun(makeRun(id, { projectId: 'p', createdAt: onDay(day).toISOString() }), 'ann');
      await executeRun(ctx.env, id, ctx.store);
      await approve(id);
    };
    const change = async (body: object) => {
      await ctx.store.createApiKey({ keyHash: await hashKey('fg_ann'), userId: 'ann', name: 'k', createdAt: '2026-01-01T00:00:00Z' });
      const headers = { Authorization: 'Bearer fg_ann', 'Content-Type': 'application/json' };
      const res = await app.request('/v1/monitors/m', { method: 'PATCH', headers, body: JSON.stringify(body) }, { ...ctx.env, ENVIRONMENT: 'production' } as never);
      expect(res.status).toBe(200);
    };
    const awaiting = async () => [...(await ctx.store.listPagesAwaitingYes('m'))];

    it('a yes does not end the no that the monitor has got since', async () => {
      await ctx.store.createMonitor(makeMonitor({ projectId: 'p' }));
      at(1);
      await check(1, ...captured(1));
      at(2);
      await change({ projectId: null });
      at(3);
      const { runId } = await check(3, ...compared('changed', 1, 2));
      await reject(runId);
      expect(await awaiting()).toHaveLength(1);
      await saveInProject(4, 'r4', 9);
      expect(await awaiting()).toHaveLength(1);
      // A yes to its own check still does.
      await approve(runId);
      expect(await awaiting()).toEqual([]);
    });

    it.each(['the approval of a run', 'its own check'])('a no to %s does not hold back a new address', async (what) => {
      if (what !== 'its own check') await saveInProject(1, 'r1', 1);
      await ctx.store.createMonitor(makeMonitor({ projectId: 'p' }));
      at(2);
      await check(2, ...captured(1));
      at(3);
      const { runId } = await check(3, ...compared('regression', 1, 2));
      at(4);
      await change({ projectId: null, url: 'https://other.test' });
      await reject(what === 'its own check' ? runId : 'r1');
      expect(await awaiting()).toEqual([]);
      at(5);
      expect(await check(5, ...captured(7))).toMatchObject({ status: 'passed', comparedWith: [] });
    });

    it('a no still holds back what the monitor has compared with that baseline', async () => {
      await saveInProject(1, 'r1', 1);
      await ctx.store.createMonitor(makeMonitor({ projectId: 'p' }));
      at(2);
      await check(2, ...compared('changed', 1, 2));
      at(3);
      await change({ projectId: null });
      await reject('r1');
      expect(await awaiting()).toHaveLength(1);
      // R-1009: until somebody takes the no back, unless the monitor has one of its own.
      at(4);
      await approve('r1');
      expect(await awaiting()).toEqual([]);
      at(5);
      const { runId } = await check(5, ...compared('changed', 2, 3));
      await reject('r1');
      await reject(runId);
      await approve('r1');
      expect(await awaiting()).toHaveLength(1);
    });

    // R-1028
    it('a yes in a project that the monitor has left does not end a no of the project it is in, or an older one of its own', async () => {
      await ctx.store.createMonitor(makeMonitor());
      at(1);
      await check(1, ...captured(1));
      at(2);
      const { runId: older } = await check(2, ...compared('changed', 1, 2));
      await saveInProject(3, 'r1', 2);
      await ctx.store.updateMonitor('m', { projectId: 'p' });
      at(4);
      await check(4, ...compared('changed', 2, 3));
      at(5);
      await change({ projectId: null });
      await reject('r1');
      await reject(older);
      await approve('r1');
      expect(await awaiting()).toHaveLength(1);
      await approve(older);
      expect(await awaiting()).toEqual([]);

      const { store } = ctx;
      const pages = new Map([['m', ['1440 /']]]);
      await store.awaitYes(pages, '2', 'r1');
      await store.awaitYes(pages, '1', 'r2');
      await store.awaitYes(pages, '3', 'r2');
      await store.stopAwaitingYesTo('r3', pages);
      await store.stopAwaitingYes(pages, '2');
      await store.stopAwaitingYesTo('r1', pages);
      expect(await awaiting()).toHaveLength(1);
      await store.stopAwaitingYesTo('r2', pages);
      expect(await awaiting()).toEqual([]);
    });

    // R-1048
    it('a yes takes a no back that came before the monitor left, also one of two', async () => {
      await saveInProject(1, 'r1', 1);
      await saveInProject(2, 'r2', 1);
      await ctx.store.createMonitor(makeMonitor({ projectId: 'p' }));
      at(3);
      await check(3, ...compared('changed', 1, 2));
      await reject('r1');
      await reject('r2');
      await change({ projectId: null });
      expect(await awaiting()).toHaveLength(1);
      await approve('r1');
      expect(await awaiting()).toHaveLength(1);
      await approve('r2');
      expect(await awaiting()).toEqual([]);
    });

    // R-1065
    it('a yes takes a no back also from a monitor that left before its first check there', async () => {
      await ctx.store.createMonitor(makeMonitor());
      await check(1, ...captured(1));
      await saveInProject(2, 'r1', 1);
      await ctx.store.updateMonitor('m', { projectId: 'p' });
      await reject('r1');
      await change({ projectId: null });
      expect(await awaiting()).toHaveLength(1);
      await approve('r1');
      expect(await awaiting()).toEqual([]);
    });

    // R-1029
    it('a yes that failed half way can be sent again', async () => {
      await saveInProject(1, 'r1', 1);
      await ctx.store.createMonitor(makeMonitor({ projectId: 'p' }));
      at(2);
      await check(2, ...compared('changed', 1, 2));
      at(3);
      await change({ projectId: null });
      await reject('r1');
      vi.spyOn(ctx.store, 'stopAwaitingYesTo').mockRejectedValueOnce(new Error('D1 is away'));
      await approve('r1').catch(() => {});
      expect(await awaiting()).toHaveLength(1);
      await approve('r1');
      expect(await awaiting()).toEqual([]);
    });
  });

  it('takes new pictures when the very first ones were rejected', async () => {
    await ctx.store.createMonitor(makeMonitor());
    at(1);
    const { runId } = await check(1, ...captured(1));
    at(2);
    await reject(runId);
    at(3);
    const again = await check(3, ...captured(2));
    expect(again).toMatchObject({ status: 'error', alerts: 1, comparedWith: [] });
    // They may show the same bug, so somebody has to save them.
    at(4);
    const last = await check(4, ...captured(2));
    expect(last).toMatchObject({ comparedWith: [] });
    const notice = '1 page is not compared until you save a picture of it';
    const textOf = async (path: string) => (await ctx.visit('ann', path)).text();
    expect(await textOf('/dashboard/monitors/m')).toContain(`${notice}: <bdi class="mono">/</bdi> at 1440px. <a href="/dashboard/runs/${last.runId}">Look at the new pictures</a>`);
    expect(await textOf('/dashboard')).toContain('1 page not compared</span>');
    const run = await textOf(`/dashboard/runs/${again.runId}`);
    expect(run).toContain(notice);
    expect(run).toContain('Save as baselines');
    expect((await press(ctx.visit, 'ann', `/dashboard/runs/${again.runId}`, 'Save as baselines')).status).toBe(302);
    expect(await textOf('/dashboard/monitors/m')).not.toContain('not compared until');
    expect(await check(5, ...compared('pass', 2, 2))).toMatchObject({ status: 'passed', alerts: 0, comparedWith: [['/', 2]] });
  });

  it('fails with the reason, and alerts once, until somebody approves a picture of a page that was rejected', async () => {
    const sent: string[] = [];
    vi.stubGlobal('fetch', async (url: string) =>
      Response.json({ Status: 0, Answer: String(url).includes('type=28') ? [] : [{ type: 1, data: '93.184.216.34' }] }));
    const taken = vi.fn(async () => sandboxAnswer([result('/', 'new'), result('/x', 'pass')], [image('/', 'current', 2)]));
    const checkAt = async (day: number) => {
      executeInSandbox.mockImplementation(taken);
      const { run } = await runMonitor(ctx.env, ctx.store, (await ctx.store.getMonitor('m'))!, onDay(day), async (_url, init) => {
        sent.push(String(init?.body));
        return new Response('ok');
      });
      return run;
    };
    await ctx.store.createMonitor(makeMonitor({ routes: ['/', '/x'], alerts: { slack: 'https://hooks.slack.com/services/T/B/x' } }));
    at(1);
    const first = await check(1, [result('/', 'new'), result('/x', 'new')], [image('/', 'current', 1), image('/x', 'current', 7)]);
    at(2);
    await reject(first.runId);
    at(3);
    await approveRun(ctx.store, (await ctx.store.getRun((await check(3, [result('/', 'new'), result('/x', 'new')], [image('/x', 'current', 7)])).runId))!, 'ann', { saveNotCompared: true });
    const reason = 'The look of this page was rejected, and there is no approved one to compare with. Save a picture in which it looks right.';
    for (const day of [4, 5, 6]) {
      at(day);
      expect(await checkAt(day)).toMatchObject({ status: 'error', attempts: 1, error: `1 of 2 screenshots could not be compared: / (${reason})` });
    }
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('was rejected');
    vi.unstubAllGlobals();
  });

  it('does not check a second time when no page can be compared until somebody approves a picture', async () => {
    await ctx.store.createMonitor(makeMonitor());
    at(1);
    const { runId } = await check(1, ...captured(1));
    at(2);
    await reject(runId);
    executeInSandbox.mockClear();
    expect(await check(3, ...captured(2))).toMatchObject({ status: 'error', alerts: 1 });
    expect(executeInSandbox).toHaveBeenCalledTimes(1);
    // R-1219: nor when it leads to a login by now.
    executeInSandbox.mockClear();
    const elsewhere = await check(4, [{ ...result('/', 'new'), landed: 'https://login.example.com/' } as never], [image('/', 'current', 9)]);
    expect(elsewhere).toMatchObject({ status: 'error' });
    expect(executeInSandbox).toHaveBeenCalledTimes(1);
    // R-1236: nor when a page next to it is new and leads there too.
    executeInSandbox.mockClear();
    await ctx.store.updateMonitor('m', { routes: ['/', '/b'] });
    await check(5, ['/', '/b'].map((page) => ({ ...result(page, 'new'), landed: 'https://login.example.com/' }) as never), [image('/', 'current', 9), image('/b', 'current', 9)]);
    expect(executeInSandbox).toHaveBeenCalledTimes(1);
    await ctx.store.updateMonitor('m', { routes: ['/'] });
    // One that did not load can be there a moment later.
    executeInSandbox.mockClear();
    await check(6, [{ ...result('/', 'error'), error: 'net::ERR_TIMED_OUT' }], []);
    expect(executeInSandbox).toHaveBeenCalledTimes(2);
  });
});

describe('old checks', () => {
  it('lose their runs and images too, except what is still compared with', async () => {
    await ctx.store.createMonitor(makeMonitor());
    const first = await check(1, ...captured(1));
    await check(2, ...compared('regression', 1, 2));
    await check(3, ...compared('regression', 1, 3));
    await ctx.store.createRun(makeRun('mine', { status: 'completed', createdAt: onDay(1).toISOString() }), 'ann');
    await ctx.store.pruneMonitorRuns('ann', onDay(3).toISOString());
    expect(await deleteLeftoverMonitorRuns(ctx.env, ctx.store, onDay(5))).toBe(0); // still younger than every plan's history
    expect(await deleteLeftoverMonitorRuns(ctx.env, ctx.store, onDay(20))).toBe(1);
    const left = (await ctx.store.listRuns('ann')).map((r) => r.id);
    expect(left).toHaveLength(3);
    expect(left).toEqual(expect.arrayContaining([first.runId, 'mine']));
    expect([...ctx.bucket.images.values()].map(([byte]) => byte).sort()).toEqual([1, 1, 3, 99]);
  });

  it('do not stop at one image that cannot be deleted', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const id of ['r1', 'r2', 'r3']) {
      await ctx.store.createRun(makeRun(id, { status: 'completed' }), 'ann', undefined, { monitorId: 'gone' });
    }
    const list = ctx.bucket.list.bind(ctx.bucket);
    vi.spyOn(ctx.bucket, 'list').mockImplementation(async (options) => {
      if (options?.prefix?.includes('r1')) throw new Error('R2 down');
      return list(options);
    });
    expect(await deleteLeftoverMonitorRuns(ctx.env, ctx.store)).toBe(2);
    expect((await ctx.store.listLeftoverMonitorRuns(10, onDay(20).toISOString())).map(({ run }) => run.id)).toEqual(['r1']);
  });
});

describe('a check whose run was deleted', () => {
  it.each([
    ['by itself', (runId: string) => `/v1/runs/${runId}`],
    ['with its project', () => '/v1/teams/t/projects/p'],
    ['with its team', () => '/v1/teams/t'],
  ])('%s has no link to it any more', async (_how, path) => {
    await ctx.store.createMonitor(makeMonitor({ projectId: 'p' }));
    const { runId } = await check(1, ...captured(1));
    const page = async () => (await ctx.visit('ann', '/dashboard/monitors/m')).text();
    expect(await page()).toContain('See the latest run');
    expect(await remove('ann', path(runId))).toBe(200);
    const after = await page();
    expect(after).not.toContain(runId);
    expect(after).not.toContain('See the latest run');
    expect(after).toContain('Screenshots deleted');
  });

  it('is forgotten by the store in memory too', async () => {
    const store = new InMemoryStore();
    await store.createRun(makeRun('r'), 'ann');
    await store.addMonitorRun({ id: 'c', monitorId: 'm', userId: 'ann', runId: 'r', status: 'passed', regressionsCount: 0, attempts: 1, screenshots: ['a'], createdAt: '2026-01-01T00:00:00Z' });
    await store.deleteRun('r', 'ann');
    const [check] = await store.listMonitorRuns('m');
    expect([check!.runId, check!.screenshots]).toEqual([undefined, undefined]);
  });
});

describe('a rejected state stays rejected', () => {
  const at = (day: number) => vi.useFakeTimers({ now: onDay(day), toFake: ['Date'] });
  const reject = async (runId: string, user = 'ann') => rejectRun(ctx.store, (await ctx.store.getRun(runId))!, user);
  /** Day 1 is good. The change of day 2 is accepted on day 3 and taken back on day 6. */
  async function acceptedAndTakenBack(over: Partial<Monitor> = {}, reviewer = 'ann') {
    await ctx.store.createMonitor(makeMonitor(over));
    at(1);
    await check(1, ...captured(1));
    at(2);
    const { runId } = await check(2, ...compared('regression', 1, 2));
    at(3);
    expect(await approveRun(ctx.store, (await ctx.store.getRun(runId))!, reviewer)).toMatchObject({ approved: true });
    for (const day of [4, 5]) {
      at(day);
      await check(day, ...compared('pass', 2, 2));
    }
    at(6);
    await reject(runId, reviewer);
    at(7);
    return runId;
  }
  const next = async (day = 7) => (await check(day, ...compared('regression', 1, 2))).comparedWith;

  it('when its run is deleted', async () => {
    const runId = await acceptedAndTakenBack();
    expect(await remove('ann', `/v1/runs/${runId}`)).toBe(200);
    expect(await next()).toEqual([['/', 1]]);
  });

  it.each([1, 2, 3, 4, 5, 6, 7, 8])('when the history before day %i is removed, and then its runs', async (day) => {
    const runId = await acceptedAndTakenBack();
    await ctx.store.pruneMonitorRuns('ann', new Date(onDay(day).getTime() + 1).toISOString());
    expect(await next(9)).toEqual([['/', 1]]);
    await deleteLeftoverMonitorRuns(ctx.env, ctx.store, onDay(40));
    if (day > 1) expect(await ctx.store.getRun(runId)).toBeNull();
    expect(await next(10)).toEqual([['/', 1]]);
  });

  it('when the account of its reviewer is erased', async () => {
    await ctx.store.updateMemberRole('t', 'bob', 'admin');
    await acceptedAndTakenBack({ projectId: 'p' }, 'bob');
    expect(await next()).toEqual([['/', 1]]);
    expect(await ctx.store.eraseAccount('bob')).toMatchObject({ erased: true });
    expect(await next(8)).toEqual([['/', 1]]);
  });

  it('when a baseline of the project is deleted that was taken back', async () => {
    await ctx.store.createMonitor(makeMonitor({ projectId: 'p' }));
    at(1);
    await check(1, ...captured(1));
    at(2);
    executeInSandbox.mockResolvedValueOnce(sandboxAnswer(...captured(2)));
    await ctx.store.createRun(makeRun('r2', { projectId: 'p', createdAt: onDay(2).toISOString() }), 'ann');
    await executeRun(ctx.env, 'r2', ctx.store);
    await approve('r2');
    at(3);
    expect((await check(3, ...compared('pass', 2, 2))).comparedWith).toEqual([['/', 2]]);
    at(4);
    await reject('r2');
    at(5);
    expect(await remove('ann', '/v1/runs/r2')).toBe(200);
    expect(await next(5)).toEqual([['/', 1]]);
  });

  it('but leaves what was accepted again', async () => {
    const runId = await acceptedAndTakenBack();
    await approve(runId);
    await ctx.store.pruneMonitorRuns('ann', onDay(20).toISOString());
    expect(await next()).toEqual([['/', 2]]);
  });

  it('also when it is rejected while a check that uses it is running', async () => {
    await ctx.store.createMonitor(makeMonitor());
    at(1);
    await check(1, ...captured(1));
    at(2);
    const { runId } = await check(2, ...compared('regression', 1, 2));
    at(3);
    await approve(runId);
    at(4);
    executeInSandbox.mockImplementationOnce(async () => {
      await reject(runId);
      return sandboxAnswer(...compared('changed', 2, 3));
    });
    await runMonitor(ctx.env, ctx.store, (await ctx.store.getMonitor('m'))!, onDay(4), async () => new Response('ok'));
    expect(await next(5)).toEqual([['/', 1]]);
  });

  it('can be rejected again when the first try failed half way', async () => {
    await ctx.store.createMonitor(makeMonitor());
    at(1);
    await check(1, ...captured(1));
    at(2);
    const { runId } = await check(2, ...compared('regression', 1, 2));
    await approve(runId);
    at(3);
    await check(3, ...compared('changed', 2, 3));
    vi.spyOn(ctx.store, 'setCheckScreenshots').mockRejectedValueOnce(new Error('D1 down'));
    await expect(reject(runId)).rejects.toThrow('D1 down');
    expect((await ctx.store.getRun(runId))!.baselinesApproved).toBe(true);
    await reject(runId);
    expect(await next(4)).toEqual([['/', 1]]);
  });
});

describe('a regression found while a rejected baseline was in use', () => {
  it.each([
    ['its run is deleted', (runId: string) => remove('ann', `/v1/runs/${runId}`)],
    ['old checks are removed', () => ctx.store.pruneMonitorRuns('ann', new Date(onDay(2).getTime() + 1).toISOString())],
  ])('can still be accepted after %s', async (_when, forget) => {
    const at = (day: number) => vi.useFakeTimers({ now: onDay(day), toFake: ['Date'] });
    await ctx.store.createMonitor(makeMonitor());
    at(1);
    await check(1, ...captured(1));
    at(2);
    const bad = await check(2, ...compared('regression', 1, 2));
    at(3);
    await approve(bad.runId);
    at(4);
    const redesign = await check(4, ...compared('regression', 2, 5));
    at(5);
    await rejectRun(ctx.store, (await ctx.store.getRun(bad.runId))!, 'ann');
    await forget(bad.runId);
    at(6);
    await approve(redesign.runId);
    expect((await check(6, ...compared('pass', 5, 5))).comparedWith).toEqual([['/', 5]]);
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
    expect(await ctx.store.listLeftoverMonitorRuns(10, new Date().toISOString())).toEqual([]);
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

describe.each(['D1', 'memory'])('changing the pictures of a check (%s)', (kind) => {
  const ref = (r2Key: string, over: object = {}) => ({ r2Key, route: '/', viewport: 1440, browser: 'chromium', type: 'baseline' as const, ...over });
  async function stored(screenshots: ReturnType<typeof ref>[] | string[]) {
    const store = kind === 'D1' ? ctx.store : new InMemoryStore();
    if (kind === 'memory') await store.createUser({ id: 'ann', plan: 'free', createdAt: '2026-01-01T00:00:00Z' });
    await store.createMonitor(makeMonitor());
    await store.addMonitorRun({ id: 'c', monitorId: 'm', userId: 'ann', status: 'passed', regressionsCount: 0, attempts: 1, screenshots, createdAt: '2026-01-01T00:00:00Z' });
    return { store, read: async () => (await store.listMonitorRuns('m'))[0]!.screenshots };
  }

  it('leaves the others, and those that were answered meanwhile', async () => {
    const { store, read } = await stored([ref('a'), ref('b', { answer: 'yes' }), ref('c', { answer: 'no', rejected: true })]);
    const to = { rejected: true };
    await store.setCheckScreenshots(new Map([['c', [{ from: ref('a'), to: ref('a', to) }, { from: ref('b'), to: ref('b', to) }]]]));
    expect(await read()).toEqual([ref('a', to), ref('b', { answer: 'yes' }), ref('c', { answer: 'no', rejected: true })]);
  });

  it('turns the keys of an older check into pictures', async () => {
    const { store, read } = await stored(['a', 'unknown', 'b']);
    await store.setCheckScreenshots(new Map([['c', ['a', 'b'].map((key) => ({ from: ref(key), to: ref(key, { rejected: true }) }))]]));
    expect(await read()).toEqual([ref('a', { rejected: true }), ref('b', { rejected: true })]);
  });
});

describe('what the database can take in one value', () => {
  /** Cloudflare D1 refuses a longer one. */
  const LIMIT = 2_000_000;
  function limited(): D1Store {
    const check = (values: unknown[]) => {
      if (values.some((v) => typeof v === 'string' && new TextEncoder().encode(v).length > LIMIT)) throw new Error('string or blob too big');
    };
    return new D1Store({
      ...ctx.db,
      prepare: (sql: string) => {
        const statement = ctx.db.prepare(sql);
        return { ...statement, bind: (...values: unknown[]) => (check(values), statement.bind(...values)) };
      },
    } as never);
  }

  it('is enough to reject the baseline of a monitor with many pages and checks', async () => {
    // Long names in another script, so that bytes and characters differ.
    const routes = Array.from({ length: 50 }, (_, i) => `/${'ж'.repeat(150)}${i}`);
    await ctx.store.createMonitor(makeMonitor({ routes, viewports: [375, 1440] }));
    const picture = (runId: string, comparedWith: string | null) =>
      routes.flatMap((route) => [375, 1440].map((viewport) => ({
        r2Key: `ann/${runId}/${route}-${viewport}`, route, viewport, browser: 'chromium', type: 'baseline' as const, comparedWith,
      })));
    for (let n = 0; n < 50; n++) {
      const [runId, at] = [`r${n}`, onDay(1).getTime() + n * 60_000];
      const createdAt = new Date(at).toISOString();
      await ctx.store.createRun(makeRun(runId, { status: 'completed', createdAt }), 'ann', undefined, { monitorId: 'm' });
      await ctx.store.addMonitorRun({
        id: `check${n}`, monitorId: 'm', userId: 'ann', runId, status: 'passed', regressionsCount: 0, attempts: 1, createdAt,
        screenshots: picture(runId, n ? 'r0' : null),
      });
    }
    for (const { route, viewport, browser, r2Key } of picture('r0', null)) {
      await ctx.store.addScreenshot({ id: `${viewport}${route}`, runId: 'r0', route, viewport, browser, type: 'current', r2Key, createdAt: onDay(1).toISOString() });
    }
    await rejectRun(limited(), (await ctx.store.getRun('r0'))!, 'ann');
    expect((await ctx.store.listMonitorBaselines('m')).passed).toEqual([]);
  });

  it('is enough for a run whose report is very long', async () => {
    executeInSandbox.mockResolvedValue({ ...sandboxAnswer([result('/', 'pass')], []), reportHtml: `<p>${'"'.repeat(LIMIT)}</p>` });
    await ctx.store.createRun(makeRun('long'), 'ann');
    await executeRun(ctx.env, 'long', limited());
    const run = (await ctx.store.getRun('long'))!;
    expect(run.status).toBe('completed');
    expect(run.reportHtml).toContain('Everything looks the same');
  });
});
