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
  if (firstRun) {
    const summary = 'Open the run and save the screenshots as baselines. Later runs are compared with them.';
    return { ...counts, conclusion, firstRun, title, summary };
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
  const summary = [[found, notCompared].filter(Boolean).join(' '), failedPages(run), others, ...partlyChecked(run.results, (route) => isolate(code(route)))].filter(Boolean).join('\n\n');
  const inPart = new Set((run.results ?? []).filter((r) => (r.truncatedHeight || r.hiddenBelow) && !isResultError(r)).map((r) => r.route)).size;
  return { ...counts, conclusion, firstRun, title, summary, ...(inPart > 0 ? { partlyChecked: inPart } : {}) };
}

/** The same without the names, for a message. */
export const onlyInPart = (pages: number): string =>
  `Only a part of ${count(pages, 'page')} was checked, because ${pages === 1 ? 'it is' : 'they are'} taller than a screenshot or ${pages === 1 ? 'scrolls' : 'scroll'} inside an element. The run names ${pages === 1 ? 'it' : 'them'}.`;

/** Names the pages of which the screenshots show only a part. No picture fails because of that. `name` writes a page. */
export function partlyChecked(results: Judged['results'], name: (route: string) => string, maxNamed = MAX_NAMED): string[] {
  const list = (height: 'truncatedHeight' | 'hiddenBelow', unit: string) => {
    // Each page with its widths, whatever the browser.
    const pages = new Map<string, Set<string>>();
    for (const r of results ?? []) {
      if (!r[height] || isResultError(r)) continue;
      const route = r.route ?? '';
      pages.set(route, (pages.get(route) ?? new Set()).add(`${r.viewport}px (${r[height]} px ${unit})`));
    }
    const named = [...pages].slice(0, maxNamed).map(([route, widths]) => `${name(route)} at ${[...widths].join(' and ')}`);
    return named.join(', ') + (pages.size > maxNamed ? ` and ${pages.size - maxNamed} more` : '');
  };
  const [cutOff, inside] = [list('truncatedHeight', 'tall'), list('hiddenBelow', 'more')];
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
