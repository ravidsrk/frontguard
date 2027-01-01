/**
 * Dashboard routes (Task 6.3).
 *
 * Two surfaces share the same renderer:
 *
 * - {@link dashboardRoutes} — read-only HTML, mounted at `/v1/dashboard` behind
 *   the API-key guard (back-compat).
 * - {@link sessionDashboardRoutes} — the browser dashboard, mounted at
 *   `/dashboard` (NOT behind the `/v1` guard). Authenticates via the signed
 *   `fg_session` cookie and provides interactive CRUD, a screenshot comparison
 *   view, per-monitor run timelines, and alert configuration.
 *
 * @module routes/dashboard
 */

import { Hono, type Context } from 'hono';
import { getCookie } from 'hono/cookie';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import type { Bindings } from '../db/factory.js';
import { getStore } from '../db/factory.js';
import type { ScreenshotRecord, Store } from '../db/store.js';
import { isOfThisAddress, type Monitor } from '../db/monitors.js';
import type { IgnoreMask } from '../db/masks.js';
import { can } from '../db/teams.js';
import { listPages, namePages, pagePath, runIdentity } from '../run-identity.js';
import { isNewPage } from '../outcome.js';
import { isolate } from '../page-text.js';
import { pageName } from '../page-spelling.js';
import { masksOfPages } from '../run-pipeline.js';
import type { Run } from '../types.js';
import {
  countWaiting,
  renderApiKeys,
  renderConfirmDelete,
  renderDashboard,
  renderInvitation,
  renderLogin,
  renderMessage,
  withArticle,
  renderMonitorDetail,
  HISTORY_PAGE,
  renderMonitorHistory,
  renderScreenshotComparison,
  renderDiffViewer,
  renderMasksSettings,
  renderRunAttachments,
  relativeTime,
  type FormProblem,
  type SpendCap,
  type HistoryFilters,
} from '../dashboard/render.js';
import { flakeScore } from '../dashboard/flake.js';
import {
  CSRF_FIELD,
  CSRF_HEADER,
  SESSION_COOKIE,
  createCsrfToken,
  sessionSecret,
  verifyCsrfToken,
  verifySessionCookie,
} from '../auth/session.js';
import { issueApiKey, keyId, MAX_KEYS_PER_USER } from '../auth/keys.js';
import {
  canUserApproveProject,
  canUserApproveRun,
  canUserMutateRun,
  isRunAccessibleByUser,
} from '../auth/run-access.js';
import { getScreenshotStore, type R2Bucket } from '../storage/screenshots.js';
import { ARCHIVO_WOFF2 } from '../dashboard/font.js';
import { checkLimit, getPlan, hasFeature } from '../billing/plans.js';
import { usageOfPlan, whoCanMonitor } from '../billing/usage.js';
import {
  SafeRenderTargetError,
  assertSafeRenderTarget,
  assertSafeSlackWebhookUrl,
  isSafeRelativeRoutePath,
  pathTooLong,
  shownPath,
} from '../security/render-target.js';
import {
  MAX_ALERT_EMAILS,
  MAX_ATTACHMENTS_PER_RUN,
  MAX_ATTACHMENT_BYTES,
  MAX_FAN_OUT,
  MAX_MASKS_PER_USER,
  MAX_MONITORS_PER_USER,
  MAX_ROUTES,
  MIN_MONITOR_INTERVAL_MINUTES,
} from '../limits.js';
import { jsonFields } from '../json-body.js';
import { assertSeparateBaselines, distinct } from '../page-selection.js';
import { wantsHtml } from '../message-page.js';
import { apiRateLimiter, clientIpFromHeaders, enforceRateLimit, imageRateLimiter } from '../rate-limit.js';
import { answerByShot, answerTo, nextToAnswer, readAnswers, type PageAnswers } from '../page-answers.js';
import { askedAbout, pictureOf, picturesOfRun, type PagePictures } from '../run-pictures.js';
import { acceptDifferences, approveRun, EARLIER_ADDRESS, NOT_FINISHED, NOT_IN_HISTORY, rejectDifference, rejectedByOthers, rejectRun, whyNoAnswerCounts } from '../approve-run.js';
import type { PromotionGateResult } from '../review-policy.js';
import { inBatches } from '../batches.js';
import { hasFixedBaseline } from '../monitor-baselines.js';
import type { MonitorPage } from '../monitor-screenshots.js';
import { OUTCOMES_THAT_COUNT, type Outcomes } from '../monitor-state.js';
import { findRunToSave, listPagesNotCompared, pagesAwaitingYes, whyNoMonitoring, whyNotChecked } from '../scheduler.js';
import { endIncidentsAfterToggle } from '../alerts/index.js';
import { deleteMonitorAndRuns } from '../monitor-cleanup.js';
import { REPORT_CSP, withRunPage } from '../report-html.js';
import { acceptInvitation, findInvitation } from '../teams/accept-invitation.js';

type Variables = { store: Store; userId: string };

const emailValidator = z.email();

function generateCspNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function buildDashboardCsp(cspNonce?: string): string {
  const scriptSrc = cspNonce ? `'nonce-${cspNonce}'` : "'none'";
  return [
    "default-src 'self'",
    `script-src ${scriptSrc}`,
    "style-src 'unsafe-inline'",
    "font-src 'self'",
    "img-src 'self' data:",
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "object-src 'none'",
  ].join('; ');
}

function renderHtmlWithCsp(
  c: Context,
  html: string,
  status: ContentfulStatusCode = 200,
  cspNonce?: string,
): Response {
  // The Back button must not show a page from before an answer. A browser that keeps the page itself loads it again
  // when something was sent since. A page that answers a form stays as it is: loading it would send the form once more.
  const isOpened = c.req.method === 'GET';
  if (isOpened) c.header('Cache-Control', 'no-store');
  const nonce = cspNonce ?? (/<nav |<form [^>]*method="post"/.test(html) ? generateCspNonce() : undefined);
  // A double click sends a form once. Another form, or other values in it, is another request. After ten seconds
  // without an answer, somebody can try again. Until then the button looks busy.
  const once = nonce
    ? `<script nonce="${nonce}">(function(){ var sent = {}; function busy(b, on){ if (b && on) b.setAttribute('aria-busy', 'true'); else if (b) b.removeAttribute('aria-busy'); } addEventListener('submit', function(e){ if (e.defaultPrevented) return; var what = [e.submitter && e.submitter.getAttribute('formaction') || e.target.action, new URLSearchParams(new FormData(e.target))].join(' '); if (Date.now() - (sent[what] || 0) < 10000) return e.preventDefault(); sent[what] = Date.now(); var b = e.submitter || e.target.querySelector('button:not([type=button])'); busy(b, true); setTimeout(busy, 10000, b, false); }); addEventListener('pageshow', function(){ sent = {}; document.querySelectorAll('button[aria-busy]').forEach(function(b){ busy(b, false); }); }); })();</script>`
    : '';
  const again = nonce && isOpened
    ? `<script nonce="${nonce}">(function(){ var shown = Date.now(); addEventListener('submit', function(){ try { sessionStorage.setItem('fg-sent', Date.now()); } catch (e) {} }, true); addEventListener('pageshow', function(e){ var sent = 0; try { sent = Number(sessionStorage.getItem('fg-sent')); } catch (e) {} if (e.persisted && sent >= shown) location.reload(); }); })();</script>`
    : '';
  c.header('Content-Security-Policy', buildDashboardCsp(nonce));
  return c.html(nonce ? html.replace(/<\/body>(?![\s\S]*<\/body>)/, `${once}${again}</body>`) : html, status);
}

/** Answers a refused request: with a page for a person, with JSON for everything else. */
async function refuse(
  c: Context,
  status: ContentfulStatusCode,
  body: { error: string } & Record<string, unknown>,
  page?: () => Response | Promise<Response>,
): Promise<Response> {
  if (!wantsHtml(c)) return c.json(body, status);
  return page ? page() : renderHtmlWithCsp(c, renderMessage('That did not work', body.error), status);
}

const ONLY_LOOK = 'Your role in this team can only look';

const notFound = (c: Context, what: string): Response =>
  renderHtmlWithCsp(
    c,
    renderMessage(`${what} not found`, 'It may have been deleted, or this account may not have access to it.'),
    404,
  );

/** The sign-in page, which leads back to the page that was asked for. */
const loginPage = (c: Context): Response => renderHtmlWithCsp(c, renderLogin(c.req.path, c.req.query('billing')));

/** Files are opened by people too, not only by the pages that show them. */
const missing = (c: Context, what: string) => refuse(c, 404, { error: `${what} not found` }, () => notFound(c, what));
const signInFirst = (c: Context) =>
  refuse(c, 401, { error: 'Unauthorized' }, () => renderHtmlWithCsp(c, renderLogin(c.req.path), 401));

/** The text fields of a form, to fill them in again. */
function typedValues(form: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(form).filter((entry): entry is [string, string] => entry[0] !== CSRF_FIELD && typeof entry[1] === 'string'),
  );
}

/** Removes what would break a file name in a header or in R2, and cuts it to 200 characters. */
function sanitizeDownloadFilename(raw: string): string {
  const clean = raw.replace(/[\x00-\x1f\x7f]/g, '').replace(/["\\/]/g, '_').trim();
  // By character, because half an emoji cannot be encoded.
  return [...clean].slice(0, 200).join('').replace(/\p{Surrogate}/gu, '_') || 'attachment';
}

/**
 * Content-Disposition for a download. Headers hold only Latin-1, so other names go into
 * `filename*` (RFC 5987), next to a plain one for clients that do not know it.
 */
function attachmentDisposition(raw: string): string {
  const name = sanitizeDownloadFilename(raw);
  const plain = name.replace(/[^\x20-\x7e]/gu, '_');
  if (plain === name) return `attachment; filename="${name}"`;
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${plain}"; filename*=UTF-8''${encoded}`;
}

/** Downgrades active web document MIME types to `application/octet-stream` on download. */
function safeDownloadContentType(raw: string | undefined): string {
  if (!raw) return 'application/octet-stream';
  const lower = raw.toLowerCase();
  if (
    lower.includes('html') ||
    lower.includes('svg') ||
    lower.includes('javascript') ||
    lower.includes('xml') ||
    lower.includes('xhtml')
  ) {
    return 'application/octet-stream';
  }
  return raw;
}

// ---------------------------------------------------------------------------
// Read-only dashboard (API-key guarded, mounted at /v1/dashboard).
// ---------------------------------------------------------------------------
export const dashboardRoutes = new Hono<{ Bindings: Bindings; Variables: Variables }>();

dashboardRoutes.get('/', async (c) => {
  const store = c.get('store');
  const userId = c.get('userId');
  const [monitors, runs, outcomes] = await Promise.all([
    store.listMonitors(userId),
    recentRuns(store, userId),
    store.listRecentOutcomes(userId, OUTCOMES_THAT_COUNT),
  ]);
  const [{ notCompared, waitingInRun }, notChecked] = await Promise.all([
    countNotCompared(c.env, store, monitors, runs),
    whyNotChecked(store, monitors),
  ]);
  return renderHtmlWithCsp(c, renderDashboard(monitors, runs, new Date(), false, {}, undefined, undefined, undefined, notCompared, notChecked, undefined, waitingInRun, hasFixedBaseline(c.env), outcomes));
});

/** For so many monitors with a rejected page the list looks whether there is another picture to compare it with. For the others it does not count on one. */
const LOOKED_AT = 50;

/** How many pages of each monitor are not compared, and how many of those are the new ones of a recent run. */
async function countNotCompared(
  env: Bindings | undefined,
  store: Store,
  monitors: Monitor[],
  runs: Run[],
): Promise<{ notCompared: Record<string, number>; waitingInRun: Record<string, number> }> {
  const awaiting = monitors[0] ? await store.listAllPagesAwaitingYes(monitors[0].userId) : new Map<string, Set<string>>();
  const pages = new Map<string, MonitorPage[]>();
  const withRejected = monitors.filter(({ id }) => awaiting.has(id));
  await inBatches(withRejected.slice(0, LOOKED_AT), 6, async (m) => pages.set(m.id, await listPagesNotCompared(env, store, m, awaiting.get(m.id))));
  for (const m of withRejected.slice(LOOKED_AT)) pages.set(m.id, pagesAwaitingYes(m, awaiting.get(m.id)!));
  const waiting = await Promise.all(
    runs.map(async (run) => {
      const hasNew = run.results?.some(isNewPage) && [...pages.values()].some((waits) => waits.length > 0);
      const monitorId = hasNew ? await store.getRunMonitor(run.id) : null;
      return [run.id, countWaiting(run, (monitorId && pages.get(monitorId)) || [])] as const;
    }),
  );
  return {
    notCompared: Object.fromEntries([...pages].map(([id, waits]) => [id, waits.length])),
    waitingInRun: Object.fromEntries(waiting),
  };
}

/** The newest runs of the user and of the projects of their teams. */
async function recentRuns(store: Store, userId: string): Promise<Run[]> {
  const teams = await store.listTeamsForUser(userId);
  return store.listRuns(userId, { teamIds: teams.map((team) => team.id), limit: 10 });
}

/** Builds the dashboard's spend-cap chip from the user's plan + usage. */
async function spendCapFor(store: Store, userId: string): Promise<SpendCap | undefined> {
  const user = await store.getUser(userId);
  const { plan, runs } = await usageOfPlan(store, userId);
  const blocked = await monitorGate(store, userId, user?.plan, (await store.listMonitors(userId)).length);
  return {
    runs,
    runsLimit: plan.limits.runsPerMonth,
    planName: plan.name,
    ...(blocked ? { monitorsBlocked: blocked.error } : {}),
  };
}

/** Why this plan does not allow another monitor, or null when it does. The same rules as POST /v1/monitors. */
async function monitorGate(store: Store, userId: string, planId: string | undefined, existing: number) {
  const plan = getPlan(planId);
  const upgradeUrl = 'https://frontguard.dev/pricing';
  if (!hasFeature(plan, 'productionMonitoring')) {
    const help = await whoCanMonitor(store, userId);
    return { error: `Production monitoring is not available on the ${plan.name} plan.${help}`, upgradeUrl };
  }
  const { allowed, limit, current } = checkLimit(plan, 'monitors', existing, 1);
  if (allowed) return null;
  return { error: `Monitor limit reached (${limit} on the ${plan.name} plan).`, limit, current, upgradeUrl };
}

// ---------------------------------------------------------------------------
// Browser dashboard (session-cookie auth, mounted at /dashboard).
// ---------------------------------------------------------------------------
export const sessionDashboardRoutes = new Hono<{ Bindings: Bindings }>();

// Somebody who presses the next button leaves the first request. The Worker would drop what it was doing for it.
sessionDashboardRoutes.on('POST', '*', async (c, next) => {
  const done = next();
  try {
    c.executionCtx.waitUntil(done);
  } catch {
    // Dev and tests without a Workers ExecutionContext.
  }
  await done;
});

interface SignedIn {
  userId: string;
  sessionCookie: string;
  csrfToken: string;
  store: Store;
}

type DashboardSession =
  | ({ ok: true } & SignedIn)
  | { ok: false; rateLimited?: Response };

/**
 * Verifies the `fg_session` cookie, confirms the user record still exists
 * (immediately invalidating sessions for erased/deleted accounts), enforces
 * per-user / per-IP rate limiting, and derives the session's CSRF token.
 */
async function resolveDashboardSession(
  c: Context<{ Bindings: Bindings }>,
  limiter = apiRateLimiter,
): Promise<DashboardSession> {
  const clientIp = clientIpFromHeaders((name) => c.req.header(name));
  const sessionCookie = getCookie(c, SESSION_COOKIE);
  const secret = sessionSecret(c.env);
  const userId = await verifySessionCookie(sessionCookie, secret);

  if (!userId || !sessionCookie) {
    const blocked = enforceRateLimit(c, `dash:${clientIp}`);
    return { ok: false, rateLimited: blocked ?? undefined };
  }

  const store = getStore(c.env);
  const user = await store.getUser(userId);
  if (!user) {
    const blocked = enforceRateLimit(c, `dash:${clientIp}`);
    return { ok: false, rateLimited: blocked ?? undefined };
  }

  const blocked = enforceRateLimit(c, `user:${userId}`, limiter);
  if (blocked) {
    return { ok: false, rateLimited: blocked };
  }

  const csrfToken = await createCsrfToken(sessionCookie, secret);
  return { ok: true, userId, sessionCookie, csrfToken, store };
}

/** Checks Fetch Metadata (`Sec-Fetch-Site`) and `Origin` headers against cross-site POSTs. */
async function checkSameOriginHeaders(c: Context<{ Bindings: Bindings }>): Promise<Response | null> {
  const secFetchSite = c.req.header('sec-fetch-site');
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    return refuse(c, 403, { error: 'Cross-site request rejected' });
  }
  const origin = c.req.header('origin');
  if (origin) {
    const reqOrigin = new URL(c.req.url).origin;
    let apiOrigin: string | null = null;
    if (c.env?.API_BASE_URL) {
      try {
        apiOrigin = new URL(c.env.API_BASE_URL).origin;
      } catch {
        apiOrigin = null;
      }
    }
    if (origin !== reqOrigin && origin !== apiOrigin) {
      return refuse(c, 403, { error: 'Cross-origin request rejected' });
    }
  }
  return null;
}

/** Verifies the session-bound CSRF token from `X-CSRF-Token` header or `_csrf` body field. */
async function verifyDashboardCsrf(
  c: Context<{ Bindings: Bindings }>,
  sessionCookie: string,
  bodyToken?: unknown,
): Promise<Response | null> {
  const originRejection = await checkSameOriginHeaders(c);
  if (originRejection) return originRejection;

  let token: string | undefined = c.req.header(CSRF_HEADER);
  if (!token && typeof bodyToken === 'string') {
    token = bodyToken;
  }
  if (!token) {
    const ct = c.req.header('content-type') ?? '';
    if (
      bodyToken === undefined &&
      (ct.includes('application/x-www-form-urlencoded') || ct.includes('multipart/form-data'))
    ) {
      const form = await c.req.parseBody().catch(() => ({}));
      const raw = (form as Record<string, unknown>)[CSRF_FIELD];
      if (typeof raw === 'string') token = raw;
    }
  }
  if (!token || !(await verifyCsrfToken(sessionCookie, token, sessionSecret(c.env)))) {
    return refuse(c, 403, { error: 'Invalid or missing CSRF token' }, () =>
      renderHtmlWithCsp(
        c,
        renderMessage(
          'This page is out of date',
          'You signed in again since it was opened, so nothing was changed. Go back, reload the page and try again.',
        ),
        403,
      ),
    );
  }
  return null;
}

/** Parses comma-separated values into a trimmed, non-empty string array. */
function parseList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

const ALERT_THRESHOLD_ERROR = 'Alert from must be a number from 0 to 1';

/** The "Alert from" field of a monitor form, or `null` when it is empty or not a share. */
function parseAlertThreshold(typed: unknown): number | null {
  const raw = String(typed ?? '').trim();
  const share = Number(raw);
  return raw !== '' && share >= 0 && share <= 1 ? share : null;
}

/** What is wrong with a field, in the words of the form. */
type FieldProblem = { field: string; error: string };

/** Why a site cannot be checked. The API has its own words for this, which name the field `url`. */
function addressProblem(err: unknown): string {
  switch (err instanceof SafeRenderTargetError ? err.code : '') {
    case 'invalid_url':
      return 'Enter a full address, such as https://example.com.';
    case 'scheme_not_allowed':
      return 'The address has to start with https://';
    case 'private_host':
    case 'dns_private':
      return 'This address leads to a private network. Monitors can only check public sites.';
    case 'dns_resolution_failed':
      return 'No site was found at this address. Check the spelling.';
    default:
      return 'This address could not be checked. Try again.';
  }
}

/** The alert fields, which a new monitor and an existing one share. */
async function readAlertFields(
  form: Record<string, unknown>,
): Promise<FieldProblem | { slack: string; email: string[]; alertThreshold: number }> {
  const slack = String(form.slack ?? '').trim();
  const email = parseList(String(form.email ?? ''));
  const alertThreshold = parseAlertThreshold(form.alertThreshold);
  if (alertThreshold === null) return { field: 'alertThreshold', error: ALERT_THRESHOLD_ERROR };
  const emailError = validateAlertEmails(email);
  if (emailError) return { field: 'email', error: emailError };
  if (slack) {
    try {
      await assertSafeSlackWebhookUrl(slack);
    } catch (err) {
      const unknown = !(err instanceof SafeRenderTargetError) || err.code.startsWith('dns_');
      const error = unknown
        ? 'This webhook could not be checked. Try again.'
        : 'The address of a Slack webhook starts with https://hooks.slack.com/';
      return { field: 'slack', error };
    }
  }
  return { slack, email, alertThreshold };
}

/** Validates an email list for dashboard monitor forms. */
function validateAlertEmails(emails: string[]): string | null {
  if (emails.length > MAX_ALERT_EMAILS) {
    return `Too many alert emails (maximum ${MAX_ALERT_EMAILS})`;
  }
  for (const addr of emails) {
    if (!emailValidator.safeParse(addr).success) {
      return `Invalid alert email address: ${addr}`;
    }
  }
  return null;
}

/** The dashboard, with what was wrong with the "create monitor" form if it was refused. */
async function dashboardPage(
  c: Context<{ Bindings: Bindings }>,
  { userId, store, csrfToken }: SignedIn,
  status: ContentfulStatusCode = 200,
  problem?: FormProblem,
): Promise<Response> {
  const [monitors, runs, spend, outcomes] = await Promise.all([
    store.listMonitors(userId),
    recentRuns(store, userId),
    spendCapFor(store, userId),
    store.listRecentOutcomes(userId, OUTCOMES_THAT_COUNT),
  ]);
  const [{ notCompared, waitingInRun }, notChecked] = await Promise.all([
    countNotCompared(c.env, store, monitors, runs),
    whyNotChecked(store, monitors),
  ]);
  const flakes = Object.fromEntries([...outcomes].map(([id, checks]) => [id, flakeScore(checks)]));
  return renderHtmlWithCsp(
    c,
    renderDashboard(monitors, runs, new Date(), true, flakes, spend, { csrfToken }, problem, notCompared, notChecked, problem ? undefined : (c.req.query('billing') ?? c.req.query('done')), waitingInRun, hasFixedBaseline(c.env), outcomes),
    status,
  );
}

// GET /dashboard/archivo.woff2 — the typeface of the pages. No session needed: the sign-in page uses it.
sessionDashboardRoutes.get('/archivo.woff2', (c) => {
  c.header('Content-Type', 'font/woff2');
  c.header('Cache-Control', 'public, max-age=604800');
  return c.body(Uint8Array.from(atob(ARCHIVO_WOFF2), (char) => char.charCodeAt(0)));
});

// GET /dashboard — login page or the interactive dashboard.
sessionDashboardRoutes.get('/', async (c) => {
  // Invitations sent before they had a page of their own link here.
  const invite = c.req.query('invite');
  if (invite) return c.redirect(`/dashboard/invite/${encodeURIComponent(invite)}`, 302);
  const session = await resolveDashboardSession(c);
  if (!session.ok) return session.rateLimited ?? loginPage(c);
  return dashboardPage(c, session);
});

// GET /dashboard/invite/:token — asks an invited person whether to join.
sessionDashboardRoutes.get('/invite/:token', async (c) => {
  const session = await resolveDashboardSession(c);
  if (!session.ok) return session.rateLimited ?? renderHtmlWithCsp(c, renderLogin(c.req.path, undefined, true));
  const token = c.req.param('token');
  const found = await findInvitation(session.store, session.userId, token);
  if (!found.ok) return invitationRefused(c, found);
  return renderHtmlWithCsp(
    c,
    renderInvitation({ token, teamName: found.team.name, role: found.invitation.role }, session),
  );
});

// POST /dashboard/invite/:token — join the team.
sessionDashboardRoutes.post('/invite/:token', async (c) => {
  const session = await resolveDashboardSession(c);
  if (!session.ok) return session.rateLimited ?? c.redirect(c.req.path, 302);
  const csrfRejection = await verifyDashboardCsrf(c, session.sessionCookie);
  if (csrfRejection) return csrfRejection;
  const result = await acceptInvitation(session.store, session.userId, c.req.param('token'));
  if (!result.ok) return invitationRefused(c, result);
  return renderHtmlWithCsp(c, renderMessage(`You joined ${result.team.name}`, `You are ${withArticle(result.role)} of this team.`));
});

function invitationRefused(
  c: Context,
  { status, error, isIn }: { status: ContentfulStatusCode; error: string; isIn?: { team: string; role: string } },
): Response {
  // A second click, or the link once more.
  if (isIn) return renderHtmlWithCsp(c, renderMessage(`You are in ${isIn.team}`, `You have accepted this invitation. You are ${withArticle(isIn.role)} of this team.`));
  const help =
    status === 403
      ? 'This invitation is for another GitHub account or email address. Of an account, only the primary email address at GitHub counts. If you got it at another address, ask for an invitation to your GitHub login.'
      : status === 404
        ? 'It has expired or was already used. Ask the person who invited you for a new one.'
        : error;
  return renderHtmlWithCsp(c, renderMessage('This invitation cannot be used', help), status);
}

// POST /dashboard/monitors — create a monitor from form fields.
sessionDashboardRoutes.post('/monitors', async (c) => {
  const session = await resolveDashboardSession(c);
  if (!session.ok) return session.rateLimited ?? c.redirect('/dashboard', 302);
  const originRejection = await checkSameOriginHeaders(c);
  if (originRejection) return originRejection;

  const { userId, sessionCookie, store } = session;
  const form = await c.req.parseBody();
  const csrfRejection = await verifyDashboardCsrf(c, sessionCookie, form[CSRF_FIELD]);
  if (csrfRejection) return csrfRejection;

  const sendBack = (
    status: ContentfulStatusCode,
    body: { error: string; upgradeUrl?: string } & Record<string, unknown>,
    field?: string,
  ) =>
    refuse(c, status, body, () =>
      dashboardPage(c, session, status, {
        error: body.error,
        field,
        upgradeUrl: body.upgradeUrl,
        values: typedValues(form),
      }),
    );

  if (await store.accountWritesClosed(userId)) {
    return sendBack(409, { error: 'Account erasure is in progress' });
  }

  const name = String(form.name ?? '').trim();
  const url = String(form.url ?? '').trim();
  if (!name || !url) {
    return wantsHtml(c)
      ? sendBack(400, { error: name ? 'Enter an address.' : 'Enter a name.' }, name ? 'url' : 'name')
      : c.redirect('/dashboard', 302);
  }
  if (name.length > 100) {
    return sendBack(400, { error: 'Name must be 100 characters or fewer' }, 'name');
  }

  const user = await store.getUser(userId);
  const existing = await store.listMonitors(userId);
  const refused = await monitorGate(store, userId, user?.plan, existing.length);
  if (refused) return sendBack(402, refused);
  if (existing.length >= MAX_MONITORS_PER_USER) {
    return sendBack(409, { error: `An account can have up to ${MAX_MONITORS_PER_USER} monitors` });
  }

  const parsedRoutes = distinct(parseList(String(form.routes ?? '')));
  const routes = parsedRoutes.length ? parsedRoutes : ['/'];
  if (routes.length > MAX_ROUTES || routes.length > MAX_FAN_OUT) {
    return sendBack(400, { error: `Pages can have up to ${Math.min(MAX_ROUTES, MAX_FAN_OUT)} paths` }, 'routes');
  }

  const rawInterval = form.intervalMinutes !== undefined && String(form.intervalMinutes).trim() !== ''
    ? Number(form.intervalMinutes)
    : 60;
  if (!Number.isInteger(rawInterval) || rawInterval < MIN_MONITOR_INTERVAL_MINUTES || rawInterval > 10_080) {
    return sendBack(400, { error: `Minutes between checks must be a whole number from ${MIN_MONITOR_INTERVAL_MINUTES} to 10080` }, 'intervalMinutes');
  }

  try {
    await assertSafeRenderTarget(url);
  } catch (err) {
    return sendBack(400, { error: addressProblem(err) }, 'url');
  }
  const tooLong = routes.map((path) => pathTooLong(path, url)).find(Boolean);
  if (tooLong) return sendBack(400, { error: tooLong }, 'routes');
  const notAPath = routes.find((path) => !isSafeRelativeRoutePath(path, url));
  if (notAPath !== undefined) {
    return sendBack(400, { error: `Each path has to start with /, such as /pricing. This one does not work: ${shownPath(notAPath)}` }, 'routes');
  }
  try {
    assertSeparateBaselines(namePages(url, routes).routes);
  } catch (err) {
    return sendBack(400, { error: (err as Error).message }, 'routes');
  }

  const read = await readAlertFields({ alertThreshold: '0.05', ...form });
  if ('error' in read) return sendBack(400, { error: read.error }, read.field);
  const { slack, email, alertThreshold } = read;

  const alerts =
    slack || email.length
      ? { ...(slack ? { slack } : {}), ...(email.length ? { email } : {}) }
      : undefined;

  const monitor: Monitor = {
    id: crypto.randomUUID(),
    userId,
    name,
    url,
    routes: listPages(url, routes),
    viewports: [1440],
    intervalMinutes: rawInterval,
    alertThreshold,
    alerts,
    enabled: true,
    createdAt: new Date().toISOString(),
  };
  await store.createMonitor(monitor);
  return c.redirect('/dashboard?done=monitor-added#title', 302);
});

// POST /dashboard/monitors/:id/toggle — enable/disable.
sessionDashboardRoutes.post('/monitors/:id/toggle', async (c) => {
  const session = await resolveDashboardSession(c);
  if (!session.ok) return session.rateLimited ?? c.redirect('/dashboard', 302);
  const csrfRejection = await verifyDashboardCsrf(c, session.sessionCookie);
  if (csrfRejection) return csrfRejection;
  const { userId, store } = session;
  const id = c.req.param('id');
  const m = await store.getMonitor(id);
  // The button is in the list and on the page of the monitor. Either way the person stays there.
  const { from, enabled } = await c.req.parseBody();
  // What the button said, which an old tab or a second click must not turn around.
  const wanted = enabled === undefined ? !m?.enabled : enabled === '1';
  if (m && m.userId === userId && m.enabled !== wanted) {
    await store.updateMonitor(id, { enabled: wanted });
    await endIncidentsAfterToggle(store, m, wanted);
  }
  const page = from === 'monitor' && m?.userId === userId ? `/dashboard/monitors/${encodeURIComponent(id)}` : '/dashboard';
  return c.redirect(`${page}#toggle-${encodeURIComponent(id)}`, 302);
});

// GET /dashboard/monitors/:id/delete — ask before deleting.
sessionDashboardRoutes.get('/monitors/:id/delete', async (c) => {
  const session = await resolveDashboardSession(c);
  if (!session.ok) return session.rateLimited ?? loginPage(c);
  const m = await session.store.getMonitor(c.req.param('id'));
  if (!m || m.userId !== session.userId) return notFound(c, 'Monitor');
  return renderHtmlWithCsp(
    c,
    renderConfirmDelete(
      {
        title: `Delete ${m.name}?`,
        consequence: `Checks of ${m.url} stop. Their history and screenshots are deleted${m.projectId ? ', except screenshots that are baselines of the project' : ''}. This cannot be undone.`,
        action: c.req.path,
        cancelHref: '/dashboard',
      },
      session,
    ),
  );
});

// POST /dashboard/monitors/:id/delete — delete (owner-scoped).
sessionDashboardRoutes.post('/monitors/:id/delete', async (c) => {
  const session = await resolveDashboardSession(c);
  if (!session.ok) return session.rateLimited ?? c.redirect('/dashboard', 302);
  const csrfRejection = await verifyDashboardCsrf(c, session.sessionCookie);
  if (csrfRejection) return csrfRejection;
  await deleteMonitorAndRuns(c.env, session.store, c.req.param('id'), session.userId);
  return c.redirect('/dashboard?done=monitor-deleted#title', 302);
});

// POST /dashboard/monitors/:id/alerts — update alert config.
sessionDashboardRoutes.post('/monitors/:id/alerts', async (c) => {
  const session = await resolveDashboardSession(c);
  if (!session.ok) return session.rateLimited ?? c.redirect('/dashboard', 302);
  const originRejection = await checkSameOriginHeaders(c);
  if (originRejection) return originRejection;
  const form = await c.req.parseBody();
  const csrfRejection = await verifyDashboardCsrf(c, session.sessionCookie, form[CSRF_FIELD]);
  if (csrfRejection) return csrfRejection;

  const { userId, store } = session;
  const id = c.req.param('id');
  const m = await store.getMonitor(id);
  if (m && m.userId === userId) {
    const read = await readAlertFields(form);
    if ('error' in read) {
      const { field, error } = read;
      return refuse(c, 400, { error }, () => monitorPage(c, session, m, 400, { error, field, values: typedValues(form) }));
    }
    const { slack, email, alertThreshold } = read;
    const existingPagerDuty = m.alerts?.pagerduty;
    const alerts =
      slack || email.length || existingPagerDuty
        ? {
            ...(slack ? { slack } : {}),
            ...(email.length ? { email } : {}),
            ...(existingPagerDuty ? { pagerduty: existingPagerDuty } : {}),
          }
        : undefined;
    await store.updateMonitor(id, { alerts, alertThreshold });
  }
  return c.redirect(`/dashboard/monitors/${encodeURIComponent(id)}?saved=alerts#save-alerts`, 302);
});

// POST /dashboard/monitors/:id/snooze — suppress alerts for N hours.
sessionDashboardRoutes.post('/monitors/:id/snooze', async (c) => {
  const session = await resolveDashboardSession(c);
  if (!session.ok) return session.rateLimited ?? c.redirect('/dashboard', 302);
  const originRejection = await checkSameOriginHeaders(c);
  if (originRejection) return originRejection;
  const form = await c.req.parseBody();
  const csrfRejection = await verifyDashboardCsrf(c, session.sessionCookie, form[CSRF_FIELD]);
  if (csrfRejection) return csrfRejection;

  const { userId, store } = session;
  const id = c.req.param('id');
  const m = await store.getMonitor(id);
  if (m && m.userId === userId) {
    const hours = Number(form.hours ?? 24);
    const isEmpty = typeof form.hours === 'string' && form.hours.trim() === '';
    if (isEmpty || !Number.isFinite(hours) || hours < 0 || hours > 720) {
      const error = isEmpty ? 'Enter the hours. 0 turns alerts back on.' : 'Hours must be between 0 and 720';
      return refuse(c, 400, { error }, () => monitorPage(c, session, m, 400, { error, field: 'hours', values: typedValues(form) }));
    }
    const snoozedUntil =
      hours === 0 ? undefined : new Date(Date.now() + hours * 3_600_000).toISOString();
    await store.setAlertState({ monitorId: id, snoozedUntil });
  }
  return c.redirect(`/dashboard/monitors/${encodeURIComponent(id)}?saved=snooze#snooze`, 302);
});

const outcomesOf = async (store: Store, monitor: Monitor): Promise<Outcomes> =>
  (await store.listRecentOutcomes(monitor.userId, OUTCOMES_THAT_COUNT)).get(monitor.id) ?? [];

async function monitorPage(
  c: Context<{ Bindings: Bindings }>,
  { store, csrfToken }: SignedIn,
  monitor: Monitor,
  status: ContentfulStatusCode = 200,
  problem?: FormProblem,
): Promise<Response> {
  const [runs, outcomes, alertState, notChecked, noMonitoring, notCompared] = await Promise.all([
    store.listMonitorRuns(monitor.id, 50),
    outcomesOf(store, monitor),
    store.getAlertState(monitor.id),
    whyNotChecked(store, [monitor]),
    whyNoMonitoring(store, monitor.userId),
    listPagesNotCompared(c.env, store, monitor),
  ]);
  const toSave = await findRunToSave(store, monitor, notCompared);
  const mayAnswer = await canUserApproveProject(store, monitor.projectId, monitor.userId);
  const lastRun = runs.find((run) => run.runId && isOfThisAddress(monitor, run))?.runId;
  const lastResults = lastRun ? ((await store.getRun(lastRun))?.results ?? null) : null;
  return renderHtmlWithCsp(
    c,
    renderMonitorDetail(monitor, runs, new Date(), alertState, { csrfToken }, problem, problem ? undefined : c.req.query('saved'), notChecked[monitor.id], notCompared, toSave, outcomes, noMonitoring, mayAnswer, lastResults),
    status,
  );
}

// GET /dashboard/monitors/:id — per-monitor detail with run timeline.
sessionDashboardRoutes.get('/monitors/:id', async (c) => {
  const session = await resolveDashboardSession(c);
  if (!session.ok) return session.rateLimited ?? loginPage(c);
  const { userId, store } = session;
  const id = c.req.param('id');
  const m = await store.getMonitor(id);
  if (!m || m.userId !== userId) return notFound(c, 'Monitor');
  return monitorPage(c, session, m);
});

// GET /dashboard/monitors/:id/history — the checks, a hundred at a time, with filters (Task 15.1).
sessionDashboardRoutes.get('/monitors/:id/history', async (c) => {
  const session = await resolveDashboardSession(c);
  if (!session.ok) return session.rateLimited ?? loginPage(c);
  const { userId, store } = session;
  const id = c.req.param('id');
  const m = await store.getMonitor(id);
  if (!m || m.userId !== userId) return notFound(c, 'Monitor');
  const at = new Date(c.req.query('before') ?? '');
  const before = Number.isNaN(at.getTime()) ? undefined : at.toISOString();
  // One more than the page shows, which tells whether there are older ones.
  const [runs, outcomes] = await Promise.all([store.listMonitorRuns(id, HISTORY_PAGE + 1, before), outcomesOf(store, m)]);
  const filters: HistoryFilters = {
    status: (c.req.query('status') as HistoryFilters['status']) ?? 'all',
    attempts: (c.req.query('attempts') as HistoryFilters['attempts']) ?? 'all',
    sort: (c.req.query('sort') as HistoryFilters['sort']) ?? 'newest',
    before,
  };
  return renderHtmlWithCsp(c, renderMonitorHistory(m, runs, filters, new Date(), session, outcomes));
});

/** The screenshots of a run, with what went wrong if the approval was refused. */
async function runPage(
  c: Context<{ Bindings: Bindings }>,
  { store, csrfToken, userId }: SignedIn,
  runId: string,
  status: ContentfulStatusCode = 200,
  problem?: FormProblem,
): Promise<Response> {
  const [shots, { counting, lapsed }, attachments, run, monitorId] = await Promise.all([
    store.listScreenshots(runId),
    readAnswers(store, runId),
    store.listAttachments(runId),
    store.getRun(runId),
    store.getRunMonitor(runId),
  ]);
  const monitor = monitorId ? await store.getMonitor(monitorId) : null;
  const notCompared = monitor ? await listPagesNotCompared(c.env, store, monitor) : [];
  const newest = monitor ? await findRunToSave(store, monitor, notCompared) : undefined;
  const toSave = newest && (await isRunAccessibleByUser(store, newest, userId)) ? newest : undefined;
  const noUse = run ? await whyNoAnswerCounts(store, run) : undefined;
  const mayAnswer = await canUserApproveRun(store, runId, userId);
  const lastTry = run && noUse === NOT_IN_HISTORY && monitor ? (await store.listMonitorRuns(monitor.id, 100)).find((check) => check.createdAt === run.createdAt)?.runId : undefined;
  const done = problem ? undefined : c.req.query('done');
  const notice = run && done === 'partly' ? await rejectedByOthers(store, run, userId) : undefined;
  const cspNonce = generateCspNonce();
  return renderHtmlWithCsp(
    c,
    renderScreenshotComparison(runId, shots, {
      ...(noUse ? { noUse: { reason: noUse, lastTry } } : {}),
      notCompared,
      toSave,
      paused: monitor?.enabled === false,
      mayAnswer,
      sessioned: true,
      decisions: counting,
      lapsed,
      attachments,
      run,
      csrfToken,
      cspNonce,
      problem,
      notice,
      done: done === 'partly' && !notice ? 'answered' : done,
      monitor: monitor?.userId === userId ? monitor : undefined,
    }),
    status,
    cspNonce,
  );
}

// GET /dashboard/runs/:runId — screenshot comparison view.
sessionDashboardRoutes.get('/runs/:runId', async (c) => {
  const session = await resolveDashboardSession(c);
  if (!session.ok) return session.rateLimited ?? loginPage(c);
  const runId = c.req.param('runId');
  if (!(await isRunAccessibleByUser(session.store, runId, session.userId))) return notFound(c, 'Run');
  return runPage(c, session, runId);
});

// A reload can ask for the address of a form with GET, and somebody can open it by hand.
for (const form of ['approve', 'take-back']) {
  sessionDashboardRoutes.get(`/runs/:runId/${form}`, (c) => c.redirect(`/dashboard/runs/${encodeURIComponent(c.req.param('runId')!)}`, 302));
}
for (const form of ['accept', 'reject']) {
  sessionDashboardRoutes.get(`/runs/:runId/diffs/:diffId/${form}`, (c) =>
    c.redirect(`/dashboard/runs/${encodeURIComponent(c.req.param('runId')!)}/diffs/${encodeURIComponent(c.req.param('diffId')!)}`, 302));
}
for (const form of ['toggle', 'delete', 'alerts', 'snooze']) {
  sessionDashboardRoutes.get(`/monitors/:id/${form}`, (c) => c.redirect(`/dashboard/monitors/${encodeURIComponent(c.req.param('id')!)}`, 302));
}
sessionDashboardRoutes.get('/monitors', (c) => c.redirect('/dashboard', 302));

// GET /dashboard/runs/:runId/report — the report file, with images this session may load.
sessionDashboardRoutes.get('/runs/:runId/report', async (c) => {
  const session = await resolveDashboardSession(c);
  if (!session.ok) return session.rateLimited ?? loginPage(c);
  const runId = c.req.param('runId');
  if (!(await isRunAccessibleByUser(session.store, runId, session.userId))) return notFound(c, 'Run');
  const run = await session.store.getRun(runId);
  if (!run?.reportHtml) return notFound(c, 'Report');
  c.header('Content-Security-Policy', REPORT_CSP);
  return c.html(withRunPage(run.reportHtml, runId));
});

// GET /dashboard/runs/:runId/diffs/:diffId — full-screen diff viewer (Task 15.3).
sessionDashboardRoutes.get('/runs/:runId/diffs/:diffId', async (c) => {
  const session = await resolveDashboardSession(c);
  if (!session.ok) return session.rateLimited ?? loginPage(c);
  const { userId, store, csrfToken } = session;
  const runId = c.req.param('runId');
  const diffId = c.req.param('diffId');
  if (!(await isRunAccessibleByUser(store, runId, userId))) {
    return notFound(c, 'Run');
  }
  const [shots, run, ownerId, answers, monitorId] = await Promise.all([store.listScreenshots(runId), store.getRun(runId), store.getRunOwner(runId), readAnswers(store, runId), store.getRunMonitor(runId)]);
  const pages = picturesOfRun(run, shots);
  const changes = pages.filter(({ isChange }) => isChange);
  const at = changes.findIndex((change) => askedAbout(change).id === diffId);
  const page = changes[at];
  if (!page) return notFound(c, 'Diff');
  const about = askedAbout(page);
  const [prev, next] = [changes[at - 1], changes[at + 1]].map((change) => change && askedAbout(change));
  const monitor = monitorId ? await store.getMonitor(monitorId) : null;
  const masks = run
    ? await masksOfPages(store, run, ownerId ?? userId, [about.route], [about.viewport])
    : await store.listMasksForTargets(ownerId ?? userId, [about.route], [about.viewport]);
  const cspNonce = generateCspNonce();

  return renderHtmlWithCsp(
    c,
    renderDiffViewer({
      runId,
      about,
      diff: pictureOf(page, 'diff'),
      baseline: pictureOf(page, 'baseline'),
      current: pictureOf(page, 'current'),
      prev: prev ? { id: prev.id, route: prev.route, viewport: prev.viewport } : undefined,
      next: next ? { id: next.id, route: next.route, viewport: next.viewport } : undefined,
      nextOpen: run ? nextToAnswer(run, pages, answers.counting, diffId) : undefined,
      answer: whoAnswered(run, page, answers, userId),
      hasNoPicture: !page.own,
      result: page.result,
      monitor: monitor?.userId === userId ? monitor : undefined,
      masks,
      noUse: run ? await whyNoAnswerCounts(store, run) : undefined,
      mayAnswer: await canUserApproveRun(store, runId, userId),
      mayIgnore: await canUserMutateRun(store, runId, userId),
      csrfToken,
      cspNonce,
      done: c.req.query('done'),
    }),
    200,
    cspNonce,
  );
});

/** What was answered about a change, for the person who looks at it. The run page names nobody either. */
function whoAnswered(run: Run | null, page: PagePictures, { counting, lapsed }: PageAnswers, userId: string): string | undefined {
  const isAbout = ({ screenshotId }: { screenshotId: string }) => screenshotId === askedAbout(page).id;
  const answer = answerTo(run, page, answerByShot(counting));
  // A yes from before December 2026 to a change without a picture, which counts for nothing.
  if (!page.own && answer !== 'rejected') return undefined;
  if (!answer) return lapsed.some(isAbout) ? 'Whoever answered this may not review any more, so it needs another answer.' : undefined;
  const people = counting.filter((given) => isAbout(given) && given.decision === answer).map((given) => given.userId);
  const others = people.some((id) => id !== userId);
  if (people.includes(userId)) return `You${others ? ' and another reviewer' : ''} ${answer} this.`;
  return others ? `Another reviewer ${answer} this.` : `This was ${answer}.`;
}

// POST /dashboard/runs/:runId/diffs/:diffId/accept and /reject — record one answer (Task 15.3).
sessionDashboardRoutes.post('/runs/:runId/diffs/:diffId/accept', (c) => decideDiff(c, 'accepted'));
sessionDashboardRoutes.post('/runs/:runId/diffs/:diffId/reject', (c) => decideDiff(c, 'rejected'));

/** The script of the page gets JSON. Without scripts the form leads to the next change, like the script does. */
async function decideDiff(c: Context<{ Bindings: Bindings }>, decision: 'accepted' | 'rejected'): Promise<Response> {
  const [runId, diffId] = [c.req.param('runId')!, c.req.param('diffId')!];
  const runHref = `/dashboard/runs/${encodeURIComponent(runId)}`;
  const pageOf = (id: string) => `${runHref}/diffs/${encodeURIComponent(id)}`;
  const session = await resolveDashboardSession(c);
  if (!session.ok) {
    return session.rateLimited ?? (wantsHtml(c) ? c.redirect(pageOf(diffId), 302) : c.json({ error: 'Unauthorized' }, 401));
  }
  const csrfRejection = await verifyDashboardCsrf(c, session.sessionCookie);
  if (csrfRejection) return csrfRejection;
  const { userId, store } = session;
  if (!(await isRunAccessibleByUser(store, runId, userId))) return refuse(c, 404, { error: 'Not found' }, () => notFound(c, 'Run'));
  if (!(await canUserApproveRun(store, runId, userId))) {
    const problem = { error: 'Only a reviewer, admin or owner of the team can decide about changes.' };
    return refuse(c, 403, problem, () => runPage(c, session, runId, 403, problem));
  }
  const shots = await store.listScreenshots(runId);
  const run = await store.getRun(runId);
  const asked = picturesOfRun(run, shots).filter(({ isChange }) => isChange).map(askedAbout).find(({ id }) => id === diffId);
  if (!asked || !run) return refuse(c, 404, { error: 'Diff not found' }, () => notFound(c, 'Diff'));
  const answer = async (body: Record<string, unknown>) => {
    if (!wantsHtml(c)) return c.json(body);
    const [now, later, { counting }] = await Promise.all([store.getRun(runId), store.listScreenshots(runId), readAnswers(store, runId)]);
    const next = now && nextToAnswer(now, picturesOfRun(now, later), counting, diffId);
    return c.redirect(`${next ? pageOf(next) : runHref}?done=answered#title`, 302);
  };

  if (decision === 'rejected') {
    const error = await whyNoAnswerCounts(store, run);
    // A no to a run that left the history can still take back what was saved from it.
    if (error === EARLIER_ADDRESS || error === NOT_FINISHED) return refuse(c, 409, { ok: false, error }, () => runPage(c, session, runId, 409, { error }));
    return answer({ ok: true, rejected: 1, ...(await rejectDifference(store, run, asked, userId)) });
  }
  const result = await acceptDifferences(store, run, [asked], userId);
  return result.accepted ? answer({ ok: true, accepted: 1, promoted: result.promoted }) : notAccepted(c, session, runId, result);
}

/** Answers when the review rules do not allow a yes. Nothing was saved. */
function notAccepted(
  c: Context<{ Bindings: Bindings }>,
  session: SignedIn,
  runId: string,
  { reason: error, tally }: { reason: string; tally: PromotionGateResult['tally'] },
): Response | Promise<Response> {
  return refuse(c, 409, { ok: false, promoted: false, error, tally }, () => runPage(c, session, runId, 409, { error }));
}

// POST /dashboard/runs/:runId/approve — bulk-accept N baselines (Task 15.4).
// Accepts diff_ids[] either from urlencoded form (browser submit) or JSON. save_ids[] are the pictures of
// pages that had nothing to be compared with, which are saved only when they are named here.
sessionDashboardRoutes.post('/runs/:runId/approve', async (c) => {
  const session = await resolveDashboardSession(c);
  if (!session.ok) return session.rateLimited ?? c.redirect('/dashboard', 302);
  const originRejection = await checkSameOriginHeaders(c);
  if (originRejection) return originRejection;

  const { userId, sessionCookie, store } = session;
  const runId = c.req.param('runId');
  const contentType = c.req.header('Content-Type') ?? '';
  let diffIds: string[] = [];
  let saveIds: string[] = [];
  let wholeRun = false; // a first run has no differences to choose from
  let bodyCsrf: unknown;
  if (contentType.includes('application/json')) {
    const body = await jsonFields(c.req);
    bodyCsrf = body[CSRF_FIELD];
    const raw = body.diff_ids ?? body.diffIds;
    if (Array.isArray(raw)) diffIds = raw.map(String);
    if (Array.isArray(body.save_ids)) saveIds = body.save_ids.map(String);
  } else {
    const form = await c.req.parseBody({ all: true });
    bodyCsrf = Array.isArray(form[CSRF_FIELD]) ? form[CSRF_FIELD][0] : form[CSRF_FIELD];
    wholeRun = form['whole_run'] === '1';
    const texts = (value: unknown) => [value ?? []].flat().map(String);
    diffIds = texts(form['diff_ids'] ?? form['diff_ids[]']);
    saveIds = texts(form['save_ids']);
  }

  const csrfRejection = await verifyDashboardCsrf(c, sessionCookie, bodyCsrf);
  if (csrfRejection) return csrfRejection;

  if (!(await isRunAccessibleByUser(store, runId, userId))) {
    return refuse(c, 404, { error: 'Run not found' }, () => notFound(c, 'Run'));
  }
  if (!(await canUserApproveRun(store, runId, userId))) {
    const problem = { error: 'Only a reviewer, admin or owner of the team can accept baselines.' };
    return refuse(c, 403, problem, () => runPage(c, session, runId, 403, problem));
  }

  if (diffIds.length + saveIds.length === 0 && !wholeRun) {
    if (contentType.includes('application/json')) return c.json({ error: 'No diff_ids supplied' }, 400);
    const problem = { error: 'Select a change first.' };
    return refuse(c, 400, problem, () => runPage(c, session, runId, 400, problem));
  }

  const shots = await store.listScreenshots(runId);
  const run = await store.getRun(runId);
  if (!run) return c.json({ error: 'Run not found' }, 404);
  const pages = picturesOfRun(run, shots);
  const changes = pages.filter(({ isChange }) => isChange).map(askedAbout);
  const accepted = changes.filter(({ id }) => diffIds.includes(id));
  const alsoSave = pages.flatMap(({ toSave }) => (toSave && saveIds.includes(toSave.id) ? toSave : []));

  let promoted = false;
  let refused: PagePictures[] = [];
  let stillRejected: string | undefined;
  if (wholeRun && shots.length > 0 && changes.length === 0) {
    const result = await approveRun(store, run, userId);
    if (!result.approved) return notAccepted(c, session, runId, result);
    promoted = true;
    ({ stillRejected } = result);
  } else {
    const result = await acceptDifferences(store, run, accepted, userId, alsoSave);
    if (!result.accepted) return notAccepted(c, session, runId, result);
    ({ promoted, refused, stillRejected } = result);
  }

  if (contentType.includes('application/json')) {
    const given = (shots: ScreenshotRecord[]) => shots.filter(({ id }) => !refused.some((page) => page.shots.some((shot) => shot.id === id))).map(({ id }) => id);
    const ids = given(accepted);
    return c.json({ ok: true, accepted: ids.length, ids, saved: given(alsoSave), promoted, ...(stillRejected ? { stillRejected } : {}) });
  }
  // The notice takes the focus, which it cannot when the address names another place on the page.
  return c.redirect(`/dashboard/runs/${encodeURIComponent(runId)}?done=${stillRejected ? 'partly' : 'answered#title'}`, 302);
});

// POST /dashboard/runs/:runId/take-back — the screenshots of an approved run are no baselines any more.
sessionDashboardRoutes.post('/runs/:runId/take-back', async (c) => {
  const session = await resolveDashboardSession(c);
  if (!session.ok) return session.rateLimited ?? c.redirect('/dashboard', 302);
  const csrfRejection = await verifyDashboardCsrf(c, session.sessionCookie);
  if (csrfRejection) return csrfRejection;
  const { userId, store } = session;
  const runId = c.req.param('runId');
  if (!(await isRunAccessibleByUser(store, runId, userId))) {
    return refuse(c, 404, { error: 'Run not found' }, () => notFound(c, 'Run'));
  }
  if (!(await canUserApproveRun(store, runId, userId))) {
    const problem = { error: 'Only a reviewer, admin or owner of the team can take baselines back.' };
    return refuse(c, 403, problem, () => runPage(c, session, runId, 403, problem));
  }
  const run = await store.getRun(runId);
  if (run?.baselinesApproved) await rejectRun(store, run, userId, { onlySaved: true });
  return c.redirect(`/dashboard/runs/${encodeURIComponent(runId)}?done=taken-back#title`, 302);
});

// POST /dashboard/masks — create an ignore-region mask (Task 15.5).
sessionDashboardRoutes.post('/masks', async (c) => {
  const session = await resolveDashboardSession(c);
  if (!session.ok) return session.rateLimited ?? c.json({ error: 'Unauthorized' }, 401);
  const originRejection = await checkSameOriginHeaders(c);
  if (originRejection) return originRejection;
  const form = await c.req.parseBody();
  const csrfRejection = await verifyDashboardCsrf(c, session.sessionCookie, form[CSRF_FIELD]);
  if (csrfRejection) return csrfRejection;

  const { userId, store } = session;
  if (await store.accountWritesClosed(userId)) {
    return c.json({ error: 'Account erasure is in progress' }, 409);
  }
  const route = String(form.route ?? '').trim();
  const viewport = Number(form.viewport ?? 0);
  const [x, y, width, height] = (['x', 'y', 'width', 'height'] as const).map((name) =>
    Math.max(name === 'x' || name === 'y' ? 0 : 1, Math.round(Number(form[name] ?? 0))),
  ) as [number, number, number, number];
  const label = form.label ? String(form.label).trim() : undefined;
  if (!route || viewport <= 0 || ![viewport, x, y, width, height].every(Number.isFinite)) {
    return c.json({ error: 'Invalid mask: route, viewport, x, y, width and height must be given as numbers' }, 400);
  }
  // The run it was drawn on says which project or site it is for.
  const runId = form.run ? String(form.run) : undefined;
  const run = runId && (await isRunAccessibleByUser(store, runId, userId)) ? await store.getRun(runId) : null;
  if (runId && !run) return c.json({ error: 'Run not found' }, 404);
  if (runId && !(await canUserMutateRun(store, runId, userId))) {
    return c.json({ error: ONLY_LOOK }, 403);
  }
  if ((await store.listMasks(userId)).length >= MAX_MASKS_PER_USER) {
    return c.json({ error: `An account can have up to ${MAX_MASKS_PER_USER} ignored regions` }, 409);
  }
  const mask = {
    id: crypto.randomUUID(),
    userId,
    route: run ? pagePath(run, route) : pageName(route),
    viewport,
    x,
    y,
    width,
    height,
    label,
    createdAt: new Date().toISOString(),
    ...(run ? { scope: runIdentity(run) } : {}),
  };
  await store.createMask(mask);
  return c.json({ ok: true, mask });
});

// GET /dashboard/settings/masks — list saved masks (Task 15.5).
sessionDashboardRoutes.get('/settings/masks', async (c) => {
  const session = await resolveDashboardSession(c);
  if (!session.ok) return session.rateLimited ?? loginPage(c);
  const { masks, projectNames, isDeletable } = await regionsOf(session.store, session.userId);
  const isViewer = (await session.store.listTeamsForUser(session.userId)).some(({ role }) => !can(role, 'run_tests'));
  return renderHtmlWithCsp(c, renderMasksSettings(masks, new Date(), session, projectNames, c.req.query('done'), isDeletable, isViewer));
});

/** The regions that a person sees. They can delete their own, and those of a project where they may run tests. */
async function regionsOf(store: Store, userId: string) {
  const masks = await store.listVisibleMasks(userId);
  const projects = await store.getProjects([...new Set(masks.flatMap((m) => m.scope ?? []))]);
  const roles = new Map((projects.length > 0 ? await store.listTeamsForUser(userId) : []).map((team) => [team.id, team.role]));
  const isDeletable = ({ scope }: IgnoreMask): boolean => {
    const project = projects.find((p) => p.id === scope);
    const role = project && roles.get(project.teamId);
    return !project || (role !== undefined && can(role, 'run_tests'));
  };
  return { masks, projectNames: Object.fromEntries(projects.map((p) => [p.id, p.name])), isDeletable };
}

// GET /dashboard/settings/masks/:id/delete — ask before deleting.
sessionDashboardRoutes.get('/settings/masks/:id/delete', async (c) => {
  const session = await resolveDashboardSession(c);
  if (!session.ok) return session.rateLimited ?? loginPage(c);
  const { masks, isDeletable } = await regionsOf(session.store, session.userId);
  const mask = masks.find((m) => m.id === c.req.param('id'));
  if (!mask) return notFound(c, 'Region');
  if (!isDeletable(mask)) return refuse(c, 403, { error: ONLY_LOOK });
  return renderHtmlWithCsp(
    c,
    renderConfirmDelete(
      {
        title: 'Delete this ignored region?',
        consequence: `Future comparisons of ${isolate(mask.route)} at ${mask.viewport}px include its ${mask.width}×${mask.height}px again.`,
        action: c.req.path,
        cancelHref: '/dashboard/settings/masks',
      },
      session,
    ),
  );
});

// POST /dashboard/settings/masks/:id/delete — remove a saved mask.
sessionDashboardRoutes.post('/settings/masks/:id/delete', async (c) => {
  const session = await resolveDashboardSession(c);
  if (!session.ok) return session.rateLimited ?? c.redirect('/dashboard', 302);
  const csrfRejection = await verifyDashboardCsrf(c, session.sessionCookie);
  if (csrfRejection) return csrfRejection;
  const { masks, isDeletable } = await regionsOf(session.store, session.userId);
  // One that is gone already was deleted by a second click, or by somebody else.
  const mask = masks.find((m) => m.id === c.req.param('id'));
  if (mask && !isDeletable(mask)) return refuse(c, 403, { error: ONLY_LOOK });
  if (mask) await session.store.deleteMask(mask.id, mask.userId);
  return c.redirect('/dashboard/settings/masks?done=region-deleted#title', 302);
});

/** The API keys page, with the key that was just created or what was wrong with the form. */
async function keysPage(
  c: Context<{ Bindings: Bindings }>,
  { userId, store, csrfToken }: SignedIn,
  status: ContentfulStatusCode = 200,
  about: { created?: { name: string; apiKey: string }; problem?: FormProblem; done?: string } = {},
): Promise<Response> {
  const cspNonce = about.created && generateCspNonce();
  if (about.created) c.header('Cache-Control', 'no-store');
  const html = renderApiKeys(await store.listApiKeys(userId), new Date(), { csrfToken, cspNonce }, about);
  return renderHtmlWithCsp(c, html, status, cspNonce);
}

// GET /dashboard/settings/keys — list the API keys.
sessionDashboardRoutes.get('/settings/keys', async (c) => {
  const session = await resolveDashboardSession(c);
  if (!session.ok) return session.rateLimited ?? loginPage(c);
  return keysPage(c, session, 200, { done: c.req.query('done') });
});

// POST /dashboard/settings/keys — create one and show it, this once.
sessionDashboardRoutes.post('/settings/keys', async (c) => {
  const session = await resolveDashboardSession(c);
  if (!session.ok) return session.rateLimited ?? c.redirect(c.req.path, 302);
  const form = await c.req.parseBody();
  const csrfRejection = await verifyDashboardCsrf(c, session.sessionCookie, form[CSRF_FIELD]);
  if (csrfRejection) return csrfRejection;
  const sendBack = (status: ContentfulStatusCode, error: string, field?: string) =>
    refuse(c, status, { error }, () => keysPage(c, session, status, { problem: { error, field, values: typedValues(form) } }));

  const { userId, store } = session;
  if (await store.accountWritesClosed(userId)) return sendBack(409, 'Account erasure is in progress');
  const name = String(form.name ?? '').trim();
  if (!name) return sendBack(400, 'Enter a name.', 'name');
  if (name.length > 100) return sendBack(400, 'Name must be 100 characters or fewer', 'name');
  const issued = await issueApiKey(store, userId, name);
  if (!issued) return sendBack(409, `No key was created, because an account can have up to ${MAX_KEYS_PER_USER}.`);
  return keysPage(c, session, 200, { created: { name, apiKey: issued.apiKey } });
});

const ownKey = async ({ store, userId }: SignedIn, id: string) =>
  (await store.listApiKeys(userId)).find((key) => keyId(key.keyHash) === id);

// GET /dashboard/settings/keys/:id/delete — ask before revoking.
sessionDashboardRoutes.get('/settings/keys/:id/delete', async (c) => {
  const session = await resolveDashboardSession(c);
  if (!session.ok) return session.rateLimited ?? loginPage(c);
  const key = await ownKey(session, c.req.param('id'));
  if (!key) return notFound(c, 'API key');
  return renderHtmlWithCsp(
    c,
    renderConfirmDelete(
      {
        title: `Revoke ${key.name}?`,
        consequence: `Everything that uses this key stops working at once. It was ${key.lastUsedAt ? `last used ${relativeTime(key.lastUsedAt)}` : 'never used'}. This cannot be undone.`,
        action: c.req.path,
        cancelHref: '/dashboard/settings/keys',
        button: 'Revoke',
      },
      session,
    ),
  );
});

// POST /dashboard/settings/keys/:id/delete — revoke a key.
sessionDashboardRoutes.post('/settings/keys/:id/delete', async (c) => {
  const session = await resolveDashboardSession(c);
  if (!session.ok) return session.rateLimited ?? c.redirect('/dashboard', 302);
  const csrfRejection = await verifyDashboardCsrf(c, session.sessionCookie);
  if (csrfRejection) return csrfRejection;
  const key = await ownKey(session, c.req.param('id'));
  if (key) await session.store.deleteApiKey(key.keyHash, session.userId);
  return c.redirect('/dashboard/settings/keys?done=key-revoked#title', 302);
});

// GET /dashboard/runs/:runId/attachments — attachments index (Task 15.6).
sessionDashboardRoutes.get('/runs/:runId/attachments', async (c) => {
  const session = await resolveDashboardSession(c);
  if (!session.ok) return session.rateLimited ?? loginPage(c);
  const { userId, store } = session;
  const runId = c.req.param('runId');
  if (!(await isRunAccessibleByUser(store, runId, userId))) {
    return notFound(c, 'Run');
  }
  const attachments = await store.listAttachments(runId);
  return renderHtmlWithCsp(c, renderRunAttachments(runId, attachments, session));
});

// POST /dashboard/runs/:runId/attachments — upload an attachment (multipart).
// Used by the runner / tests to register trace bundles, DOM snapshots, logs.
sessionDashboardRoutes.post('/runs/:runId/attachments', async (c) => {
  const session = await resolveDashboardSession(c);
  if (!session.ok) return session.rateLimited ?? c.json({ error: 'Unauthorized' }, 401);
  const originRejection = await checkSameOriginHeaders(c);
  if (originRejection) return originRejection;

  const { userId, sessionCookie, store } = session;
  const runId = c.req.param('runId');
  if (!(await isRunAccessibleByUser(store, runId, userId))) return c.json({ error: 'Run not found' }, 404);
  if (!(await canUserMutateRun(store, runId, userId))) return c.json({ error: 'Forbidden' }, 403);
  if (await store.accountWritesClosed(userId)) {
    return c.json({ error: 'Account erasure is in progress' }, 409);
  }

  // Enforce attachment size cap BEFORE buffering the multipart body into isolate RAM.
  const contentLengthHeader = c.req.header('content-length');
  if (contentLengthHeader !== null && contentLengthHeader !== undefined) {
    const contentLength = Number(contentLengthHeader);
    if (Number.isFinite(contentLength) && contentLength > MAX_ATTACHMENT_BYTES + 64 * 1024) {
      return c.json(
        { error: `Attachment exceeds maximum size of ${MAX_ATTACHMENT_BYTES} bytes` },
        413,
      );
    }
  }

  const form = await c.req.parseBody();
  const csrfRejection = await verifyDashboardCsrf(c, sessionCookie, form[CSRF_FIELD]);
  if (csrfRejection) return csrfRejection;

  const existingAttachments = await store.listAttachments(runId);
  if (existingAttachments.length >= MAX_ATTACHMENTS_PER_RUN) {
    return c.json(
      { error: `Maximum ${MAX_ATTACHMENTS_PER_RUN} attachments per run reached` },
      400,
    );
  }

  const kindRaw = String(form.kind ?? 'other');
  const allowedKinds = ['trace', 'dom-snapshot', 'console-log', 'video', 'other'] as const;
  const kind = (allowedKinds as readonly string[]).includes(kindRaw)
    ? (kindRaw as (typeof allowedKinds)[number])
    : 'other';
  const file = form.file as unknown as File | string | undefined;
  if (!file || typeof file === 'string') return c.json({ error: 'Missing file' }, 400);
  const name = sanitizeDownloadFilename(
    String(form.name ?? file.name ?? 'attachment'),
  );
  if (typeof file.size === 'number' && file.size > MAX_ATTACHMENT_BYTES) {
    return c.json(
      { error: `Attachment exceeds maximum size of ${MAX_ATTACHMENT_BYTES} bytes` },
      413,
    );
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.byteLength > MAX_ATTACHMENT_BYTES) {
    return c.json(
      { error: `Attachment exceeds maximum size of ${MAX_ATTACHMENT_BYTES} bytes` },
      413,
    );
  }

  const blobs = getScreenshotStore(c.env?.SCREENSHOTS as R2Bucket | undefined);
  const r2Key = `${userId}/${runId}/attachments/${crypto.randomUUID()}-${name.replace(/[^a-zA-Z0-9._-]+/g, '_')}`;
  await blobs.put(r2Key, bytes);

  const att = {
    id: crypto.randomUUID(),
    runId,
    kind,
    name,
    r2Key,
    contentType: (file as { type?: string }).type || undefined,
    sizeBytes: bytes.byteLength,
    createdAt: new Date().toISOString(),
  };
  try {
    await store.addAttachment(att);
  } catch (err) {
    await blobs.delete(r2Key).catch(() => undefined);
    throw err;
  }
  return c.json({ ok: true, attachment: att });
});

// GET /dashboard/runs/:runId/attachments/:id/download — stream R2 bytes back.
sessionDashboardRoutes.get('/runs/:runId/attachments/:id/download', async (c) => {
  const session = await resolveDashboardSession(c);
  if (!session.ok) return session.rateLimited ?? signInFirst(c);
  const { userId, store } = session;
  const runId = c.req.param('runId');
  if (!(await isRunAccessibleByUser(store, runId, userId))) return missing(c, 'Run');
  const att = await store.getAttachment(c.req.param('id'));
  if (!att || att.runId !== runId) return missing(c, 'Attachment');
  const blobs = getScreenshotStore(c.env?.SCREENSHOTS as R2Bucket | undefined);
  const bytes = await blobs.get(att.r2Key);
  if (!bytes) return missing(c, 'Attachment');
  return c.body(bytes as unknown as ArrayBuffer, 200, {
    'Content-Type': safeDownloadContentType(att.contentType),
    'Content-Disposition': attachmentDisposition(att.name),
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, max-age=3600',
  });
});

// GET /dashboard/screenshots/:runId/:id/raw — session-authed raw image bytes.
sessionDashboardRoutes.get('/screenshots/:runId/:id/raw', async (c) => {
  const session = await resolveDashboardSession(c, imageRateLimiter);
  if (!session.ok) return session.rateLimited ?? signInFirst(c);
  const { userId, store } = session;
  const runId = c.req.param('runId');
  const id = c.req.param('id');
  if (!(await isRunAccessibleByUser(store, runId, userId))) {
    return missing(c, 'Run');
  }
  const shots = await store.listScreenshots(runId);
  const meta = shots.find((s) => s.id === id);
  if (!meta) return missing(c, 'Screenshot');

  const blobs = getScreenshotStore(c.env?.SCREENSHOTS as R2Bucket | undefined);
  const bytes = await blobs.get(meta.r2Key);
  if (!bytes) return missing(c, 'Screenshot');

  return c.body(bytes as unknown as ArrayBuffer, 200, {
    'Content-Type': 'image/png',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, max-age=86400',
  });
});
