/**
 * GitHub App webhook core (Task 7.2).
 *
 * Pure, testable logic for the Frontguard GitHub App:
 * - HMAC-SHA256 signature verification (`x-hub-signature-256`).
 * - Event decisioning: which webhook events should trigger a Frontguard run.
 * - Check Run payload construction (GitHub Checks API).
 *
 * The HTTP shell + GitHub API calls live in `handler.ts` / `github-api.ts`.
 *
 * @module webhook
 */

import { verdictTitle } from '@frontguard/cloud-api/outcome';
import type { LeftCommit } from './run.js';
import type { RunRequest } from './state.js';

/** Subset of a GitHub `pull_request` webhook payload we consume. */
export interface PullRequestEvent {
  action: string;
  number: number;
  /** The head before a push (`synchronize`). */
  before?: string;
  /** What an `edited` pull request was before. */
  changes?: { base?: unknown };
  pull_request: {
    head: {
      sha: string;
      ref: string;
      repo?: { full_name?: string; fork?: boolean } | null;
    };
    base: {
      ref: string;
      repo?: { full_name?: string } | null;
    };
    html_url: string;
  };
  repository: { id?: number; name: string; owner: { login: string }; full_name: string };
  installation?: { id: number };
}

/** Subset of an `installation` webhook payload. */
export interface InstallationEvent {
  action: string;
  installation: { id: number; account: { login: string } };
  repositories?: Array<{ name: string; full_name: string }>;
  /** Sent instead by `installation_repositories`. */
  repositories_added?: Array<{ name: string; full_name: string }>;
}

/** What a `check_run` or `check_suite` webhook says about a commit. */
interface CheckedCommit {
  head_sha: string;
  /** Empty for pull requests from forks. */
  pull_requests?: Array<{ number: number; head: { ref: string }; base: { ref: string } }>;
}

/** Subset of a `check_run` or `check_suite` webhook payload. */
export interface RerunEvent {
  action: string;
  check_run?: CheckedCommit;
  check_suite?: CheckedCommit;
  repository: { id?: number; name: string; owner: { login: string } };
  installation?: { id: number };
}

/** A decision about an event that may start a run. */
export type PrDecision =
  | { trigger: false; reason: string }
  | { trigger: true; reason: string; request: RunRequest; /** Start only in the place of a check that waits. */ onlyIfWaiting?: boolean };

/**
 * Verifies a GitHub webhook signature (`x-hub-signature-256: sha256=<hmac>`).
 *
 * @param rawBody - Raw request body.
 * @param signatureHeader - Value of `x-hub-signature-256`.
 * @param secret - The webhook secret.
 * @param subtle - SubtleCrypto (injectable for tests).
 */
export async function verifyGitHubSignature(
  rawBody: string,
  signatureHeader: string | null,
  secret: string,
  subtle: SubtleCrypto = crypto.subtle,
): Promise<boolean> {
  if (!signatureHeader || !signatureHeader.startsWith('sha256=')) return false;
  const provided = signatureHeader.slice('sha256='.length);
  const key = await subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await subtle.sign('HMAC', key, new TextEncoder().encode(rawBody));
  const expected = Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, '0')).join('');
  return timingSafeEqual(expected, provided);
}

/** Constant-time string comparison. */
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Which PR actions warrant a (re-)run. */
const TRIGGER_ACTIONS = ['opened', 'synchronize', 'reopened', 'ready_for_review'];

/** Options for pull-request decisioning. */
export interface DecidePullRequestOptions {
  /**
   * Explicitly opt in to running checks on pull requests originating from
   * forked repositories. Disabled by default (fail closed) so untrusted fork
   * PRs cannot trigger privileged runs or spend tenant quota.
   */
  allowForkPrs?: boolean;
}

/**
 * Returns true if the pull request comes from another repository, or does not say which one
 * (e.g. a deleted fork). The `fork` field of the payload is no help: it also holds for the pull
 * requests within a repository that was itself forked from another.
 */
export function isForkPullRequest(event: PullRequestEvent): boolean {
  const pr = event.pull_request;
  const headRepo = pr?.head?.repo;
  if (!headRepo) return true;
  const baseFullName = (pr.base?.repo?.full_name ?? event.repository?.full_name ?? '').toLowerCase();
  const headFullName = (headRepo.full_name ?? '').toLowerCase();
  if (!baseFullName || !headFullName) return true;
  return headFullName !== baseFullName;
}

/**
 * Decides whether a `pull_request` event should trigger a Frontguard run.
 */
export function decidePullRequest(
  event: PullRequestEvent,
  options: DecidePullRequestOptions = {},
): PrDecision {
  // Its configuration is on the base branch.
  const newBase = event.action === 'edited' && event.changes?.base !== undefined;
  if (!TRIGGER_ACTIONS.includes(event.action) && !newBase) {
    return { trigger: false, reason: `Ignored PR action: ${event.action}` };
  }
  const pr = event.pull_request;
  if (!pr?.head?.sha) {
    return { trigger: false, reason: 'No head SHA in payload' };
  }
  if (!options.allowForkPrs && isForkPullRequest(event)) {
    return { trigger: false, reason: 'Ignored pull request from fork repository' };
  }
  return {
    trigger: true,
    reason: `PR #${event.number} ${event.action}`,
    ...(newBase ? { onlyIfWaiting: true } : {}),
    request: {
      commitSha: pr.head.sha,
      branch: pr.head.ref,
      prNumber: event.number,
      owner: event.repository.owner.login,
      repo: event.repository.name,
      baseRef: pr.base.ref,
      installationId: event.installation?.id,
      repositoryId: event.repository.id,
    },
  };
}

/** The commit that a pull request leaves behind when it is closed or gets a new one. */
export function decideLeftCommit(event: PullRequestEvent): LeftCommit | null {
  const head = event.pull_request?.head?.sha;
  const [commitSha, reason] =
    event.action === 'closed'
      ? [head, 'The pull request was closed before a preview of this commit was deployed.']
      : event.action === 'synchronize' && event.before !== head
        ? [event.before, 'A newer commit came before a preview of this one was deployed.']
        : [];
  if (!commitSha || !reason) return null;
  return { owner: event.repository.owner.login, repo: event.repository.name, commitSha, prNumber: event.number, reason };
}

/** Decides whether somebody pressed "Re-run" on a check of a pull request. */
export function decideRerun(event: RerunEvent): PrDecision {
  if (event.action !== 'rerequested') {
    return { trigger: false, reason: `Ignored check action: ${event.action}` };
  }
  const commit = event.check_run ?? event.check_suite;
  const pr = commit?.pull_requests?.[0];
  if (!commit?.head_sha || !pr) {
    return { trigger: false, reason: 'No pull request of this repository belongs to the check' };
  }
  return {
    trigger: true,
    reason: `PR #${pr.number} re-run`,
    request: {
      commitSha: commit.head_sha,
      branch: pr.head.ref,
      prNumber: pr.number,
      owner: event.repository.owner.login,
      repo: event.repository.name,
      baseRef: pr.base.ref,
      installationId: event.installation?.id,
      repositoryId: event.repository.id,
    },
  };
}

/** A decision about an `installation` event. */
export interface InstallationDecision {
  bootstrap: boolean;
  reason: string;
  installationId?: number;
  account?: string;
  /** Repos listed in the payload. Without them the API is asked. */
  repositories?: Array<{ name: string; full_name: string }>;
}

/** Which installation actions warrant a config bootstrap. */
const INSTALL_BOOTSTRAP_ACTIONS = ['created', 'added'];

/**
 * Decides whether an `installation` (or `installation_repositories`) event
 * should trigger the config-bootstrap flow.
 *
 * Bootstrap runs when the app is freshly installed (`created`) or repos are
 * added to an existing installation (`added`).
 */
export function decideInstallation(event: InstallationEvent): InstallationDecision {
  if (!INSTALL_BOOTSTRAP_ACTIONS.includes(event.action)) {
    return { bootstrap: false, reason: `Ignored installation action: ${event.action}` };
  }
  if (!event.installation?.id) {
    return { bootstrap: false, reason: 'No installation id in payload' };
  }
  return {
    bootstrap: true,
    reason: `Installation ${event.action}`,
    installationId: event.installation.id,
    account: event.installation.account?.login,
    repositories: event.repositories_added ?? event.repositories,
  };
}

/** GitHub Check Run conclusion values. */
export type CheckConclusion = 'success' | 'failure' | 'neutral' | 'action_required';

/** Result summary used to build a Check Run. */
export interface CheckRunInput {
  commitSha: string;
  status: 'queued' | 'in_progress' | 'completed';
  conclusion?: CheckConclusion;
  regressions?: number;
  warnings?: number;
  /** Snapshots that could not be compared. */
  errors?: number;
  total?: number;
  detailsUrl?: string;
  /** Replace the generated texts. */
  title?: string;
  summary?: string;
  /** Added below the summary. */
  note?: string;
}

export const CHECK_NAME = 'Frontguard Visual Regression';

/**
 * Builds a GitHub Check Run API payload from a run summary.
 * Exposed for testing.
 */
export function buildCheckRunPayload(input: CheckRunInput): Record<string, unknown> {
  const base: Record<string, unknown> = {
    name: CHECK_NAME,
    head_sha: input.commitSha,
    status: input.status,
  };
  if (input.detailsUrl) base.details_url = input.detailsUrl;

  if (input.status === 'completed') {
    const { regressions = 0, warnings = 0, errors = 0, total = 0 } = input;
    const conclusion: CheckConclusion =
      input.conclusion ?? (regressions + errors > 0 ? 'failure' : warnings > 0 ? 'neutral' : 'success');
    base.conclusion = conclusion;
    base.completed_at = new Date().toISOString();
    const title = verdictTitle({ regressions, errors, warnings, conclusion: input.conclusion === 'action_required' ? undefined : input.conclusion });
    const summary =
      `Frontguard tested ${total} ${total === 1 ? 'screenshot' : 'screenshots'}.\n\n` +
      `- ❌ Regressions: ${regressions}\n` +
      `- ⚠️ Warnings: ${warnings}\n` +
      `- 🚫 Not compared: ${errors}\n` +
      `- ✅ Passed: ${Math.max(0, total - regressions - warnings - errors)}`;
    base.output = {
      title: input.title ?? (conclusion === 'action_required' ? 'Visual check did not run' : title),
      summary: [input.summary || summary, input.note].filter(Boolean).join('\n\n'),
    };
  } else {
    if (input.status === 'in_progress') base.started_at = new Date().toISOString();
    if (input.title) base.output = { title: input.title, summary: input.summary ?? '' };
  }
  return base;
}
