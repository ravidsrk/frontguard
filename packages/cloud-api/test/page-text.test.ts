/** Names of pages that run from right to left, next to numbers and signs (R-790). */
import { expect, it } from 'vitest';
import { buildEmailHtml, buildSlackPayload } from '../src/alerts/index.js';
import { pagesInError, pagesNotChecked, pagesWithoutPicture } from '../src/dashboard/format.js';
import { renderMasksSettings, renderScreenshotComparison } from '../src/dashboard/render.js';
import { runVerdict } from '../src/outcome.js';
import { isolate } from '../src/page-text.js';
import { generateReportHtml } from '../src/report-html.js';
import { makeMonitor, makeRun, result } from './helpers/d1-app.js';

const arabic = '/المنتجات/صفحة';
const hebrew = '/מוצרים';
const error = { ...result(arabic, 'error'), error: 'HTTP 500' };
const run = makeRun('r', { status: 'completed', results: [result(hebrew, 'regression'), error], notChecked: [arabic, hebrew], notCheckedReasons: {} });
const shot = { id: 's', runId: 'r', route: hebrew, viewport: 1440, browser: 'chromium', type: 'diff' as const, r2Key: 'k', createdAt: run.createdAt };
const mask = { id: 'k', userId: 'ann', route: arabic, viewport: 1440, x: 1, y: 2, width: 3, height: 4, createdAt: run.createdAt };
const alert = { url: run.url, route: arabic, viewport: 1440, diffPercentage: 5, threshold: 0.05 };

it.each([
  ['the page of a run', renderScreenshotComparison('r', [shot], { run, sessioned: true })],
  ['the ignored regions', renderMasksSettings([mask])],
  ['the hosted report', generateReportHtml(run)],
  ['an email', buildEmailHtml(makeMonitor(), [alert])],
  ['what was not compared', pagesInError([error, { ...error, route: hebrew }]).join('')],
  ['what was not checked', pagesNotChecked(run).join('')],
  ['what has no picture', pagesWithoutPicture([error, { ...error, route: hebrew }], '')],
])('keep to themselves in %s', (_place, html) => {
  const names = [...html.matchAll(/(.{0,30}[^\u0590-\u06ff])\/[\u0590-\u06ff]/gsu)].map(([, before]) => before!);
  expect(names.length).toBeGreaterThan(0);
  for (const before of names) expect(before).toMatch(/<bdi[^>]*>$|\u2068$/);
});

it('keep to themselves in Slack and in a GitHub check', () => {
  expect(JSON.stringify(buildSlackPayload(makeMonitor(), [alert]))).toContain(`• \`\u2068${arabic}\u2069\` @ 1440px`);
  expect(runVerdict(run).summary).toContain(`- \u2068\`${arabic}\`\u2069 at 1440px`);
});

it('get no invisible sign when they run from left to right', () => {
  for (const name of ['/', '/über', '/製品', '/блог']) expect(isolate(name)).toBe(name);
  expect(isolate(arabic)).toBe(`\u2068${arabic}\u2069`);
});
