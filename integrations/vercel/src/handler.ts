/**
 * Vercel integration HTTP handler.
 *
 * A small Hono app exposing:
 * - `POST /api/webhook`  — receives Vercel deployment events.
 * - `GET  /api/install`  — starts an install, and is where Vercel returns to.
 * - `POST /api/install`  — finishes an install that somebody confirmed.
 * - `GET  /health`       — health check.
 *
 * Deployed as a Cloudflare Worker, see wrangler.toml.
 *
 * @module handler
 */

import { Hono, type Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { bodyLimit } from 'hono/body-limit';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import {
  verifyVercelSignature,
  timingSafeEqual,
  isFreshWebhookTimestamp,
  decideFromWebhook,
  triggerRun,
  isAllowedPreviewUrl,
  RunRefusedError,
  WEBHOOK_RETRY_WINDOW_MS,
  WEBHOOK_TIMESTAMP_TOLERANCE_MS,
  type VercelWebhookPayload,
} from './webhook.js';
import { frontguardProject, resolveCredential, UNREADABLE, type Credential } from './credentials.js';
import {
  buildInstallUrl,
  exchangeCodeForToken,
  safeNextRedirect,
  type VercelOAuthConfig,
} from './install.js';
import { actionLink, escapeHtml, noticePage, wantsHtml, type Notice } from '@frontguard/cloud-api/message-page';

/**
 * Minimal KV namespace binding (Workers KV / compatible). Declared locally so
 * the integration does not depend on `@cloudflare/workers-types`.
 */
export interface KVNamespace {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete?(key: string): Promise<void>;
}

async function deleteKvKey(kv: KVNamespace, key: string): Promise<void> {
  if (typeof kv.delete === 'function') {
    await kv.delete(key);
  } else {
    await kv.put(key, '');
  }
}

/** Deletes what is stored for a team or user, unless it belongs to another installation of theirs. */
async function deleteOwnerRecord(kv: KVNamespace, key: string, removedId: string | undefined): Promise<void> {
  const stored = await kv.get(key);
  if (!stored) return;
  let current: string | undefined;
  try {
    current = (JSON.parse(stored) as { configurationId?: string } | null)?.configurationId;
  } catch {
    /* A record that cannot be read is of no use. */
  }
  if (!current || !removedId || current === removedId) await deleteKvKey(kv, key);
}

/** TTL (seconds) for recorded webhook delivery ids used for idempotency. */
const DELIVERY_ID_TTL_SECONDS = 60 * 60 * 48; // longer than WEBHOOK_RETRY_WINDOW_MS
/** Short-lived cookie holding the OAuth `state` for CSRF protection. */
const STATE_COOKIE = 'fg_vercel_oauth_state';
/** Holds the token of the confirmation form. The prefix keeps other subdomains from setting it. */
const CONFIRM_COOKIE = '__Host-fg_vercel_install';
const COOKIE = { httpOnly: true, secure: true, sameSite: 'Lax', path: '/', maxAge: 600 } as const;
const INSTALL_PATH = '/api/install';
const MAX_WEBHOOK_BODY_BYTES = 1_048_576; // 1 MiB
const MAX_INSTALL_FORM_BYTES = 16 * 1024;
const INSTALL_CALLBACK_TIMEOUT_MS = 15_000;

/** Key used in KV to mark a Vercel project as authorized for custom-domain previews. */
function projectAuthorizationKey(projectId: string): string {
  return `project:${projectId}`;
}

export interface HandlerEnv {
  /** Vercel integration client secret (for signature verification + OAuth). */
  VERCEL_CLIENT_SECRET?: string;
  /** Vercel integration client id (for OAuth install flow). */
  VERCEL_CLIENT_ID?: string;
  /** Public HTTPS URL Vercel redirects back to (the /api/install endpoint). Required for OAuth. */
  VERCEL_REDIRECT_URI?: string;
  /** Name of the integration in its Vercel address. Needed only to start an install from here. */
  VERCEL_INTEGRATION_SLUG?: string;
  /** Frontguard Cloud API base URL. */
  FRONTGUARD_API_URL?: string;
  /** API key of a deployment for one owner, `FRONTGUARD_SINGLE_TENANT_VERCEL_ID`. */
  FRONTGUARD_API_KEY?: string;
  /** Vercel team, user or configuration id that may use `FRONTGUARD_API_KEY`. */
  FRONTGUARD_SINGLE_TENANT_VERCEL_ID?: string;
  /** Optional Frontguard team that runs with `FRONTGUARD_API_KEY` are billed to. */
  FRONTGUARD_TEAM_ID?: string;
  /** Frontguard project whose baselines runs with that key are compared with. */
  FRONTGUARD_PROJECT_ID?: string;
  /** JSON: `{ "<Vercel id>": "<apiKey>" }` or `{ "...": { "apiKey": "...", "teamId": "..." } }`. */
  FRONTGUARD_INSTALLATION_KEYS?: string;
  /** Shared secret required by Cloud API `POST /v1/integrations/vercel/install`. */
  VERCEL_INTEGRATION_SECRET?: string;
  /**
   * Comma-separated routes to test on each preview deployment. Defaults to `/` on the API side.
   */
  FRONTGUARD_ROUTES?: string;
  /**
   * Optional KV binding for durable storage of installed integrations (keyed by
   * configurationId), API keys and webhook idempotency records. When absent, persistence
   * and dedup gracefully no-op (e.g. in tests).
   */
  KV?: KVNamespace;
}

/** Parses a comma-separated routes env var into a route list. */
export function parseRoutesEnv(value?: string): string[] | undefined {
  if (!value) return undefined;
  const routes = value
    .split(',')
    .map((r) => r.trim())
    .filter((r) => r.length > 0);
  return routes.length > 0 ? routes : undefined;
}

function isValidHttpsUri(value: string | undefined): value is string {
  if (!value) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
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
 * Tells the Cloud API about an installation, so that it appears in the activity
 * of its Frontguard team. Returns what went wrong, if anything: the installation
 * itself does not depend on it.
 */
async function registerInstallation(
  env: HandlerEnv,
  credential: Credential,
  body: Record<string, unknown>,
): Promise<string | null> {
  try {
    const res = await fetch(`${env.FRONTGUARD_API_URL!.replace(/\/+$/, '')}/v1/integrations/vercel/install`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${credential.apiKey}`,
        ...(env.VERCEL_INTEGRATION_SECRET ? { 'X-Vercel-Integration-Secret': env.VERCEL_INTEGRATION_SECRET } : {}),
      },
      body: JSON.stringify(credential.teamId ? { ...body, teamId: credential.teamId } : body),
      signal: AbortSignal.timeout(INSTALL_CALLBACK_TIMEOUT_MS),
    });
    if (res.ok) return null;
    const { error } = (await res.json().catch(() => ({}))) as { error?: string };
    return `HTTP ${res.status}${error ? ` ${error}` : ''}`;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

type InstallContext = Context<{ Bindings: HandlerEnv }>;

const RETRY = 'Go back to Vercel and add the integration again.';

/** Answers a person with a page, and everything else with JSON. */
function answer(c: InstallContext, status: ContentfulStatusCode, body: Record<string, unknown>, notice: Notice): Response {
  return wantsHtml(c) ? noticePage(c, notice, status) : c.json(body, status);
}

/** The settings of the OAuth flow, or the answer that they are missing. */
function oauthConfig(c: InstallContext): VercelOAuthConfig | Response {
  const { VERCEL_CLIENT_ID: clientId, VERCEL_CLIENT_SECRET: clientSecret, VERCEL_REDIRECT_URI: redirectUri } = c.env ?? {};
  if (clientId && clientSecret && isValidHttpsUri(redirectUri)) return { clientId, clientSecret, redirectUri };
  return notConfigured(c, 'VERCEL_CLIENT_ID / VERCEL_CLIENT_SECRET / https VERCEL_REDIRECT_URI');
}

const notConfigured = (c: InstallContext, settings: string): Response =>
  answer(
    c,
    500,
    { error: `Vercel OAuth not configured (${settings})` },
    { title: 'Vercel is not set up here', message: `Whoever runs this server has to set ${settings}.` },
  );

const refused = (c: InstallContext): Response =>
  answer(
    c,
    403,
    { error: 'Invalid OAuth state' },
    { title: 'This link is no longer valid', message: `Start again. ${RETRY}` },
  );

/**
 * Asks whether to finish an install. Installs from the marketplace and the deploy button bring no
 * `state`, so nothing else shows that this person started one, and not somebody who sent them a link.
 */
function confirmPage(c: InstallContext, code: string, next: string): Response {
  const token = crypto.randomUUID();
  setCookie(c, CONFIRM_COOKIE, token, COOKIE);
  const field = (name: string, value: string) => `<input type="hidden" name="${name}" value="${escapeHtml(value)}"/>`;
  return noticePage(c, {
    title: 'Connect Vercel to Frontguard?',
    message: 'Go on only if you just added Frontguard in Vercel. Otherwise close this page, and nothing is connected.',
    action: `<form method="post" action="${INSTALL_PATH}">${field('token', token)}${field('code', code)}${field('next', next)}<button class="btn primary" type="submit">Connect Vercel</button></form>`,
    // A browser applies this to the redirect after the form too.
    formAction: "'self' https://vercel.com https://*.vercel.com",
  });
}

/** Exchanges the code, stores the installation under the ids Vercel answers with, and goes on to `next`. */
async function finishInstall(c: InstallContext, config: VercelOAuthConfig, code: string, next?: string): Promise<Response> {
  let integration;
  try {
    integration = await exchangeCodeForToken(config, code);
  } catch (err) {
    // Never log/return the secret or raw token — only the failure reason.
    return answer(
      c,
      502,
      { error: err instanceof Error ? err.message : 'Token exchange failed' },
      { title: 'Vercel is not connected', message: `Vercel did not confirm the installation. ${RETRY}` },
    );
  }

  // Derive configurationId strictly from Vercel's token exchange response
  // (`installation_id`), NEVER from the untrusted query string.
  const configurationId = integration.installationId;

  // The access token is not kept: nothing uses it after this.
  const installedAt = new Date().toISOString();
  if (c.env?.KV && configurationId) {
    await c.env.KV.put(
      `integration:${configurationId}`,
      JSON.stringify({
        teamId: integration.teamId,
        userId: integration.userId,
        configurationId,
        installedAt,
      }),
    );
    // Also key by the Vercel team (or the user for a personal account) so webhooks
    // can resolve an installation in O(1). The user of a team's installation may have
    // one of their own, which this must not replace.
    const owner = integration.teamId ? `team:${integration.teamId}` : integration.userId && `user:${integration.userId}`;
    if (owner) await c.env.KV.put(owner, JSON.stringify({ configurationId, installedAt }));
  }

  let problem: { title: string; message: string } | null = null;
  const untested = (message: string) => ({ title: 'Connected, but previews are not tested yet', message });
  const credential = await resolveCredential(c.env, {
    configurationId,
    teamId: integration.teamId,
    userId: integration.userId,
  });
  if (!credential) {
    const owner = integration.teamId ?? integration.userId ?? configurationId;
    problem = untested(
      `No Frontguard API key is configured for this installation yet. Whoever runs this server has to add a Frontguard API key${owner ? ` for ${owner}` : ''}.`,
    );
  } else if (credential === UNREADABLE) {
    problem = untested('The stored API key of this installation cannot be read. Whoever runs this server has to save it again.');
  } else if (!c.env.FRONTGUARD_API_URL) {
    problem = untested('Whoever runs this server has to set FRONTGUARD_API_URL.');
  } else {
    const error = await registerInstallation(c.env, credential, {
      configurationId,
      vercelTeamId: integration.teamId,
      vercelUserId: integration.userId,
      installationType: integration.installationType,
    });
    if (error) {
      problem = {
        title: 'Connected, but not shown in Frontguard',
        message: `The Frontguard Cloud API did not register the installation: ${error}. Tell whoever runs this server.`,
      };
    }
  }
  if (problem) console.error(`[vercel] Installation ${configurationId}: ${problem.message}`);

  // If Vercel provided a `next` URL, complete the install by redirecting —
  // but only to a validated, same-origin/allowlisted target (no open redirect).
  // A person reads first what is still missing: nothing else would tell them.
  const onwards = next ? safeNextRedirect(next) : undefined;
  if (onwards && !(problem && wantsHtml(c))) return c.redirect(onwards);

  return answer(
    c,
    200,
    {
      installed: true,
      installationType: integration.installationType,
      configurationId,
      message: 'Frontguard for Vercel installed.',
      ...(problem ? { warning: problem.message } : {}),
    },
    {
      title: problem?.title ?? 'Frontguard is connected to Vercel',
      message: problem?.message ?? 'Your next preview deployments are tested. You can close this page.',
      // Without an address that is allowed there is no page of Vercel to go on to.
      action: onwards && onwards !== '/' ? actionLink(onwards, 'Continue to Vercel') : undefined,
    },
  );
}

export function createVercelApp() {
  const app = new Hono<{ Bindings: HandlerEnv }>();

  app.get('/health', (c) => c.json({ status: 'ok', integration: 'vercel' }));

  // GET /api/install — starts an install, or takes over when Vercel returns with a `code`.
  app.get(INSTALL_PATH, async (c) => {
    const config = oauthConfig(c);
    if (config instanceof Response) return config;

    const oauthError = c.req.query('error');
    if (oauthError) {
      deleteCookie(c, STATE_COOKIE, { path: '/' });
      return answer(
        c,
        400,
        { installed: false, error: `Vercel OAuth authorization error: ${oauthError}` },
        {
          title: 'Vercel is not connected',
          message: `${oauthError === 'access_denied' ? 'The installation was cancelled.' : `Vercel answered: ${oauthError}.`} ${RETRY}`,
        },
      );
    }

    const code = c.req.query('code');
    if (!code) {
      const slug = c.env.VERCEL_INTEGRATION_SLUG;
      if (!slug) return notConfigured(c, 'VERCEL_INTEGRATION_SLUG');
      const state = crypto.randomUUID();
      setCookie(c, STATE_COOKIE, state, COOKIE);
      return c.redirect(buildInstallUrl(slug, state));
    }

    const next = c.req.query('next');
    const returnedState = c.req.query('state');
    if (!returnedState && wantsHtml(c)) return confirmPage(c, code, next ?? '');

    const expectedState = getCookie(c, STATE_COOKIE);
    deleteCookie(c, STATE_COOKIE, { path: '/' });
    if (!expectedState || !returnedState || !timingSafeEqual(returnedState, expectedState)) return refused(c);
    return finishInstall(c, config, code, next);
  });

  // POST /api/install — the form of the confirmation page.
  app.post(INSTALL_PATH, bodyLimit({ maxSize: MAX_INSTALL_FORM_BYTES }), async (c) => {
    const config = oauthConfig(c);
    if (config instanceof Response) return config;
    const { token, code, next } = await c.req.parseBody();
    const expected = getCookie(c, CONFIRM_COOKIE);
    if (!expected || typeof token !== 'string' || !timingSafeEqual(token, expected) || typeof code !== 'string' || !code) {
      return refused(c);
    }
    deleteCookie(c, CONFIRM_COOKIE, { path: '/', secure: true });
    return finishInstall(c, config, code, typeof next === 'string' ? next : undefined);
  });

  app.post('/api/webhook', async (c) => {
    const secret = c.env?.VERCEL_CLIENT_SECRET;
    const apiUrl = c.env?.FRONTGUARD_API_URL;

    // Fail CLOSED: refuse to process unverified webhooks.
    if (!secret) {
      return c.json({ error: 'Webhook secret not configured' }, 500);
    }

    const raw = await readBodyWithLimit(c.req.raw, MAX_WEBHOOK_BODY_BYTES);
    if (raw === null) {
      return c.json({ error: 'Payload too large' }, 413);
    }

    const signature = c.req.header('x-vercel-signature') ?? null;
    const valid = await verifyVercelSignature(raw, signature, secret);
    if (!valid) return c.json({ error: 'Invalid signature' }, 401);

    let payload: VercelWebhookPayload;
    try {
      payload = JSON.parse(raw) as VercelWebhookPayload;
    } catch {
      return c.json({ error: 'Invalid JSON' }, 400);
    }

    // Replay guard on Vercel's signed `createdAt` timestamp (or `x-vercel-timestamp`
    // header). With KV, the delivery ledger below stops replays, so retries may be late.
    const timestamp = payload.createdAt ?? c.req.header('x-vercel-timestamp');
    const ledger = Boolean(c.env?.KV && payload.id);
    const tolerance = ledger ? WEBHOOK_RETRY_WINDOW_MS : WEBHOOK_TIMESTAMP_TOLERANCE_MS;
    if (!isFreshWebhookTimestamp(timestamp, Date.now(), tolerance)) {
      return c.json({ error: 'Stale or missing webhook timestamp' }, 401);
    }

    // Idempotency check (read-only here — write ONLY after side effects succeed
    // so transient 502 retries are never dropped).
    const deliveryId = payload.id;
    if (deliveryId && c.env?.KV) {
      const seen = await c.env.KV.get(`delivery:${deliveryId}`);
      if (seen) {
        return c.json({ triggered: false, reason: 'Duplicate delivery (already processed)' });
      }
    }

    // Handle integration uninstallation / revocation events by purging KV records.
    if (
      payload.type === 'integration-configuration.removed' ||
      payload.type === 'integration-configuration-removed'
    ) {
      const configId =
        payload.payload?.configuration?.id ??
        payload.payload?.configurationId ??
        payload.configurationId ??
        undefined;
      let teamId = payload.payload?.team?.id ?? payload.payload?.teamId ?? undefined;
      let userId = payload.payload?.user?.id ?? undefined;
      if (c.env?.KV) {
        if (configId) {
          const existing = await c.env.KV.get(`integration:${configId}`);
          if (existing) {
            try {
              const parsed = JSON.parse(existing) as { teamId?: string; userId?: string };
              teamId = teamId ?? parsed.teamId;
              userId = userId ?? parsed.userId;
            } catch {
              /* ignore */
            }
          }
        }
        if (teamId) await deleteOwnerRecord(c.env.KV, `team:${teamId}`, configId);
        if (userId) await deleteOwnerRecord(c.env.KV, `user:${userId}`, configId);
        const projectIds = new Set<string>();
        if (payload.payload?.project?.id) projectIds.add(payload.payload.project.id);
        for (const p of payload.payload?.projects ?? []) {
          projectIds.add(typeof p === 'string' ? p : p.id);
        }
        for (const p of payload.payload?.configuration?.projects ?? []) {
          projectIds.add(typeof p === 'string' ? p : p.id);
        }
        for (const pid of projectIds) {
          if (pid) await deleteKvKey(c.env.KV, projectAuthorizationKey(pid));
        }
        // Last, because it says whose records these are, should Vercel have to send the event again.
        if (configId) await deleteKvKey(c.env.KV, `integration:${configId}`);
        if (deliveryId) {
          await c.env.KV.put(`delivery:${deliveryId}`, '1', {
            expirationTtl: DELIVERY_ID_TTL_SECONDS,
          });
        }
      }
      return c.json({
        triggered: false,
        removed: true,
        configurationId: configId ?? null,
        reason: 'Integration configuration removed',
      });
    }

    const decision = decideFromWebhook(payload);
    if (!decision.trigger || !decision.previewUrl) {
      return c.json({ triggered: false, reason: decision.reason });
    }

    // Project authorization for custom-domain previews.
    let authorizedProject = false;
    if (c.env?.KV) {
      const projectId = decision.projectId;
      const teamId = decision.teamId;
      const configurationId = decision.configurationId;
      // In a team, the user is only whoever deployed. Their own installation does not count.
      const userId = teamId ? undefined : decision.userId;
      if (!authorizedProject && teamId) {
        const installed = await c.env.KV.get(`team:${teamId}`);
        if (installed) authorizedProject = true;
      }
      if (!authorizedProject && configurationId) {
        const installed = await c.env.KV.get(`integration:${configurationId}`);
        if (installed) authorizedProject = true;
      }
      if (!authorizedProject && userId) {
        const installed = await c.env.KV.get(`user:${userId}`);
        if (installed) authorizedProject = true;
      }
      if (!authorizedProject && projectId) {
        const seen = await c.env.KV.get(projectAuthorizationKey(projectId));
        if (seen) {
          try {
            const parsed = JSON.parse(seen) as {
              teamId?: string | null;
              configurationId?: string | null;
              userId?: string | null;
            };
            if (parsed && typeof parsed === 'object') {
              if (parsed.teamId && (await c.env.KV.get(`team:${parsed.teamId}`))) {
                authorizedProject = true;
              } else if (
                parsed.configurationId &&
                (await c.env.KV.get(`integration:${parsed.configurationId}`))
              ) {
                authorizedProject = true;
              } else if (parsed.userId && (await c.env.KV.get(`user:${parsed.userId}`))) {
                authorizedProject = true;
              }
            }
          } catch {
            // Fail closed on corrupt KV JSON.
            authorizedProject = false;
          }
        }
      }
      // Lazy first-time registration: signature is verified, so we know the
      // event came from Vercel for our integration. Record the project so
      // subsequent lookups are O(1).
      if (authorizedProject && projectId) {
        await c.env.KV.put(
          projectAuthorizationKey(projectId),
          JSON.stringify({
            teamId: teamId ?? null,
            configurationId: configurationId ?? null,
            userId: userId ?? null,
            firstSeenAt: new Date().toISOString(),
          }),
        );
      }
    }

    // SSRF guard. Custom hosts (e.g. `preview.acme.com`) are accepted only when
    // the project is authorized (KV install record present); `*.vercel.app` is
    // always allowed. Private/loopback/link-local hosts are always rejected.
    if (!isAllowedPreviewUrl(decision.previewUrl, { authorizedProject })) {
      return c.json({ triggered: false, error: 'Preview URL not allowed' }, 400);
    }

    if (!apiUrl) {
      return c.json({ triggered: false, reason: 'Frontguard API not configured (FRONTGUARD_API_URL)' }, 200);
    }
    const credential = await resolveCredential(c.env, decision);
    if (!credential) {
      return c.json({ triggered: false, reason: 'No Frontguard API key is configured for this installation' }, 200);
    }
    if (credential === UNREADABLE) {
      return c.json({ triggered: false, reason: 'The stored API key of this installation cannot be read. Save it again.' }, 200);
    }

    try {
      const run = await triggerRun({
        apiBaseUrl: apiUrl,
        apiKey: credential.apiKey,
        frontguardTeamId: credential.teamId,
        frontguardProjectId: frontguardProject(credential, decision.projectId),
        idempotencyKey: decision.deploymentId ? `vercel-${decision.deploymentId}` : undefined,
        previewUrl: decision.previewUrl,
        routes: parseRoutesEnv(c.env?.FRONTGUARD_ROUTES),
        git: decision.git,
      });
      if (deliveryId && c.env?.KV) {
        await c.env.KV.put(`delivery:${deliveryId}`, '1', {
          expirationTtl: DELIVERY_ID_TTL_SECONDS,
        });
      }
      return c.json({ triggered: true, runId: run.id, previewUrl: decision.previewUrl });
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      const todo = err instanceof RunRefusedError && err.todo ? ` ${err.todo}` : '';
      console.error(`[vercel] No run for ${decision.previewUrl}: ${error}${todo}`);
      // Vercel repeats a delivery that was not answered with 2xx. Only do that when it can help.
      return c.json({ triggered: false, error }, err instanceof RunRefusedError ? 200 : 502);
    }
  });

  return app;
}

export default createVercelApp();
