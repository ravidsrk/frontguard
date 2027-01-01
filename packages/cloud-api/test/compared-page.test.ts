/** Every way to start a run: which page is photographed, and whose baseline it is compared with (R-313). */
import { beforeEach, describe as describeBase, expect, it, vi } from 'vitest';
import { pageUrl } from '../../cli/src/discovery/story-url.js';
import { issueApiKey } from '../src/auth/keys.js';
import { InMemoryStore, type Store } from '../src/db/store.js';
import { app } from '../src/index.js';
import { executeRun, masksForRun } from '../src/run-pipeline.js';
import { assertSafeRoutePaths } from '../src/security/render-target.js';
import { runScheduledChecks } from '../src/scheduler.js';
import { image, makeRun, result, sandboxAnswer, setupApp } from './helpers/d1-app.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const executeInSandbox = vi.hoisted(() => vi.fn());
vi.mock('../src/daytona-runner.js', async (original) => ({ ...(await original<object>()), executeInSandbox }));

const describe = nodeSqliteAvailable ? describeBase : describeBase.skip;
let ctx: Awaited<ReturnType<typeof setupApp>>;
let key: string;
beforeEach(async () => {
  executeInSandbox.mockReset().mockRejectedValue(new Error('not needed here'));
  ctx = await setupApp();
  key = (await issueApiKey(ctx.store, 'ann', 'k'))!.apiKey;
});

const site = 'https://93.184.216.34';
const github = { owner: 'a', repo: 'web' };

/** Saves one picture as the baseline of a page, like a run that was approved. */
async function approved(id: string, route: string, over: Parameters<typeof makeRun>[1], store: Store = ctx.store) {
  await store.createRun(makeRun(id, { url: site, routes: [{ path: route }], baselinesApproved: true, ...over }), 'ann');
  await ctx.bucket.put(`picture of ${id}`, new Uint8Array([1]));
  await store.addScreenshot({ id, runId: id, route, viewport: 1440, browser: 'chromium', type: 'current', r2Key: `picture of ${id}`, createdAt: 'now' });
}
const post = (body: object, headers = {}) =>
  app.request('/v1/run?teamId=t', {
    method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  }, { ...ctx.env, ENVIRONMENT: 'production', RUN_QUEUE: { send: async () => {} } });

/** What a request photographs, and the baseline each page is given. */
async function compared(body: object) {
  const res = await post(body);
  expect(res.status, await res.clone().text()).toBe(202);
  const { id } = (await res.json()) as { id: string };
  await executeRun(ctx.env, id, ctx.store);
  const { url, routes, baselineRestore } = executeInSandbox.mock.lastCall![0];
  const baselines: Array<{ route: string; r2Key: string }> = baselineRestore?.baselines ?? [];
  return routes.map(({ path, opens = path }: { path: string; opens?: string }) => [
    pageUrl(url, opens).slice(site.length).replace(/[?&]token=x/, ''),
    baselines.find((b) => b.route === path)?.r2Key.replace('picture of ', '') ?? 'first run',
  ]);
}

describe('what a run photographs and compares with', () => {
  beforeEach(async () => {
    await approved('home', '/', {});
    await approved('pricing', '/pricing', {});
    await approved('shop-cart', '/shop/cart', {});
    await approved('repo-home', '/', { github });
    await approved('repo-cart', '/cart', { github });
    await approved('project-home', '/', { projectId: 'p' });
    await approved('hash-pricing', '/#/pricing', {});
    await approved('repo-hash', '/#/pricing', { github });
  });
  const routes = (...paths: string[]) => ({ routes: paths.map((path) => ({ path })) });

  it.each([
    ['Slack: the start page', { url: site }, [['/', 'home']]],
    ['Slack: a page', { url: `${site}/pricing` }, [['/pricing', 'pricing']]],
    ['Slack: a page without a baseline', { url: `${site}/about` }, [['/about', 'first run']]],
    ['Slack: a page with a query', { url: `${site}/pricing?plan=pro` }, [['/pricing?plan=pro', 'first run']]],
    ['Slack: a file', { url: `${site}/about.html` }, [['/about.html', 'first run']]],
    ['Slack: a page behind a hash', { url: `${site}/#/pricing` }, [['/#/pricing', 'hash-pricing']]],
    ['Slack: a page behind #!', { url: `${site}/#!/pricing` }, [['/#!/pricing', 'first run']]],
    ['Slack: a page behind a hash, in a folder', { url: `${site}/app/?x=1#/pricing` }, [['/app/?x=1#/pricing', 'first run']]],
    ['Slack: the start page behind a hash', { url: `${site}/#/` }, [['/', 'home']]],
    ['Slack: a place in a page', { url: `${site}/pricing#plans` }, [['/pricing', 'pricing']]],
    ['API: / is the address, with its hash', { url: `${site}/#/pricing`, ...routes('/', '/#/pricing', '/pricing') }, [['/#/pricing', 'hash-pricing'], ['/pricing', 'pricing']]],
    ['API: a route with a hash', { url: site, ...routes('/#/pricing') }, [['/#/pricing', 'hash-pricing']]],
    ['Vercel: a page behind a hash', { url: `${site}/#/pricing`, github }, [['/#/pricing', 'repo-hash']]],
    ['GitHub: a page behind a hash, with routes', { url: `${site}/#/pricing`, github, ...routes('/', '/cart') }, [['/#/pricing', 'repo-hash'], ['/cart', 'repo-cart']]],
    ['Slack: a file at the top, with a token', { url: `${site}/about.html?plan=pro&token=x` }, [['/about.html?plan=pro', 'first run']]],
    ['Slack: a page with a token', { url: `${site}/pricing?token=x` }, [['/pricing', 'pricing']]],
    ['API: / is the address, with its query', { url: `${site}/pricing?plan=pro`, ...routes('/', '/pricing') }, [['/pricing?plan=pro', 'first run'], ['/pricing', 'pricing']]],
    ['API: / is the address, with its file', { url: `${site}/about.html`, ...routes('/', '/pricing') }, [['/about.html', 'first run'], ['/pricing', 'pricing']]],
    ['a project: / is the address, with its query', { url: `${site}/?plan=pro`, projectId: 'p', ...routes('/') }, [['/?plan=pro', 'first run']]],
    ['API: routes', { url: site, ...routes('/', '/pricing') }, [['/', 'home'], ['/pricing', 'pricing']]],
    ['API: routes in a folder', { url: `${site}/shop`, ...routes('/', '/cart') }, [['/shop', 'first run'], ['/shop/cart', 'shop-cart']]],
    ['API: a route that names the folder too', { url: `${site}/shop/`, ...routes('/shop/cart', '/cart') }, [['/shop/cart', 'shop-cart']]],
    ['Vercel, Netlify and GitHub: a preview', { url: site, github, ...routes('/', '/cart') }, [['/', 'repo-home'], ['/cart', 'repo-cart']]],
    ['Vercel: no routes set', { url: site, github }, [['/', 'repo-home']]],
    ['GitHub: a preview in a folder', { url: `${site}/pr-7/`, github, projectId: 'a/web' }, [['/pr-7/', 'repo-home']]],
    ['GitHub: a preview in a folder, with routes', { url: `${site}/pr-7/`, github, ...routes('/cart') }, [['/pr-7/cart', 'repo-cart']]],
    ['a project: a folder', { url: `${site}/pr-7/`, projectId: 'p' }, [['/pr-7/', 'project-home']]],
  ])('%s', async (_who, body, expected) => {
    expect(await compared(body)).toEqual(expected);
  });

  it('answers a repeated request with the same run, and refuses the key for another page', async () => {
    const same = { 'Idempotency-Key': 'k1' };
    const { id } = (await (await post({ url: `${site}/pricing` }, same)).json()) as { id: string };
    expect(await (await post({ url: `${site}/pricing` }, same)).json()).toMatchObject({ id });
    expect((await post({ url: `${site}/about` }, same)).status).toBe(409);
  });
});

describe('the pages of a monitor', () => {
  const hash = `${site}/#/pricing`;
  const call = async (method: string, path: string, body: object) => {
    const res = await app.request(`/v1/monitors${path}`, {
      method, headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }, { ...ctx.env, ENVIRONMENT: 'production' });
    return { status: res.status, monitor: (await res.json()) as { id: string; routes: string[] } };
  };
  beforeEach(() => ctx.store.updateUserPlan('ann', 'business'));

  it.each([
    ['no routes', { url: hash }, ['/#/pricing']],
    ['routes', { url: hash, routes: ['/', '/#/pricing', '/about'] }, ['/#/pricing', '/about']],
    ['a folder', { url: `${site}/app/#/pricing` }, ['/#/pricing']],
    ['a place in a page', { url: `${site}/#plans` }, ['/']],
    ['a query', { url: `${site}/pricing?plan=pro` }, ['/?plan=pro'], ['/pricing?plan=pro']],
    ['a query and a place in the page', { url: `${site}/pricing/?plan=pro#top` }, ['/?plan=pro'], ['/pricing/?plan=pro']],
    ['a query and a page behind a hash', { url: `${site}/app?plan=pro#/pricing` }, ['/?plan=pro#/pricing'], ['/app?plan=pro#/pricing']],
    ['a query and routes', { url: `${site}/shop?plan=pro`, routes: ['/', '/cart', '/cart?a=1', '/?plan=pro'] }, ['/?plan=pro', '/cart', '/cart?a=1'], ['/shop?plan=pro', '/shop/cart', '/shop/cart?a=1']],
    ['an empty query', { url: `${site}/pricing?` }, ['/'], ['/pricing?']],
    ['a query with a backslash', { url: `${site}/?dir=a\\b` }, ['/?dir=a%5Cb']],
  ])('by the API, with %s', async (_what, body, expected, opens?: string[]) => {
    const { status, monitor } = await call('POST', '', { name: 'Shop', ...body });
    expect(status).toBe(201);
    expect(monitor.routes).toEqual(expected);
    await runScheduledChecks(ctx.env);
    const { url, routes } = executeInSandbox.mock.lastCall![0];
    const opened = routes.map(({ path, opens = path }: { path: string; opens?: string }) => new URL(pageUrl(url, opens)));
    expect(opened.map((page: URL) => page.hash)).toEqual(expected.map((path) => (path.includes('#') ? '#/pricing' : '')));
    if (opens) expect(opened.map((page: URL) => page.href.slice(site.length))).toEqual(opens);
  });

  it('by the form of the dashboard, with a query', async () => {
    await ctx.visit('ann', '/dashboard/monitors', { name: 'Shop', url: `${site}/pricing?dir=a\\b#/x`, routes: '/, /about' });
    expect((await ctx.store.listMonitors('ann')).map((m) => m.routes)).toEqual([['/?dir=a%5Cb#/x', '/about']]);
  });

  // R-793
  it.each([
    ['Cyrillic', '/blog/как-выбрать-лучший-инструмент-для-визуального-тестирования'],
    ['Japanese', '/news/2026年度第三四半期決算説明会の動画と資料を公開しましたのでご覧ください'],
    ['Latin', `/blog/${'a'.repeat(300)}`],
  ])('can have a long name in %s letters', async (_letters, path) => {
    const { status, monitor } = await call('POST', '', { name: 'Blog', url: site, routes: [path] });
    expect([status, monitor.routes]).toEqual([201, [path]]);
    expect((await call('PATCH', `/${monitor.id}`, { url: 'https://93.184.216.35' })).monitor.routes).toEqual([path]);
    expect((await call('PATCH', `/${monitor.id}`, { routes: ['/', path] })).monitor.routes).toEqual(['/', path]);
    expect((await ctx.visit('ann', '/dashboard/monitors', { name: 'Form', url: site, routes: path })).status).toBe(302);
  });

  // R-808: it was measured as it was typed here, and as it is opened after the run was charged.
  it.each([
    ['as typed', (path: string) => path],
    ['encoded', encodeURI],
  ])('are refused at the door when their path is too long for the browser, %s', async (_how, write) => {
    const path = (letters: number) => write(`/${'ф'.repeat(letters)}`);
    const [fits, tooLong] = [path(341), path(342)];
    expect(encodeURI(`/${'ф'.repeat(341)}`)).toHaveLength(2047);
    const said = expect.stringMatching(/^The path \S+…\S* is too long\. It takes 2053 characters in an address, and the limit is 2048\.$/);
    const env = { ...ctx.env, ENVIRONMENT: 'production', RUN_QUEUE: { send: async () => {} } };
    const run = async (at: string, body: object) => {
      const res = await app.request(at, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, env);
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };
    for (const project of [{}, { projectId: 'p' }]) {
      const body = (route: string) => ({ url: site, ...project, routes: [{ path: route }] });
      expect(await run('/v1/run', body(tooLong))).toMatchObject({ status: 400, body: { error: said } });
      expect(await run('/v1/run/validate', body(tooLong))).toMatchObject({ status: 200, body: { valid: false, error: said } });
      expect(await run('/v1/run/validate', body(fits))).toMatchObject({ body: { valid: true } });
    }
    // The folder of the address and a secret are opened too.
    expect(await run('/v1/run', { url: `${site}/shop`, routes: [{ path: fits }] })).toMatchObject({ status: 400 });
    expect(await run('/v1/run', { url: site, routes: [{ path: `/?token=${'a'.repeat(2050)}` }] })).toMatchObject({ status: 400 });
    expect((await ctx.store.listRuns('ann')).length).toBe(0);

    expect(await call('POST', '', { name: 'M', url: site, routes: [tooLong] })).toMatchObject({ status: 400, monitor: { error: said } });
    const { monitor } = await call('POST', '', { name: 'M', url: site, routes: [fits] });
    expect(await call('PATCH', `/${monitor.id}`, { routes: [tooLong] })).toMatchObject({ status: 400, monitor: { error: said } });
    const form = await ctx.visit('ann', '/dashboard/monitors', { name: 'M', url: site, routes: tooLong });
    expect([form.status, await form.text()]).toEqual([400, expect.stringContaining('It takes 2053 characters in an address, and the limit is 2048.')]);
  });

  it('can have a long query', async () => {
    const { status, monitor } = await call('POST', '', { name: 'Shop', url: `${site}/?q=${'a'.repeat(300)}` });
    expect([status, monitor.routes]).toEqual([201, [`/?q=${'a'.repeat(300)}`]]);
  });

  // R-832: its page is named after the whole address, and that name was measured before each check.
  it.each([['Cyrillic', `/s?q=${'ф'.repeat(400)}`], ['long', `/s?q=${'a'.repeat(2500)}`]])('can have a query in its address that is %s, and is checked', async (_what, page) => {
    executeInSandbox.mockReset().mockImplementation(async ({ url, routes }: { url: string; routes: Array<{ path: string; opens?: string }> }) => {
      // The first line of the real one.
      assertSafeRoutePaths(url, routes.map(({ path, opens = path }) => opens));
      return sandboxAnswer([result(routes[0]!.path, 'new')], [image(routes[0]!.path, 'current', 1)]);
    });
    const { status, monitor } = await call('POST', '', { name: 'Shop', url: `${site}${page}` });
    expect(status).toBe(201);
    expect(await runScheduledChecks(ctx.env)).toMatchObject({ processed: 1, errors: 0 });
    expect((await call('PATCH', `/${monitor.id}`, { url: `${site}${page}&more=1` })).status).toBe(200);
    expect((await ctx.visit('ann', '/dashboard/monitors', { name: 'Form', url: `${site}${page}`, routes: '' })).status).toBe(302);
    const env = { ...ctx.env, ENVIRONMENT: 'production' };
    const res = await app.request('/v1/run/validate', { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ url: `${site}${page}`, projectId: 'p' }) }, env);
    expect(await res.json()).toMatchObject({ valid: true });
  });

  it('are refused without showing a secret that is in their address', async () => {
    const { monitor } = await call('POST', '', { name: 'M', url: site, routes: [`/?token=S3CRET123&f=${'x'.repeat(2100)}`] });
    expect(monitor.error).toMatch(/^The path \/\?f=x+… is too long\. It takes 21\d\d characters/);
  });

  it('take a new first picture without an alert when the address gets a query', async () => {
    executeInSandbox.mockReset().mockImplementation(async (options: { routes: Array<{ path: string }> }) => {
      const [{ path }] = options.routes as [{ path: string }];
      return sandboxAnswer([result(path, 'new')], [image(path, 'current', 1)]);
    });
    const { monitor } = await call('POST', '', { name: 'Shop', url: `${site}/pricing`, alerts: { email: ['ops@example.com'] } });
    await runScheduledChecks(ctx.env);
    await call('PATCH', `/${monitor.id}`, { url: `${site}/pricing?plan=pro` });
    ctx.raw.exec('UPDATE monitors SET last_run_at = NULL, leased_until = NULL');
    expect(await runScheduledChecks(ctx.env)).toMatchObject({ processed: 1, alerted: 0, errors: 0 });
    expect(executeInSandbox).toHaveBeenCalledTimes(2);
    expect(executeInSandbox.mock.lastCall![0]).toMatchObject({ routes: [{ path: '/?plan=pro' }] });
    expect(executeInSandbox.mock.lastCall![0].baselineRestore).toBeUndefined();
  });

  it('by the form of the dashboard', async () => {
    expect((await ctx.visit('ann', '/dashboard/monitors', { name: 'Shop', url: hash, routes: '' })).status).toBeLessThan(400);
    expect((await ctx.store.listMonitors('ann')).map((m) => m.routes)).toEqual([['/#/pricing']]);
  });

  it('follow its address when that changes', async () => {
    const { monitor } = await call('POST', '', { name: 'Shop', url: hash, routes: ['/', '/about'] });
    const change = async (body: object) => (await call('PATCH', `/${monitor.id}`, body)).monitor.routes;
    expect(await change({ name: 'Store' })).toEqual(['/#/pricing', '/about']);
    expect(await change({ url: `${site}/#/plans` })).toEqual(['/#/plans', '/about']);
    expect(await change({ url: site })).toEqual(['/', '/about']);
    expect(await change({ url: hash, routes: ['/'] })).toEqual(['/#/pricing']);
    expect(await change({ url: `${site}/shop?q=é#/x` })).toEqual(['/?q=é#/x']);
    const { url, routes, opens } = (await ctx.store.getMonitor(monitor.id))!;
    const { url: address, paths } = opens ?? { url, paths: routes };
    expect(pageUrl(address, paths[0]!)).toBe(`${site}/shop?q=%C3%A9#/x`);
    expect(await change({ url: `${site}/pricing?plan=pro` })).toEqual(['/?plan=pro']);
    expect(await change({ url: `${site}/pricing` })).toEqual(['/']);
  });
});

describe('baselines from before pages were named by their whole path', () => {
  it.each(['D1', 'memory'])('belong to the page they show (%s)', async (kind) => {
    const store: Store = kind === 'D1' ? ctx.store : new InMemoryStore();
    if (kind === 'memory') await store.createUser({ id: 'ann', plan: 'free', createdAt: 'x' });
    await approved('home', '/', { createdAt: '2026-05-01T00:00:00.000Z' }, store);
    await approved('old-pricing', '/', { url: `${site}/pricing`, createdAt: '2026-05-02T00:00:00.000Z' }, store);
    await approved('older-pricing', '/pricing', { createdAt: '2026-04-01T00:00:00.000Z' }, store);
    const found = await store.listProjectBaselineScreenshots(site, 'ann');
    expect(found.map((shot) => [shot.route, shot.id]).sort()).toEqual([['/', 'home'], ['/pricing', 'old-pricing']]);
  });
});

describe('an ignored region', () => {
  it('drawn on a page of a site does not hide a part of the start page', async () => {
    // A check of a monitor keeps the folder in its url.
    const check = makeRun('r1', { url: `${site}/pricing` });
    await ctx.store.createRun(check, 'ann');
    const region = { route: '/', viewport: '1440', x: '1', y: '2', width: '30', height: '40', run: 'r1' };
    expect((await ctx.visit('ann', '/dashboard/masks', region)).status).toBe(200);
    expect(await masksForRun(ctx.store, makeRun('r2', { url: site }), 'ann')).toEqual([]);
    expect(await masksForRun(ctx.store, check, 'ann')).toMatchObject([{ route: '/', x: 1 }]);
    expect(await masksForRun(ctx.store, makeRun('r3', { url: site, routes: [{ path: '/pricing' }] }), 'ann')).toMatchObject([{ route: '/pricing', x: 1 }]);
  });
});
