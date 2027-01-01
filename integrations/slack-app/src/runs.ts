/**
 * Cloud-API run submission + Workers-safe Slack `response_url` delivery.
 *
 * The slash-command handler must reply within Slack's 3-second deadline, and
 * Cloudflare Workers bound `waitUntil` background execution to ~30 seconds.
 * Ack-path I/O (DoH + submit) is strictly bounded under 2 seconds, and
 * background polling is strictly capped within Workers limits (with optional
 * Queue or webhook callback support for long-running checks).
 *
 * Pure, testable core — the HTTP shell lives in `handler.ts`.
 *
 * @module runs
 */

import { readRefusal, refusalForUsers, teamToSet } from '@frontguard/cloud-api/refusal';
import { failedAsAWhole, runVerdict, type RunVerdict } from '@frontguard/cloud-api/outcome';
import {
  isIpLiteral,
  isPrivateOrLoopbackHost,
  resolveHostAddresses,
  SafeRenderTargetError,
  type HostResolver,
} from '@frontguard/cloud-api/render-target';
import {
  buildVisualResultBlocks,
  describeResult,
  FIRST_RUN_HELP,
  escapeSlackCodeSpan,
  escapeSlackMrkdwn,
  postSlackMessage,
  shorten,
  type RunSummary,
} from './slack-api.js';

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

/** Default ack-path timeout for submitting a run (keeps total ack < 2s). */
export const DEFAULT_SUBMIT_TIMEOUT_MS = 1_500;
/** Timeout of the second try, after the command was answered. */
export const RETRY_SUBMIT_TIMEOUT_MS = 10_000;
/** Poll budget after a second try. Both together stay below the 30 s a Worker may take. */
export const RETRY_POLL_MAX_WAIT_MS = 15_000;
/** Timeout of the second look-up, after the command was answered. The poll budget is that much shorter then. */
export const RETRY_DNS_TIMEOUT_MS = 5_000;
/** Default ack-path timeout for DoH resolution. */
export const DEFAULT_DNS_TIMEOUT_MS = 800;
/** Default Workers-safe poll wall-clock budget (20s < 30s Workers limit). */
export const DEFAULT_POLL_MAX_WAIT_MS = 20_000;
/** Hard ceiling for waitUntil polling inside a Worker isolate. */
export const MAX_POLL_WAIT_MS = 25_000;
/** How many pages that did not load a message names. */
const MAX_NAMED_PAGES = 5;
const POLL_REQUEST_TIMEOUT_MS = 5_000;
const SLACK_RESPONSE_TIMEOUT_MS = 10_000;

/**
 * Validates and canonicalizes a slash-command target URL:
 * - `https:` scheme only (no `http:`, `javascript:`, `file:`, etc.)
 * - No control characters, embedded whitespace, or embedded credentials
 * - Valid public hostname (never private / loopback / link-local hosts)
 * - Percent-encodes `<`, `>`, and `` ` `` to prevent Slack mrkdwn injection
 */
export function canonicalizeRunUrl(value: string): string | null {
  if (typeof value !== 'string') return null;
  if (CONTROL_CHARS_RE.test(value)) return null;
  const trimmed = value.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  const host = parsed.hostname.toLowerCase();
  if (!host || isPrivateOrLoopbackHost(host)) return null;

  const base =
    parsed.pathname === '/' && !parsed.search && !parsed.hash && !trimmed.endsWith('/')
      ? parsed.origin
      : parsed.href;
  return base.replace(/[<>\`]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
}

/**
 * URL validation for slash-command runs: `https:` only, valid hostname, no
 * control chars/whitespace, and never private / loopback / link-local hosts.
 */
export function isAllowedRunUrl(value: string): boolean {
  return canonicalizeRunUrl(value) !== null;
}

/**
 * Validates that a Slack `response_url` is strictly `https:` on
 * `hooks.slack.com` or `*.slack.com` (no SSRF or credential leakage).
 */
export function isAllowedSlackResponseUrl(responseUrl: string): boolean {
  if (typeof responseUrl !== 'string' || !responseUrl || CONTROL_CHARS_RE.test(responseUrl)) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(responseUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  const host = parsed.hostname.toLowerCase();
  return host === 'hooks.slack.com' || (host.endsWith('.slack.com') && host.length > '.slack.com'.length);
}

/**
 * Defense-in-depth SSRF check before forwarding a Slack-submitted URL to the
 * Cloud API. Rejects non-https and private host literals synchronously, then
 * resolves hostnames with a tight timeout and re-checks resolved addresses.
 */
export async function assertSafeRunUrl(
  url: string,
  opts: { resolveHost?: HostResolver; dnsTimeoutMs?: number } = {},
): Promise<void> {
  if (typeof url !== 'string' || CONTROL_CHARS_RE.test(url) || /\s/.test(url.trim())) {
    throw new SafeRenderTargetError('invalid_url', 'url must be a valid URL');
  }
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    throw new SafeRenderTargetError('invalid_url', 'url must be a valid URL');
  }

  if (parsed.protocol !== 'https:') {
    throw new SafeRenderTargetError('scheme_not_allowed', 'url must use https');
  }

  if (parsed.username || parsed.password) {
    throw new SafeRenderTargetError('invalid_url', 'url must not contain credentials');
  }

  const host = parsed.hostname.toLowerCase();
  if (!host || isPrivateOrLoopbackHost(host)) {
    throw new SafeRenderTargetError(
      'private_host',
      'url must not target a private, loopback, or link-local host',
    );
  }

  if (isIpLiteral(host)) return;

  const resolveHost = opts.resolveHost ?? resolveHostAddresses;
  const dnsTimeoutMs = opts.dnsTimeoutMs ?? DEFAULT_DNS_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let addresses: string[];
  try {
    addresses = await Promise.race([
      resolveHost(host),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new SafeRenderTargetError(
                'dns_resolution_failed',
                `DNS resolution timed out for host: ${host}`,
                true,
              ),
            ),
          dnsTimeoutMs,
        );
      }),
    ]);
  } catch (err) {
    if (err instanceof SafeRenderTargetError) throw err;
    throw new SafeRenderTargetError('dns_resolution_failed', `could not resolve host: ${host}`);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }

  if (!Array.isArray(addresses) || addresses.length === 0) {
    throw new SafeRenderTargetError('dns_resolution_failed', `could not resolve host: ${host}`);
  }

  for (const addr of addresses) {
    if (isPrivateOrLoopbackHost(addr)) {
      throw new SafeRenderTargetError(
        'dns_private',
        'url resolves to a private, loopback, or link-local address',
      );
    }
  }
}

/**
 * Shape of the Cloud API run-submission response. Mirrors `POST /v1/run`.
 *
 * @see packages/cloud-api/src/index.ts
 */
export interface CloudRunResponse {
  id: string;
  status: string;
  reportUrl?: string;
  statusUrl?: string;
}

/**
 * One per-route result inside a completed run. Mirrors the cloud-api wire shape
 * (`RunResult`): each result carries a `status` STRING, not a boolean flag.
 */
export interface CloudRunResult {
  route?: string;
  viewport?: number;
  status?: string;
  diffPercentage?: number;
  classification?: string;
  timestamp?: string;
  /** Why the page was not captured or not compared. */
  error?: string;
}

/** Shape of a completed run, polled via `GET /v1/runs/:id`. */
export interface CloudRunStatus {
  id: string;
  status: 'queued' | 'running' | 'completed' | 'failed' | string;
  url?: string;
  reportUrl?: string | null;
  error?: string;
  results?: CloudRunResult[] | null;
  /** What the run means, once it is finished. An older Cloud API leaves it out. */
  outcome?: RunVerdict;
}

export interface SubmitRunOptions {
  apiBaseUrl: string;
  apiKey: string;
  url: string;
  /** Frontguard team the run is billed to. Needed with several paid teams, or the paid team of somebody else. */
  frontguardTeamId?: string;
  /** The same key returns the same run, so a request without an answer can be sent again. */
  idempotencyKey?: string;
  /** Request timeout in ms. Default 1500ms to stay well inside Slack's 3s ack deadline. */
  timeoutMs?: number;
}

/**
 * Submits a visual-regression run to the Frontguard Cloud API. Throws on a
 * non-2xx response so the caller can surface a Slack-side error: a
 * {@link PermanentApiError} when the API refused the run.
 */
export async function submitCloudRun(
  opts: SubmitRunOptions,
  fetchImpl: typeof fetch = fetch,
): Promise<CloudRunResponse> {
  const team = opts.frontguardTeamId ? `?teamId=${encodeURIComponent(opts.frontguardTeamId)}` : '';
  const res = await fetchImpl(`${opts.apiBaseUrl.replace(/\/+$/, '')}/v1/run${team}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${opts.apiKey}`,
      ...(opts.idempotencyKey ? { 'Idempotency-Key': opts.idempotencyKey } : {}),
    },
    body: JSON.stringify({ url: opts.url }),
    signal: AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_SUBMIT_TIMEOUT_MS),
  });
  if (!res.ok) {
    const refusal = await readRefusal(res);
    const todo = teamToSet(refusal);
    if (refusal.about === 'account') console.error(`[slack-app] The Cloud API refused a run: ${refusal.reason} ${todo}`.trim());
    const reason = refusalForUsers(refusal);
    const message = `The Cloud API answered HTTP ${res.status}${reason ? `: ${reason}` : ''}`;
    throw res.status >= 500 || res.status === 408 ? new Error(message) : new PermanentApiError(message);
  }
  const data = (await res.json()) as CloudRunResponse | null;
  if (!data?.id) throw new Error('Cloud API run submission returned no run id');
  return data;
}

/** A 4xx answer: asking again would not help. */
export class PermanentApiError extends Error {}

/** Reads a run once. `null` when the API is briefly not available or its answer got lost. */
async function readRun(
  opts: { apiBaseUrl: string; apiKey: string; runId: string },
  fetchImpl: typeof fetch,
): Promise<CloudRunStatus | null> {
  const res = await fetchImpl(
    `${opts.apiBaseUrl.replace(/\/+$/, '')}/v1/runs/${encodeURIComponent(opts.runId)}`,
    {
      headers: { Authorization: `Bearer ${opts.apiKey}` },
      signal: AbortSignal.timeout(POLL_REQUEST_TIMEOUT_MS),
    },
  ).catch(() => null);
  if (!res) return null;
  if (res.ok) return (await res.json().catch(() => null)) as CloudRunStatus | null;
  if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
    throw new PermanentApiError(`Cloud API poll failed: HTTP ${res.status}`);
  }
  return null;
}

/** The verdict of the Cloud API, so that Slack, GitHub and the dashboard say the same. */
const verdictOf = (run: CloudRunStatus): RunVerdict => run.outcome ?? runVerdict(run as Parameters<typeof runVerdict>[0]);

const isTerminal = (run: CloudRunStatus) => run.status === 'completed' || run.status === 'failed';

/**
 * Polls `GET /v1/runs/:id` for a Workers-safe bounded window (default 20s,
 * hard-capped at 25s so `waitUntil` never breaches Cloudflare Workers' 30s
 * wall-clock limit). Fails fast on permanent 4xx errors.
 */
export async function pollRunUntilTerminal(opts: {
  apiBaseUrl: string;
  apiKey: string;
  runId: string;
  /** Max wall-clock ms to wait. Default 20s, clamped to <= 25s for Workers safety. */
  maxWaitMs?: number;
  /** Poll interval. Default 2 s. */
  intervalMs?: number;
  fetchImpl?: typeof fetch;
  /** Injectable timer (tests). */
  sleep?: (ms: number) => Promise<void>;
  /** Injectable clock (tests). */
  now?: () => number;
}): Promise<CloudRunStatus> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const now = opts.now ?? (() => Date.now());
  const requestedWait = opts.maxWaitMs ?? DEFAULT_POLL_MAX_WAIT_MS;
  const maxWaitMs = Math.max(0, Math.min(requestedWait, MAX_POLL_WAIT_MS));
  const interval = opts.intervalMs ?? 2_000;

  const deadline = now() + maxWaitMs;
  let last: CloudRunStatus = { id: opts.runId, status: 'queued' };
  while (now() < deadline) {
    last = (await readRun(opts, fetchImpl)) ?? last;
    if (isTerminal(last)) return last;
    const remaining = deadline - now();
    if (remaining <= 0) break;
    await sleep(Math.min(interval, remaining));
  }
  return last;
}

/** The page where a person can see a run. The API's own report link needs an API key. */
export function runPageUrl(apiBaseUrl: string, runId: string): string {
  return `${apiBaseUrl.replace(/\/+$/, '')}/dashboard/runs/${encodeURIComponent(runId)}`;
}

/** What a message shows of a finished run. */
export function summarizeRun(
  run: CloudRunStatus,
  requestedUrl: string,
  apiBaseUrl?: string,
): RunSummary {
  const { title, total, regressions, warnings, errors, firstRun, partlyChecked } = verdictOf(run);
  const added = (run.results ?? []).filter((r) => r?.status === 'new' || r?.status === 'new_baseline').length;
  const failed = (run.results ?? [])
    .filter((r) => (r?.status === 'error' || r?.status === 'failed') && r.route && r.error)
    .slice(0, MAX_NAMED_PAGES)
    .map((r) => `${shorten(r.route!, 200)}: ${shorten(r.error!.trim().split('\n')[0]!, 200)}`);
  return {
    // As the person wrote it: the API keeps the site and the page apart.
    url: requestedUrl,
    title,
    total,
    regressions,
    warnings,
    ...(errors > 0 ? { errors } : {}),
    ...(added > 0 ? { added } : {}),
    ...(partlyChecked ? { partlyChecked } : {}),
    ...(failed.length > 0 ? { failed } : {}),
    ...(firstRun ? { firstRun } : {}),
    reportUrl: apiBaseUrl ? runPageUrl(apiBaseUrl, run.id) : (run.reportUrl ?? undefined),
  };
}

/**
 * Posts a delayed Slack message to a validated `response_url` strictly hosted on
 * `hooks.slack.com` / `*.slack.com`. Never throws — returns `{ ok }`.
 */
export async function postSlackResponse(
  responseUrl: string,
  body: { response_type: 'in_channel' | 'ephemeral'; text: string; blocks?: unknown[]; replace_original?: boolean },
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; error?: string }> {
  if (!isAllowedSlackResponseUrl(responseUrl)) {
    return { ok: false, error: 'Invalid Slack response_url host (must be https://*.slack.com)' };
  }
  try {
    const res = await fetchImpl(responseUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(SLACK_RESPONSE_TIMEOUT_MS),
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** What a run that failed as a whole means, and how to go on. */
const RUN_FAILED_HELP = 'The problem is with the Frontguard service or the site, not with how the pages look. Send the command again to retry.';

/**
 * Builds the follow-up Slack response body for a completed, failed, or
 * still-running run. Escapes all untrusted `mrkdwn` fields to neutralize
 * `<!channel>`/`<!here>`/`<!everyone>` and formatting injection.
 */
export function buildFollowUpResponse(
  run: CloudRunStatus,
  fallbackUrl: string,
  apiBaseUrl?: string,
): {
  response_type: 'in_channel' | 'ephemeral';
  text: string;
  blocks: unknown[];
  replace_original: false;
} {
  const safeFallbackUrl = escapeSlackMrkdwn(fallbackUrl);

  if (failedAsAWhole(verdictOf(run))) {
    const safeError = `${escapeSlackMrkdwn(shorten(run.error ?? 'unknown error', 300)).replace(/\.$/, '')}.`;
    return {
      response_type: 'in_channel',
      text: `Frontguard compared nothing on ${safeFallbackUrl}, because the run failed: ${safeError} ${RUN_FAILED_HELP}`,
      blocks: [
        {
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: `:warning: Frontguard compared *nothing* on \`${escapeSlackCodeSpan(shorten(fallbackUrl, 200))}\`, because the run failed: ${safeError}\n${RUN_FAILED_HELP}`,
          },
        },
      ],
      replace_original: false,
    };
  }

  if (!isTerminal(run)) {
    const safeStatus = escapeSlackMrkdwn(run.status || 'running');
    const safeRunId = escapeSlackMrkdwn(run.id);
    const where = apiBaseUrl
      ? `See the result at ${escapeSlackMrkdwn(runPageUrl(apiBaseUrl, run.id))}`
      : 'See your Frontguard dashboard for the result.';
    return {
      response_type: 'ephemeral',
      text: `Frontguard check ${safeRunId} for ${safeFallbackUrl} is still ${safeStatus}. ${where}`,
      blocks: [
        {
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: `:hourglass_flowing_sand: Frontguard check *${safeRunId}* for \`${escapeSlackCodeSpan(shorten(fallbackUrl, 200))}\` is still *${safeStatus}*. ${where}`,
          },
        },
      ],
      replace_original: false,
    };
  }

  const summary = summarizeRun(run, fallbackUrl, apiBaseUrl);
  const safeUrl = escapeSlackMrkdwn(summary.url);
  const { headline } = describeResult(summary);

  return {
    response_type: 'in_channel',
    text: `Frontguard — ${headline} on ${safeUrl}${summary.firstRun ? `. ${FIRST_RUN_HELP} ${escapeSlackMrkdwn(summary.reportUrl ?? '')}`.trimEnd() : ''}`,
    blocks: buildVisualResultBlocks(summary),
    replace_original: false,
  };
}

type FollowUp = Parameters<typeof postSlackResponse>[1];

/** Where the answer to a slash command goes. */
export interface ReplyTarget {
  responseUrl?: string;
  botToken?: string;
  channelId?: string;
  fetchImpl?: typeof fetch;
}

/** Answers through the `response_url`, or as the bot when that is not possible. */
export async function reply(target: ReplyTarget, message: FollowUp): Promise<void> {
  const { responseUrl, botToken, channelId, fetchImpl } = target;
  let result = responseUrl
    ? await postSlackResponse(responseUrl, message, fetchImpl)
    : { ok: false, error: 'no response_url' };
  if (!result.ok && botToken && channelId) {
    result = await postSlackMessage(botToken, channelId, message.blocks ?? [], message.text, fetchImpl);
  }
  if (!result.ok) console.error(`[slack-app] A run's result was not delivered: ${result.error}`);
}

export function buildErrorResponse(url: string, err: unknown): FollowUp {
  const message = escapeSlackMrkdwn(err instanceof Error ? err.message : String(err));
  return {
    response_type: 'ephemeral',
    text: `Frontguard check errored for ${escapeSlackMrkdwn(url)}: ${message}`,
    replace_original: false,
  };
}

/**
 * Without a queue: waits for the run as long as a Worker may, and answers with
 * its result, or with a link when it takes longer.
 */
export async function deliverRunResult(
  opts: Parameters<typeof pollRunUntilTerminal>[0] & ReplyTarget & { url: string },
): Promise<void> {
  let message: FollowUp;
  try {
    message = buildFollowUpResponse(await pollRunUntilTerminal(opts), opts.url, opts.apiBaseUrl);
  } catch (err) {
    message = buildErrorResponse(opts.url, err);
  }
  await reply(opts, message);
}

/**
 * With a queue: looks at the run once. Returns false when it has to be asked
 * again later. `giveUp` answers with a link instead.
 */
export async function deliverIfFinished(
  opts: { apiBaseUrl: string; apiKey: string; runId: string; url: string; giveUp: boolean } & ReplyTarget,
): Promise<boolean> {
  let run: CloudRunStatus | null = null;
  try {
    run = await readRun(opts, opts.fetchImpl ?? fetch);
  } catch (err) {
    if (err instanceof PermanentApiError) {
      await reply(opts, buildErrorResponse(opts.url, err));
      return true;
    }
  }
  if (!opts.giveUp && !(run && isTerminal(run))) return false;
  const known = run ?? { id: opts.runId, status: 'running' };
  await reply(opts, buildFollowUpResponse(known, opts.url, opts.apiBaseUrl));
  return true;
}
