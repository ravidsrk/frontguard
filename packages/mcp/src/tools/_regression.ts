/**
 * How the list and count tools group the results of a run. The words follow the CLI:
 * `regression` is a difference over the limit and fails the run, `changed` is one under it
 * and passes, and `error` means that the page was not compared.
 *
 * First-time baselines use `status: 'new'`. They are in none of the groups.
 *
 * @module tools/_regression
 */

import type { CloudRunResult } from '../client/cloud.js';

export type ResultGroup = 'regression' | 'error' | 'changed';

const GROUPS: Readonly<Record<string, ResultGroup>> = {
  regression: 'regression',
  error: 'error',
  failed: 'error',
  changed: 'changed',
  warning: 'changed',
};

/** The group of a result, or undefined when there is nothing to look at. */
export function groupOf(result: Pick<CloudRunResult, 'status' | 'classification'>): ResultGroup | undefined {
  if (Object.hasOwn(GROUPS, result.status)) return GROUPS[result.status];
  return result.classification === 'regression' ? 'regression' : undefined;
}

export interface GroupCounts {
  regressionsCount: number;
  changedCount: number;
  errorsCount: number;
}

export function countGroups(results: readonly CloudRunResult[] | null | undefined): GroupCounts {
  const count = (group: ResultGroup): number => (results ?? []).filter((result) => groupOf(result) === group).length;
  return { regressionsCount: count('regression'), changedCount: count('changed'), errorsCount: count('error') };
}
