import { describe, it, expect } from 'vitest';
import {
  buildSlackPayload,
  buildEmailHtml,
  buildPagerDutyPayload,
  sendSlackAlert,
  sendEmailAlert,
  sendPagerDutyAlert,
  dispatchAlerts,
  dispatchAlertsWithState,
  alertFingerprint,
  alertSeverity,
  diffBucket,
  type MonitorAlert,
} from '../src/alerts/index.js';
import { InMemoryStore } from '../src/db/store.js';
import type { Monitor } from '../src/db/monitors.js';

const monitor: Monitor = {
  id: 'm1',
  userId: 'u1',
  name: 'Prod',
  url: 'https://example.com',
  routes: ['/'],
  viewports: [1440],
  intervalMinutes: 60,
  alertThreshold: 0.05,
  enabled: true,
  createdAt: 'now',
  alerts: { slack: 'https://hooks.slack.com/x', email: ['a@b.com'] },
};

const alerts: MonitorAlert[] = [
  { url: 'https://example.com', route: '/', viewport: 1440, diffPercentage: 12, threshold: 0.05 },
];

describe('alert payload builders', () => {
  it('builds a Slack Block Kit payload', () => {
    const p = buildSlackPayload(monitor, alerts) as { text: string; blocks: unknown[] };
    expect(p.text).toContain('1 visual regression');
    expect(p.blocks.length).toBeGreaterThanOrEqual(3);
    expect(JSON.stringify(p)).toContain('12.00%');
  });

  it('builds an HTML email with escaped content', () => {
    const html = buildEmailHtml(monitor, alerts);
    expect(html).toContain('1 visual regression');
    expect(html).toContain('<table');
    expect(html).toContain('12.00%');
  });

  it('builds a PagerDuty Events API v2 payload with a fingerprint-based dedup key', () => {
    const p = buildPagerDutyPayload('rk-123', monitor, alerts) as {
      routing_key: string;
      event_action: string;
      dedup_key: string;
      payload: { summary: string; source: string; severity: string; custom_details: unknown };
    };
    expect(p.routing_key).toBe('rk-123');
    expect(p.event_action).toBe('trigger');
    expect(p.dedup_key).toBe(`frontguard-${monitor.id}-${alertFingerprint(alerts)}`);
    expect(p.payload.summary).toContain('1 visual regression');
    expect(p.payload.source).toBe(monitor.url);
    expect(p.payload.severity).toBe('warning');
    expect(p.payload.custom_details).toEqual({
      monitor: 'Prod',
      url: 'https://example.com',
      regressions: [{ route: '/', viewport: 1440, diff_percentage: 12, threshold: 0.05 }],
    });
  });
});

describe('sendSlackAlert', () => {
  const slackUrl = 'https://hooks.slack.com/services/T00/B00/XXX';
  const publicDns = { resolveHost: async () => ['54.230.1.1'] };

  it('returns ok on 200', async () => {
    const fakeFetch = (async () => new Response('ok', { status: 200 })) as unknown as typeof fetch;
    const res = await sendSlackAlert(slackUrl, monitor, alerts, fakeFetch, publicDns);
    expect(res).toEqual({ channel: 'slack', ok: true, error: undefined });
  });
  it('reports failure on non-2xx without throwing', async () => {
    const fakeFetch = (async () => new Response('no', { status: 500 })) as unknown as typeof fetch;
    const res = await sendSlackAlert(slackUrl, monitor, alerts, fakeFetch, publicDns);
    expect(res.ok).toBe(false);
    expect(res.error).toContain('500');
  });
  it('catches network errors', async () => {
    const fakeFetch = (async () => {
      throw new Error('network down');
    }) as unknown as typeof fetch;
    const res = await sendSlackAlert(slackUrl, monitor, alerts, fakeFetch, publicDns);
    expect(res.ok).toBe(false);
    expect(res.error).toContain('network down');
  });
  it('rejects non-Slack or private/SSRF webhook URLs before calling fetch', async () => {
    let called = false;
    const fakeFetch = (async () => {
      called = true;
      return new Response('ok', { status: 200 });
    }) as unknown as typeof fetch;
    const nonSlack = await sendSlackAlert('https://169.254.169.254/latest', monitor, alerts, fakeFetch, publicDns);
    expect(nonSlack.ok).toBe(false);
    expect(called).toBe(false);

    const privateResolved = await sendSlackAlert(slackUrl, monitor, alerts, fakeFetch, {
      resolveHost: async () => ['127.0.0.1'],
    });
    expect(privateResolved.ok).toBe(false);
    expect(called).toBe(false);
  });
});

describe('sendEmailAlert', () => {
  it('fails gracefully without RESEND_API_KEY', async () => {
    const res = await sendEmailAlert({}, ['a@b.com'], monitor, alerts);
    expect(res.ok).toBe(false);
    expect(res.error).toContain('RESEND_API_KEY');
  });
  it('sends via Resend when configured', async () => {
    let captured: { url: string; auth: string } | null = null;
    const fakeFetch = (async (url: string, init: RequestInit) => {
      captured = { url, auth: (init.headers as Record<string, string>).Authorization };
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;
    const res = await sendEmailAlert(
      { RESEND_API_KEY: 'k', ALERT_FROM_EMAIL: 'x@frontguard.dev' },
      ['a@b.com'],
      monitor,
      alerts,
      fakeFetch,
    );
    expect(res.ok).toBe(true);
    expect(captured!.url).toContain('resend.com');
    expect(captured!.auth).toBe('Bearer k');
  });
});

describe('sendPagerDutyAlert', () => {
  it('posts to the Events API v2 enqueue endpoint on success', async () => {
    let capturedUrl = '';
    const fakeFetch = (async (url: string) => {
      capturedUrl = url;
      return new Response('{}', { status: 202 });
    }) as unknown as typeof fetch;
    const res = await sendPagerDutyAlert('rk-123', monitor, alerts, fakeFetch);
    expect(res).toEqual({ channel: 'pagerduty', ok: true, error: undefined });
    expect(capturedUrl).toBe('https://events.pagerduty.com/v2/enqueue');
  });
  it('reports failure on non-2xx without throwing', async () => {
    const fakeFetch = (async () => new Response('bad', { status: 400 })) as unknown as typeof fetch;
    const res = await sendPagerDutyAlert('rk', monitor, alerts, fakeFetch);
    expect(res.ok).toBe(false);
    expect(res.error).toContain('400');
  });
  it('catches network errors', async () => {
    const fakeFetch = (async () => {
      throw new Error('pd down');
    }) as unknown as typeof fetch;
    const res = await sendPagerDutyAlert('rk', monitor, alerts, fakeFetch);
    expect(res.ok).toBe(false);
    expect(res.error).toContain('pd down');
  });
});

describe('dispatchAlerts', () => {
  it('dispatches to both configured channels', async () => {
    const fakeFetch = (async () => new Response('{}', { status: 200 })) as unknown as typeof fetch;
    const results = await dispatchAlerts({ RESEND_API_KEY: 'k' }, monitor, alerts, fakeFetch);
    expect(results.map((r) => r.channel).sort()).toEqual(['email', 'slack']);
    expect(results.every((r) => r.ok)).toBe(true);
  });

  it('routes to PagerDuty when a routing key is configured', async () => {
    const fakeFetch = (async () => new Response('{}', { status: 202 })) as unknown as typeof fetch;
    const pdMonitor = { ...monitor, alerts: { pagerduty: 'rk-123' } };
    const results = await dispatchAlerts({}, pdMonitor, alerts, fakeFetch);
    expect(results.map((r) => r.channel)).toEqual(['pagerduty']);
    expect(results[0].ok).toBe(true);
  });

  it('returns empty for no alerts', async () => {
    expect(await dispatchAlerts({}, monitor, [])).toEqual([]);
  });

  it('skips unconfigured channels', async () => {
    const fakeFetch = (async () => new Response('{}', { status: 200 })) as unknown as typeof fetch;
    const slackOnly = { ...monitor, alerts: { slack: 'https://hook' } };
    const results = await dispatchAlerts({}, slackOnly, alerts, fakeFetch);
    expect(results.map((r) => r.channel)).toEqual(['slack']);
  });
});

describe('alertSeverity', () => {
  it('tiers by ratio of diff to threshold', () => {
    expect(alertSeverity(5, 0.05)).toBe('low'); // 1x
    expect(alertSeverity(12, 0.05)).toBe('medium'); // 2.4x
    expect(alertSeverity(25, 0.05)).toBe('high'); // 5x
  });
  it('handles zero threshold without dividing by zero', () => {
    expect(alertSeverity(50, 0)).toBe('high');
    expect(alertSeverity(5, 0)).toBe('medium');
    expect(alertSeverity(0.1, 0)).toBe('low');
  });
});

describe('diffBucket', () => {
  it('bins diff percentages coarsely so tiny noise dedups', () => {
    expect(diffBucket(0)).toBe(0);
    expect(diffBucket(0.5)).toBe(1);
    expect(diffBucket(3)).toBe(2);
    expect(diffBucket(8)).toBe(3);
    expect(diffBucket(15)).toBe(4);
    expect(diffBucket(50)).toBe(5);
  });
});

describe('alertFingerprint', () => {
  it('is order-independent', () => {
    const a: MonitorAlert[] = [
      { url: 'u', route: '/a', viewport: 1440, diffPercentage: 20, threshold: 0.05 },
      { url: 'u', route: '/b', viewport: 375, diffPercentage: 30, threshold: 0.05 },
    ];
    const b: MonitorAlert[] = [
      { url: 'u', route: '/b', viewport: 375, diffPercentage: 30, threshold: 0.05 },
      { url: 'u', route: '/a', viewport: 1440, diffPercentage: 20, threshold: 0.05 },
    ];
    expect(alertFingerprint(a)).toBe(alertFingerprint(b));
  });

  it('dedups within the same severity + bucket band (small fluctuations)', () => {
    // Both 6.1% and 6.4% land in bucket 3 (5–10%) with same severity tier.
    const a: MonitorAlert[] = [
      { url: 'u', route: '/a', viewport: 1440, diffPercentage: 6.1, threshold: 0.05 },
    ];
    const b: MonitorAlert[] = [
      { url: 'u', route: '/a', viewport: 1440, diffPercentage: 6.4, threshold: 0.05 },
    ];
    expect(alertFingerprint(a)).toBe(alertFingerprint(b));
  });

  it('changes when severity escalates (P2-4: escalating regressions re-alert)', () => {
    // Same routes, but 6% → 30% pushes from medium to high + crosses buckets.
    const low: MonitorAlert[] = [
      { url: 'u', route: '/a', viewport: 1440, diffPercentage: 6, threshold: 0.05 },
    ];
    const high: MonitorAlert[] = [
      { url: 'u', route: '/a', viewport: 1440, diffPercentage: 30, threshold: 0.05 },
    ];
    expect(alertFingerprint(low)).not.toBe(alertFingerprint(high));
  });

  it('differs for different route sets', () => {
    const a: MonitorAlert[] = [{ url: 'u', route: '/a', viewport: 1440, diffPercentage: 20, threshold: 0.05 }];
    const b: MonitorAlert[] = [{ url: 'u', route: '/c', viewport: 1440, diffPercentage: 20, threshold: 0.05 }];
    expect(alertFingerprint(a)).not.toBe(alertFingerprint(b));
  });
});

describe('dispatchAlertsWithState (dedup + snooze)', () => {
  const mon: Monitor = {
    id: 'm1', userId: 'u1', name: 'Prod', url: 'https://x.com',
    routes: ['/'], viewports: [1440], intervalMinutes: 60, alertThreshold: 0.05,
    alerts: { slack: 'https://hooks.slack.com/services/T000/B000/XXXX' }, enabled: true, createdAt: '2026-01-01T00:00:00Z',
  };
  const sample: MonitorAlert[] = [
    { url: 'https://x.com', route: '/', viewport: 1440, diffPercentage: 20, threshold: 0.05 },
  ];
  const okFetch = (async () => new Response('{}', { status: 200 })) as unknown as typeof fetch;
  const failFetch = (async () => new Response('err', { status: 500 })) as unknown as typeof fetch;
  const publicDns = { resolveHost: async () => ['54.230.1.1'] };

  it('sends the first time and records fingerprint', async () => {
    const store = new InMemoryStore();
    const now = new Date('2026-01-01T12:00:00Z');
    const res = await dispatchAlertsWithState({}, store, mon, sample, now, okFetch, publicDns);
    expect(res.reason).toBe('sent');
    expect(res.deliveries[0]?.ok).toBe(true);
    const state = await store.getAlertState('m1');
    expect(state?.lastFingerprint).toBe(alertFingerprint(sample));
  });

  it('does not suppress retries when all alert deliveries fail', async () => {
    const store = new InMemoryStore();
    const now = new Date('2026-01-01T12:00:00Z');
    const first = await dispatchAlertsWithState({}, store, mon, sample, now, failFetch, publicDns);
    expect(first.deliveries[0]?.ok).toBe(false);
    expect(await store.getAlertState('m1')).toBeNull();
    const retry = await dispatchAlertsWithState({}, store, mon, sample, now, okFetch, publicDns);
    expect(retry.reason).toBe('sent');
    expect(retry.deliveries[0]?.ok).toBe(true);
  });

  it('suppresses a duplicate identical regression set', async () => {
    const store = new InMemoryStore();
    const now = new Date('2026-01-01T12:00:00Z');
    await dispatchAlertsWithState({}, store, mon, sample, now, okFetch, publicDns);
    const res = await dispatchAlertsWithState({}, store, mon, sample, now, okFetch, publicDns);
    expect(res.reason).toBe('duplicate');
    expect(res.deliveries).toEqual([]);
  });

  it('re-alerts when the regression set changes', async () => {
    const store = new InMemoryStore();
    const now = new Date('2026-01-01T12:00:00Z');
    await dispatchAlertsWithState({}, store, mon, sample, now, okFetch);
    const changed: MonitorAlert[] = [
      ...sample,
      { url: 'https://x.com', route: '/pricing', viewport: 1440, diffPercentage: 30, threshold: 0.05 },
    ];
    const res = await dispatchAlertsWithState({}, store, mon, changed, now, okFetch);
    expect(res.reason).toBe('sent');
  });

  it('re-alerts on escalating severity for the same routes (P2-4)', async () => {
    const store = new InMemoryStore();
    const now = new Date('2026-01-01T12:00:00Z');
    const small: MonitorAlert[] = [
      { url: 'https://x.com', route: '/', viewport: 1440, diffPercentage: 6, threshold: 0.05 },
    ];
    const huge: MonitorAlert[] = [
      { url: 'https://x.com', route: '/', viewport: 1440, diffPercentage: 50, threshold: 0.05 },
    ];
    expect((await dispatchAlertsWithState({}, store, mon, small, now, okFetch)).reason).toBe('sent');
    // Same routes, but escalated severity — must re-alert.
    expect((await dispatchAlertsWithState({}, store, mon, huge, now, okFetch)).reason).toBe('sent');
  });

  it('suppresses while snoozed, resumes after snooze expires', async () => {
    const store = new InMemoryStore();
    await store.setAlertState({ monitorId: 'm1', snoozedUntil: '2026-01-01T18:00:00Z' });

    const during = await dispatchAlertsWithState({}, store, mon, sample, new Date('2026-01-01T12:00:00Z'), okFetch);
    expect(during.reason).toBe('snoozed');

    const after = await dispatchAlertsWithState({}, store, mon, sample, new Date('2026-01-01T19:00:00Z'), okFetch);
    expect(after.reason).toBe('sent');
  });

  it('returns no-alerts for an empty set', async () => {
    const store = new InMemoryStore();
    const res = await dispatchAlertsWithState({}, store, mon, [], new Date(), okFetch);
    expect(res.reason).toBe('no-alerts');
  });
});
