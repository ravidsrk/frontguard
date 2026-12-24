/**
 * One way to read a run's results, shared by check runs, monitors, metrics and
 * the dashboard, so they cannot disagree about what a regression is.
 *
 * The words follow the CLI: `regression` is a diff over the threshold,
 * `changed` is a diff under it, and `error` means the page was not compared.
 *
 * @module outcome
 */

import type { Run, RunResult } from './types.js';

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

export function isResultError(result: Pick<RunResult, 'status'>): boolean {
  return result.status === 'error' || result.status === 'failed';
}

/** Why a page was not compared, in one line: the browser adds a log that nobody needs here. */
export const errorReason = (result: Pick<RunResult, 'error'>): string => (result.error ?? '').trim().split('\n')[0]!.slice(0, 200);

export function countResults(results: Run['results'] | undefined): ResultCounts {
  const rows = results ?? [];
  return {
    total: rows.length,
    regressions: rows.filter(isRegression).length,
    warnings: rows.filter((r) => r.status === 'changed' || r.status === 'warning').length,
    errors: rows.filter(isResultError).length,
  };
}
