/** R-1410: pages of which the screenshots show only a part. The CLI says so, and the service has to pass it on. */
import { beforeEach, expect, it, vi } from 'vitest';
import { parseSandboxCliOutput } from '../src/daytona-runner.js';
import { onlyInPart, partlyChecked, runVerdict } from '../src/outcome.js';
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

it('names three pages on request, each once', () => {
  const results = ['/a', '/b', '/c', '/d', '/e'].flatMap((route) => [375, 1440].map((viewport) => ({ ...result(route, 'pass', viewport), truncatedHeight: 7000 })));
  expect(partlyChecked(results, (route) => route, 3)).toEqual([expect.stringMatching(/\/c at 375px \(7000 px tall\) and 1440px \(7000 px tall\) and 2 more\.$/)]);
});
