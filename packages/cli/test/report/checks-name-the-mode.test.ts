/** With several modes, a line about one of them says which. */
import { afterEach, expect, it, vi } from 'vitest';
import type { FrontguardConfig, RunResult } from '../../src/core/types.js';
import { overflowReports } from '../../src/render/overflow-probe.js';
import { ConsoleReporter } from '../../src/report/console.js';
import { renderChecks } from '../../src/report/html-checks.js';
import { renderComment } from '../../src/report/pr-comment.js';

const place = { route: '/p', viewport: 375, browser: 'chromium' as const, mode: 'dark' };
const wide = { innerWidth: 375, scrollWidth: 500, elements: [{ selector: '#wide', overflowPx: 125, box: { x: 0, y: 0, width: 500, height: 10 } }] };
const result = {
  summary: { total: 1, passed: 1, regressions: 0, warnings: 0, newPages: 0, errors: 0 },
  diffs: [{ route: { path: '/p' }, viewport: 375, browser: 'chromium', mode: 'dark', status: 'pass', diffPercentage: 0 }],
  timing: { discovery: 0, render: 0, compare: 0, ai: 0, total: 0 },
  config: { baseUrl: 'http://localhost', viewports: [375], browsers: ['chromium'], threshold: 0.1, maxHeight: 5_000, outputDir: 'out' } as FrontguardConfig,
  textSnapshots: [{ ...place, kind: 'aria', status: 'mismatch', excerpt: 'was a now b' }],
  accessibility: [{ ...place, passes: 0, incomplete: 0, violations: [{ id: 'label', impact: 'critical', description: '', help: 'Name it', helpUrl: 'https://example.com', nodes: [{ target: ['#a'] }] }] }],
  horizontalOverflow: overflowReports([{ route: { path: '/p' }, viewport: 375, browser: 'chromium', mode: 'dark', horizontalOverflow: wide }]),
} as unknown as RunResult;

afterEach(() => vi.restoreAllMocks());

it('in the terminal, the comment and the report', () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  new ConsoleReporter().onComplete(result);
  // eslint-disable-next-line no-control-regex
  const printed = log.mock.calls.join('\n').replace(/\u001b\[[0-9;]*m/g, '');
  expect(printed).toContain('/p @ 375px [chromium dark]\n');
  expect(printed).toContain('/p @ 375px [chromium dark] scroll 500');
  const comment = renderComment(result);
  expect(comment).toMatch(/375 px, chromium, dark \|/);
  expect(comment).toMatch(/375 px, dark \| `?#wide/);
  const pages = Object.fromEntries(renderChecks(result).map(({ id, html }) => [id, html]));
  expect(pages['text-snapshots']).toContain('375 px, chromium, dark');
  expect(pages['overflow-section']).toContain('375 px, chromium, dark');
  expect(pages['a11y-section']).toContain('375 px, chromium, dark');
});
