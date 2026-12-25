/** Whatever somebody sends, the answer is never that the server has failed. */
import { afterEach, beforeEach, describe as describeBase, expect, it, vi } from 'vitest';
import { createCsrfToken, createSessionCookie, CSRF_HEADER } from '../src/auth/session.js';
import { hashKey } from '../src/auth/keys.js';
import { BoundedRateLimiter } from '../src/rate-limit.js';
import { app } from '../src/index.js';
import { makeMonitor, makeRun, result, SESSION_SECRET, setupApp } from './helpers/d1-app.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const describe = nodeSqliteAvailable ? describeBase : describeBase.skip;
const at = '2026-01-01T00:00:00Z';
const BODIES = ['null', '[]', '"text"', '7', 'true', '{', '', '{"diff_ids":{"a":1},"hashes":{"length":1e9},"name":null,"url":7,"routes":null}'];
const QUERY = ['1e99', '-1e99', 'NaN', '9007199254740993', '1.5', '[]', '%00', '-1'].map((v) =>
  ['offset', 'limit', 'month', 'teamId', 'status', 'attempts', 'sort', 'done', 'saved', 'invite', 'redirect'].map((name) => `${name}=${v}`).join('&'),
);

/** Each route once, with things that exist in its place. */
const ROUTES = [...new Set(app.routes.filter(({ method, path }) => method !== 'ALL' && !path.includes('*')).map(({ method, path }) => `${method} ${path}`))].map((route) => {
  const [method, path] = route.split(' ') as [string, string];
  const ids: Record<string, string> = { teamId: 't', projectId: 'p', runId: 'r', userId: 'bob', memberId: 'bob' };
  const filled = path.replace(/:(\w+)(\{[^}]*\})?\??/g, (_all, name: string) => ids[name] ?? (path.includes('/teams/') ? 't' : path.includes('/monitors/') ? 'm' : 'r'));
  return { method, path: filled };
});

describe('odd input', () => {
  let env: object;
  let headers: Record<string, string>;
  const failures = async (requests: Array<{ method: string; path: string; body?: string }>) => {
    const failed: string[] = [];
    for (const { method, path, body } of requests) {
      const res = await app.request(path, { method, headers: { ...headers, 'Content-Type': 'application/json' }, ...(body === undefined || method === 'GET' ? {} : { body }) }, env);
      await res.arrayBuffer();
      if (res.status === 500) failed.push(`${method} ${path} ${body ?? ''}`);
    }
    return failed;
  };

  beforeEach(async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(BoundedRateLimiter.prototype, 'check').mockReturnValue({ allowed: true, limit: 1, remaining: 1, resetAt: Date.now() + 1000 });
    vi.stubGlobal('fetch', async () => new Response('', { status: 404 }));
    const ctx = await setupApp();
    // Only there does a key stand for its owner.
    env = { ...ctx.env, ENVIRONMENT: 'production' };
    await ctx.store.createApiKey({ keyHash: await hashKey('fg_ann'), userId: 'ann', name: 'k', createdAt: at });
    await ctx.store.createMonitor(makeMonitor({ projectId: 'p' }));
    await ctx.store.createRun(makeRun('r', { projectId: 'p', status: 'completed', results: [result('/', 'regression')] }), 'ann');
    const cookie = await createSessionCookie('ann', SESSION_SECRET);
    headers = { Authorization: 'Bearer fg_ann', Cookie: `fg_session=${cookie}`, [CSRF_HEADER]: await createCsrfToken(cookie, SESSION_SECRET) };
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('knows the routes', () => expect(ROUTES.length).toBeGreaterThan(60));

  it('as JSON is refused', async () => {
    // Deleting comes last, because the others need what it deletes.
    const changing = ROUTES.filter(({ method }) => method !== 'GET').sort((a, b) => Number(a.method === 'DELETE') - Number(b.method === 'DELETE'));
    expect(await failures(BODIES.flatMap((body) => changing.filter(({ method }) => method !== 'DELETE').map((route) => ({ ...route, body }))))).toEqual([]);
    // The browser has no key and no token.
    delete headers[CSRF_HEADER];
    expect(await failures(BODIES.flatMap((body) => changing.map((route) => ({ ...route, body }))))).toEqual([]);
  }, 60_000);

  it('in the address is refused', async () => {
    expect(await failures(QUERY.flatMap((query) => ROUTES.filter(({ method }) => method === 'GET').map(({ method, path }) => ({ method, path: `${path}?${query}` }))))).toEqual([]);
  }, 60_000);
});
