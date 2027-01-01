import { afterEach, expect, it, vi } from 'vitest';
import type { DiffResult, FrontguardConfig, RunResult } from '../../src/core/types.js';
import { ConsoleReporter } from '../../src/report/console.js';
import { HTMLReporter } from '../../src/report/html.js';
import { JSONReporter } from '../../src/report/json.js';
import { renderComment } from '../../src/report/pr-comment.js';
import { cutPages, cutPagesNote } from '../../src/report/verdict.js';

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

// R-1092
it('says in every output that a page scrolls inside an element', () => {
  const run = result([undefined, 6300]);
  run.diffs[0]!.hiddenBelow = 1280;
  const said = 'only what shows without scrolling is checked: /p0 at 375px (1280 px more). Raise viewportHeight in your config by that much to check all of it.';
  expect(cutPagesNote(run)).toMatch(/^Only the first 5000 px.*\/p1 at 375px/);
  expect(cutPagesNote(run)).toContain(said);
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  void new JSONReporter().onComplete(run);
  expect((JSON.parse(log.mock.calls.join('')) as { diffs: { hiddenBelow?: number }[] }).diffs.map((diff) => diff.hiddenBelow)).toEqual([1280, undefined]);
});

it('names five pages at most, and says nothing when every page is whole', () => {
  expect(cutPagesNote(result(Array.from({ length: 7 }, () => 9000)))).toContain('/p4 at 375px (9000 px tall) and 2 more pages.');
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

// R-1433
it('names a page once with its widths, and every page in the report', () => {
  const run = result([]);
  run.diffs = Array.from({ length: 6 }, (_, page) => [375, 768].flatMap((viewport) => ['chromium', 'firefox'].map((browser, i) => ({
    ...result([7278 + i]).diffs[0]!, route: { path: `/p${page}` }, viewport, browser,
  } as DiffResult)))).flat();
  expect(cutPagesNote(run)).toContain('/p4 at 375px (7279 px tall) and 768px (7279 px tall) and 1 more page.');
  expect(cutPages(run)).toHaveLength(6);
  const html = new HTMLReporter().generateReport(run);
  expect(html).toContain('These go on below that: 6 pages, listed here. Raise maxHeight');
  expect(html).toContain('<li>/p5 at 375px (7279 px tall) and 768px (7279 px tall)</li>');
});
