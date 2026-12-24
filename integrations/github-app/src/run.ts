/**
 * From a pull request to a cloud run, and the Check Run that follows it.
 *
 * A Check Run is `queued` while the preview is not deployed, `in_progress`
 * while the cloud works, and always ends: without a run it is completed as
 * `neutral` with the reason, so that a required check cannot block a pull
 * request for ever.
 *
 * @module run
 */

import { readRefusal, refusalForUsers, teamToSet } from '@frontguard/cloud-api/refusal';
import { installationToken, resolveInstallationCredential, type Credential, type GitHubAppEnv } from './env.js';
import { createCheckRun, getRepoConfig, updateCheckRun } from './github-api.js';
import { assertSafePreviewUrl, inferPreviewUrl, type InferredPreviewUrl } from './preview-url.js';
import { readRepoConfig, type CloudRunConfig } from './repo-config.js';
import {
  forgetEnding,
  listEndings,
  listPending,
  recallPreviewUrlDurable,
  rememberCheckRunBinding,
  rememberEnding,
  rememberPending,
  takePending,
  type PendingRun,
  type RunRequest,
} from './state.js';
import { buildCheckRunPayload, type CheckRunInput } from './webhook.js';

const CLOUD_API_TIMEOUT_MS = 15_000;
const PREVIEW_WAIT_MINUTES = 30;
const END_RETRY_HOURS = 24;
const NO_PREVIEW =
  'No preview URL available yet — waiting for a Vercel/Netlify/Cloudflare ' +
  'deployment_status or configure FRONTGUARD_PREVIEW_URL_TEMPLATE.';

/** What became of a request, in the words of the webhook response. */
export interface RunAttempt {
  status: 200 | 400 | 502;
  body: { triggered: boolean; runId?: string; reason?: string; error?: string; [key: string]: unknown };
}

interface TriggerCloudRunResult {
  ok: true;
  runId: string;
}

interface TriggerCloudRunFailure {
  ok: false;
  status: 400 | 502;
  error: string;
}

async function triggerCloudRun(
  env: GitHubAppEnv,
  credential: Credential,
  params: RunRequest & {
    preview: InferredPreviewUrl;
    checkRunId?: number;
    config: CloudRunConfig;
    since?: number;
  },
): Promise<TriggerCloudRunResult | TriggerCloudRunFailure> {
  try {
    await assertSafePreviewUrl(params.preview.url);
  } catch (err) {
    return {
      ok: false,
      status: 400,
      error: err instanceof Error ? err.message : 'Preview URL failed SSRF validation',
    };
  }

  const baseUrl = env.FRONTGUARD_API_URL!.replace(/\/+$/, '');
  const team = credential.teamId ? `?teamId=${encodeURIComponent(credential.teamId)}` : '';
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${credential.apiKey}`,
  };
  if (env.FRONTGUARD_CALLBACK_SECRET) {
    headers['X-Frontguard-Callback-Secret'] = env.FRONTGUARD_CALLBACK_SECRET;
  }
  // Two workers can take the same pending pull request, because KV has no atomic delete.
  // The Cloud API then answers both with one run.
  if (params.checkRunId != null) {
    headers['Idempotency-Key'] = `github-check-${params.checkRunId}`;
  } else if (params.since != null) {
    headers['Idempotency-Key'] = `github-pending-${params.commitSha}-${params.since}`;
  }

  const { checkRunId, installationId } = params;
  const isId = (id: number | undefined): id is number => id != null && Number.isSafeInteger(id) && id > 0;
  const bind = async (runId?: string): Promise<void> => {
    if (!isId(checkRunId) || !isId(installationId)) return;
    await rememberCheckRunBinding(env, checkRunId, {
      runId,
      owner: params.owner,
      repo: params.repo,
      commitSha: params.commitSha,
      installationId,
      createdAt: new Date().toISOString(),
      note: params.config.note,
    });
  };

  try {
    // Before the run exists: without this its result would be refused, and the check would never end.
    await bind();
    const res = await fetch(`${baseUrl}/v1/run${team}`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        projectId: `${params.owner}/${params.repo}`,
        ...params.config.settings,
        url: params.preview.url,
        previewSource: params.preview.source,
        github: {
          owner: params.owner,
          repo: params.repo,
          commitSha: params.commitSha,
          prNumber: params.prNumber,
        },
        installationId: params.installationId,
        checkRunId: params.checkRunId,
      }),
      signal: AbortSignal.timeout(CLOUD_API_TIMEOUT_MS),
    });

    if (!res.ok) {
      const refusal = await readRefusal(res);
      const todo = teamToSet(refusal);
      if (todo) console.error(`[github-app] The Cloud API refused a run: ${refusal.reason} ${todo}`);
      return { ok: false, status: 502, error: refusalForUsers(refusal) || `Cloud API returned HTTP ${res.status}` };
    }
    const data = (await res.json().catch(() => ({}))) as { id?: string };
    if (typeof data.id !== 'string' || !data.id) {
      return { ok: false, status: 502, error: `Cloud API returned HTTP ${res.status}` };
    }

    await bind(data.id).catch((err: unknown) => {
      console.warn(`[github-app] Check Run ${checkRunId} takes the result of any run: ${errorText(err)}`);
    });

    return { ok: true, runId: data.id };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      error: errorText(err),
    };
  }
}

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

type CheckTarget = RunRequest & { checkRunId?: number };

/** Changes a Check Run. A failure is logged and answered with false: it must not stop the run. */
async function updateCheck(env: GitHubAppEnv, target: CheckTarget, input: Omit<CheckRunInput, 'commitSha'>): Promise<boolean> {
  if (target.checkRunId == null || target.installationId == null) return true;
  try {
    const token = await installationToken(env, target.installationId);
    const payload = buildCheckRunPayload({ commitSha: target.commitSha, ...input });
    await updateCheckRun(token, target.owner, target.repo, target.checkRunId, payload);
    return true;
  } catch (err) {
    console.error(`[github-app] Check Run ${target.checkRunId} was not updated: ${errorText(err)}`);
    return false;
  }
}

const tellNoRun = (env: GitHubAppEnv, target: CheckTarget, reason: string): Promise<boolean> =>
  updateCheck(env, target, {
    status: 'completed',
    conclusion: 'neutral',
    title: 'Visual check did not run',
    summary: reason,
  });

/** Completes a check that gets no run. When GitHub does not take that, the schedule tries again. */
async function endWithoutRun(env: GitHubAppEnv, target: CheckTarget, reason: string): Promise<void> {
  if ((await tellNoRun(env, target, reason)) || target.checkRunId == null) return;
  const { owner, repo, prNumber, commitSha, branch, baseRef, installationId, checkRunId } = target;
  const request = { owner, repo, prNumber, commitSha, branch, baseRef, installationId };
  await rememberEnding(env, { ...request, checkRunId, reason, since: Date.now() }).catch((err: unknown) => {
    console.error(`[github-app] Check Run ${checkRunId} stays open: ${errorText(err)}`);
  });
}

/** Asks the cloud for a run. Completes the check when there will not be one. */
async function launch(
  env: GitHubAppEnv,
  target: CheckTarget & { config: CloudRunConfig; since?: number },
  preview: InferredPreviewUrl,
): Promise<RunAttempt> {
  const { checkRunId } = target;
  const credential = env.FRONTGUARD_API_URL
    ? await resolveInstallationCredential(env, target.installationId)
    : null;
  if (!credential) {
    const reason = env.FRONTGUARD_API_URL
      ? 'No tenant API credential configured for this GitHub App installation'
      : 'Frontguard API not configured';
    await endWithoutRun(env, target, reason);
    return { status: 200, body: { triggered: false, reason, checkRunId } };
  }
  const result = await triggerCloudRun(env, credential, { ...target, preview });
  if (!result.ok) {
    await endWithoutRun(env, target, result.error);
    return { status: result.status, body: { triggered: false, checkRunId, error: result.error } };
  }
  return { status: 200, body: { triggered: true, runId: result.runId, checkRunId } };
}

/** Tests a pull request now, or as soon as its preview is deployed. */
export async function startRun(env: GitHubAppEnv, request: RunRequest): Promise<RunAttempt> {
  const { owner, repo, commitSha, installationId } = request;
  const preview = inferPreviewUrl({
    event: {
      number: request.prNumber,
      pull_request: { head: { sha: commitSha, ref: request.branch } },
      repository: { name: repo, owner: { login: owner } },
    },
    template: env.FRONTGUARD_PREVIEW_URL_TEMPLATE,
    observed: await recallPreviewUrlDurable(env, owner, repo, commitSha).catch((err: unknown) => {
      console.error(`[github-app] The preview URL of ${owner}/${repo}@${commitSha} could not be read`, err);
      return null;
    }),
  });

  let checkRunId: number | undefined;
  let config: CloudRunConfig = { settings: {} };
  let configPath: string | null = null;
  if (env.GITHUB_APP_ID && env.GITHUB_APP_PRIVATE_KEY && installationId) {
    let file = null;
    try {
      const token = await installationToken(env, installationId);
      const payload = buildCheckRunPayload(
        preview
          ? { commitSha, status: 'in_progress' }
          : {
              commitSha,
              status: 'queued',
              title: 'Waiting for the preview deployment',
              summary: `The check starts when Vercel, Netlify or Cloudflare Pages reports a preview of this commit. It ends without a result after ${PREVIEW_WAIT_MINUTES} minutes.`,
            },
      );
      checkRunId = (await createCheckRun(token, owner, repo, payload)).id;
      // Strictly from the trusted base branch, never from the pull request.
      file = await getRepoConfig(token, owner, repo, request.baseRef);
    } catch (err) {
      // Non-fatal: the run is still useful without the check or the settings.
      const message = err instanceof Error ? err.message : String(err);
      console.warn(`[github-app] Check Run or configuration not available: ${message}`);
      config.note = `The repository's Frontguard configuration could not be read, so the defaults were used (${message}).`;
    }
    configPath = file?.path ?? null;
    try {
      if (file) config = readRepoConfig(file);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      await endWithoutRun(env, { ...request, checkRunId }, reason);
      return { status: 200, body: { triggered: false, reason, checkRunId, config: configPath } };
    }
  }

  const target = { ...request, checkRunId, config };
  try {
    if (!preview) {
      await rememberPending(env, { ...target, since: Date.now() });
      return { status: 200, body: { triggered: false, reason: NO_PREVIEW, checkRunId, config: configPath } };
    }
    const { status, body } = await launch(env, target, preview);
    return {
      status,
      body: { ...body, previewUrl: preview.url, previewSource: preview.source, config: configPath },
    };
  } catch (err) {
    // Nothing remembers this pull request, and GitHub does not send the webhook again.
    console.error(`[github-app] ${owner}/${repo}@${commitSha} was not tested`, err);
    const reason = `Frontguard could not start the run (${errorText(err)}). Re-run this check to try again.`;
    await endWithoutRun(env, target, reason);
    return { status: 502, body: { triggered: false, checkRunId, error: reason } };
  }
}

/** Starts the run that waited for this preview, if there is one. */
export async function startPending(
  env: GitHubAppEnv,
  owner: string,
  repo: string,
  sha: string,
  preview: InferredPreviewUrl,
): Promise<RunAttempt | null> {
  const pending = await takePending(env, owner, repo, sha);
  if (!pending) return null;
  await updateCheck(env, pending, { status: 'in_progress' });
  try {
    return await launch(env, pending, preview);
  } catch (err) {
    // Another run is not possible: its idempotency key would find the first one.
    await rememberPending(env, pending).catch((again: unknown) => {
      console.error(`[github-app] ${owner}/${repo}@${sha} is only remembered by this isolate`, again);
    });
    throw err;
  }
}

/**
 * Scheduled work: ends the checks of pull requests whose preview never came.
 * Also starts runs whose preview was reported at the same moment as the pull
 * request, when neither webhook saw the other, and ends the checks that GitHub did not let end before.
 */
export async function sweepPending(env: GitHubAppEnv, now = Date.now()): Promise<void> {
  for (const pending of await listPending(env)) {
    try {
      await sweepOne(env, pending, now);
    } catch (err) {
      console.error(`[github-app] ${pending.owner}/${pending.repo}@${pending.commitSha} is left for the next time`, err);
    }
  }
  for (const ending of await listEndings(env)) {
    try {
      const tooLate = now - ending.since >= END_RETRY_HOURS * 60 * 60_000;
      if (tooLate || (await tellNoRun(env, ending, ending.reason))) await forgetEnding(env, ending.checkRunId);
    } catch (err) {
      console.error(`[github-app] Check Run ${ending.checkRunId} is left for the next time`, err);
    }
  }
}

async function sweepOne(env: GitHubAppEnv, { owner, repo, commitSha, since }: PendingRun, now: number): Promise<void> {
  const preview = await recallPreviewUrlDurable(env, owner, repo, commitSha);
  if (preview) {
    await startPending(env, owner, repo, commitSha, preview);
  } else if (now - since >= PREVIEW_WAIT_MINUTES * 60_000) {
    const pending = await takePending(env, owner, repo, commitSha);
    if (!pending) return;
    await endWithoutRun(
      env,
      pending,
      `No preview deployment of this commit was reported within ${PREVIEW_WAIT_MINUTES} minutes. ` +
        'Re-run this check once the preview is deployed.',
    );
  }
}
