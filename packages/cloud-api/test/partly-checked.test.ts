/** R-1410: pages of which the screenshots show only a part. The CLI says so, and the service has to pass it on. */
import { beforeEach, expect, it, vi } from 'vitest';
import { parseSandboxCliOutput } from '../src/daytona-runner.js';
import { pagesCutOff } from '../src/dashboard/format.js';
import { NO_COMPARISON_ERROR, onlyInPart, runVerdict } from '../src/outcome.js';
import { executeRun } from '../src/run-pipeline.js';
import { runMonitor } from '../src/scheduler.js';
import { image, makeMonitor, makeRun, result, sandboxAnswer, setupApp } from './helpers/d1-app.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const executeInSandbox = vi.hoisted(() => vi.fn());
vi.mock('../src/daytona-runner.js', async (original) => ({ ...(await original<object>()), executeInSandbox }));

let ctx: Awaited<ReturnType<typeof setupApp>>;
const shot = (route: string, more: object) => ({ ...result(route, 'new'), ...more });
beforeEach(async () => {
  if (!nodeSqliteAvailable) return;
  ctx = await setupApp();
  executeInSandbox.mockImplementation(async () => sandboxAnswer([shot('/', { truncatedHeight: 7278 }), shot('/app', { hiddenBelow: 1558 })], [image('/', 'current', 1), image('/app', 'current', 1)]));
});
const text = async (path: string) => (await (await ctx.visit('ann', path)).text()).replace(/<[^>]+>/g, '').replace(/[\u2066-\u2069]/g, '');

it('reads both numbers from the answer of the CLI', () => {
  const row = { route: '/', viewport: 375, status: 'pass', diffPercentage: 0 };
  expect(parseSandboxCliOutput(JSON.stringify({ diffs: [{ ...row, truncatedHeight: 7278 }, { ...row, hiddenBelow: 1558 }, row] })).map((r) => [r.truncatedHeight, r.hiddenBelow])).toEqual([[7278, undefined], [undefined, 1558], [undefined, undefined]]);
});

it('says it in the verdict, and the run still passes', () => {
  const run = { status: 'completed' as const, results: [{ ...result('/', 'pass'), truncatedHeight: 7278 }, { ...result('/', 'pass'), browser: 'firefox', truncatedHeight: 7278 }, { ...result('/', 'pass', 375), truncatedHeight: 9000 }] };
  expect(runVerdict(run)).toMatchObject({ conclusion: 'success', title: 'No visual regressions', partlyChecked: 1 });
  expect(runVerdict(run).summary.replace(/[\u2066-\u2069]/g, '')).toMatch(/: `\/` at 1440px \(7278 px tall\) and 375px \(9000 px tall\)\.$/);
  // Also before there are baselines, when a person is asked to save the pictures (R-1430).
  const first = runVerdict({ status: 'failed', error: NO_COMPARISON_ERROR, results: [{ ...result('/', 'new'), truncatedHeight: 9000 }] });
  expect(first).toMatchObject({ firstRun: true, partlyChecked: 1, summary: expect.stringContaining('9000 px tall') });
  expect(onlyInPart(1)).toBe('Only a part of 1 page was checked, because it is taller than a screenshot or scrolls inside an element. The run names it.');
  expect(runVerdict({ status: 'completed', results: [result('/', 'pass')] })).not.toHaveProperty('partlyChecked');
});

it.skipIf(!nodeSqliteAvailable)('says it on the page of a run', async () => {
  await ctx.store.createRun(makeRun('r', { routes: [{ path: '/' }, { path: '/app' }] }), 'ann');
  await executeRun(ctx.env, 'r', ctx.store);
  const page = await text('/dashboard/runs/r');
  expect(page).toContain('/ at 1440px (7278 px tall).');
  expect(page).toContain('/app at 1440px (1558 px more).');
});

it.skipIf(!nodeSqliteAvailable)('says it on the page of a monitor', async () => {
  await ctx.store.createMonitor(makeMonitor({ routes: ['/', '/app'] }));
  await runMonitor(ctx.env, ctx.store, (await ctx.store.getMonitor('m'))!, new Date(), async () => new Response('ok'));
  const page = await text('/dashboard/monitors/m');
  expect(page).toContain('Only the top was checked of what is taller than a screenshot: / at 1440px (7278 px tall).');
  // Under the name of the monitor, and the run names all of them (R-1424).
  expect(page.indexOf('Only the top was checked')).toBeGreaterThan(page.indexOf('Run timeline'));
});

it('names every page on the run, the rest on a click, and ten in the text of a check (R-1426, R-1427)', () => {
  const many = Array.from({ length: 30 }, (_, i) => `/p${i}`);
  // Browsers draw a page a little higher or lower.
  const results = many.flatMap((route) => [375, 1440].flatMap((width) => [7278, 7311, 7290].map((truncatedHeight, i) => ({ ...result(route, 'pass', width), browser: ['chromium', 'firefox', 'webkit'][i]!, truncatedHeight }))));
  const [notice, ...others] = pagesCutOff(results);
  expect(others).toEqual([]);
  expect(notice).toContain('<summary>and 27 more pages</summary>');
  expect(notice!.match(/7311 px tall/g)).toHaveLength(60);
  expect(notice).not.toContain('7278');
  for (const route of many) expect(notice).toContain(`>${route}<`);
  const { summary } = runVerdict({ status: 'completed', results });
  expect(summary).toMatch(/`\/p9`\S* at 375px \(7311 px tall\) and 1440px \(7311 px tall\) and 20 more pages\.$/);
});
