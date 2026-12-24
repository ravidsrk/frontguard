/**
 * GitHub OAuth routes (Task 5.3).
 *
 * - `GET /auth/github`          → redirects to GitHub's authorize page.
 * - `GET /auth/github/callback` → exchanges the code, upserts the user, mints
 *   an initial API key, and returns it (shown once).
 *
 * These routes are mounted before the `/v1/*` auth guard so a brand-new user
 * can bootstrap their first key.
 *
 * @module routes/auth
 */

import { Hono, type Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { Bindings } from '../db/factory.js';
import { getStore, isProduction } from '../db/factory.js';
import type { Store } from '../db/store.js';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import {
  buildAuthorizeUrl,
  exchangeCodeForToken,
  fetchGitHubUser,
  type GitHubOAuthConfig,
} from '../auth/github.js';
import { generateApiKey, hashKey } from '../auth/keys.js';
import {
  createSessionCookie,
  CSRF_FIELD,
  CSRF_HEADER,
  SESSION_COOKIE,
  SESSION_MAX_AGE,
  sessionSecret,
  verifyCsrfToken,
  verifySessionCookie,
} from '../auth/session.js';
import { escapeHtml, messagePage, noticePage, wantsHtml } from '../message-page.js';
import { signInHref } from '../dashboard/render.js';
import { clientIpFromHeaders, enforceRateLimit } from '../rate-limit.js';

type Variables = { store: Store };

export const authRoutes = new Hono<{ Bindings: Bindings; Variables: Variables }>();

// Rate limit auth endpoints per client IP to throttle OAuth / logout abuse.
authRoutes.use('*', async (c, next) => {
  const ip = clientIpFromHeaders((name) => c.req.header(name));
  const blocked = enforceRateLimit(c, `auth:${ip}`);
  if (blocked) return blocked;
  await next();
});

/** Validates that a post-login redirect target stays strictly under `/dashboard`. */
function isSafeDashboardRedirect(value: string | undefined): value is string {
  if (!value) return false;
  if (value !== '/dashboard' && !value.startsWith('/dashboard/')) return false;
  if (value.startsWith('//') || value.includes('\\') || /[\r\n\x00-\x1f]/.test(value)) return false;
  return true;
}

/** Resolves OAuth config from env, or null if not configured. */
function oauthConfig(env: Bindings | undefined): GitHubOAuthConfig | null {
  if (!env?.GITHUB_CLIENT_ID || !env?.GITHUB_CLIENT_SECRET) return null;
  return {
    clientId: env.GITHUB_CLIENT_ID,
    clientSecret: env.GITHUB_CLIENT_SECRET,
    redirectUri: `${env.API_BASE_URL ?? ''}/auth/github/callback`,
  };
}

/** Short-lived cookie that remembers a post-login redirect target. */
const REDIRECT_COOKIE = 'fg_oauth_redirect';
/** Short-lived cookie holding the OAuth `state` for CSRF verification. */
const STATE_COOKIE = 'fg_oauth_state';

/** Starts the state of a sign-in for an API key. It comes back in the address, so it outlives the cookies. */
const KEY_STATE = 'key-';

/** Says why nobody was signed in, and leads a person to another try for the page or the key they wanted. */
function signInFailed(c: Context, status: ContentfulStatusCode, error: string, message: string): Response {
  if (!wantsHtml(c)) return c.json({ error }, status);
  const wanted = getCookie(c, REDIRECT_COOKIE);
  let href = signInHref('/dashboard');
  if (isSafeDashboardRedirect(wanted)) href = signInHref(wanted);
  else if (c.req.query('state')?.startsWith(KEY_STATE)) href = '/auth/github';
  return messagePage(c, 'You are not signed in', message, status, { href, label: 'Sign in with GitHub' });
}

const notConfigured = (c: Context): Response =>
  wantsHtml(c)
    ? messagePage(c, 'Sign-in is not set up', 'Whoever runs this server has to set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET.', 501)
    : c.json({ error: 'GitHub OAuth is not configured' }, 501);

// GET /auth/github — kick off the OAuth flow.
authRoutes.get('/github', (c) => {
  const config = oauthConfig(c.env);
  if (!config) return notConfigured(c);
  // A random state mitigates CSRF. We persist it in an httpOnly cookie and
  // require an exact match on the callback to reject forged/replayed logins.
  const redirect = c.req.query('redirect');
  const toDashboard = isSafeDashboardRedirect(redirect);
  const state = `${toDashboard ? '' : KEY_STATE}${crypto.randomUUID()}`;
  setCookie(c, STATE_COOKIE, state, {
    httpOnly: true,
    sameSite: 'Lax',
    path: '/',
    maxAge: 600,
    secure: isProduction(c.env),
  });
  // Remember a validated post-login redirect (e.g. the dashboard) across the round-trip.
  if (toDashboard) {
    setCookie(c, REDIRECT_COOKIE, redirect, {
      httpOnly: true,
      sameSite: 'Lax',
      path: '/',
      maxAge: 600,
      secure: isProduction(c.env),
    });
  } else {
    // Without this, a sign-in that was never finished would send this one to the dashboard.
    deleteCookie(c, REDIRECT_COOKIE, { path: '/' });
  }
  return c.redirect(buildAuthorizeUrl(config, state));
});

// GET /auth/github/callback — complete the flow and mint a key.
authRoutes.get('/github/callback', async (c) => {
  const config = oauthConfig(c.env);
  if (!config) return notConfigured(c);

  const code = c.req.query('code');
  if (!code) {
    const refused = c.req.query('error');
    return signInFailed(
      c,
      400,
      refused ? `GitHub refused the sign-in: ${refused}` : 'Missing code parameter',
      refused === 'access_denied' ? 'The sign-in was cancelled on GitHub.' : 'GitHub did not confirm the sign-in. Please try again.',
    );
  }

  // CSRF: the returned state must match the cookie we set in GET /auth/github.
  const returnedState = c.req.query('state');
  const expectedState = getCookie(c, STATE_COOKIE);
  deleteCookie(c, STATE_COOKIE, { path: '/' });
  if (!expectedState || !returnedState || returnedState !== expectedState) {
    return signInFailed(c, 403, 'Invalid OAuth state', 'This sign-in took too long or was started in another browser. Please try again.');
  }

  let token: string;
  let ghUser;
  try {
    token = await exchangeCodeForToken(config, code);
    ghUser = await fetchGitHubUser(token);
  } catch (err) {
    return signInFailed(
      c,
      502,
      err instanceof Error ? err.message : 'OAuth failed',
      'GitHub did not answer as expected. Please try again in a minute.',
    );
  }

  const store = getStore(c.env);
  const githubId = String(ghUser.id);
  let user = await store.getUserByGithubId(githubId);
  if (!user) {
    user = {
      id: crypto.randomUUID(),
      githubId,
      githubLogin: ghUser.login,
      email: ghUser.email ?? undefined,
      plan: 'free',
      createdAt: new Date().toISOString(),
    };
    await store.createUser(user);
  } else {
    await store.updateUserIdentity(user.id, {
      githubLogin: ghUser.login,
      email: user.email ?? ghUser.email ?? undefined,
    });
    user = {
      ...user,
      githubLogin: ghUser.login,
      email: user.email ?? ghUser.email ?? undefined,
    };
  }

  // If this login was initiated for the browser dashboard, set a session cookie
  // and redirect there instead of returning JSON. The redirect target is read
  // from the query param or the short-lived cookie set in GET /auth/github.
  const redirect = c.req.query('redirect') ?? getCookie(c, REDIRECT_COOKIE);
  deleteCookie(c, REDIRECT_COOKIE, { path: '/' });
  if (isSafeDashboardRedirect(redirect)) {
    const value = await createSessionCookie(user.id, sessionSecret(c.env));
    setCookie(c, SESSION_COOKIE, value, {
      httpOnly: true,
      sameSite: 'Lax',
      path: '/',
      maxAge: SESSION_MAX_AGE,
      secure: isProduction(c.env),
    });
    return c.redirect(redirect, 302);
  }

  // JSON/CLI bootstrap: mint at most one default key per user. Dashboard
  // sessions rely on the HMAC cookie — no throwaway keys on browser login.
  const existingKeys = await store.listApiKeys(user.id);
  let apiKey: string | undefined;
  if (existingKeys.length === 0) {
    apiKey = generateApiKey();
    await store.createApiKey({
      keyHash: await hashKey(apiKey),
      userId: user.id,
      name: 'Default (created via GitHub login)',
      createdAt: new Date().toISOString(),
    });
  }

  if (wantsHtml(c)) return keyPage(c, ghUser.login, apiKey);
  return c.json({
    user: { id: user.id, login: ghUser.login, email: user.email },
    ...(apiKey
      ? {
          apiKey,
          note: 'Store this key securely — it will not be shown again.',
        }
      : {
          note: 'You already have an API key. Use your existing key or create one via POST /v1/keys.',
        }),
    mode: isProduction(c.env) ? 'production' : 'dev',
  });
});

/** For a person who came for an API key: the new one, once. */
const keyPage = (c: Context, login: string, apiKey?: string): Response =>
  noticePage(c, {
    title: apiKey ? 'Your API key' : 'You already have an API key',
    message: apiKey
      ? `You are ${login} on GitHub. Copy this key now, it is not shown again.`
      : `You are ${login} on GitHub. Use the key you have, or create another one with it: POST /v1/keys.`,
    action: apiKey ? `<p><code>${escapeHtml(apiKey)}</code></p>` : '',
    home: '/dashboard',
  });

/** A sign-out that did not come from a page of this site, or from one that is out of date. */
const signOutRefused = (c: Context, error: string): Response =>
  wantsHtml(c)
    ? messagePage(c, 'You are still signed in', 'This request did not come from a current page of the dashboard. Open the dashboard and sign out there.', 403)
    : c.json({ error }, 403);

// POST /auth/logout — clear the browser session cookie (CSRF-protected).
authRoutes.post('/logout', async (c) => {
  const secFetchSite = c.req.header('sec-fetch-site');
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    return signOutRefused(c, 'Cross-site logout request rejected');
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
      return signOutRefused(c, 'Cross-origin logout request rejected');
    }
  }

  const sessionCookie = getCookie(c, SESSION_COOKIE);
  if (sessionCookie) {
    const secret = sessionSecret(c.env);
    const uid = await verifySessionCookie(sessionCookie, secret);
    if (uid) {
      let csrfToken = c.req.header(CSRF_HEADER);
      if (!csrfToken) {
        const ct = c.req.header('content-type') ?? '';
        if (ct.includes('application/x-www-form-urlencoded') || ct.includes('multipart/form-data')) {
          const body = await c.req.parseBody().catch(() => ({}));
          const raw = (body as Record<string, unknown>)[CSRF_FIELD];
          if (typeof raw === 'string') csrfToken = raw;
        } else if (ct.includes('application/json')) {
          const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
          if (typeof body[CSRF_FIELD] === 'string') csrfToken = body[CSRF_FIELD];
        }
      }
      if (!csrfToken || !(await verifyCsrfToken(sessionCookie, csrfToken, secret))) {
        return signOutRefused(c, 'Invalid or missing CSRF token');
      }
    }
  }

  deleteCookie(c, SESSION_COOKIE, {
    path: '/',
    httpOnly: true,
    sameSite: 'Lax',
    secure: isProduction(c.env),
  });

  const accept = c.req.header('accept') ?? '';
  if (accept.includes('application/json')) {
    return c.json({ loggedOut: true });
  }
  return c.redirect('/dashboard', 302);
});
