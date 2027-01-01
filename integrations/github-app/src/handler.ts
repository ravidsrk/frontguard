/**
 * GitHub App HTTP handler (Task 7.2).
 *
 * - `POST /webhook` — receives GitHub events:
 *     - `pull_request`: creates an in-progress Check Run, reads repo config from
 *       `base.ref`, and triggers a Frontguard run via the Cloud API.
 *     - `installation` / `installation_repositories`: bootstraps a default
 *       `frontguard.config.json` PR for repos that lack one.
 *     - `status` / `deployment_status`: caches validated preview URLs and
 *       resumes pending PR runs.
 *     - `check_run` / `check_suite` `rerequested`: tests the commit again.
 *     - `merge_group`: gives a commit of the merge queue the results of its pull requests.
 * - `POST /runs/:checkRunId/complete` — authenticated completion callback from
 *   the Cloud API; validates inputs + server-side checkRunId binding before
 *   updating the Check Run to `completed`.
 * - `GET /health`   — health check.
 *
 * @module handler
 */

import { withoutSecretParams } from '@frontguard/cloud-api/redact';
import { Hono, type Context } from 'hono';
import {
  verifyGitHubSignature,
  timingSafeEqual,
  decideLeftCommit,
  decidePullRequest,
  decideInstallation,
  decideRerun,
  buildCheckRunPayload,
  type PullRequestEvent,
  type InstallationDecision,
  type InstallationEvent,
  type PrDecision,
  type RerunEvent,
  type CheckConclusion,
} from './webhook.js';
import { installationToken, movedTo, type GitHubAppEnv } from './env.js';
import { updateCheckRun, getInstallationRepos, getRepo, bootstrapConfigPr, type InstallationRepo } from './github-api.js';
import {
  previewUrlFromCommitStatus,
  previewUrlFromDeploymentStatus,
  type CommitStatusEvent,
  type DeploymentStatusEvent,
} from './preview-url.js';
import { retried } from './retry.js';
import { carryOver, decideMergeGroup, type MergeGroupEvent } from './merge-group.js';
import { lookAgainAtNewest, isWaiting, leaveCommit, otherPreviewsNote, startPending, NOTHING_COMPARED_AFTER_FAILURE, startRun, sweepPending, whatStoodBefore, type LeftCommit } from './run.js';
import { recallCheckRunBinding, recallPreviews, rememberPreviewUrlDurable } from './state.js';

export type { GitHubAppEnv, KVNamespace } from './env.js';
export {
  clearPreviewUrlCache,
  recallCheckRunBinding,
  recallPreviewUrl,
  rememberPreviewUrl,
  type CheckRunBinding,
} from './state.js';

const MAX_WEBHOOK_BODY_BYTES = 1_048_576; // 1 MiB
const MAX_CALLBACK_BODY_BYTES = 65_536; // 64 KiB
/** Bootstrapping in the background has to end before Cloudflare stops it after 30 s. */
const BOOTSTRAP_TIME_MS = 25_000;
const BOOTSTRAP_CONCURRENCY = 5;

const GITHUB_SLUG_RE = /^[a-zA-Z0-9._-]+$/;
const COMMIT_SHA_RE = /^[0-9a-f]{40}$/i;
const VALID_CONCLUSIONS = new Set<CheckConclusion>([
  'success',
  'failure',
  'neutral',
  'action_required',
]);

/**
 * The address when a browser can open it, also one inside a network: the reader follows it,
 * not this server. Anything else is left out, because a check without a link is better than
 * one that is never completed.
 */
function webLink(value: unknown): string | undefined {
  if (typeof value !== 'string' || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : undefined;
}

/** Reads a request body up to `maxBytes`; returns `null` if the limit is exceeded. */
async function readBodyWithLimit(req: Request, maxBytes: number): Promise<string | null> {
  const contentLength = req.headers.get('content-length');
  if (contentLength) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) return null;
  }
  if (!req.body) {
    const text = await req.text();
    return new TextEncoder().encode(text).byteLength <= maxBytes ? text : null;
  }
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          return null;
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

/** Validates a GitHub owner or repo slug (rejects traversal and invalid characters). */
function isValidGitHubSlug(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 100 &&
    value !== '.' &&
    value !== '..' &&
    GITHUB_SLUG_RE.test(value)
  );
}

/** Lets work go on when GitHub, which waits ten seconds, has hung up. */
function keepAlive<T>(c: Context, work: Promise<T>): { background: boolean; work: Promise<T> } {
  try {
    c.executionCtx.waitUntil(work);
    return { background: true, work };
  } catch {
    return { background: false, work }; // outside Workers
  }
}

/** Opens a pull request with a default configuration in each repo without one. */
async function bootstrapRepos(env: GitHubAppEnv, decision: InstallationDecision) {
  const token = await installationToken(env, decision.installationId!);
  // A webhook lists repositories by name only.
  const queue: Array<string | InstallationRepo> =
    decision.repositories?.map((repo) => repo.full_name) ?? (await getInstallationRepos(token));
  const opened: string[] = [];
  const skipped: string[] = [];
  const deadline = Date.now() + BOOTSTRAP_TIME_MS;
  const worker = async () => {
    while (queue.length > 0 && Date.now() < deadline) {
      const repo = queue.shift()!;
      const name = typeof repo === 'string' ? repo : repo.full_name;
      try {
        const pr = await bootstrapConfigPr(token, typeof repo === 'string' ? await getRepo(token, repo) : repo);
        (pr ? opened : skipped).push(name);
      } catch (err) {
        console.warn(`[github-app] Bootstrap failed for ${name}: ${err instanceof Error ? err.message : err}`);
      }
    }
  };
  await Promise.all(Array.from({ length: BOOTSTRAP_CONCURRENCY }, worker));
  if (queue.length > 0) console.warn(`[github-app] No time left to bootstrap: ${queue.map((repo) => (typeof repo === 'string' ? repo : repo.full_name)).join(', ')}`);
  return { opened, skipped };
}

export function createGitHubApp() {
  const app = new Hono<{ Bindings: GitHubAppEnv }>();

  app.get('/health', (c) => c.json({ status: 'ok', integration: 'github-app' }));

  app.post('/webhook', async (c) => {
    const env = c.env ?? {};

    // Fail closed: a missing webhook secret is a fatal misconfiguration, not a
    // licence to skip verification. Reject all webhooks until it is configured.
    if (!env.GITHUB_WEBHOOK_SECRET) {
      return c.json({ error: 'Webhook secret not configured' }, 500);
    }

    const raw = await readBodyWithLimit(c.req.raw, MAX_WEBHOOK_BODY_BYTES);
    if (raw === null) {
      return c.json({ error: 'Payload too large' }, 413);
    }

    const event = c.req.header('x-github-event');
    const signature = c.req.header('x-hub-signature-256') ?? null;

    const valid = await verifyGitHubSignature(raw, signature, env.GITHUB_WEBHOOK_SECRET);
    if (!valid) return c.json({ error: 'Invalid signature' }, 401);

    if (event === 'ping') return c.json({ ok: true, pong: true });

    // ── Installation events → bootstrap default config PRs ──────────────────
    if (event === 'installation' || event === 'installation_repositories') {
      let instPayload: InstallationEvent;
      try {
        instPayload = JSON.parse(raw) as InstallationEvent;
      } catch {
        return c.json({ error: 'Invalid JSON' }, 400);
      }
      const instDecision = decideInstallation(instPayload);
      if (!instDecision.bootstrap) {
        return c.json({ handled: true, bootstrapped: false, reason: instDecision.reason });
      }
      if (!env.GITHUB_APP_ID || !env.GITHUB_APP_PRIVATE_KEY) {
        return c.json({ handled: true, bootstrapped: false, reason: 'GitHub App credentials not configured' });
      }

      const { background, work } = keepAlive(
        c,
        bootstrapRepos(env, instDecision).catch((err: unknown) => {
          const error = err instanceof Error ? err.message : String(err);
          console.error(`[github-app] Bootstrap failed: ${error}`);
          return { error };
        }),
      );
      // GitHub gives up after ten seconds, and a large installation takes longer.
      if (background) return c.json({ handled: true, bootstrapped: true, background });
      const outcome = await work;
      if ('error' in outcome) return c.json({ handled: true, bootstrapped: false, ...outcome }, 502);
      return c.json({ handled: true, bootstrapped: true, ...outcome });
    }

    // ── A preview was deployed → remember its URL, start the run that waited ─
    if (event === 'status' || event === 'deployment_status') {
      let payload: CommitStatusEvent | DeploymentStatusEvent;
      try {
        payload = JSON.parse(raw) as CommitStatusEvent | DeploymentStatusEvent;
      } catch {
        return c.json({ error: 'Invalid JSON' }, 400);
      }
      const [found, sha, environment] =
        'deployment' in payload
          ? [previewUrlFromDeploymentStatus(payload), payload.deployment.sha, payload.deployment.environment]
          : [previewUrlFromCommitStatus(payload), payload.sha, payload.context];
      if (!found || !payload.repository) {
        return c.json({ handled: true, cached: false, reason: 'No preview URL detected' });
      }
      const preview = { ...found, environment };
      const owner = payload.repository.owner.login;
      const repo = payload.repository.name;
      try {
        await retried(() => rememberPreviewUrlDurable(env, owner, repo, sha, preview));
      } catch (err) {
        // A pull request that waits for it can still be tested, and GitHub does not send this again.
        console.error(`[github-app] The preview URL of ${owner}/${repo}@${sha} was not kept`, err);
      }
      const attempt = await keepAlive(c, startPending(env, owner, repo, sha, preview, { repositoryId: payload.repository.id, installationId: payload.installation?.id })).work;
      const seen = { handled: true, cached: true, source: preview.source, url: withoutSecretParams(preview.url) };
      return attempt ? c.json({ ...seen, ...attempt.body }, attempt.status) : c.json(seen);
    }

    // ── A merge queue asks for the check of its own commit ───────────────────
    if (event === 'merge_group' || event === 'check_run' || event === 'check_suite') {
      let group: ReturnType<typeof decideMergeGroup>;
      try {
        group = decideMergeGroup(JSON.parse(raw) as MergeGroupEvent);
      } catch {
        return c.json({ error: 'Invalid JSON' }, 400);
      }
      if (group) {
        const { status, body } = await keepAlive(c, carryOver(env, group)).work;
        return c.json({ handled: true, ...body }, status);
      }
      if (event === 'merge_group') return c.json({ handled: true, triggered: false, reason: 'No check is needed' });
    }

    // ── A pull request changed, or somebody asked to run its check again ─────
    let decision: PrDecision;
    let left: LeftCommit | null = null;
    try {
      if (event === 'pull_request') {
        const payload = JSON.parse(raw) as PullRequestEvent;
        left = decideLeftCommit(payload);
        decision = decidePullRequest(payload, {
          allowForkPrs: env.FRONTGUARD_ALLOW_FORK_PRS === 'true',
        });
      } else if (event === 'check_run' || event === 'check_suite') {
        decision = decideRerun(JSON.parse(raw) as RerunEvent);
      } else {
        return c.json({ handled: false, reason: `Unhandled event: ${event}` });
      }
    } catch {
      return c.json({ error: 'Invalid JSON' }, 400);
    }
    const leave = left && keepAlive(c, leaveCommit(env, left)).work;
    if (!decision.trigger) {
      await leave;
      return c.json({ handled: true, triggered: false, reason: decision.reason });
    }
    // When that is not known, a new check is safer than one with the settings of the old base branch.
    if (decision.onlyIfWaiting && !(await isWaiting(env, decision.request).catch(() => true))) {
      return c.json({ handled: true, triggered: false, reason: 'No check waits for a preview' });
    }
    const { status, body } = await keepAlive(c, startRun(env, decision.request)).work;
    await leave;
    return c.json({ handled: true, ...body }, status);
  });

  // ── Completion callback the Cloud API hits when a run finishes ────────────
  // POST /runs/:checkRunId/complete
  //   { owner, repo, commitSha, installationId, runId?, conclusion?, summary?,
  //     regressions?, warnings?, errors?, total?, detailsUrl? }
  app.post('/runs/:checkRunId/complete', async (c) => {
    const env = c.env ?? {};

    // Authenticate the caller (the Cloud API) with a shared bearer secret.
    // Fail closed if the secret is not configured: without it, anyone could
    // forge check-run conclusions on any commit using the app's credentials.
    if (!env.FRONTGUARD_CALLBACK_SECRET) {
      return c.json({ error: 'Callback secret not configured' }, 500);
    }
    const auth = c.req.header('authorization') ?? '';
    const presented = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (!presented || !timingSafeEqual(presented, env.FRONTGUARD_CALLBACK_SECRET)) {
      return c.json({ error: 'Unauthorized' }, 401);
    }

    const raw = await readBodyWithLimit(c.req.raw, MAX_CALLBACK_BODY_BYTES);
    if (raw === null) {
      return c.json({ error: 'Payload too large' }, 413);
    }

    const checkRunIdParam = c.req.param('checkRunId');
    if (!/^\d+$/.test(checkRunIdParam)) {
      return c.json({ error: 'Invalid checkRunId' }, 400);
    }
    const checkRunId = Number(checkRunIdParam);
    if (!Number.isSafeInteger(checkRunId) || checkRunId <= 0) {
      return c.json({ error: 'Invalid checkRunId' }, 400);
    }

    let body: {
      owner?: unknown;
      repo?: unknown;
      commitSha?: unknown;
      installationId?: unknown;
      runId?: unknown;
      conclusion?: unknown;
      title?: unknown;
      summary?: unknown;
      regressions?: unknown;
      warnings?: unknown;
      errors?: unknown;
      total?: unknown;
      detailsUrl?: unknown;
    };
    try {
      body = JSON.parse(raw) as typeof body;
    } catch {
      return c.json({ error: 'Invalid JSON' }, 400);
    }

    if (!body || typeof body !== 'object') {
      return c.json({ error: 'Invalid payload' }, 400);
    }

    if (
      body.owner == null ||
      body.repo == null ||
      body.commitSha == null ||
      body.installationId == null
    ) {
      return c.json({ error: 'Missing owner/repo/commitSha/installationId' }, 400);
    }

    if (!isValidGitHubSlug(body.owner) || !isValidGitHubSlug(body.repo)) {
      return c.json({ error: 'Invalid owner or repo slug' }, 400);
    }
    if (typeof body.commitSha !== 'string' || !COMMIT_SHA_RE.test(body.commitSha)) {
      return c.json({ error: 'Invalid commitSha (expected 40-char hex SHA)' }, 400);
    }
    if (
      typeof body.installationId !== 'number' ||
      !Number.isSafeInteger(body.installationId) ||
      body.installationId <= 0
    ) {
      return c.json({ error: 'Invalid installationId' }, 400);
    }

    let conclusion: CheckConclusion | undefined;
    if (body.conclusion !== undefined) {
      if (typeof body.conclusion !== 'string' || !VALID_CONCLUSIONS.has(body.conclusion as CheckConclusion)) {
        return c.json({ error: 'Invalid conclusion' }, 400);
      }
      conclusion = body.conclusion as CheckConclusion;
    }

    if (body.runId !== undefined && (typeof body.runId !== 'string' || body.runId.length === 0)) {
      return c.json({ error: 'Invalid runId' }, 400);
    }

    // Verify server-side Check Run binding when present (or mandatory when durable KV is active).
    const binding = await recallCheckRunBinding(checkRunId, env);
    if (binding) {
      const ownerMatch = binding.owner.toLowerCase() === body.owner.toLowerCase();
      const repoMatch = binding.repo.toLowerCase() === body.repo.toLowerCase();
      const shaMatch = binding.commitSha.toLowerCase() === body.commitSha.toLowerCase();
      const installMatch = binding.installationId === body.installationId;
      const runMatch = body.runId === undefined || binding.runId === undefined || binding.runId === body.runId;
      if (!ownerMatch || !repoMatch || !shaMatch || !installMatch || !runMatch) {
        return c.json({ error: 'Check run binding mismatch' }, 403);
      }
    } else if (env.KV) {
      return c.json({ error: 'Unknown or expired check run binding' }, 403);
    }

    if (!env.GITHUB_APP_ID || !env.GITHUB_APP_PRIVATE_KEY) {
      return c.json({ error: 'GitHub App credentials not configured' }, 500);
    }

    const { owner, repo, commitSha } = body;
    // A result without this note is better than none.
    const otherPreviews = binding?.preview
      ? otherPreviewsNote(binding.preview, await recallPreviews(env, owner, repo, commitSha).catch(() => []))
      : undefined;

    const count = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
    const result = {
      commitSha,
      status: 'completed' as const,
      conclusion,
      regressions: count(body.regressions),
      warnings: count(body.warnings),
      errors: count(body.errors),
      total: count(body.total),
      detailsUrl: webLink(body.detailsUrl),
      // The Cloud API can supply richer texts.
      title: typeof body.title === 'string' && body.title ? body.title : undefined,
      summary: typeof body.summary === 'string' ? body.summary : undefined,
      note: [binding?.note, otherPreviews].filter(Boolean).join('\n\n') || undefined,
    };

    const finish = async (commit: { owner: string; repo: string; commitSha: string; installationId: number }) => {
      let isOlderOpen = false;
      let payload = buildCheckRunPayload(result);
      // With warnings the pages were compared. The Cloud API sends the result again when GitHub does not answer here.
      if (payload.conclusion === 'neutral' && !result.warnings) {
        const { compared, isOpen } = await whatStoodBefore(env, commit, checkRunId);
        isOlderOpen = isOpen;
        if (compared === 'failure') {
          payload = buildCheckRunPayload({
            ...result,
            conclusion: 'action_required',
            title: (payload.output as { title: string }).title,
            note: [NOTHING_COMPARED_AFTER_FAILURE, result.note].filter(Boolean).join('\n\n'),
          });
        }
      }
      const token = await installationToken(env, commit.installationId);
      await updateCheckRun(token, commit.owner, commit.repo, checkRunId, payload);
      // Whichever of two checks ends last looks at the other. So one that was open a moment ago is looked at again too.
      if (payload.conclusion === 'failure' || payload.conclusion === 'neutral' || isOlderOpen) await lookAgainAtNewest(env, commit);
      return payload.conclusion;
    };
    const commit = { owner, repo, commitSha, installationId: body.installationId };
    try {
      const ended = await finish(commit).catch(async (err: unknown) => {
        // With another owner, the repository can belong to another installation since the run began.
        const now = /: (401|403|404)$/.test(String(err)) ? await movedTo(env, commit).catch(() => undefined) : undefined;
        if (!now) throw err;
        return finish({ ...now, commitSha });
      });
      // The binding stays until it expires: the Cloud API sends a result again when it missed this answer.
      return c.json({ completed: true, checkRunId, conclusion: ended });
    } catch (err) {
      return c.json(
        { completed: false, error: err instanceof Error ? err.message : String(err) },
        502,
      );
    }
  });

  return app;
}

const app = createGitHubApp();

export default {
  fetch: app.fetch,
  scheduled: (_controller: unknown, env: GitHubAppEnv) => sweepPending(env),
};
