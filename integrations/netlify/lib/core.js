/**
 * Pure, testable core for the Frontguard Netlify build plugin (Task 8.3).
 *
 * Netlify runs build plugins through Node directly (no TypeScript build step),
 * so this is plain ESM JavaScript with JSDoc types. The lifecycle wiring lives
 * in `index.js`; all decision/IO logic lives here so it can be unit-tested.
 *
 * @module core
 */

import { randomUUID } from 'node:crypto';

/**
 * @typedef {Object} NetlifyContext
 * @property {string} [DEPLOY_PRIME_URL]  Permalink to this specific deploy (preview).
 * @property {string} [DEPLOY_URL]         Unique deploy URL.
 * @property {string} [DEPLOY_ID]          ID of this deploy, `0` in a local build without one.
 * @property {boolean} [IS_LOCAL]          The plugin constant: the Netlify CLI runs the build.
 * @property {string} [URL]                Production URL.
 * @property {string} [CONTEXT]            'production' | 'deploy-preview' | 'branch-deploy'.
 * @property {string} [REVIEW_ID]          PR number for deploy previews.
 * @property {string} [REPOSITORY_URL]     e.g. https://github.com/owner/repo.
 * @property {string} [COMMIT_REF]         Head commit SHA.
 * @property {string} [HEAD]               Head branch name.
 */

/**
 * A run as `GET /v1/runs/:id` returns it, or `{ status: 'timeout' }`.
 *
 * @typedef {Object} FinishedRun
 * @property {string} [id]
 * @property {string} status
 * @property {string} [error]
 * @property {Array<{ status?: string, route?: string, viewport?: number, diffPercentage?: number, error?: string }> | null} [results]
 * @property {string | null} [reportUrl]
 * @property {{ conclusion: string, firstRun: boolean, title: string, regressions?: number, errors?: number, partlyChecked?: number }} [outcome]
 */

/**
 * @typedef {Object} PluginInputs
 * @property {string} [apiUrl]        Frontguard Cloud API base URL (prefer env FRONTGUARD_API_URL).
 * @property {string} [apiKey]        Frontguard API key (prefer env FRONTGUARD_API_KEY).
 * @property {string[]} [routes]      Routes to screenshot. Defaults to ['/'].
 * @property {boolean} [failBuild]    If true, a failing run fails the plugin and the commit status on GitHub.
 * @property {boolean} [productionToo] If true, also run on production context.
 * @property {string} [githubToken]   Token to post results to the PR (optional; prefer env GITHUB_TOKEN).
 * @property {string} [projectId]     Optional project ID (prefer env FRONTGUARD_PROJECT_ID).
 * @property {string} [teamId]        Optional ID of the team that is billed (prefer env FRONTGUARD_TEAM_ID).
 * @property {string} [statusContext] Name of the commit status. Default `frontguard/netlify/<site name>`.
 * @property {number} [waitMinutes]   How long to wait for the result. Default 10.
 */

const DEFAULT_TRIGGER_TIMEOUT_MS = 30_000;
/** Most runs take one to five minutes, and Netlify stops a build after 15 by default. */
export const DEFAULT_WAIT_MINUTES = 10;
const DEFAULT_POLL_REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_GITHUB_TIMEOUT_MS = 15_000;
/** How many pages that did not load a text names. */
const MAX_NAMED_PAGES = 5;
/** Pauses before the second and the third try to start a run or to set a commit status. */
const RETRY_AFTER_MS = [500, 2_000];
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/**
 * Returns true if `hostname` is a loopback address where plain HTTP is
 * acceptable for local development and tests.
 *
 * @param {string} hostname
 * @returns {boolean}
 */
function isLoopbackHost(hostname) {
  const host = hostname.toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

/**
 * Validates and normalizes the Frontguard Cloud API base URL.
 *
 * Enforces `https:` (except loopback hosts), rejects embedded credentials,
 * control characters, query strings, and fragments, and strips trailing slashes.
 *
 * @param {string} rawUrl
 * @returns {string}
 */
export function normalizeApiUrl(rawUrl) {
  if (typeof rawUrl !== 'string') {
    throw new Error('apiUrl must be a string');
  }
  if (CONTROL_CHARS.test(rawUrl)) {
    throw new Error('apiUrl must not contain control characters');
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error('apiUrl must be a non-empty URL');
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('apiUrl is not a valid URL');
  }
  if (parsed.username || parsed.password) {
    throw new Error('apiUrl must not contain embedded credentials');
  }
  if (parsed.search || parsed.hash) {
    throw new Error('apiUrl must not contain a query string or fragment');
  }
  const isHttps = parsed.protocol === 'https:';
  const isLocalHttp = parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname);
  if (!isHttps && !isLocalHttp) {
    throw new Error('apiUrl must use https: (http: is only allowed for loopback hosts)');
  }
  const pathname = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${pathname}`;
}

/**
 * Resolves the Cloud API base URL, always preferring the trusted site env var
 * `FRONTGUARD_API_URL` over repo-controlled `netlify.toml` `inputs.apiUrl`.
 *
 * Refuses `inputs.apiUrl` overrides when `FRONTGUARD_API_URL` is configured
 * (critical in `deploy-preview` contexts so PR branches cannot redirect
 * `FRONTGUARD_API_KEY` to an attacker-controlled server).
 *
 * @param {NetlifyContext} ctx
 * @param {PluginInputs} [inputs]
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ apiUrl: string | undefined, warning?: string }}
 */
export function resolveApiUrl(ctx, inputs = {}, env = process.env) {
  const envUrl = typeof env.FRONTGUARD_API_URL === 'string' ? env.FRONTGUARD_API_URL.trim() : '';
  const inputUrl = typeof inputs.apiUrl === 'string' ? inputs.apiUrl.trim() : '';

  if (envUrl) {
    const normalizedEnv = normalizeApiUrl(envUrl);
    let warning;
    if (inputUrl) {
      let inputMatches = false;
      try {
        inputMatches = normalizeApiUrl(inputUrl) === normalizedEnv;
      } catch {
        inputMatches = false;
      }
      if (!inputMatches) {
        warning =
          ctx.CONTEXT === 'deploy-preview'
            ? 'Refusing netlify.toml inputs.apiUrl override in deploy-preview context because FRONTGUARD_API_URL is set.'
            : 'Ignoring netlify.toml inputs.apiUrl because FRONTGUARD_API_URL is set.';
      }
    }
    return { apiUrl: normalizedEnv, warning };
  }

  if (inputUrl) {
    return { apiUrl: normalizeApiUrl(inputUrl) };
  }

  return { apiUrl: undefined };
}

/**
 * @typedef {Object} RunDecision
 * @property {boolean} run            Whether to run Frontguard.
 * @property {string} reason          Human-readable explanation.
 * @property {string} [previewUrl]    Resolved URL to test.
 * @property {string} [reviewId]      PR number, if a deploy preview.
 */

/**
 * Decides whether the plugin should run for this Netlify context and resolves
 * the URL to test.
 *
 * Rules:
 * - When `CONTEXT` is undefined, never run: some other tool runs the plugin (P2-9).
 * - A local `netlify build` never runs. The Netlify CLI sets `CONTEXT` like a real build and makes
 *   up the deploy URLs, but it deploys nothing. Its deploy id is then `0`.
 * - `netlify deploy --build` is local too, but its deploy is real. Only `DEPLOY_URL` names it.
 * - `deploy-preview` and `branch-deploy` always run (preview URLs).
 * - `production` only runs when `inputs.productionToo` is set.
 * - Otherwise prefers `DEPLOY_PRIME_URL`, falling back to `DEPLOY_URL`, then `URL`.
 *
 * @param {NetlifyContext} ctx
 * @param {PluginInputs} [inputs]
 * @returns {RunDecision}
 */
export function decideRun(ctx, inputs = {}) {
  if (!ctx.CONTEXT) {
    return { run: false, reason: 'No Netlify CONTEXT set (not running inside a Netlify build)' };
  }
  const deployed = Boolean(ctx.DEPLOY_ID) && ctx.DEPLOY_ID !== '0';
  if (ctx.IS_LOCAL && !deployed) {
    return { run: false, reason: 'This is a local build, so there is no deploy to test' };
  }
  const context = ctx.CONTEXT;
  const previewUrl = (ctx.IS_LOCAL && ctx.DEPLOY_URL) || ctx.DEPLOY_PRIME_URL || ctx.DEPLOY_URL || ctx.URL;

  if (context === 'production' && !inputs.productionToo) {
    return { run: false, reason: 'Skipping production context (set productionToo to enable)' };
  }
  if (!previewUrl) {
    return { run: false, reason: 'No deploy URL available (DEPLOY_PRIME_URL/DEPLOY_URL/URL all empty)' };
  }
  return {
    run: true,
    reason: `Running on ${context} deploy`,
    previewUrl,
    reviewId: ctx.REVIEW_ID || undefined,
  };
}

/**
 * Parses `owner` and `repo` from a Netlify `REPOSITORY_URL`.
 *
 * Handles `https://github.com/owner/repo`, `https://github.com/owner/my.repo.git`,
 * `git@github.com:owner/my.repo.git`, and `ssh://git@github.com/owner/repo.git`.
 * Returns null for non-GitHub URLs or unsafe path segments.
 *
 * @param {string | undefined} repositoryUrl
 * @returns {{ owner: string, repo: string } | null}
 */
export function parseGitHubRepo(repositoryUrl) {
  if (typeof repositoryUrl !== 'string' || !repositoryUrl) return null;
  const trimmed = repositoryUrl.trim();
  const m =
    trimmed.match(
      /^(?:https?:\/\/(?:[^/@]+@)?|ssh:\/\/git@|git@)github\.com[/:]([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/i,
    ) ?? null;
  if (!m) return null;
  const owner = m[1];
  const repo = m[2];
  if (owner === '.' || owner === '..' || repo === '.' || repo === '..') return null;
  return { owner, repo };
}

/**
 * How long to wait for a run, from `FRONTGUARD_WAIT_MINUTES` or the input `waitMinutes`.
 *
 * @param {PluginInputs} [inputs]
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ minutes: number, warning?: string }}
 */
export function resolveWait(inputs = {}, env = process.env) {
  const raw = env.FRONTGUARD_WAIT_MINUTES || inputs.waitMinutes;
  if (raw === undefined || raw === null) return { minutes: DEFAULT_WAIT_MINUTES };
  const minutes = Number(raw);
  if (Number.isFinite(minutes) && minutes > 0 && minutes <= 60) return { minutes };
  return {
    minutes: DEFAULT_WAIT_MINUTES,
    warning: `waitMinutes must be a number above 0 and up to 60. Using ${DEFAULT_WAIT_MINUTES}.`,
  };
}

/**
 * Triggers a Frontguard run via the Cloud API.
 *
 * @param {Object} opts
 * @param {string} opts.apiUrl
 * @param {string} opts.apiKey
 * @param {string} opts.previewUrl
 * @param {string[]} [opts.routes]
 * @param {string} [opts.projectId]
 * @param {string} [opts.teamId]
 * @param {{ repo: string, prNumber?: number, sha?: string, branch?: string }} [opts.github]
 * @param {number} [opts.requestTimeoutMs]
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<{ id: string, statusUrl?: string }>}
 */
export async function triggerRun(opts, fetchImpl = fetch) {
  const baseUrl = normalizeApiUrl(opts.apiUrl);
  const team = opts.teamId ? `?teamId=${encodeURIComponent(opts.teamId)}` : '';
  // The same key makes a later request find the run of the first, if that one arrived.
  const idempotencyKey = randomUUID();
  const send = () => fetchImpl(`${baseUrl}/v1/run${team}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${opts.apiKey}`,
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify({
      url: opts.previewUrl,
      routes: [opts.routes ?? '/'].flat().map((path) => ({ path })),
      ...(opts.projectId ? { projectId: opts.projectId } : {}),
      ...(opts.github ? { github: opts.github } : {}),
    }),
    signal: AbortSignal.timeout(opts.requestTimeoutMs ?? DEFAULT_TRIGGER_TIMEOUT_MS),
  });
  let res = null;
  for (const pause of RETRY_AFTER_MS) {
    res = await send().catch(() => null);
    if (res && res.status < 500 && res.status !== 408) break;
    res = null;
    await defaultSleep(pause);
  }
  res ??= await send();
  // Many previews can share one key. The API says how long to wait, at most a minute.
  const wait = res.status === 429 ? Number(res.headers.get('Retry-After')) : 0;
  if (wait > 0 && wait <= 60) {
    await defaultSleep(wait * 1000);
    res = await send();
  }
  if (!res.ok) {
    const body = /** @type {{ error?: unknown, reason?: unknown, teams?: Array<{ id?: unknown }> }} */ (
      (await res.json().catch(() => null)) ?? {}
    );
    // The text goes to the build log, and to the commit status on one line. `reason` leaves out how to
    // change the request, which nobody here can do.
    const said = [body.reason, body.error].find((value) => typeof value === 'string');
    // Not which teams there are: anybody can read the log of a public deploy and the commit status.
    const namesTeams = /\bteamId=/.test(String(said));
    const text = namesTeams ? 'It is not set which team pays.' : said;
    const reason = text ? ` ${String(text).replace(/\s+/g, ' ').slice(0, 300)}` : '';
    const isAboutTeam = namesTeams || (Array.isArray(body.teams) && body.teams.length > 0);
    const todo = isAboutTeam ? ' Set FRONTGUARD_TEAM_ID to the id of the Frontguard team that pays.' : '';
    throw new Error(`Frontguard run request failed: ${res.status}${reason}${todo}`);
  }
  const run = /** @type {{ id: string, statusUrl?: string } | null} */ (await res.json().catch(() => null));
  if (typeof run?.id !== 'string') throw new Error('Frontguard run request failed: the answer has no run in it. Check FRONTGUARD_API_URL.');
  return run;
}

/**
 * Polls a run until it reaches a terminal status or the timeout elapses.
 *
 * Cloud-api `Run.status` is `queued | running | completed | failed`, so those
 * are the terminal values we look for. `passed` and `error` are kept in the
 * set for forward compatibility — the cloud API has used both labels at
 * different times.
 *
 * Fails fast on permanent 4xx errors (other than 408/429) instead of spinning
 * until `timeoutMs`. Anything else that goes wrong with one request is passing:
 * the run goes on without us.
 *
 * @param {Object} opts
 * @param {string} opts.apiUrl
 * @param {string} opts.apiKey
 * @param {string} opts.runId
 * @param {number} [opts.timeoutMs]   Default 120000.
 * @param {number} [opts.intervalMs]  Default 3000.
 * @param {number} [opts.requestTimeoutMs] Per-request timeout. Default 15000.
 * @param {typeof fetch} [fetchImpl]
 * @param {(ms: number) => Promise<void>} [sleepImpl]
 * @returns {Promise<{ id?: string, status: string, results?: Array<{ status: string, route?: string, viewport?: number, diffPercentage?: number, classification?: string }> | null, reportUrl?: string | null }>}
 */
export async function pollRun(opts, fetchImpl = fetch, sleepImpl = defaultSleep) {
  const baseUrl = normalizeApiUrl(opts.apiUrl);
  const timeoutMs = opts.timeoutMs ?? 120000;
  const intervalMs = opts.intervalMs ?? 3000;
  const requestTimeoutMs = opts.requestTimeoutMs ?? DEFAULT_POLL_REQUEST_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;
  const terminal = new Set(['passed', 'failed', 'error', 'completed']);
  const runUrl = `${baseUrl}/v1/runs/${encodeURIComponent(opts.runId)}`;

  // eslint-disable-next-line no-constant-condition
  while (true) {
    const res = await fetchImpl(runUrl, {
      headers: { Authorization: `Bearer ${opts.apiKey}` },
      signal: AbortSignal.timeout(requestTimeoutMs),
    }).catch(() => null);
    if (res?.ok) {
      const data = /** @type {any} */ (await res.json().catch(() => null));
      if (terminal.has(data?.status)) return data;
    } else if (res && res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
      throw new Error(`Frontguard run poll failed: ${res.status}`);
    }
    if (Date.now() >= deadline) {
      return { id: opts.runId, status: 'timeout' };
    }
    await sleepImpl(intervalMs);
  }
}

/** @param {number} ms */
function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Cutting a text can leave half an emoji, which GitHub does not take.
 *
 * @param {string} text
 */
const withoutHalves = (text) => text.replace(/[\ud800-\udbff](?![\udc00-\udfff])/g, '');

/**
 * Posts a results comment to a GitHub PR. Best-effort; returns false on any
 * failure rather than throwing (build plugins should not crash on comment IO).
 *
 * @param {Object} opts
 * @param {string} opts.token
 * @param {string} opts.owner
 * @param {string} opts.repo
 * @param {string} opts.prNumber
 * @param {string} opts.body  Markdown comment body.
 * @param {number} [opts.requestTimeoutMs]
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<boolean>}
 */
export async function postPrComment(opts, fetchImpl = fetch) {
  const prNumber = String(opts.prNumber ?? '').trim();
  if (!/^\d+$/.test(prNumber)) return false;
  try {
    const res = await fetchImpl(
      `https://api.github.com/repos/${encodeURIComponent(opts.owner)}/${encodeURIComponent(opts.repo)}/issues/${encodeURIComponent(prNumber)}/comments`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${opts.token}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json',
          'User-Agent': 'frontguard-netlify-plugin',
        },
        body: JSON.stringify({ body: withoutHalves(opts.body) }),
        signal: AbortSignal.timeout(opts.requestTimeoutMs ?? DEFAULT_GITHUB_TIMEOUT_MS),
      },
    );
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * The name of the commit status, to require in a GitHub branch protection rule. It has the name of the site in
 * it, because several sites can be built from one commit, and GitHub keeps only the last status of each name:
 * a site without a problem would replace the failure of another.
 *
 * @param {PluginInputs} [inputs]
 * @param {Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function resolveStatusContext(inputs = {}, env = process.env) {
  const chosen = typeof inputs.statusContext === 'string' ? inputs.statusContext.trim() : '';
  const site = env.SITE_NAME || env.SITE_ID;
  return chosen || (site ? `frontguard/netlify/${site}` : 'frontguard/netlify');
}

/**
 * Sets a status on the deployed commit, which a branch protection rule can require. So it is tried up to
 * three times when GitHub is down or busy. Returns false when that does not help.
 *
 * @param {Object} opts
 * @param {string} opts.token
 * @param {string} opts.owner
 * @param {string} opts.repo
 * @param {string} opts.sha
 * @param {string} opts.context  See {@link resolveStatusContext}.
 * @param {'pending' | 'success' | 'failure' | 'error'} opts.state
 * @param {string} opts.description
 * @param {string | null} [opts.targetUrl]
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<boolean>}
 */
export async function postCommitStatus(opts, fetchImpl = fetch) {
  if (!/^[0-9a-f]{40}$/i.test(opts.sha ?? '')) return false;
  const send = () =>
    fetchImpl(
      `https://api.github.com/repos/${encodeURIComponent(opts.owner)}/${encodeURIComponent(opts.repo)}/statuses/${opts.sha}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${opts.token}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json',
          'User-Agent': 'frontguard-netlify-plugin',
        },
        body: JSON.stringify({
          state: opts.state,
          context: opts.context,
          // GitHub refuses a longer one.
          description: withoutHalves(opts.description.length > 140 ? `${opts.description.slice(0, 139)}…` : opts.description),
          ...(opts.targetUrl ? { target_url: opts.targetUrl } : {}),
        }),
        signal: AbortSignal.timeout(DEFAULT_GITHUB_TIMEOUT_MS),
      },
    ).catch(() => null);
  for (const pause of RETRY_AFTER_MS) {
    const res = await send();
    // GitHub says 403 to too many requests too.
    if (res && res.status < 500 && ![403, 408, 429].includes(res.status)) return res.ok;
    await defaultSleep(pause);
  }
  return Boolean((await send())?.ok);
}

/**
 * The page where a person can see a run. The API's own `reportUrl` needs an API key.
 *
 * @param {{ id?: string, reportUrl?: string | null }} run
 * @param {string | null | undefined} [apiUrl]
 * @returns {string | null}
 */
export function runPageUrl(run, apiUrl) {
  return run.id && apiUrl
    ? sanitizeMarkdownUrl(`${apiUrl}/dashboard/runs/${encodeURIComponent(run.id)}`)
    : sanitizeMarkdownUrl(run.reportUrl, apiUrl);
}

/**
 * Where to look, for a log line. Nothing when there is no address to show, as for an API on this computer.
 *
 * @param {{ id?: string, reportUrl?: string | null }} run
 * @param {string | null | undefined} [apiUrl]
 * @returns {string}
 */
export const seeRun = (run, apiUrl) => {
  const page = runPageUrl(run, apiUrl);
  return page ? ` See ${page}` : '';
};

/**
 * An address for logs and comments. Netlify gives none with a query, but one that was set by hand can have a token there.
 *
 * @param {string | undefined} url
 * @returns {string}
 */
export const withoutQuery = (url) => (url ?? '').replace(/[?#].*$/s, '');

/**
 * Counts results by category from a cloud-api `Run.results` array.
 *
 * Mirrors the cloud-api convention (see packages/cloud-api/src/outcome.ts):
 *   - `regression` is a difference over the threshold (failure-worthy).
 *   - `error` / `failed` pages were not compared (treated as a failure too).
 *   - `changed` / `warning` is a difference under the threshold, not a failure.
 *   - `passed` and `new` (once `new_baseline`) are clean outcomes.
 *
 * @param {Array<{ status?: string }> | null | undefined} results
 * @returns {{ total: number, regressions: number, warnings: number, failed: number, passed: number }}
 */
export function summarizeResults(results) {
  const summary = { total: 0, regressions: 0, warnings: 0, failed: 0, passed: 0 };
  if (!Array.isArray(results)) return summary;
  summary.total = results.length;
  for (const r of results) {
    const s = r && typeof r === 'object' ? r.status : undefined;
    if (s === 'regression') summary.regressions += 1;
    else if (s === 'changed' || s === 'warning') summary.warnings += 1;
    else if (s === 'failed' || s === 'error') summary.failed += 1;
    else if (s === 'passed' || s === 'pass' || s === 'unchanged' || s === 'new' || s === 'new_baseline') summary.passed += 1;
  }
  return summary;
}

/**
 * Validates that a URL uses `https:` and encodes characters that could break
 * out of Markdown links or inject HTML in PR comments. When `baseUrl` is
 * provided, relative paths (such as Cloud API's `/v1/reports/<id>`) resolve
 * against that base URL before validation.
 *
 * @param {string | null | undefined} rawUrl
 * @param {string | null | undefined} [baseUrl]
 * @returns {string | null}
 */
export function sanitizeMarkdownUrl(rawUrl, baseUrl) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || CONTROL_CHARS.test(trimmed) || /\s/.test(trimmed)) return null;
  let parsed;
  try {
    parsed = baseUrl && trimmed.startsWith('/') ? new URL(trimmed, baseUrl) : new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  return parsed.href.replace(
    /[()[\]<>\\"`']/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`,
  );
}

/**
 * Escapes HTML and Markdown metacharacters so untrusted status strings cannot
 * break inline code spans or inject HTML/links into PR comments.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function escapeMarkdownInline(value) {
  const str = String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/[`\\[\]()*_~|]/g, (ch) => `\\${ch}`);
}

/**
 * What a finished run means. The Cloud API says it in `outcome`, in the same words as on GitHub and
 * in the dashboard. An older one does not, so for that the same rule is here: a page that could not be
 * compared comes first, because it may have a baseline.
 *
 * @param {FinishedRun} run
 * @returns {{ conclusion: string, firstRun: boolean, title: string, regressions?: number, errors?: number, partlyChecked?: number }}
 */
export function verdictOf(run) {
  if (run.outcome) return run.outcome;
  const { regressions, failed } = summarizeResults(run.results);
  if (regressions + failed > 0) {
    const parts = [
      ...(regressions > 0 ? [count(regressions, 'visual regression')] : []),
      ...(failed > 0 ? [`${count(failed, 'screenshot')} ${regressions > 0 ? '' : 'could '}not ${regressions > 0 ? '' : 'be '}compared`] : []),
    ];
    return { conclusion: 'failure', firstRun: false, title: parts.join(', ') };
  }
  if (run.status !== 'failed' && run.status !== 'error') {
    return { conclusion: 'success', firstRun: false, title: 'No visual regressions' };
  }
  const firstRun = run.error === 'Run finished without a baseline comparison';
  return {
    conclusion: 'neutral',
    firstRun,
    title: firstRun ? 'First run, nothing to compare with yet' : 'Nothing was compared, because the run failed',
  };
}

/**
 * Whether a finished run ended without a result for any page, for another reason than that there are no baselines.
 *
 * @param {FinishedRun} run
 * @returns {boolean}
 */
export function failedAsAWhole(run) {
  const { conclusion, firstRun, regressions, errors } = verdictOf(run);
  return !firstRun && (conclusion === 'neutral' || (conclusion === 'failure' && regressions === 0 && errors === 0));
}

/** @param {number} n @param {string} one */
const count = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

/**
 * The pages of a run that could not be compared, each once, and the first line of the reason.
 *
 * @param {FinishedRun} run
 * @returns {Array<{ route: string, reason: string }>}
 */
export function pagesNotCompared(run) {
  const pages = new Map();
  for (const r of run.results ?? []) {
    if (!r?.route || (r.status !== 'error' && r.status !== 'failed') || pages.has(r.route)) continue;
    pages.set(r.route, (r.error ?? '').trim().split('\n')[0].slice(0, 200));
  }
  return [...pages].map(([route, reason]) => ({ route, reason }));
}

/**
 * The verdict on a failing run for one line of plain text, with the pages that were not compared.
 *
 * @param {FinishedRun} run
 * @returns {string}
 */
export function failureText(run) {
  const pages = pagesNotCompared(run);
  const named = pages.slice(0, MAX_NAMED_PAGES).map(({ route, reason }) => (reason ? `${route} (${reason})` : route));
  const more = pages.length > MAX_NAMED_PAGES ? ` and ${pages.length - MAX_NAMED_PAGES} more` : '';
  return `${verdictOf(run).title}${named.length > 0 ? `: ${named.join(', ')}${more}` : '.'}`;
}

/**
 * Renders a Markdown summary of a run for posting to a PR.
 *
 * @param {FinishedRun} run
 * @param {string} previewUrl
 * @param {string | null | undefined} [apiUrl]
 * @returns {string}
 */
export function renderSummary(run, previewUrl, apiUrl) {
  // Derive the icon from isFailingRun so a completed-with-regressions run shows
  // ❌, consistent with the commit status.
  const unfinished = run.status === 'timeout';
  const { firstRun, title, partlyChecked } = verdictOf(run);
  const icon = unfinished ? '⏳' : firstRun ? '★' : isFailingRun(run) ? '❌' : '✅';
  const safePreview = sanitizeMarkdownUrl(withoutQuery(previewUrl));
  const safeReport = runPageUrl(run, apiUrl);
  const pages = pagesNotCompared(run);
  const lines = [
    `## ${icon} Frontguard visual check`,
    '',
    safePreview ? `**Preview:** \`${safePreview}\`` : '**Preview:** _(invalid URL omitted)_',
    unfinished
      ? '**Status:** still running when the build stopped waiting. The report below shows the result.'
      : firstRun
        ? '**Status:** first run. Open it and save the screenshots as baselines, so that later runs have something to compare with.'
        : failedAsAWhole(run)
          ? `**Status:** ${escapeMarkdownInline(title)}. The problem is with the Frontguard service or the preview, not with how the pages look. Retry the deploy to run it again.`
          : `**Status:** ${escapeMarkdownInline(title)}`,
    ...(run.error && !firstRun && pages.length === 0 ? [`**Reason:** ${escapeMarkdownInline(run.error)}`] : []),
  ];
  const counts = summarizeResults(run.results);
  if (counts.total > 0) {
    lines.push(`**Screenshots:** ${counts.total}`);
    const added = (run.results ?? []).filter((r) => r?.status === 'new' || r?.status === 'new_baseline').length;
    if (added > 0) lines.push(`**New pages:** ${added}`);
    if (counts.regressions > 0) lines.push(`**Regressions:** ${counts.regressions}`);
    if (counts.warnings > 0) lines.push(`**Warnings:** ${counts.warnings}`);
    if (counts.failed > 0) lines.push(`**Not compared:** ${counts.failed}`);
  }
  if (pages.length > 0) {
    lines.push('', 'These pages could not be compared:');
    for (const { route, reason } of pages.slice(0, MAX_NAMED_PAGES)) {
      lines.push(`- ${escapeMarkdownInline(route)}${reason ? `: ${escapeMarkdownInline(reason)}` : ''}`);
    }
    if (pages.length > MAX_NAMED_PAGES) lines.push(`- and ${pages.length - MAX_NAMED_PAGES} more`);
  }
  // In the words of `onlyInPart` in packages/cloud-api/src/outcome.ts.
  if (partlyChecked === 1) lines.push('', 'Only a part of 1 page was checked, because it is taller than a screenshot or scrolls inside an element. The run names it.');
  else if (partlyChecked) lines.push('', `Only a part of ${partlyChecked} pages was checked, because they are taller than a screenshot or scroll inside an element. The run names them.`);
  if (safeReport) lines.push('', `[View full report](${safeReport})`);
  return lines.join('\n');
}

/**
 * Determines whether a finished run represents a failure (for `failBuild`).
 *
 * Cloud-api wire shape (from packages/cloud-api/src/types.ts):
 *   - top-level `status` ∈ `queued | running | completed | failed`
 *   - per-result `status` ∈ `passed | regression | changed | warning |
 *     new_baseline | error | failed`.
 *
 * Failure conditions:
 *   - top-level `failed` / `error` (cloud-api errored before producing results)
 *   - `timeout` (we gave up polling — surface as failure, not as a pass)
 *   - any individual result with `status: regression | error | failed`
 *
 * @param {FinishedRun} run
 * @returns {boolean}
 */
export function isFailingRun(run) {
  return run.status === 'timeout' || verdictOf(run).conclusion !== 'success';
}
