/**
 * From a pull request to a cloud run, and the Check Run that follows it.
 *
 * A Check Run is `queued` while the preview is not deployed, `in_progress`
 * while the cloud works, and always ends: without a run it is completed as
 * `neutral` with the reason, so that a required check cannot block a pull
 * request for ever. A completed check is never opened again, and only the
 * newest check of a commit waits: it replaces the ones before it.
 *
 * @module run
 */

import { withoutSecretParams } from '@frontguard/cloud-api/redact';
import { readRefusal, refusalForUsers, teamToSet } from '@frontguard/cloud-api/refusal';
import { installationToken, resolveInstallationCredential, type Credential, type GitHubAppEnv } from './env.js';
import { createCheckRun, getCheckRun, getOpenPullRequests, getRepoConfig, updateCheckRun, type RepoConfig } from './github-api.js';
import {
  assertSafePreviewUrl,
  inferPreviewUrl,
  matchesPreview,
  previewProject,
  templateProblem,
  type InferredPreviewUrl,
  type ObservedPreview,
} from './preview-url.js';
import { readRepoConfig, type CloudRunConfig } from './repo-config.js';
import {
  forgetEnding,
  isOlder,
  listEndings,
  listPending,
  recallPreviews,
  recallTested,
  recallCheckRunBinding,
  rememberCheckRunBinding,
  rememberEnding,
  rememberPending,
  rememberTested,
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
  /** Another worker has started a run for the same check, with another preview. */
  elsewhere?: boolean;
}

const SETTING = '`previewMatch`';

/** Which preview of a repository to test, if a setting says so. */
const previewMatch = (env: GitHubAppEnv, config: CloudRunConfig): string | undefined =>
  config.previewMatch ?? (env.FRONTGUARD_PREVIEW_MATCH?.trim() || undefined);

/** The setting and its value, for the text of a check. */
const nameMatch = (match: string, config: CloudRunConfig): string =>
  `${config.previewMatch ? SETTING : '`FRONTGUARD_PREVIEW_MATCH`'} (\`${match}\`)`;

const hostOf = ({ url }: InferredPreviewUrl): string => `\`${new URL(url).hostname}\``;

/** What a check says when it tested one of several previews and no setting names one. */
export function otherPreviewsNote(tested: ObservedPreview, seen: ObservedPreview[]): string | undefined {
  const others = new Map(seen.map((preview) => [previewProject(preview), hostOf(preview)]));
  others.delete(previewProject(tested));
  if (others.size === 0) return undefined;
  return (
    `This check tested ${hostOf(tested)}, the first preview of this commit. Also deployed: ${[...others.values()].join(', ')}. ` +
    `To choose the one to test, set ${SETTING} in the Frontguard configuration on the base branch: ` +
    '`.github/frontguard.yml`, or `frontguard.config.json` if the repository uses that. ' +
    'It is the deployment environment or the host, with `*` for any text.'
  );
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
    // Another worker may have started the run of this check.
    if (!runId && (await recallCheckRunBinding(checkRunId, env))) return;
    await rememberCheckRunBinding(env, checkRunId, {
      runId,
      owner: params.owner,
      repo: params.repo,
      commitSha: params.commitSha,
      installationId,
      createdAt: new Date().toISOString(),
      note: params.config.note,
      ...(runId && isUnnamed(env, params) ? { preview: params.preview } : {}),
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
      if (res.status === 409 && refusal.reason.includes('Idempotency-Key')) {
        return { ok: false, status: 502, error: 'Another preview of this commit is tested already', elsewhere: true };
      }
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

/** Whether the preview was only the first to be reported, not named by a setting or the template. */
const isUnnamed = (env: GitHubAppEnv, { preview, config }: { preview: InferredPreviewUrl; config: CloudRunConfig }): boolean =>
  preview.source !== 'template' && !previewMatch(env, config);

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

/** The state of a check on GitHub. Undefined when there is no check, or GitHub does not say. */
async function checkStatus(env: GitHubAppEnv, target: CheckTarget): Promise<string | undefined> {
  if (target.checkRunId == null || target.installationId == null) return undefined;
  try {
    const token = await installationToken(env, target.installationId);
    return (await getCheckRun(token, target.owner, target.repo, target.checkRunId)).status;
  } catch (err) {
    console.warn(`[github-app] The state of Check Run ${target.checkRunId} is not known: ${errorText(err)}`);
    return undefined;
  }
}

/** Ends checks that wait for a preview, unless another worker started or ended them in the meantime. */
async function endPending(env: GitHubAppEnv, waiting: PendingRun[], reason: string): Promise<void> {
  for (const pending of waiting) {
    try {
      if (!(await takePending(env, pending))) continue;
      if (pending.checkRunId != null && (await recallCheckRunBinding(pending.checkRunId, env))?.runId) continue;
      if ((await checkStatus(env, pending)) !== 'completed') await endWithoutRun(env, pending, reason);
    } catch (err) {
      console.error(`[github-app] Check Run ${pending.checkRunId} is left for the schedule`, err);
    }
  }
}

const REPLACED = 'A newer check of this commit replaced this one.';

/** Whether a check of this commit waits for its preview. */
export const isWaiting = async (env: GitHubAppEnv, request: RunRequest): Promise<boolean> =>
  (await listPending(env, request)).length > 0;

/** A commit that a pull request does not need a check of any more. */
export interface LeftCommit {
  owner: string;
  repo: string;
  commitSha: string;
  prNumber: number;
  reason: string;
}

/** Ends the check that waits for the preview of such a commit, unless it still is the newest one of an open pull request. */
export async function leaveCommit(env: GitHubAppEnv, left: LeftCommit): Promise<void> {
  try {
    const waiting = await listPending(env, left);
    const installationId = waiting[0]?.installationId;
    if (waiting.length === 0) return;
    const open = installationId ? await getOpenPullRequests(await installationToken(env, installationId), left.owner, left.repo, left.commitSha) : [];
    // It can also be the same one, opened again.
    if (open.length === 0) await endPending(env, waiting, left.reason);
    else for (const pending of waiting) if (!open.includes(pending.prNumber)) await rememberPending(env, { ...pending, prNumber: open[0]! });
  } catch (err) {
    console.error(`[github-app] The check of ${left.owner}/${left.repo}@${left.commitSha} is left for the schedule`, err);
  }
}

/** What a check says while its run is under way. It replaces that the check waits for a preview. */
const testing = (preview: InferredPreviewUrl): Omit<CheckRunInput, 'commitSha'> => ({
  status: 'in_progress',
  title: 'Testing the preview',
  summary: `Frontguard takes screenshots of ${hostOf(preview)} and compares them.`,
});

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
  if (!result.ok && result.elsewhere) return { status: 200, body: { triggered: false, reason: result.error, checkRunId } };
  if (!result.ok) {
    await endWithoutRun(env, target, result.error);
    return { status: result.status, body: { triggered: false, checkRunId, error: result.error } };
  }
  if (checkRunId != null && target.installationId != null && isUnnamed(env, { preview, config: target.config })) {
    await rememberTested(env, target, { checkRunId, installationId: target.installationId, preview }).catch((err: unknown) => {
      console.warn(`[github-app] Check Run ${checkRunId} does not learn of later previews: ${errorText(err)}`);
    });
  }
  return { status: 200, body: { triggered: true, runId: result.runId, checkRunId } };
}

/** Tests a pull request now, or as soon as its preview is deployed. */
export async function startRun(env: GitHubAppEnv, request: RunRequest): Promise<RunAttempt> {
  const { owner, repo, commitSha, installationId } = request;
  const previews = await recallPreviews(env, owner, repo, commitSha).catch((err: unknown) => {
    console.error(`[github-app] The previews of ${owner}/${repo}@${commitSha} could not be read`, err);
    return [];
  });

  const canCheck = Boolean(env.GITHUB_APP_ID && env.GITHUB_APP_PRIVATE_KEY && installationId);
  let config: CloudRunConfig = { settings: {} };
  let configPath: string | null = null;
  let problem: string | undefined;
  if (canCheck) {
    let file: RepoConfig | null = null;
    try {
      // Strictly from the trusted base branch, never from the pull request.
      file = await getRepoConfig(await installationToken(env, installationId!), owner, repo, request.baseRef);
    } catch (err) {
      // Non-fatal: the run is still useful without the settings.
      console.warn(`[github-app] Configuration not available: ${errorText(err)}`);
      config.note = `The repository's Frontguard configuration could not be read, so the defaults were used (${errorText(err)}).`;
    }
    configPath = file?.path ?? null;
    try {
      config = file ? readRepoConfig(file) : config;
    } catch (err) {
      problem = errorText(err);
    }
  }

  const match = previewMatch(env, config);
  const source = {
    event: {
      number: request.prNumber,
      pull_request: { head: { sha: commitSha, ref: request.branch } },
      repository: { name: repo, owner: { login: owner } },
    },
    template: env.FRONTGUARD_PREVIEW_URL_TEMPLATE,
    observed: previews.find((seen) => !match || matchesPreview(match, seen)),
  };
  const preview = inferPreviewUrl(source);
  if (!preview) problem ??= templateProblem(source);

  let checkRunId: number | undefined;
  if (canCheck) {
    try {
      const token = await installationToken(env, installationId!);
      const payload = buildCheckRunPayload(
        preview
          ? { commitSha, ...testing(preview) }
          : {
              commitSha,
              status: 'queued',
              title: 'Waiting for the preview deployment',
              summary: `The check starts when Vercel, Netlify or Cloudflare Pages reports a preview of this commit${match ? ` that matches ${nameMatch(match, config)}` : ''}. It ends without a result after ${PREVIEW_WAIT_MINUTES} minutes.`,
            },
      );
      checkRunId = (await createCheckRun(token, owner, repo, payload)).id;
    } catch (err) {
      // Non-fatal: the run is still useful without the check.
      console.warn(`[github-app] Check Run not available: ${errorText(err)}`);
    }
  }
  const since = Date.now();
  const older = await listPending(env, request)
    .then((waiting) => waiting.filter((pending) => isOlder(pending, { checkRunId, since })))
    .catch((err: unknown) => {
      console.error(`[github-app] Earlier checks of ${owner}/${repo}@${commitSha} are left for the schedule`, err);
      return [];
    });
  // Without a check of its own, this request leaves it to the one that waits.
  const replaceOlder = () => (canCheck && checkRunId == null ? undefined : endPending(env, older, REPLACED));

  if (problem) {
    await endWithoutRun(env, { ...request, checkRunId }, problem);
    await replaceOlder();
    return { status: 200, body: { triggered: false, reason: problem, checkRunId, config: configPath } };
  }

  const target = { ...request, checkRunId, config };
  try {
    if (!preview) {
      if (checkRunId != null || !canCheck || older.length === 0) await rememberPending(env, { ...target, since });
      await replaceOlder();
      return { status: 200, body: { triggered: false, reason: NO_PREVIEW, checkRunId, config: configPath } };
    }
    const { status, body } = await launch(env, target, preview);
    await replaceOlder();
    return {
      status,
      body: { ...body, previewUrl: withoutSecretParams(preview.url), previewSource: preview.source, config: configPath },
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
  preview: ObservedPreview,
): Promise<RunAttempt | null> {
  const [pending, ...older] = await listPending(env, { owner, repo, commitSha: sha });
  if (!pending) {
    await tellOfOtherPreview(env, owner, repo, sha);
    return null;
  }
  await endPending(env, older, REPLACED);
  const match = previewMatch(env, pending.config);
  if (match && !matchesPreview(match, preview)) return null;
  if (!(await takePending(env, pending))) return null;
  const status = await checkStatus(env, pending);
  if (status === 'completed') {
    // Another worker took it, and KV did not say so yet.
    await tellOfOtherPreview(env, owner, repo, sha);
    return null;
  }
  if (status !== 'in_progress') await updateCheck(env, pending, testing(preview));
  try {
    const attempt = await launch(env, pending, preview);
    if (!attempt.body.triggered) await tellOfOtherPreview(env, owner, repo, sha);
    return attempt;
  } catch (err) {
    // Another run is not possible: its idempotency key would find the first one.
    await rememberPending(env, pending).catch((again: unknown) => {
      console.error(`[github-app] ${owner}/${repo}@${sha} is only remembered by this isolate`, again);
    });
    throw err;
  }
}

/** Adds to a check that is completed already that the commit has a preview of another project too. */
async function tellOfOtherPreview(env: GitHubAppEnv, owner: string, repo: string, sha: string): Promise<void> {
  try {
    const tested = await recallTested(env, owner, repo, sha);
    const note = tested && otherPreviewsNote(tested.preview, await recallPreviews(env, owner, repo, sha));
    if (!note) return;
    const token = await installationToken(env, tested.installationId);
    const { status, output } = await getCheckRun(token, owner, repo, tested.checkRunId);
    // One that is not completed gets the note with its result.
    if (status !== 'completed' || !output?.title || output.summary?.includes(SETTING)) return;
    await updateCheckRun(token, owner, repo, tested.checkRunId, {
      output: { title: output.title, summary: [output.summary, note].filter(Boolean).join('\n\n') },
    });
  } catch (err) {
    console.error(`[github-app] The check of ${owner}/${repo}@${sha} does not name its other preview: ${errorText(err)}`);
  }
}

/**
 * Scheduled work: ends the checks of pull requests whose preview never came.
 * Also starts runs whose preview was reported at the same moment as the pull
 * request, when neither webhook saw the other, and ends the checks that GitHub did not let end before.
 */
export async function sweepPending(env: GitHubAppEnv, now = Date.now()): Promise<void> {
  const seen = new Set<string>();
  // The newest check of a commit comes first, and takes care of the others.
  for (const pending of await listPending(env)) {
    const commit = `${pending.owner}/${pending.repo}@${pending.commitSha}`;
    if (seen.has(commit)) continue;
    seen.add(commit);
    try {
      await sweepOne(env, pending, now);
    } catch (err) {
      console.error(`[github-app] ${pending.owner}/${pending.repo}@${pending.commitSha} is left for the next time`, err);
    }
  }
  for (const ending of await listEndings(env)) {
    try {
      const tooLate = now - ending.since >= END_RETRY_HOURS * 60 * 60_000;
      if (tooLate || (await checkStatus(env, ending)) === 'completed' || (await tellNoRun(env, ending, ending.reason))) await forgetEnding(env, ending.checkRunId);
    } catch (err) {
      console.error(`[github-app] Check Run ${ending.checkRunId} is left for the next time`, err);
    }
  }
}

async function sweepOne(env: GitHubAppEnv, pending: PendingRun, now: number): Promise<void> {
  const { owner, repo, commitSha, since, config } = pending;
  const previews = await recallPreviews(env, owner, repo, commitSha);
  const match = previewMatch(env, config);
  const preview = previews.find((seen) => !match || matchesPreview(match, seen));
  if (preview) {
    await startPending(env, owner, repo, commitSha, preview);
  } else if (now - since >= PREVIEW_WAIT_MINUTES * 60_000) {
    const missing = match
      ? `No preview deployment of this commit that matches ${nameMatch(match, config)} was reported within ${PREVIEW_WAIT_MINUTES} minutes. ` +
        (previews.length > 0 ? `Reported: ${[...new Set(previews.map(hostOf))].join(', ')}. ` : '')
      : `No preview deployment of this commit was reported within ${PREVIEW_WAIT_MINUTES} minutes. `;
    await endPending(env, [pending], `${missing}Re-run this check once the preview is deployed.`);
  }
  if (!preview) {
    const older = (await listPending(env, pending)).filter((other) => isOlder(other, pending));
    await endPending(env, older, REPLACED);
  }
}
