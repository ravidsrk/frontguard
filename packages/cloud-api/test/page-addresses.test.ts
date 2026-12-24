/** The cloud names and opens pages as the CLI does (R-345). The cases are the CLI's own. */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe as describeBase, expect, it, vi } from 'vitest';
import { nameRoutes } from '../../cli/src/discovery/page-names.js';
import { pageUrl, startPage } from '../../cli/src/discovery/story-url.js';
import cases from '../../cli/test/discovery/page-addresses.json' with { type: 'json' };
import { issueApiKey } from '../src/auth/keys.js';
import { routesWithMasks } from '../src/daytona-runner.js';
import { InMemoryStore } from '../src/db/store.js';
import { app } from '../src/index.js';
import { pagePath, pagesOfRun } from '../src/run-identity.js';
import { executeRun } from '../src/run-pipeline.js';
import { runScheduledChecks } from '../src/scheduler.js';
import { image, makeMonitor, makeRun, result, sandboxAnswer, setupApp } from './helpers/d1-app.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const executeInSandbox = vi.hoisted(() => vi.fn());
vi.mock('../src/daytona-runner.js', async (original) => ({ ...(await original<object>()), executeInSandbox }));
const describe = nodeSqliteAvailable ? describeBase : describeBase.skip;

it.each(['utils/redact.ts', 'discovery/story-url.ts', 'discovery/page-names.ts'])('src/cli/%s is the file of the CLI', (file) => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
  const isSame = read(`../src/cli/${file}`) === read(`../../cli/src/${file}`);
  expect(isSame, `Run: cp packages/cli/src/${file} packages/cloud-api/src/cli/${file}`).toBe(true);
});

type Asked = { url: string; routes: Array<{ path: string; opens?: string }> };
/** What the CLI does with the settings that the sandbox gets. */
const inSandbox = ({ url, routes }: Asked) => {
  const asked = routesWithMasks({ routes, viewports: [1440] }).map(({ path }) => String(path));
  const names = nameRoutes(asked.map((path) => ({ path: path === '/' ? startPage(url) : path })), url);
  return asked.map((path, i) => ({ opens: pageUrl(url, path), name: names[i]!.path }));
};

const github = { owner: 'a', repo: 'web' };
const asSent = (run: { url: string; projectId?: string; github?: typeof github }, route: string | undefined) => {
  const { url, routes, opens } = pagesOfRun(run, route === undefined ? undefined : [{ path: route }]);
  return { url, routes, asked: { url: opens?.url ?? url, routes: routes.map((r, i) => ({ ...r, opens: opens?.paths[i] })) } };
};

describeBase('a page of a run', () => {
  it.each(cases)('at $address, $route opens $opens as $name', ({ address, route, opens, name }) => {
    for (const project of [{ projectId: 'p' }, { github }]) {
      const { url, routes, asked } = asSent({ url: address, ...project }, route);
      expect(inSandbox(asked)).toEqual([{ opens, name }]);
      expect(routes[0]!.path).toBe(name);
      expect(url + name).not.toMatch(/abc123|xyz|a1b2c3/);
      expect(pagePath({ url, ...project }, name)).toBe(name);
    }
    // A site names a page by its whole path, so that its pages have separate baselines.
    const { url, routes, asked } = asSent({ url: address }, route);
    const [page] = inSandbox(asked);
    expect(page).toEqual({ opens, name: routes[0]!.path });
    expect(url + page!.name).not.toMatch(/abc123|xyz|a1b2c3/);
    expect(pagePath({ url }, page!.name)).toBe(page!.name);
    if (route === '/') expect(asSent({ url: address }, undefined)).toEqual({ url, routes, asked });
  });

  it('keeps a name for each page when only a secret tells them apart', () => {
    const { routes, opens } = pagesOfRun({ url: 'https://example.com' }, ['/a?token=1', '/a?token=2', '/a?token=1'].map((path) => ({ path })));
    expect(routes.map(({ path }) => path)).toEqual(Array(2).fill(expect.stringMatching(/^\/a#[0-9a-f]{8}$/)));
    expect(new Set(routes.map(({ path }) => path)).size).toBe(2);
    expect(opens?.paths).toEqual(['/a?token=1', '/a?token=2']);
  });

  it('is where an older run of a site opened it', () => {
    for (const [url, path] of [['', '/'], ['/about.html', '/'], ['/shop?x=1', '/shop'], ['/shop/about.html', '/shop/about.html'], ['/#/x', '/']]) {
      expect(pagePath({ url: `https://a.com${url}` }, '/')).toBe(path);
    }
  });
});

describe('monitors', () => {
  let ctx: Awaited<ReturnType<typeof setupApp>>;
  beforeEach(async () => {
    ctx = await setupApp();
    executeInSandbox.mockReset().mockRejectedValue(new Error('not needed here'));
  });

  it.each(cases)('at $address, $route opens $opens as $name', async ({ address, route, opens, name }) => {
    const monitor = makeMonitor({ url: address, routes: [route] });
    const memory = new InMemoryStore();
    await memory.createMonitor(monitor);
    await ctx.store.createMonitor(monitor);
    const stored = (await ctx.store.getMonitor(monitor.id))!;
    expect(stored.routes).toEqual([name]);
    expect(await memory.getMonitor(monitor.id)).toMatchObject({ url: stored.url, routes: stored.routes });
    await runScheduledChecks(ctx.env);
    expect(inSandbox(executeInSandbox.mock.lastCall![0])).toEqual([{ opens, name }]);
  });
});

describe('a secret in an address', () => {
  const secret = 'abc123DEF456';
  const url = `https://93.184.216.34/shop?plan=pro&x-vercel-protection-bypass=${secret}`;
  const invite = `/invite?token=${secret}&lang=en`;
  const logged: unknown[] = [];
  let ctx: Awaited<ReturnType<typeof setupApp>>;
  let headers: Record<string, string>;
  beforeEach(async () => {
    ctx = await setupApp();
    await ctx.store.updateUserPlan('ann', 'business');
    headers = { Authorization: `Bearer ${(await issueApiKey(ctx.store, 'ann', 'k'))!.apiKey}`, 'Content-Type': 'application/json' };
    logged.length = 0;
    for (const method of ['log', 'warn', 'error'] as const) vi.spyOn(console, method).mockImplementation((...args) => void logged.push(...args.map(String)));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  const api = async (method: string, path: string, body?: object) => {
    const res = await app.request(path, { method, headers, body: body && JSON.stringify(body) }, { ...ctx.env, ENVIRONMENT: 'production', RUN_QUEUE: { send: async () => {} } });
    const text = await res.text();
    expect(text).not.toContain(secret);
    expect(res.status, text).toBeLessThan(300);
    return JSON.parse(text);
  };
  const isOpened = () => {
    const { url: base, routes } = executeInSandbox.mock.lastCall![0] as Asked;
    expect(inSandbox({ url: base, routes }).map((page) => page.opens)).toEqual([url, `https://93.184.216.34/shop${invite}`]);
  };

  it.each([['site', {}, '/shop'], ['repository', { github }, '']])('is opened, and in no answer, page or log of a run (%s)', async (_kind, project, folder) => {
    executeInSandbox.mockReset().mockImplementation(async () => { throw new Error(`Timeout at ${url}`); });
    const body = { url, routes: [{ path: '/' }, { path: invite }], ...project };
    const { id } = await api('POST', '/v1/run', body);
    await executeRun(ctx.env, id, ctx.store);
    isOpened();
    const run = await api('GET', `/v1/runs/${id}`);
    expect(run.routes.map((r: { path: string }) => r.path)).toEqual([folder ? '/shop?plan=pro' : '/?plan=pro', `${folder}/invite?lang=en`]);
    expect(run.error).toContain('Timeout at');
    await api('GET', '/v1/runs');
    for (const page of ['/dashboard', `/dashboard/runs/${id}`]) expect(await (await ctx.visit('ann', page)).text()).not.toContain(secret);
    expect(logged.join('\n')).not.toContain(secret);
  });

  it('is part of a request that is sent again', async () => {
    const send = async (token: string) =>
      (await app.request('/v1/run', { method: 'POST', headers: { ...headers, 'Idempotency-Key': 'k' }, body: JSON.stringify({ url: `https://93.184.216.34/invite?token=${token}` }) }, { ...ctx.env, RUN_QUEUE: { send: async () => {} } })).status;
    expect([await send('one'), await send('one'), await send('two')]).toEqual([202, 202, 409]);
  });

  it('is opened, and in no answer, page, alert or log of a monitor', async () => {
    const sent: string[] = [];
    vi.stubGlobal('fetch', async (_to: string, init: RequestInit) => (sent.push(String(init?.body)), new Response('{}')));
    executeInSandbox.mockReset().mockImplementation(async () => sandboxAnswer(
      [result('/?plan=pro', 'regression'), { ...result('/invite?lang=en', 'error'), error: `Timeout at /invite?token=${secret}` }],
      [image('/?plan=pro', 'current', 1)],
    ));
    const alerts = { slack: 'https://hooks.slack.com/services/T/B/x', pagerduty: 'key' };
    const { id, routes, url: shown } = await api('POST', '/v1/monitors', { name: 'Shop', url, routes: ['/', invite] });
    await ctx.store.updateMonitor(id, { alerts });
    expect([shown, routes]).toEqual(['https://93.184.216.34/shop?plan=pro', ['/?plan=pro', '/invite?lang=en']]);
    await runScheduledChecks(ctx.env);
    isOpened();
    expect(sent.length).toBeGreaterThan(1);
    expect(sent.join('\n')).not.toContain(secret);
    await api('GET', '/v1/monitors');
    await api('GET', `/v1/monitors/${id}`);
    await api('GET', `/v1/monitors/${id}/runs`);
    for (const page of ['/dashboard', `/dashboard/monitors/${id}`, `/dashboard/monitors/${id}/delete`]) expect(await (await ctx.visit('ann', page)).text()).not.toContain(secret);
    expect(logged.join('\n')).not.toContain(secret);
    // A change of something else keeps it, and so does the end of a check.
    await api('PATCH', `/v1/monitors/${id}`, { name: 'Store' });
    ctx.raw.exec('UPDATE monitors SET last_run_at = NULL, leased_until = NULL');
    executeInSandbox.mockClear();
    await runScheduledChecks(ctx.env);
    isOpened();
  });

  it('can change without a new baseline', async () => {
    await ctx.store.createMonitor(makeMonitor({ url }));
    const before = (await ctx.store.getMonitor('m'))!.routes;
    await api('PATCH', '/v1/monitors/m', { url: url.replace(secret, 'another1') });
    expect((await ctx.store.getMonitor('m'))!.routes).toEqual(before);
    expect((await ctx.store.getMonitor('m'))!.opens?.url).toContain('another1');
  });

  it('is left out of runs and checks that were stored with it', async () => {
    await ctx.store.createRun(makeRun('old', { url: `${url}`, routes: [{ path: invite }], results: [result(invite, 'pass')] }), 'ann');
    await ctx.store.addScreenshot({ id: 's', runId: 'old', route: invite, viewport: 1440, browser: 'chromium', type: 'current', r2Key: 'k', createdAt: 'now' });
    expect(JSON.stringify([await ctx.store.getRun('old'), await ctx.store.listScreenshots('old')])).not.toContain(secret);
  });
});
