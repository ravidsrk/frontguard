import { afterEach, expect, it, vi } from 'vitest';
import type { DiffResult, FrontguardConfig, RunResult } from '../../src/core/types.js';
import { ConsoleReporter } from '../../src/report/console.js';
import { JSONReporter } from '../../src/report/json.js';
import { renderComment } from '../../src/report/pr-comment.js';
import { cutPagesNote } from '../../src/report/verdict.js';

const result = (heights: (number | undefined)[]): RunResult => ({
  summary: { total: heights.length, passed: heights.length, regressions: 0, warnings: 0, newPages: 0, errors: 0 },
  diffs: heights.map((truncatedHeight, i): DiffResult => ({
    route: { path: `/p${i}` }, viewport: 375, browser: 'chromium', status: 'pass', diffPercentage: 0,
    ...(truncatedHeight ? { truncatedHeight } : {}),
  })),
  timing: { discovery: 0, render: 0, compare: 0, ai: 0, total: 0 },
  config: { baseUrl: 'http://localhost', viewports: [375], browsers: ['chromium'], threshold: 0.1, maxHeight: 5_000, outputDir: 'out' } as FrontguardConfig,
});
const note = 'Only the first 5000 px of a page are checked. These go on below that: /p0 at 375px (6300 px tall). Raise maxHeight in your config to check more of them.';

afterEach(() => vi.restoreAllMocks());

it('says in every output that the end of a page was not checked', () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const printed = (): string => log.mock.calls.map((call) => call.join(' ')).join('\n');

  new ConsoleReporter().onComplete(result([6300, undefined]));
  expect(printed()).toContain(note);
  log.mockClear();
  new JSONReporter().onComplete(result([6300, undefined]));
  const json = JSON.parse(printed()) as { diffs: { truncatedHeight?: number }[]; config: { maxHeight: number } };
  expect(json.diffs.map((diff) => diff.truncatedHeight)).toEqual([6300, undefined]);
  expect(json.config.maxHeight).toBe(5000);

  expect(renderComment(result([6300, undefined]))).toContain('Only the first 5000 px of a page');
});

it('names five pages at most, and says nothing when every page is whole', () => {
  expect(cutPagesNote(result(Array.from({ length: 7 }, () => 9000)))).toContain('/p4 at 375px (9000 px tall) and 2 more.');
  expect(cutPagesNote(result([undefined]))).toBeUndefined();
});

it('does not say to raise a limit that is the highest, and says that wide pages are cut sooner', () => {
  const highest = result([60_000]);
  highest.config = { ...highest.config, maxHeight: 50_000 };
  expect(cutPagesNote(highest)).not.toContain('Raise maxHeight');
  expect(cutPagesNote(highest)).not.toContain('where the page is wide');
  highest.diffs[0]!.viewport = 2560;
  expect(cutPagesNote(highest)).toContain('are checked, or fewer where the page is wide. These');
});

it('keeps the size beside a name in Arabic in its place', () => {
  const run = result([9000]);
  run.diffs[0]!.route.path = '/المنتجات';
  expect(cutPagesNote(run)).toContain('\u2068/المنتجات\u2069 at 375px');
});
