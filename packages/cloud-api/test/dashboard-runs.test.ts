/** Runs in the browser dashboard, on the real database: what is listed, accepted and rejected. */
import { afterEach, beforeEach, describe as describeBase, expect, it, vi } from 'vitest';
import { approveRun, rejectRun } from '../src/approve-run.js';
import { executeRun } from '../src/run-pipeline.js';
import { runMonitor } from '../src/scheduler.js';
import { pagesNotChecked } from '../src/dashboard/format.js';
import { renderScreenshotComparison } from '../src/dashboard/render.js';
import { BASELINE_GONE } from '../src/expected-pages.js';
import { NO_COMPARISON_ERROR } from '../src/outcome.js';
import { generateReportHtml } from '../src/report-html.js';
import { hashKey } from '../src/auth/keys.js';
import { app } from '../src/index.js';
import { image, makeMonitor, makeRun, result, sandboxAnswer, setupApp } from './helpers/d1-app.js';
import { formsOf, press } from './helpers/forms.js';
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
  vi.spyOn(ctx.store, 'addScreenshots').mockRejectedValueOnce(new Error('D1 down'));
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
    expect(await (await ctx.visit('ann', '/dashboard/runs/r/report')).text()).toContain('<h1>1 of 1 screenshot regressed</h1>');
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
      expect(html).toContain('2 pages not checked, because the app answered HTTP 404: <bdi class="mono">/old</bdi>, <bdi class="mono">/gone');
      expect(html).toContain('1 page not checked, because a plugin took it out: <bdi class="mono">/&lt;b&gt;</bdi>.');
      expect(html).not.toContain('abc');
    }
    expect(report).toMatch(/<h1><span[^>]*>Nothing failed,<\/span> <span[^>]*>3 pages not checked<\/span><\/h1>/);
    expect(page.replace(/<[^>]*>/g, '')).toContain('Nothing failed, 3 pages not checked');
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
    expect(second).toContain('<bdi class="mono">/broken</bdi>');
    expect(second).not.toContain('Save as baselines');
  });

  const mixed = async (results: Array<ReturnType<typeof result>>, over = {}) => {
    await finishedRun('r1', 'regression', pictures);
    await ctx.store.updateRun('r1', { status: 'completed', error: undefined, results, ...over });
    return (await ctx.visit('ann', '/dashboard/runs/r1')).text();
  };
  const titleOf = (html: string) => /<h1[^>]*>(.*?)<\/h1>/.exec(html)![1]!.replace(/<[^>]*>/g, '');

  it('counts every page that was not compared, whatever else is in the title', async () => {
    const results = [result('/', 'regression'), result('/broken', 'error'), result('/lost', 'error'), result('/later', 'new')];
    expect(titleOf(await mixed(results))).toBe('1 change to look at, 2 not compared, 1 new');
    await press(ctx.visit, 'ann', '/dashboard/runs/r1', 'Accept selected');
    const html = await (await ctx.visit('ann', '/dashboard/runs/r1')).text();
    expect(titleOf(html)).toBe('Accepted as the new baselines, 2 not compared');
  });

  it('has the same words for a title as the report', () => {
    const run = (results: Array<ReturnType<typeof result>>, over = {}) => ({ ...makeRun('r'), status: 'completed' as const, results, ...over });
    const cases: Array<[ReturnType<typeof run>, string]> = [
      [run([result('/', 'error'), result('/x', 'new')]), '1 not compared, 1 new'],
      [run([result('/', 'new')], { status: 'failed', error: NO_COMPARISON_ERROR }), 'Nothing to compare with yet'],
      [run([result('/', 'pass')], { notChecked: ['/old', '21 more linked pages'] }), 'Nothing failed, 22 pages not checked'],
      [run([result('/', 'pass')]), 'Everything looks the same'],
      [run([], { status: 'failed', error: 'x', results: null }), 'This run failed'],
      [run([], { status: 'running', results: null }), 'Taking screenshots'],
    ];
    for (const [it, title] of cases) {
      const picture = it.error === NO_COMPARISON_ERROR || it.results?.[1] ? [{ id: 's', runId: 'r', route: it.results!.at(-1)!.route, viewport: 1440, browser: 'chromium', type: 'current' as const, r2Key: 'k', createdAt: '' }] : [];
      expect(titleOf(renderScreenshotComparison('r', picture, { sessioned: true, run: it }))).toBe(title);
      expect(titleOf(generateReportHtml(it))).toBe(title);
    }
  });

  it('is not green when every page is new', async () => {
    const html = await mixed([result('/', 'new'), result('/x', 'new')]);
    expect(html).toContain('<span class="badge new">2 new</span>');
    expect(html).not.toContain('No regressions');
  });

  it('says a reason once for all its pages, and names some of them', async () => {
    const down = Array.from({ length: 45 }, (_, i) => ({ ...result(`/p${i}`, 'error'), error: `page.goto: net::ERR_CONNECTION_REFUSED at https://example.com/p${i}\nCall log: x` }));
    const gone = ['/a', '/b'].map((route) => ({ ...result(route, 'error'), error: BASELINE_GONE }));
    const html = await mixed([...down, ...gone, { ...result('/c', 'error'), error: 'HTTP 500' }]);
    const notices = [...html.matchAll(/<p class="notice">(.*?)<\/p>/g)].map(([, text]) => text!.replace(/<[^>]+>/g, ''));
    expect(notices).toEqual([
      expect.stringMatching(/^45 not compared\. page\.goto: net::ERR_CONNECTION_REFUSED\. \/p0 at 1440px, .*\/p19 at 1440px and 25 more\.$/),
      `2 not compared. The same for each: ${BASELINE_GONE} /a at 1440px, /b at 1440px.`,
      'Not compared: /c at 1440px. HTTP 500.',
    ]);
  });

  it('counts the pages that one entry stands for, and gives a reason that is about one page to each', () => {
    const reasons = { '/a': 'a plugin took it out', '/b': 'a plugin took it out', '/c': 'the crawl stops after 5 addresses', '21 more linked pages': 'the crawl stops after 5 addresses' };
    const notes = pagesNotChecked({ notChecked: Object.keys(reasons), notCheckedReasons: reasons }).map((note) => note.replace(/<[^>]+>/g, ''));
    expect(notes).toEqual([
      '2 pages not checked, each because a plugin took it out: /a, /b.',
      '22 pages not checked, because the crawl stops after 5 addresses: /c, 21 more linked pages.',
    ]);
  });

  it('offers nothing to save on the first try of a check, and leads to the last one', async () => {
    await ctx.store.createMonitor(makeMonitor({ routes: ['/', '/c'] }));
    const check = async (day: number) => (await runMonitor(ctx.env, ctx.store, (await ctx.store.getMonitor('m'))!, new Date(Date.UTC(2026, 4, day)), async () => new Response('ok'))).run;
    executeInSandbox.mockResolvedValueOnce(sandboxAnswer([result('/', 'new'), result('/c', 'new')], ['/', '/c'].map((page) => image(page, 'current', 1))));
    const { runId: good } = await check(1);
    await rejectRun(ctx.store, (await ctx.store.getRun(good!))!, 'ann');
    executeInSandbox.mockImplementation(async () => sandboxAnswer([result('/', 'new'), { ...result('/c', 'error'), error: 'HTTP 404' }], [image('/', 'current', 1)]));
    const run = await check(2);
    const [first] = (await ctx.store.listRuns('ann')).filter(({ id }) => id !== run.runId && id !== good);
    const html = await (await ctx.visit('ann', `/dashboard/runs/${first!.id}`)).text();
    expect(html).toContain(`nothing can be saved here. <a href="/dashboard/runs/${run.runId}">Look at the last try</a>`);
    expect(formsOf(html)).toEqual([]);
    expect(html).not.toContain('Select it to save');
    expect(await approveRun(ctx.store, first!, 'ann')).toMatchObject({ approved: false, reason: expect.stringContaining('not in the history of its monitor') });
    expect(formsOf(await (await ctx.visit('ann', `/dashboard/runs/${run.runId}`)).text())).toHaveLength(1);
    // In a project its pictures are baselines like those of any other run.
    await ctx.store.updateMonitor('m', { projectId: 'p' });
    const next = await check(3);
    const [tried] = (await ctx.store.listProjectRuns('p')).filter(({ id }) => id !== next.runId);
    expect(await approveRun(ctx.store, tried!, 'ann', { saveNotCompared: true })).toMatchObject({ approved: true });
  });

  it('offers nothing to save on a check of an earlier address, and says why (R-595)', async () => {
    await ctx.store.createApiKey({ keyHash: await hashKey('fg_ann'), userId: 'ann', name: 'k', createdAt: '2026-01-01T00:00:00Z' });
    await ctx.store.createMonitor(makeMonitor());
    const check = async (day: number) => (await runMonitor(ctx.env, ctx.store, (await ctx.store.getMonitor('m'))!, new Date(Date.UTC(2026, 4, day)), async () => new Response('ok'))).run.runId!;
    executeInSandbox.mockResolvedValueOnce(sandboxAnswer([result('/', 'new')], [image('/', 'current', 1)]));
    const first = await check(1);
    await press(ctx.visit, 'ann', `/dashboard/runs/${first}`, 'Save as baselines');
    executeInSandbox.mockResolvedValueOnce(sandboxAnswer([result('/', 'regression')], pictures));
    const changed = await check(2);
    await ctx.store.updateMonitor('m', { url: 'https://other.example' });
    for (const id of [first, changed]) {
      const html = await (await ctx.visit('ann', `/dashboard/runs/${id}`)).text();
      expect(html).toContain('<p class="notice">This check is of an earlier address of its monitor, so nothing would be compared with its pictures.</p>');
      expect(formsOf(html)).toEqual([]);
      expect(html).not.toMatch(/Accepted as the new baselines|Take back|Select it to save/);
      const res = await app.request(`/v1/baselines/${id}/approve`, { method: 'POST', headers: { Authorization: 'Bearer fg_ann', 'Content-Type': 'application/json' }, body: JSON.stringify({ confirmHumanReview: true }) }, { ...ctx.env, ENVIRONMENT: 'production' } as never);
      expect([res.status, ((await res.json()) as { error: string }).error]).toEqual([409, expect.stringContaining('an earlier address of its monitor')]);
    }
    const diff = (await ctx.store.listScreenshots(changed)).find((shot) => shot.type === 'diff')!;
    const viewer = await (await ctx.visit('ann', `/dashboard/runs/${changed}/diffs/${diff.id}`)).text();
    expect(viewer).toContain('earlier address of its monitor');
    expect(formsOf(viewer).flatMap(({ buttons }) => buttons.map(({ text }) => text))).toEqual(['Save region']);
    expect((await ctx.visit('ann', `/dashboard/runs/${changed}/approve`, { diff_ids: diff.id })).status).toBe(409);
    expect((await ctx.visit('ann', `/dashboard/runs/${changed}/diffs/${diff.id}/reject`, {})).status).toBe(409);
    // In a project its pictures are baselines like those of any other run.
    await ctx.store.updateMonitor('m', { projectId: 'p' });
    executeInSandbox.mockResolvedValueOnce(sandboxAnswer([result('/', 'new')], [image('/', 'current', 1)]));
    const ofProject = await check(3);
    await ctx.store.updateMonitor('m', { url: 'https://third.example' });
    expect(formsOf(await (await ctx.visit('ann', `/dashboard/runs/${ofProject}`)).text())).toHaveLength(1);
  });

  it('puts a page that did not load before new ones, with the reason, and still offers to save those', async () => {
    const down = { ...result('/broken', 'error'), error: 'page.goto: <Timeout>\nCall log: x' };
    executeInSandbox.mockResolvedValueOnce(sandboxAnswer([down, result('/', 'new')], [image('/', 'current', 1)]));
    await ctx.store.createRun(makeRun('r1', { projectId: 'p' }), 'ann');
    await executeRun(ctx.env, 'r1', ctx.store);
    const html = await (await ctx.visit('ann', '/dashboard/runs/r1')).text();
    expect(titleOf(html)).toBe('1 not compared, 1 new');
    expect(html).toContain('<dt>Run</dt><dd><span><span class="badge err">1 not compared</span> <span class="badge new">1 new</span></span></dd>');
    expect(html).toContain('<bdi class="mono">/broken</bdi> at 1440px. page.goto: &lt;Timeout&gt;.');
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

it.runIf(nodeSqliteAvailable)('says after an approval that the check on GitHub has to run again, only where one failed', async () => {
  const github = { owner: 'acme', repo: 'shop', prNumber: 7, commitSha: 'abc' };
  const read = async (id: string) => (await ctx.visit('ann', `/dashboard/runs/${id}`)).text();
  const link = '<a href="https://github.com/acme/shop/pull/7/checks" rel="noreferrer">Run the check again on GitHub</a>';
  await finishedRun('r1', 'regression', pictures, { github });
  await finishedRun('r2', 'regression');
  expect(await read('r1')).not.toContain(link);
  for (const id of ['r1', 'r2']) await press(ctx.visit, 'ann', `/dashboard/runs/${id}`, 'Accept selected');
  expect(await read('r1')).toContain(link);
  expect(await read('r2')).not.toContain('on GitHub');
});

it.runIf(nodeSqliteAvailable)('says on the page of a monitor why its last check failed', async () => {
  await ctx.store.createMonitor(makeMonitor());
  executeInSandbox.mockResolvedValue(sandboxAnswer([{ ...result('/', 'error'), error: 'HTTP 500 <b>' }], []));
  const { run } = await runMonitor(ctx.env, ctx.store, (await ctx.store.getMonitor('m'))!, new Date('2026-05-01'), async () => new Response('ok'));
  const html = await (await ctx.visit('ann', '/dashboard/monitors/m')).text();
  expect(html).toContain('The last check failed. 1 of 1 screenshot could not be compared: / (HTTP 500 &lt;b&gt;)');
  expect(html).toContain(`<a href="/dashboard/runs/${run.runId}">Look at that run</a>`);
});

describe('a page that was not compared, beside one that was', () => {
  const routes = [{ path: '/' }, { path: '/cart' }];
  const hours = { r1: 1, r2: 2, r3: 3 };
  async function shopRun(id: keyof typeof hours, results: string[], images: Array<ReturnType<typeof image>>) {
    executeInSandbox.mockResolvedValueOnce(sandboxAnswer([result('/', results[0]!), result('/cart', results[1]!)], images));
    await ctx.store.createRun(makeRun(id, { projectId: 'p', routes, createdAt: `2026-05-01T0${hours[id]}:00:00Z` }), 'ann');
    await executeRun(ctx.env, id, ctx.store);
    return (await ctx.store.getRun(id))!;
  }
  /** The byte of each picture that the next run is compared with. */
  const baselines = async () =>
    Object.fromEntries((await ctx.store.listProjectBaselineScreenshots('p')).map((shot) => [shot.route, ctx.bucket.images.get(shot.r2Key)?.[0]]));
  const change = [image('/', 'baseline', 1), image('/', 'current', 2), image('/', 'diff', 3)];
  /** The baseline of the cart is gone, so its new picture was compared with nothing. The home page differs. */
  async function lostCart() {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await shopRun('r1', ['new', 'new'], [image('/', 'current', 1), image('/cart', 'current', 1)]);
    await approveRun(ctx.store, (await ctx.store.getRun('r1'))!, 'ann');
    for (const key of ctx.bucket.images.keys()) if (key.includes('/cart-')) ctx.bucket.images.delete(key);
    return shopRun('r2', ['regression', 'new'], [...change, image('/cart', 'current', 9)]);
  }
  const page = '/dashboard/runs/r2';
  const read = async () => (await ctx.visit('ann', page)).text();

  it('is not saved by accepting the difference of the other', async () => {
    expect((await lostCart()).results![1]!.error).toContain('is gone from the image storage');
    await press(ctx.visit, 'ann', page, 'Accept selected', (label) => label.startsWith('Select'));
    expect(await baselines()).toEqual({ '/': 2, '/cart': undefined });
    // It is still offered, and the page does not say that all is done.
    const html = await read();
    expect(html).toContain('1 page without a saved baseline');
    expect(formsOf(html)[0]!.choices.map(({ label }) => label)).toContain('Save /cart @ 1440px as its baseline');
    await press(ctx.visit, 'ann', page, 'Accept selected', (label) => label.startsWith('Save'));
    expect(await baselines()).toEqual({ '/': 2, '/cart': 9 });
    expect(await read()).toContain('Accepted as the new baselines');
  });

  it('is saved alone, and leaves the difference open', async () => {
    await lostCart();
    await press(ctx.visit, 'ann', page, 'Accept selected', (label) => label.startsWith('Save'));
    expect(await baselines()).toEqual({ '/': 1, '/cart': 9 });
    expect(await read()).toContain('1 change to look at');
    // A no to the difference is not about the cart.
    const [diff] = (await ctx.store.listScreenshots('r2')).filter((shot) => shot.type === 'diff');
    await ctx.visit('ann', `${page}/diffs/${diff!.id}/reject`, {});
    expect(await baselines()).toEqual({ '/': 1, '/cart': 9 });
    await press(ctx.visit, 'ann', page, 'Take back 1 saved page', () => false);
    expect(await baselines()).toEqual({ '/': 1, '/cart': undefined });
  });

  it('is saved with the difference when both are chosen', async () => {
    await lostCart();
    await press(ctx.visit, 'ann', page, 'Accept selected');
    expect(await baselines()).toEqual({ '/': 2, '/cart': 9 });
  });

  it('is left out by an approval over the API, which says so, unless it is asked for', async () => {
    await lostCart();
    await ctx.store.createApiKey({ keyHash: await hashKey('fg_ann'), userId: 'ann', name: 'k', createdAt: '2026-01-01T00:00:00Z' });
    const approve = async (body: unknown) => {
      const headers = { Authorization: 'Bearer fg_ann', 'Content-Type': 'application/json' };
      const res = await app.request('/v1/baselines/r2/approve', { method: 'POST', headers, body: JSON.stringify(body) }, { ...ctx.env, ENVIRONMENT: 'production' });
      return res.json();
    };
    expect(await approve({})).toEqual({ approved: true, runId: 'r2', notSaved: [{ route: '/cart', viewport: 1440, browser: 'chromium' }] });
    expect(await baselines()).toEqual({ '/': 2, '/cart': undefined });
    expect(await approve({ saveNotCompared: true })).toEqual({ approved: true, runId: 'r2', notSaved: [] });
    expect(await baselines()).toEqual({ '/': 2, '/cart': 9 });
  });

  it('is offered like that when it is new and only the last difference was accepted on its own page', async () => {
    await shopRun('r1', ['new', 'error'], [image('/', 'current', 1)]);
    await approveRun(ctx.store, (await ctx.store.getRun('r1'))!, 'ann');
    await shopRun('r2', ['regression', 'new'], [...change, image('/cart', 'current', 9)]);
    await ctx.visit('ann', `${page}/diffs/${await diffOf('r2')}/accept`, {});
    expect(await baselines()).toEqual({ '/': 2 });
    await press(ctx.visit, 'ann', page, 'Accept selected', (label) => label.startsWith('Save'));
    expect(await baselines()).toEqual({ '/': 2, '/cart': 9 });
  });
});

describe('a run of a monitor with pages that somebody said no to', () => {
  it('says "not compared" in the list of recent runs and on its page', async () => {
    await ctx.store.createMonitor(makeMonitor({ routes: ['/', '/later'] }));
    executeInSandbox.mockResolvedValue(sandboxAnswer([result('/', 'new'), result('/later', 'new')], [image('/', 'current', 1), image('/later', 'current', 1)]));
    await runMonitor(ctx.env, ctx.store, (await ctx.store.getMonitor('m'))!, new Date('2026-05-01T00:00:00Z'));
    const runId = (await ctx.store.listMonitorRuns('m'))[0]!.runId!;
    const badges = async () => {
      const list = await (await ctx.visit('ann', '/dashboard')).text();
      const page = await (await ctx.visit('ann', `/dashboard/runs/${runId}`)).text();
      return [/<ul class="lines">.*?(<span class="badge.*?)<\/li>/s.exec(list)![1]!, /<dt>Run<\/dt><dd>(.*?)<\/dd>/s.exec(page)![1]!].map((html) => html.replace(/<[^>]*>/g, '').trim());
    };
    expect(await badges()).toEqual(['First run', 'First run']);
    await rejectRun(ctx.store, (await ctx.store.getRun(runId))!, 'ann');
    expect(await badges()).toEqual(['2 not compared', '2 not compared']);
  });
});
