/**
 * GitHub Check Run completion callback (Tasks 7.1/7.2 wiring).
 *
 * When a run carries GitHub linkage (forwarded by the GitHub App / Vercel
 * integrations), this notifies the GitHub App integration to complete the
 * originating Check Run with the run's results. The integration owns the
 * GitHub App credentials and the actual Checks API call; we authenticate with
 * a shared bearer secret.
 *
 * @module github-callback
 */

import type { Bindings } from './db/factory.js';
import { countResults, type ResultCounts } from './outcome.js';
import { NO_COMPARISON_ERROR } from './processor.js';
import type { Run } from './types.js';

/** Counts and check conclusion derived from a run's results. */
export interface RunOutcome extends ResultCounts {
  conclusion: 'success' | 'failure' | 'neutral';
}

/**
 * Derives a Check Run conclusion from a run's status and results.
 * - failed run -> neutral (the tool errored; not the user's fault)
 * - any regression, or any page that could not be compared -> failure
 * - otherwise -> success
 */
export function deriveOutcome(run: Run): RunOutcome {
  const counts = countResults(run.results);
  let conclusion: RunOutcome['conclusion'];
  if (run.status === 'failed') conclusion = 'neutral';
  else if (counts.regressions > 0 || counts.errors > 0) conclusion = 'failure';
  else conclusion = 'success';
  return { ...counts, conclusion };
}

/** The heading of a check that GitHub cannot name from the counts alone. The Slack app says the same. */
function outcomeTitle(run: Run): string | undefined {
  return run.error === NO_COMPARISON_ERROR ? 'First run, nothing to compare with yet' : undefined;
}

/** One or two plain sentences for the check run. */
export function outcomeSummary(run: Run, outcome: RunOutcome): string {
  if (run.error === NO_COMPARISON_ERROR) {
    return 'Open the run and save the screenshots as baselines. Later runs are compared with them.';
  }
  if (outcome.conclusion === 'neutral') {
    return `Frontguard run did not complete: ${run.error ?? 'unknown error'}.`;
  }
  const found =
    outcome.regressions > 0
      ? `Frontguard found ${outcome.regressions} visual regression(s) across ${outcome.total} snapshot(s).`
      : outcome.errors > 0
        ? ''
        : `Frontguard found no visual regressions across ${outcome.total} snapshot(s).`;
  const notCompared =
    outcome.errors > 0 ? `${outcome.errors} of ${outcome.total} snapshot(s) could not be compared.` : '';
  return [found, notCompared].filter(Boolean).join(' ');
}

/**
 * Posts the run's outcome to the GitHub App completion endpoint, again after each of `retryAfterMs`
 * when the App or GitHub refuses it: the App may not know the check yet. No-ops (returns false)
 * when linkage or configuration is incomplete.
 */
export async function completeCheckRun(
  env: Bindings & { GITHUB_APP_URL?: string; FRONTGUARD_CALLBACK_SECRET?: string; PUBLIC_BASE_URL?: string },
  run: Run,
  fetchImpl: typeof fetch = fetch,
  retryAfterMs: readonly number[] = [],
): Promise<boolean> {
  if (!run.github || run.checkRunId == null || run.installationId == null) return false;
  if (!env.GITHUB_APP_URL || !env.FRONTGUARD_CALLBACK_SECRET || !run.github.commitSha) return false;

  const outcome = deriveOutcome(run);
  const detailsUrl = env.PUBLIC_BASE_URL ? `${env.PUBLIC_BASE_URL.replace(/\/$/, '')}/dashboard/runs/${run.id}` : undefined;

  const url = `${env.GITHUB_APP_URL.replace(/\/$/, '')}/runs/${run.checkRunId}/complete`;
  const init: RequestInit = {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${env.FRONTGUARD_CALLBACK_SECRET}`,
    },
    body: JSON.stringify({
      runId: run.id,
      owner: run.github.owner,
      repo: run.github.repo,
      commitSha: run.github.commitSha,
      installationId: run.installationId,
      conclusion: outcome.conclusion,
      title: outcomeTitle(run),
      summary: outcomeSummary(run, outcome),
      regressions: outcome.regressions,
      warnings: outcome.warnings,
      errors: outcome.errors,
      total: outcome.total,
      detailsUrl,
    }),
  };
  const send = () => fetchImpl(url, { ...init, signal: AbortSignal.timeout(15_000) });

  let res = await send();
  for (const wait of retryAfterMs) {
    if (res.ok) break;
    await new Promise((resolve) => setTimeout(resolve, wait));
    res = await send();
  }
  if (!res.ok) {
    console.error(`[github] check run ${run.checkRunId} was not completed for run ${run.id}: HTTP ${res.status}`);
  }
  return res.ok;
}
