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
  resolveWait,
  triggerRun,
  pollRun,
  postPrComment,
  postCommitStatus,
  resolveStatusContext,
  runPageUrl,
  seeRun,
  renderSummary,
  isFailingRun,
  failureText,
  failedAsAWhole,
  verdictOf,
  withoutQuery,
} from './lib/core.js';

/**
 * @param {Object} args
 * @param {Record<string, any>} args.inputs   Plugin inputs from netlify.toml.
 * @param {Object} args.utils                 Netlify build utils (build.failPlugin, etc.).
 * @param {{ IS_LOCAL?: boolean }} [args.constants]  Netlify constants.
 */
export const onSuccess = async ({ inputs = {}, utils, constants }) => {
  const log = (msg) => console.log(`[frontguard] ${msg}`);

  const ctx = {
    DEPLOY_PRIME_URL: process.env.DEPLOY_PRIME_URL,
    DEPLOY_URL: process.env.DEPLOY_URL,
    DEPLOY_ID: process.env.DEPLOY_ID,
    IS_LOCAL: constants?.IS_LOCAL,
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
  const context = resolveStatusContext(inputs, process.env);

  /**
   * Sets the status a branch protection rule can require. Only with `failBuild`.
   *
   * @param {'pending' | 'success' | 'failure' | 'error'} state
   * @param {string} message
   * @param {string | null} [targetUrl]
   */
  const setStatus = async (state, message, targetUrl) => {
    if (!inputs.failBuild) return;
    if (githubToken && repo && ctx.COMMIT_REF) {
      const ok = await postCommitStatus({
        token: githubToken, ...repo, sha: ctx.COMMIT_REF, context, state, description: message, targetUrl,
      });
      log(ok ? `Set the commit status ${context} to ${state}.` : `Could not set the commit status ${context} on GitHub.`);
    } else {
      log('No commit status: it needs GITHUB_TOKEN and a GitHub repository.');
    }
  };
  /**
   * The verdict: the commit status, and the plugin in the deploy log.
   *
   * @param {'success' | 'failure' | 'error'} state
   * @param {string} message
   * @param {string | null} [targetUrl]
   */
  const conclude = async (state, message, targetUrl) => {
    await setStatus(state, message, targetUrl);
    // The documented way to report a failure that does not touch the deploy.
    if (inputs.failBuild && state !== 'success') utils.build.failPlugin(message);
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
    const missing = 'FRONTGUARD_API_URL / FRONTGUARD_API_KEY not set';
    log(`${missing} — skipping run.`);
    // Without `failBuild` this does nothing. With it, a required status would wait for ever.
    await conclude('error', `Frontguard did not run: ${missing}`);
    return;
  }

  log(`Testing ${withoutQuery(decision.previewUrl)} (${decision.reason})`);

  const prNumber = decision.reviewId ? Number(decision.reviewId) : undefined;
  const github = repo
    ? {
        owner: repo.owner,
        repo: repo.repo,
        ...(Number.isInteger(prNumber) && prNumber > 0 ? { prNumber } : {}),
        ...(ctx.COMMIT_REF ? { commitSha: ctx.COMMIT_REF } : {}),
      }
    : undefined;

  const wait = resolveWait(inputs, process.env);
  if (wait.warning) log(wait.warning);

  let run;
  try {
    const triggered = await triggerRun({
      apiUrl,
      apiKey,
      previewUrl: decision.previewUrl,
      routes: inputs.routes,
      projectId: process.env.FRONTGUARD_PROJECT_ID || inputs.projectId,
      teamId: process.env.FRONTGUARD_TEAM_ID || inputs.teamId,
      ...(github ? { github } : {}),
    });
    log(`Run queued: ${triggered.id}`);
    // Already now, because Netlify can stop the build while the plugin waits.
    await setStatus('pending', 'Frontguard is comparing screenshots.', runPageUrl(triggered, apiUrl));
    run = await pollRun({ apiUrl, apiKey, runId: triggered.id, timeoutMs: wait.minutes * 60_000 });
    if (run.status === 'timeout') log(`The run is not finished after ${wait.minutes} minutes.${seeRun(run, apiUrl)}`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log(`Run error: ${message}`);
    await conclude('error', `No visual check result. Fix this, then retry the deploy: ${message}`);
    return;
  }

  // Best-effort PR comment.
  const missing = [
    ...(githubToken ? [] : ['GITHUB_TOKEN is not set']),
    ...(repo ? [] : ['the repository is not on GitHub']),
    ...(decision.reviewId ? [] : ['the deploy belongs to no pull request']),
  ];
  if (missing.length > 0) {
    log(`No PR comment: ${missing.join(', and ')}.`);
  } else {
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
  /** Also into the log: without a token and `failBuild` nothing else says it. */
  const say = async (state, message) => {
    log(`Result: ${message.replace(/[^.]$/, '$&.')}${seeRun(run, apiUrl)}`);
    await conclude(state, message, page);
  };
  if (run.status === 'timeout') {
    // Not a verdict: the status stays pending and leads to the run.
    const message = `Not finished after ${wait.minutes} minutes. See the run, then retry the deploy.`;
    await setStatus('pending', message, page);
    if (inputs.failBuild) utils.build.failPlugin(message);
  } else if (verdictOf(run).firstRun) {
    // Not green: nobody has looked at these screenshots yet.
    await say('failure', 'First run: open it and save the screenshots as baselines.');
  } else if (failedAsAWhole(run)) {
    await say('error', `Nothing was compared, because the run failed. Retry the deploy. Reason: ${run.error ?? 'not known'}`);
  } else if (isFailingRun(run)) {
    await say('failure', failureText(run));
  } else {
    await say('success', 'No visual regressions.');
  }
};

export default { onSuccess };
