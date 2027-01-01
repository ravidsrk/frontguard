/** A person in a browser gets a page, never JSON, and a client of the API gets JSON as before. */
import { afterEach, describe, expect, it } from 'vitest';
import { app } from '../src/index.js';
import { getMemoryStore, resetMemoryStore } from '../src/db/factory.js';
import { createSessionCookie, sessionSecret } from '../src/auth/session.js';

const BROWSER = { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' };
const OAUTH = { GITHUB_CLIENT_ID: 'cid', GITHUB_CLIENT_SECRET: 'secret', API_BASE_URL: 'https://api.example' };
const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
  resetMemoryStore();
});

async function pageOf(res: Response, status: number): Promise<string> {
  expect(res.headers.get('content-type')).toContain('text/html');
  expect(res.status).toBe(status);
  const html = await res.text();
  expect(html).toContain('<h1>');
  return html;
}

const get = (path: string, env = {}, cookie = '') => app.request(path, { headers: { ...BROWSER, ...(cookie ? { Cookie: cookie } : {}) } }, env);

/** Signs in up to the point where GitHub returns. */
async function start(redirect?: string) {
  const res = await get(`/auth/github${redirect ? `?redirect=${redirect}` : ''}`, OAUTH);
  const cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  return { cookie, state: new URL(res.headers.get('location')!).searchParams.get('state')! };
}

const github = (user: object) =>
  (async (url: string) => Response.json(String(url).includes('access_token') ? { access_token: 't' } : user)) as typeof fetch;

describe('signing in with GitHub', () => {
  it('leads a person who cancelled back to signing in, to the page they wanted', async () => {
    const { cookie, state } = await start('/dashboard/runs/r1');
    const html = await pageOf(await get(`/auth/github/callback?error=access_denied&state=${state}`, OAUTH, cookie), 400);
    expect(html).toContain('You are not signed in');
    expect(html).toContain('href="/auth/github?redirect=/dashboard/runs/r1"');
  });

  it('offers another try when the state is too old, the code is missing or GitHub does not answer', async () => {
    const old = await pageOf(await get('/auth/github/callback?code=x&state=old', OAUTH), 403);
    expect(old).toContain('href="/auth/github?redirect=/dashboard"');
    await pageOf(await get('/auth/github/callback', OAUTH), 400);

    globalThis.fetch = (async () => new Response('no', { status: 500 })) as typeof fetch;
    const { cookie, state } = await start('/dashboard');
    await pageOf(await get(`/auth/github/callback?code=x&state=${state}`, OAUTH, cookie), 502);
  });

  it('leads a person who came for an API key back to the key, not to the dashboard', async () => {
    const { cookie, state } = await start();
    const callback = `/auth/github/callback?error=access_denied&state=${state}`;
    expect(await pageOf(await get(callback, OAUTH, cookie), 400)).toContain('href="/auth/github"');
    // The cookies are gone after ten minutes.
    const late = `/auth/github/callback?code=x&state=${state}`;
    expect(await pageOf(await get(late, OAUTH), 403)).toContain('href="/auth/github"');
  });

  it('does not take the page of an earlier sign-in that was not finished', async () => {
    globalThis.fetch = github({ id: 6, login: 'early', email: 'e@example.com' });
    const earlier = await start('/dashboard');
    const { cookie, state } = await start();
    const res = await get(`/auth/github/callback?code=x&state=${state}`, OAUTH, `${earlier.cookie}; ${cookie}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('location')).toBeNull();
  });

  it('says that sign-in is not set up', async () => {
    expect(await pageOf(await get('/auth/github'), 501)).toContain('GITHUB_CLIENT_ID');
    await pageOf(await get('/auth/github/callback?code=x'), 501);
  });

  it('shows a new API key once, readable and never cached', async () => {
    globalThis.fetch = github({ id: 5, login: 'mona', email: 'm@example.com' });
    const first = await start();
    const res = await get(`/auth/github/callback?code=x&state=${first.state}`, OAUTH, first.cookie);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await pageOf(res, 200)).toMatch(/<code[^>]*>fg_[\w-]+<\/code>/);

    const second = await start();
    const again = await pageOf(await get(`/auth/github/callback?code=y&state=${second.state}`, OAUTH, second.cookie), 200);
    expect(again).toContain('You already have an API key');
    expect(again).toContain('href="/auth/github?redirect=/dashboard/settings/keys"');
    expect(again).not.toMatch(/fg_[\w-]{20}/);
  });

  it('explains a sign-out that was refused', async () => {
    const res = await app.request('/auth/logout', { method: 'POST', headers: { ...BROWSER, 'Sec-Fetch-Site': 'cross-site' } });
    await pageOf(res, 403);
  });
});

describe('other addresses', () => {
  it('leads from the root to the dashboard', async () => {
    const res = await get('/');
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/dashboard');
    expect((await app.request('/')).status).toBe(404);
  });

  it('has a page for unknown addresses, while the API keeps JSON', async () => {
    await pageOf(await get('/nothing/here'), 404);
    const api = await app.request('/v1/nothing', { headers: { ...BROWSER, Authorization: 'Bearer k' } });
    expect(await api.json()).toEqual({ error: 'Not found' });
  });

  it('says when a production server lacks a setting', async () => {
    const env = { ENVIRONMENT: 'production', DB: {} };
    expect(await pageOf(await get('/dashboard', env), 503)).toContain('DASHBOARD_SESSION_SECRET');
    expect(await pageOf(await get('/dashboard', { ENVIRONMENT: 'production' }), 503)).toContain('database');
  });

  it('has a page for pictures and attachments that are gone, and for people who are signed out', async () => {
    const store = getMemoryStore();
    await store.createUser({ id: 'u', githubId: '1', githubLogin: 'u', plan: 'free', createdAt: new Date().toISOString() });
    await store.createRun({ id: 'r', userId: 'u', status: 'completed', url: 'https://a.example', createdAt: new Date().toISOString() } as never);
    const cookie = `fg_session=${await createSessionCookie('u', sessionSecret({}))}`;
    for (const path of ['/dashboard/screenshots/r/x/raw', '/dashboard/screenshots/none/x/raw', '/dashboard/runs/r/attachments/x/download', '/dashboard/runs/none/attachments/x/download']) {
      expect(await pageOf(await get(path, {}, cookie), 404), path).toContain('not found');
      expect(await pageOf(await get(path), 401), path).toContain(`redirect=${path}`);
      expect((await app.request(path)).headers.get('content-type'), path).toContain('json');
    }
  });
});
