/** R-1410: pages of which the screenshots show only a part. The CLI says so, and the service has to pass it on. */
import { beforeEach, expect, it, vi } from 'vitest';
import { parseSandboxCliOutput } from '../src/daytona-runner.js';
import { app } from '../src/index.js';
import { runVerdict } from '../src/outcome.js';
import { generateReportHtml } from '../src/report-html.js';
import { executeRun } from '../src/run-pipeline.js';
import { runMonitor } from '../src/scheduler.js';
import { image, makeMonitor, makeRun, result, sandboxAnswer, setupApp } from './helpers/d1-app.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';
import { hashKey } from '../src/auth/keys.js';

const executeInSandbox = vi.hoisted(() => vi.fn());
vi.mock('../src/daytona-runner.js', async (original) => ({ ...(await original<object>()), executeInSandbox }));

let ctx: Awaited<ReturnType<typeof setupApp>>;
const shot = (route: string, more: object) => ({ ...result(route, 'new'), ...more });
beforeEach(async () => {
  if (!nodeSqliteAvailable) return;
  ctx = await setupApp();
  await ctx.store.createApiKey({ keyHash: await hashKey('fg_ann'), userId: 'ann', name: 'k', createdAt: '2026-01-01T00:00:00Z' });
  executeInSandbox.mockImplementation(async () => sandboxAnswer([shot('/', { truncatedHeight: 7278 }), shot('/app', { hiddenBelow: 1558 })], [image('/', 'current', 1), image('/app', 'current', 1)]));
});
const text = async (path: string) => (await (await ctx.visit('ann', path)).text()).replace(/<[^>]+>/g, '').replace(/[\u2066-\u2069]/g, '');

it('reads both numbers from the answer of the CLI', () => {
  const row = { route: '/', viewport: 375, status: 'pass', diffPercentage: 0 };
  expect(parseSandboxCliOutput(JSON.stringify({ diffs: [{ ...row, truncatedHeight: 7278 }, { ...row, hiddenBelow: 1558 }, row] })).map((r) => [r.truncatedHeight, r.hiddenBelow])).toEqual([[7278, undefined], [undefined, 1558], [undefined, undefined]]);
});

it('says it in the verdict, and the run still passes', () => {
  const run = { status: 'completed' as const, results: [{ ...result('/', 'pass'), truncatedHeight: 7278 }, { ...result('/', 'pass'), browser: 'firefox', truncatedHeight: 7278 }] };
  const { conclusion, summary } = runVerdict(run);
  expect(conclusion).toBe('success');
  expect(summary).toContain('Only the top was checked of what is taller than a screenshot: `/` at 1440px (7278 px tall). A run from `POST /v1/run` or the GitHub App can check more with a larger `maxHeight`.');
  // R-1415: no advice that cannot be followed.
  expect(runVerdict({ ...run, maxHeight: 20_000 }).summary).toMatch(/7278 px tall\)\.$/);
  expect(generateReportHtml(makeRun('r', { ...run, maxHeight: 20_000 }))).not.toContain('can check more');
});

it.skipIf(!nodeSqliteAvailable)('takes the heights of a run, and says on its page what was not checked', async () => {
  const ask = (body: object) => app.request('/v1/run', { method: 'POST', headers: { Authorization: 'Bearer fg_ann', 'Content-Type': 'application/json' }, body: JSON.stringify({ url: 'https://example.com', ...body }) }, { ...ctx.env, ENVIRONMENT: 'production' });
  expect((await ask({ maxHeight: 0 })).status).toBe(400);
  expect((await ask({ viewportHeight: 10_001 })).status).toBe(400);
  const res = await ask({ maxHeight: 9000, viewportHeight: 2000 });
  expect(res.status).toBe(202);
  const { id } = (await res.json()) as { id: string };
  await vi.waitFor(async () => {
    if ((await ctx.store.getRun(id))!.status === 'queued') await executeRun(ctx.env, id, ctx.store);
    expect((await ctx.store.getRun(id))!.results).toHaveLength(2);
  });
  expect(executeInSandbox.mock.calls[0]![0]).toMatchObject({ maxHeight: 9000, viewportHeight: 2000 });
  expect(await ctx.store.getRun(id)).toMatchObject({ maxHeight: 9000, viewportHeight: 2000, results: [{ truncatedHeight: 7278 }, { hiddenBelow: 1558 }] });
  const page = await text(`/dashboard/runs/${id}`);
  expect(page).toContain('/ at 1440px (7278 px tall). A run from POST /v1/run or the GitHub App can check more with a larger maxHeight.');
  expect(page).toContain('/app at 1440px (1558 px more). A run from POST /v1/run or the GitHub App can check more with a larger viewportHeight');
});

it.skipIf(!nodeSqliteAvailable)('says it on the page of a monitor, which has no such settings', async () => {
  await ctx.store.createMonitor(makeMonitor({ routes: ['/', '/app'] }));
  await runMonitor(ctx.env, ctx.store, (await ctx.store.getMonitor('m'))!, new Date(), async () => new Response('ok'));
  const page = await text('/dashboard/monitors/m');
  expect(page).toContain('Only the top was checked of what is taller than a screenshot: / at 1440px (7278 px tall).');
  expect(page).not.toContain('can check more');
});
