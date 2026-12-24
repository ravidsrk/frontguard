/** Which approved images a run is compared with. */
import { beforeEach, describe as describeBase, expect, it, vi } from 'vitest';
import { approveRun } from '../src/approve-run.js';
import { InMemoryStore } from '../src/db/store.js';
import { executeRun } from '../src/run-pipeline.js';
import type { Run } from '../src/types.js';
import { image, makeRun, result, sandboxAnswer, setupApp } from './helpers/d1-app.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const executeInSandbox = vi.hoisted(() => vi.fn());
vi.mock('../src/daytona-runner.js', async (original) => ({ ...(await original<object>()), executeInSandbox }));

const describe = nodeSqliteAvailable ? describeBase : describeBase.skip;
type Ctx = Awaited<ReturnType<typeof setupApp>>;
let ctx: Ctx;
beforeEach(async () => {
  executeInSandbox.mockReset();
  ctx = await setupApp();
});

/** Runs `run` and returns the baselines it was given, as `route: image byte`. */
async function execute(run: Run, user: string, answer: ReturnType<typeof sandboxAnswer>, approve = false) {
  executeInSandbox.mockResolvedValueOnce(answer);
  await ctx.store.createRun(run, user);
  await executeRun(ctx.env, run.id, ctx.store);
  if (approve) expect(await approveRun(ctx.store, (await ctx.store.getRun(run.id))!, user)).toMatchObject({ approved: true });
  const given: Array<{ route: string; r2Key: string }> = executeInSandbox.mock.lastCall![0].baselineRestore?.baselines ?? [];
  return Object.fromEntries(given.map((b) => [b.route, ctx.bucket.images.get(b.r2Key)![0]]));
}
const first = (byte: number) => sandboxAnswer([result('/', 'new')], [image('/', 'current', byte)]);

describe('what a run is compared with', () => {
  it('finds the baselines of a site by its origin when there is no project or repository', async () => {
    expect(await execute(makeRun('r1', { url: 'https://shop.example/start' }), 'ann', first(1), true)).toEqual({});
    expect(await execute(makeRun('r2', { url: 'https://shop.example' }), 'ann', first(2))).toEqual({ '/': 1 });
    expect(await execute(makeRun('r3', { url: 'https://docs.example' }), 'ann', first(3))).toEqual({});
  });

  it('never uses the baselines of another account', async () => {
    await execute(makeRun('r1'), 'ann', first(1), true);
    expect(await execute(makeRun('r2'), 'eve', first(2))).toEqual({});
  });

  it('keeps the runs of a registered project out of the baselines of its repository', async () => {
    const github = { owner: 'a', repo: 'mono' };
    await execute(makeRun('shop', { projectId: 'p', github }), 'ann', first(1), true);
    expect(await execute(makeRun('docs', { github }), 'ann', first(2))).toEqual({});
  });

  it('keeps the baseline of a page that a later approved run has no image for', async () => {
    const pages = { projectId: 'p', routes: [{ path: '/' }, { path: '/b' }] };
    await execute(makeRun('r1', pages), 'ann', sandboxAnswer(
      [result('/', 'new'), result('/b', 'new')],
      [image('/', 'current', 1), image('/b', 'current', 2)],
    ), true);
    await execute(makeRun('r2', { ...pages, createdAt: '2026-05-02T00:00:00.000Z' }), 'ann', sandboxAnswer(
      [result('/', 'regression'), result('/b', 'error')],
      [image('/', 'baseline', 1), image('/', 'current', 3), image('/', 'diff', 9)],
    ), true);
    const last = makeRun('r3', { ...pages, createdAt: '2026-05-03T00:00:00.000Z' });
    expect(await execute(last, 'bob', first(3))).toEqual({ '/': 3, '/b': 2 });
  });

  it('restores only the pages of the run', async () => {
    await execute(makeRun('r1', { routes: [{ path: '/' }, { path: '/b' }] }), 'ann', sandboxAnswer(
      [result('/', 'new'), result('/b', 'new')],
      [image('/', 'current', 1), image('/b', 'current', 2)],
    ), true);
    expect(await execute(makeRun('r2', { routes: [{ path: '/b' }] }), 'ann', first(3))).toEqual({ '/b': 2 });
  });
});

it('answers the same from the memory store', async () => {
  const store = new InMemoryStore();
  const shot = { runId: '', viewport: 1440, browser: 'chromium', type: 'current' as const, createdAt: 'now' };
  await store.createRun(makeRun('old', { baselinesApproved: true }), 'ann');
  await store.createRun(makeRun('new', { baselinesApproved: true, createdAt: '2026-05-02T00:00:00.000Z' }), 'ann');
  await store.createRun(makeRun('open', { createdAt: '2026-05-03T00:00:00.000Z' }), 'ann');
  for (const [runId, route] of [['old', '/'], ['old', '/b'], ['new', '/'], ['open', '/']] as const) {
    await store.addScreenshot({ ...shot, id: `${runId}${route}`, runId, route, r2Key: 'k' });
  }
  const ids = async (user: string) => (await store.listProjectBaselineScreenshots('https://example.com', user)).map((s) => s.id);
  expect((await ids('ann')).sort()).toEqual(['new/', 'old/b']);
  expect(await ids('eve')).toEqual([]);
});
