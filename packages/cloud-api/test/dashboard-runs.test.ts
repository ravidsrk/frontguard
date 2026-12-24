/** Runs in the browser dashboard, on the real database: what is listed, accepted and rejected. */
import { afterEach, beforeEach, describe as describeBase, expect, it, vi } from 'vitest';
import { approveRun } from '../src/approve-run.js';
import { executeRun } from '../src/run-pipeline.js';
import { runMonitor } from '../src/scheduler.js';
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

/** Presses a button of the page of one change, in a browser without scripts. */
async function decide(path: string) {
  const res = await ctx.visit('ann', path, {});
  expect([res.status, res.headers.get('location')]).toEqual([302, '/dashboard/runs/r1?done=answered#title']);
}

describe('rejecting a change of a run that was accepted', () => {
  it('takes its images out of the baselines and tells the team', async () => {
    await finishedRun('r1', 'regression');
    const change = `/dashboard/runs/r1/diffs/${await diffOf('r1')}`;
    await decide(`${change}/accept`);
    expect((await ctx.store.getRun('r1'))?.baselinesApproved).toBe(true);
    await decide(`${change}/reject`);
    expect((await ctx.store.getRun('r1'))?.baselinesApproved).toBeFalsy();

    expect(await ctx.store.listProjectBaselineScreenshots('p')).toEqual([]);
    // The no is about this change, so there is no review of the whole run.
    expect((await ctx.store.listApprovals('r1')).map((a) => a.status)).toEqual(['approved']);
    expect((await ctx.store.listScreenshotDecisions('r1'))[0]).toMatchObject({ decision: 'rejected', userId: 'ann' });
    expect((await ctx.store.listActivity('t')).map((a) => a.action)).toContain('baseline.rejected');
    expect(await (await ctx.visit('ann', '/dashboard/runs/r1')).text()).not.toContain('Accepted as the new baselines');

    // Accepting it again brings them back.
    await decide(`${change}/accept`);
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

describe('a run without screenshots', () => {
  const read = async (id: string) => (await ctx.visit('ann', `/dashboard/runs/${id}`)).text();
  it('says how far it is, or why it failed and how to go on', async () => {
    await ctx.store.createMonitor(makeMonitor({ name: 'Shop' }));
    await ctx.store.createRun(makeRun('q', { status: 'queued' }), 'ann');
    await ctx.store.createRun(makeRun('w', { status: 'running' }), 'ann');
    await ctx.store.createRun(makeRun('f', { status: 'failed', error: 'The site <did> not answer' }), 'ann', undefined, { monitorId: 'm' });
    expect(await read('q')).toContain('Waiting to start');
    expect(await read('w')).toContain('Taking screenshots');
    const failed = await read('f');
    expect(failed).toContain('This run failed');
    expect(failed).toContain('The site &lt;did&gt; not answer');
    expect(failed).toContain('The monitor tries again at its next check.');
    expect(failed).toContain('<a class="back" href="/dashboard/monitors/m">Shop</a>');
  });

  it('has a report whose title is the result', async () => {
    executeInSandbox.mockResolvedValueOnce({ ...sandboxAnswer([result('/', 'regression')], pictures), reportHtml: '' });
    await ctx.store.createRun(makeRun('r', { projectId: 'p' }), 'ann');
    await executeRun(ctx.env, 'r', ctx.store);
    expect(await (await ctx.visit('ann', '/dashboard/runs/r/report')).text()).toContain('<h1>1 of 1 screenshot changed</h1>');
  });
});

describe('pages that the CLI did not check', () => {
  const left = { notChecked: ['/old', '/gone?token=abc', '/<b>'], notCheckedReasons: { '/old': 'the app answered HTTP 404', '/gone?token=abc': 'the app answered HTTP 404', '/<b>': 'a plugin took it out' } };

  it('are in the report, on the run page and in the API, each with the reason', async () => {
    executeInSandbox.mockResolvedValueOnce({ ...sandboxAnswer([result('/', 'new')], [image('/', 'current', 1)]), reportHtml: '' });
    await ctx.store.createRun(makeRun('before', { projectId: 'p' }), 'ann');
    await executeRun(ctx.env, 'before', ctx.store);
    await approveRun(ctx.store, (await ctx.store.getRun('before'))!, 'ann');
    executeInSandbox.mockResolvedValueOnce({ ...sandboxAnswer([result('/', 'pass')], []), reportHtml: '', ...left });
    await ctx.store.createRun(makeRun('r', { projectId: 'p' }), 'ann');
    await executeRun(ctx.env, 'r', ctx.store);

    const report = await (await ctx.visit('ann', '/dashboard/runs/r/report')).text();
    const page = await (await ctx.visit('ann', '/dashboard/runs/r')).text();
    for (const html of [report, page]) {
      expect(html).toContain('2 pages not checked, because the app answered HTTP 404: <span class="mono">/old</span>, <span class="mono">/gone');
      expect(html).toContain('1 page not checked, because a plugin took it out: <span class="mono">/&lt;b&gt;</span>.');
      expect(html).not.toContain('abc');
    }
    expect(report).toContain('<h1>Nothing failed, 3 pages not checked</h1>');
    expect(page).toContain('Nothing failed, 3 pages not checked');
    const run = (await ctx.store.getRun('r'))!;
    expect(run.notChecked).toHaveLength(3);
    expect(run.notCheckedReasons).toMatchObject({ '/old': 'the app answered HTTP 404' });
    expect(JSON.stringify(run)).not.toContain('abc');
  });
});

describe('results on the run page', () => {
  it('stars a new page without a percentage, and names the pages that were not compared', async () => {
    await finishedRun('r1', 'new', [image('/', 'current', 1)]);
    const html = await (await ctx.visit('ann', '/dashboard/runs/r1')).text();
    expect(html).toContain('<span class="badge new">New</span>');
    expect(html).not.toContain('0.00%');
    await ctx.store.updateRun('r1', { status: 'completed', error: undefined, results: [result('/', 'pass'), result('/broken', 'error')] });
    const second = await (await ctx.visit('ann', '/dashboard/runs/r1')).text();
    expect(second).toContain('1 not compared');
    expect(second).toContain('<span class="mono">/broken</span>');
    expect(second).not.toContain('Save as baselines');
  });

  it('puts a page that did not load before new ones, with the reason, and still offers to save those', async () => {
    const down = { ...result('/broken', 'error'), error: 'page.goto: <Timeout>\nCall log: x' };
    executeInSandbox.mockResolvedValueOnce(sandboxAnswer([down, result('/', 'new')], [image('/', 'current', 1)]));
    await ctx.store.createRun(makeRun('r1', { projectId: 'p' }), 'ann');
    await executeRun(ctx.env, 'r1', ctx.store);
    const html = await (await ctx.visit('ann', '/dashboard/runs/r1')).text();
    expect(html).toContain('tabindex="-1">1 not compared</h1>');
    expect(html).toContain('<span class="badge err">1 not compared</span>');
    expect(html).toContain('<span class="mono">/broken</span> at 1440px (page.goto: &lt;Timeout&gt;).');
    expect(html).not.toContain('First run');
    expect(html).toContain('Save as baselines');
  });
});

it.runIf(nodeSqliteAvailable)('does not promise a new picture while the monitor is paused, to anybody', async () => {
  await ctx.store.createMonitor(makeMonitor({ projectId: 'p' }));
  executeInSandbox.mockResolvedValue(sandboxAnswer([result('/', 'new')], [image('/', 'current', 1)]));
  const { run } = await runMonitor(ctx.env, ctx.store, (await ctx.store.getMonitor('m'))!, new Date('2026-05-01'), async () => new Response('ok'));
  const page = `/dashboard/runs/${run.runId}`;
  await ctx.visit('ann', `${page}/approve`, { whole_run: '1' });
  await ctx.visit('ann', `${page}/take-back`, {});
  // Another run of the project shows the same line without the button.
  await ctx.store.updateRun(run.runId!, { status: 'failed', error: 'stopped' });
  expect(await (await ctx.visit('ann', page)).text()).toContain('The next check takes a new picture.');
  await ctx.store.updateMonitor('m', { enabled: false });
  for (const user of ['ann', 'bob']) {
    const html = await (await ctx.visit(user, page)).text();
    expect(html, user).not.toContain('The next check takes a new picture.');
    expect(html, user).toContain('Resume the monitor to take a new picture.');
  }
});
