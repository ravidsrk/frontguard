/** A body with a typing mistake is refused. It would otherwise count as an empty one, which approves, snoozes or changes nothing (R-806). */
import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe as describeBase, expect, it, vi } from 'vitest';
import { hashKey } from '../src/auth/keys.js';
import { createCsrfToken, createSessionCookie, CSRF_HEADER } from '../src/auth/session.js';
import type { Bindings } from '../src/db/factory.js';
import { app } from '../src/index.js';
import { NOT_JSON } from '../src/json-body.js';
import { BoundedRateLimiter } from '../src/rate-limit.js';
import { makeMonitor, makeRun, result, SESSION_SECRET, setupApp } from './helpers/d1-app.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const describe = nodeSqliteAvailable ? describeBase : describeBase.skip;

/** The routes of the API that do not read JSON. A new route is expected to, or is listed here. */
const NO_JSON = [
  'PUT /v1/cas/blobs/:sha256', // an image
  'POST /v1/billing/webhook', // its signature is checked first
  'POST /v1/monitors/:id/test-alert',
];
const ROUTES = [...new Set(app.routes.map(({ method, path }) => `${method} ${path}`))].filter((route) => /^(POST|PUT|PATCH) \/v1\/[^*]*$/.test(route) && !NO_JSON.includes(route));
const IDS: Record<string, string> = { teamId: 't', projectId: 'p', runId: 'r', userId: 'bob' };
const fill = (path: string) => path.replace(/:(\w+)(\{[^}]*\})?/g, (_all, name: string) => IDS[name] ?? (path.includes('/teams/') ? 't' : 'm'));

describe('a body that is not JSON', () => {
  let ctx: Awaited<ReturnType<typeof setupApp>>;
  const send = (method: string, path: string, body: string, headers: Record<string, string> = { Authorization: 'Bearer fg_ann' }) =>
    app.request(path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body }, {
      ...ctx.env, ENVIRONMENT: 'production', STRIPE_SECRET_KEY: 'sk_test_stubbed', STRIPE_WEBHOOK_SECRET: 'x', VERCEL_INTEGRATION_SECRET: 'v',
    } as Bindings);

  beforeEach(async () => {
    vi.stubGlobal('fetch', async () => new Response('', { status: 404 }));
    vi.spyOn(BoundedRateLimiter.prototype, 'check').mockReturnValue({ allowed: true, limit: 1, remaining: 1, resetAt: Date.now() + 1000 });
    ctx = await setupApp();
    await ctx.store.createApiKey({ keyHash: await hashKey('fg_ann'), userId: 'ann', name: 'k', createdAt: '2026-01-01T00:00:00Z' });
    await ctx.store.createMonitor(makeMonitor({ projectId: 'p' }));
    await ctx.store.createRun(makeRun('r', { projectId: 'p', status: 'completed', results: [result('/', 'new')] }), 'ann');
    await ctx.store.addScreenshot({ id: 'c', runId: 'r', route: '/', viewport: 1440, browser: 'chromium', type: 'current', r2Key: 'k', createdAt: '2026-01-01T00:00:00Z' });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('is looked for on every route that the contract gives a JSON body', () => {
    const { paths } = JSON.parse(readFileSync(new URL('../src/openapi.json', import.meta.url), 'utf8')) as { paths: Record<string, Record<string, { requestBody?: { content: object } }>> };
    const withJson = Object.entries(paths).flatMap(([path, methods]) =>
      Object.entries(methods).flatMap(([method, { requestBody }]) => (requestBody && 'application/json' in requestBody.content ? `${method.toUpperCase()} ${path.replace(/\{(\w+)\}/g, ':$1')}` : [])));
    expect(withJson.length).toBeGreaterThan(12);
    expect(withJson.filter((route) => !ROUTES.includes(route))).toEqual([]);
  });

  it.each(ROUTES)('%s refuses it and says why', async (route) => {
    const [method, path] = route.split(' ') as [string, string];
    for (const body of ['{"confirmHumanReview": false,}', '{', 'text', '{} {}']) {
      const res = await send(method, fill(path), body, { Authorization: 'Bearer fg_ann', 'X-Vercel-Integration-Secret': 'v' });
      const answer = await res.json();
      expect(answer, `${body} ${res.status}`).toMatchObject({ error: NOT_JSON });
      expect(path.endsWith('/validate') ? (answer as { status: number }).status : res.status).toBe(400);
    }
  });

  it('saves no baseline, and stops or snoozes no monitor', async () => {
    await send('POST', '/v1/baselines/r/approve', '{"confirmHumanReview": false,}');
    expect((await ctx.store.getRun('r'))!.baselinesApproved).toBeFalsy();
    await send('POST', '/v1/monitors/m/snooze', '{"hours": 0,}');
    expect((await ctx.store.getAlertState('m'))?.snoozedUntil).toBeUndefined();
    // Nor does a mistyped option.
    const res = await send('POST', '/v1/baselines/r/approve', '{"confirmHumanReveiw": false}');
    expect([res.status, await res.json()]).toEqual([400, { error: 'Invalid approval options', details: { confirmHumanReveiw: ['There is no such field'] } }]);
    expect((await ctx.store.getRun('r'))!.baselinesApproved).toBeFalsy();
  });

  it.each(['', ' \n'])('is not an empty one, which means no options: %j', async (body) => {
    expect((await send('POST', '/v1/monitors/m/snooze', body)).status).toBe(200);
    expect((await send('POST', '/v1/baselines/r/approve', body)).status).toBe(200);
  });

  it('is refused by the dashboard too', async () => {
    const cookie = await createSessionCookie('ann', SESSION_SECRET);
    const res = await send('POST', '/dashboard/runs/r/approve', '{"save_ids": ["c"],}', { Cookie: `fg_session=${cookie}`, [CSRF_HEADER]: await createCsrfToken(cookie, SESSION_SECRET) });
    expect([res.status, await res.json()]).toEqual([400, { error: NOT_JSON }]);
  });

  it('is read in one place', () => {
    const src = new URL('../src/', import.meta.url);
    const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.ts'));
    expect(files.filter((file) => /\breq\.json\(/.test(readFileSync(new URL(file, src), 'utf8')))).toEqual([]);
  });
});
