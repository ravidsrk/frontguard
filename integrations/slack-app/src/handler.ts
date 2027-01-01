/**
 * Frontguard Slack app — HTTP shell (Hono).
 *
 * Routes:
 * - `GET  /health`                   — liveness.
 * - `POST /slack/events`             — Events API (signed, deduped); handles
 *                                      `url_verification`, `app_mention`,
 *                                      `app_uninstalled`, and `tokens_revoked`.
 * - `POST /slack/commands`           — `/frontguard` slash command (signed);
 *                                      ack-path I/O bounded under 2s, follow-up
 *                                      delivery bounded for Cloudflare Workers.
 * - `POST /slack/runs/:runId/complete` — optional authenticated event-driven
 *                                      completion webhook from Cloud API.
 * - `GET  /slack/oauth/callback`     — OAuth v2 install callback (CSRF state +
 *                                      clean `?error=` handling).
 *
 * @module handler
 */

import { Hono, type Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { verifySlackSignature, timingSafeEqual } from './verify.js';
import {
  parseSlackEnvelope,
  parseSlashCommand,
  buildCommandResponse,
  decideCommand,
  HELP_TEXT,
} from './events.js';
import { buildSlackAuthorizeUrl, exchangeSlackCode, type SlackOAuthConfig } from './oauth.js';
import {
  getTeamInstall,
  putTeamInstall,
  deleteTeamInstall,
  type KVNamespace,
} from './storage.js';
import {
  submitCloudRun,
  deliverRunResult,
  assertSafeRunUrl,
  buildErrorResponse,
  buildFollowUpResponse,
  reply,
  runPageUrl,
  DEFAULT_DNS_TIMEOUT_MS,
  DEFAULT_POLL_MAX_WAIT_MS,
  DEFAULT_SUBMIT_TIMEOUT_MS,
  PermanentApiError,
  RETRY_DNS_TIMEOUT_MS,
  RETRY_POLL_MAX_WAIT_MS,
  RETRY_SUBMIT_TIMEOUT_MS,
  type CloudRunStatus,
} from './runs.js';
import {
  postSlackMessage,
  escapeSlackMrkdwn,
  escapeSlackCodeSpan,
} from './slack-api.js';
import { resolveCredential, UNREADABLE } from './credentials.js';
import { withoutSecretParams } from '@frontguard/cloud-api/redact';
import { SafeRenderTargetError } from '@frontguard/cloud-api/render-target';
import { actionLink, noticePage, wantsHtml } from '@frontguard/cloud-api/message-page';

export type { KVNamespace } from './storage.js';

/**
 * Cloudflare execution context shape (subset). Declared locally to avoid a
 * `@cloudflare/workers-types` dependency.
 */
export interface ExecutionContextLike {
  waitUntil?: (promise: Promise<unknown>) => void;
}

/** Optional Cloudflare Queue binding for offloading run polling out of waitUntil. */
export interface QueueLike {
  send(message: unknown): Promise<void>;
}

export interface SlackAppEnv {
  /** Slack signing secret used to verify request signatures. */
  SLACK_SIGNING_SECRET?: string;
  /** Slack app client id (OAuth v2). */
  SLACK_CLIENT_ID?: string;
  /** Slack app client secret (OAuth v2). */
  SLACK_CLIENT_SECRET?: string;
  /** Public OAuth redirect URL — must exactly match the manifest. */
  SLACK_REDIRECT_URI?: string;
  /** Bot scopes (comma-separated). Defaults to {@link DEFAULT_SCOPES}. */
  SLACK_SCOPES?: string;
  /** Optional static bot token fallback for single-workspace deployments. */
  SLACK_BOT_TOKEN?: string;
  /** Frontguard Cloud API base URL (your self-hosted deployment). */
  FRONTGUARD_API_URL?: string;
  /** API key of a deployment for one workspace, `FRONTGUARD_SINGLE_TENANT_SLACK_TEAM_ID`. */
  FRONTGUARD_API_KEY?: string;
  FRONTGUARD_SINGLE_TENANT_SLACK_TEAM_ID?: string;
  /** Optional Frontguard team that runs with `FRONTGUARD_API_KEY` are billed to. */
  FRONTGUARD_TEAM_ID?: string;
  /** JSON: `{ "<Slack team id>": "<apiKey>" }` or `{ "...": { "apiKey": "...", "teamId": "..." } }`. */
  FRONTGUARD_WORKSPACE_KEYS?: string;
  /** Optional shared bearer secret for event-driven `/slack/runs/:runId/complete` callbacks. */
  FRONTGUARD_CALLBACK_SECRET?: string;
  /** KV namespace holding one record per installed Slack team. */
  SLACK_TEAMS?: KVNamespace;
  /** Optional Cloudflare Queue binding for asynchronous run follow-up. */
  RUN_POLL_QUEUE?: QueueLike;
}

/** The same scopes as in manifest.yml. Slack sends `app_mention` only with `app_mentions:read`. */
const DEFAULT_SCOPES = 'app_mentions:read,chat:write,commands';

const TS_HEADER = 'x-slack-request-timestamp';
const SIG_HEADER = 'x-slack-signature';
const RETRY_HEADER = 'x-slack-retry-num';
/** Short-lived cookie holding the OAuth `state` for CSRF verification. */
const STATE_COOKIE = 'fg_slack_oauth_state';
const MAX_BODY_BYTES = 1_048_576; // 1 MiB
const MAX_EVENT_DEDUP_ENTRIES = 1_000;
const EVENT_DEDUP_TTL_MS = 5 * 60_000;
const EVENT_DEDUP_TTL_SEC = 5 * 60;
const PENDING_RUN_TTL_SEC = 30 * 60;

/** Bounded in-memory event deduplication map (evicts expired / oldest entries). */
const seenEvents = new Map<string, number>();

export function clearEventDedupCache(): void {
  seenEvents.clear();
}

async function isDuplicateEvent(env: SlackAppEnv, eventId: string): Promise<boolean> {
  const now = Date.now();
  const existing = seenEvents.get(eventId);
  if (existing !== undefined && existing > now) {
    return true;
  }
  if (env.SLACK_TEAMS) {
    const kvSeen = await env.SLACK_TEAMS.get(`event:${eventId}`);
    if (kvSeen) {
      seenEvents.set(eventId, now + EVENT_DEDUP_TTL_MS);
      return true;
    }
  }
  return false;
}

async function markEventProcessed(env: SlackAppEnv, eventId: string): Promise<void> {
  // KV first: if that fails, Slack sends the event again, and this isolate must not know it yet.
  if (env.SLACK_TEAMS) {
    await env.SLACK_TEAMS.put(`event:${eventId}`, '1', { expirationTtl: EVENT_DEDUP_TTL_SEC });
  }
  const now = Date.now();
  if (seenEvents.size >= MAX_EVENT_DEDUP_ENTRIES) {
    for (const [k, exp] of seenEvents) {
      if (exp <= now) seenEvents.delete(k);
    }
  }
  while (seenEvents.size >= MAX_EVENT_DEDUP_ENTRIES) {
    const oldest = seenEvents.keys().next().value;
    if (oldest === undefined) break;
    seenEvents.delete(oldest);
  }
  seenEvents.set(eventId, now + EVENT_DEDUP_TTL_MS);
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

/**
 * Resolves the workspace bot token for a given `teamId` from the `SLACK_TEAMS`
 * KV store (populated during OAuth install), falling back to `SLACK_BOT_TOKEN`.
 */
export async function resolveBotToken(
  env: SlackAppEnv,
  teamId?: string,
): Promise<string | undefined> {
  if (env.SLACK_TEAMS && teamId) {
    const install = await getTeamInstall(env.SLACK_TEAMS, teamId);
    if (install?.accessToken) return install.accessToken;
  }
  return env.SLACK_BOT_TOKEN;
}

/**
 * When multi-team KV storage (`SLACK_TEAMS`) is bound without a static
 * `SLACK_BOT_TOKEN` fallback, verify the incoming `teamId` is an installed
 * workspace so uninstalled/revoked teams cannot invoke commands or events.
 */
async function isAuthorizedWorkspace(env: SlackAppEnv, teamId?: string): Promise<boolean> {
  if (!env.SLACK_TEAMS) return true;
  if (teamId) {
    const install = await getTeamInstall(env.SLACK_TEAMS, teamId);
    if (install?.accessToken) return true;
  }
  return Boolean(env.SLACK_BOT_TOKEN);
}

function oauthCookieSecure(c: { req: { url: string } }): boolean {
  return new URL(c.req.url).protocol === 'https:';
}

async function verified(
  c: { req: { header: (n: string) => string | undefined } },
  raw: string,
  secret: string,
): Promise<boolean> {
  return verifySlackSignature(
    raw,
    c.req.header(TS_HEADER) ?? null,
    c.req.header(SIG_HEADER) ?? null,
    secret,
  );
}

/** What a workspace still needs before `/frontguard status` works, if anything. */
async function missingForRuns(env: SlackAppEnv, teamId: string): Promise<string | null> {
  if (!env.FRONTGUARD_API_URL) return 'the setting FRONTGUARD_API_URL';
  const credential = await resolveCredential(env, teamId);
  if (credential === UNREADABLE) return `a readable Frontguard API key for this workspace, ${teamId}. The stored one is damaged`;
  return credential ? null : `a Frontguard API key for this workspace, ${teamId}`;
}

const OAUTH_PATH = '/slack/oauth/callback';
const RETRY = actionLink(OAUTH_PATH, 'Add to Slack');

/** The end of an install: a page for a person, JSON for everything else. */
const answerInstall = (
  c: Context,
  status: ContentfulStatusCode,
  body: Record<string, unknown>,
  title: string,
  message: string,
  action?: string,
): Response => (wantsHtml(c) ? noticePage(c, { title, message, action }, status) : c.json(body, status));

export function createSlackApp() {
  const app = new Hono<{ Bindings: SlackAppEnv }>();

  app.get('/health', (c) => c.json({ status: 'ok', integration: 'slack-app' }));

  // ----- Events API -----------------------------------------------------------
  app.post('/slack/events', async (c) => {
    const env = c.env ?? {};
    if (!env.SLACK_SIGNING_SECRET) return c.json({ error: 'Signing secret not configured' }, 500);

    const raw = await readBodyWithLimit(c.req.raw, MAX_BODY_BYTES);
    if (raw === null) return c.json({ error: 'Payload too large' }, 413);

    if (!(await verified(c, raw, env.SLACK_SIGNING_SECRET))) {
      return c.json({ error: 'Invalid signature' }, 401);
    }

    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return c.json({ error: 'Invalid JSON' }, 400);
    }

    const decision = parseSlackEnvelope(body);
    if (decision.kind === 'url_verification') {
      // Slack expects the challenge echoed back verbatim.
      return c.text(decision.challenge);
    }
    if (decision.kind === 'event') {
      // Slack retry / event_id deduplication.
      const isRetry = Boolean(c.req.header(RETRY_HEADER));
      if (decision.eventId) {
        if (await isDuplicateEvent(env, decision.eventId)) {
          return c.json({ ok: true, deduplicated: true });
        }
      } else if (isRetry) {
        return c.json({ ok: true, deduplicated: true });
      }
      // Only once nothing can fail any more: otherwise Slack's retry would be taken for a duplicate.
      const processed = async () => {
        if (decision.eventId) await markEventProcessed(env, decision.eventId);
      };

      // Clean up stored workspace credentials on uninstall / token revocation.
      if (
        decision.eventType === 'app_uninstalled' ||
        decision.eventType === 'tokens_revoked'
      ) {
        if (env.SLACK_TEAMS && decision.teamId) {
          // Slack can deliver it again, or for the first time, after somebody installed the app again.
          const install = await getTeamInstall(env.SLACK_TEAMS, decision.teamId);
          const isOlder = decision.time !== undefined && install !== null && decision.time < Math.floor(Date.parse(install.installedAt) / 1000);
          if (!isOlder) await deleteTeamInstall(env.SLACK_TEAMS, decision.teamId);
        }
        await processed();
        return c.json({ ok: true, revoked: true });
      }

      if (!(await isAuthorizedWorkspace(env, decision.teamId))) {
        return c.json({ ok: true, ignored: 'workspace not installed' });
      }

      const botToken = await resolveBotToken(env, decision.teamId);
      await processed();
      if (botToken && decision.channel && decision.eventType === 'app_mention') {
        let ctx: ExecutionContextLike | undefined;
        try {
          ctx = c.executionCtx as ExecutionContextLike | undefined;
        } catch {
          ctx = undefined;
        }
        const work = postSlackMessage(botToken, decision.channel, [], HELP_TEXT);
        if (ctx?.waitUntil) ctx.waitUntil(work);
        else void work.catch(() => undefined);
      }
      return c.json({ ok: true });
    }
    return c.json({ ok: true });
  });

  // ----- Slash command --------------------------------------------------------
  // Returns an immediate ephemeral ack (strictly bounded under Slack's 3s
  // deadline); for `/frontguard status <url>`, submits to the Cloud API with
  // tight ack-path timeouts (< 2s combined) and schedules a Workers-safe
  // follow-up (via Queue, event-driven callback, or bounded <= 20s poll).
  app.post('/slack/commands', async (c) => {
    const env = c.env ?? {};
    if (!env.SLACK_SIGNING_SECRET) return c.json({ error: 'Signing secret not configured' }, 500);

    const raw = await readBodyWithLimit(c.req.raw, MAX_BODY_BYTES);
    if (raw === null) return c.json({ error: 'Payload too large' }, 413);

    if (!(await verified(c, raw, env.SLACK_SIGNING_SECRET))) {
      return c.json({ error: 'Invalid signature' }, 401);
    }

    const cmd = parseSlashCommand(new URLSearchParams(raw));
    if (!(await isAuthorizedWorkspace(env, cmd.teamId))) {
      return c.json({
        response_type: 'ephemeral',
        text: ':warning: This Slack workspace is not installed. Please reinstall the Frontguard app first.',
      });
    }

    const ack = buildCommandResponse(cmd);
    const decision = decideCommand(cmd);
    const botToken = await resolveBotToken(env, cmd.teamId);

    if (decision.kind === 'status') {
      const apiUrl = env.FRONTGUARD_API_URL;
      const credential = await resolveCredential(env, cmd.teamId);
      if (!apiUrl || !credential) {
        const missing = apiUrl ? 'a Frontguard API key for this workspace' : 'FRONTGUARD_API_URL';
        return c.json({
          response_type: 'ephemeral',
          text: `:warning: Slack app is missing ${missing} — ask an admin to finish setup.`,
        });
      }
      if (credential === UNREADABLE) {
        return c.json({
          response_type: 'ephemeral',
          text: ':warning: The stored Frontguard API key of this workspace cannot be read. Ask an admin to save it again.',
        });
      }

      let ctx: ExecutionContextLike | undefined;
      try {
        ctx = c.executionCtx as ExecutionContextLike | undefined;
      } catch {
        ctx = undefined;
      }
      const inBackground = (work: Promise<unknown>) => {
        if (ctx?.waitUntil) ctx.waitUntil(work);
        else void work.catch(() => undefined);
      };
      const { url: address } = decision;
      // In messages, in storage and in the queue.
      const url = withoutSecretParams(address);
      const target = { responseUrl: cmd.responseUrl, botToken, channelId: cmd.channelId };
      const submission = {
        apiBaseUrl: apiUrl,
        apiKey: credential.apiKey,
        frontguardTeamId: credential.teamId,
        url: address,
        idempotencyKey: `slack-${cmd.triggerId || crypto.randomUUID()}`,
      };

      /** Keeps where the answer goes, then waits for the result. */
      const follow = async (runId: string, maxWaitMs = DEFAULT_POLL_MAX_WAIT_MS) => {
        // An event-driven callback (`/slack/runs/:runId/complete`) can deliver late results.
        try {
          await env.SLACK_TEAMS?.put(
            `run:${runId}`,
            JSON.stringify({ url, responseUrl: cmd.responseUrl, channelId: cmd.channelId, teamId: cmd.teamId }),
            { expirationTtl: PENDING_RUN_TTL_SEC },
          );
        } catch (err) {
          console.error(`[slack-app] The callback of run ${runId} was not saved`, err);
        }
        if (env.RUN_POLL_QUEUE) {
          try {
            const { responseUrl, channelId, teamId } = cmd;
            await env.RUN_POLL_QUEUE.send({ runId, url, responseUrl, channelId, teamId, since: Date.now() });
            return;
          } catch (err) {
            console.error(`[slack-app] Run ${runId} could not be queued and is waited for here`, err);
          }
        }
        await deliverRunResult({ apiBaseUrl: apiUrl, apiKey: credential.apiKey, runId, url, maxWaitMs, ...target });
      };

      // Bound total ack-path I/O (DoH + submit) strictly under 2s so we always
      // meet Slack's 3-second response deadline.
      try {
        const startedAt = Date.now();
        await assertSafeRunUrl(address, { dnsTimeoutMs: DEFAULT_DNS_TIMEOUT_MS });
        const elapsed = Date.now() - startedAt;
        const timeoutMs = Math.max(300, Math.min(DEFAULT_SUBMIT_TIMEOUT_MS, 1_800 - elapsed));
        const run = await submitCloudRun({ ...submission, timeoutMs });
        inBackground(follow(run.id));

        const page = escapeSlackMrkdwn(runPageUrl(apiUrl, run.id));
        const promise = env.RUN_POLL_QUEUE
          ? `I'll post the result here when it's done. You can also follow it at ${page}`
          : `If it finishes within ${DEFAULT_POLL_MAX_WAIT_MS / 1000} seconds, I'll post the result here. Otherwise see ${page}`;
        return c.json({
          response_type: 'ephemeral',
          text: `🔍 Queued visual check \`${escapeSlackCodeSpan(run.id)}\` for \`${escapeSlackCodeSpan(url)}\`. ${promise}`,
        });
      } catch (err) {
        const isUnknown = err instanceof SafeRenderTargetError && err.isTemporary;
        if (!isUnknown && (err instanceof SafeRenderTargetError || err instanceof PermanentApiError)) {
          return c.json({
            response_type: 'ephemeral',
            text: `:warning: Could not submit the run: ${escapeSlackMrkdwn(err.message)}`,
          });
        }
        // No answer in time. The API may have the run already, so ask again with the same key.
        // Nor was the address looked up, if that is what took long.
        const lookedUp = isUnknown ? assertSafeRunUrl(address, { dnsTimeoutMs: RETRY_DNS_TIMEOUT_MS }) : Promise.resolve();
        inBackground(
          lookedUp.then(() => submitCloudRun({ ...submission, timeoutMs: RETRY_SUBMIT_TIMEOUT_MS })).then(
            (run) => follow(run.id, RETRY_POLL_MAX_WAIT_MS - (isUnknown ? RETRY_DNS_TIMEOUT_MS : 0)),
            (reason) => reply(target, buildErrorResponse(url, reason)),
          ),
        );
        return c.json({
          response_type: 'ephemeral',
          text: `🔍 The visual check for \`${escapeSlackCodeSpan(url)}\` takes a moment to start. I'll post here how it goes, so there is no need to send the command again.`,
        });
      }
    }

    return c.json(ack);
  });

  // ----- Event-driven run completion callback ---------------------------------
  app.post('/slack/runs/:runId/complete', async (c) => {
    const env = c.env ?? {};
    if (!env.FRONTGUARD_CALLBACK_SECRET) {
      return c.json({ error: 'Callback secret not configured' }, 500);
    }
    const auth = c.req.header('authorization') ?? '';
    const presented = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (!presented || !timingSafeEqual(presented, env.FRONTGUARD_CALLBACK_SECRET)) {
      return c.json({ error: 'Unauthorized' }, 401);
    }
    const raw = await readBodyWithLimit(c.req.raw, MAX_BODY_BYTES);
    if (raw === null) return c.json({ error: 'Payload too large' }, 413);

    const runId = c.req.param('runId');
    if (!runId || !env.SLACK_TEAMS) {
      return c.json({ error: 'Run state store not configured' }, 400);
    }
    const storedRaw = await env.SLACK_TEAMS.get(`run:${runId}`);
    if (!storedRaw) {
      return c.json({ error: 'Unknown or expired run' }, 404);
    }

    let stored: { url: string; responseUrl?: string; channelId?: string; teamId?: string };
    let runBody: CloudRunStatus;
    try {
      stored = JSON.parse(storedRaw) as typeof stored;
      runBody = JSON.parse(raw) as CloudRunStatus;
    } catch {
      return c.json({ error: 'Invalid JSON' }, 400);
    }

    const followUp = buildFollowUpResponse({ ...runBody, id: runId }, stored.url, env.FRONTGUARD_API_URL);
    await reply({ ...stored, botToken: await resolveBotToken(env, stored.teamId) }, followUp);
    // It is delivered, whatever happens now. The entry also expires by itself.
    await env.SLACK_TEAMS.delete?.(`run:${runId}`).catch((err: unknown) => {
      console.error(`[slack-app] The callback of run ${runId} was not removed`, err);
    });
    return c.json({ delivered: true });
  });

  // ----- OAuth install --------------------------------------------------------
  app.get(OAUTH_PATH, async (c) => {
    const env = c.env ?? {};
    if (!env.SLACK_CLIENT_ID || !env.SLACK_CLIENT_SECRET || !env.SLACK_REDIRECT_URI) {
      return answerInstall(
        c,
        500,
        { error: 'OAuth not configured' },
        'Slack is not set up here',
        'Whoever runs this server has to set SLACK_CLIENT_ID, SLACK_CLIENT_SECRET and SLACK_REDIRECT_URI.',
      );
    }

    // Handle Slack OAuth error callbacks (e.g. `?error=access_denied`) cleanly
    // instead of looping back to Slack's authorize URL.
    const oauthError = c.req.query('error');
    if (oauthError) {
      deleteCookie(c, STATE_COOKIE, { path: '/' });
      return answerInstall(
        c,
        400,
        { ok: false, error: `Slack OAuth authorization cancelled or failed: ${oauthError}` },
        'Frontguard was not added to Slack',
        oauthError === 'access_denied' ? 'The installation was cancelled in Slack.' : `Slack answered: ${oauthError}.`,
        RETRY,
      );
    }

    const config: SlackOAuthConfig = {
      clientId: env.SLACK_CLIENT_ID,
      clientSecret: env.SLACK_CLIENT_SECRET,
      redirectUri: env.SLACK_REDIRECT_URI,
      scopes: (env.SLACK_SCOPES ?? DEFAULT_SCOPES).split(','),
    };

    const code = c.req.query('code');
    if (!code) {
      // A random state mitigates CSRF. Persist it in an httpOnly cookie and
      // require a constant-time match on the callback to reject forged/replayed installs.
      const state = crypto.randomUUID();
      setCookie(c, STATE_COOKIE, state, {
        httpOnly: true,
        sameSite: 'Lax',
        path: '/',
        maxAge: 600,
        secure: oauthCookieSecure(c),
      });
      return c.redirect(buildSlackAuthorizeUrl(config, state));
    }

    // CSRF: constant-time compare returned state against cookie.
    const returnedState = c.req.query('state');
    const expectedState = getCookie(c, STATE_COOKIE);
    deleteCookie(c, STATE_COOKIE, { path: '/' });
    if (!expectedState || !returnedState || !timingSafeEqual(returnedState, expectedState)) {
      return answerInstall(
        c,
        403,
        { error: 'Invalid OAuth state' },
        'Frontguard was not added to Slack',
        'The installation took too long or was started in another browser. Please try again.',
        RETRY,
      );
    }

    try {
      const install = await exchangeSlackCode(config, code);

      // Persist the install (bot token, scope, team) to KV keyed by team id.
      // The token is never echoed in the response or logged.
      if (env.SLACK_TEAMS && install.teamId) {
        await putTeamInstall(env.SLACK_TEAMS, {
          teamId: install.teamId,
          teamName: install.teamName,
          accessToken: install.accessToken,
          botUserId: install.botUserId,
          scope: install.scope,
          installedAt: new Date().toISOString(),
        });
      }

      const persisted = Boolean(env.SLACK_TEAMS && install.teamId);
      const workspace = install.teamName || 'your workspace';
      let title = `Frontguard is in ${workspace}`;
      let message = 'Go back to Slack and type /frontguard help to see what it can do.';
      if (!persisted) {
        title = 'The installation was not saved';
        message = 'This server has no KV namespace SLACK_TEAMS. Tell whoever runs it, then add Frontguard again.';
      } else {
        const missing = await missingForRuns(env, install.teamId!);
        if (missing) {
          title = `Added to ${workspace}, but it cannot check pages yet`;
          message = `Whoever runs this server has to add ${missing}.`;
        }
      }
      return answerInstall(
        c,
        200,
        { ok: true, team: install.teamId, teamName: install.teamName, persisted },
        title,
        message,
      );
    } catch (err) {
      return answerInstall(
        c,
        400,
        { error: err instanceof Error ? err.message : 'OAuth exchange failed' },
        'Frontguard was not added to Slack',
        'Slack did not confirm the installation. Please try again.',
        RETRY,
      );
    }
  });

  return app;
}
