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
import { failedAsAWhole, runVerdict } from './outcome.js';
import type { Run } from './types.js';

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
  if (!env.GITHUB_APP_URL || !env.FRONTGUARD_CALLBACK_SECRET) {
    console.error(`Run ${run.id}: its check on GitHub stays open, because GITHUB_APP_URL or FRONTGUARD_CALLBACK_SECRET is not set.`);
    return false;
  }
  if (!run.github.commitSha) return false;

  const outcome = runVerdict(run);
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
      title: outcome.title,
      summary: failedAsAWhole(outcome) ? `${outcome.summary} On GitHub, choose **Re-run** on this check.` : outcome.summary,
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
