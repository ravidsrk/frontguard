import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  renderDashboard,
  relativeTime,
  renderLogin,
  renderMonitorDetail,
  renderScreenshotComparison,
} from '../src/dashboard/render.js';
import { app } from '../src/index.js';
import { getMemoryStore, resetMemoryStore } from '../src/db/factory.js';
import {
  resetMemoryScreenshotStore,
  getMemoryScreenshotStore,
} from '../src/storage/screenshots.js';
import {
  CSRF_HEADER,
  createCsrfToken,
  createSessionCookie,
  INSECURE_DEV_SESSION_SECRET_DO_NOT_USE_IN_PROD,
} from '../src/auth/session.js';
import type { Monitor, MonitorRun } from '../src/db/monitors.js';
import type { Run } from '../src/types.js';
import type { ScreenshotRecord } from '../src/db/store.js';

/** Builds a valid fg_session Cookie + CSRF header and ensures the user row exists. */
async function sessionHeader(
  userId: string,
  plan = 'business',
): Promise<{ Cookie: string; [CSRF_HEADER]: string }> {
  const store = getMemoryStore();
  if (!(await store.getUser(userId))) {
    await store.createUser({ id: userId, plan, createdAt: '2026-01-01T00:00:00Z' });
  }
  const value = await createSessionCookie(userId, INSECURE_DEV_SESSION_SECRET_DO_NOT_USE_IN_PROD);
  const csrf = await createCsrfToken(value, INSECURE_DEV_SESSION_SECRET_DO_NOT_USE_IN_PROD);
  return { Cookie: `fg_session=${value}`, [CSRF_HEADER]: csrf };
}

function makeMonitor(over: Partial<Monitor> = {}): Monitor {
  return {
    id: 'm1', userId: 'u1', name: 'Home', url: 'https://example.com',
    routes: ['/'], viewports: [1440], intervalMinutes: 60, alertThreshold: 0.05,
    enabled: true, createdAt: '2026-01-01T00:00:00Z', ...over,
  };
}

describe('relativeTime', () => {
  const now = new Date('2026-01-01T12:00:00Z');
  it('handles never/just-now/minutes/hours/days', () => {
    expect(relativeTime(undefined, now)).toBe('never');
    expect(relativeTime('2026-01-01T11:59:40Z', now)).toBe('just now');
    expect(relativeTime('2026-01-01T11:30:00Z', now)).toBe('30m ago');
    expect(relativeTime('2026-01-01T09:00:00Z', now)).toBe('3h ago');
    expect(relativeTime('2025-12-30T12:00:00Z', now)).toBe('2d ago');
  });
});

describe('renderDashboard', () => {
  const now = new Date('2026-01-01T12:00:00Z');

  it('renders stats and a monitor row', () => {
    const html = renderDashboard(
      [makeMonitor({ lastStatus: 'passed', lastRunAt: '2026-01-01T11:30:00Z' })],
      [],
      now,
    );
    expect(html).toContain('<title>Monitors · Frontguard</title>');
    expect(html).toContain('Home');
    expect(html).toContain('<span class="badge ok">Passed</span>');
    expect(html).toContain('30m ago');
  });

  // R-1367
  it('lists the sites that need a look first, and the form above the list', () => {
    const monitors = ['Fine', 'New page', 'Also fine'].map((name, i) => makeMonitor({ id: `m${i}`, name }));
    const html = renderDashboard(monitors, [], now, true, {}, undefined, undefined, undefined, { m1: 1 });
    expect([...html.matchAll(/class="mname">([^<]+)/g)].map((row) => row[1])).toEqual(['New page', 'Fine', 'Also fine']);
    expect(html.indexOf('Add a monitor</summary>')).toBeLessThan(html.indexOf('class="mname"'));
  });

  it('shows an empty state with no monitors', () => {
    const html = renderDashboard([], [], now);
    expect(html).toContain('No monitors yet');
  });

  it('renders recent activity with regression count', () => {
    const run: Run = {
      id: 'r1', status: 'completed', url: 'https://example.com', routes: [{ path: '/' }],
      viewports: [1440], browsers: ['chromium'], threshold: 0.05, ai: null,
      createdAt: '2026-01-01T11:00:00Z', completedAt: '2026-01-01T11:01:00Z',
      results: [
        { route: '/', viewport: 1440, status: 'regression', diffPercentage: 5, classification: 'regression', timestamp: 'now' },
      ],
      reportUrl: null,
    };
    const html = renderDashboard([], [run], now);
    expect(html).toContain('>1 regression<');
  });

  it('escapes HTML in monitor names', () => {
    const html = renderDashboard([makeMonitor({ name: '<script>x</script>' })], [], now);
    expect(html).not.toContain('<script>x</script>');
    expect(html).toContain('&lt;script&gt;');
  });
});

describe('GET /v1/dashboard route', () => {
  beforeEach(() => resetMemoryStore());

  it('returns HTML for the authenticated user', async () => {
    const res = await app.request('/v1/dashboard', {
      headers: { Authorization: 'Bearer owner' },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('text/html');
    const html = await res.text();
    expect(html).toContain('<title>Monitors · Frontguard</title>');
  });

  it('requires auth', async () => {
    const res = await app.request('/v1/dashboard');
    expect(res.status).toBe(401);
  });
});

// ---------------------------------------------------------------------------
// New render functions
// ---------------------------------------------------------------------------
describe('renderLogin', () => {
  it('shows a Sign in with GitHub button', () => {
    const html = renderLogin();
    expect(html).toContain('Sign in with GitHub');
    expect(html).toContain('/auth/github?redirect=/dashboard');
  });
});

describe('renderMonitorDetail', () => {
  const now = new Date('2026-01-01T12:00:00Z');
  it('renders the run timeline newest-first with statuses', () => {
    const monitor = makeMonitor({ name: 'Detail', alerts: { slack: 'https://hooks.slack.com/x' } });
    const runs: MonitorRun[] = [
      {
        id: 'run-a', monitorId: 'm1', userId: 'u1', status: 'regression',
        regressionsCount: 2, attempts: 1, createdAt: '2026-01-01T11:00:00Z', runId: 'run-a',
      },
    ];
    const html = renderMonitorDetail(monitor, runs, now);
    expect(html).toContain('Run timeline');
    expect(html).toContain('<span class="badge err">Regression</span>');
    expect(html).toContain('/dashboard/runs/run-a');
    // Alert config form pre-fills the slack webhook.
    expect(html).toContain('https://hooks.slack.com/x');
    expect(html).toContain('/dashboard/monitors/m1/snooze');
  });

  it('escapes monitor name', () => {
    const html = renderMonitorDetail(makeMonitor({ name: '<b>x</b>' }), [], now);
    expect(html).not.toContain('<b>x</b>');
    expect(html).toContain('&lt;b&gt;');
  });
});

describe('renderScreenshotComparison', () => {
  it('groups by route+viewport with baseline/current/diff columns', () => {
    const shots: ScreenshotRecord[] = [
      { id: 's1', runId: 'r1', route: '/', viewport: 1440, browser: 'chromium', type: 'baseline', r2Key: 'k1', createdAt: 'now' },
      { id: 's2', runId: 'r1', route: '/', viewport: 1440, browser: 'chromium', type: 'current', r2Key: 'k2', createdAt: 'now' },
      { id: 's3', runId: 'r1', route: '/', viewport: 1440, browser: 'chromium', type: 'diff', r2Key: 'k3', createdAt: 'now' },
    ];
    const html = renderScreenshotComparison('r1', shots);
    expect(html).toContain('/ @ 1440px');
    expect(html).toContain('/dashboard/screenshots/r1/s1/raw');
    expect(html).toContain('/dashboard/screenshots/r1/s2/raw');
    expect(html).toContain('/dashboard/screenshots/r1/s3/raw');
    expect(html).toContain('Baseline');
    expect(html).toContain('Current');
    expect(html).toContain('Difference');
  });

  describe('of a run without a difference', () => {
    const run = (statuses: string[], over: Partial<Run> = {}): Run => ({
      id: 'r1', status: 'completed', url: 'https://example.com', routes: [], viewports: [1440], browsers: ['chromium'],
      threshold: 0.01, ai: null, createdAt: '2026-01-01T00:00:00Z', reportUrl: null,
      results: statuses.map((status, i) => ({ route: `/${i}`, viewport: 1440, status, diffPercentage: status === 'pass' ? 0 : 2, timestamp: '' })),
      ...over,
    });
    const diff: ScreenshotRecord = { id: 's3', runId: 'r1', route: '/0', viewport: 1440, browser: 'chromium', type: 'diff', r2Key: 'k3', createdAt: 'now' };
    const show = (r: Run, shots: ScreenshotRecord[] = []) => renderScreenshotComparison('r1', shots, { sessioned: true, run: r });
    const why = 'Pages without a difference keep no screenshots';

    it('says that everything looks the same, and has nothing to take back', () => {
      for (const over of [{}, { baselinesApproved: true }]) {
        const html = show(run(['pass', 'pass'], over));
        expect(html).toContain('Everything looks the same');
        expect(html).toContain(why);
        expect(html).not.toMatch(/No screenshots|Start a new run|Take back|Save as baselines/);
      }
    });

    it('counts the pages that look the same next to those that differ', () => {
      const html = show(run(['changed', 'pass', 'pass']), [diff, { ...diff, id: 's2', type: 'current' }]);
      expect(html).toContain('1 change to look at');
      expect(html).toContain('2 pages look the same');
      expect(html).toContain(why);
      expect(show(run(['changed']), [diff])).not.toContain(why);
    });

    it('names the pages that were not compared', () => {
      const html = show(run(['pass', 'error']));
      expect(html).toContain('1 not compared');
      expect(html).toContain('1 page looks the same');
      expect(html).not.toContain('Start a new run');
    });

    it('still says when screenshots are missing', () => {
      const html = show(run(['changed', 'pass']));
      expect(html).toContain('No screenshots');
      expect(html).toContain('Start a new run');
    });
  });

  it('calls a check without screenshots a run', () => {
    const check = (id: string, screenshots?: string[]): MonitorRun =>
      ({ id, monitorId: 'm1', userId: 'u1', runId: id, status: 'passed', regressionsCount: 0, attempts: 1, screenshots, createdAt: '2026-01-01T00:00:00Z' });
    const html = renderMonitorDetail(makeMonitor(), [check('without'), check('with', ['a.png'])]);
    expect(html).toContain('<a href="/dashboard/runs/without">View the run</a>');
    expect(html).toContain('<a href="/dashboard/runs/with">View screenshots</a>');
  });

  it('shows empty state with no screenshots', () => {
    expect(renderScreenshotComparison('r1', [])).toContain('No screenshots');
  });
});

// ---------------------------------------------------------------------------
// Session-authed browser dashboard at /dashboard
// ---------------------------------------------------------------------------
describe('GET /dashboard (session)', () => {
  beforeEach(() => {
    resetMemoryStore();
    resetMemoryScreenshotStore();
  });

  it('shows the login page without a session', async () => {
    const res = await app.request('/dashboard');
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('Sign in with GitHub');
  });

  it('renders the interactive dashboard with a valid session cookie', async () => {
    const store = getMemoryStore();
    await store.createMonitor(makeMonitor({ id: 'mm', userId: 'alice', name: 'AliceSite' }));
    const res = await app.request('/dashboard', { headers: await sessionHeader('alice') });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('AliceSite');
    expect(html).toContain('Create monitor');
    // Interactive controls present.
    expect(html).toContain('/dashboard/monitors/mm/toggle');
    expect(html).toContain('/dashboard/monitors/mm/delete');
  });
});

describe('dashboard monitor CRUD via forms', () => {
  beforeEach(() => {
    resetMemoryStore();
    // Exercise URL validation without depending on live DNS or network timing.
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
      if (url.origin !== 'https://cloudflare-dns.com' ||
          url.pathname !== '/dns-query' ||
          !['my.site', 'x.com', 'hooks.slack.com'].includes(url.searchParams.get('name') ?? '')) {
        throw new Error(`Unexpected network request in dashboard test: ${url}`);
      }
      return Response.json({
        Answer: url.searchParams.get('type') === '1'
          ? [{ type: 1, data: '93.184.216.34' }]
          : [],
      });
    });
  });

  afterEach(() => vi.restoreAllMocks());

  it('creates a monitor from form fields', async () => {
    const res = await app.request('/dashboard/monitors', {
      method: 'POST',
      headers: {
        ...(await sessionHeader('bob')),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        name: 'My Site', url: 'https://my.site', routes: '/, /pricing',
        intervalMinutes: '30', alertThreshold: '0.1',
        slack: 'https://hooks.slack.com/abc', email: 'a@x.com, b@x.com',
      }).toString(),
    });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/dashboard?done=monitor-added#title');
    const monitors = await getMemoryStore().listMonitors('bob');
    expect(monitors).toHaveLength(1);
    expect(monitors[0].name).toBe('My Site');
    expect(monitors[0].routes).toEqual(['/', '/pricing']);
    expect(monitors[0].intervalMinutes).toBe(30);
    expect(monitors[0].alertThreshold).toBe(0.1);
    expect(monitors[0].alerts?.slack).toBe('https://hooks.slack.com/abc');
    expect(monitors[0].alerts?.email).toEqual(['a@x.com', 'b@x.com']);
  });

  it('requires a session to create', async () => {
    const res = await app.request('/dashboard/monitors', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'name=x&url=https://x.com',
    });
    expect(res.status).toBe(302);
    expect(await getMemoryStore().listMonitors('bob')).toHaveLength(0);
  });

  it('refuses an alert threshold out of range instead of saving another one', async () => {
    const res = await app.request('/dashboard/monitors', {
      method: 'POST',
      headers: {
        ...(await sessionHeader('bob')),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'name=x&url=https://x.com&alertThreshold=2',
    });

    expect(res.status).toBe(400);
    expect(await res.text()).toContain('from 0 to 1');
    expect(await getMemoryStore().listMonitors('bob')).toHaveLength(0);
  });

  it('toggles enabled state', async () => {
    const store = getMemoryStore();
    await store.createMonitor(makeMonitor({ id: 't1', userId: 'carol', enabled: true }));
    const res = await app.request('/dashboard/monitors/t1/toggle', {
      method: 'POST',
      headers: await sessionHeader('carol'),
    });
    expect(res.status).toBe(302);
    expect((await store.getMonitor('t1'))!.enabled).toBe(false);
  });

  // R-1135: the next press of a button makes the browser leave the first request.
  it('tells the Worker to finish a change that the browser no longer waits for', async () => {
    const store = getMemoryStore();
    await store.createMonitor(makeMonitor({ id: 'left', userId: 'carol', enabled: true }));
    const kept: Promise<unknown>[] = [];
    const ctx = { waitUntil: (work: Promise<unknown>) => void kept.push(work), passThroughOnException() {}, props: {} };
    void app.request('/dashboard/monitors/left/toggle', { method: 'POST', headers: await sessionHeader('carol') }, {}, ctx);
    await vi.waitFor(() => expect(kept.length).toBeGreaterThan(0));
    await Promise.all(kept);
    expect((await store.getMonitor('left'))!.enabled).toBe(false);
  });

  it('deletes a monitor', async () => {
    const store = getMemoryStore();
    await store.createMonitor(makeMonitor({ id: 'd1', userId: 'dave' }));
    const res = await app.request('/dashboard/monitors/d1/delete', {
      method: 'POST',
      headers: await sessionHeader('dave'),
    });
    expect(res.status).toBe(302);
    expect(await store.getMonitor('d1')).toBeNull();
  });

  it('does not toggle a monitor owned by someone else', async () => {
    const store = getMemoryStore();
    await store.createMonitor(makeMonitor({ id: 'x1', userId: 'owner', enabled: true }));
    const res = await app.request('/dashboard/monitors/x1/toggle', {
      method: 'POST',
      headers: await sessionHeader('intruder'),
    });
    expect(res.status).toBe(302);
    // Unchanged.
    expect((await store.getMonitor('x1'))!.enabled).toBe(true);
  });
});

describe('per-monitor detail page', () => {
  beforeEach(() => resetMemoryStore());

  it('renders monitor detail with run timeline', async () => {
    const store = getMemoryStore();
    await store.createMonitor(makeMonitor({ id: 'mon', userId: 'eve', name: 'EveSite' }));
    await store.addMonitorRun({
      id: 'mr1', monitorId: 'mon', userId: 'eve', status: 'passed',
      regressionsCount: 0, attempts: 1, createdAt: '2026-01-01T10:00:00Z',
    });
    const res = await app.request('/dashboard/monitors/mon', { headers: await sessionHeader('eve') });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('EveSite');
    expect(html).toContain('Run timeline');
    expect(html).toContain('<span class="badge ok">Passed</span>');
  });

  it('rejects cross-user access with 404', async () => {
    const store = getMemoryStore();
    await store.createMonitor(makeMonitor({ id: 'mon2', userId: 'eve' }));
    const res = await app.request('/dashboard/monitors/mon2', {
      headers: await sessionHeader('mallory'),
    });
    expect(res.status).toBe(404);
  });
});

describe('alert config + snooze via dashboard', () => {
  beforeEach(() => {
    resetMemoryStore();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
      if (url.origin === 'https://cloudflare-dns.com' && url.pathname === '/dns-query') {
        return Response.json({
          Answer: url.searchParams.get('type') === '1'
            ? [{ type: 1, data: '54.230.1.1' }]
            : [],
        });
      }
      throw new Error(`Unexpected network request in dashboard alert test: ${url}`);
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it('updates alert config', async () => {
    const store = getMemoryStore();
    await store.createMonitor(makeMonitor({ id: 'a1', userId: 'frank' }));
    const res = await app.request('/dashboard/monitors/a1/alerts', {
      method: 'POST',
      headers: {
        ...(await sessionHeader('frank')),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        alertThreshold: '0.2', slack: 'https://hooks.slack.com/z', email: 'team@x.com',
      }).toString(),
    });
    expect(res.status).toBe(302);
    const m = await store.getMonitor('a1');
    expect(m!.alertThreshold).toBe(0.2);
    expect(m!.alerts?.slack).toBe('https://hooks.slack.com/z');
    expect(m!.alerts?.email).toEqual(['team@x.com']);
  });

  it('preserves the current threshold when an update is out of range', async () => {
    const store = getMemoryStore();
    await store.createMonitor(makeMonitor({ id: 'a1', userId: 'frank', alertThreshold: 0.2 }));
    await app.request('/dashboard/monitors/a1/alerts', {
      method: 'POST',
      headers: {
        ...(await sessionHeader('frank')),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'alertThreshold=-0.1',
    });

    expect((await store.getMonitor('a1'))!.alertThreshold).toBe(0.2);
  });

  it('sets and clears a snooze', async () => {
    const store = getMemoryStore();
    await store.createMonitor(makeMonitor({ id: 's1', userId: 'grace' }));
    const set = await app.request('/dashboard/monitors/s1/snooze', {
      method: 'POST',
      headers: {
        ...(await sessionHeader('grace')),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'hours=12',
    });
    expect(set.status).toBe(302);
    expect((await store.getAlertState('s1'))!.snoozedUntil).toBeTruthy();

    const clear = await app.request('/dashboard/monitors/s1/snooze', {
      method: 'POST',
      headers: {
        ...(await sessionHeader('grace')),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'hours=0',
    });
    expect(clear.status).toBe(302);
    expect((await store.getAlertState('s1'))!.snoozedUntil).toBeUndefined();
  });
});

describe('screenshot comparison view', () => {
  beforeEach(() => {
    resetMemoryStore();
    resetMemoryScreenshotStore();
  });

  function makeRun(id: string): Run {
    return {
      id, status: 'completed', url: 'https://example.com', routes: [{ path: '/' }],
      viewports: [1440], browsers: ['chromium'], threshold: 0.05, ai: null,
      createdAt: '2026-01-01T11:00:00Z', results: null, reportUrl: null,
    };
  }

  it('renders comparison page for an owned run', async () => {
    const store = getMemoryStore();
    await store.createRun(makeRun('run1'), 'henry');
    await store.addScreenshot({ id: 'sc1', runId: 'run1', route: '/', viewport: 1440, browser: 'chromium', type: 'current', r2Key: 'henry/run1/root-1440-chromium-current.png', createdAt: 'now' });
    const res = await app.request('/dashboard/runs/run1', { headers: await sessionHeader('henry') });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('/dashboard/screenshots/run1/sc1/raw');
  });

  it('rejects cross-user access to a run with 404', async () => {
    const store = getMemoryStore();
    await store.createRun(makeRun('run2'), 'henry');
    const res = await app.request('/dashboard/runs/run2', { headers: await sessionHeader('isaac') });
    expect(res.status).toBe(404);
  });

  it('serves raw screenshot bytes for the owner', async () => {
    const store = getMemoryStore();
    const blobs = getMemoryScreenshotStore();
    await store.createRun(makeRun('run3'), 'henry');
    await store.addScreenshot({ id: 'sc3', runId: 'run3', route: '/', viewport: 1440, browser: 'chromium', type: 'current', r2Key: 'henry/run3/img.png', createdAt: 'now' });
    await blobs.put('henry/run3/img.png', new Uint8Array([1, 2, 3, 4]));
    const res = await app.request('/dashboard/screenshots/run3/sc3/raw', {
      headers: await sessionHeader('henry'),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('image/png');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4]));
  });

  it('rejects raw screenshot access for a non-owner with 404', async () => {
    const store = getMemoryStore();
    await store.createRun(makeRun('run4'), 'henry');
    await store.addScreenshot({ id: 'sc4', runId: 'run4', route: '/', viewport: 1440, browser: 'chromium', type: 'current', r2Key: 'henry/run4/img.png', createdAt: 'now' });
    const res = await app.request('/dashboard/screenshots/run4/sc4/raw', {
      headers: await sessionHeader('intruder'),
    });
    expect(res.status).toBe(404);
  });

  it('rejects raw screenshot access without a session with 401', async () => {
    const res = await app.request('/dashboard/screenshots/run4/sc4/raw');
    expect(res.status).toBe(401);
  });
});

describe('recent activity', () => {
  const run = (over: Partial<Run>): Run => ({
    id: 'r', status: 'completed', url: 'https://example.com', routes: [{ path: '/' }], viewports: [1440],
    browsers: ['chromium'], threshold: 0.01, ai: null, createdAt: '2026-01-01T00:00:00Z', results: [], reportUrl: null,
    ...over,
  });
  const row = (status: string) => ({ route: '/', viewport: 1440, status, diffPercentage: 0, timestamp: 'now' });

  it('shows how a run ended, not "clean" for every run', () => {
    expect(renderDashboard([], [run({ status: 'failed', results: null })])).not.toContain('No regressions');
    expect(renderDashboard([], [run({ status: 'queued', results: null })])).not.toContain('No regressions');
    expect(renderDashboard([], [run({ results: [row('regression')] })])).toContain('>1 regression<');
    expect(renderDashboard([], [run({ results: [row('error')] })])).toContain('1 not compared');
    expect(renderDashboard([], [run({ results: [row('pass')] })])).toContain('No regressions');
  });
});
