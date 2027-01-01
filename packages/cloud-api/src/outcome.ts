/**
 * One way to read a run's results, shared by check runs, monitors, metrics and
 * the dashboard, so they cannot disagree about what a regression is.
 *
 * The words follow the CLI: `regression` is a diff over the threshold,
 * `changed` is a diff under it, and `error` means the page was not compared.
 *
 * @module outcome
 */

import { cut, isolate } from './page-text.js';
import { count } from './count.js';
import type { Run, RunResult } from './types.js';

/** The error of a run that took screenshots and had no baseline for any of them. */
export const NO_COMPARISON_ERROR = 'Run finished without a baseline comparison';
/** A check of a monitor that never had a result. {@link TRIED_AGAIN} belongs to it only while another check follows. */
export const CHECK_NOT_FINISHED = 'The check did not finish. It began twice and was interrupted each time.';
export const TRIED_AGAIN = 'It is tried again at the next check.';
/** The error of a run whose Worker ended before it had a result. */
export const STALE_RUN_ERROR = 'The run was interrupted before it finished. It does not count against your quota.';
/** The error of a run that somebody deleted while it was queued. */
export const DELETED_RUN_ERROR = 'The run was deleted before it began. It does not count against your quota.';
/** The error of a run that somebody deleted while it was running. Its images are gone, so its results say nothing. */
export const DELETED_RUNNING_ERROR = 'The run was deleted before it finished.';

/** How many of a run's results fall into each group. */
export interface ResultCounts {
  total: number;
  regressions: number;
  /** Diffs under the threshold. */
  warnings: number;
  /** Pages that were not captured or not compared. */
  errors: number;
}

export function isRegression(result: Pick<RunResult, 'status'>): boolean {
  return result.status === 'regression';
}

/** The page was compared, and looks different, whether or not that is enough to fail. */
export const isChange = (result: Pick<RunResult, 'status'>): boolean => isRegression(result) || result.status === 'changed' || result.status === 'warning';

export function isResultError(result: Pick<RunResult, 'status'>): boolean {
  return result.status === 'error' || result.status === 'failed';
}

/** Captured for the first time, so there was nothing to compare it with. */
export const isNewPage = (result: Pick<RunResult, 'status'>): boolean => result.status === 'new' || result.status === 'new_baseline';

/** Why a page was not compared, in one line: the browser adds a log that nobody needs here. */
export const errorReason = (result: Pick<RunResult, 'error'>): string => cut((result.error ?? '').trim().split('\n')[0]!, 200);

/** Statuses that mean a page was compared with a baseline. `new` / `new_baseline` are no comparison. */
const COMPARISON_STATUSES = new Set(['pass', 'changed', 'regression', 'unchanged', 'warning', 'flaky']);

/** Whether the page was compared with a baseline. It was not when it is a first picture or an error. */
export function isBaselineComparison(result: { status?: string; comparisonMethod?: string }): boolean {
  if (result.comparisonMethod === 'pixelmatch' || result.comparisonMethod === 'byte-identical') return true;
  return result.status != null && COMPARISON_STATUSES.has(result.status);
}

export function countResults(results: ReadonlyArray<Pick<RunResult, 'status'>> | null | undefined): ResultCounts {
  const rows = results ?? [];
  return {
    total: rows.length,
    regressions: rows.filter(isRegression).length,
    warnings: rows.filter((r) => isChange(r) && !isRegression(r)).length,
    errors: rows.filter(isResultError).length,
  };
}

/** What a finished run means, for everything that tells a person about it. `GET /v1/runs/:id` returns it. */
export interface RunVerdict extends ResultCounts {
  /** `neutral`: nothing was compared, and there is no baseline yet for any of the pages. */
  conclusion: 'success' | 'failure' | 'neutral';
  /** Nothing was compared, only because no baselines are saved yet. */
  firstRun: boolean;
  /** One short line. */
  title: string;
  /** A few plain sentences in Markdown, with the pages that were not compared and why. */
  summary: string;
  /** Pages of which the screenshots show only a part. */
  partlyChecked?: number;
}

type Judged = Pick<Run, 'status' | 'error' | 'hasBaseline'> & { results?: ReadonlyArray<Pick<RunResult, 'status'> & Partial<RunResult>> | null };

/**
 * A regression, or a page that could not be compared, comes before everything else: a page that did
 * not load may have a baseline, so such a run is no first run. A run that failed as a whole blocks as soon
 * as there is a baseline: nobody knows whether the pages still look like it.
 */
export function runVerdict(run: Judged): RunVerdict {
  const counts = countResults(run.results);
  const { total, regressions, errors } = counts;
  const firstRun = run.status === 'failed' && run.error === NO_COMPARISON_ERROR && errors === 0;
  const failed = run.status === 'failed';
  const conclusion = regressions + errors > 0 || (failed && run.hasBaseline) ? 'failure' : failed ? 'neutral' : 'success';
  const title = verdictTitle({ ...counts, firstRun, conclusion });
  const inPart = new Set((run.results ?? []).filter((r) => (r.truncatedHeight || r.hiddenBelow) && !isResultError(r)).map((r) => r.route)).size;
  const partly = inPart > 0 ? { partlyChecked: inPart } : {};
  const notes = partlyChecked(run.results, (route) => isolate(code(route)));
  if (firstRun) {
    const summary = ['Open the run and save the screenshots as baselines. Later runs are compared with them.', ...notes].join('\n\n');
    return { ...counts, conclusion, firstRun, title, summary, ...partly };
  }
  if (failed && (run.error === DELETED_RUN_ERROR || run.error === DELETED_RUNNING_ERROR)) {
    const summary = 'Somebody deleted this run before it had a result. Start another one.';
    return { ...counts, conclusion, firstRun, title: 'Nothing was compared, because the run was deleted', summary };
  }
  if (failedAsAWhole({ ...counts, conclusion, firstRun })) {
    const reason = (run.error ?? 'unknown error').replace(/\.$/, '');
    return { ...counts, conclusion, firstRun, title, summary: `${title}: ${reason}.\n\n${WHOLE_FAILURE_HELP}` };
  }
  const found =
    regressions > 0
      ? `Frontguard found ${count(regressions, 'visual regression')} in ${count(total, 'screenshot')}.`
      : errors === 0
        ? `Frontguard found no visual regressions in ${count(total, 'screenshot')}.`
        : '';
  const notCompared = errors > 0 ? `${errors} of ${count(total, 'screenshot')} could not be compared.` : '';
  const others =
    run.error === NO_COMPARISON_ERROR && total > errors
      ? 'The other screenshots are new. Open the run to save them as baselines.'
      : '';
  const summary = [[found, notCompared].filter(Boolean).join(' '), failedPages(run), others, ...notes].filter(Boolean).join('\n\n');
  return { ...counts, conclusion, firstRun, title, summary, ...partly };
}

/** The same without the names, for a message. */
export const onlyInPart = (pages: number): string =>
  `Only a part of ${count(pages, 'page')} was checked, because ${pages === 1 ? 'it is' : 'they are'} taller than a screenshot or ${pages === 1 ? 'scrolls' : 'scroll'} inside an element. The run names ${pages === 1 ? 'it' : 'them'}.`;

export const morePages = (pages: number): string => `${pages} more page${pages === 1 ? '' : 's'}`;

/** The first {@link MAX_NAMED}, and how many there are more. */
const firstFew = (names: string[]): string => names.slice(0, MAX_NAMED).join(', ') + (names.length > MAX_NAMED ? ` and ${morePages(names.length - MAX_NAMED)}` : '');

/** Names the pages of which the screenshots show only a part. No picture fails because of that. `name` writes a page, `list` all of them. */
export function partlyChecked(results: Judged['results'], name: (route: string) => string, list: (names: string[]) => string = firstFew): string[] {
  const pagesWith = (height: 'truncatedHeight' | 'hiddenBelow', unit: string): string => {
    // Each page with its widths. Browsers can draw it a little higher or lower, and the highest counts.
    const pages = new Map<string, Map<number | undefined, number>>();
    for (const r of results ?? []) {
      const pixels = r[height];
      if (!pixels || isResultError(r)) continue;
      const widths = pages.get(r.route ?? '') ?? new Map<number | undefined, number>();
      pages.set(r.route ?? '', widths.set(r.viewport, Math.max(pixels, widths.get(r.viewport) ?? 0)));
    }
    return list([...pages].map(([route, widths]) => `${name(route)} at ${[...widths].map(([width, pixels]) => `${width}px (${pixels} px ${unit})`).join(' and ')}`));
  };
  const [cutOff, inside] = [pagesWith('truncatedHeight', 'tall'), pagesWith('hiddenBelow', 'more')];
  return [
    ...(cutOff ? [`Only the top was checked of what is taller than a screenshot: ${cutOff}.`] : []),
    ...(inside ? [`Only what shows without scrolling was checked where a part of the page scrolls by itself: ${inside}.`] : []),
  ];
}

const code = (text: string): string => `\`${text.replaceAll('`', '')}\``;

const WHOLE_FAILURE_HELP =
  'So this result says nothing about how the pages look. The problem is with the Frontguard service, or with the site that it opens. ' +
  'Start the run again. If it fails again, check that the site opens in a browser.';

/** Whether a finished run ended without a result for any page, for another reason than that there are no baselines. */
export function failedAsAWhole(v: Pick<RunVerdict, 'conclusion' | 'firstRun' | 'regressions' | 'errors'>): boolean {
  return !v.firstRun && (v.conclusion === 'neutral' || (v.conclusion === 'failure' && v.regressions + v.errors === 0));
}

/** The verdict in a few words. */
export function verdictTitle(
  v: Pick<RunVerdict, 'regressions' | 'warnings' | 'errors'> & Partial<Pick<RunVerdict, 'firstRun' | 'conclusion'>>,
): string {
  if (v.firstRun) return 'First run, nothing to compare with yet';
  if (v.regressions > 0) {
    return count(v.regressions, 'visual regression') + (v.errors > 0 ? `, ${count(v.errors, 'screenshot')} not compared` : '');
  }
  if (v.errors > 0) return `${count(v.errors, 'screenshot')} could not be compared`;
  if (v.conclusion === 'neutral' || v.conclusion === 'failure') return 'Nothing was compared, because the run failed';
  if (v.warnings > 0) return `${count(v.warnings, 'small visual change')}, no regressions`;
  return 'No visual regressions';
}

/** How many pages the summary names. */
const MAX_NAMED = 10;

/** One line of Markdown for each page that gives a reason why it was not compared. */
function failedPages(run: Judged): string {
  const failed = (run.results ?? []).filter((r) => isResultError(r) && errorReason(r));
  const lines = failed.slice(0, MAX_NAMED).map((r) => `- ${isolate(code(r.route ?? ''))} at ${r.viewport}px: ${code(errorReason(r))}`);
  return [...lines, ...(failed.length > MAX_NAMED ? [`- and ${failed.length - MAX_NAMED} more`] : [])].join('\n');
}
