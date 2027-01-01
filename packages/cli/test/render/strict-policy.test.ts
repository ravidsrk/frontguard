/** A page that forbids inline styles is captured like any other, with its animations stopped. */
import { beforeEach, expect, it } from 'vitest';
import { buildConfig } from '../../src/cli/index.js';
import { runPipeline, updateBaselines } from '../../src/core/pipeline.js';
import { createPerfBudgetPlugin } from '../../src/plugins/perf-budgets.js';
import { app, quiet, setUp, start } from '../fixtures/page-app.js';

beforeEach(() => {
  start();
  const policy = "default-src 'self'; script-src 'self'";
  app.site = { '/': { text: 'Text', policy }, '/b': { text: 'More', policy } };
  setUp('routes');
});

it('saves and compares it', { timeout: 60_000 }, async () => {
  await updateBaselines(await buildConfig({}), quiet);
  const result = await runPipeline(await buildConfig({}), quiet);
  expect(result.diffs.map(({ status }) => status)).toEqual(['pass', 'pass']);
  expect(result.consoleErrors ?? []).toEqual([]);
});

// R-971: with a fixed clock, the page's own `performance` lists nothing.
it.each([false, true])('measures requests, weight and answer time of a page (freezeTime: %s)', { timeout: 60_000 }, async (freezeTime) => {
  app.site = { '/': { text: '<script src="/a.js"></script><script src="/b.js"></script>' }, '/a.js': {}, '/b.js': {} };
  const measured = { ...(await buildConfig({ routes: '/' })), freezeTime, plugins: [createPerfBudgetPlugin({ budgets: { maxRequests: 1, maxPageWeight: 0.01, ttfb: 0 } })] };
  const result = await runPipeline(measured, quiet);
  expect(result.perf?.[0]?.violations.map(({ metric }) => metric).sort()).toEqual(['maxPageWeight', 'maxRequests', 'ttfb']);
});
