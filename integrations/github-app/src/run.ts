/**
 * From a pull request to a cloud run, and the Check Run that follows it.
 *
 * A Check Run is `queued` while the preview is not deployed, `in_progress`
 * while the cloud works, and always ends. Without a run it is completed with
 * the reason: as `action_required`, which blocks a required check, when somebody
 * has to do something first, and as `neutral` when no API key is set up yet or
 * there is no preview to test. `neutral` lets a required check pass, so a check never
 * ends like that when an earlier one of the same commit has a result: see
 * {@link whatStands}. A completed check is never opened again, and only the
 * newest check of a commit waits: it replaces the ones before it.
 *
 * @module run
 */

import { withoutSecretParams } from '@frontguard/cloud-api/redact';
import { readRefusal, refusalFrom, refusalForUsers, teamToSet, type Refusal } from '@frontguard/cloud-api/refusal';
import { installationToken, resolveInstallationCredential, UNREADABLE, type Credential, type GitHubAppEnv } from './env.js';
import { createCheckRun, getCheckRun, listCheckRuns, getChangedConfig, getOpenPullRequests, getPullRequest, getRepoConfig, listCommitStatuses, listDeployments, updateCheckRun, type ListedCheck, type RepoConfig } from './github-api.js';
import {
  assertSafePreviewUrl,
  inferPreviewUrl,
  matchesPreview,
  previewProject,
  previewUrlFromCommitStatus,
  previewUrlFromDeploymentStatus,
  templateProblem,
  type InferredPreviewUrl,
  type ObservedPreview,
} from './preview-url.js';
import { readRepoConfig, type CloudRunConfig } from './repo-config.js';
import { retried, RETRY_AFTER_MS, RETRY_WITHIN_MS } from './retry.js';
import {
  begunAt,
  forgetBegun,
  forgetEnding,
  forgetPending,
  isOlder,
  leavePending,
  listBegun,
  listEndings,
  listPending,
  renamePending,
  newBegunId,
  recallPreviews,
  recallTested,
  recallCheckRunBinding,
  rememberBegun,
  rememberCheckRunBinding,
  rememberEnding,
  rememberPending,
  rememberPreviews,
  rememberTested,
  takePending,
  type BegunCheck,
  type EndingCheck,
  type PendingRun,
  type RunRequest,
} from './state.js';
import { buildCheckRunPayload, CHECK_NAME, type CheckRunInput } from './webhook.js';

const CLOUD_API_TIMEOUT_MS = 15_000;
const PREVIEW_WAIT_MINUTES = 30;
const END_RETRY_HOURS = 24;
/** Longer than a worker can need from a webhook to the answer of the Cloud API, with every repeated try. */
const BEGUN_FOR_MS = 5 * 60_000;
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
  /** The reason and what to do about it, for the check. */
  advice: string;
  /** The Cloud API answered, so its dashboard can be opened. */
  answered?: boolean;
  /** The Cloud API does not accept the request itself: for what its settings say, or for the account of the API key. */
  refused?: 'settings' | 'account';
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
    '`.github/frontguard.yml`, or in `frontguard.config.json` or under `frontguard` in `package.json` if the settings are there. ' +
    'It is the deployment environment or the host, with `*` for any text.'
  );
}

/** A reason as a sentence. */
const sentence = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`);

const ASK_FOR_PROJECT = 'ask whoever set up Frontguard here to make that project available';

/** What to do about an answer other than a run. */
function adviceFor(status: number, refusal: Refusal): string {
  const reason = sentence(refusalForUsers(refusal) || `The Frontguard Cloud API returned HTTP ${status}`);
  if (refusal.teamIds.length > 0) return `${reason} Then re-run this check.`;
  if (status === 401) return `${reason} The Frontguard Cloud API does not accept the API key of this installation. Ask whoever set up Frontguard here to replace it, then re-run this check.`;
  if (status === 402) return `${reason} Ask whoever set up Frontguard here to raise the limit, or wait until it starts again, then re-run this check.`;
  if (status === 429) return `${reason} Re-run this check in a few minutes.`;
  if (refusal.setting === 'projectId') return `${reason} Correct \`projectId\` in the Frontguard configuration of this repository, or ${ASK_FOR_PROJECT}, then re-run this check.`;
  if (refusal.about === 'account') return `${reason} Ask whoever set up Frontguard here to correct that, then re-run this check.`;
  return `${reason} Correct that in the Frontguard configuration of this repository, or ask whoever set up Frontguard here, then re-run this check.`;
}

const noAnswer = (why: string): string => `The Frontguard Cloud API did not answer (${why}). Re-run this check in a few minutes.`;

/** Whether the same request can get another answer a moment later. */
const isPassing = (status: number): boolean => status >= 500 || status === 408;

/** Whether an answer can be about the settings of a request, such as a threshold or the id of a project. */
const isAboutRequest = (status: number): boolean => status === 400 || status === 403 || status === 404;

/** Asks for a run, again when the cloud does not answer. Only with a key, so that there is one run. */
async function sendRun(url: string, init: RequestInit & { headers: Record<string, string> }): Promise<Response> {
  const since = Date.now();
  const send = () => fetch(url, { ...init, signal: AbortSignal.timeout(CLOUD_API_TIMEOUT_MS) });
  for (const pause of init.headers['Idempotency-Key'] ? RETRY_AFTER_MS : []) {
    const res = await send().catch((err: unknown) => {
      if (Date.now() - since > RETRY_WITHIN_MS) throw err;
      return undefined;
    });
    if (res && (!isPassing(res.status) || Date.now() - since > RETRY_WITHIN_MS)) return res;
    await new Promise((resolve) => setTimeout(resolve, pause));
  }
  return send();
}

/** What the settings of a run have in common, whether it is started or only checked. */
const runBody = (params: RunRequest, settings: CloudRunConfig['settings'], preview: InferredPreviewUrl) => ({
  projectId: `${params.owner}/${params.repo}`,
  ...settings,
  url: preview.url,
  previewSource: preview.source,
  github: {
    owner: params.owner,
    repo: params.repo,
    commitSha: params.commitSha,
    prNumber: params.prNumber,
    repositoryId: params.repositoryId,
  },
});

/** Where the Cloud API is asked, for the team that pays. */
const cloudUrl = (env: GitHubAppEnv, credential: Credential, path: string): string =>
  `${env.FRONTGUARD_API_URL!.replace(/\/+$/, '')}${path}${credential.teamId ? `?teamId=${encodeURIComponent(credential.teamId)}` : ''}`;

/** Why settings are refused: for what they say, or for the account of the API key, which no pull request can change. */
interface SettingsRefusal {
  reason: string;
  isAboutSettings: boolean;
  setting?: string;
}

/** An older API does not say what a refusal is about. */
const isAboutSettings = ({ about }: Refusal): boolean => about === undefined || about === 'settings';

/** For whoever runs the app. A check can be public, so it names no team. */
const logAccount = (installationId: number | undefined, refusal: Refusal): void =>
  console.error(`[github-app] The Cloud API refused a run of installation ${installationId}: ${refusal.reason} ${teamToSet(refusal)}`.trim());

/**
 * Asks the Cloud API whether it accepts these settings, without a run. The answer is the reason why not, or
 * null when it does. Undefined when it cannot say, as an older one. Throws when it does not answer.
 */
async function whyRefused(
  env: GitHubAppEnv,
  credential: Credential,
  target: RunRequest,
  settings: CloudRunConfig['settings'],
  preview: InferredPreviewUrl,
): Promise<SettingsRefusal | null | undefined> {
  const { status, answer } = await retried(async () => {
    const res = await fetch(cloudUrl(env, credential, '/v1/run/validate'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${credential.apiKey}` },
      body: JSON.stringify(runBody(target, settings, preview)),
      signal: AbortSignal.timeout(CLOUD_API_TIMEOUT_MS),
    });
    if (isPassing(res.status) || res.status === 429) throw new Error(`HTTP ${res.status}`);
    return { status: res.status, answer: (res.ok ? await res.json() : {}) as { valid?: unknown; status?: unknown } };
  });
  if (answer.valid === true) return null;
  if (answer.valid === false && isAboutRequest(Number(answer.status))) {
    const refusal = refusalFrom(answer);
    if (refusal.about === 'account') logAccount(target.installationId, refusal);
    return { reason: sentence(refusal.reason), isAboutSettings: isAboutSettings(refusal), setting: refusal.setting };
  }
  console.warn(`[github-app] The Cloud API did not check the settings: HTTP ${status}`);
  return undefined;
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
    const error = err instanceof Error ? err.message : 'Preview URL failed SSRF validation';
    return { ok: false, status: 400, error, advice: `The preview cannot be tested: ${sentence(error)} Correct its address, then re-run this check.` };
  }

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
  } catch (err) {
    return { ok: false, status: 502, error: errorText(err), advice: couldNotStart(err) };
  }

  try {
    const res = await sendRun(cloudUrl(env, credential, '/v1/run'), {
      method: 'POST',
      headers,
      body: JSON.stringify({
        ...runBody(params, params.config.settings, params.preview),
        installationId: params.installationId,
        checkRunId: params.checkRunId,
      }),
    });

    if (!res.ok) {
      const refusal = await readRefusal(res);
      if (res.status === 409 && refusal.reason.includes('Idempotency-Key')) {
        return { ok: false, status: 502, error: 'Another preview of this commit is tested already', advice: '', elsewhere: true };
      }
      if (refusal.about === 'account') logAccount(installationId, refusal);
      const error = refusalForUsers(refusal) || `Cloud API returned HTTP ${res.status}`;
      const refused = !isAboutRequest(res.status) ? undefined : isAboutSettings(refusal) ? 'settings' : 'account';
      if (isPassing(res.status)) return { ok: false, status: 502, error, advice: noAnswer(`HTTP ${res.status}`) };
      return { ok: false, status: 502, error, advice: adviceFor(res.status, refusal), answered: true, refused };
    }
    const data = (await res.json().catch(() => ({}))) as { id?: string };
    if (typeof data.id !== 'string' || !data.id) {
      const error = `Cloud API returned HTTP ${res.status}`;
      return { ok: false, status: 502, error, advice: noAnswer(`HTTP ${res.status} without a run`) };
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
      advice: noAnswer(errorText(err)),
    };
  }
}

/** Whether the preview was only the first to be reported, not named by a setting or the template. */
const isUnnamed = (env: GitHubAppEnv, { preview, config }: { preview: InferredPreviewUrl; config: CloudRunConfig }): boolean =>
  preview.source !== 'template' && !previewMatch(env, config);

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const couldNotStart = (err: unknown): string => `Frontguard could not start the run (${errorText(err)}). Re-run this check to try again.`;

/** What a run depends on is not known. A run without it could pass although it tested something else. */
const notRead = (what: string, err: unknown): string =>
  `Nothing was tested, because ${what} could not be read (${errorText(err)}). Re-run this check in a few minutes.`;

type CheckTarget = RunRequest & { checkRunId?: number; begun?: string };

/** The check has a run or an end, or waits for its preview. When this fails, the schedule finds that out. */
async function settle(env: GitHubAppEnv, target: CheckTarget): Promise<void> {
  if (!target.begun) return;
  await forgetBegun(env, target, target.begun).catch((err: unknown) => {
    console.warn(`[github-app] The schedule looks at Check Run ${target.checkRunId} again: ${errorText(err)}`);
  });
}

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

/** How a check ends that gets no run. */
type Ending = Pick<EndingCheck, 'reason' | 'conclusion' | 'detailsUrl' | 'isRepair'>;

const REPLACED = 'A newer check of this commit replaced this one.';

const BLOCKS_UNTIL_TESTED = 'so this one blocks until the commit is tested again: re-run this check, or push a new commit.';

const STILL_UNDER_WAY = `An earlier check of this commit is still under way, ${BLOCKS_UNTIL_TESTED}`;

/**
 * What the checks of a commit have said. GitHub looks at the newest check only, and lets `neutral` pass, so a check that
 * compared nothing must not take the place of one that did, or that blocked.
 */
export function whatStands(checks: ListedCheck[]): { /** The last result of a comparison. */ compared?: 'success' | 'failure'; isBlocked: boolean; /** One can still get a result. */ isOpen: boolean } {
  // One that blocks because of another says nothing of its own: the other is in the list too. Two that end at once can each
  // block because of the other.
  const isBecauseOfAnother = ({ conclusion, output }: ListedCheck) => conclusion === 'action_required' && Boolean(output?.summary?.includes(BLOCKS_UNTIL_TESTED));
  const said = checks.filter((check) => check.status === 'completed' && !isBecauseOfAnother(check)).sort((a, b) => a.id - b.id).flatMap(({ conclusion }) => conclusion ?? []);
  const compared = said.filter((conclusion): conclusion is 'success' | 'failure' => conclusion === 'success' || conclusion === 'failure').at(-1);
  return { compared, isBlocked: said.some((conclusion) => !['success', 'neutral', 'skipped'].includes(conclusion)), isOpen: checks.some(({ status }) => status !== 'completed') };
}

/** What stood before a check. */
export const whatStoodBefore = async (env: GitHubAppEnv, target: CheckedCommit, checkRunId: number) =>
  whatStands((await checksOf(env, target)).filter(({ id }) => id < checkRunId));

/** What a run without a comparison says when the commit failed before. */
export const NOTHING_COMPARED_AFTER_FAILURE =
  'An earlier check of this commit failed and this one compared nothing, so it blocks. ' +
  'If the pages look right, save their screenshots as baselines. Then re-run this check.';

/**
 * Two checks of a commit can be open at once, and the older one can end last. When it fails, a newer one that has ended as
 * `neutral` must not hide that. When it has nothing to say, a newer one must not go on blocking because of it. Changes the
 * newest check of the commit if so, and does nothing otherwise. Whichever of the two ends last has to call it.
 */
export async function lookAgainAtNewest(env: GitHubAppEnv, target: CheckedCommit): Promise<void> {
  const checks = (await checksOf(env, target)).sort((a, b) => a.id - b.id);
  const newest = checks.at(-1);
  const before = whatStands(checks.slice(0, -1));
  const summary = newest?.output?.summary ?? undefined;
  const change = async (conclusion: 'action_required' | 'neutral', text: Pick<CheckRunInput, 'summary' | 'note'>) =>
    updateCheckRun(await installationToken(env, target.installationId!), target.owner, target.repo, newest!.id, {
      ...buildCheckRunPayload({ commitSha: target.commitSha, status: 'completed', conclusion, title: newest!.output?.title ?? undefined, ...text }),
    });
  if (newest?.conclusion === 'neutral' && before.compared === 'failure') {
    await change('action_required', { summary, note: NOTHING_COMPARED_AFTER_FAILURE });
  } else if (newest?.conclusion === 'action_required' && summary?.includes(STILL_UNDER_WAY) && !before.compared && !before.isBlocked && !before.isOpen) {
    await change('neutral', { summary: summary.replace(STILL_UNDER_WAY, '').trim() });
  }
}

/** Why a check may not end as `neutral`, if it may not. Throws when GitHub does not say what the earlier ones were. */
async function whyNotNeutral(env: GitHubAppEnv, target: CheckTarget, { isRepair }: Ending): Promise<string | undefined> {
  if (target.checkRunId == null || target.installationId == null) return undefined;
  const { compared, isBlocked, isOpen } = await retried(() => whatStoodBefore(env, target, target.checkRunId!));
  if (compared === 'failure') return `An earlier check of this commit failed, ${BLOCKS_UNTIL_TESTED}`;
  if (isOpen) return STILL_UNDER_WAY;
  if (isRepair) return undefined;
  if (isBlocked) return `An earlier check of this commit could not be done, ${BLOCKS_UNTIL_TESTED}`;
  return compared ? `An earlier check of this commit has compared its pages, ${BLOCKS_UNTIL_TESTED}` : undefined;
}

/** {@link lookAgainAtNewest}. False when GitHub did not let it, so that the schedule tries again. */
async function looksAgain(env: GitHubAppEnv, target: CheckTarget): Promise<boolean> {
  try {
    await retried(() => lookAgainAtNewest(env, target));
    return true;
  } catch (err) {
    console.warn(`[github-app] The newest check of ${target.commitSha} is looked at again later: ${errorText(err)}`);
    return false;
  }
}

/** Every check without a run ends here. False when GitHub did not take it, or did not say what the other checks of the commit are. */
async function tellNoRun(env: GitHubAppEnv, target: CheckTarget, ending: Ending): Promise<boolean> {
  const { reason, conclusion = 'neutral', detailsUrl } = ending;
  let why: string | undefined;
  try {
    why = conclusion === 'neutral' ? await whyNotNeutral(env, target, ending) : undefined;
  } catch (err) {
    console.error(`[github-app] Check Run ${target.checkRunId} stays open, because the earlier ones are not known: ${errorText(err)}`);
    return false;
  }
  const isTold = await updateCheck(env, target, {
    status: 'completed',
    conclusion: why ? 'action_required' : conclusion,
    title: 'Visual check did not run',
    summary: [reason, why].filter(Boolean).join('\n\n'),
    detailsUrl,
  });
  if (isTold && target.installationId != null && (why ? why === STILL_UNDER_WAY : conclusion === 'neutral')) {
    return looksAgain(env, target);
  }
  return isTold;
}

/** An ending that blocks a required check until somebody has done what the reason says. */
const mustAct = (reason: string, detailsUrl?: string): Ending => ({ reason, conclusion: 'action_required', detailsUrl });

/** The pull request itself makes the settings valid. It must not be blocked by what it repairs, and only the base branch counts. */
const REPAIRS: Ending = {
  isRepair: true,
  reason:
    'This pull request repairs the Frontguard configuration. Nothing was tested, because the configuration of the base branch counts and it is not valid. ' +
    'The new one counts after the merge.',
};

const mayRepair = (but: string): Ending => ({
  isRepair: true,
  reason:
    'This pull request changes the Frontguard configuration. Nothing was tested, because the configuration of the base branch counts and it is not valid. ' +
    `The new one can be read, but ${but}`,
});

/** The same while the Cloud API does not say whether it takes the new settings, for example without an API key. */
const MAY_REPAIR = mayRepair('the Cloud API did not say whether it accepts it.');

/** The same while it refuses every run, because of the account of the API key. */
const ACCOUNT_TOO = mayRepair('the account that runs Frontguard here also needs a correction before anything is tested. Ask whoever set up Frontguard here to correct that.');

const breaks = (why: string): Ending =>
  mustAct(`This pull request changes the Frontguard configuration to one that is not valid: ${sentence(why)} After the merge it would stop every visual check. Correct it in this pull request.`);

const staysBroken = (before: string, why: string): Ending =>
  mustAct(
    `The Frontguard configuration of the base branch is not valid: ${sentence(before)} ` +
      `This pull request changes it to one that is not valid either: ${sentence(why)} Correct it in this pull request.`,
  );

/** The project of the new settings belongs to a team that the API key may not test for, or that does not pay here. The file can name another one. */
const notItsProject = (why: string): Ending =>
  mustAct(
    `The Frontguard configuration of the base branch is not valid. This pull request changes it to one with a \`projectId\` that cannot be tested here: ${sentence(why)} ` +
      `After the merge it would stop every visual check. Correct it in this pull request, or ${ASK_FOR_PROJECT}.`,
  );

/** How the check ends when neither the configuration of the base branch nor the new one gets a run. */
const endOfBoth = (before: string, why: SettingsRefusal, proposed: CloudRunConfig['settings']): Ending => {
  if (why.isAboutSettings) return staysBroken(before, why.reason);
  return why.setting === 'projectId' && proposed.projectId ? notItsProject(why.reason) : ACCOUNT_TOO;
};

/** How the check of a pull request ends that changes a configuration nobody can read to one that can be read. */
async function endRepair(
  env: GitHubAppEnv,
  request: RunRequest,
  { problem, proposed, preview }: { problem: string; proposed: CloudRunConfig['settings']; preview: InferredPreviewUrl | null | undefined },
): Promise<Ending> {
  let credential: Awaited<ReturnType<typeof resolveInstallationCredential>> = null;
  try {
    if (env.FRONTGUARD_API_URL) credential = await resolveInstallationCredential(env, request.installationId);
  } catch (err) {
    return mustAct(couldNotStart(err));
  }
  let why: SettingsRefusal | null | undefined;
  try {
    // The settings are the same for every preview, so that the answer does not have to wait for one.
    if (credential && credential !== UNREADABLE) why = await whyRefused(env, credential, request, proposed, preview ?? ANY_PREVIEW);
  } catch (err) {
    return mustAct(noAnswer(errorText(err)));
  }
  if (why === null) return REPAIRS;
  if (!why) return MAY_REPAIR;
  return endOfBoth(problem, why, proposed);
}
const ANY_PREVIEW: InferredPreviewUrl = { url: 'https://example.com', source: 'template' };

/**
 * Completes a check that gets no run. When GitHub does not take that, the schedule tries again. False when that is not
 * remembered either.
 */
async function endWithoutRun(env: GitHubAppEnv, target: CheckTarget, ending: Ending): Promise<boolean> {
  const isOver = (await tellNoRun(env, target, ending)) || (await keepEnding(env, target, ending));
  if (isOver) await settle(env, target);
  return isOver;
}

async function keepEnding(env: GitHubAppEnv, target: CheckTarget, ending: Ending): Promise<boolean> {
  if (target.checkRunId == null) return true;
  const { owner, repo, prNumber, commitSha, branch, baseRef, installationId, checkRunId } = target;
  const request = { owner, repo, prNumber, commitSha, branch, baseRef, installationId };
  try {
    await rememberEnding(env, { ...request, ...ending, checkRunId, since: Date.now() });
    return true;
  } catch (err) {
    console.error(`[github-app] Check Run ${checkRunId} stays open: ${errorText(err)}`);
    return false;
  }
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
  // The newest one last: as long as an older one is open, it does not end as `neutral`.
  for (const pending of [...waiting].reverse()) {
    if (!takePending(pending)) continue;
    try {
      const hasRun = pending.checkRunId != null && Boolean((await recallCheckRunBinding(pending.checkRunId, env))?.runId);
      const isOver = hasRun || (await checkStatus(env, pending)) === 'completed' || (await endWithoutRun(env, pending, { reason }));
      // Not before it has ended: nobody else would do that when the worker stops here.
      if (isOver) await forgetPending(env, pending);
      else leavePending(pending);
    } catch (err) {
      leavePending(pending);
      console.error(`[github-app] Check Run ${pending.checkRunId} is left for the schedule`, err);
    }
  }
}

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
  target: CheckTarget & Pick<PendingRun, 'config' | 'proposed'> & { since?: number },
  preview: InferredPreviewUrl,
): Promise<RunAttempt> {
  const { checkRunId } = target;
  const credential = env.FRONTGUARD_API_URL
    ? await resolveInstallationCredential(env, target.installationId)
    : null;
  if (!credential) {
    const reason = env.FRONTGUARD_API_URL
      ? 'Nothing was tested, because no Frontguard API key is set for this installation of the GitHub App. Add one as its README describes, then re-run this check.'
      : 'Nothing was tested, because the GitHub App does not know its Cloud API. Set FRONTGUARD_API_URL, then re-run this check.';
    await endWithoutRun(env, target, { reason });
    return { status: 200, body: { triggered: false, reason, checkRunId } };
  }
  if (credential === UNREADABLE) {
    const reason = 'The stored API key of this installation cannot be read. Save it again, then re-run this check.';
    console.error(`[github-app] Installation ${target.installationId}: ${reason}`);
    await endWithoutRun(env, target, mustAct(reason));
    return { status: 200, body: { triggered: false, reason, checkRunId } };
  }
  const { config, proposed, ...request } = target;
  let why: SettingsRefusal | null | undefined;
  let onBase: SettingsRefusal | null | undefined;
  try {
    why = proposed && (await whyRefused(env, credential, request, proposed, preview));
    if (why) onBase = await whyRefused(env, credential, request, config.settings, preview);
  } catch (err) {
    const error = noAnswer(errorText(err));
    await endWithoutRun(env, target, mustAct(error));
    return { status: 502, body: { triggered: false, checkRunId, error } };
  }
  if (why) {
    // The API checks what the settings say before it looks at the account. When it refuses both for the same, the run below says why.
    if (onBase === null || (why.isAboutSettings && onBase?.isAboutSettings === false)) {
      await endWithoutRun(env, target, breaks(why.reason));
      return { status: 200, body: { triggered: false, reason: why.reason, checkRunId } };
    }
  }
  const result = await triggerCloudRun(env, credential, { ...request, config, preview });
  if (result.ok || result.elsewhere) await settle(env, target);
  if (!result.ok && result.elsewhere) return { status: 200, body: { triggered: false, reason: result.error, checkRunId } };
  if (!result.ok && result.refused && why === null) {
    await endWithoutRun(env, target, REPAIRS);
    return { status: 200, body: { triggered: false, reason: result.error, checkRunId } };
  }
  if (!result.ok && result.refused === 'settings' && why) {
    await endWithoutRun(env, target, endOfBoth(result.error, why, proposed!));
    return { status: 200, body: { triggered: false, reason: why.reason, checkRunId } };
  }
  if (!result.ok) {
    await endWithoutRun(env, target, mustAct(result.advice, result.answered ? `${env.FRONTGUARD_API_URL!.replace(/\/+$/, '')}/dashboard` : undefined));
    return { status: result.status, body: { triggered: false, checkRunId, error: result.error } };
  }
  if (checkRunId != null && target.installationId != null && isUnnamed(env, { preview, config: target.config })) {
    await rememberTested(env, target, { checkRunId, installationId: target.installationId, preview }).catch((err: unknown) => {
      console.warn(`[github-app] Check Run ${checkRunId} does not learn of later previews: ${errorText(err)}`);
    });
  }
  return { status: 200, body: { triggered: true, runId: result.runId, checkRunId } };
}

/** The configuration that a pull request brings, if it changes the one of its base branch. */
async function changedConfig(env: GitHubAppEnv, request: RunRequest, onBase: RepoConfig | null): Promise<{ file: RepoConfig | null } | undefined> {
  const { owner, repo, baseRef, commitSha: head, installationId } = request;
  return getChangedConfig(await installationToken(env, installationId!), owner, repo, { baseRef, head }, onBase);
}

type CheckedCommit = Pick<RunRequest, 'owner' | 'repo' | 'commitSha' | 'installationId'>;

export const checksOf = async (env: GitHubAppEnv, { owner, repo, commitSha, installationId }: CheckedCommit) =>
  listCheckRuns(await installationToken(env, installationId!), owner, repo, { commitSha, name: CHECK_NAME });

/**
 * Asks GitHub which previews a commit has. Their events are forgotten after a week, or came to another worker without KV.
 * Answers with all that are known now. When GitHub does not say, the check waits for an event as before.
 */
async function findPreviews(env: GitHubAppEnv, { owner, repo, commitSha, installationId }: RunRequest): Promise<ObservedPreview[]> {
  const ask = async <T extends { at: string }>(
    list: (token: string, owner: string, repo: string, sha: string) => Promise<T[]>,
    read: (event: T) => ObservedPreview | null,
  ) => {
    try {
      const events = await list(await installationToken(env, installationId!), owner, repo, commitSha);
      return events.flatMap((event) => {
        const preview = read(event);
        return preview ? [{ ...preview, at: Date.parse(event.at) || 0 }] : [];
      });
    } catch (err) {
      console.warn(`[github-app] GitHub did not say which previews ${owner}/${repo}@${commitSha} has: ${errorText(err)}`);
      return [];
    }
  };
  const found = await Promise.all([
    ask(listDeployments, (event) => {
      const preview = previewUrlFromDeploymentStatus(event);
      return preview && { ...preview, environment: event.deployment.environment };
    }),
    ask(listCommitStatuses, (event) => {
      const preview = previewUrlFromCommitStatus(event);
      return preview && { ...preview, environment: event.context };
    }),
  ]);
  return rememberPreviews(env, owner, repo, commitSha, found.flat().sort((a, b) => a.at - b.at));
}

/** Creates a check once: when an answer does not come, GitHub can have created it. */
export async function createOnce(env: GitHubAppEnv, request: CheckedCommit, id: string, payload: Record<string, unknown>): Promise<number> {
  let isUnsure = false;
  return retried(async () => {
    const there = isUnsure ? (await checksOf(env, request)).find((check) => check.external_id === id) : undefined;
    if (there) return there.id;
    const token = await installationToken(env, request.installationId!);
    isUnsure = true;
    return (await createCheckRun(token, request.owner, request.repo, { ...payload, external_id: id })).id;
  });
}

/**
 * Tests a pull request now, or as soon as its preview is deployed. `again` is a check that an earlier worker began.
 */
export async function startRun(env: GitHubAppEnv, request: RunRequest, again?: Pick<BegunCheck, 'id' | 'checkRunId'>): Promise<RunAttempt> {
  const { owner, repo, commitSha, installationId } = request;
  const canCheck = Boolean(env.GITHUB_APP_ID && env.GITHUB_APP_PRIVATE_KEY && installationId);
  const begun = canCheck ? (again?.id ?? newBegunId()) : undefined;
  if (begun) {
    // Before anything else. The worker can stop at any time, and GitHub does not send the webhook again.
    await rememberBegun(env, { ...request, id: begun, checkRunId: again?.checkRunId, until: Date.now() + BEGUN_FOR_MS }).catch((err: unknown) => {
      console.error(`[github-app] The check of ${owner}/${repo}@${commitSha} is only known to this worker`, err);
    });
  }
  let previewsUnread: { err: unknown } | undefined;
  let previews = await retried(() => recallPreviews(env, owner, repo, commitSha)).catch((err: unknown) => {
    console.error(`[github-app] The previews of ${owner}/${repo}@${commitSha} could not be read`, err);
    previewsUnread = { err };
    return [];
  });

  let config: CloudRunConfig = { settings: {} };
  let configPath: string | null = null;
  /** Why there can be no run, whatever the preview is. */
  let ending: Ending | undefined;
  let proposed: CloudRunConfig['settings'] | undefined;
  let problem: string | undefined;
  if (canCheck) {
    let file: RepoConfig | null | undefined;
    try {
      // Strictly from the trusted base branch, never from the pull request.
      file = await retried(async () => getRepoConfig(await installationToken(env, installationId!), owner, repo, request.baseRef));
    } catch (err) {
      console.error(`[github-app] The configuration of ${owner}/${repo} could not be read: ${errorText(err)}`);
      ending = mustAct(notRead('the Frontguard configuration of this repository', err));
    }
    configPath = file?.path ?? null;
    try {
      config = file ? readRepoConfig(file) : config;
    } catch (err) {
      problem = errorText(err);
      ending = mustAct(`${sentence(problem)} Correct it on the base branch, then re-run this check.`);
    }
    let changed: Awaited<ReturnType<typeof changedConfig>>;
    try {
      const onBase = file;
      if (onBase !== undefined) changed = await retried(() => changedConfig(env, request, onBase));
    } catch (err) {
      console.error(`[github-app] Whether ${owner}/${repo}@${commitSha} changes the configuration is not known: ${errorText(err)}`);
      ending ??= mustAct(notRead('whether this pull request changes the Frontguard configuration', err));
    }
    try {
      proposed = changed && readRepoConfig(changed.file).settings;
    } catch (err) {
      ending = problem ? staysBroken(problem, errorText(err)) : breaks(errorText(err));
    }
  }

  const match = previewMatch(env, config);
  const isWanted = (seen: ObservedPreview) => !match || matchesPreview(match, seen);
  if (canCheck && !ending && !previews.some(isWanted)) {
    previews = await findPreviews(env, request);
    if (previews.some(isWanted)) previewsUnread = undefined;
  }
  const source = {
    event: {
      number: request.prNumber,
      pull_request: { head: { sha: commitSha, ref: request.branch } },
      repository: { name: repo, owner: { login: owner } },
    },
    template: env.FRONTGUARD_PREVIEW_URL_TEMPLATE,
    observed: previews.find(isWanted),
  };
  const preview = inferPreviewUrl(source);
  if (problem && proposed) ending = await endRepair(env, request, { problem, proposed, preview });
  // Without a template the check waits, and the schedule reads the previews again.
  if (previewsUnread && preview) ending ??= mustAct(notRead('the previews of this commit', previewsUnread.err));
  const unusable = preview ? undefined : templateProblem(source);
  if (unusable) ending ??= mustAct(`${sentence(unusable)} Correct it, then re-run this check.`);

  let checkRunId = again?.checkRunId;
  const state: Omit<CheckRunInput, 'commitSha'> = preview
    ? testing(preview)
    : {
        status: 'queued',
        title: 'Waiting for the preview deployment',
        summary: `The check starts when Vercel, Netlify or Cloudflare Pages reports a preview of this commit${match ? ` that matches ${nameMatch(match, config)}` : ''}. It ends without a result after ${PREVIEW_WAIT_MINUTES} minutes.`,
      };
  if (checkRunId != null) {
    if (!ending) await updateCheck(env, { ...request, checkRunId }, state);
  } else if (begun) {
    try {
      checkRunId = await createOnce(env, request, begun, buildCheckRunPayload({ commitSha, ...state }));
    } catch (err) {
      // Nobody would hear of the result, and it could not be required. The schedule goes on with it.
      const error = `GitHub did not create the check (${errorText(err)}), so nothing was tested yet. It is tried again every few minutes.`;
      console.error(`[github-app] ${owner}/${repo}@${commitSha}: ${error}`);
      await rememberBegun(env, { ...request, id: begun }).catch((again: unknown) => {
        console.error(`[github-app] ${owner}/${repo}@${commitSha} is not tried again`, again);
      });
      return { status: 502, body: { triggered: false, error } };
    }
  }
  const since = Date.now();
  const older = await listPending(env, request)
    .then((waiting) => waiting.filter((pending) => isOlder(pending, { checkRunId, since })))
    .catch((err: unknown) => {
      console.error(`[github-app] Earlier checks of ${owner}/${repo}@${commitSha} are left for the schedule`, err);
      return [];
    });
  const replaceOlder = () => endPending(env, older, REPLACED);

  if (ending) {
    await replaceOlder();
    await endWithoutRun(env, { ...request, checkRunId, begun }, ending);
    return { status: 200, body: { triggered: false, reason: ending.reason, checkRunId, config: configPath } };
  }

  const target = { ...request, checkRunId, begun, config, ...(proposed ? { proposed } : {}) };
  try {
    if (!preview) {
      await rememberPending(env, { ...target, since });
      await settle(env, target);
      await replaceOlder();
      return { status: 200, body: { triggered: false, reason: NO_PREVIEW, checkRunId, config: configPath } };
    }
    await replaceOlder();
    const { status, body } = await launch(env, target, preview);
    return {
      status,
      body: { ...body, previewUrl: withoutSecretParams(preview.url), previewSource: preview.source, config: configPath },
    };
  } catch (err) {
    // Nothing remembers this pull request, and GitHub does not send the webhook again.
    console.error(`[github-app] ${owner}/${repo}@${commitSha} was not tested`, err);
    const reason = couldNotStart(err);
    await endWithoutRun(env, target, mustAct(reason));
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
  now: { repositoryId?: number; installationId?: number } = {},
): Promise<RunAttempt | null> {
  const commit = { owner, repo, commitSha: sha };
  let waiting = await listPending(env, commit);
  const { repositoryId: id, installationId: installed } = now;
  if (waiting.length === 0 && id != null && installed != null && (await renamePending(env, commit, { repositoryId: id, installationId: installed }))) {
    waiting = await listPending(env, commit);
  }
  const [pending, ...older] = waiting;
  if (!pending) {
    await tellOfOtherPreview(env, owner, repo, sha);
    return null;
  }
  await endPending(env, older, REPLACED);
  const match = previewMatch(env, pending.config);
  if (match && !matchesPreview(match, preview)) return null;
  if (!takePending(pending)) return null;
  const { checkRunId, installationId, repositoryId, prNumber, branch, baseRef } = pending;
  const begun = checkRunId != null ? (pending.begun ?? newBegunId()) : undefined;
  const target = { ...pending, begun };
  try {
    // One of the two entries is there at any time, until the run has started or the check has ended.
    if (begun) await rememberBegun(env, { owner, repo, commitSha: sha, prNumber, branch, baseRef, installationId, repositoryId, checkRunId, id: begun, until: Date.now() + BEGUN_FOR_MS });
    await forgetPending(env, pending);
  } catch (err) {
    leavePending(pending);
    throw err;
  }
  const status = await checkStatus(env, pending);
  if (status === 'completed') {
    // Another worker took it, and KV did not say so yet.
    await settle(env, target);
    await tellOfOtherPreview(env, owner, repo, sha);
    return null;
  }
  if (status !== 'in_progress') await updateCheck(env, pending, testing(preview));
  try {
    const attempt = await launch(env, target, preview);
    if (!attempt.body.triggered) await tellOfOtherPreview(env, owner, repo, sha);
    return attempt;
  } catch (err) {
    // Another run is not possible: its idempotency key would find the first one.
    await rememberPending(env, pending)
      .then(() => settle(env, target))
      .catch((again: unknown) => {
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
 * request, when neither webhook saw the other, ends the checks that GitHub did not let end before,
 * and goes on with the checks that a worker began and did not bring to a run or an end.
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
      if (tooLate || ((await checkStatus(env, ending)) === 'completed' ? await looksAgain(env, ending) : await tellNoRun(env, ending, ending))) await forgetEnding(env, ending.checkRunId);
    } catch (err) {
      console.error(`[github-app] Check Run ${ending.checkRunId} is left for the next time`, err);
    }
  }
  const begunSeen = new Set<string>();
  for (const begun of await listBegun(env)) {
    const commit = `${begun.owner}/${begun.repo}@${begun.commitSha}:${begun.prNumber}`;
    // The newest one comes first. What it does decides about the others, the next time.
    if (begunSeen.has(commit)) continue;
    begunSeen.add(commit);
    if (now < (begun.until ?? 0)) continue;
    try {
      await sweepBegun(env, begun, now);
    } catch (err) {
      console.error(`[github-app] The check of ${commit} has begun and is left for the next time`, err);
    }
  }
}

/** Goes on with a check that began, where the worker stopped. GitHub says whether it exists, and there is never a second one. */
async function sweepBegun(env: GitHubAppEnv, { id, checkRunId, until: _until, ...request }: BegunCheck, now: number): Promise<void> {
  const { owner, repo, prNumber, commitSha, installationId } = request;
  const checks = await checksOf(env, request);
  const own =
    checks.find((check) => check.id === checkRunId || check.external_id === id) ??
    // The list has the last hundred.
    (checkRunId != null ? { id: checkRunId, status: (await getCheckRun(await installationToken(env, installationId!), owner, repo, checkRunId)).status } : undefined);
  const target = { ...request, checkRunId: own?.id, begun: id };
  const hasRun = own && Boolean((await recallCheckRunBinding(own.id, env))?.runId);
  if (hasRun || own?.status === 'completed') return settle(env, target);
  if (own && now - begunAt(id) >= END_RETRY_HOURS * 60 * 60_000) return void (await endWithoutRun(env, target, mustAct(NEVER_STARTED)));

  const pull = await getPullRequest(await installationToken(env, installationId!), owner, repo, prNumber);
  const isReplaced = checks.some((check) => check !== own && begunAt(check.external_id) > begunAt(id));
  const isLeft = pull.state !== 'open' || pull.head.sha !== commitSha;
  if (isReplaced || isLeft || now - begunAt(id) >= END_RETRY_HOURS * 60 * 60_000) {
    if (own) await endWithoutRun(env, target, { reason: isReplaced ? REPLACED : LEFT });
    else await settle(env, target);
    return;
  }
  await startRun(env, { ...request, baseRef: pull.base.ref }, { id, checkRunId: own?.id });
}

const NEVER_STARTED = `Frontguard could not start the run within ${END_RETRY_HOURS} hours. Re-run this check to try again.`;
const LEFT = 'The pull request was closed or got a newer commit before this check started.';

async function sweepOne(env: GitHubAppEnv, pending: PendingRun, now: number): Promise<void> {
  const { owner, repo, commitSha, since, config } = pending;
  let previews = await recallPreviews(env, owner, repo, commitSha);
  const match = previewMatch(env, config);
  const isWanted = (seen: ObservedPreview) => !match || matchesPreview(match, seen);
  const isOver = now - since >= PREVIEW_WAIT_MINUTES * 60_000;
  if (isOver && pending.installationId != null && !previews.some(isWanted)) previews = await findPreviews(env, pending);
  const preview = previews.find(isWanted);
  if (preview) {
    await startPending(env, owner, repo, commitSha, preview);
    return;
  }
  const older = (await listPending(env, pending)).filter((other) => isOlder(other, pending));
  await endPending(env, older, REPLACED);
  if (isOver) {
    const missing = match
      ? `No preview deployment of this commit that matches ${nameMatch(match, config)} was reported within ${PREVIEW_WAIT_MINUTES} minutes. ` +
        (previews.length > 0 ? `Reported: ${[...new Set(previews.map(hostOf))].join(', ')}. ` : '')
      : `No preview deployment of this commit was reported within ${PREVIEW_WAIT_MINUTES} minutes. `;
    await endPending(env, [pending], `${missing}Re-run this check once the preview is deployed. If the preview is gone, deploy this commit again first, or push a new one.`);
  }
}
