/**
 * `list_regressions` — given a GitHub PR number, a Frontguard run id, or
 * `"latest"`, return the visual regressions detected on that run.
 *
 * The cloud-api stores PR linkage on the {@link CloudRun} object, so we
 * fetch the user's recent runs and pick the one matching the PR. Falling
 * back to a direct run id lets agents skip the search when they already
 * know the run. `"latest"` picks the newest run by `createdAt`; a local
 * report is a single run, so there it is the report's run.
 *
 * @module tools/list-regressions
 */

import { z } from 'zod';
import type { CloudClient, CloudRun, CloudRunResult } from '../client/cloud.js';
import { diffIdFor, isValidRunId } from '../client/cloud.js';
import { pageCursorInput, pageLimitInput, paginate } from './_paging.js';
import { countGroups, groupOf, type ResultGroup } from './_regression.js';
import { LATEST_RUN, matchesRepo, newestRun } from './_runs.js';
import {
  capSingleLine,
  MAX_DIFF_ID_LENGTH,
  MAX_LABEL_LENGTH,
  MAX_REASON_LENGTH,
  MAX_ROUTE_LENGTH,
  MAX_URL_LENGTH,
} from './_sanitize.js';

export const listRegressionsInputSchema = z.object({
  pr_id: z
    .union([z.number().int(), z.string().min(1).max(256)])
    .describe(
      'GitHub PR number, a Frontguard run id (e.g. "run_abc123"; a local report is "run_local" unless it sets an id), or "latest" for the newest run (in local-report mode, the report\'s run). Required.',
    ),
  repo: z
    .string()
    .min(1)
    .max(256)
    .optional()
    .describe(
      'Optional `owner/name` filter — disambiguates when the same PR number exists across multiple repos.',
    ),
  limit: pageLimitInput,
  cursor: pageCursorInput,
});

export type ListRegressionsInput = {
  pr_id: number | string;
  repo?: string;
  /** Rows per page. Default 25, max 200. */
  limit?: number;
  /** `nextCursor` from the previous page. */
  cursor?: string;
};

/** How many pages a run left out, and the first of their names. */
export interface NotChecked {
  count: number;
  pages: string[];
  /** Why, for each of these pages that `onlyChanged` did not leave out. */
  reasons?: Record<string, string>;
}

/** The most names in {@link NotChecked}. */
const MAX_NOT_CHECKED = 50;

function notCheckedPages(notChecked: string[], why: Record<string, string> = {}): NotChecked {
  const shown = notChecked.slice(0, MAX_NOT_CHECKED);
  const name = (page: string): string => capSingleLine(page, MAX_ROUTE_LENGTH);
  const reasons = shown.filter((page) => why[page]).map((page) => [name(page), capSingleLine(why[page]!, MAX_REASON_LENGTH)]);
  return { count: notChecked.length, pages: shown.map(name), ...(reasons.length > 0 ? { reasons: Object.fromEntries(reasons) } : {}) };
}

/** One result to look at. Run-level fields live on {@link ListRegressionsResult}. */
export interface RegressionRow {
  diffId: string;
  route: string;
  viewport: number;
  browser?: string;
  /** Capture mode, such as `dark`, when the page was captured in more than one. */
  mode?: string;
  status: string;
  /** Compared with a design and not with the baseline. There is nothing to approve. */
  design?: { tolerance: number };
  /** In percent: `0.15` is 0.15%. */
  diffPercentage: number;
  classification?: string;
  hasSuggestedFix: boolean;
  /** Number of diff clusters recorded for this diff (0 when none). */
  clusterCount: number;
}

export interface ListRegressionsResult {
  runId: string | null;
  reportUrl: string | null;
  prNumber?: number;
  repo?: string;
  commitSha?: string;
  /** Only `completed` without a `warning` and with `total: 0` means that nothing changed. */
  status?: CloudRun['status'];
  /** Why this list does not show everything: the run did not finish, or it failed for another reason. */
  warning?: string;
  /** Over the limit. These fail the run. */
  regressionsCount: number;
  /** Differences under the limit. These pass. */
  changedCount: number;
  /** Shots that could not be compared. These fail the run. */
  errorsCount: number;
  /** Pages that the run left out. This list says nothing about them. */
  notChecked?: NotChecked;
  /** Rows in the whole run: regressions, errors and changes together. */
  total: number;
  /** Rows in this page. */
  count: number;
  /** Pass back as `cursor` for the next page; null on the last page. */
  nextCursor: string | null;
  /** Worst first: regression and error, then changed; then `diffPercentage` descending. `status` says which one a row is. */
  regressions: RegressionRow[];
  /** Set when no matching run could be found. */
  notFound?: { reason: string };
}

const regressionRowOutputSchema = z.object({
  diffId: z.string(),
  route: z.string(),
  viewport: z.number(),
  browser: z.string().optional(),
  mode: z.string().optional(),
  status: z.string(),
  design: z
    .object({ tolerance: z.number().describe('The limit as a ratio: 0.05 is 5%.') })
    .optional()
    .describe('Set when this shot was compared with its design in Figma and not with its baseline. It never fails the run, and there is no baseline to save.'),
  diffPercentage: z.number().describe('Changed pixels in percent: 0.15 means 0.15%, not 15%. The `threshold` in the config is a ratio, so 0.1 there is 10%.'),
  classification: z.string().optional(),
  hasSuggestedFix: z.boolean(),
  clusterCount: z.number().int().nonnegative(),
});

export const listRegressionsOutputSchema = z.object({
  runId: z.string().nullable(),
  reportUrl: z.string().nullable(),
  prNumber: z.number().optional(),
  repo: z.string().optional(),
  commitSha: z.string().optional(),
  status: z.enum(['queued', 'running', 'completed', 'failed']).optional(),
  warning: z.string().optional(),
  regressionsCount: z.number().int().nonnegative(),
  changedCount: z.number().int().nonnegative(),
  errorsCount: z.number().int().nonnegative(),
  notChecked: z.object({ count: z.number().int().positive(), pages: z.array(z.string()), reasons: z.record(z.string(), z.string()).optional() }).optional(),
  total: z.number().int().nonnegative(),
  count: z.number().int().nonnegative(),
  nextCursor: z.string().nullable(),
  regressions: z.array(regressionRowOutputSchema),
  notFound: z
    .object({
      reason: z.string(),
    })
    .optional(),
});

/** What fails the run comes before what passes. */
const GROUP_RANK: Readonly<Record<ResultGroup, number>> = { regression: 0, error: 0, changed: 1 };

function sortKey(diffPercentage: number): number {
  return Number.isFinite(diffPercentage) ? diffPercentage : 0;
}

/** Worst first. Array#sort is stable, so equal rows keep report order. */
function compareResults(a: CloudRunResult, b: CloudRunResult): number {
  const rank = (result: CloudRunResult): number => GROUP_RANK[groupOf(result) ?? 'changed'];
  return rank(a) - rank(b) || sortKey(b.diffPercentage) - sortKey(a.diffPercentage);
}

function matchesPrFilter(run: CloudRun, prId: number | string, repo?: string): boolean {
  if (typeof prId === 'string' && run.id === prId) return true;
  if (!run.github) return false;
  if (repo && !matchesRepo(run, repo)) return false;
  const prNumber = typeof prId === 'number' ? prId : Number(prId);
  if (!Number.isFinite(prNumber)) return false;
  return run.github.prNumber === prNumber;
}

/**
 * Why nothing matched, in terms of the mode. A local report is one run, so
 * name its id; in cloud mode the run may simply not exist yet.
 */
function notFoundReason(
  client: CloudClient,
  input: ListRegressionsInput,
  runs: readonly CloudRun[],
): string {
  const query = `pr_id=${input.pr_id}${input.repo ? ` repo=${input.repo}` : ''}`;
  if (client.mode === 'local-report') {
    const reportRunId = runs[0]?.id ?? 'run_local';
    return `No run in the local report matches ${query}. The report's run id is "${reportRunId}". Call list_regressions with pr_id: "latest"${input.repo ? ' and no repo filter' : ''} to read it.`;
  }
  return `No Frontguard run found for ${query}. The CI integration may not have completed yet.`;
}

/** An empty list is only a clean result when the run finished and nothing else failed it. */
function runWarning(run: CloudRun): string | undefined {
  if (run.status === 'queued' || run.status === 'running') {
    return `This run is ${run.status}. Its results are not complete, so an empty list does not mean the pages are unchanged. Call again when the status is "completed".`;
  }
  if (run.status === 'failed') {
    const reason = run.error ? ` Reason: ${capSingleLine(run.error, MAX_REASON_LENGTH)}` : '';
    return `This run failed. An empty list does not mean the pages are unchanged.${reason}`;
  }
  const notes: string[] = [];
  if (run.nothingCompared === 'judged') {
    notes.push(
      'This run used judge mode: a model looked at the pages, and nothing was compared with a baseline. ' +
        'Read "judgements" in the report instead.',
    );
  } else if (run.nothingCompared && !run.accessibilityFailure) {
    notes.push('No screenshot was captured, so nothing was compared.');
  }
  const added = run.baselineUpdate ? 0 : (run.results ?? []).filter((r) => r.status === 'new').length;
  if (added > 0) {
    notes.push(
      `${added} new ${added === 1 ? 'shot has' : 'shots have'} no baseline, so nothing was compared for ${added === 1 ? 'it' : 'them'}. ` +
        'The run fails until a person saves a baseline. This list does not include new shots.',
    );
  }
  const cut = run.baselineUpdate ? 0 : (run.results ?? []).filter((r) => r.truncatedHeight).length;
  if (cut > 0) {
    notes.push(
      `Only the ${run.maxHeight ? `first ${run.maxHeight} px` : 'top'} of ${cut} ${cut === 1 ? 'shot' : 'shots'} were compared, because the page is taller than "maxHeight". ` +
        'A change below that is not in this list.',
    );
  }
  const inside = run.baselineUpdate ? 0 : (run.results ?? []).filter((r) => r.hiddenBelow).length;
  if (inside > 0) {
    notes.push(
      `Only the part that shows without scrolling of ${inside} ${inside === 1 ? 'shot was' : 'shots were'} compared, because an element of the page scrolls, not the page itself. ` +
        'A larger "viewportHeight" shows more of it. A change below that is not in this list.',
    );
  }
  const left = new Map<string, number>();
  for (const page of run.notChecked ?? []) {
    const reason = run.notCheckedReasons?.[page] ?? '';
    left.set(reason, (left.get(reason) ?? 0) + 1);
  }
  for (const [reason, count] of left) {
    const why = reason ? capSingleLine(reason, MAX_REASON_LENGTH) : `"onlyChanged" is on and no change seemed to reach ${count === 1 ? 'it' : 'them'}`;
    // Most reasons are about one page.
    const each = count > 1 && /\b(it|its|this page)\b/i.test(reason) ? 'each ' : '';
    notes.push(
      `${count} ${count === 1 ? 'page was' : 'pages were'} not checked, ${each}because ${why}. This list says nothing about them.` +
        (reason ? '' : ' "npx -p @frontguard/cli frontguard run --all-routes" checks every page.'),
    );
  }
  if (run.setupMismatch) {
    const lines = run.setupMismatch.length > 0 ? `: ${capSingleLine(run.setupMismatch.join('; '), MAX_REASON_LENGTH)}` : '';
    notes.push(`The run fails, because this setup differs from the one that made the baselines${lines}.`);
  }
  if (run.perfBudgetFailed) notes.push('The run fails, because a page is over its performance budget.');
  if (run.accessibilityFailure) notes.push(capSingleLine(run.accessibilityFailure, MAX_REASON_LENGTH));
  return notes.length > 0 ? notes.join(' ') : undefined;
}

export async function listRegressions(
  client: CloudClient,
  input: ListRegressionsInput,
): Promise<ListRegressionsResult> {
  let run: CloudRun | null = null;
  let runs: CloudRun[] = [];

  if (input.pr_id === LATEST_RUN) {
    runs = (await client.listRuns()).runs;
    const repo = input.repo;
    run = newestRun(repo ? runs.filter((r) => matchesRepo(r, repo)) : runs);
  } else if (
    typeof input.pr_id === 'string' &&
    isValidRunId(input.pr_id) &&
    /^(?:run[_-]|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$)/i.test(input.pr_id)
  ) {
    try {
      run = await client.getRun(input.pr_id);
    } catch {
      run = null;
    }
  }

  if (!run && input.pr_id !== LATEST_RUN) {
    runs = (await client.listRuns()).runs;
    run = newestRun(runs.filter((r) => matchesPrFilter(r, input.pr_id, input.repo)));
  }

  if (!run) {
    return {
      runId: null,
      reportUrl: null,
      total: 0,
      count: 0,
      nextCursor: null,
      ...countGroups([]),
      regressions: [],
      notFound: { reason: notFoundReason(client, input, runs) },
    };
  }

  const runId = capSingleLine(run.id, MAX_LABEL_LENGTH);
  const rows: RegressionRow[] = (run.results ?? [])
    .filter((r) => groupOf(r) !== undefined)
    .sort(compareResults)
    .map((r) => ({
      diffId: capSingleLine(r.diffId ?? diffIdFor(runId, r), MAX_DIFF_ID_LENGTH),
      route: capSingleLine(r.route, MAX_ROUTE_LENGTH),
      viewport: r.viewport,
      ...(r.browser ? { browser: capSingleLine(r.browser, MAX_LABEL_LENGTH) } : {}),
      ...(r.mode ? { mode: capSingleLine(r.mode, MAX_LABEL_LENGTH) } : {}),
      status: capSingleLine(r.status, MAX_LABEL_LENGTH),
      ...(r.design ? { design: r.design } : {}),
      diffPercentage: r.diffPercentage,
      ...(r.classification ? { classification: capSingleLine(r.classification, MAX_LABEL_LENGTH) } : {}),
      hasSuggestedFix: Boolean(r.suggestedFix),
      clusterCount: r.clusters?.length ?? 0,
    }));
  const warning = runWarning(run);
  const page = paginate(rows, { runId, limit: input.limit, cursor: input.cursor });

  return {
    runId,
    reportUrl: run.reportUrl ? capSingleLine(run.reportUrl, MAX_URL_LENGTH) : null,
    prNumber: run.github?.prNumber,
    repo: run.github ? capSingleLine(`${run.github.owner}/${run.github.repo}`, MAX_LABEL_LENGTH) : undefined,
    commitSha: run.github?.commitSha ? capSingleLine(run.github.commitSha, MAX_LABEL_LENGTH) : undefined,
    status: run.status,
    ...(warning ? { warning } : {}),
    ...countGroups(run.results),
    ...(run.notChecked?.length ? { notChecked: notCheckedPages(run.notChecked, run.notCheckedReasons) } : {}),
    total: page.total,
    count: page.count,
    nextCursor: page.nextCursor,
    regressions: page.rows,
  };
}
