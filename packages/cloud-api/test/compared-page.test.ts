/** Every way to start a run: which page is photographed, and whose baseline it is compared with (R-313). */
import { beforeEach, describe as describeBase, expect, it, vi } from 'vitest';
import { pageUrl } from '../../cli/src/discovery/story-url.js';
import { issueApiKey } from '../src/auth/keys.js';
import { InMemoryStore, type Store } from '../src/db/store.js';
import { app } from '../src/index.js';
import { pagePath } from '../src/run-identity.js';
import { executeRun, masksForRun } from '../src/run-pipeline.js';
import { makeRun, setupApp } from './helpers/d1-app.js';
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
  return routes.map(({ path }: { path: string }) => [
    pageUrl(url, path).slice(site.length),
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
  });
  const routes = (...paths: string[]) => ({ routes: paths.map((path) => ({ path })) });

  it.each([
    ['Slack: the start page', { url: site }, [['/', 'home']]],
    ['Slack: a page', { url: `${site}/pricing` }, [['/pricing', 'pricing']]],
    ['Slack: a page without a baseline', { url: `${site}/about` }, [['/about', 'first run']]],
    ['Slack: a page with a query', { url: `${site}/pricing?plan=pro` }, [['/pricing?plan=pro', 'first run']]],
    ['Slack: a file', { url: `${site}/about.html` }, [['/about.html', 'first run']]],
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

it('names a page by the path that the CLI opens', () => {
  for (const url of ['', '/', '/shop', '/shop/', '/a/b.html', '/index.html', '/shop?x=1']) {
    for (const route of ['/', '/cart', '/shop', '/shop/cart?a=1', '/shopping', '/cart#top']) {
      expect(site + pagePath({ url: site + url }, route)).toBe(pageUrl(site + url, route));
    }
  }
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
