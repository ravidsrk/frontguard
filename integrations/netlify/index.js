/**
 * Frontguard Netlify Build Plugin (Task 8.3).
 *
 * Runs Frontguard visual-regression checks against the deploy preview URL on
 * every Netlify deploy. Results are posted to the originating GitHub PR when a
 * token is available.
 *
 * Lifecycle: runs in `onSuccess` (after the deploy is live, so the preview URL
 * is reachable). Configuration via `netlify.toml` `[[plugins]]` inputs or env:
 *
 *   [[plugins]]
 *     package = "@frontguard/netlify-plugin"
 *     [plugins.inputs]
 *       apiUrl = "https://your-cloud-api.example.com"
 *       routes = ["/", "/pricing"]
 *       failBuild = false
 *
 * `failBuild` cannot stop the deploy: Netlify runs `onSuccess` when the deploy
 * is already live, and only fails the plugin there. To hold back a pull request,
 * the plugin sets a commit status that a branch protection rule can require.
 *
 * Secrets (`FRONTGUARD_API_KEY`, optional `GITHUB_TOKEN`) come from the
 * Netlify site environment, never from `netlify.toml`.
 *
 * @module index
 */

import {
  decideRun,
  resolveApiUrl,
  parseGitHubRepo,
  triggerRun,
  pollRun,
  postPrComment,
  postCommitStatus,
  runPageUrl,
  renderSummary,
  isFailingRun,
  summarizeResults,
} from './lib/core.js';

/**
 * @param {Object} args
 * @param {Record<string, any>} args.inputs   Plugin inputs from netlify.toml.
 * @param {Object} args.utils                 Netlify build utils (build.failPlugin, etc.).
 * @param {Object} [args.constants]           Netlify constants (unused, reserved).
 */
export const onSuccess = async ({ inputs = {}, utils }) => {
  const log = (msg) => console.log(`[frontguard] ${msg}`);

  const ctx = {
    DEPLOY_PRIME_URL: process.env.DEPLOY_PRIME_URL,
    DEPLOY_URL: process.env.DEPLOY_URL,
    URL: process.env.URL,
    CONTEXT: process.env.CONTEXT,
    REVIEW_ID: process.env.REVIEW_ID,
    REPOSITORY_URL: process.env.REPOSITORY_URL,
    COMMIT_REF: process.env.COMMIT_REF,
    HEAD: process.env.HEAD,
  };

  const decision = decideRun(ctx, inputs);
  if (!decision.run) {
    log(`Skipped: ${decision.reason}`);
    return;
  }

  const repo = parseGitHubRepo(ctx.REPOSITORY_URL);
  const githubToken = process.env.GITHUB_TOKEN || inputs.githubToken;

  /**
   * The verdict for a branch protection rule. Only with `failBuild`.
   *
   * @param {'success' | 'failure' | 'error'} state
   * @param {string} message
   * @param {string | null} [targetUrl]
   */
  const conclude = async (state, message, targetUrl) => {
    if (!inputs.failBuild) return;
    if (githubToken && repo && ctx.COMMIT_REF) {
      const ok = await postCommitStatus({
        token: githubToken, ...repo, sha: ctx.COMMIT_REF, state, description: message, targetUrl,
      });
      log(ok ? `Set the commit status to ${state}.` : 'Could not set the commit status on GitHub.');
    } else {
      log('No commit status: it needs GITHUB_TOKEN and a GitHub repository.');
    }
    // The documented way to report a failure that does not touch the deploy.
    if (state !== 'success') utils.build.failPlugin(message);
  };

  let apiUrl;
  try {
    const resolved = resolveApiUrl(ctx, inputs, process.env);
    if (resolved.warning) {
      log(resolved.warning);
    }
    apiUrl = resolved.apiUrl;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log(`Configuration error: ${message}`);
    await conclude('error', `Frontguard configuration error: ${message}`);
    return;
  }

  const apiKey = process.env.FRONTGUARD_API_KEY || inputs.apiKey;
  if (!apiUrl || !apiKey) {
    log('FRONTGUARD_API_URL / FRONTGUARD_API_KEY not set — skipping run.');
    return;
  }

  log(`Testing ${decision.previewUrl} (${decision.reason})`);

  const prNumber = decision.reviewId ? Number(decision.reviewId) : undefined;
  const github = repo
    ? {
        owner: repo.owner,
        repo: repo.repo,
        ...(Number.isInteger(prNumber) && prNumber > 0 ? { prNumber } : {}),
        ...(ctx.COMMIT_REF ? { commitSha: ctx.COMMIT_REF } : {}),
      }
    : undefined;

  let run;
  try {
    const triggered = await triggerRun({
      apiUrl,
      apiKey,
      previewUrl: decision.previewUrl,
      routes: inputs.routes,
      projectId: process.env.FRONTGUARD_PROJECT_ID || inputs.projectId,
      ...(github ? { github } : {}),
    });
    log(`Run queued: ${triggered.id}`);
    run = await pollRun({ apiUrl, apiKey, runId: triggered.id });
    log(`Run finished: ${run.status}`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log(`Run error: ${message}`);
    await conclude('error', `Frontguard run failed: ${message}`);
    return;
  }

  // Best-effort PR comment.
  if (githubToken && repo && decision.reviewId) {
    const ok = await postPrComment({
      token: githubToken,
      owner: repo.owner,
      repo: repo.repo,
      prNumber: decision.reviewId,
      body: renderSummary(run, decision.previewUrl, apiUrl),
    });
    log(ok ? 'Posted results to PR.' : 'Could not post PR comment (non-blocking).');
  }

  const page = runPageUrl(run, apiUrl);
  if (run.status !== 'completed' && run.status !== 'passed') {
    await conclude('error', `Frontguard run ended as ${run.status}.`, page);
  } else if (isFailingRun(run)) {
    const { regressions, failed } = summarizeResults(run.results);
    await conclude('failure', `${regressions} visual regression(s), ${failed} page(s) not compared.`, page);
  } else {
    await conclude('success', 'No visual regressions.', page);
  }
};

export default { onSuccess };
