/** A page that changes a little at each check, with FRONTGUARD_MONITOR_FIXED_BASELINE and without. */
import { afterEach, beforeEach, describe as describeBase, expect, it, vi } from 'vitest';
import { approveRun, rejectRun } from '../src/approve-run.js';
import { getMemoryStore, resetMemoryStore, type Bindings } from '../src/db/factory.js';
import type { Store } from '../src/db/store.js';
import { deleteLeftoverMonitorRuns } from '../src/monitor-cleanup.js';
import { executeRun } from '../src/run-pipeline.js';
import { runScheduledChecks } from '../src/scheduler.js';
import { browserFor, image, makeMonitor, makeRun, MemoryBucket, result, sandboxAnswer, SESSION_SECRET, setupApp } from './helpers/d1-app.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const executeInSandbox = vi.hoisted(() => vi.fn());
vi.mock('../src/daytona-runner.js', async (original) => ({ ...(await original<object>()), executeInSandbox }));

/** The threshold of the monitor, in the same percent as the pages below. */
const THRESHOLD = 5;
const onDay = (day: number) => new Date(Date.UTC(2026, 4, day));

let env: Bindings & { DAYTONA_API_KEY: string };
let store: Store;
let bucket: MemoryBucket;
let visit: ReturnType<typeof browserFor>;
/** How far each page is from how it looked at the start, in percent. It is also the byte of its picture. */
let site: Record<string, number>;

async function setup(kind: string, setting: string | undefined): Promise<void> {
  if (kind === 'd1') ({ env, store, bucket } = await setupApp());
  else {
    resetMemoryStore();
    store = getMemoryStore();
    bucket = new MemoryBucket();
    await store.createUser({ id: 'ann', plan: 'business', createdAt: '2026-01-01T00:00:00Z' });
    env = { SCREENSHOTS: bucket, DAYTONA_API_KEY: 'k', DASHBOARD_SESSION_SECRET: SESSION_SECRET } as unknown as typeof env;
  }
  if (setting !== undefined) env.FRONTGUARD_MONITOR_FIXED_BASELINE = setting;
  visit = browserFor(env);
  site = { '/': 1 };
  await store.createMonitor(makeMonitor({ intervalMinutes: 60 }));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.stubGlobal('fetch', async () => new Response('ok'));
  // Compares as the CLI does: a difference above the threshold is a regression, and one below it is only noted.
  executeInSandbox.mockReset().mockImplementation(async (job: { baselineRestore?: { baselines: Array<{ route: string; r2Key: string }> } }) => {
    const pages = Object.entries(site).map(([route, now]) => {
      const given = job.baselineRestore?.baselines.find((b) => b.route === route);
      if (!given) return { row: result(route, 'new'), images: [image(route, 'current', now)] };
      const before = bucket.images.get(given.r2Key)![0]!;
      if (before === now) return { row: result(route, 'pass'), images: [] };
      return {
        row: result(route, Math.abs(now - before) > THRESHOLD ? 'regression' : 'changed'),
        images: [image(route, 'baseline', before), image(route, 'current', now), image(route, 'diff', 0)],
      };
    });
    return sandboxAnswer(pages.map((p) => p.row), pages.flatMap((p) => p.images));
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** What the cron trigger does on a day, and what the check was compared with. */
async function check(day: number) {
  vi.setSystemTime(onDay(day));
  await runScheduledChecks(env, onDay(day));
  await deleteLeftoverMonitorRuns(env, store, onDay(day));
  const [run] = await store.listMonitorRuns('m', 1);
  const given: Array<{ route: string; r2Key: string }> = executeInSandbox.mock.lastCall![0].baselineRestore?.baselines ?? [];
  return { status: run!.status, runId: run!.runId!, comparedWith: Object.fromEntries(given.map((b) => [b.route, bucket.images.get(b.r2Key)?.[0]])) };
}
/** The page changes by 4 % before each of these checks. */
async function drift(days: number[]) {
  const seen: Array<[status: string, comparedWith: number | undefined]> = [];
  for (const day of days) {
    site['/']! += 4;
    const { status, comparedWith } = await check(day);
    seen.push([status, comparedWith['/']]);
  }
  return seen;
}
const approve = async (runId: string) =>
  expect(await approveRun(store, (await store.getRun(runId))!, 'ann', { saveNotCompared: true })).toMatchObject({ approved: true });

const stores = ['memory', ...(nodeSqliteAvailable ? ['d1'] : [])];

describeBase.each(stores)('with FRONTGUARD_MONITOR_FIXED_BASELINE=1 (%s)', (kind) => {
  beforeEach(() => setup(kind, '1'));

  it('small changes add up to an alert', async () => {
    expect((await check(1)).status).toBe('passed');
    expect(await drift([2, 3, 4, 5, 6])).toEqual([['passed', 1], ['regression', 1], ['regression', 1], ['regression', 1], ['regression', 1]]);
  });

  it('a yes moves the picture, and small changes add up from there', async () => {
    await check(1);
    await drift([2]);
    site['/']! += 4;
    await approve((await check(3)).runId); // 9
    expect(await drift([4, 5])).toEqual([['passed', 9], ['regression', 9]]);
  });

  it('a no leaves it where it was', async () => {
    await check(1);
    await drift([2]);
    site['/']! += 4;
    const { runId } = await check(3);
    await rejectRun(store, (await store.getRun(runId))!, 'ann');
    expect(await drift([4])).toEqual([['regression', 1]]);
    site['/'] = 1;
    expect(await check(5)).toMatchObject({ status: 'passed', comparedWith: { '/': 1 } });
    expect(await drift([6, 7])).toEqual([['passed', 1], ['regression', 1]]);
  });

  it('a page that is added later keeps its own first picture', async () => {
    await check(1);
    await store.updateMonitor('m', { routes: ['/', '/new'] });
    site['/new'] = 50;
    expect((await check(2)).comparedWith).toEqual({ '/': 1 });
    for (const [day, now, status] of [[3, 54, 'passed'], [4, 58, 'regression'], [5, 62, 'regression']] as const) {
      site['/new'] = now;
      expect(await check(day)).toMatchObject({ status, comparedWith: { '/': 1, '/new': 50 } });
    }
  });

  it('its first picture counts too when another page failed in that check', async () => {
    await check(1);
    await store.updateMonitor('m', { routes: ['/', '/new'] });
    Object.assign(site, { '/': 90, '/new': 50 });
    expect((await check(2)).status).toBe('regression');
    Object.assign(site, { '/': 1, '/new': 54 });
    expect(await check(3)).toMatchObject({ status: 'passed', comparedWith: { '/': 1, '/new': 50 } });
    site['/new'] = 58;
    expect(await check(4)).toMatchObject({ status: 'regression', comparedWith: { '/': 1, '/new': 50 } });
  });

  it('the clean-up never removes the picture that is compared with', { timeout: 60_000 }, async () => {
    const { runId } = await check(1);
    for (let day = 2; day <= 120; day++) {
      site['/'] = 2 + (day % 4); // always a little different, so that each check has pictures
      expect(await check(day), `day ${day}`).toMatchObject({ status: 'passed', comparedWith: { '/': 1 } });
    }
    expect(await store.getRun(runId)).not.toBeNull();
    // The history itself was cut: the first check is there only because it is compared with.
    const history = (await store.listMonitorRuns('m', 200)).map((run) => run.createdAt);
    expect(history).toHaveLength(92);
    expect(history.at(-1)).toBe(onDay(1).toISOString());
    expect((await store.listRuns('ann')).length).toBeLessThan(120);
  });

  it('a monitor from before the setting starts from the oldest picture it still has', async () => {
    env.FRONTGUARD_MONITOR_FIXED_BASELINE = '';
    await check(1);
    expect(await drift([2, 3])).toEqual([['passed', 1], ['passed', 5]]);
    // Only the check of day 3 is young enough, or the last one that passed.
    await store.pruneMonitorRuns('ann', onDay(3).toISOString(), false);
    env.FRONTGUARD_MONITOR_FIXED_BASELINE = '1';
    expect(await drift([4, 5])).toEqual([['passed', 9], ['regression', 9]]);
  });

  it.each(['1', 1])('the dashboard says so (%j)', async (setting) => {
    // Without quotes in wrangler.toml it is a number.
    env.FRONTGUARD_MONITOR_FIXED_BASELINE = setting as string;
    const html = await (await visit('ann', '/dashboard')).text();
    expect(html).toContain('Each site is compared with what you last accepted, or else with the oldest screenshots it still has.');
    expect(html).not.toContain('the last check that passed');
  });
});

describeBase.each(stores.flatMap((kind) => [undefined, '', '0'].map((setting) => [kind, setting] as const)))('without it (%s, %j)', (kind, setting) => {
  beforeEach(() => setup(kind, setting));

  it('each check is compared with the last one that passed', async () => {
    await check(1);
    expect(await drift([2, 3, 4, 5, 6])).toEqual([['passed', 1], ['passed', 5], ['passed', 9], ['passed', 13], ['passed', 17]]);
  });

  it('the clean-up keeps the last one that passed, and only that', async () => {
    await check(1);
    await drift([2, 3]);
    await store.pruneMonitorRuns('ann', onDay(100).toISOString(), false);
    expect((await store.listMonitorRuns('m')).map((run) => run.createdAt)).toEqual([onDay(3).toISOString()]);
  });

  it('the dashboard says so', async () => {
    expect(await (await visit('ann', '/dashboard')).text())
      .toContain('Each site is compared with what you last accepted, or else with the last check that passed.');
  });
});

// R-1273: both differ by 5 %, so only the baseline tells one from the other.
it('tells of a change after a yes to another change, although it is as large', async () => {
  await setup('memory', undefined);
  const said = vi.fn();
  vi.stubGlobal('fetch', async (input: string) => {
    if (String(input).startsWith('https://hooks.slack.com')) said();
    return Response.json({ Status: 0, Answer: [{ type: 1, data: '93.184.216.34' }] });
  });
  await store.updateMonitor('m', { alerts: { slack: 'https://hooks.slack.com/services/T/B/x' } });
  await check(1);
  site['/'] = 40;
  const { runId } = await check(2);
  await check(3);
  expect(said).toHaveBeenCalledTimes(1);
  await approve(runId);
  site['/'] = 80;
  expect(await check(4)).toMatchObject({ status: 'regression', comparedWith: { '/': 40 } });
  await check(5);
  expect(said).toHaveBeenCalledTimes(2);
});

// R-1295: each pull request saves a new picture of the page, but nobody accepted another look of it.
describeBase.each(stores)('an open problem of a project (%s)', (kind) => {
  it('is told again after a yes to that page, and not after a yes to others', async () => {
    await setup(kind, undefined);
    if (kind === 'memory') {
      await store.createTeam({ id: 't', name: 'Acme', plan: 'business', createdAt: '2026-01-01T00:00:00Z' }, 'ann');
      await store.createProject({ id: 'p', teamId: 't', name: 'shop', createdAt: '2026-01-01T00:00:00Z' });
    }
    const said = vi.fn();
    vi.stubGlobal('fetch', async (input: string) => {
      if (String(input).startsWith('https://hooks.slack.com')) said();
      return Response.json({ Status: 0, Answer: [{ type: 1, data: '93.184.216.34' }] });
    });
    let runs = 0;
    /** Somebody tests a pull request in which the pages look like this, and accepts it. */
    const pullRequest = async (pages: typeof site, isAccepted = true) => {
      const live = site;
      site = pages;
      vi.setSystemTime(Date.now() + 60_000);
      const id = `pr${++runs}`;
      await store.createRun(makeRun(id, { projectId: 'p', createdAt: new Date().toISOString() }), 'ann');
      await executeRun(env, id, store);
      if (isAccepted) await approve(id);
      site = live;
    };
    vi.setSystemTime(onDay(1));
    await pullRequest({ '/': 10, '/b': 10 });
    await store.updateMonitor('m', { projectId: 'p', routes: ['/', '/b'], alerts: { slack: 'https://hooks.slack.com/services/T/B/x' } });
    site = { '/': 90, '/b': 10 };
    expect(await check(2)).toMatchObject({ status: 'regression' });
    expect(said).toHaveBeenCalledTimes(1);
    for (const day of [3, 4, 5]) {
      vi.setSystemTime(onDay(day - 1).getTime() + 3_600_000);
      await pullRequest({ '/': day % 2 ? 11 : 10, '/b': day * 10 });
      site['/b'] = day * 10;
      expect(await check(day)).toMatchObject({ status: 'regression', comparedWith: { '/': day % 2 ? 11 : 10 } });
    }
    expect(said).toHaveBeenCalledTimes(1);
    // R-1305: nobody accepted another look of it by deleting the run in which this one was accepted.
    expect(await store.deleteRun('pr1', 'ann')).toBeTruthy();
    expect(await check(5)).toMatchObject({ status: 'regression' });
    // Nor by taking back a yes and giving it again.
    await rejectRun(store, (await store.getRun('pr4'))!, 'ann');
    await approve('pr4');
    expect(await check(5)).toMatchObject({ status: 'regression' });
    expect(said).toHaveBeenCalledTimes(1);
    vi.setSystemTime(onDay(5).getTime() + 3_600_000);
    await pullRequest({ '/': 50, '/b': 50 });
    expect(await check(6)).toMatchObject({ status: 'regression', comparedWith: { '/': 50 } });
    expect(said).toHaveBeenCalledTimes(2);

    // R-1335: two pull requests are tested side by side. The one with the small change is saved last, so its look counts.
    site = { '/': 50, '/b': 50 };
    expect(await check(7)).toMatchObject({ status: 'passed' });
    said.mockClear();
    vi.setSystemTime(onDay(7).getTime() + 3_600_000);
    await pullRequest({ '/': 90, '/b': 50 }, false);
    await pullRequest({ '/': 51, '/b': 50 }, false);
    await approve(`pr${runs - 1}`);
    expect(await check(8)).toMatchObject({ status: 'regression', comparedWith: { '/': 90 } });
    expect(said).toHaveBeenCalledTimes(1);
    vi.setSystemTime(onDay(8).getTime() + 3_600_000);
    await approve(`pr${runs}`);
    site = { '/': 90, '/b': 50 };
    expect(await check(9)).toMatchObject({ status: 'regression', comparedWith: { '/': 51 } });
    expect(said).toHaveBeenCalledTimes(2);
  });
});
