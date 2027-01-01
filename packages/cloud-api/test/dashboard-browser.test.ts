// Every page of the dashboard in a real browser, in both themes, on a phone and on a desktop:
// accessibility, errors in the console, sideways scrolling and the size of what can be tapped.
// DASHBOARD_SHOTS=<folder> also saves a picture of each.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { PNG } from 'pngjs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildEmailHtml } from '../src/alerts/index.js';
import { createSessionCookie, sessionSecret, SESSION_COOKIE } from '../src/auth/session.js';
import { MAX_KEYS_PER_USER } from '../src/auth/keys.js';
import { renderSpendChip } from '../src/dashboard/render.js';
import { BASELINE_GONE } from '../src/expected-pages.js';
import { getMemoryStore, resetMemoryStore } from '../src/db/factory.js';
import type { Monitor, MonitorRun } from '../src/db/monitors.js';
import type { ScreenshotRecord } from '../src/db/store.js';
import { app } from '../src/index.js';
import { NO_COMPARISON_ERROR } from '../src/outcome.js';
import { apiRateLimiter } from '../src/rate-limit.js';
import { generateReportHtml } from '../src/report-html.js';
import { buildInviteHtml } from '../src/teams/invite-email.js';
import type { Run } from '../src/types.js';

const axe = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const LONG_ROUTE = '/account/organisations/north-european-logistics-department/settings/notifications/preferences/2026-archive';
const shots = process.env.DASHBOARD_SHOTS;
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const monitor = (id: string, name: string, over: Partial<Monitor> = {}): Monitor => ({
  id, userId: 'ann', name, url: `https://${id}.example`, routes: ['/', '/pricing', '/checkout'], viewports: [1440],
  intervalMinutes: 60, alertThreshold: 0.05, enabled: true, createdAt: ago(9000), lastRunAt: ago(30), ...over,
});
const run = (id: string, over: Partial<Run> = {}): Run => ({
  id, status: 'completed', url: 'https://shop.example', routes: [{ path: '/checkout' }], viewports: [1440],
  browsers: ['chromium'], threshold: 0.01, ai: null, createdAt: ago(30), completedAt: ago(28), results: [], reportUrl: null, ...over,
});
const result = (route: string, status: string, diffPercentage: number) =>
  ({ route, viewport: 1440, status, diffPercentage, timestamp: ago(28) });

/** A small drawing of a page: a bar, a picture, lines, and a button that moved in the second version. */
function picture(kind: ScreenshotRecord['type']): Buffer {
  const png = new PNG({ width: 720, height: 460 });
  const fill = (x: number, y: number, w: number, h: number, [r, g, b]: number[]) => {
    for (let row = y; row < y + h; row++)
      for (let col = x; col < x + w; col++) png.data.set([r, g, b, 255], (row * 720 + col) * 4);
  };
  fill(0, 0, 720, 460, [255, 255, 255]);
  const grey = kind === 'diff' ? 235 : 60;
  fill(0, 0, 720, 44, [grey, grey, grey + 10]);
  fill(40, 90, 300, 240, kind === 'diff' ? [240, 240, 240] : [120, 160, 150]);
  for (const line of [0, 1, 2, 3]) fill(380, 100 + line * 30, 260 - line * 30, 12, [225, 225, 225]);
  if (kind === 'diff') { fill(380, 250, 160, 44, [255, 60, 60]); fill(380, 290, 160, 44, [255, 60, 60]); }
  else fill(380, kind === 'baseline' ? 250 : 290, 160, 44, [30, 90, 200]);
  return PNG.sync.write(png);
}

/** Serves the app, with a drawing for every screenshot. */
const server = createServer(async (request, response) => {
  const image = /screenshots\/.*-(baseline|current|diff)\/raw$/.exec(request.url ?? '');
  if (image) return response.setHeader('Content-Type', 'image/png').end(picture(image[1] as ScreenshotRecord['type']));
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const answer = await app.request(origin + request.url, {
    method: request.method,
    headers: request.headers as Record<string, string>,
    body: chunks.length ? Buffer.concat(chunks) : undefined,
  });
  response.writeHead(answer.status, Object.fromEntries(answer.headers));
  response.end(Buffer.from(await answer.arrayBuffer()));
});
let origin = '';
let browser: Browser;
/** Text of twice the size, as a person sets it. Media queries in em follow that, but not a size in the page. */
let largeText: Browser;
let cookie = '';

beforeAll(async () => {
  resetMemoryStore();
  const store = getMemoryStore();
  cookie = await createSessionCookie('ann', sessionSecret({}));
  await store.createUser({ id: 'ann', plan: 'business', email: 'ann@example.com', githubLogin: 'ann', createdAt: ago(9000) });
  await store.createUser({ id: 'new', plan: 'free', email: 'new@example.com', githubLogin: 'new', createdAt: ago(1) });
  await store.createMonitor(monitor('shop', 'Shop', { lastStatus: 'regression' }));
  await store.createMonitor(monitor('docs', 'Documentation', { lastStatus: 'passed', intervalMinutes: 1440 }));
  await store.createMonitor(monitor('a-very-long-host-name-for-a-staging-server.internal-tools', 'A name that somebody wrote as a whole sentence', { enabled: false, lastRunAt: undefined }));
  const results = ['passed', 'passed', 'error', 'passed', 'passed', 'passed', 'regression'] as const;
  for (const [i, status] of results.entries()) {
    const entry: MonitorRun = {
      id: `mr${i}`, monitorId: 'shop', userId: 'ann', status, regressionsCount: status === 'regression' ? 1 : 0,
      attempts: i === 3 ? 2 : 1, createdAt: ago((results.length - i) * 60), runId: status === 'regression' ? 'r1' : undefined,
    };
    await store.addMonitorRun(entry);
  }
  await store.createMonitor(monitor('paused', 'Paused', { enabled: false, lastRunAt: undefined }));
  await store.addMonitorRun({ id: 'd0', monitorId: 'docs', userId: 'ann', status: 'passed', regressionsCount: 0, attempts: 1, createdAt: ago(30) });
  await store.createRun(run('r1', { results: [result('/checkout', 'regression', 4.21), result('/', 'pass', 0), result('/broken', 'error', 0)], reportHtml: generateReportHtml(run('r1', { results: [result('/checkout', 'regression', 4.21), result('/a-long-route/that-somebody/did-not-shorten', 'error', 0), result('/new', 'new', 0)] })) }), 'ann');
  await store.createRun(run('first', { status: 'failed', error: NO_COMPARISON_ERROR, results: [result('/', 'new', 0)] }), 'ann');
  await store.createMonitor(monitor('refused', 'Refused', { lastStatus: 'error', alerts: { email: ['ann@example.com'] } }));
  await store.awaitYes(new Map([['refused', ['1440 /', '1440 /pricing']]]), ago(40), 'r');
  await store.createRun(run('same', { results: ['/', '/pricing', '/checkout'].map((route) => result(route, 'pass', 0)), reportHtml: '<p>Report</p>' }), 'ann', undefined, { monitorId: 'shop' });
  await store.createRun(run('new-again', { results: [result('/', 'new', 0), result('/pricing', 'new', 0), result('/checkout', 'pass', 0)] }), 'ann', undefined, { monitorId: 'refused' });
  await store.addMonitorRun({ id: 'n0', monitorId: 'refused', userId: 'ann', runId: 'new-again', status: 'error', regressionsCount: 0, attempts: 1,
    screenshots: ['/', '/pricing'].map((route) => ({ r2Key: `x${route}`, route, viewport: 1440, browser: 'chromium', type: 'baseline', answer: 'needed', rejected: true })), createdAt: ago(30) });
  await store.addMonitorRun({ id: 'n1', monitorId: 'refused', userId: 'ann', runId: 'same', status: 'passed', regressionsCount: 0, attempts: 1, createdAt: ago(90) });
  // R-1059: old checks, of an address that the monitor had before.
  await store.createMonitor(monitor('moved', 'Moved', { addressSince: ago(20) }));
  for (const [i, status] of (['passed', 'error'] as const).entries()) {
    await store.addMonitorRun({ id: `v${i}`, monitorId: 'moved', userId: 'ann', runId: 'same', status, regressionsCount: 0, attempts: 1, createdAt: ago(9000 + i),
      ...(status === 'error' ? { error: '1 of 1 screenshot could not be compared: / (The page answered with HTTP 503.)' } : {}) });
  }
  await store.createRun(run('gone-baseline', { results: [result('/checkout', 'regression', 4.21), { ...result('/pricing', 'error', 0), error: BASELINE_GONE }, result('/', 'pass', 0)] }), 'ann');
  await store.createRun(run('failed', { status: 'failed', results: null, error: 'net::ERR_NAME_NOT_RESOLVED at https://shop.example/a-long-path-that-does-not-wrap-by-itself' }), 'ann', undefined, { monitorId: 'shop' });
  await store.createRun(run('accepted', { status: 'failed', error: NO_COMPARISON_ERROR, results: [result('/', 'new', 0)], baselinesApproved: true }), 'ann');
  // A change without its difference picture, which begins with the swipe, and names that run from right to left.
  const arabic = '/المنتجات/قائمة-العروض-الخاصة/صفحة';
  await store.createRun(run('swipe', { results: [result('/checkout', 'regression', 4.21), result(arabic, 'regression', 12.34), result('/new', 'new', 0)], baselinesApproved: true }), 'ann');
  await store.createRun(run('queued', { status: 'queued', results: null }), 'ann');
  const shot = (runId: string, route: string, type: ScreenshotRecord['type']): ScreenshotRecord => ({
    id: `${runId}${route.replace('/', '-')}-${type}`, runId, route, viewport: 1440, browser: 'chromium', type, r2Key: type, createdAt: ago(28),
  });
  for (const type of ['baseline', 'current', 'diff'] as const) await store.addScreenshot(shot('r1', '/checkout', type));
  for (const type of ['baseline', 'current'] as const) await store.addScreenshot(shot('swipe', '/checkout', type));
  for (const type of ['baseline', 'current', 'diff'] as const) await store.addScreenshot(shot('swipe', arabic, type));
  await store.addScreenshot(shot('swipe', '/new', 'current'));
  await store.leaveOut('swipe', (await store.listScreenshots('swipe')).filter(({ route }) => route !== '/new').map(({ id }) => id));
  for (const route of ['/', '/pricing']) await store.addScreenshot(shot('new-again', route, 'current'));
  for (const type of ['baseline', 'current', 'diff'] as const) await store.addScreenshot(shot('gone-baseline', '/checkout', type));
  await store.addScreenshot(shot('gone-baseline', '/pricing', 'current'));
  for (const id of ['first', 'accepted']) await store.addScreenshot(shot(id, '/', 'current'));
  // Something of everything: a change, a new page, one that failed and one whose baseline is gone, at a long address.
  const longRoute = '/account/organisations/north-european-logistics-department/settings/notifications/preferences/2026-archive';
  const mixed = [result('/checkout', 'regression', 4.21), result(longRoute, 'changed', 0.4), result('/new', 'new', 0), { ...result('/broken', 'error', 0), error: 'HTTP 500' }, { ...result('/pricing', 'error', 0), error: BASELINE_GONE }, result('/', 'pass', 0)];
  for (const id of ['mixed', 'keyboard', 'partly-saved']) {
    await store.createRun(run(id, { results: mixed, notChecked: ['/old', '21 more linked pages'], notCheckedReasons: { '/old': 'a plugin took it out', '21 more linked pages': 'the crawl stops after 5 addresses' }, reportHtml: generateReportHtml(run(id, { results: mixed })) }), 'ann');
    for (const route of ['/checkout', longRoute]) for (const type of ['baseline', 'current', 'diff'] as const) await store.addScreenshot(shot(id, route, type));
    for (const route of ['/new', '/pricing']) await store.addScreenshot(shot(id, route, 'current'));
  }
  await store.updateRun('partly-saved', { baselinesApproved: true });
  await store.leaveOut('partly-saved', ['partly-saved-new-current', 'partly-saved-pricing-current']);
  await store.createRun(run('accepted-error', { results: [result('/', 'new', 0), { ...result('/broken', 'error', 0), error: 'HTTP 500' }], baselinesApproved: true }), 'ann');
  await store.addScreenshot(shot('accepted-error', '/', 'current'));
  // An address has no space to break at.
  const longError = 'page.goto: net::ERR_TOO_MANY_REDIRECTS at https://shop.example/account/organisations/settings/notifications/preferences?tab=email';
  const looping = [result('/checkout', 'regression', 4.21), { ...result('/broken', 'error', 0), error: longError }, { ...result('/slow', 'error', 0), error: 'page.goto: Timeout 30000ms exceeded.' }];
  await store.createRun(run('long-error', { results: looping, reportHtml: generateReportHtml(run('long-error', { results: looping })) }), 'ann');
  const down = Array.from({ length: 45 }, (_, i) => `/products/category-${i}`);
  await store.createRun(run('down', { results: down.map((route) => ({ ...result(route, 'error', 0), error: `net::ERR_CONNECTION_REFUSED at https://shop.example${route}` })) }), 'ann');
  const many = ['/', '/pricing', '/checkout', '/blog', '/about', '/contact'];
  await store.createRun(run('many', { results: many.map((route) => result(route, 'regression', 4.21)), createdAt: ago(9000), completedAt: ago(9000) }), 'ann');
  for (const route of many) for (const type of ['baseline', 'current', 'diff'] as const) await store.addScreenshot(shot('many', route, type));
  await store.createUser({ id: 'full', plan: 'free', githubLogin: 'full', createdAt: ago(9000) });
  for (const [userId, keys] of [['ann', 3], ['full', MAX_KEYS_PER_USER]] as const) {
    for (let i = 0; i < keys; i++) {
      const name = ['CI', 'Default (created via GitHub login)', 'a-name-somebody-wrote-without-any-space-to-break-the-line-at-on-a-phone'][i] ?? `Key ${i + 1}`;
      const keyHash = `${i}`.repeat(12) + userId;
      await store.createApiKey({ keyHash, userId, name, createdAt: ago(9000 - i), lastUsedAt: i % 2 ? undefined : ago(5 + i) });
    }
  }
  await store.createMask({ id: 'mask', userId: 'ann', route: '/checkout', viewport: 1440, x: 900, y: 40, width: 300, height: 120, label: 'live clock', createdAt: ago(600) });
  await store.addAttachment({ id: 'trace', runId: 'r1', name: 'trace.zip', kind: 'trace', r2Key: 'x', sizeBytes: 204800, createdAt: ago(28) });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  origin = `http://localhost:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch();
  largeText = await chromium.launch({ args: ['--blink-settings=defaultFontSize=32,defaultFixedFontSize=26'] });
});
afterAll(async () => {
  await browser?.close();
  await largeText?.close();
  server.close();
});

async function open(path: string, options: { user?: string | null; width: number; height?: number; scheme: 'light' | 'dark'; forced?: boolean; script?: boolean; large?: boolean; touch?: boolean }): Promise<{ page: Page; problems: string[] }> {
  apiRateLimiter.reset();
  const context = await (options.large ? largeText : browser).newContext({
    viewport: { width: options.width, height: options.height ?? (options.width < 600 ? 844 : 900) },
    forcedColors: options.forced ? 'active' : 'none',
    colorScheme: options.scheme,
    javaScriptEnabled: options.script ?? true,
    deviceScaleFactor: shots ? 2 : 1,
    hasTouch: options.touch ?? false,
    isMobile: options.touch ?? false,
  });
  const page = await context.newPage();
  const problems: string[] = [];
  page.on('console', (message) => message.type() === 'error' && problems.push(message.text()));
  page.on('pageerror', (error) => problems.push(error.message));
  const session = options.user === null ? 'none' : options.user ? await createSessionCookie(options.user, sessionSecret({})) : cookie;
  await context.addCookies([{ name: SESSION_COOKIE, value: session, url: origin }]);
  await page.goto(origin + path);
  return { page, problems };
}

const PAGES: [name: string, path: string, user?: string | null][] = [
  ['sign-in', '/dashboard', null],
  ['monitors', '/dashboard'],
  ['no-monitors', '/dashboard', 'new'],
  ['monitor', '/dashboard/monitors/shop'],
  ['paused-monitor', '/dashboard/monitors/paused'],
  ['alerts-saved', '/dashboard/monitors/shop?saved=alerts#save-alerts'],
  ['snoozed', '/dashboard/monitors/shop?saved=snooze#snooze'],
  ['paid', '/dashboard?billing=paid'],
  ['paid-signed-out', '/dashboard?billing=cancelled', null],
  ['history', '/dashboard/monitors/shop/history?status=passed'],
  ['moved', '/dashboard/monitors/moved'],
  ['moved-history', '/dashboard/monitors/moved/history'],
  ['delete', '/dashboard/monitors/shop/delete'],
  ['run', '/dashboard/runs/r1'],
  ['first-run', '/dashboard/runs/first'],
  ['accepted-run', '/dashboard/runs/accepted'],
  ['failed-run', '/dashboard/runs/failed'],
  ['same-run', '/dashboard/runs/same'],
  ['gone-baseline', '/dashboard/runs/gone-baseline'],
  ['refused-run', '/dashboard/runs/new-again'],
  ['refused-monitor', '/dashboard/monitors/refused'],
  ['queued-run', '/dashboard/runs/queued'],
  ['mixed-run', '/dashboard/runs/mixed'],
  ['partly-saved-run', '/dashboard/runs/partly-saved'],
  ['accepted-error-run', '/dashboard/runs/accepted-error'],
  ['down-run', '/dashboard/runs/down'],
  ['mixed-report', '/dashboard/runs/mixed/report'],
  ['report', '/dashboard/runs/r1/report'],
  ['long-error-run', '/dashboard/runs/long-error'],
  ['long-error-report', '/dashboard/runs/long-error/report'],
  ['change', '/dashboard/runs/r1/diffs/r1-checkout-diff'],
  ['swipe', '/dashboard/runs/swipe/diffs/swipe-checkout-current'],
  ['saved-beside-changes', '/dashboard/runs/swipe'],
  ['regions', '/dashboard/settings/masks'],
  ['attachments', '/dashboard/runs/r1/attachments'],
  ['no-keys', '/dashboard/settings/keys', 'new'],
  ['keys', '/dashboard/settings/keys'],
  ['all-keys', '/dashboard/settings/keys', 'full'],
  ['revoke-key', '/dashboard/settings/keys/000000000000/delete'],
];

vi.setConfig({ testTimeout: 20_000 });

describe.each(PAGES)('%s', (name, path, user) => {
  // 320 px is the narrowest phone, and 640 by 400 a laptop at 200% zoom, and 768 a tablet.
  it.each([[320, 568, 'light'], [390, 844, 'light'], [390, 844, 'dark'], [640, 400, 'light'], [768, 1024, 'light'], [1280, 900, 'light'], [1280, 900, 'dark']] as const)('at %i by %ipx, %s', async (width, height, scheme) => {
    const { page, problems } = await open(path, { user, width, height, scheme });
    try {
      if (shots) await page.screenshot({ path: join(shots, `${name}-${width}-${scheme}.png`), fullPage: true });
      const found = await page.evaluate(async (source) => {
        new Function(source)();
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const { violations } = await (globalThis as any).axe.run();
        const low = [...document.querySelectorAll('main :is(button, .btn, summary, input:not([type=checkbox], [type=radio])), header :is(a, button)'), ...(innerWidth <= 900 ? document.querySelectorAll('.nobody, .site, td a, .lines a') : [])]
          .filter((el) => { const box = el.getBoundingClientRect(); return box.height > 0 && box.height < 43.5; })
          .map((el) => el.outerHTML.slice(0, 80));
        return {
          violations: violations.map((v: { id: string; nodes: { html: string }[] }) => `${v.id}: ${v.nodes[0].html.slice(0, 160)}`),
          sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          low,
          // What is wider than its cell covers the one beside it.
          covers: [...document.querySelectorAll('main :is(td, dd, li, p)')].filter((el) => el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1 && !el.closest('.sr, .strip')).map((el) => el.outerHTML.slice(0, 80)),
        };
      }, axe).catch((error: Error) => { throw new Error(`${name}: ${error.message}`); });
      expect(found).toEqual({ violations: [], sideways: 0, low: [], covers: [] });
      expect(problems).toEqual([]);
    } finally {
      await page.context().close();
    }
  });
});

describe.each([['with', true], ['without', false]] as const)('a person %s scripts', (_how, script) => {
  it.each([[320, 'light'], [1920, 'dark']] as const)('creates an API key, keeps it and revokes it at %ipx, %s', async (width, scheme) => {
    const user = `keys-${script}-${width}`;
    await getMemoryStore().createUser({ id: user, plan: 'free', createdAt: ago(1) });
    const { page, problems } = await open('/dashboard/settings/keys', { user, width, scheme, script });
    await page.getByLabel('Name').fill('CI');
    await page.getByRole('button', { name: 'Create key' }).click();
    const key = await page.locator('#new-key').textContent();
    expect(key).toMatch(/^fg_[0-9a-f]{48}$/);
    if (shots) await page.screenshot({ path: join(shots, `new-key-${width}-${scheme}-${script}.png`), fullPage: true });
    const copy = page.getByRole('button', { name: 'Copy' });
    expect(await copy.isVisible()).toBe(script);
    if (script) {
      expect(await page.evaluate(() => document.activeElement?.id)).toBe('new-key-title');
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
      const { violations } = await page.evaluate(async (source) => {
        new Function(source)();
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return (globalThis as any).axe.run();
      }, axe).catch((error: Error) => { throw error; });
      expect(violations).toEqual([]);
      await copy.click();
      await expect.poll(() => page.locator('#copy-status').textContent()).toMatch(/Copied|copy it yourself/);
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
      await copy.click();
      await expect.poll(() => page.locator('#copy-status').textContent()).toBe('Copied');
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(key);
      await page.reload();
      expect(await page.locator('#new-key').count()).toBe(0);
      expect(await getMemoryStore().listApiKeys(user)).toHaveLength(1);
    } else {
      await page.getByRole('link', { name: 'I have saved it' }).click();
    }
    await page.getByRole('link', { name: 'Revoke CI' }).click();
    await page.getByRole('button', { name: 'Revoke' }).click();
    await page.getByText('You have no API keys').waitFor();
    expect(await getMemoryStore().listApiKeys(user)).toEqual([]);
    expect(problems).toEqual([]);
    await page.context().close();
  });
});

describe('a person with a browser', () => {
  it.each([[390, 'screen'], [768, 'screen'], [718, 'print']] as const)('reads a long error across the whole report, at %i px on %s', async (width, media) => {
    const { page } = await open('/dashboard/runs/long-error/report', { width, scheme: 'light' });
    await page.emulateMedia({ media });
    if (shots) await page.screenshot({ path: join(shots, `long-error-report-${media}-${width}.png`), fullPage: true });
    const [error, table] = await page.evaluate(() => ['td:has(.reason)', 'table'].map((selector) => document.querySelector(selector)!.getBoundingClientRect().width));
    expect(error).toBe(table);
    await page.context().close();
  });

  it('sees on the overview which site has pages that are not compared', async () => {
    const { page } = await open('/dashboard', { width: 1280, scheme: 'light' });
    const row = page.getByRole('row').filter({ has: page.getByRole('link', { name: 'Refused', exact: true }) });
    expect((await row.getByRole('cell').nth(1).innerText()).trim()).toBe('2 pages not compared');
    expect(await page.locator('h1').innerText()).toBe('2 of 6 sites need a look');
    await page.context().close();
  });

  it.each([761, 768, 780, 820, 850, 900, 1280])('keeps the bar in one row when every run of the month is used, at %i px', async (width) => {
    // The bold link is the widest, and "Ignored regions" is the longest one.
    const { page } = await open('/dashboard/settings/masks', { width, scheme: 'light' });
    const found = await page.evaluate((spend) => {
      document.querySelector('.bar-end .spend')?.remove();
      document.querySelector('.bar-end')!.insertAdjacentHTML('afterbegin', spend);
      const bar = document.querySelector('.bar')!;
      const boxes = [...bar.querySelectorAll('.brand, nav a, .spend, button')].map((el) => el.getBoundingClientRect());
      const middles = boxes.map((box) => box.top + box.height / 2);
      return { height: bar.getBoundingClientRect().height, spread: Math.max(...middles) - Math.min(...middles), sideways: document.documentElement.scrollWidth - innerWidth };
    }, renderSpendChip({ planName: 'Business', runs: 500, runsLimit: 500 } as Parameters<typeof renderSpendChip>[0]));
    expect(found.spread).toBeLessThan(3);
    expect(found.height).toBeLessThanOrEqual(65);
    expect(found.sideways).toBeLessThanOrEqual(0);
    await page.context().close();
  });

  it('is led from a monitor to the run whose pictures can be saved', async () => {
    const { page } = await open('/dashboard/monitors/refused', { width: 390, scheme: 'light' });
    expect(await page.locator('.notice').innerText()).toContain('until you save a picture of them: / at 1440px, /pricing at 1440px.');
    await page.getByRole('link', { name: 'Look at the new pictures' }).click();
    expect(new URL(page.url()).pathname).toBe('/dashboard/runs/new-again');
    expect(await page.getByRole('button', { name: 'Save as baselines' }).isVisible()).toBe(true);
    const gap = await page.evaluate(() => document.querySelector('.group')!.getBoundingClientRect().top - document.querySelector('.same')!.getBoundingClientRect().bottom);
    expect(gap).toBeGreaterThanOrEqual(24);
    await page.context().close();
  });

  it.each(['/dashboard/runs/r1', '/dashboard/monitors/shop'])('sees the facts in two columns on a phone: %s', async (path) => {
    const { page } = await open(path, { width: 390, scheme: 'light' });
    const lefts = await page.evaluate(() => [...document.querySelectorAll('.facts > div')].map((el) => Math.round(el.getBoundingClientRect().left)));
    expect(new Set(lefts).size).toBe(2);
    await page.context().close();
  });

  // R-1014, R-1015
  it('lists many pages over the whole width on a phone, and prints all of them and every frame', async () => {
    const { page } = await open('/dashboard/monitors/shop', { width: 390, scheme: 'light' });
    await page.evaluate(() => {
      const pages = document.querySelectorAll('.facts > div')[2]!;
      pages.className = 'wide';
      pages.querySelector('dd')!.innerHTML = '/a, /b<details><summary>and 40 more</summary>/c, /d</details>';
      const strip = document.querySelector('.strip')!;
      strip.innerHTML = strip.children[0]!.outerHTML.repeat(40);
    });
    const measure = () => page.evaluate(() => {
      const strip = document.querySelector('.strip')!;
      return {
        share: document.querySelector('.facts .wide')!.getBoundingClientRect().width / document.querySelector('.facts')!.getBoundingClientRect().width,
        cut: strip.scrollWidth > strip.clientWidth,
        rest: document.querySelector('.facts details')!.getBoundingClientRect().height > 0 && document.querySelector('.facts summary')!.getBoundingClientRect().height,
      };
    });
    const onScreen = await measure();
    expect(onScreen.share).toBeCloseTo(1, 1);
    expect(onScreen.rest).toBeGreaterThanOrEqual(44);
    await page.emulateMedia({ media: 'print' });
    expect(await measure()).toMatchObject({ cut: false, rest: 0 });
    // R-1036: the paper says which filter it has.
    await page.goto(`${origin}/dashboard/monitors/shop/history?status=passed`);
    expect(await page.locator('.filters a:visible').allTextContents()).toEqual(['Passed', 'All']);
    // R-1062: and which monitor it is of.
    expect(await page.locator('.on-paper').innerText()).toContain('Shop');
    await page.emulateMedia({ media: 'screen' });
    expect(await page.locator('.on-paper').isVisible()).toBe(false);
    await page.context().close();
  });

  it('selects a change and accepts it', async () => {
    const { page, problems } = await open('/dashboard/runs/r1', { width: 1280, scheme: 'light' });
    await page.getByRole('button', { name: 'Accept selected' }).click();
    expect(await page.locator('#bulk-count').textContent()).toBe('Select a change first');
    await page.getByLabel('Select /checkout').check();
    expect(await page.locator('#bulk-count').textContent()).toBe('1 selected');
    expect(problems).toEqual([]);
    await page.context().close();
  });

  const press = (name: string) => (page: Page) => page.getByRole('button', { name, exact: true }).click();
  type Form = [what: string, path: (id: string) => string, act: (page: Page, id: string) => Promise<unknown>, said: string | RegExp];
  const forms: Form[] = [
    ['adds a monitor', () => '/dashboard', async (page) => {
      await page.getByText('Add a monitor').click();
      await page.getByLabel('Name', { exact: true }).fill('New');
      await page.getByLabel('Address').fill('https://93.184.216.34');
      await press('Create monitor')(page);
    }, /The monitor is added/],
    ['pauses a monitor on the list', () => '/dashboard', (page, id) => press(`Pause ${id}`)(page), 'Resume'],
    ['pauses a monitor on its page', (id) => `/dashboard/monitors/${id}`, press('Pause'), 'Resume'],
    ['deletes a monitor', (id) => `/dashboard/monitors/${id}/delete`, press('Delete'), 'The monitor is deleted.'],
    ['saves alerts', (id) => `/dashboard/monitors/${id}`, press('Save alerts'), 'Saved'],
    ['snoozes alerts', (id) => `/dashboard/monitors/${id}`, press('Snooze alerts'), /^No alerts until/],
    ['turns alerts on again', (id) => `/dashboard/monitors/${id}`, async (page) => {
      await page.getByLabel('Hours').fill('0');
      await press('Snooze alerts')(page);
    }, 'Alerts are on'],
    ['accepts selected changes', (id) => `/dashboard/runs/${id}`, async (page) => {
      await page.getByLabel('Select /5 @').check();
      await press('Accept selected')(page);
    }, 'Your answer is saved.'],
    ['answers a change', (id) => `/dashboard/runs/${id}/diffs/${id}-0`, (page) => page.locator('#approve').click(), 'Your answer is saved. This is the next change.'],
    ['answers the last change', (id) => `/dashboard/runs/${id}/diffs/${id}-5`, (page) => page.locator('#reject').click(), 'Your answer is saved.'],
    ['saves the first baselines', (id) => `/dashboard/runs/${id}-first`, press('Save as baselines'), 'Your answer is saved.'],
    ['takes baselines back', (id) => `/dashboard/runs/${id}-accepted`, press('Take back'), /^Taken back/],
    ['deletes a region', (id) => `/dashboard/settings/masks/${id}/delete`, press('Delete'), /^The region is deleted/],
    ['revokes a key', () => '/dashboard/settings/keys', async (page) => {
      await page.getByRole('link', { name: 'Revoke' }).first().click();
      await press('Revoke')(page);
    }, 'The key is revoked.'],
    ['joins a team', (id) => `/dashboard/invite/${id}`, press('Join the team'), /^You joined/],
  ];
  describe.each([['with', true], ['without', false]] as const)('%s scripts', (_how, script) => {
    it.each(forms.flatMap((form) => [[390, 844], [1280, 800]].map(([width, height]) => [form[0], width, height, form] as const)))(
      '%s and sees the result at %i by %ipx', async (what, width, height, [, path, act, said]) => {
        const id = `${what.replaceAll(' ', '-')}-${width}-${script}`;
        const store = getMemoryStore();
        await store.createUser({ id, plan: 'business', githubLogin: id, email: `${id}@example.com`, createdAt: ago(9) });
        // Enough of everything that a page is longer than the window.
        for (let i = 0; i < 8; i++) await store.createMonitor({ ...monitor(i === 5 ? id : `${id}-${i}`, i === 5 ? id : `Site ${i}`), userId: id });
        await store.createRun(run(id, { results: [0, 1, 2, 3, 4, 5].map((n) => result(`/${n}`, 'regression', 4)) }), id);
        await store.createRun(run(`${id}-first`, { status: 'failed', error: NO_COMPARISON_ERROR, results: [result('/', 'new', 0)] }), id);
        await store.createRun(run(`${id}-accepted`, { results: [result('/', 'new', 0)], baselinesApproved: true }), id);
        const pictures = [
          ...[0, 1, 2, 3, 4, 5].flatMap((n) => (['baseline', 'current', 'diff'] as const).map((type) => ({ id: type === 'diff' ? `${id}-${n}` : `${id}-${n}-${type}`, runId: id, route: `/${n}`, type }))),
          ...['first', 'accepted'].map((kind) => ({ id: `${id}-${kind}-shot`, runId: `${id}-${kind}`, route: '/', type: 'current' as const })),
        ];
        for (const shot of pictures) await store.addScreenshot({ ...shot, viewport: 1440, browser: 'chromium', r2Key: shot.id, createdAt: ago(9) });
        for (let i = 0; i < 12; i++) await store.createMask({ id: i ? `${id}-${i}` : id, userId: id, route: `/${i}`, viewport: 1440, x: 1, y: 1, width: 9, height: 9, createdAt: ago(9) });
        for (let i = 0; i < 2; i++) await store.createApiKey({ keyHash: `${i}`.repeat(12) + id, userId: id, name: `Key ${i}`, createdAt: ago(9) });
        await store.createTeam({ id: `team-${id}`, name: 'Acme', plan: 'business', createdAt: ago(9) }, 'ann');
        await store.createInvitation({ id, token: id, teamId: `team-${id}`, email: `${id}@example.com`, role: 'member', status: 'pending', invitedBy: 'ann', createdAt: ago(9), expiresAt: ago(-900) } as never);

        const { page } = await open(path(id), { user: id, width, height, scheme: 'light', script });
        await act(page, id);
        const result_ = page.locator('main :is([role=status], [role=status] *, button, h1)').getByText(said).or(page.locator('main :is([role=status], button, h1)').filter({ hasText: said })).first();
        await result_.waitFor({ timeout: 8000 });
        if (shots) await page.screenshot({ path: join(shots, `result-${id}.png`) });
        const box = (await result_.boundingBox())!;
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.y + box.height).toBeLessThanOrEqual(height);
        await page.context().close();
      });
  });

  it('is told to select a change first without JavaScript', async () => {
    const { page } = await open('/dashboard/runs/r1', { width: 390, scheme: 'light', script: false });
    const answer = page.waitForResponse((res) => res.request().method() === 'POST');
    await page.getByRole('button', { name: 'Accept selected' }).click();
    expect((await answer).status()).toBe(400);
    expect(await page.getByRole('alert').innerText()).toBe('Select a change first.');
    await page.context().close();
  });

  it('can scroll the strip of a monitor without pictures with the keyboard', async () => {
    await getMemoryStore().createMonitor(monitor('down', 'Down', { lastStatus: 'error' }));
    for (let i = 0; i < 20; i++) await getMemoryStore().addMonitorRun({ id: `down${i}`, monitorId: 'down', userId: 'ann', status: 'error', regressionsCount: 0, attempts: 2, error: 'No answer', createdAt: ago(60 * i) });
    const { page } = await open('/dashboard/monitors/down', { width: 390, scheme: 'light' });
    const strip = page.getByRole('list', { name: 'Last runs, newest first' });
    expect(await strip.getAttribute('tabindex')).toBe('0');
    await strip.press('ArrowRight');
    await expect.poll(() => strip.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
    await page.context().close();
    await getMemoryStore().deleteMonitor('down', 'ann');
  });

  it('compares by swiping', async () => {
    const { page } = await open('/dashboard/runs/r1/diffs/r1-checkout-diff', { width: 1280, scheme: 'dark' });
    await page.getByText('Swipe').click();
    expect(await page.locator('#swipe-base-img').isVisible()).toBe(true);
    expect(await page.locator('#base-pane').evaluate((el) => (el as HTMLElement).style.clipPath)).toBe('inset(0px 0px 0px 50%)');
    await page.context().close();
  });

  // R-792
  it.each([[390, 'light', false], [390, 'dark', true], [1280, 'dark', false], [1280, 'light', true]] as const)('sees which side of the seam is which at %i px, %s, contrast theme: %s', async (width, scheme, forced) => {
    const { page, problems } = await open('/dashboard/runs/swipe/diffs/swipe-checkout-current', { width, scheme, forced });
    const seam = page.locator('#seam .seam');
    const at = async () => { const [line, stage] = [await seam.boundingBox(), await page.locator('#stage-inner').boundingBox()]; return ((line!.x + line!.width / 2 - stage!.x) / stage!.width) * 100; };
    expect(await at()).toBeCloseTo(50, 0);
    expect(await seam.locator('span').allInnerTexts()).toEqual(['Baseline', 'Current']);
    const line = (await seam.boundingBox())!;
    const [before, after] = await Promise.all([0, 1].map((i) => seam.locator('span').nth(i).boundingBox()));
    expect(before!.x + before!.width).toBeLessThanOrEqual(line.x);
    expect(after!.x).toBeGreaterThanOrEqual(line.x + line.width);
    expect(await seam.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(240, 154, 69)');
    if (shots) await page.screenshot({ path: join(shots, `seam-${width}-${scheme}${forced ? '-forced' : ''}.png`) });
    // With the pointer on the picture, and with the keys.
    const stage = (await page.locator('#stage-inner').boundingBox())!;
    await page.mouse.move(stage.x + stage.width / 2, stage.y + 60);
    await page.mouse.down();
    await page.mouse.move(stage.x + stage.width / 4, stage.y + 60);
    await page.mouse.up();
    expect(await at()).toBeCloseTo(25, 0);
    await page.locator('#stage-slider').focus();
    await page.keyboard.press('End');
    expect(await at()).toBeCloseTo(100, 0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    expect(problems).toEqual([]);
    await page.context().close();
  });

  // R-790
  it('reads the width beside a name that runs from right to left', async () => {
    const { page } = await open('/dashboard/runs/swipe', { width: 1280, scheme: 'light' });
    const [name, width] = await page.locator('h2', { hasText: 'المنتجات' }).evaluate((h2) => {
      const range = document.createRange();
      const text = h2.lastChild!;
      range.setStart(text, text.textContent!.indexOf('1440'));
      range.setEnd(text, text.textContent!.length);
      return [h2.querySelector('bdi')!.getBoundingClientRect().right, range.getBoundingClientRect().left];
    });
    expect(width!).toBeGreaterThan(name!);
    await page.context().close();
  });

  it('sees the picture and the question at 200% zoom', async () => {
    const { page } = await open('/dashboard/runs/r1/diffs/r1-checkout-diff', { width: 640, height: 400, scheme: 'light' });
    await page.locator('#base-img').scrollIntoViewIfNeeded();
    const dock = await page.locator('.dock').boundingBox();
    expect(dock!.height).toBeLessThan(400 / 5);
    await page.context().close();
  });

  it.each([
    ['run', 1280, 800], ['run', 390, 844], ['run', 320, 568], ['run', 640, 400], ['run', 800, 600],
    ['change', 1280, 800], ['change', 390, 844], ['change', 320, 568], ['change', 640, 400], ['change', 800, 600],
    ['many', 1280, 800], ['many', 390, 844], ['many', 320, 568], ['many', 640, 400], ['many', 800, 600],
    ['partly', 390, 664], ['partly', 320, 568], ['partly', 390, 844, true], ['partly', 320, 568, true], ['partly', 640, 400, true], ['partly', 768, 1024, true],
    ['change', 390, 664, true], ['first', 640, 400, true],
  ] as [string, number, number, boolean?][])('sees what has the focus above the question: %s at %i by %ipx', async (name, width, height, large) => {
    const path = { run: '/dashboard/runs/first', change: '/dashboard/runs/r1/diffs/r1-checkout-diff', many: '/dashboard/runs/many', partly: '/dashboard/runs/partly-saved', first: '/dashboard/runs/first' }[name]!;
    const { page } = await open(path, { width, height, scheme: 'light', large });
    // Pictures that load while the test moves on would move the page.
    await page.evaluate(() => Promise.all([...document.images].map((img) => { img.loading = 'eager'; return img.decode().catch(() => {}); })));
    const hidden: string[] = [];
    let stops = 0;
    for (const key of ['Tab', 'Shift+Tab']) {
      for (let i = 0; i < 60; i++) {
        await page.keyboard.press(key);
        const stop = await page.evaluate(() => {
          const el = document.activeElement;
          const dock = document.querySelector('.dock')!;
          if (!el || el === document.body) return 'end';
          if (dock.contains(el)) return '';
          const box = (el.closest('.pick, .seg label') ?? el).getBoundingClientRect();
          const covered = box.bottom > dock.getBoundingClientRect().top + 0.5 && box.height < 200;
          return covered || box.top >= innerHeight ? el.outerHTML.slice(0, 120) : '';
        });
        if (stop === 'end') break;
        stops++;
        if (stop) hidden.push(`${key}: ${stop}`);
      }
    }
    expect(stops).toBeGreaterThan(5);
    expect(hidden).toEqual([]);
    await page.context().close();
  });

  it.each([561, 640, 700, 744, 768])('has the header in the order of the keyboard at %ipx', async (width) => {
    const { page } = await open('/dashboard', { width, scheme: 'light' });
    const boxes = await page.locator('header :is(a, button)').evaluateAll((all) => all.map((el) => { const { x, y } = el.getBoundingClientRect(); return { x, row: Math.round(y / 40) }; }));
    expect([...boxes].sort((a, b) => a.row - b.row || a.x - b.x)).toEqual(boxes);
    await page.context().close();
  });

  it.each([390, 556])('has the pages on a line of their own at %ipx', async (width) => {
    const { page } = await open('/dashboard', { width, scheme: 'light' });
    const bottom = await page.locator('header button').evaluate((el) => el.getBoundingClientRect().bottom);
    expect((await page.locator('header nav').boundingBox())!.y).toBeGreaterThanOrEqual(bottom);
    await page.context().close();
  });

  it('prints a run without the question and the buttons', async () => {
    const { page } = await open('/dashboard/runs/mixed', { width: 718, height: 1047, scheme: 'dark' });
    await page.emulateMedia({ media: 'print' });
    expect(await page.locator(':is(.dock, button, .btn, nav):visible').count()).toBe(0);
    expect(await page.locator('h1').isVisible()).toBe(true);
    // Browsers print no backgrounds, so what stands on film has to be dark.
    expect(await page.locator('.shots figcaption').first().evaluate((el) => getComputedStyle(el).colorScheme)).toBe('light');
    await page.context().close();
  });

  // R-856, R-861
  it('shows an answer also after the Back button, and says how much changed', async () => {
    const store = getMemoryStore();
    await store.createUser({ id: 'back', plan: 'business', githubLogin: 'back', email: 'back@example.com', createdAt: ago(9) });
    await store.createRun(run('back', { results: [0, 1].map((n) => result(`/${n}`, 'regression', 4)) }), 'back');
    for (const n of [0, 1]) for (const type of ['baseline', 'current', 'diff'] as const) await store.addScreenshot({ id: `back-${n}-${type}`, runId: 'back', route: `/${n}`, type, viewport: 1440, browser: 'chromium', r2Key: `back-${n}-${type}`, createdAt: ago(9) });
    const { page } = await open('/dashboard/runs/back', { user: 'back', width: 1280, scheme: 'light' });
    const before = await page.locator('main').innerText();
    await page.locator('a[href*="/diffs/"]').first().click();
    expect(await page.locator('.viewer-title').innerText()).toMatch(/Regression\s+4\.00%/);
    await page.locator('#reject').click();
    await page.getByText('Your answer is saved.').first().waitFor();
    while (!page.url().endsWith('/dashboard/runs/back')) await page.goBack();
    const after = await page.locator('main').innerText();
    expect(after).not.toBe(before);
    await page.reload();
    expect(await page.locator('main').innerText()).toBe(after);
    await page.context().close();
  });

  // R-865 to R-867
  it('keeps ticks on their pages after the Back button, and sends no form again', async () => {
    const store = getMemoryStore();
    await store.createUser({ id: 'ticks', plan: 'business', githubLogin: 'ticks', email: 'ticks@example.com', createdAt: ago(9) });
    await store.createRun(run('ticks', { results: [...['/a', '/b', '/broken', '/c'].map((route) => result(route, 'new', 0)), result('/changed', 'regression', 4)] }), 'ticks');
    for (const route of ['/a', '/b', '/broken', '/c', '/changed']) await store.addScreenshot({ id: `ticks${route}`, runId: 'ticks', route, type: 'current', viewport: 1440, browser: 'chromium', r2Key: `ticks${route}`, createdAt: ago(9) });
    for (const type of ['baseline', 'diff'] as const) await store.addScreenshot({ id: `ticks-${type}`, runId: 'ticks', route: '/changed', type, viewport: 1440, browser: 'chromium', r2Key: `ticks-${type}`, createdAt: ago(9) });
    const { page } = await open('/dashboard/runs/ticks', { user: 'ticks', width: 1280, scheme: 'light' });
    const ticked = (): Promise<string[]> => page.locator('.diff-select:checked').evaluateAll((all) => all.map((box) => (box as HTMLInputElement).value));
    const bar = page.locator('#bulk-count');
    for (const name of ['/a', '/b']) await page.locator(`.diff-select[value="ticks${name}"]`).check();
    await page.locator('a[href*="/diffs/"]').first().click();
    await page.goBack();
    expect([await ticked(), await bar.innerText()]).toEqual([['ticks/a', 'ticks/b'], '2 selected']);
    await page.getByRole('button', { name: 'Accept selected' }).click();
    await page.getByText('Your answer is saved.').waitFor();
    await page.goBack();
    expect([await ticked(), await bar.innerText()]).toEqual([[], '0 selected']);
    await page.getByRole('button', { name: 'Accept selected' }).click();
    expect(await bar.innerText()).toBe('Select a change first');

    // A refused form stays as it was typed, and the page shows without a question.
    await store.createMonitor({ ...monitor('ticks', 'Ticks'), userId: 'ticks' });
    await page.goto(new URL('/dashboard/monitors/ticks', page.url()).href);
    const email = page.locator('#alerts input[name=email]');
    await email.fill('team@example.com, boss@');
    await page.locator('#save-alerts').click();
    await page.getByRole('alert').waitFor();
    await page.goto(new URL('/dashboard', page.url()).href);
    await page.goBack();
    expect([await page.getByRole('alert').isVisible(), await email.inputValue()]).toEqual([true, 'team@example.com, boss@']);
    await page.context().close();
    await store.deleteMonitor('ticks', 'ticks');
  });

  // R-1281: at 400% zoom. Where there is room, the header is in view too.
  it('shows after an answer what was done, in a small window too', async () => {
    const store = getMemoryStore();
    await store.createUser({ id: 'small', plan: 'business', githubLogin: 'small', email: 'small@example.com', createdAt: ago(9) });
    for (const [width, height] of [[320, 256], [360, 640], [1280, 800]] as const) {
      const { page } = await open('/dashboard/settings/keys?done=key-revoked#title', { user: 'small', width, scheme: 'light' });
      await page.setViewportSize({ width, height });
      const address = page.url();
      await page.goto('about:blank');
      await page.goto(address);
      const message = (await page.getByText('The key is revoked.').boundingBox())!;
      expect(message.y + message.height).toBeLessThan(height);
      if (height > 400) expect(await page.evaluate(() => scrollY)).toBe(0);
      await page.context().close();
    }
  });

  // R-885: the tick of a page that got a "no" meanwhile would turn it into a yes.
  it('does not keep the tick of a change that was rejected since', async () => {
    const store = getMemoryStore();
    await store.createUser({ id: 'no', plan: 'business', githubLogin: 'no', email: 'no@example.com', createdAt: ago(9) });
    await store.createRun(run('no', { results: ['/a', '/b', '/c'].map((route) => result(route, 'regression', 4)) }), 'no');
    for (const route of ['/a', '/b', '/c']) for (const type of ['baseline', 'current', 'diff'] as const) await store.addScreenshot({ id: `no${route}-${type}`, runId: 'no', route, type, viewport: 1440, browser: 'chromium', r2Key: `no${route}-${type}`, createdAt: ago(9) });
    const { page } = await open('/dashboard/runs/no', { user: 'no', width: 1280, scheme: 'light' });
    await page.locator('#select-all').click();
    await page.getByRole('link', { name: 'Look closer' }).nth(1).click();
    await page.locator('#reject').click();
    await page.waitForURL(/done=answered/);
    while (!page.url().endsWith('/runs/no')) await page.goBack();
    expect(await page.locator('.diff-select:checked').evaluateAll((all) => all.map((box) => (box as HTMLInputElement).value.slice(0, 4)))).toEqual(['no/a', 'no/c']);
    expect(await page.locator('#bulk-count').innerText()).toBe('2 selected');
    await page.getByRole('button', { name: 'Accept selected' }).click();
    await page.getByText('Your answer is saved.').waitFor();
    expect((await savedPages('no')).sort()).toEqual(['/a', '/c']);

    // R-886
    await store.updateRun('no', { status: 'running' });
    await page.locator('.diff-select').first().check();
    await page.getByRole('button', { name: /^(Accept selected|Save as baselines)$/ }).click();
    await page.getByRole('alert').waitFor();
    await store.updateRun('no', { status: 'completed' });
    if (await page.locator('.diff-select').count()) await page.locator('.diff-select').first().check();
    expect(await page.evaluate(() => history.state)).toBeNull();
    await page.goto(page.url());
    expect(new URL(page.url()).pathname).toBe('/dashboard/runs/no');
    await page.context().close();
  });

  // R-913
  it('leads from the address of a form to its page', async () => {
    const { page } = await open('/dashboard', { width: 1280, scheme: 'light' });
    for (const [form, home] of [
      ['/dashboard/monitors', '/dashboard'], ['/dashboard/monitors/shop/alerts', '/dashboard/monitors/shop'], ['/dashboard/monitors/shop/snooze', '/dashboard/monitors/shop'],
      ['/dashboard/runs/r1/take-back', '/dashboard/runs/r1'], ['/dashboard/runs/swipe/diffs/swipe-checkout-diff/reject', '/dashboard/runs/swipe/diffs/swipe-checkout-diff'],
    ]) {
      await page.goto(origin + form);
      expect(new URL(page.url()).pathname).toBe(home);
    }
    await page.context().close();
  });

  // R-887
  it('says of a picture that failed before the script ran that it is not loaded', async () => {
    const { page } = await open('/dashboard', { width: 1280, scheme: 'light' });
    await page.route('**/raw', (route) => route.fulfill({ status: 404 }));
    await page.route('**/dashboard/runs/r1', async (route) => {
      const response = await route.fetch();
      // The pictures come first, and the script waits for another one that takes a while.
      await route.fulfill({ response, body: (await response.text()).replace(/(<script nonce="[^"]+">)\s*\(function\(\)\{\s*function updateCount/, '<style>@import "/slow.css";</style>$&').replaceAll('loading="lazy"', '') });
    });
    await page.route('**/slow.css', async (route) => { await new Promise((done) => setTimeout(done, 1200)); await route.fulfill({ contentType: 'text/css', body: '' }); });
    await page.goto(new URL('/dashboard/runs/r1', page.url()).href);
    await page.getByText('Not loaded').first().waitFor();
    expect(await page.locator('.shots .waiting').count()).toBe(0);
    await page.context().close();
  });

  // R-868
  it('loads a kept page again only when something was sent since', async () => {
    const { page } = await open('/dashboard/monitors/shop', { width: 390, scheme: 'light' });
    const comesBack = async (): Promise<boolean> => {
      await page.evaluate(() => { (window as { isOld?: boolean }).isOld = true; });
      await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
      await page.waitForTimeout(300);
      await page.waitForLoadState();
      return page.evaluate(() => (window as { isOld?: boolean }).isOld !== true);
    };
    expect(await comesBack()).toBe(false);
    await page.evaluate(() => sessionStorage.setItem('fg-sent', String(Date.now())));
    expect(await comesBack()).toBe(true);
    await page.context().close();
  });

  // R-871, R-875
  it.each([[720, 2400, true, 1280], [720, 300, true, 1280], [720, 2400, false, 1280], [720, 300, true, 390]])('keeps the changes in their place while pictures of %i×%i load, and says when one is missing (size known: %s, screen: %ipx)', async (width, height, isKnown, screen) => {
    const store = getMemoryStore();
    const id = `room-${height}-${isKnown}-${screen}`;
    await store.createRun(run(id, { results: ['/a', '/b', '/c'].map((route) => result(route, 'regression', 4)) }), 'ann');
    for (const route of ['/a', '/b', '/c']) for (const type of ['baseline', 'current', 'diff'] as const) await store.addScreenshot({ id: `${id}${route}-${type}`, runId: id, route, type, viewport: 1440, browser: 'chromium', r2Key: `${id}${route}-${type}`, ...(isKnown ? { width, height } : {}), createdAt: ago(9) });
    const { page } = await open('/dashboard', { width: 1280, scheme: 'light' });
    let go = (): void => {};
    const loaded = new Promise<void>((done) => { go = done; });
    await page.setViewportSize({ width, height });
    const picture = await page.screenshot();
    await page.setViewportSize({ width: screen, height: 900 });
    let first = true;
    await page.route('**/raw', async (route) => {
      const isFirst = first;
      first = false;
      await loaded;
      await (isFirst ? route.abort() : route.fulfill({ body: picture, contentType: 'image/png' }));
    });
    await page.goto(`${origin}/dashboard/runs/${id}`, { waitUntil: 'domcontentloaded' });
    const places = () => page.locator('.group').evaluateAll((all) => all.slice(0, 3).map((el) => Math.round(el.getBoundingClientRect().top + scrollY)));
    const before = await places();
    expect(await page.locator('.shots .waiting').count()).toBeGreaterThan(1);
    // R-896: over the picture, whose background would cover it.
    expect(await page.locator('.shots .waiting').first().evaluate((el) => getComputedStyle(el, '::before').zIndex)).toBe('1');
    // R-921: in the middle of what is on screen, also of a picture that is cut.
    const [word, box] = await page.locator('.shots .waiting').first().evaluate((el) => [parseFloat(getComputedStyle(el, '::before').height), el.clientHeight]);
    expect(Math.abs(word! - box!)).toBeLessThan(2);
    if (shots) await page.screenshot({ path: join(shots, `waiting-${screen}-${height}-${isKnown}.png`) });
    go();
    await page.getByText('Not loaded').first().waitFor();
    await expect.poll(() => page.locator('.shots .waiting').evaluateAll((all) => all.filter((el) => el.getBoundingClientRect().top < innerHeight).length)).toBe(0);
    expect(await places()).toEqual(before);
    for (const outcome of await page.locator('.outcome').all()) expect(await outcome.evaluate((el) => { const [badge, percent] = [...el.children].map((part) => part.getBoundingClientRect()); return percent!.top < badge!.bottom; })).toBe(true);
    await page.context().close();
  });

  // R-877
  it('tells a guest who is not signed in about the invitation', async () => {
    const { page } = await open('/dashboard/invite/some-token', { width: 390, scheme: 'light', user: null });
    expect(await page.locator('main').innerText()).toMatch(/You are invited to a team[^]*Sign in to see which team it is/);
    await page.context().close();
  });

  // R-842
  it('prints the versions of a change side by side at one scale, on the sheet of its name', async () => {
    const { page } = await open('/dashboard/runs/swipe/diffs/swipe-checkout-current', { width: 718, height: 1047, scheme: 'light' });
    await page.emulateMedia({ media: 'print' });
    await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('.shots img')].every((img) => img.naturalWidth > 0));
    const pictures = await page.locator('.shots img').evaluateAll((all) => (all as HTMLImageElement[]).map((img) => { const { x, bottom, width, height } = img.getBoundingClientRect(); return { x, bottom, across: width / img.naturalWidth, down: height / img.naturalHeight }; }));
    expect(pictures.length).toBeGreaterThan(1);
    expect(await page.locator('.viewer-stage').isVisible()).toBe(false);
    for (const { bottom, across, down } of pictures) {
      expect(bottom).toBeLessThan(1047);
      expect(across).toBeCloseTo(pictures[0]!.across, 2);
      expect(down).toBeCloseTo(across, 2);
    }
    expect(new Set(pictures.map(({ x }) => Math.round(x))).size).toBe(pictures.length);
    // R-858, R-876: in line with the title, also on landscape paper.
    for (const width of [718, 1047]) {
      await page.setViewportSize({ width, height: 718 });
      const [title, caption] = await page.evaluate(() => ['h1', '.shots figcaption'].map((name) => document.querySelector(name)!.getBoundingClientRect().left));
      expect(caption).toBeCloseTo(title!, 0);
    }
    await page.context().close();
  });

  // R-734
  it('prints each line of a report on one sheet', async () => {
    const { page } = await open('/dashboard/runs/r1/report', { width: 718, height: 1047, scheme: 'light' });
    await page.emulateMedia({ media: 'print' });
    expect(await page.locator('tbody tr').first().evaluate((row) => getComputedStyle(row).breakInside)).toBe('avoid');
    await page.context().close();
  });

  // R-738: forced colors paint a ground behind each line, and it covered the end of a "g" in the line above.
  it.each(['/dashboard/runs/r1/report', '/dashboard/runs/mixed', '/dashboard/runs/failed'])('leaves room between the lines of a heading in forced colors: %s', async (path) => {
    const { page } = await open(path, { width: 390, scheme: 'light', forced: true });
    // At 1 the next line covers it. Archivo reaches 0.21 below the line and 0.878 above.
    const { height, size } = await page.locator('h1').first().evaluate((h1) => ({ height: parseFloat(getComputedStyle(h1).lineHeight), size: parseFloat(getComputedStyle(h1).fontSize) }));
    expect(height / size).toBeGreaterThan(1.09);
    await page.context().close();
  });

  // R-736
  it.each([
    ['an alert', () => buildEmailHtml(monitor('m', 'Shop'), [{ url: 'https://shop.example', route: LONG_ROUTE, viewport: 1440, diffPercentage: 12.3, threshold: 0.05 }])],
    ['a failed check', () => buildEmailHtml(monitor('m', 'Shop'), [{ url: 'https://shop.example', route: '/', viewport: 0, diffPercentage: 0, threshold: 0.05, kind: 'error', message: `net::ERR_TOO_MANY_REDIRECTS at https://shop.example${LONG_ROUTE}` }])],
    ['an invitation', () => buildInviteHtml(`https://api.frontguard.dev/dashboard/invite/${'0123456789abcdef'.repeat(2)}`, 'North European logistics', 'reviewer')],
  ])('fits %s by email on a phone', async (_what, html) => {
    const page = await browser.newPage({ viewport: { width: 390, height: 600 } });
    await page.setContent(`<meta name="viewport" content="width=device-width">${html()}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    // The short cells beside a long route stay in one piece.
    for (const cell of await page.getByText(/^(Viewport|Diff|1440px|12\.30%)$/).all()) {
      const lines = await cell.evaluate((el) => {
        const text = document.createRange();
        text.selectNodeContents(el);
        return text.getClientRects().length;
      });
      expect(lines).toBe(1);
    }
    await page.close();
  });

  it('says on paper which pictures are missing, because a browser does not wait for them', async () => {
    const { page, problems } = await open('/dashboard/runs/many', { width: 718, height: 400, scheme: 'light' });
    // No picture comes before the test says so.
    let arrive = () => {};
    const arrived = new Promise<void>((done) => (arrive = done));
    await page.route('**/raw', async (route) => (await arrived, route.continue()));
    await page.reload({ waitUntil: 'domcontentloaded' });
    const note = page.getByText('still loading');
    expect(await note.isVisible()).toBe(false);
    await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
    expect(await note.textContent()).toBe('18 of 18 screenshots were still loading. Close this and print again to see them all.');
    expect(await note.isVisible()).toBe(true);
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
    expect(await note.isVisible()).toBe(false);
    // Each of them loads now, also far down the page, so the next time nothing is missing.
    arrive();
    await expect.poll(() => page.evaluate(() => [...document.images].filter((image) => image.complete && image.naturalWidth > 0).length), { timeout: 15_000 }).toBe(18);
    await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
    expect(await note.isVisible()).toBe(false);
    expect(problems).toEqual([]);
    await page.context().close();
  });

  it('says it of a single missing picture', async () => {
    const { page } = await open('/dashboard/runs/many', { width: 718, height: 400, scheme: 'light' });
    // One that never answers. The page that was open can still ask for it too.
    await page.route('**/raw', (route) => (route.request().url().includes('/many--baseline/') ? undefined : route.fulfill({ status: 404 })));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.evaluate(() => {
      document.querySelectorAll<HTMLImageElement>('img[loading]').forEach((image) => (image.loading = 'eager'));
    });
    await expect.poll(() => page.evaluate(() => [...document.images].filter((image) => !image.complete).length), { timeout: 15_000 }).toBe(1);
    await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
    expect(await page.getByText('still loading').textContent()).toBe('1 of 18 screenshots was still loading. Close this and print again to see it.');
    await page.context().close();
  });

  it('does not say it on the screen after printing', async () => {
    const { page } = await open('/dashboard/runs/many', { width: 718, height: 400, scheme: 'light' });
    await page.route('**/raw', () => {});
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.pdf();
    // Removed again, and the pictures are asked for.
    expect(await page.getByText('still loading').count()).toBe(0);
    expect(await page.locator('img[loading=lazy]').count()).toBe(0);
    await page.context().close();
  });

  const refusals = [
    ['monitor', 390, 844], ['monitor', 1280, 800], ['monitor', 320, 568], ['monitor', 640, 400],
    ['key', 320, 568], ['key', 1280, 800], ['key', 640, 400],
    ['first key', 320, 568], ['first key', 1280, 800], ['first key', 640, 400],
  ] as const;
  it.each(refusals)('sees the field that was refused and why: %s at %i by %ipx', async (form, width, height) => {
    const key = form !== 'monitor';
    const { page } = await open(key ? '/dashboard/settings/keys' : '/dashboard', { user: form === 'first key' ? 'new' : undefined, width, height, scheme: 'light' });
    if (form !== 'first key') await page.getByText(key ? 'Create a key' : 'Add a monitor').click();
    // Spaces, because the browser itself stops an empty name.
    await page.getByLabel('Name', { exact: true }).fill(key ? '  ' : 'Shop');
    if (form === 'monitor') await page.getByLabel('Address').fill('http://shop.example');
    await page.getByRole('button', { name: key ? 'Create key' : 'Create monitor' }).click();
    const field = page.getByRole('textbox', { name: key ? 'Name' : 'Address' });
    await expect.poll(() => field.evaluate((el) => el === document.activeElement)).toBe(true);
    const box = (await field.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    const said = (await page.getByText(key ? 'Enter a name.' : 'The address has to start with https://').boundingBox())!;
    expect(said.y + said.height).toBeLessThanOrEqual(height);
    await page.context().close();
  });

  it('sees that the key was copied on the narrowest phone', async () => {
    await getMemoryStore().createUser({ id: 'copier', plan: 'free', createdAt: ago(1) });
    const { page } = await open('/dashboard/settings/keys', { user: 'copier', width: 320, height: 568, scheme: 'light' });
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.getByLabel('Name').fill('CI');
    await page.getByRole('button', { name: 'Create key' }).click();
    const button = page.locator('#copy-key');
    await button.click();
    await expect.poll(() => button.textContent()).toBe('Copied');
    expect(await page.getByRole('status').textContent()).toBe('Copied');
    const after = (await button.boundingBox())!;
    expect(after.y + after.height).toBeLessThanOrEqual(568);
    await expect.poll(() => button.textContent(), { timeout: 5000 }).toBe('Copy');
    await page.context().close();
  });

  // R-1149
  it.each([320, 730, 768, 850, 1280])('has room for the address in the list of runs at %i px', async (width) => {
    const store = getMemoryStore();
    await store.createUser({ id: 'lists', plan: 'free', createdAt: ago(1) });
    await store.createRun(run('kinds', { url: 'https://shop.example', results: ['regression', 'changed', 'error', 'error', 'new'].map((status, i) => result(`/${i}`, status, 3)) as Run['results'] }), 'lists');
    const { page } = await open('/dashboard', { user: 'lists', width, scheme: 'light' });
    const box = (await page.locator('.lines .what a').first().boundingBox())!;
    expect(box.width).toBeGreaterThan(100);
    expect(box.height).toBeLessThan(60);
    await page.context().close();
  });

  it('reads the address of a run in one piece on the narrowest phone', async () => {
    const { page } = await open('/dashboard', { width: 320, height: 568, scheme: 'light' });
    const lines = await page.locator('.lines .what .mono').evaluateAll((all) => all.map((el) => el.getClientRects().length));
    expect(lines.length).toBeGreaterThan(0);
    expect(Math.max(...lines)).toBe(1);
    await page.context().close();
  });

  it.each([768, 844, 901, 1024])('reads the address of a site and when it was checked in one piece, at %i px', async (width) => {
    const { page } = await open('/dashboard', { width, scheme: 'light' });
    const pieces = await page.locator('td').evaluateAll((all) =>
      all.flatMap((el) => {
        const text = el.dataset.label === 'Last run' ? el : el.querySelector('.mono');
        const range = document.createRange();
        if (!text || text.textContent!.length > 40) return [];
        range.selectNodeContents(text);
        return [new Set([...range.getClientRects()].map((box) => Math.round(box.top))).size];
      }));
    expect(pieces.length).toBeGreaterThan(4);
    expect(Math.max(...pieces)).toBe(1);
    await page.context().close();
  });

  it('fits a long word on the narrowest phone, such as the id of another service', async () => {
    const word = 'team_' + 'abcdefgh'.repeat(8);
    const pages = [...PAGES.map(([, path, user]) => ({ path, user })), { path: '/dashboard/runs/gone', user: undefined }];
    for (const { path, user } of pages) {
      const { page } = await open(path, { user, width: 320, height: 568, scheme: 'light' });
      const wide = await page.evaluate((text) =>
        [...document.querySelectorAll('main :is(h1, h2, p, dd, li, label, code, .mono, .what, .what *, td:last-child .mute, .mname, .back, .group-head .mute, [role=alert], [role=status])')]
          .filter((el) => el.children.length === 0 && el.checkVisibility() && !el.closest('.badge, .strip, .sr, .seg, .slide'))
          .flatMap((el) => {
            const before = el.textContent;
            el.textContent = text;
            const sideways = document.documentElement.scrollWidth > document.documentElement.clientWidth;
            const html = el.outerHTML.slice(0, 60);
            el.textContent = before;
            return sideways ? [html] : [];
          }), word);
      expect(wide, path).toEqual([]);
      await page.context().close();
    }
  });

  it('keeps no button in its hover look after a tap', async () => {
    const { page } = await open('/dashboard', { width: 390, scheme: 'light' });
    const unguarded = await page.evaluate(() =>
      [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules]).filter((rule) => rule instanceof CSSStyleRule && rule.selectorText.includes(':hover')).map((rule) => rule.cssText));
    expect(unguarded).toEqual([]);
    await page.context().close();
  });

  it('has room for the text of an ignored region on the narrowest phone', async () => {
    const { page } = await open('/dashboard/settings/masks', { width: 320, height: 568, scheme: 'light' });
    expect((await page.locator('.lines .what').first().boundingBox())!.width).toBeGreaterThan(280);
    await page.context().close();
  });

  // R-1185: a page that is wider than its window can have a region outside of it.
  it('draws an ignored region on its swatch, also one beyond the window', async () => {
    const store = getMemoryStore();
    await store.createUser({ id: 'wide', plan: 'pro', email: 'wide@example.com', createdAt: ago(9000) });
    for (const [i, [x, width]] of [[2000, 300], [1300, 1440], [0, 1440]].entries()) {
      await store.createMask({ id: `wide-${i}`, userId: 'wide', route: '/', viewport: 1440, x: x!, y: 9, width: width!, height: 9, createdAt: ago(9) });
    }
    const { page } = await open('/dashboard/settings/masks', { user: 'wide', width: 1280, scheme: 'light' });
    const over = await page.locator('.swatch i').evaluateAll((all) => all.map((el) => el.getBoundingClientRect().right - el.parentElement!.getBoundingClientRect().right));
    expect(over).toHaveLength(3);
    for (const pixels of over) expect(pixels).toBeLessThanOrEqual(0);
    await page.context().close();
  });

  it('decides about a change without JavaScript, and sees no controls that do nothing', async () => {
    const { page } = await open('/dashboard/runs/many/diffs/many--diff', { width: 390, scheme: 'light', script: false });
    if (shots) await page.screenshot({ path: join(shots, 'change-no-script.png'), fullPage: true });
    expect(await page.locator('main :is(button, input)').evaluateAll((all) => all.filter((el) => el.checkVisibility()).map((el) => el.id))).toEqual(['reject', 'approve']);
    await page.getByRole('button', { name: 'Yes, accept it' }).click();
    await page.waitForURL(/diffs\/many-pricing-diff/);
    await page.getByRole('button', { name: 'No, it’s a bug' }).click();
    await page.waitForURL(/diffs\/many-checkout-diff/);
    const decisions = await getMemoryStore().listScreenshotDecisions('many');
    expect(decisions.map((d) => [d.screenshotId, d.decision]).sort()).toEqual([['many--diff', 'accepted'], ['many-pricing-diff', 'rejected']]);
    await page.goto(`${origin}/dashboard/runs/many`);
    expect(await page.locator('#select-all').isVisible()).toBe(false);
    expect(await page.locator('#bulk-count').isVisible()).toBe(false);
    await page.context().close();
  });

  it.each([390, 1280])('sees a space between a line of text and the notice below it, at %i px', async (width) => {
    await getMemoryStore().createRun(run('no-pictures', { results: [result('/', 'regression', 0.2), { ...result('/pricing', 'error', 0), error: 'Timeout' }] as never }), 'ann');
    const { page } = await open('/dashboard/runs/no-pictures', { width, scheme: 'light' });
    const gap = await page.locator('.notice').evaluate((notice) => {
      const above = notice.previousElementSibling!;
      return { text: above.textContent, space: notice.getBoundingClientRect().top - above.getBoundingClientRect().bottom };
    });
    expect(gap.text).toContain('No screenshots of this run are stored');
    expect(gap.space).toBeGreaterThanOrEqual(16);
    await page.context().close();
  });

  it.each([390, 1280])('sees the title of a run first when a whole site is down, at %i px', async (width) => {
    const { page } = await open('/dashboard/runs/down', { width, scheme: 'light' });
    expect(await page.locator('h1').innerText()).toBe('45 not compared');
    expect(await page.locator('.notice').count()).toBe(1);
    expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThan(1700);
    await page.context().close();
  });

  it.each([320, 390, 768, 1280])('finds the box of a page beside its address, however long that is, at %i px', async (width) => {
    const { page } = await open('/dashboard/runs/mixed', { width, scheme: 'light' });
    const apart = await page.locator('.group-title').evaluateAll((all) => all.map((el) => {
      const [box, title] = [el.querySelector('.pick')!.getBoundingClientRect(), el.querySelector('h2')!.getBoundingClientRect()];
      return box.right <= title.left + 1 && box.top < title.bottom && box.bottom > title.top;
    }));
    expect(apart).toEqual([true, true, true, true]);
    await page.context().close();
  });

  /** Goes on with Tab until `name` has the focus. */
  async function tabTo(page: Page, name: RegExp): Promise<void> {
    for (let i = 0; i < 80; i++) {
      await page.keyboard.press('Tab');
      const label = await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent ?? '');
      if (name.test(label)) return;
    }
    throw new Error(`Tab never reaches ${name}`);
  }
  const savedPages = async (id: string) => {
    const shots = await getMemoryStore().listScreenshots(id);
    return (await getMemoryStore().getRun(id))!.baselinesApproved ? [...new Set(shots.filter((shot) => !shot.leftOut).map(({ route }) => route))] : [];
  };

  it.each([['with', true], ['without', false]] as const)('saves a picture with the keyboard only, and Enter never takes anything back, %s scripts', async (_how, script) => {
    const id = `keyboard-${script}`;
    const store = getMemoryStore();
    await store.createRun(run(id, { results: [result('/', 'new', 0), result('/new', 'new', 0), result('/later', 'new', 0)], baselinesApproved: true }), 'ann');
    for (const route of ['/', '/new', '/later']) await store.addScreenshot({ id: `${id}${route}`, runId: id, route, viewport: 1440, browser: 'chromium', type: 'current', r2Key: 'x', createdAt: ago(9) });
    await store.leaveOut(id, [`${id}/new`, `${id}/later`]);
    const { page } = await open(`/dashboard/runs/${id}`, { width: 1280, scheme: 'light', script });
    await tabTo(page, /^Save \/new @/);
    await page.keyboard.press('Space');
    await page.keyboard.press('Enter');
    await page.getByText('Your answer is saved.').waitFor();
    expect((await savedPages(id)).sort()).toEqual(['/', '/new']);
    await tabTo(page, /^Save \/later @/);
    await page.keyboard.press('Space');
    await tabTo(page, /^Save as baselines$/);
    // The answer comes back on a new page. Only then can another one be opened.
    const answered = page.waitForEvent('load');
    await page.keyboard.press('Enter');
    await answered;
    expect(await savedPages(id)).toHaveLength(3);
    // The button is still there for who means it.
    await page.goto(`${origin}/dashboard/runs/${id}`);
    await tabTo(page, /^Take back$/);
    await page.keyboard.press('Space');
    await page.getByText(/^Taken back/).waitFor();
    expect(await savedPages(id)).toEqual([]);
    await page.context().close();
  });

  it('selects all changes with the keyboard and accepts them', async () => {
    const { page } = await open('/dashboard/runs/keyboard', { width: 1280, scheme: 'light' });
    await tabTo(page, /^Select all$/);
    await page.keyboard.press('Enter');
    expect(await page.locator('#bulk-count').textContent()).toBe('4 selected');
    await tabTo(page, /^Accept selected$/);
    await page.keyboard.press('Enter');
    await page.getByText('Your answer is saved.').waitFor();
    expect(await page.locator('h1').innerText()).toBe('Accepted as the new baselines, 1 not compared');
    // The header is in view too.
    expect(await page.evaluate(() => scrollY)).toBe(0);
    await page.context().close();
  });

  it.each([[320, 568], [390, 844], [1280, 900]])('reads everything with text of twice the size, at %i by %ipx', async (width, height) => {
    for (const [name, path, user] of PAGES) {
      const { page } = await open(path, { user, width, height, scheme: 'light', large: true });
      if (shots) await page.screenshot({ path: join(shots, `${name}-${width}-large-text.png`), fullPage: true });
      const found = await page.evaluate(() => ({
        sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        cut: [...document.querySelectorAll('main :is(h1, h2, p, dd, .badge, button, .btn, label)')]
          .filter((el) => el.checkVisibility() && !el.closest('.sr, .strip') && (el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0) && getComputedStyle(el).overflowX !== 'visible')
          .map((el) => el.outerHTML.slice(0, 80)),
      }));
      expect(found, name).toEqual({ sideways: 0, cut: [] });
      await page.context().close();
    }
  });

  it.each(PAGES.map(([name, path, user]) => ({ name, path, user })))('reads $name in a contrast theme', async ({ name, path, user }) => {
    const { page, problems } = await open(path, { user, width: 390, scheme: 'dark', forced: true });
    if (shots) await page.screenshot({ path: join(shots, `${name}-forced.png`), fullPage: true });
    // The system draws no background, so a button and a box need an edge of their own.
    const bare = await page.locator('main :is(button, .btn, input, select)').evaluateAll((all) =>
      all.filter((el) => el.checkVisibility() && !el.closest('.sr') && !['checkbox', 'radio', 'range', 'hidden'].includes((el as HTMLInputElement).type))
        .filter((el) => parseFloat(getComputedStyle(el).borderTopWidth) === 0).map((el) => el.outerHTML.slice(0, 90)));
    expect(bare).toEqual([]);
    expect(problems).toEqual([]);
    await page.context().close();
  });

  it('looks at a change of an earlier address, where only a region can be saved', async () => {
    const store = getMemoryStore();
    await store.createUser({ id: 'mover', plan: 'business', createdAt: ago(9000) });
    await store.createMonitor(monitor('moved', 'Moved', { userId: 'mover' }));
    await store.createRun(run('earlier'), 'mover', undefined, { monitorId: 'moved' });
    for (const type of ['baseline', 'current', 'diff'] as const) await store.addScreenshot({ id: `earlier-${type}`, runId: 'earlier', route: '/', viewport: 1440, browser: 'chromium', type, r2Key: 'x', createdAt: ago(28) });
    await store.updateMonitor('moved', { url: 'https://new.example' });
    const { page, problems } = await open('/dashboard/runs/earlier/diffs/earlier-diff', { user: 'mover', width: 390, scheme: 'light' });
    await page.getByText('This check is of an earlier address of its monitor').waitFor();
    if (shots) await page.screenshot({ path: join(shots, 'viewer-earlier-address.png') });
    for (const key of ['a', 'r', 'i']) await page.keyboard.press(key);
    for (const [name, value] of [['x', '1'], ['y', '1'], ['width', '20'], ['height', '20']]) await page.locator(`#region-${name}`).fill(value!);
    await page.getByRole('button', { name: 'Save region' }).click();
    await expect.poll(async () => (await store.listMasks('mover')).some(({ width }) => width === 20)).toBe(true);
    expect(page.url()).toContain('/diffs/earlier-diff');
    expect(problems).toEqual([]);
    await page.context().close();
  });

  // R-952
  it('tells a person who may no longer review why the answer is not saved', async () => {
    const store = getMemoryStore();
    for (const id of ['asks', 'reviews']) await store.createUser({ id, plan: 'business', createdAt: ago(9000) });
    await store.createTeam({ id: 'pair', name: 'Pair', plan: 'business', createdAt: ago(9000) }, 'asks');
    await store.addMember({ teamId: 'pair', userId: 'reviews', role: 'member', reviewer: true, createdAt: ago(8000) });
    await store.createProject({ id: 'pair-site', teamId: 'pair', name: 'Site', createdAt: ago(8000) });
    await store.createRun({ ...run('demoted'), projectId: 'pair-site' }, 'asks');
    for (const type of ['baseline', 'current', 'diff'] as const) await store.addScreenshot({ id: `demoted-${type}`, runId: 'demoted', route: '/', viewport: 1440, browser: 'chromium', type, r2Key: 'x', createdAt: ago(28) });
    const { page } = await open('/dashboard/runs/demoted/diffs/demoted-diff', { user: 'reviews', width: 1280, scheme: 'light' });
    await store.setReviewer('pair', 'reviews', false);
    await page.locator('#reject').click();
    await page.getByText('Not saved: Only a reviewer, admin or owner of the team can decide about changes.').waitFor();
    await page.context().close();
  });

  // R-1099
  it('sends a form once after a double click, and pauses what an old tab says it pauses', async () => {
    const store = getMemoryStore();
    await store.createUser({ id: 'twice', plan: 'business', email: 'twice@example.com', createdAt: ago(9000) });
    await store.createMonitor({ ...monitor('twice', 'Twice'), userId: 'twice' });
    const { page } = await open('/dashboard/settings/keys', { user: 'twice', width: 1280, scheme: 'light' });
    await page.getByLabel('Name').fill('CI');
    await page.getByRole('button', { name: 'Create key' }).dblclick();
    await page.getByText('Copy your new key now').waitFor();
    expect(await store.listApiKeys('twice')).toHaveLength(1);

    await page.goto(`${origin}/dashboard/monitors/twice`);
    const old = await page.context().newPage();
    await old.goto(`${origin}/dashboard/monitors/twice`);
    await page.getByRole('button', { name: 'Pause' }).dblclick();
    await page.getByRole('button', { name: 'Resume' }).waitFor();
    await old.getByRole('button', { name: 'Pause' }).click();
    await old.getByRole('button', { name: 'Resume' }).waitFor();
    expect((await store.getMonitor('twice'))!.enabled).toBe(false);

    // R-1116: a click on another form counts, also while the server still works on the first.
    for (const id of ['slow-a', 'slow-b']) await store.createMonitor({ ...monitor(id, id), userId: 'twice' });
    await page.goto(`${origin}/dashboard`);
    const sent: string[] = [];
    await page.route('**/toggle', async (route) => {
      sent.push(route.request().url());
      await new Promise((done) => setTimeout(done, 1500));
      await route.continue().catch(() => {});
    });
    // With the mouse at a place, because a click on a locator waits for the page that the first one opens.
    const places = [];
    for (const id of ['slow-a', 'slow-b']) {
      const button = page.locator(`form[action*="${id}"] button`);
      await button.scrollIntoViewIfNeeded();
      places.push((await button.boundingBox())!);
    }
    for (const place of [places[0]!, places[0]!, places[1]!]) {
      await page.mouse.click(place.x + 5, place.y + 5);
      await page.waitForTimeout(150);
    }
    expect(sent.map((url) => /slow-./.exec(url)![0])).toEqual(['slow-a', 'slow-b']);
    await page.waitForURL(/done=|saved=|dashboard/);
    await page.unroute('**/toggle');

    await store.createTeam({ id: 'joined', name: 'Joined', plan: 'business', createdAt: ago(9000) }, 'ann');
    await store.createInvitation({ id: 'i', teamId: 'joined', email: 'twice@example.com', role: 'viewer', token: 'tok-twice', createdAt: ago(9), expiresAt: ago(-900) });
    await page.goto(`${origin}/dashboard/invite/tok-twice`);
    await page.getByRole('button', { name: /^Join/ }).dblclick();
    await page.getByText('You joined Joined').waitFor();
    await page.goto(`${origin}/dashboard/invite/tok-twice`);
    await page.getByText('You are in Joined').waitFor();
    await page.context().close();
  });

  // R-1132
  it('sends another answer after Stop, and signs out while an answer is on its way', async () => {
    const { page } = await open('/dashboard/runs/keyboard', { width: 1280, scheme: 'light' });
    const sent: string[] = [];
    await page.route(/\/(approve|logout)$/, async (route) => {
      if (route.request().method() === 'POST') sent.push(new URL(route.request().url()).pathname);
      // As with Stop: the page stays.
      await route.fulfill({ status: 204 });
    });
    const boxes = page.locator('.diff-select');
    const accept = page.getByRole('button', { name: 'Accept selected' });
    await boxes.nth(0).check();
    await accept.dblclick();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await boxes.nth(1).check();
    await accept.click();
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    // R-1184: every button shows that it is working, and again that it can be used.
    const signOut = page.getByRole('button', { name: 'Sign out' });
    expect(await signOut.getAttribute('aria-busy')).toBeNull();
    await signOut.click();
    await vi.waitFor(() => expect(sent.at(-1)).toBe('/auth/logout'));
    expect(await signOut.getAttribute('aria-busy')).toBe('true');
    await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false })));
    expect(await signOut.getAttribute('aria-busy')).toBeNull();
    await page.context().close();
  });

  // R-1098, R-1100
  it('answers one change with a key that is held, and shows people only what their role lets them do', async () => {
    const store = getMemoryStore();
    for (const id of ['looks', 'runs-only', 'decides']) await store.createUser({ id, plan: 'business', createdAt: ago(9000) });
    await store.createTeam({ id: 'roles', name: 'Roles', plan: 'business', createdAt: ago(9000) }, 'decides');
    await store.addMember({ teamId: 'roles', userId: 'looks', role: 'viewer', reviewer: false, createdAt: ago(8000) });
    await store.addMember({ teamId: 'roles', userId: 'runs-only', role: 'member', reviewer: false, createdAt: ago(8000) });
    await store.createProject({ id: 'roles-site', teamId: 'roles', name: 'Site', createdAt: ago(8000) });
    await store.createRun({ ...run('held'), projectId: 'roles-site' }, 'decides');
    for (const route of ['/a', '/b', '/c', '/d']) for (const type of ['baseline', 'current', 'diff'] as const)
      await store.addScreenshot({ id: `held-${route.slice(1)}-${type}`, runId: 'held', route, viewport: 1440, browser: 'chromium', type, r2Key: 'x', createdAt: ago(28) });
    // R-1128
    for (const user of ['runs-only', 'decides']) {
      await store.createMonitor({ ...monitor(`roles-${user}`, 'Roles'), userId: user, projectId: 'roles-site' });
      await store.awaitYes(new Map([[`roles-${user}`, ['1440 /']]]), ago(40), 'r');
      const { page } = await open(`/dashboard/monitors/roles-${user}`, { user, width: 1280, scheme: 'light' });
      await page.getByText(`1 page is not compared until ${user === 'decides' ? 'you save' : 'a reviewer saves'} a picture of it`).waitFor();
      await page.context().close();
    }
    for (const user of ['looks', 'runs-only']) {
      const { page } = await open('/dashboard/runs/held', { user, width: 1280, scheme: 'light' });
      const only = page.getByText('Only a reviewer, admin or owner of the team can answer here.');
      await only.waitFor();
      expect(await page.locator('.dock, .pick').count()).toBe(0);
      await page.goto(`${origin}/dashboard/runs/held/diffs/held-a-diff`);
      await only.waitFor();
      expect(await page.locator('#approve, #reject').count()).toBe(0);
      expect(await page.getByRole('button', { name: 'Ignore a region' }).count()).toBe(user === 'looks' ? 0 : 1);
      await page.keyboard.press('i');
      expect(await page.locator('#region-form').isVisible()).toBe(user !== 'looks');
      // R-1122
      expect(await page.getByLabel('Letter keys').isVisible()).toBe(user !== 'looks');
      await page.goto(`${origin}/dashboard/settings/masks`);
      expect(await page.getByText('where you are a viewer, you cannot').count()).toBe(user === 'looks' ? 1 : 0);
      await page.context().close();
    }
    // R-1369
    const phone = (await open('/dashboard/runs/held/diffs/held-a-diff', { user: 'decides', width: 375, scheme: 'light', touch: true })).page;
    expect(await phone.getByLabel('Letter keys').isVisible()).toBe(false);
    await phone.keyboard.press('a');
    await phone.waitForTimeout(300);
    expect(await store.listScreenshotDecisions('held')).toHaveLength(0);
    await phone.context().close();
    const { page } = await open('/dashboard/runs/held/diffs/held-a-diff', { user: 'decides', width: 1280, scheme: 'light' });
    await page.keyboard.down('a');
    for (let i = 0; i < 40; i++) {
      await page.waitForTimeout(30);
      await page.keyboard.down('a');
    }
    await page.keyboard.up('a');
    expect(await store.listScreenshotDecisions('held')).toHaveLength(1);
    // R-1103: the letter of the report.
    await page.keyboard.press('x');
    await page.waitForURL(/held-c-diff/);
    expect((await store.listScreenshotDecisions('held')).map(({ decision }) => decision).sort()).toEqual(['accepted', 'rejected']);
    await page.context().close();
  });

  // R-1318: without it the headline is drawn in another typeface first, and has another number of lines.
  it('asks for the typeface before it is needed, so that a page does not jump', async () => {
    const { page, problems } = await open('/dashboard/runs/mixed', { width: 1024, scheme: 'light' });
    await page.evaluate(() => document.fonts.ready);
    const starts = await page.evaluate(() => performance.getEntriesByType('resource').filter(({ name }) => name.endsWith('.woff2')).map((one) => (one as PerformanceResourceTiming).initiatorType));
    expect(starts).toEqual(['link']);
    expect(problems).toEqual([]);
    await page.context().close();
  });

  // R-1336
  it.each(['/dashboard/runs/mixed', '/dashboard/runs/mixed/report', '/dashboard'])('does not move %s when the typeface is late', async (path) => {
    const { page } = await open('/health', { width: 1024, scheme: 'light' });
    const late = await page.context().newPage();
    let isServed = false;
    await late.route('**/*.woff2', async (route) => {
      await late.waitForTimeout(1_000);
      isServed = true;
      await route.continue();
    });
    await late.goto(origin + path);
    await late.waitForTimeout(1_500);
    expect(isServed).toBe(true);
    const shift = await late.evaluate(() => new Promise<number>((done) => {
      new PerformanceObserver((list) => done(list.getEntries().reduce((sum, one) => sum + (one as unknown as { value: number }).value, 0))).observe({ type: 'layout-shift', buffered: true });
      setTimeout(done, 300, 0);
    }));
    expect(shift).toBeLessThan(0.02);
    await page.context().close();
  });

  // R-1337
  it.each(['/dashboard/runs/mixed', '/dashboard/runs/mixed/report', `/dashboard/runs/mixed/diffs/mixed${LONG_ROUTE.replace('/', '-')}-diff`, 'email'])('breaks a long page name after a slash in %s', async (path) => {
    const { page } = await open(path === 'email' ? '/dashboard' : path, { width: 375, scheme: 'light' });
    if (path === 'email') await page.setContent(buildEmailHtml(monitor('m', 'Shop'), [{ route: LONG_ROUTE, viewport: 1440, diffPercentage: 4.2, previousPassed: true, kind: 'regression' }]));
    for (const width of [320, 375, 390, 430]) {
      await page.setViewportSize({ width, height: 800 });
      const broken = await page.evaluate(() => {
        const found: string[] = [];
        for (const name of document.querySelectorAll('bdi')) {
          for (const text of name.childNodes) {
            if (text.nodeType !== Node.TEXT_NODE) continue;
            // A line may also end at a hyphen.
            const { data } = text as Text;
            const topOf = (at: number): number => {
              const range = document.createRange();
              range.setStart(text, at);
              range.setEnd(text, at + 1);
              return range.getBoundingClientRect().top;
            };
            for (let at = 1; at < data.length; at++) if (/^\w\w$/.test(data.slice(at - 1, at + 1)) && topOf(at) > topOf(at - 1) + 2) found.push(`${data.slice(0, at)}|${data.slice(at)}`);
          }
        }
        return found;
      });
      expect(broken, `${width}`).toEqual([]);
    }
    await page.context().close();
  });

  // R-1346
  it.each(['/dashboard', '/dashboard/monitors/shop/history', '/dashboard/runs/mixed/report'])('keeps every fact in its column with large text on a phone in %s', async (path) => {
    const { page } = await open(path, { width: 360, scheme: 'light', large: true });
    expect(await page.locator('td[data-label]').evaluateAll((cells) => cells.filter((cell) => cell.scrollWidth > cell.clientWidth + 1).map((cell) => cell.textContent))).toEqual([]);
    await page.context().close();
  });

  // R-1347
  it('shows the label of a required field that is empty', async () => {
    const { page } = await open('/dashboard', { width: 360, height: 740, scheme: 'light' });
    const add = page.locator('details.add');
    // R-1383
    const room = () => add.evaluate((el) => el.nextElementSibling!.getBoundingClientRect().top - el.getBoundingClientRect().bottom);
    expect(await room()).toBeGreaterThanOrEqual(16);
    await page.getByText('Add a monitor').click();
    expect(await room()).toBeGreaterThanOrEqual(16);
    // Without a table a section follows, as far away as sections are. R-1397
    expect(await page.evaluate(() => {
      const space = (el: Element) => getComputedStyle(el).marginTop;
      const section = document.querySelector('.section:not(.add)')!;
      const before = space(section);
      document.querySelector('.add')!.after(section);
      return space(section) === before;
    })).toBe(true);
    await page.getByRole('button', { name: 'Create monitor' }).click();
    const field = page.locator('input:focus');
    await page.waitForTimeout(600);
    const label = (await page.locator(`label[for="${await field.getAttribute('id')}"]`).boundingBox())!;
    expect(label.y).toBeGreaterThanOrEqual(0);
    await page.context().close();
  });

  // R-1338
  it('keeps the short facts of a monitor on one line on a tablet', async () => {
    const { page } = await open('/dashboard', { width: 900, scheme: 'light' });
    for (const width of [680, 768, 900]) {
      await page.setViewportSize({ width, height: 800 });
      expect(await page.locator('td[data-label="Checks"]').evaluateAll((cells) => cells.map((cell) => {
        const range = document.createRange();
        range.selectNodeContents(cell);
        return range.getClientRects().length;
      }).filter((lines) => lines > 1)), `${width}`).toEqual([]);
    }
    await page.context().close();
  });

  // R-1300
  it('zooms the picture with two fingers in Swipe', async () => {
    const { page } = await open('/dashboard/runs/r1/diffs/r1-checkout-diff', { width: 390, scheme: 'light', touch: true });
    await page.locator('.seg').getByText('Swipe').tap();
    await page.locator('.swiping').waitFor();
    await page.evaluate(() => scrollTo(0, document.getElementById('stage-inner')!.getBoundingClientRect().top + scrollY - 200));
    const box = (await page.locator('#stage-inner').boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    const at = Math.round(box.y + Math.min(box.height / 2, 200));
    for (let i = 0; i <= 12; i++) {
      const d = 20 + i * 9;
      await cdp.send('Input.dispatchTouchEvent', { type: i ? 'touchMove' : 'touchStart', touchPoints: [{ x: 195 - d, y: at - d / 2, id: 1 }, { x: 195 + d, y: at + d / 2, id: 2 }] });
      await page.waitForTimeout(16);
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(() => page.evaluate(() => visualViewport!.scale)).toBeGreaterThan(1.5);
    await page.context().close();
  });

  // R-1301, R-1302
  it.each([[360, 740], [390, 844], [1280, 720], [1366, 768]])('says that the pictures of a run load where it can be seen, at %i x %i px', async (width, height) => {
    const { page } = await open('/dashboard', { width, height, scheme: 'light' });
    await page.route('**/raw', () => {});
    await page.goto(`${origin}/dashboard/runs/many`, { waitUntil: 'domcontentloaded' });
    await page.locator('.shots .waiting').first().waitFor();
    const [text, box, bar, site] = await page.evaluate(() => {
      const first = document.querySelector('.shots .waiting')!;
      const { top } = first.getBoundingClientRect();
      const text = top + Number.parseFloat(getComputedStyle(first, '::before').paddingTop);
      const address = document.querySelector('.facts dd')!;
      const range = document.createRange();
      range.selectNodeContents(address);
      return [text, top, document.querySelector('.dock')!.getBoundingClientRect().top, range.getClientRects().length];
    });
    // On the smallest one the boxes begin below the bar.
    if (width > 360) expect(text! + 20).toBeLessThan(bar!);
    expect(text! - box!).toBeLessThan(40);
    expect(site).toBe(1);
    await page.context().close();
  });

  // R-970
  it.each([[390, 844], [390, 664], [360, 740]])('leaves room to draw on the picture with a finger, at %i x %i px', async (width, height) => {
    const { page } = await open('/dashboard/runs/r1/diffs/r1-checkout-diff', { width, height, scheme: 'light', touch: true });
    await page.getByRole('button', { name: 'Ignore a region' }).tap();
    const room = await page.evaluate(() => {
      const picture = document.getElementById('mask-layer')!.getBoundingClientRect();
      return Math.min(picture.bottom, document.querySelector('.dock')!.getBoundingClientRect().top) - picture.top;
    });
    if (shots) await page.screenshot({ path: join(shots, `region-${width}-${height}.png`) });
    expect(room).toBeGreaterThan(200);
    await page.context().close();
  });

  // R-947: there the bar with the answer is at the end of the page.
  it.each([500, 200])('shows the answer to a saved region in a window 320 px high (%i)', async (status) => {
    const { page } = await open('/dashboard/runs/r1/diffs/r1-checkout-diff', { width: 568, height: 320, scheme: 'light' });
    await page.route('**/dashboard/masks', (route) => route.fulfill({ status, json: status === 200 ? { mask: { x: 1, y: 1, width: 20, height: 20 } } : { error: 'Try again' } }));
    await page.getByRole('button', { name: 'Ignore a region' }).click();
    await page.getByRole('button', { name: 'Save region' }).click();
    await page.getByText(status === 200 ? 'Region saved.' : 'Not saved: Try again').waitFor();
    const box = (await page.locator('#viewer-status').boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(Math.floor(box.y + box.height)).toBeLessThanOrEqual(320);
    await page.context().close();
  });

  // R-946
  it.each([320, 340, 360])('reads the time of a run in one piece beside two results, at %i px', async (width) => {
    const { page } = await open('/dashboard', { width, scheme: 'light' });
    const lines = await page.locator('.lines').first().evaluate((list) => {
      const when = list.querySelector('.when')!;
      const result = when.parentElement!.lastElementChild!;
      result.textContent = '1 regression · 2 not compared';
      const range = document.createRange();
      range.selectNodeContents(when);
      return range.getClientRects().length;
    });
    expect(lines).toBe(1);
    await page.context().close();
  });

  it('sees what is selected in a contrast theme', async () => {
    const colors = (page: Page, selector: string) => page.locator(selector).first().evaluate((el) => getComputedStyle(el).backgroundColor);
    const history = await open('/dashboard/monitors/shop/history?status=passed', { width: 1280, scheme: 'light', forced: true });
    for (const list of ['.bar nav', '.filters']) {
      expect(await colors(history.page, `${list} a[aria-current]`), list).not.toBe(await colors(history.page, `${list} a:not([aria-current])`));
    }
    if (shots) await history.page.screenshot({ path: join(shots, 'history-forced.png') });
    await history.page.context().close();
    const viewer = await open('/dashboard/runs/r1/diffs/r1-checkout-diff', { width: 1280, scheme: 'light', forced: true });
    expect(await colors(viewer.page, '.seg label:has(:checked)')).not.toBe(await colors(viewer.page, '.seg label:not(:has(:checked))'));
    // R-786: without an edge the dock runs into the page behind it.
    expect(await viewer.page.locator('.dock').evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe('1px');
    if (shots) await viewer.page.screenshot({ path: join(shots, 'viewer-forced.png') });
    await viewer.page.context().close();
  });

  it('keeps the focus where it was after an action', async () => {
    const { page } = await open('/dashboard', { width: 1280, scheme: 'light' });
    const focused = () => page.evaluate(() => document.activeElement?.textContent);
    await page.getByRole('button', { name: 'Pause Documentation' }).press('Enter');
    await page.getByRole('button', { name: 'Resume Documentation' }).waitFor();
    await expect.poll(focused).toBe('Resume');
    await page.goto(`${origin}/dashboard/monitors/docs`);
    await page.getByRole('button', { name: 'Snooze alerts' }).press('Enter');
    await page.getByText('Alerts snoozed until').waitFor();
    await expect.poll(focused).toBe('Snooze alerts');
    await page.context().close();
  });

  it('resumes a paused monitor from its own page', async () => {
    const { page } = await open('/dashboard/monitors/paused', { width: 390, scheme: 'light' });
    await page.getByRole('button', { name: 'Resume' }).press('Enter');
    await page.getByRole('button', { name: 'Pause' }).waitFor();
    expect(page.url()).toContain('/dashboard/monitors/paused');
    await expect.poll(() => page.evaluate(() => document.activeElement?.textContent)).toBe('Pause');
    await page.context().close();
  });

  it('sees the newest runs of a monitor first', async () => {
    const { page } = await open('/dashboard/monitors/shop', { width: 320, scheme: 'light' });
    const strip = page.getByRole('list', { name: 'Last runs, newest first' });
    expect(await strip.getByRole('link').first().getAttribute('aria-label')).toMatch(/^Regression/);
    await page.context().close();
  });

  it('reads every column of the report on a phone, in the typeface of the dashboard', async () => {
    const { page } = await open('/dashboard/runs/r1/report', { width: 390, scheme: 'light' });
    for (const cell of await page.getByRole('row').nth(1).getByRole('cell').all()) {
      const box = (await cell.boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(390);
    }
    expect(await page.locator('td[data-label="AI answer"]').first().isVisible()).toBe(true);
    expect(await page.evaluate(async () => (await document.fonts.load('16px Archivo')).length)).toBe(1);
    await page.context().close();
  });

  it('saves the baselines of a first run', async () => {
    const first = await open('/dashboard/runs/first', { width: 390, scheme: 'light' });
    await first.page.getByRole('button', { name: 'Save as baselines' }).click();
    await first.page.waitForLoadState();
    expect(await first.page.locator('h1').textContent()).toBe('Accepted as the new baselines');
    expect((await getMemoryStore().getRun('first'))?.baselinesApproved).toBe(true);
    await first.page.context().close();
  });
});
