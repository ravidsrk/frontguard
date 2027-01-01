// Pages and widths of a run or a monitor that the CLI would refuse in the sandbox.
import { afterEach, beforeEach, describe as describeBase, expect, it, vi } from 'vitest';
import { hashKey } from '../src/auth/keys.js';
import { app } from '../src/index.js';
import { makeMonitor, setupApp } from './helpers/d1-app.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const describe = nodeSqliteAvailable ? describeBase : describeBase.skip;
let ctx: Awaited<ReturnType<typeof setupApp>>;

beforeEach(async () => {
  ctx = await setupApp();
  await ctx.store.createApiKey({ keyHash: await hashKey('fg_ann'), userId: 'ann', name: 'k', createdAt: '2026-01-01T00:00:00Z' });
  // Every host name has a public address.
  vi.stubGlobal('fetch', async () => Response.json({ Status: 0, Answer: [{ type: 1, data: '93.184.216.34' }] }));
});
afterEach(() => vi.unstubAllGlobals());

async function send(method: string, path: string, body: Record<string, unknown>) {
  const res = await app.request(
    path,
    { method, headers: { Authorization: 'Bearer fg_ann', 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
    { ...ctx.env, ENVIRONMENT: 'production', RUN_QUEUE: { send: async () => {} } } as never,
  );
  return { status: res.status, body: (await res.json()) as Record<string, never> };
}
const url = 'https://example.com';

describe('the pages of a run', () => {
  it('are taken once, however often they are listed', async () => {
    const { status, body } = await send('POST', '/v1/run', {
      url, routes: [{ path: '/' }, { path: '/a' }, { path: '/' }], viewports: [375, 1440, 375], browsers: ['chromium', 'chromium'],
    });
    expect(status).toBe(202);
    expect(await ctx.store.getRun(body.id)).toMatchObject({
      routes: [{ path: '/' }, { path: '/a' }], viewports: [375, 1440], browsers: ['chromium'],
    });
  });

  it.each([[['/v1.2', '/v1_2']], [['/about', '/about/']]])('are refused when two share a baseline: %j', async (paths) => {
    const { status, body } = await send('POST', '/v1/run', { url, routes: paths.map((path) => ({ path })) });
    expect(status).toBe(400);
    for (const path of paths) expect(body.error).toContain(path);
    expect((await send('POST', '/v1/monitors', { name: 'x', url, routes: paths })).status).toBe(400);
    await ctx.store.createMonitor(makeMonitor());
    expect((await send('PATCH', '/v1/monitors/m', { routes: paths })).status).toBe(400);
    const form = { name: 'x', url, routes: paths.join(', ') };
    const page = await ctx.visit('ann', '/dashboard/monitors', form);
    expect(page.status).toBe(400);
    expect(await page.text()).toContain('same baseline');
  });

  it('are listed once in a monitor too', async () => {
    const { body } = await send('POST', '/v1/monitors', { name: 'x', url, routes: ['/', '/'], viewports: [375, 375] });
    expect(body).toMatchObject({ routes: ['/'], viewports: [375] });
    expect((await send('PATCH', `/v1/monitors/${body.id}`, { routes: ['/a', '/a'] })).body).toMatchObject({ routes: ['/a'] });
  });
});

describe('the AI provider of a run', () => {
  it('needs no model, because the CLI has a default for each', async () => {
    const { status, body } = await send('POST', '/v1/run', { url, ai: { provider: 'openai' } });
    expect(status).toBe(202);
    expect((await ctx.store.getRun(body.id))?.ai).toEqual({ provider: 'openai' });
  });

  it('cannot have an empty model', async () => {
    expect((await send('POST', '/v1/run', { url, ai: { provider: 'openai', model: ' ' } })).status).toBe(400);
  });
});
