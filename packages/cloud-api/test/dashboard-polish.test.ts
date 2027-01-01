import { JSDOM } from 'jsdom';
import { describe, it, expect, beforeEach } from 'vitest';
import {
  renderDashboard,
  renderMonitorDetail,
  renderMonitorHistory,
  renderDiffViewer,
  renderMasksSettings,
  renderRunAttachments,
  renderScreenshotComparison,
  renderSpendChip,
  formatBytes,
} from '../src/dashboard/render.js';
import { app } from '../src/index.js';
import { screenshotGroupKey } from '../src/run-pictures.js';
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
import type { IgnoreMask } from '../src/db/masks.js';
import type { RunAttachment } from '../src/db/attachments.js';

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
    id: 'm1', userId: 'u1', name: 'Site', url: 'https://example.com',
    routes: ['/'], viewports: [1440], intervalMinutes: 60, alertThreshold: 0.05,
    enabled: true, createdAt: '2026-01-01T00:00:00Z', ...over,
  };
}
function makeRun(id: string, userId = 'u1'): Run {
  return {
    id, status: 'completed', url: 'https://example.com', routes: [{ path: '/' }],
    viewports: [1440], browsers: ['chromium'], threshold: 0.05, ai: null,
    createdAt: '2026-01-01T11:00:00Z', results: null, reportUrl: null,
  };
}
function makeRunForUser(): Run {
  return makeRun('r1', 'u1');
}

// ---------------------------------------------------------------------------
// Render: monitor history
// ---------------------------------------------------------------------------
describe('renderMonitorHistory', () => {
  const m = makeMonitor();
  const runs: MonitorRun[] = [
    { id: 'r1', monitorId: 'm1', userId: 'u1', status: 'passed',     regressionsCount: 0, attempts: 1, createdAt: '2026-01-03T10:00:00Z', runId: 'r1' },
    { id: 'r2', monitorId: 'm1', userId: 'u1', status: 'regression', regressionsCount: 2, attempts: 1, createdAt: '2026-01-02T10:00:00Z', runId: 'r2' },
    { id: 'r3', monitorId: 'm1', userId: 'u1', status: 'passed',     regressionsCount: 0, attempts: 2, createdAt: '2026-01-01T10:00:00Z', runId: 'r3' },
  ];

  it('renders all rows by default + a stability score header', () => {
    const html = renderMonitorHistory(m, runs);
    expect(html).toContain('history');
    expect(renderMonitorHistory(m, runs, {}, new Date(), { csrfToken: 'token' })).toContain('Sign out');
    expect(html).toContain('Stability across last 3 runs');
    expect(html).toContain('flake-');
    expect(html).toContain('/dashboard/runs/r1');
    expect(html).toContain('/dashboard/runs/r3');
    expect(html).toContain('retried'); // r3 had attempts=2
  });

  it('filters by status', () => {
    const html = renderMonitorHistory(m, runs, { status: 'regression' });
    expect(html).toContain('/dashboard/runs/r2');
    expect(html).not.toContain('/dashboard/runs/r1');
  });

  it('filters by attempts (retried only)', () => {
    const html = renderMonitorHistory(m, runs, { attempts: 'retried' });
    expect(html).toContain('/dashboard/runs/r3');
    expect(html).not.toContain('/dashboard/runs/r1');
  });

  it('sorts oldest-first when asked', () => {
    // The strip above the table always has the newest first.
    const [, html] = renderMonitorHistory(m, runs, { sort: 'oldest' }).split('<tbody');
    const i1 = html.indexOf('/dashboard/runs/r3');
    const i2 = html.indexOf('/dashboard/runs/r1');
    expect(i1).toBeGreaterThan(-1);
    expect(i2).toBeGreaterThan(-1);
    expect(i1).toBeLessThan(i2);
  });

  it('escapes monitor names', () => {
    const html = renderMonitorHistory(makeMonitor({ name: '<x>' }), []);
    expect(html).not.toContain('<x>history');
    expect(html).toContain('&lt;x&gt;');
  });
});

// ---------------------------------------------------------------------------
// Render: diff viewer
// ---------------------------------------------------------------------------
describe('renderDiffViewer', () => {
  const shot = (id: string, type: 'baseline' | 'current' | 'diff'): ScreenshotRecord => ({
    id, runId: 'run1', route: '/', viewport: 1440, browser: 'chromium', type,
    r2Key: `k-${id}`, createdAt: 'now',
  });

  it('renders all three image columns + the toolbar + nav arrows', () => {
    const html = renderDiffViewer({
      runId: 'run1', about: shot('d1', 'diff'), diff: shot('d1', 'diff'),
      baseline: shot('b1', 'baseline'), current: shot('c1', 'current'),
      prev: { id: 'd0', route: '/', viewport: 1440 },
      next: { id: 'd2', route: '/', viewport: 1440 },
      masks: [],
    });
    expect(html).toContain('Baseline');
    expect(html).toContain('Current');
    expect(html).toContain('Diff');
    expect(html).toContain('/dashboard/screenshots/run1/b1/raw');
    expect(html).toContain('/dashboard/screenshots/run1/c1/raw');
    expect(html).toContain('/dashboard/screenshots/run1/d1/raw');
    // Mode toggle.
    expect(html).toContain('Overlay');
    expect(html).toContain('Heatmap');
    expect(html).toContain('Swipe');
    expect(html).toContain('value="swipe"');
    expect(html).toContain('id="stage-slider"');
    expect(html).toContain("clipPath = 'inset(0 0 0 '");
    // Keyboard shortcut hints & modifier guard.
    expect(html).toContain('<kbd>A</kbd>');
    expect(html).toContain('<kbd>R</kbd>');
    expect(html).toContain('<kbd>I</kbd>');
    expect(html).toContain('if (e.metaKey || e.ctrlKey || e.altKey) return;');
    // Nav arrows.
    expect(html).toContain('/dashboard/runs/run1/diffs/d0');
    expect(html).toContain('/dashboard/runs/run1/diffs/d2');
  });

  it('disables nav arrows when prev/next are missing', () => {
    const html = renderDiffViewer({
      runId: 'run1', about: shot('d1', 'diff'), diff: shot('d1', 'diff'), masks: [],
    });
    expect(html).toContain('class="disabled" title="No previous diff"');
    expect(html).toContain('class="disabled" title="No next diff"');
  });

  it('embeds existing masks for client-side rendering', () => {
    const mask: IgnoreMask = {
      id: 'mk1', userId: 'u1', route: '/', viewport: 1440,
      x: 10, y: 20, width: 100, height: 50, label: 'clock',
      createdAt: 'now',
    };
    const html = renderDiffViewer({
      runId: 'run1', about: shot('d1', 'diff'), diff: shot('d1', 'diff'), masks: [mask],
    });
    expect(html).toContain('"x":10');
    expect(html).toContain('"width":100');
    expect(html).toContain('clock');
  });
});

// ---------------------------------------------------------------------------
// Render: active snooze banner & landmarks
// ---------------------------------------------------------------------------
describe('renderMonitorDetail snooze banner & landmarks', () => {
  const now = new Date('2026-01-01T12:00:00Z');

  it('renders active snooze banner when snoozedUntil is in the future', () => {
    const html = renderMonitorDetail(makeMonitor(), [], now, {
      monitorId: 'm1',
      snoozedUntil: '2026-01-02T00:00:00Z',
    });
    expect(html).toContain('Alerts snoozed until <time datetime="2026-01-02T00:00:00Z">2 Jan 2026, 00:00 UTC</time>');
    expect(html).toContain('<label for="snooze-hours">Hours</label>');
    expect(html).toContain('Skip to main content');
    expect(html).toContain('id="main-content"');
  });

  it('omits snooze banner when snoozedUntil has expired', () => {
    const html = renderMonitorDetail(makeMonitor(), [], now, {
      monitorId: 'm1',
      snoozedUntil: '2026-01-01T10:00:00Z',
    });
    expect(html).not.toContain('Alerts snoozed until');
  });

  it('links recent activity items to run comparison when sessioned', () => {
    const run = makeRun('run-abc');
    const html = renderDashboard([], [run], now, true);
    expect(html).toContain('/dashboard/runs/run-abc');
  });
});

// ---------------------------------------------------------------------------
// Render: bulk approve UI
// ---------------------------------------------------------------------------
describe('renderScreenshotComparison sessioned', () => {
  const shots: ScreenshotRecord[] = [
    { id: 'b1', runId: 'r1', route: '/', viewport: 1440, browser: 'chromium', type: 'baseline', r2Key: 'k', createdAt: 'now' },
    { id: 'c1', runId: 'r1', route: '/', viewport: 1440, browser: 'chromium', type: 'current',  r2Key: 'k', createdAt: 'now' },
    { id: 'd1', runId: 'r1', route: '/', viewport: 1440, browser: 'chromium', type: 'diff',     r2Key: 'k', createdAt: 'now' },
    { id: 'd2', runId: 'r1', route: '/about', viewport: 1440, browser: 'chromium', type: 'diff', r2Key: 'k', createdAt: 'now' },
    { id: 'c2', runId: 'r1', route: '/about', viewport: 1440, browser: 'chromium', type: 'current', r2Key: 'k', createdAt: 'now' },
  ];

  // R-1105
  it('does not tell a person to save pictures when their role does not let them', () => {
    const pages = { sessioned: true, toSave: 'r1', notCompared: [{ route: '/b', viewport: 1440 }] };
    const picture = [{ id: 'b', runId: 'r1', route: '/b', viewport: 1440, browser: 'chromium', type: 'current' as const, r2Key: 'k', createdAt: '2026-01-01T00:00:00Z' }];
    expect(renderScreenshotComparison('r1', picture, { ...pages, mayAnswer: true })).toContain('until you save a picture of it');
    const html = renderScreenshotComparison('r1', picture, { ...pages, mayAnswer: false });
    expect(html).toContain('1 page is not compared until a reviewer saves a picture of it');
    expect(html).not.toMatch(/you save|Select the pictures/);
  });

  it('renders bulk-select form + per-group checkboxes', () => {
    const html = renderScreenshotComparison('r1', shots, { sessioned: true });
    expect(html).toContain('id="bulk-approve-form"');
    expect(html).toContain('Accept selected');
    expect(html).toContain('name="diff_ids"');
    expect(html).toContain('value="d1"');
    expect(html).toContain('value="d2"');
    expect(html).toContain('Look closer');
  });

  it('omits interactive controls when not sessioned', () => {
    const html = renderScreenshotComparison('r1', shots);
    expect(html).not.toContain('id="bulk-approve-form"');
    expect(html).not.toContain('name="diff_ids"');
  });

  it('shows decision labels for prior bulk actions', () => {
    const html = renderScreenshotComparison('r1', shots, {
      sessioned: true,
      decisions: [
        { id: 'dec1', screenshotId: 'd1', runId: 'r1', userId: 'u1', decision: 'accepted', createdAt: 'now' },
      ],
    });
    expect(html).toContain('group-decision accepted');
  });

  it('links to attachments page when attachments exist', () => {
    const att: RunAttachment = { id: 'a1', runId: 'r1', kind: 'trace', name: 'trace.zip', r2Key: 'k', createdAt: 'now', sizeBytes: 1234 };
    const html = renderScreenshotComparison('r1', shots, { sessioned: true, attachments: [att] });
    expect(html).toContain('/dashboard/runs/r1/attachments');
    expect(html).toContain('1 attachment');
  });

  it('renders run metadata summary and per-group diff percentage + classification badge', () => {
    const run: Run = {
      ...makeRun('r1'),
      url: 'https://prod.example.com',
      createdAt: '2026-02-01T15:30:00Z',
      results: [
        {
          route: '/',
          viewport: 1440,
          browser: 'chromium',
          status: 'regression',
          diffPercentage: 3.456,
          classification: 'regression',
          timestamp: '2026-02-01T15:31:00Z',
        },
      ],
    };
    const html = renderScreenshotComparison('r1', shots, { sessioned: true, run });
    expect(html).toContain('https://prod.example.com');
    expect(html).toContain('2026-02-01T15:30:00Z');
    expect(html).toContain('3.46%');
    expect(html).toContain('regression');
  });
});

// ---------------------------------------------------------------------------
// Render: masks + attachments + spend chip + helpers
// ---------------------------------------------------------------------------
describe('renderMasksSettings', () => {
  it('shows empty state when no masks saved', () => {
    expect(renderMasksSettings([])).toContain('No ignored regions yet');
  });
  it('renders each mask with its rect + delete form', () => {
    const m: IgnoreMask = {
      id: 'm1', userId: 'u1', route: '/pricing', viewport: 1440,
      x: 0, y: 0, width: 100, height: 50, label: 'banner', createdAt: 'now',
    };
    const html = renderMasksSettings([m]);
    expect(html).toContain('100×50px');
    expect(html).toContain('banner');
    expect(html).toContain('/pricing');
    expect(html).toContain('/dashboard/settings/masks/m1/delete');
  });
});

describe('renderRunAttachments', () => {
  it('lists attachments with download links and human sizes', () => {
    const html = renderRunAttachments('r1', [
      { id: 'a1', runId: 'r1', kind: 'trace', name: 'trace.zip', r2Key: 'k', sizeBytes: 2048, createdAt: 'now' },
      { id: 'a2', runId: 'r1', kind: 'console-log', name: 'console.txt', r2Key: 'k', sizeBytes: 500, createdAt: 'now' },
    ]);
    expect(html).toContain('/dashboard/runs/r1/attachments/a1/download');
    expect(html).toContain('/dashboard/runs/r1/attachments/a2/download');
    expect(html).toContain('Trace');
    expect(html).toContain('Console log');
    expect(html).toContain('2.0 KB');
  });
  it('shows empty state when there are no attachments', () => {
    expect(renderRunAttachments('r1', [])).toContain('No attachments');
  });
});

describe('renderSpendChip', () => {
  it('returns empty string when there is no cap data at all', () => {
    expect(renderSpendChip(undefined)).toBe('');
  });
  it('shows an Unlimited chip when limit is null', () => {
    expect(renderSpendChip({ runs: 999, runsLimit: null, planName: 'Business' })).toContain('Unlimited');
  });
  it('uses green/yellow/red tiers based on usage ratio', () => {
    expect(renderSpendChip({ runs: 10, runsLimit: 50, planName: 'Free' })).not.toContain('warn');
    expect(renderSpendChip({ runs: 41, runsLimit: 50, planName: 'Free' })).toContain('warn');
    expect(renderSpendChip({ runs: 48, runsLimit: 50, planName: 'Free' })).toContain('crit');
  });
});

describe('formatBytes', () => {
  it('formats bytes, KB, MB, GB', () => {
    expect(formatBytes(500)).toBe('500 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
    expect(formatBytes(2 * 1024 * 1024 * 1024)).toBe('2.00 GB');
  });
});

describe('screenshotGroupKey', () => {
  it('keeps every page, width and browser apart', () => {
    const shots = ['/', '/a/b', '/a-b', '/a_b', '/a|1440'].flatMap((route) => [
      { route, viewport: 1440, browser: 'chromium' },
      { route, viewport: 375, browser: 'chromium' },
      { route, viewport: 375, browser: 'firefox' },
    ]);
    expect(new Set(shots.map(screenshotGroupKey)).size).toBe(shots.length);
    expect(screenshotGroupKey(shots[0]!)).toBe(screenshotGroupKey({ ...shots[0]! }));
  });
});

// ---------------------------------------------------------------------------
// Routes: history + diff viewer + bulk approve + masks + attachments
// ---------------------------------------------------------------------------
describe('GET /dashboard/monitors/:id/history', () => {
  beforeEach(() => resetMemoryStore());

  it('renders the history page for the owner', async () => {
    const store = getMemoryStore();
    await store.createMonitor(makeMonitor({ id: 'h1', userId: 'alice' }));
    await store.addMonitorRun({
      id: 'mr1', monitorId: 'h1', userId: 'alice', status: 'passed',
      regressionsCount: 0, attempts: 1, createdAt: '2026-01-01T10:00:00Z',
    });
    const res = await app.request('/dashboard/monitors/h1/history', { headers: await sessionHeader('alice') });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('history');
    expect(html).toContain('flake-');
  });

  it('rejects access by another user with 404', async () => {
    const store = getMemoryStore();
    await store.createMonitor(makeMonitor({ id: 'h2', userId: 'alice' }));
    const res = await app.request('/dashboard/monitors/h2/history', { headers: await sessionHeader('mallory') });
    expect(res.status).toBe(404);
  });

  it('applies status + sort query params', async () => {
    const store = getMemoryStore();
    await store.createMonitor(makeMonitor({ id: 'h3', userId: 'alice' }));
    await store.addMonitorRun({ id: 'r1', monitorId: 'h3', userId: 'alice', status: 'passed',     regressionsCount: 0, attempts: 1, createdAt: '2026-01-02T10:00:00Z', runId: 'r1' });
    await store.addMonitorRun({ id: 'r2', monitorId: 'h3', userId: 'alice', status: 'regression', regressionsCount: 1, attempts: 1, createdAt: '2026-01-01T10:00:00Z', runId: 'r2' });
    const res = await app.request('/dashboard/monitors/h3/history?status=regression', { headers: await sessionHeader('alice') });
    const html = await res.text();
    expect(html).toContain('/dashboard/runs/r2');
    expect(html).not.toContain('/dashboard/runs/r1');
  });
});

describe('GET /dashboard/runs/:runId/diffs/:diffId', () => {
  beforeEach(() => {
    resetMemoryStore();
    resetMemoryScreenshotStore();
  });

  it('renders the diff viewer for the owner', async () => {
    const store = getMemoryStore();
    await store.createRun(makeRunForUser(), 'u1');
    const baseline: ScreenshotRecord = { id: 'b1', runId: 'r1', route: '/', viewport: 1440, browser: 'chromium', type: 'baseline', r2Key: 'old', createdAt: 'now' };
    const current: ScreenshotRecord = { id: 'c1', runId: 'r1', route: '/', viewport: 1440, browser: 'chromium', type: 'current', r2Key: 'k', createdAt: 'now' };
    const diff: ScreenshotRecord = { id: 'd1', runId: 'r1', route: '/', viewport: 1440, browser: 'chromium', type: 'diff', r2Key: 'k', createdAt: 'now' };
    for (const s of [baseline, current, diff]) await store.addScreenshot(s);
    const res = await app.request('/dashboard/runs/r1/diffs/d1', { headers: await sessionHeader('u1') });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('Meant to look like this?');
    expect(html).toContain('/dashboard/screenshots/r1/b1/raw');
    expect(html).toContain('/dashboard/screenshots/r1/c1/raw');
  });

  it('returns 404 for a non-existent diff id', async () => {
    const store = getMemoryStore();
    await store.createRun(makeRunForUser(), 'u1');
    const res = await app.request('/dashboard/runs/r1/diffs/nope', { headers: await sessionHeader('u1') });
    expect(res.status).toBe(404);
  });

  it('rejects cross-user access with 404', async () => {
    const store = getMemoryStore();
    await store.createRun(makeRunForUser(), 'u1');
    await store.addScreenshot({ id: 'd1', runId: 'r1', route: '/', viewport: 1440, browser: 'chromium', type: 'diff', r2Key: 'k', createdAt: 'now' });
    const res = await app.request('/dashboard/runs/r1/diffs/d1', { headers: await sessionHeader('intruder') });
    expect(res.status).toBe(404);
  });
});

describe('POST /dashboard/runs/:runId/approve (bulk)', () => {
  beforeEach(() => resetMemoryStore());

  it('records accept decisions for the supplied diff_ids', async () => {
    const store = getMemoryStore();
    await store.createRun(makeRunForUser(), 'u1');
    await store.addScreenshot({ id: 'd1', runId: 'r1', route: '/', viewport: 1440, browser: 'chromium', type: 'diff', r2Key: 'k', createdAt: 'now' });
    await store.addScreenshot({ id: 'd2', runId: 'r1', route: '/about', viewport: 1440, browser: 'chromium', type: 'diff', r2Key: 'k', createdAt: 'now' });
    for (const route of ['/', '/about']) {
      await store.addScreenshot({ id: `current ${route}`, runId: 'r1', route, viewport: 1440, browser: 'chromium', type: 'current', r2Key: 'k', createdAt: 'now' });
    }
    const body = new URLSearchParams();
    body.append('diff_ids', 'd1');
    body.append('diff_ids', 'd2');
    const res = await app.request('/dashboard/runs/r1/approve', {
      method: 'POST',
      headers: { ...(await sessionHeader('u1')), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    expect(res.status).toBe(302);
    const decisions = await store.listScreenshotDecisions('r1');
    expect(decisions.map((d) => d.screenshotId).sort()).toEqual(['d1', 'd2']);
    expect((await store.getRun('r1'))!.baselinesApproved).toBe(true);
  });

  it('accepts JSON body and returns JSON', async () => {
    const store = getMemoryStore();
    await store.createRun(makeRunForUser(), 'u1');
    await store.addScreenshot({ id: 'd1', runId: 'r1', route: '/', viewport: 1440, browser: 'chromium', type: 'diff', r2Key: 'k', createdAt: 'now' });
    await store.addScreenshot({ id: 'c1', runId: 'r1', route: '/', viewport: 1440, browser: 'chromium', type: 'current', r2Key: 'k', createdAt: 'now' });
    const res = await app.request('/dashboard/runs/r1/approve', {
      method: 'POST',
      headers: { ...(await sessionHeader('u1')), 'Content-Type': 'application/json' },
      body: JSON.stringify({ diff_ids: ['d1', 'unknown-id'] }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { accepted: number; ids: string[] };
    expect(body.accepted).toBe(1);
    expect(body.ids).toEqual(['d1']);
  });

  it('rejects cross-user access', async () => {
    const store = getMemoryStore();
    await store.createRun(makeRunForUser(), 'u1');
    const res = await app.request('/dashboard/runs/r1/approve', {
      method: 'POST',
      headers: { ...(await sessionHeader('intruder')), 'Content-Type': 'application/json' },
      body: JSON.stringify({ diff_ids: ['d1'] }),
    });
    expect(res.status).toBe(404);
  });
});

describe('POST /dashboard/masks + GET /dashboard/settings/masks', () => {
  beforeEach(() => resetMemoryStore());

  it('creates and lists masks for the owner', async () => {
    const session = await sessionHeader('alice');
    const create = await app.request('/dashboard/masks', {
      method: 'POST',
      headers: { ...session, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        route: '/pricing', viewport: '1440', x: '10', y: '20', width: '100', height: '50',
        label: 'live clock',
      }).toString(),
    });
    expect(create.status).toBe(200);
    const created = (await create.json()) as { mask: IgnoreMask };
    expect(created.mask.label).toBe('live clock');

    const list = await app.request('/dashboard/settings/masks', { headers: session });
    expect(list.status).toBe(200);
    const html = await list.text();
    expect(html).toContain('live clock');
    expect(html).toContain('/pricing');

    const del = await app.request(`/dashboard/settings/masks/${created.mask.id}/delete`, {
      method: 'POST',
      headers: session,
    });
    expect(del.status).toBe(302);
    expect(await getMemoryStore().listMasks('alice')).toHaveLength(0);
  });

  it('rejects unauthenticated mask creation', async () => {
    const res = await app.request('/dashboard/masks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ route: '/', viewport: '1440', x: '0', y: '0', width: '10', height: '10' }).toString(),
    });
    expect(res.status).toBe(401);
  });
});

describe('attachments upload + download', () => {
  beforeEach(() => {
    resetMemoryStore();
    resetMemoryScreenshotStore();
  });

  it('round-trips an attachment for the owner', async () => {
    const store = getMemoryStore();
    await store.createRun(makeRunForUser(), 'u1');
    const session = await sessionHeader('u1');

    const form = new FormData();
    form.set('kind', 'trace');
    form.set('name', 'trace.zip');
    form.set('file', new Blob([new Uint8Array([1, 2, 3, 4, 5])], { type: 'application/zip' }), 'trace.zip');
    const up = await app.request('/dashboard/runs/r1/attachments', {
      method: 'POST', headers: session, body: form,
    });
    expect(up.status).toBe(200);
    const created = (await up.json()) as { attachment: RunAttachment };
    expect(created.attachment.kind).toBe('trace');
    expect(created.attachment.sizeBytes).toBe(5);

    // R2 actually got the bytes.
    expect(getMemoryScreenshotStore().size()).toBe(1);

    // Index page lists it.
    const list = await app.request('/dashboard/runs/r1/attachments', { headers: session });
    const html = await list.text();
    expect(html).toContain('trace.zip');

    // Download streams the same bytes back.
    const dl = await app.request(`/dashboard/runs/r1/attachments/${created.attachment.id}/download`, { headers: session });
    expect(dl.status).toBe(200);
    expect(dl.headers.get('Content-Type')).toContain('zip');
    expect(new Uint8Array(await dl.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4, 5]));
  });

  it.each([
    ['отчёт (1).txt', 'attachment; filename="_____ (1).txt"; filename*=UTF-8\'\'%D0%BE%D1%82%D1%87%D1%91%D1%82%20%281%29.txt'],
    [`${'😀'.repeat(201)}.txt`, `attachment; filename="${'_'.repeat(200)}"; filename*=UTF-8''${encodeURIComponent('😀').repeat(200)}`],
    ['a"b.txt', 'attachment; filename="a_b.txt"'],
  ])('downloads a file named %s', async (name, disposition) => {
    const store = getMemoryStore();
    await store.createRun(makeRunForUser(), 'u1');
    await getMemoryScreenshotStore().put('k', new Uint8Array([1]));
    await store.addAttachment({ id: 'a', runId: 'r1', kind: 'other', name, r2Key: 'k', sizeBytes: 1, createdAt: 'now' });
    const res = await app.request('/dashboard/runs/r1/attachments/a/download', { headers: await sessionHeader('u1') });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Disposition')).toBe(disposition);
  });

  // R-1084
  it('refuses a file that is only text', async () => {
    await getMemoryStore().createRun(makeRunForUser(), 'u1');
    const form = new FormData();
    form.set('file', 'text');
    const res = await app.request('/dashboard/runs/r1/attachments', { method: 'POST', headers: await sessionHeader('u1'), body: form });
    expect([res.status, await res.json()]).toEqual([400, { error: 'Missing file' }]);
  });

  it('rejects download by a non-owner', async () => {
    const store = getMemoryStore();
    await store.createRun(makeRunForUser(), 'u1');
    const session = await sessionHeader('u1');
    const form = new FormData();
    form.set('kind', 'console-log');
    form.set('name', 'c.log');
    form.set('file', new Blob([new Uint8Array([7, 7, 7])], { type: 'text/plain' }), 'c.log');
    const up = await app.request('/dashboard/runs/r1/attachments', { method: 'POST', headers: session, body: form });
    const created = (await up.json()) as { attachment: RunAttachment };

    const dl = await app.request(`/dashboard/runs/r1/attachments/${created.attachment.id}/download`, {
      headers: await sessionHeader('intruder'),
    });
    expect(dl.status).toBe(404);
  });
});

describe('per-diff accept/reject decision routes', () => {
  beforeEach(() => resetMemoryStore());

  it('shows the newest decision on the run page', async () => {
    const store = getMemoryStore();
    await store.createRun(makeRunForUser(), 'u1');
    await store.addScreenshot({ id: 'd1', runId: 'r1', route: '/', viewport: 1440, browser: 'chromium', type: 'diff', r2Key: 'k', createdAt: 'now' });
    const say = (decision: 'accepted' | 'rejected', createdAt: string) =>
      store.addScreenshotDecision({ id: decision, screenshotId: 'd1', runId: 'r1', userId: 'u1', decision, createdAt });
    await say('rejected', '2026-01-02T10:01:00.000Z');
    await say('accepted', '2026-01-02T10:02:00.000Z');
    const page = await (await app.request('/dashboard/runs/r1', { headers: await sessionHeader('u1') })).text();
    expect(page).toContain('<span class="group-decision accepted">accepted</span>');
    expect(page).not.toContain('<span class="group-decision rejected">');
  });

  it('records a single accept', async () => {
    const store = getMemoryStore();
    await store.createRun(makeRunForUser(), 'u1');
    await store.addScreenshot({ id: 'd1', runId: 'r1', route: '/', viewport: 1440, browser: 'chromium', type: 'diff', r2Key: 'k', createdAt: 'now' });
    await store.addScreenshot({ id: 'c1', runId: 'r1', route: '/', viewport: 1440, browser: 'chromium', type: 'current', r2Key: 'k', createdAt: 'now' });
    const res = await app.request('/dashboard/runs/r1/diffs/d1/accept', {
      method: 'POST', headers: await sessionHeader('u1'),
    });
    expect(res.status).toBe(200);
    const decisions = await store.listScreenshotDecisions('r1');
    expect(decisions).toHaveLength(1);
    expect(decisions[0].decision).toBe('accepted');
  });

  it('records a single reject', async () => {
    const store = getMemoryStore();
    await store.createRun(makeRunForUser(), 'u1');
    await store.addScreenshot({ id: 'd1', runId: 'r1', route: '/', viewport: 1440, browser: 'chromium', type: 'diff', r2Key: 'k', createdAt: 'now' });
    const res = await app.request('/dashboard/runs/r1/diffs/d1/reject', {
      method: 'POST', headers: await sessionHeader('u1'),
    });
    expect(res.status).toBe(200);
    const decisions = await store.listScreenshotDecisions('r1');
    expect(decisions[0].decision).toBe('rejected');
  });
});

describe('checks that never started', () => {
  const REASON = "Not checked: the Free plan's 5 sandbox minutes for this month are used up.";
  const runs: MonitorRun[] = [
    { id: 'mr2', monitorId: 'm1', userId: 'u1', status: 'error', regressionsCount: 0, attempts: 0, error: REASON, createdAt: '2026-01-03T10:00:00Z' },
    { id: 'mr1', monitorId: 'm1', userId: 'u1', status: 'passed', regressionsCount: 0, attempts: 1, runId: 'run1', createdAt: '2026-01-02T10:00:00Z' },
  ];

  it.each([
    ['monitor page', (list: MonitorRun[]) => renderMonitorDetail(makeMonitor(), list)],
    ['history', (list: MonitorRun[]) => renderMonitorHistory(makeMonitor(), list)],
  ])('say why on the %s, and lead to no run', (_page, render) => {
    const html = render(runs);
    expect(html).toContain('Not checked: the Free plan&#39;s 5 sandbox minutes');
    expect(html).not.toContain('/dashboard/runs/mr');
    expect(html).toContain('/dashboard/runs/run1');
  });

  it('are skipped by "See the latest run"', () => {
    expect(renderMonitorDetail(makeMonitor(), runs)).toMatch(/href="\/dashboard\/runs\/run1">See the latest run/);
    expect(renderMonitorDetail(makeMonitor(), runs.slice(0, 1))).not.toContain('See the latest run');
  });

  it('are not passed over by a button to an older run, when one began and did not finish', () => {
    const lost: MonitorRun = { ...runs[0]!, attempts: 2, error: 'The check did not finish.' };
    const html = renderMonitorDetail(makeMonitor(), [lost, runs[1]!]);
    expect(html).toMatch(/href="\/dashboard\/runs\/run1">See the last finished run/);
    expect(html).not.toContain('See the latest run');
    // One that never began changes nothing about that.
    expect(renderMonitorDetail(makeMonitor(), [runs[0]!, lost, runs[1]!])).toContain('See the last finished run');
  });
});

describe('the result of a run', () => {
  const finished = (results: Run['results']) =>
    renderScreenshotComparison('r1', [], { sessioned: true, run: { ...makeRun('r1'), results } });
  const result = (status: string) => ({ route: '/', viewport: 1440, status, diffPercentage: 4, timestamp: 'now' }) as never;

  it('is what the run found, and not that it finished', () => {
    expect(finished([result('regression')])).toContain('<dt>Run</dt><dd><span class="badge err">1 regression</span>');
    expect(finished([result('pass')])).toContain('<dt>Run</dt><dd><span class="badge ok">No regressions</span>');
  });

  it('says that pages are new, also beside others that passed or not', () => {
    const run = (...results: Run['results'] & object) => /<dt>Run<\/dt><dd>(.*?)<\/dd>/.exec(finished(results))![1]!.replace(/<[^>]*>/g, '');
    expect(run(result('pass'), result('new'))).toBe('1 new');
    expect(run(result('regression'), result('error'), result('new'), result('pass'))).toBe('1 regression 1 not compared 1 new');
  });

  it('says that a new page is not compared once somebody said no to it, on the run and in the list', () => {
    const shot = { ...(result('new') as object), route: '/later' } as never;
    const run = { ...makeRun('r1'), status: 'completed' as const, results: [result('pass'), shot] };
    const page = renderScreenshotComparison('r1', [], { sessioned: true, run, notCompared: [{ route: '/later', viewport: 1440 }] });
    expect(page).toContain('<dt>Run</dt><dd><span class="badge err">1 not compared</span></dd>');
    const list = renderDashboard([], [run], new Date(), true, {}, undefined, undefined, undefined, {}, {}, undefined, { r1: 1 });
    expect(list).toContain('<span class="badge err">1 not compared</span>');
    expect(list).not.toMatch(/No regressions|1 new/);
  });

  it('has no green sign when nothing is known about it', () => {
    expect(finished(null)).toContain('<dt>Run</dt><dd><span class="badge idle">Completed</span>');
  });
});

describe('a form that was refused', () => {
  beforeEach(() => resetMemoryStore());

  const FULL = { name: 'Shop', url: 'https://93.184.216.34', routes: '/', intervalMinutes: '60', alertThreshold: '0.05' };
  const send = async (path: string, form: Record<string, string>) => {
    const headers = await sessionHeader('u1');
    if (!(await getMemoryStore().getMonitor('m1'))) await getMemoryStore().createMonitor(makeMonitor());
    const res = await app.request(path, {
      method: 'POST',
      headers: { ...headers, Accept: 'text/html', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form).toString(),
    });
    expect(res.status).toBe(400);
    return new JSDOM(await res.text()).window.document;
  };

  it.each([
    ['/dashboard/monitors', { name: '' }, 'create-name', 'Enter a name'],
    ['/dashboard/monitors', { name: 'x'.repeat(101) }, 'create-name', '100 characters'],
    ['/dashboard/monitors', { url: '' }, 'create-url', 'Enter an address'],
    ['/dashboard/monitors', { url: 'shop' }, 'create-url', 'Enter a full address, such as https://example.com'],
    ['/dashboard/monitors', { url: 'http://shop.example' }, 'create-url', 'The address has to start with https://'],
    ['/dashboard/monitors', { url: 'https://127.0.0.1' }, 'create-url', 'private network'],
    ['/dashboard/monitors', { routes: 'pricing' }, 'create-routes', 'start with /'],
    ['/dashboard/monitors', { routes: '/v1.2, /v1_2' }, 'create-routes', 'same baseline'],
    ['/dashboard/monitors', { intervalMinutes: '3' }, 'create-interval', 'Minutes between checks'],
    ['/dashboard/monitors', { alertThreshold: '2' }, 'create-threshold', 'Alert from'],
    ['/dashboard/monitors', { email: 'nobody' }, 'create-email', 'nobody'],
    ['/dashboard/monitors', { slack: 'https://example.com/x' }, 'create-slack', 'https://hooks.slack.com/'],
    ['/dashboard/monitors/m1/alerts', { alertThreshold: '2' }, 'alert-threshold', 'Alert from'],
    ['/dashboard/monitors/m1/alerts', { email: 'nobody' }, 'alert-email', 'nobody'],
    ['/dashboard/monitors/m1/alerts', { slack: 'http://hooks.slack.com/x' }, 'alert-slack', 'https://hooks.slack.com/'],
    ['/dashboard/monitors/m1/snooze', { hours: '999' }, 'snooze-hours', 'Hours'],
  ])('%s with %o marks %s and says why in the words of the form', async (path, change, id, words) => {
    const page = await send(path, { ...FULL, ...change });
    const invalid = [...page.querySelectorAll('[aria-invalid=true]')];
    expect(invalid.map((el) => el.id)).toEqual([id]);
    const [field] = invalid;
    expect(field.hasAttribute('autofocus')).toBe(true);
    const described = (field.getAttribute('aria-describedby') ?? '').split(' ').map((ref) => page.getElementById(ref)?.textContent ?? `no #${ref}`);
    expect(described.join(' ')).toContain(words);
    expect(described.join(' ')).not.toMatch(/\burl\b|scheme|loopback|origin-bound|no #/);
    expect(page.querySelectorAll('[autofocus]')).toHaveLength(1);
    expect(page.title).toMatch(/^Error: /);
  });
});

describe('a monitor that nobody hears from', () => {
  it('says so in the list and on its page, with the way to change it', () => {
    for (const alerts of [undefined, {}, { email: [] }]) {
      const page = renderMonitorDetail(makeMonitor({ alerts }), []);
      expect(page).toMatch(/class="notice">Nobody is alerted about this monitor\. <a href="#alerts">/);
      expect(page).toContain('id="alerts"');
      expect(renderDashboard([makeMonitor({ alerts })], [], new Date(), true)).toContain('href="/dashboard/monitors/m1#alerts"');
    }
    for (const alerts of [{ email: ['a@b.test'] }, { slack: 'https://hooks.slack.com/x' }, { pagerduty: 'k' }]) {
      expect(renderMonitorDetail(makeMonitor({ alerts }), [])).not.toContain('Nobody is alerted');
      expect(renderDashboard([makeMonitor({ alerts })], [], new Date(), true)).not.toContain('Nobody is alerted');
    }
  });
});

describe('the last run in the list of monitors', () => {
  const now = new Date('2026-05-10T12:00:00Z');
  const ago = (hours: number) => new Date(now.getTime() - hours * 3_600_000).toISOString();
  const lastRun = (monitor: Partial<Monitor>, checks: number[]) => {
    const list = [makeMonitor({ lastRunAt: ago(1), lastStatus: 'error', ...monitor })];
    const outcomes = new Map([[list[0]!.id, checks.map((hours) => ({ status: 'passed' as const, attempts: 1, createdAt: ago(hours) }))]]);
    const html = renderDashboard(list, [], now, true, {}, undefined, undefined, undefined, {}, {}, undefined, {}, false, outcomes);
    return new JSDOM(html).window.document.querySelector('td[data-label="Last run"]')?.textContent?.trim();
  };

  it('is the last one that checked something, not a turn without minutes', () => {
    expect(lastRun({}, [5, 6])).toBe('5h ago');
    expect(lastRun({}, [])).toBe('never');
  });

  it('is known without the history, which the plan can have cut', () => {
    expect(lastRun({ lastStatus: 'passed' }, [])).toBe('1h ago');
  });

  it('starts anew when something else is checked', () => {
    expect(lastRun({ lastRunAt: undefined, lastStatus: undefined, changedAt: ago(2) }, [5])).toBe('never');
  });
});
