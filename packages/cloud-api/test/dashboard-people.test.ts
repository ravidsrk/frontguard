// What people meet in the browser: errors, deletions, invitations, reports and the
// viewer without a mouse (C-15, C-22, C-24, C-25, C-38, C-42, C-52, C-54, V-16, V-17, V-18).
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { allocateDemoUserId } from '../src/auth/demo-user.js';
import { createCsrfToken, createSessionCookie, sessionSecret, SESSION_COOKIE } from '../src/auth/session.js';
import { renderDiffViewer, renderMonitorDetail, renderScreenshotComparison, type DiffViewerData } from '../src/dashboard/render.js';
import { D1Store } from '../src/db/d1-store.js';
import { getMemoryStore, resetMemoryStore } from '../src/db/factory.js';
import { migrate } from '../src/db/migrate.js';
import type { Monitor } from '../src/db/monitors.js';
import { InMemoryStore, type ScreenshotRecord, type Store } from '../src/db/store.js';
import { app, apiRateLimiter } from '../src/index.js';
import { NO_COMPARISON_ERROR } from '../src/outcome.js';
import { linkReportImages } from '../src/report-html.js';
import type { Run } from '../src/types.js';
import { createNodeSqliteD1, nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const at = '2026-01-01T00:00:00.000Z';
const monitor = (over: Partial<Monitor> = {}): Monitor => ({
  id: 'm1', userId: 'ann', name: 'Shop', url: 'https://shop.test', routes: ['/'], viewports: [1440],
  intervalMinutes: 60, alertThreshold: 0.05, enabled: true, createdAt: at, ...over,
});
const run = (over: Partial<Run> = {}): Run => ({
  id: 'r1', status: 'completed', url: 'https://shop.test', routes: [{ path: '/' }], viewports: [1440],
  browsers: ['chromium'], threshold: 0.01, ai: null, createdAt: at, results: [], reportUrl: null, ...over,
});
const shot = (id: string, type: ScreenshotRecord['type']): ScreenshotRecord => ({
  id, runId: 'r1', route: '/', viewport: 1440, browser: 'chromium', type, r2Key: `k/${id}`, createdAt: at,
});

let cookie: string;
/** A request as a browser page sends it. */
async function visit(path: string, form?: Record<string, string>): Promise<{ status: number; doc: Document; res: Response }> {
  const csrf = form && { _csrf: await createCsrfToken(cookie, sessionSecret({})) };
  const res = await app.request(path, {
    method: form ? 'POST' : 'GET',
    headers: { Accept: 'text/html,application/xhtml+xml', Cookie: `${SESSION_COOKIE}=${cookie}` },
    body: form && new URLSearchParams({ ...csrf, ...form }),
  });
  return { status: res.status, doc: new JSDOM(await res.clone().text()).window.document, res };
}
const alertOf = (doc: Document) => doc.querySelector('[role=alert]')?.textContent;

beforeEach(async () => {
  resetMemoryStore();
  apiRateLimiter.reset();
  cookie = await createSessionCookie('ann', sessionSecret({}));
  await getMemoryStore().createUser({ id: 'ann', plan: 'business', email: 'ann@example.com', githubLogin: 'ann', createdAt: at });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('forms that are refused', () => {
  it('show the error on the dashboard and keep what was typed', async () => {
    const typed = { name: 'Shop "A"', url: 'https://shop.test', routes: '/, /cart', intervalMinutes: '5', email: 'ops@example.com' };
    const { status, doc, res } = await visit('/dashboard/monitors', typed);
    expect(status).toBe(400);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(alertOf(doc)).toContain('from 15 to 10080');
    expect(doc.title).toMatch(/^Error: /);
    for (const [name, value] of Object.entries(typed)) {
      expect(doc.querySelector<HTMLInputElement>(`form[action="/dashboard/monitors"] [name=${name}]`)?.value).toBe(value);
    }
    expect(await getMemoryStore().listMonitors('ann')).toEqual([]);
  });

  it('say which plan is needed', async () => {
    await getMemoryStore().updateUserPlan('ann', 'free');
    const { status, doc } = await visit('/dashboard/monitors', { name: 'Shop', url: 'https://shop.test' });
    expect(status).toBe(402);
    expect(alertOf(doc)).toContain('Free plan');
    expect(doc.querySelector('[role=alert] a')?.getAttribute('href')).toBe('https://frontguard.dev/pricing');
  });

  it('keep the alert settings and snooze hours of a monitor', async () => {
    await getMemoryStore().createMonitor(monitor());
    const alerts = await visit('/dashboard/monitors/m1/alerts', { email: 'nope', alertThreshold: '0.2' });
    expect(alerts.status).toBe(400);
    expect(alertOf(alerts.doc)).toContain('nope');
    expect(alerts.doc.querySelector<HTMLInputElement>('[name=email]')?.value).toBe('nope');
    expect(alerts.doc.querySelector<HTMLInputElement>('[name=alertThreshold]')?.value).toBe('0.2');

    const snooze = await visit('/dashboard/monitors/m1/snooze', { hours: '9000' });
    expect(snooze.status).toBe(400);
    expect(alertOf(snooze.doc)).toContain('between 0 and 720');
    expect(snooze.doc.querySelector<HTMLInputElement>('[name=hours]')?.value).toBe('9000');
    // R-1242: an empty field counted as 0, which ends the quiet time.
    const empty = await visit('/dashboard/monitors/m1/snooze', { hours: '' });
    expect(empty.status).toBe(400);
    expect(alertOf(empty.doc)).toContain('Enter the hours');
  });

  it('call every field by its label', async () => {
    const typed = { name: 'Shop', url: 'https://shop.test' };
    vi.stubGlobal('fetch', async () => Response.json({ Status: 0, Answer: [{ type: 1, data: '93.184.216.34' }] }));
    for (const [wrong, label] of [
      [{ url: '' }, 'address'], [{ intervalMinutes: '5' }, 'Minutes between checks'], [{ alertThreshold: '2' }, 'Alert from'],
    ] as const) {
      const { status, doc } = await visit('/dashboard/monitors', { ...typed, ...wrong });
      expect(status).toBe(400);
      expect(alertOf(doc)).toContain(label);
    }
  });

  it.each(['', '5', 'abc'])('refuse the alert limit "%s" of a monitor', async (alertThreshold) => {
    await getMemoryStore().createMonitor(monitor());
    const { status, doc } = await visit('/dashboard/monitors/m1/alerts', { alertThreshold, email: 'ops@example.com' });
    expect(status).toBe(400);
    expect(alertOf(doc)).toBe('Alert from must be a number from 0 to 1');
    expect(doc.querySelector('[name=alertThreshold]')?.getAttribute('value')).toBe(alertThreshold);
    expect(await getMemoryStore().getMonitor('m1')).toEqual(monitor());
  });

  it('explain an approval the review rules do not allow', async () => {
    const store = getMemoryStore();
    await store.createRun(run({ status: 'running' }), 'ann');
    for (const type of ['baseline', 'current', 'diff'] as const) await store.addScreenshot(shot(type, type));
    const { status, doc } = await visit('/dashboard/runs/r1/approve', { diff_ids: 'diff' });
    expect(status).toBe(409);
    expect(alertOf(doc)).toBeTruthy();
    expect(doc.querySelector('.group')).not.toBeNull();
  });

  it('explain an outdated page', async () => {
    const { status, doc } = await visit('/dashboard/monitors', { _csrf: 'old' });
    expect(status).toBe(403);
    expect(doc.body.textContent).toContain('This page is out of date');
  });

  it('are still answered with JSON when a script sent them', async () => {
    const res = await app.request('/dashboard/monitors', {
      method: 'POST', headers: { Cookie: `${SESSION_COOKIE}=${cookie}` }, body: new URLSearchParams({ _csrf: 'old' }),
    });
    expect(await res.json()).toEqual({ error: 'Invalid or missing CSRF token' });
  });
});

describe('alert settings', () => {
  it('take any limit from 0 to 1, and say that they are saved', async () => {
    await getMemoryStore().createMonitor(monitor());
    const before = await visit('/dashboard/monitors/m1');
    expect(before.doc.querySelector('#save-alerts ~ [role=status]')).toBeNull();
    expect(before.doc.querySelector('[name=alertThreshold]')?.getAttribute('step')).toBe('any');
    const { status, res } = await visit('/dashboard/monitors/m1/alerts', { alertThreshold: '0.005' });
    expect(status).toBe(302);
    const { doc } = await visit(res.headers.get('location')!);
    expect(doc.querySelector('#save-alerts ~ [role=status]')?.textContent).toBe('Saved');
    expect((await getMemoryStore().getMonitor('m1'))?.alertThreshold).toBe(0.005);
  });
});

describe('many requests at once', () => {
  it('of images do not count as page views', async () => {
    await getMemoryStore().createRun(run(), 'ann');
    const headers = { Accept: 'image/avif,image/webp,*/*;q=0.8', Cookie: `${SESSION_COOKIE}=${cookie}` };
    for (let i = 0; i < 150; i++) expect((await app.request('/dashboard/screenshots/r1/none/raw', { headers })).status).toBe(404);
    expect((await visit('/dashboard/runs/r1')).status).toBe(200);
  });

  it('are refused with a page that says how to go on', async () => {
    const headers = { Accept: 'text/html', Cookie: `${SESSION_COOKIE}=${cookie}` };
    for (let i = 0; i < 100; i++) await app.request('/dashboard', { headers });
    const answer = await visit('/dashboard');
    expect(answer.status).toBe(429);
    expect(answer.doc.querySelector('h1')?.textContent).toBe('Too many requests');
    expect(answer.res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    const seconds = Number(answer.res.headers.get('retry-after'));
    expect(seconds).toBeGreaterThan(0);
    expect(seconds).toBeLessThanOrEqual(60);
    const api = await app.request('/dashboard', { headers: { Cookie: `${SESSION_COOKIE}=${cookie}` } });
    expect(await api.json()).toMatchObject({ retryAfter: expect.any(Number) });
    expect(api.headers.get('retry-after')).not.toBeNull();
  });
});

describe('the baselines of a first run', () => {
  it('can be taken back and saved again', async () => {
    const store = getMemoryStore();
    await store.createRun(run({ status: 'failed', error: NO_COMPARISON_ERROR }), 'ann');
    await store.addScreenshot(shot('current', 'current'));
    const press = async (label: string) => {
      const { doc } = await visit('/dashboard/runs/r1');
      const form = [...doc.querySelectorAll('form')].find((f) => f.textContent?.includes(label));
      const fields = [...form!.querySelectorAll('input')].map((input) => [input.name, input.value]);
      expect((await visit(form!.getAttribute('action')!, Object.fromEntries(fields))).status).toBe(302);
      return (await store.getRun('r1'))?.baselinesApproved;
    };
    expect(await press('Save as baselines')).toBe(true);
    expect(await press('Take back')).toBe(false);
    expect((await store.listApprovals('r1')).map((a) => a.status)).toEqual(['rejected', 'approved']);
    expect(await press('Save as baselines')).toBe(true);
  });

  it('can be taken back only by those who may approve', async () => {
    const store = getMemoryStore();
    await store.createUser({ id: 'bob', plan: 'pro', createdAt: at });
    await store.createTeam({ id: 't1', name: 'Acme', plan: 'pro', createdAt: at }, 'bob');
    await store.addMember({ teamId: 't1', userId: 'ann', role: 'member', createdAt: at });
    await store.createProject({ id: 'p1', teamId: 't1', name: 'Web', createdAt: at });
    await store.createRun(run({ projectId: 'p1', baselinesApproved: true }), 'bob');
    expect((await visit('/dashboard/runs/r1/take-back', {})).status).toBe(403);
    expect((await store.getRun('r1'))?.baselinesApproved).toBe(true);
    expect((await visit('/dashboard/runs/none/take-back', {})).status).toBe(404);
  });
});

describe('deleting', () => {
  it('a monitor asks first', async () => {
    const store = getMemoryStore();
    await store.createMonitor(monitor());
    const { doc } = await visit('/dashboard');
    expect(doc.querySelector('form[action$="/delete"]')).toBeNull();
    const path = doc.querySelector('a[href$="/delete"]')!.getAttribute('href')!;
    const question = await visit(path);
    expect(question.doc.querySelector('h1')?.textContent).toBe('Delete Shop?');
    expect(question.doc.querySelector('main a[href="/dashboard"]')?.textContent).toBe('Cancel');
    expect(await store.getMonitor('m1')).not.toBeNull();
    expect((await visit(question.doc.querySelector('form')!.getAttribute('action')!, {})).status).toBe(302);
    expect(await store.getMonitor('m1')).toBeNull();
  });

  it('an ignored region asks first', async () => {
    const store = getMemoryStore();
    await store.createMask({ id: 'k1', userId: 'ann', route: '/', viewport: 1440, x: 1, y: 2, width: 30, height: 40, createdAt: at });
    const { doc } = await visit('/dashboard/settings/masks');
    expect(doc.querySelector('main form')).toBeNull();
    const question = await visit(doc.querySelector('a[href$="/delete"]')!.getAttribute('href')!);
    expect(question.doc.querySelector('h1')?.textContent).toContain('Delete');
    await visit(question.doc.querySelector('form')!.getAttribute('action')!, {});
    expect(await store.listMasks('ann')).toEqual([]);
  });

  it("does not show another account's monitor", async () => {
    await getMemoryStore().createMonitor(monitor({ userId: 'bob' }));
    const { status, doc } = await visit('/dashboard/monitors/m1/delete');
    expect(status).toBe(404);
    expect(doc.body.textContent).not.toContain('Shop');
  });
});

describe('pages that do not exist', () => {
  it.each(['/dashboard/runs/gone', '/dashboard/runs/gone/report', '/dashboard/monitors/gone', '/dashboard/runs/gone/diffs/x', '/dashboard/nothing/here'])(
    '%s says so to someone who is signed in',
    async (path) => {
      const { status, doc } = await visit(path);
      expect(status).toBe(404);
      expect(doc.body.textContent).toContain('not found');
      expect(doc.body.textContent).not.toContain('Sign in');
    },
  );

  it('leads to the page after signing in', async () => {
    const res = await app.request('/dashboard/runs/r1');
    expect(await res.text()).toContain('href="/auth/github?redirect=/dashboard/runs/r1"');
  });

  it('answers unknown API paths and crashes with JSON', async () => {
    const auth = { Authorization: 'Bearer k' };
    const missing = await app.request('/v1/nope', { headers: auth });
    expect([missing.status, await missing.json()]).toEqual([404, { error: 'Not found' }]);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(getMemoryStore(), 'listMonitors').mockRejectedValue(new Error('D1_ERROR secret detail'));
    const crashed = await app.request('/v1/monitors', { headers: auth });
    expect([crashed.status, await crashed.json()]).toEqual([500, { error: 'Internal server error' }]);
    const page = await visit('/dashboard');
    expect(page.status).toBe(500);
    expect(page.doc.body.textContent).toContain('Something went wrong');
    expect(page.doc.body.textContent).not.toContain('secret detail');
  });

  it('has no "Account" link that only signs in again', async () => {
    const { doc } = await visit('/dashboard');
    expect(doc.querySelector('header')?.innerHTML).not.toContain('/auth/github');
  });
});

describe('invitations', () => {
  async function invite(email: string) {
    const store = getMemoryStore();
    await store.createUser({ id: 'boss', plan: 'pro', createdAt: at });
    await store.createTeam({ id: 't', name: 'Acme <b>', plan: 'pro', createdAt: at }, 'boss');
    await store.createInvitation({
      id: 'i', teamId: 't', email, role: 'member', token: 'tok', createdAt: at, expiresAt: '2099-01-01T00:00:00.000Z',
    });
    return store;
  }

  it('are confirmed in the browser, also through the link of older emails', async () => {
    const store = await invite('ann@example.com');
    expect((await visit('/dashboard?invite=tok')).res.headers.get('location')).toBe('/dashboard/invite/tok');
    const { doc } = await visit('/dashboard/invite/tok');
    expect(doc.querySelector('h1')?.textContent).toBe('Join Acme <b>?');
    expect(await store.getMember('t', 'ann')).toBeNull();
    const joined = await visit(doc.querySelector('form')!.getAttribute('action')!, {});
    expect(joined.doc.body.textContent).toContain('You joined Acme');
    expect(await store.getMember('t', 'ann')).toMatchObject({ role: 'member' });
    // R-1099: the person who used it reads that they are in the team, as long as they are.
    const again = await visit('/dashboard/invite/tok');
    expect([again.status, again.doc.querySelector('h1')?.textContent]).toEqual([200, expect.stringMatching(/^You are in /)]);
    await store.removeMember('t', 'ann');
    expect((await visit('/dashboard/invite/tok', {})).status).toBe(404);
  });

  it('keep the token through sign-in', async () => {
    const res = await app.request('/dashboard/invite/tok');
    expect(await res.text()).toContain('redirect=/dashboard/invite/tok"');
    const login = await app.request('/auth/github?redirect=/dashboard/invite/tok', {}, { GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'y' });
    expect(decodeURIComponent(login.headers.get('set-cookie') ?? '')).toMatch(/^fg_oauth_[0-9a-f-]{36}=\/dashboard\/invite\/tok;/);
  });

  it('do not work for someone else', async () => {
    const store = await invite('bob@example.com');
    const { status, doc } = await visit('/dashboard/invite/tok');
    expect(status).toBe(403);
    expect(doc.body.textContent).not.toContain('Acme');
    expect(doc.body.textContent).toContain('only the primary email address at GitHub counts');
    expect((await visit('/dashboard/invite/tok', {})).status).toBe(403);
    expect(await store.getMember('t', 'ann')).toBeNull();
  });
});

describe('reports', () => {
  it('point their images at the stored screenshots', () => {
    const html = '<img src="images/0_a_1440_chromium_0_diff.png"><img src="images/0_a_1440_chromium_0_current.png">';
    const bytes = new Uint8Array();
    expect(
      linkReportImages(html, 'r 1', [
        { name: '0_a_1440_chromium_0_diff.png', type: 'diff', bytes, id: 's1' },
        { name: '0_a_1440_chromium_0_current', type: 'current', bytes },
      ]),
    ).toBe('<img src="/dashboard/screenshots/r%201/s1/raw"><img src="images/0_a_1440_chromium_0_current.png">');
  });

  // R-955: the command in it saves baselines of a folder on this computer.
  it('say where a change of a hosted run is kept', async () => {
    const source = readFileSync(new URL('../../cli/src/report/html.ts', import.meta.url), 'utf8');
    expect(source).toContain('<p class="no-js">To keep a change, ${approve');
    await getMemoryStore().createRun(run({ reportHtml: '<p>a</p><p class="no-js">To keep a change, run <code>npx frontguard review</code>.</p><p>b</p>' }), 'ann');
    const { doc } = await visit('/dashboard/runs/r1/report');
    expect(doc.body.textContent).toBe('aTo keep a change, open the page of this run.b');
    expect(doc.querySelector('a')!.getAttribute('href')).toBe('/dashboard/runs/r1');
    // R-981: the file from the API is saved somewhere, so its link has the whole address.
    const store = getMemoryStore();
    await store.createRun({ ...(await store.getRun('r1'))!, id: 'of-key' }, await allocateDemoUserId(store, 'fg_report'));
    for (const [env, base] of [[{}, 'http://localhost'], [{ PUBLIC_BASE_URL: 'https://frontguard.test/' }, 'https://frontguard.test']] as const) {
      const file = await (await app.request('/v1/reports/of-key', { headers: { Authorization: 'Bearer fg_report' } }, env)).text();
      expect(file).toContain(`<a href="${base}/dashboard/runs/of-key">`);
    }
  });

  it('open from the run page, without scripts', async () => {
    await getMemoryStore().createRun(run({ reportHtml: '<p>the report</p>' }), 'ann');
    const { doc } = await visit('/dashboard/runs/r1');
    const report = await visit(doc.querySelector('a[href$="/report"]')!.getAttribute('href')!);
    expect(report.doc.body.textContent).toBe('the report');
    expect(report.res.headers.get('content-security-policy')).toContain("script-src 'none'");
  });

  it('are final for a failed run', async () => {
    const store = getMemoryStore();
    const id = await allocateDemoUserId(store, 'tok');
    await store.createUser({ id, plan: 'free', createdAt: at });
    await store.createRun(run({ id: 'r2', status: 'failed', error: 'Page did not load' }), id);
    const res = await app.request('/v1/reports/r2', { headers: { Authorization: 'Bearer tok' } });
    expect(res.status).toBe(410);
    expect(await res.json()).toEqual({ error: 'Page did not load', status: 'failed' });
  });
});

it('refuses AI providers it has no key for, and region positions that are not numbers', async () => {
  const res = await app.request('/v1/run', {
    method: 'POST', headers: { Authorization: 'Bearer k', 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'https://example.com', ai: { provider: 'gemini' } }),
  });
  expect(res.status).toBe(400);
  expect((await visit('/dashboard/masks', { route: '/', viewport: '1440', x: 'left', y: '0', width: '5', height: '5' })).status).toBe(400);
  expect(await getMemoryStore().listMasks('ann')).toEqual([]);
});

const stores: Array<[string, () => Promise<Store>]> = [
  ['memory', async () => new InMemoryStore()],
  ...(nodeSqliteAvailable
    ? [['D1', async () => {
        const { db } = createNodeSqliteD1();
        await migrate(db);
        return new D1Store(db);
      }] as [string, () => Promise<Store>]]
    : []),
];
it.each(stores)('reads the recent outcomes of all monitors at once (%s)', async (_kind, create) => {
  const store = await create();
  await store.createUser({ id: 'ann', plan: 'business', createdAt: at });
  for (const id of ['m1', 'm2', 'm3']) await store.createMonitor(monitor({ id }));
  for (let i = 0; i < 5; i++) {
    for (const id of ['m1', 'm2']) {
      await store.addMonitorRun({
        id: `${id}-${i}`, monitorId: id, userId: 'ann', status: i === 0 ? 'error' : 'passed', regressionsCount: 0,
        attempts: i, createdAt: `2026-01-01T00:0${i}:00.000Z`,
      });
    }
  }
  const outcomes = await store.listRecentOutcomes('ann', 4);
  expect([...outcomes.keys()].sort()).toEqual(['m1', 'm2']);
  expect(outcomes.get('m2')?.map((r) => r.attempts)).toEqual([4, 3, 2, 1]);
});

describe('a monitor that never ran', () => {
  const page = (over: Partial<Monitor>) =>
    new JSDOM(renderMonitorDetail(monitor({ id: 'm1', lastRunAt: undefined, lastStatus: undefined, ...over }), [])).window.document;

  it('says when it starts, and offers no history to filter', () => {
    const doc = page({ enabled: true });
    expect(doc.body.textContent).toContain('The first run starts within 15 minutes.');
    expect(doc.querySelector('a[href$="/history"]')).toBeNull();
    expect(doc.querySelector('form[action$="/toggle"] button')?.textContent).toBe('Pause');
  });

  it('promises nothing while it is paused, and can be resumed', () => {
    const doc = page({ enabled: false });
    expect(doc.body.textContent).not.toContain('within 15 minutes');
    expect(doc.body.textContent).toContain('This monitor is paused');
    expect(doc.body.textContent).not.toContain('The checks go on');
    expect(doc.querySelector('form[action$="/toggle"] button')?.textContent).toBe('Resume');
  });
});

describe('a monitor that is not checked', () => {
  it('says so when the plan of its owner has no monitoring', async () => {
    await getMemoryStore().createMonitor(monitor());
    await getMemoryStore().updateUserPlan('ann', 'free');
    const { doc } = await visit('/dashboard/monitors/m1');
    expect(doc.querySelector('.notice')?.textContent).toContain('Not checked. Production monitoring is not available on the Free plan.');
    expect(doc.body.textContent).not.toContain('within 15 minutes');
  });

  it('is not called right on the dashboard after a downgrade', async () => {
    const store = getMemoryStore();
    await store.createMonitor(monitor({ lastStatus: 'passed' }));
    const { doc } = await visit('/dashboard');
    expect(doc.querySelector('h1')?.textContent).toBe('Your site looks right');

    await store.updateUserPlan('ann', 'pro');
    const page = (await visit('/dashboard')).doc;
    expect(page.querySelector('h1')?.textContent).toBe('The checks of your site have stopped');
    expect(page.querySelector('.notice')?.textContent).toContain('Production monitoring is not available on the Pro plan.');
    expect(page.querySelectorAll('.notice')).toHaveLength(1);
    const row = page.querySelector('tbody tr')?.textContent;
    expect(row).toContain('Not checked');
    expect(row).not.toMatch(/Passed|every/i);
    expect((await visit('/dashboard/monitors/m1')).doc.querySelector('.facts')?.textContent).toMatch(/Not checked[^]*Stopped/);
  });

  it('keeps its place in the list when it is paused', async () => {
    const store = getMemoryStore();
    for (const id of ['a', 'b', 'c']) await store.createMonitor(monitor({ id: `m${id}`, name: `Shop ${id}`, lastStatus: id === 'b' ? 'regression' : 'passed' }));
    const names = async () => [...(await visit('/dashboard')).doc.querySelectorAll('.mname')].map((el) => el.textContent);
    const before = await names();
    expect(before[0]).toBe('Shop b');
    await store.updateMonitor('mb', { enabled: false });
    expect(await names()).toEqual(before);
  });

  it('is told apart from those that are, when only one team has used up its minutes', async () => {
    const store = getMemoryStore();
    for (const id of ['a', 'b']) {
      await store.createTeam({ id, name: id, plan: 'business', createdAt: '2026-01-01T00:00:00Z' }, 'ann');
      await store.createProject({ id: `p${id}`, teamId: id, name: id, createdAt: '2026-01-01T00:00:00Z' });
      await store.createMonitor(monitor({ id: `m${id}`, name: `Shop ${id}`, projectId: `p${id}`, lastStatus: 'passed' }));
    }
    await store.addTeamSandboxMinutes('b', new Date().toISOString().slice(0, 7), 3000);
    const { doc } = await visit('/dashboard');
    expect(doc.querySelector('h1')?.textContent).toBe('1 of 2 sites is not checked');
    expect(doc.querySelector('.notice')?.textContent).toContain("Not checked. The Business plan's 3000 sandbox minutes for this month are used up.");
    const rows = [...doc.querySelectorAll('tbody tr')].map((tr) => tr.textContent!);
    // It is the one of the title, so it is first.
    expect(rows[0]).toContain('Shop b');
    expect(rows.find((text) => text.includes('Shop a'))).toContain('every');
    expect(rows.find((text) => text.includes('Shop b'))).toContain('Not checked');
  });

  it('does not promise another check on the page of a failed run', () => {
    const failed = run({ status: 'failed', error: 'The site did not answer' });
    const html = (enabled: boolean) => renderScreenshotComparison('r', [], { run: failed, monitor: { id: 'm1', name: 'Shop', enabled } });
    expect(html(true)).toContain('The monitor tries again at its next check.');
    expect(html(false)).toContain('The monitor is paused, so resume it to try again.');
  });
});

describe('diff viewer', () => {
  const data: DiffViewerData = {
    runId: 'r1', about: shot('d1', 'diff'), diff: shot('d1', 'diff'), current: shot('c1', 'current'), baseline: shot('b1', 'baseline'),
    next: { id: 'd2', route: '/', viewport: 1440 }, masks: [], csrfToken: 'csrf',
  };
  function open(respond: (path: string, body: string) => { status: number; json: unknown }) {
    const sent: Array<[string, Record<string, string>]> = [];
    const dom = new JSDOM(renderDiffViewer(data), {
      runScripts: 'dangerously',
      url: 'https://app.test/dashboard/runs/r1/diffs/d1',
      beforeParse(window) {
        (window as unknown as { fetch: unknown }).fetch = async (path: string, init: { body?: URLSearchParams }) => {
          const body = String(init.body ?? '');
          sent.push([path, Object.fromEntries(new URLSearchParams(body))]);
          const { status, json } = respond(path, body);
          return { ok: status < 400, status, json: async () => json };
        };
        // jsdom has no layout, and so nothing to observe.
        (window as unknown as { ResizeObserver: unknown }).ResizeObserver = class { observe() {} };
      },
    });
    const { document } = dom.window;
    // Shown at half size: 1440 pixels of the screenshot take 720 on the screen.
    const image = document.getElementById('base-img')!;
    Object.defineProperties(image, {
      naturalWidth: { value: 1440 }, naturalHeight: { value: 2000 },
    });
    document.getElementById('mask-layer')!.getBoundingClientRect = () => new dom.window.DOMRect(0, 0, 720, 1000);
    image.dispatchEvent(new dom.window.Event('load'));
    const get = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
    const key = (target: EventTarget, name: string) =>
      target.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
    const field = (name: string) => get<HTMLInputElement>(`region-${name}`);
    const region = () => ['x', 'y', 'width', 'height'].map((name) => Number(field(name).value));
    const status = () => get('viewer-status').textContent;
    return { dom, document, sent, get, key, field, region, status };
  }
  const saved = (_path: string, body: string) => {
    const { x, y, width, height } = Object.fromEntries(new URLSearchParams(body));
    return { status: 200, json: { ok: true, mask: { id: 'k', x: +x!, y: +y!, width: +width!, height: +height! } } };
  };

  it('ignores a region with the keyboard alone', async () => {
    const v = open(saved);
    v.key(v.document.body, 'i');
    expect(v.get('region-form').hidden).toBe(false);
    expect(v.get('paint').getAttribute('aria-expanded')).toBe('true');
    expect(v.document.activeElement).toBe(v.field('x'));
    expect(v.region().every((n) => n > 0)).toBe(true); // something to start from
    v.field('x').value = '100';
    v.field('x').dispatchEvent(new v.dom.window.Event('input', { bubbles: true }));
    expect(parseFloat(v.document.querySelector<HTMLElement>('.mask.draft')!.style.left)).toBeCloseTo((100 / 1440) * 100, 3);
    const [, y, width, height] = v.region();
    v.document.querySelector<HTMLButtonElement>('#region-form [type=submit]')!.click();
    await vi.waitFor(() => expect(v.status()).toContain('Region saved'));
    expect(v.sent).toEqual([
      ['/dashboard/masks', { run: 'r1', route: '/', viewport: '1440', x: '100', y: String(y), width: String(width), height: String(height) }],
    ]);
    expect(v.document.activeElement).toBe(v.get('paint'));
    expect(v.document.querySelectorAll('.mask')).toHaveLength(1);

    v.key(v.document.body, 'i');
    v.key(v.field('y'), 'Escape');
    expect(v.get('region-form').hidden).toBe(true);
  });

  it.each(['mouse', 'touch', 'pen'])('draws a region with a %s, and saves it after a look', (pointerType) => {
    const v = open(saved);
    v.get('paint').click();
    const layer = v.get('mask-layer');
    const pointer = (type: string, clientX: number, clientY: number) =>
      layer.dispatchEvent(Object.assign(new v.dom.window.MouseEvent(type, { clientX, clientY, bubbles: true, cancelable: true }), { pointerType }));
    pointer('pointerdown', 200, 120);
    pointer('pointermove', 100, 20);
    pointer('pointerup', 100, 20);
    pointer('pointermove', 500, 500); // no longer drawing
    expect(v.region()).toEqual([200, 40, 200, 200]);
    expect(v.sent).toEqual([]);
  });

  it('sends one answer, however often a button is pressed, and says that it is busy', async () => {
    const v = open(() => ({ status: 409, json: { ok: false, error: 'one more reviewer is needed' } }));
    v.get('approve').focus();
    v.get('approve').click();
    v.get('approve').click();
    v.get('reject').click();
    v.key(v.document.body, 'a');
    expect(v.sent).toHaveLength(1);
    expect(v.get('approve').getAttribute('aria-busy')).toBe('true');
    expect(v.status()).toBe('Saving');
    await vi.waitFor(() => expect(v.status()).toContain('one more reviewer'));
    expect(v.get('approve').getAttribute('aria-busy')).toBe('false');
    expect(v.document.activeElement).toBe(v.get('approve'));
  });

  it('lets a person switch the letter keys off, and remembers it', () => {
    const v = open(saved);
    v.get<HTMLInputElement>('keys-on').click();
    for (const letter of ['a', 'r', 'i']) v.key(v.document.body, letter);
    expect(v.sent).toEqual([]);
    expect(v.get('region-form').hidden).toBe(true);
    expect(v.dom.window.localStorage.getItem('frontguard-keys')).toBe('off');
    v.get<HTMLInputElement>('keys-on').click();
    v.key(v.document.body, 'i');
    expect(v.get('region-form').hidden).toBe(false);
  });

  it('says what to do when the request reaches nothing', async () => {
    const v = open(saved);
    Object.assign(v.dom.window, { fetch: () => Promise.reject(new (v.dom.window as unknown as { TypeError: typeof TypeError }).TypeError('Failed to fetch')) });
    v.get('approve').click();
    await vi.waitFor(() => expect(v.status()).toBe('Not saved: no connection. Check it, then try again.'));
  });

  it('stays on the page and says why when a decision or region is not saved', async () => {
    const v = open(() => ({ status: 403, json: { error: 'Forbidden' } }));
    v.get('approve').click();
    await vi.waitFor(() => expect(v.status()).toBe('Not saved: Forbidden'));
    v.get('reject').click();
    await vi.waitFor(() => expect(v.status()).toBe('Not saved: Forbidden'));
    expect(v.dom.window.location.pathname).toBe('/dashboard/runs/r1/diffs/d1');
    v.get('paint').click();
    v.document.querySelector<HTMLButtonElement>('#region-form [type=submit]')!.click();
    await vi.waitFor(() => expect(v.sent).toHaveLength(3));
    await vi.waitFor(() => expect(v.status()).toBe('Not saved: Forbidden'));
    expect(v.get('region-form').hidden).toBe(false);
  });
});
