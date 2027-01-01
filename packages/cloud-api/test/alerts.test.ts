import { describe, it, expect, vi } from 'vitest';
import {
  buildSlackPayload,
  linkOfAlerts,
  buildEmailHtml,
  buildPagerDutyPayload,
  sendSlackAlert,
  sendEmailAlert,
  sendPagerDutyAlert,
  dispatchAlerts,
  tellNews,
  sendTestAlert,
  alertFingerprint,
  pagerDutyDedupKey,
  alertSeverity,
  diffBucket,
  type MonitorAlert,
} from '../src/alerts/index.js';
import { D1Store } from '../src/db/d1-store.js';
import { migrate } from '../src/db/migrate.js';
import { InMemoryStore } from '../src/db/store.js';
import { newsOfCheck, type Monitor } from '../src/db/monitors.js';
import { createSqliteD1 } from './helpers/sqlite-d1.js';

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

/** As the end of a check: what it found is saved, and then the channels are told. Without alerts all is fine. */
async function tellAfterCheck(...[env, store, of, found, now, ...rest]: [env: Parameters<typeof tellNews>[0], store: InMemoryStore, of: Monitor, found: MonitorAlert[], now: Date, fetchImpl: typeof fetch, opts?: Parameters<typeof tellNews>[5]]) {
  await store.createMonitor(of);
  await store.setAlertState({ monitorId: of.id, news: newsOfCheck(found, now) });
  return tellNews(env, store, of.id, now, ...rest);
}

const alerts: MonitorAlert[] = [
  { url: 'https://example.com', route: '/', viewport: 1440, diffPercentage: 12, threshold: 0.05 },
];

const failed: MonitorAlert[] = [{ ...alerts[0]!, kind: 'error', message: 'down <now>' }];

describe('alert payload builders', () => {
  // R-762
  it('has a table in the email only for changes, and a paragraph for what failed', () => {
    const only = buildEmailHtml(monitor, failed);
    expect(only).toContain('<p>down &lt;now&gt;</p>');
    expect(only).not.toMatch(/<table|Viewport/);
    const both = buildEmailHtml(monitor, [...alerts, ...failed]);
    expect(both).toContain('<p>down &lt;now&gt;</p>');
    expect(both.match(/<tr>/g)).toHaveLength(2);
    expect(both).not.toContain('colspan');
  });

  it('builds a Slack Block Kit payload', () => {
    const p = buildSlackPayload(monitor, alerts) as { text: string; blocks: unknown[] };
    expect(p.text).toContain('1 visual regression');
    expect(p.blocks.length).toBeGreaterThanOrEqual(3);
    expect(JSON.stringify(p)).toContain('12.00%');
  });

  // R-733: nothing in a message said where to look.
  it.each([
    ['the changes', alerts, 'r 1', 'https://app.test/dashboard/runs/r%201', 'Look at the changes'],
    ['the run when no page changed', failed, 'r1', 'https://app.test/dashboard/runs/r1', 'Look at the run'],
    ['the monitor without a run', failed, undefined, 'https://app.test/dashboard/monitors/m1', 'Look at the monitor'],
    // R-757: for the others of the team it was a page that does not exist.
    ['the monitor of a project without a run', failed, undefined, 'https://app.test/dashboard/monitors/m1', 'Look at the monitor (only its owner can open it)', 'p'],
  ] as Array<[string, MonitorAlert[], string | undefined, string, string, string?]>)('links to %s in every channel', async (_what, found, runId, href, text, projectId) => {
    const store = new InMemoryStore();
    await store.createMonitor({ ...monitor, projectId, alerts: { ...monitor.alerts, pagerduty: 'rk' } });
    await store.setAlertState({ monitorId: 'm1', news: newsOfCheck(found, new Date(0), runId) });
    const bodies: string[] = [];
    const send = async (_url: unknown, init?: RequestInit) => (bodies.push(String(init?.body)), new Response('{}'));
    await tellNews({ RESEND_API_KEY: 'k', PUBLIC_BASE_URL: 'https://app.test/' }, store, 'm1', new Date(1000), send as typeof fetch, { resolveHost: async () => ['93.184.216.34'] });
    const [slack, email, pagerduty] = bodies.map((body) => JSON.parse(body));
    expect(slack.blocks.at(-1)).toEqual({ type: 'section', text: { type: 'mrkdwn', text: `<${href}|${text}>` } });
    expect(email.html).toContain(`<a href="${href}">${text}</a>`);
    expect(pagerduty.links).toEqual([{ href, text }]);
  });

  it('has no link when nobody said where the dashboard is, and escapes the one it has', () => {
    expect(linkOfAlerts({}, monitor, alerts, 'r1')).toBeUndefined();
    expect(JSON.stringify([buildSlackPayload(monitor, alerts), buildEmailHtml(monitor, alerts), buildPagerDutyPayload('k', monitor, alerts, 'k')])).not.toMatch(/Look at|"links"/);
    const link = { text: 'Look', href: 'https://x.test/?a=1&b="|<' };
    expect(JSON.stringify(buildSlackPayload(monitor, alerts, link))).toContain('<https://x.test/?a=1&amp;b=\\"%7C&lt;|Look>');
    expect(buildEmailHtml(monitor, alerts, link)).toContain('href="https://x.test/?a=1&amp;b=&quot;|&lt;"');
  });

  it('builds an HTML email with escaped content', () => {
    const html = buildEmailHtml(monitor, alerts);
    expect(html).toContain('1 visual regression');
    expect(html).toContain('<table');
    expect(html).toContain('12.00%');
  });

  it('builds a PagerDuty Events API v2 payload with a fingerprint-based dedup key', async () => {
    const key = await pagerDutyDedupKey(monitor.id, alertFingerprint(alerts));
    const p = buildPagerDutyPayload('rk-123', monitor, alerts, key) as {
      routing_key: string;
      event_action: string;
      dedup_key: string;
      payload: { summary: string; source: string; severity: string; custom_details: unknown };
    };
    expect(p.routing_key).toBe('rk-123');
    expect(p.event_action).toBe('trigger');
    expect(p.dedup_key).toBe(key);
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

  it('stays the same while the same pages cannot be compared, whatever the reason', () => {
    const error = (message: string) =>
      alertFingerprint([{ kind: 'error', url: 'u', route: '/', viewport: 1440, diffPercentage: 0, threshold: 0.05, message }]);
    const failed = '1 of 2 screenshots could not be compared: /a';
    expect(error(`${failed} (page.goto: Timeout (30000ms) exceeded)`)).toBe(error(`${failed} (net::ERR_FAILED)`));
    expect(error(`${failed}, /b (net::ERR_FAILED)`)).not.toBe(error(`${failed} (net::ERR_FAILED)`));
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

describe('tellNews (dedup + snooze)', () => {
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
    const res = await tellAfterCheck({}, store, mon, sample, now, okFetch, publicDns);
    expect(res.reason).toBe('sent');
    expect(res.deliveries[0]?.ok).toBe(true);
    const state = await store.getAlertState('m1');
    expect(state?.lastFingerprint).toBe(alertFingerprint(sample));
  });

  it('does not suppress retries when all alert deliveries fail', async () => {
    const store = new InMemoryStore();
    const now = new Date('2026-01-01T12:00:00Z');
    const first = await tellAfterCheck({}, store, mon, sample, now, failFetch, publicDns);
    expect(first.deliveries[0]?.ok).toBe(false);
    const state = await store.getAlertState('m1');
    expect(state).toMatchObject({ told: { channels: {} }, news: { alerts: sample, tries: 1 } });
    expect(state!.lastFingerprint).toBeUndefined();
    const retry = await tellAfterCheck({}, store, mon, sample, now, okFetch, publicDns);
    expect(retry.reason).toBe('sent');
    expect(retry.deliveries[0]?.ok).toBe(true);
  });

  it('suppresses a duplicate identical regression set', async () => {
    const store = new InMemoryStore();
    const now = new Date('2026-01-01T12:00:00Z');
    await tellAfterCheck({}, store, mon, sample, now, okFetch, publicDns);
    const res = await tellAfterCheck({}, store, mon, sample, now, okFetch, publicDns);
    expect(res.reason).toBe('duplicate');
    expect(res.deliveries).toEqual([]);
  });

  it('re-alerts when the regression set changes', async () => {
    const store = new InMemoryStore();
    const now = new Date('2026-01-01T12:00:00Z');
    await tellAfterCheck({}, store, mon, sample, now, okFetch);
    const changed: MonitorAlert[] = [
      ...sample,
      { url: 'https://x.com', route: '/pricing', viewport: 1440, diffPercentage: 30, threshold: 0.05 },
    ];
    const res = await tellAfterCheck({}, store, mon, changed, now, okFetch);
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
    expect((await tellAfterCheck({}, store, mon, small, now, okFetch)).reason).toBe('sent');
    // Same routes, but escalated severity — must re-alert.
    expect((await tellAfterCheck({}, store, mon, huge, now, okFetch)).reason).toBe('sent');
  });

  it('tells once of a page whose difference moves around a limit, and again when it is much smaller', async () => {
    const store = new InMemoryStore();
    const pagerduty = vi.fn();
    const fetchImpl = (async (address: string, init: RequestInit) => {
      if (String(address).includes('pagerduty')) pagerduty(JSON.parse(String(init.body)).event_action);
      return new Response('{}');
    }) as unknown as typeof fetch;
    const reasons: string[] = [];
    const check = async (...sizes: number[]) => {
      for (const diffPercentage of sizes) {
        const alerts = [{ ...sample[0]!, diffPercentage }];
        reasons.push((await tellAfterCheck({}, store, { ...mon, alerts: { ...mon.alerts, pagerduty: 'key' } }, alerts, new Date('2026-01-01T12:00:00Z'), fetchImpl, publicDns)).reason);
      }
    };
    await check(9.9, 10.1, 9.9, 10.1, 7, 10.2);
    expect(reasons).toEqual(['sent', 'sent', 'duplicate', 'duplicate', 'duplicate', 'duplicate']);
    expect(pagerduty.mock.calls.flat()).toEqual(['trigger', 'trigger', 'resolve']);
    await check(5, 5.1, 30);
    expect(reasons.slice(6)).toEqual(['sent', 'duplicate', 'sent']);
  });

  // R-1273, R-1274, R-1275
  describe('a page that differs by another size', () => {
    const at = (hour: number) => new Date(Date.UTC(2026, 0, 1, hour));
    const setup = () => {
      const store = new InMemoryStore();
      const said: string[] = [];
      let down = false;
      const fetchImpl = (async (address: string, init: RequestInit) => {
        const channel = String(address).includes('pagerduty') ? `PagerDuty ${JSON.parse(String(init.body)).event_action}` : 'Slack';
        if (!down) said.push(channel);
        return new Response('{}', { status: down ? 500 : 200 });
      }) as unknown as typeof fetch;
      const monitor = { ...mon, alerts: { slack: mon.alerts!.slack!, pagerduty: 'key' } };
      const check = async (diffPercentage: number, hour: number, more: Partial<MonitorAlert> & { isDown?: boolean } = {}) => {
        const { isDown = false, ...alert } = more;
        down = isDown;
        said.length = 0;
        await tellAfterCheck({}, store, monitor, [{ ...sample[0]!, diffPercentage, ...alert }], at(hour), fetchImpl, publicDns);
        return [...said];
      };
      return { store, check };
    };
    const SAID = ['Slack', 'PagerDuty trigger', 'PagerDuty resolve'];

    it('is another problem once it is compared with another baseline', async () => {
      const { check } = setup();
      expect(await check(30, 1, { baseline: 'run_1' })).toEqual(SAID.slice(0, 2));
      expect(await check(30, 2, { baseline: 'run_1' })).toEqual([]);
      expect(await check(16, 3, { baseline: 'run_2' })).toEqual(SAID);
      expect(await check(16, 4, { baseline: 'run_2' })).toEqual([]);
      expect(await check(17, 5, { baseline: 'run_3' })).toEqual(SAID);
    });

    it('is measured by what was told, not by what nobody heard of', async () => {
      const { store, check } = setup();
      await check(6, 1);
      await store.setAlertState({ monitorId: 'm1', snoozedUntil: at(3).toISOString() });
      expect(await check(30, 2)).toEqual([]);
      expect(await check(16, 4)).toEqual(SAID);
      expect(await check(30, 5)).toEqual(SAID);
    });

    it('is not told again when nothing else was heard of meanwhile', async () => {
      const { store, check } = setup();
      await check(9.9, 1);
      await store.setAlertState({ monitorId: 'm1', snoozedUntil: at(3).toISOString() });
      await check(10.1, 2);
      expect(await check(9.9, 4)).toEqual([]);
      await check(12, 5, { isDown: true });
      // It may have been opened all the same.
      expect(await check(9.8, 9)).toEqual(['PagerDuty resolve']);
    });

    it('is the same problem as before the upgrade, when nothing said what it was compared with', async () => {
      const { store, check } = setup();
      await store.setAlertState({ monitorId: 'm1', lastFingerprint: alertFingerprint([{ ...sample[0]!, diffPercentage: 30 }]) });
      expect(await check(30, 1, { baseline: 'run_1' })).toEqual([]);
      expect(await check(20, 2, { baseline: 'run_1' })).toEqual([]);
      expect(await check(20, 3, { baseline: 'run_2' })).toEqual(SAID);
    });
  });

  it('suppresses while snoozed, resumes after snooze expires', async () => {
    const store = new InMemoryStore();
    await store.setAlertState({ monitorId: 'm1', snoozedUntil: '2026-01-01T18:00:00Z' });

    const during = await tellAfterCheck({}, store, mon, sample, new Date('2026-01-01T12:00:00Z'), okFetch);
    expect(during.reason).toBe('snoozed');

    const after = await tellAfterCheck({}, store, mon, sample, new Date('2026-01-01T19:00:00Z'), okFetch);
    expect(after.reason).toBe('sent');
  });

  it('returns no-alerts for an empty set', async () => {
    const store = new InMemoryStore();
    const res = await tellAfterCheck({}, store, mon, [], new Date(), okFetch);
    expect(res.reason).toBe('no-alerts');
  });
});


describe('payload limits and wording', () => {
  const many: MonitorAlert[] = Array.from({ length: 60 }, (_, i) => ({
    url: 'https://example.com', route: `/section/page-number-${i}`, viewport: 1440, diffPercentage: 12, threshold: 0.05,
  }));
  const failed: MonitorAlert[] = [
    { url: 'https://example.com', route: '(check failed)', viewport: 0, diffPercentage: 1, threshold: 0.05, kind: 'error', message: 'target down' },
  ];

  it('stays inside the PagerDuty and Slack limits for 60 routes', async () => {
    let sent: { dedup_key: string } | undefined;
    const fakeFetch = (async (_url: string, init: RequestInit) => {
      sent = JSON.parse(init.body as string);
      return new Response('{}', { status: 202 });
    }) as unknown as typeof fetch;
    await sendPagerDutyAlert('rk', monitor, many, fakeFetch);
    expect(sent!.dedup_key.length).toBeLessThanOrEqual(255);

    const slack = buildSlackPayload(monitor, many) as { blocks: Array<{ text: { text: string } }> };
    for (const block of slack.blocks) expect(block.text.text.length).toBeLessThanOrEqual(3000);
    expect(JSON.stringify(slack)).toContain('and 40 more');
  });

  // R-807: Slack refused every alert of a monitor with a long address.
  it.each([
    ['signs that are escaped', '&'],
    ['letters', 'a'],
    ['emoji', '🚨'],
    ['line breaks', 'a\nb '],
  ])('stays inside the limits of every receiver with the longest texts, of %s', async (_what, sign) => {
    const long = (length: number) => sign.repeat(length).slice(0, length);
    const biggest: Monitor = { ...monitor, name: `${long(100)} (test alert)`, url: `https://example.com/?${long(20_000)}`, alerts: { slack: 'https://hooks.slack.com/x', email: ['a@b.com'], pagerduty: 'rk' } };
    const found: MonitorAlert[] = [
      ...Array.from({ length: 5 }, () => ({ ...failed[0]!, message: long(50_000) })),
      ...Array.from({ length: 100 }, (_, i) => ({ ...alerts[0]!, route: `/${i}${long(2000)}` })),
    ];
    const sent: Array<{ to: string; body: string }> = [];
    const send = (async (url: unknown, init?: RequestInit) => (sent.push({ to: new URL(String(url)).hostname, body: String(init?.body) }), new Response('{}'))) as typeof fetch;
    const env = { RESEND_API_KEY: 'k', PUBLIC_BASE_URL: 'https://app.test' };
    const opts = { resolveHost: async () => ['93.184.216.34'] };
    const store = new InMemoryStore();
    await tellAfterCheck(env, store, biggest, found, new Date(1000), send, opts);
    await store.setAlertState({ ...(await store.getAlertState(biggest.id))!, news: newsOfCheck([], new Date(2000)) });
    await tellNews(env, store, biggest.id, new Date(3000), send, opts);

    const to = (host: string) => sent.filter((message) => message.to === host).map(({ body }) => JSON.parse(body));
    const [slack, email, pagerduty] = [to('hooks.slack.com'), to('api.resend.com'), to('events.pagerduty.com')];
    expect([slack.length, email.length, pagerduty.length]).toEqual([2, 2, 2]);
    for (const { text, blocks } of slack) {
      expect(text.length).toBeLessThanOrEqual(4000);
      expect(blocks.length).toBeLessThanOrEqual(50);
      for (const block of blocks) {
        expect(block.text.text.length).toBeLessThanOrEqual(block.type === 'header' ? 150 : 3000);
        // Nothing is cut in the middle: no `&am`, and no backtick without its other half.
        expect(block.text.text).not.toMatch(/&(?!amp;|lt;|gt;)/);
        expect(block.text.text.split('`').length % 2).toBe(1);
      }
    }
    expect(slack[0].blocks[2].text.text).toMatch(/…and \d+ more$/);
    for (const { subject } of email) {
      expect(subject.length).toBeLessThanOrEqual(300);
      expect(subject).not.toMatch(/[\r\n]/);
    }
    for (const event of pagerduty) {
      expect(event.dedup_key.length).toBeLessThanOrEqual(255);
      expect(new TextEncoder().encode(JSON.stringify(event)).length).toBeLessThan(512_000);
      expect((event.payload?.summary ?? '').length).toBeLessThanOrEqual(1024);
      expect((event.payload?.source ?? '').length).toBeLessThanOrEqual(1024);
    }
    // Half an emoji is no text.
    for (const { body } of sent) expect(body).not.toMatch(/\\ud[89a-f]/i);
  });

  it('gives different monitors and alert sets different incident keys', async () => {
    const key = await pagerDutyDedupKey('m1', 'a');
    expect(await pagerDutyDedupKey('m1', 'a')).toBe(key);
    expect(await pagerDutyDedupKey('m2', 'a')).not.toBe(key);
    expect(await pagerDutyDedupKey('m1', 'b')).not.toBe(key);
  });

  it('does not call a failed check a regression', async () => {
    const pd = buildPagerDutyPayload('rk', monitor, failed, 'k') as { payload: { summary: string } };
    expect(pd.payload.summary).toBe('Frontguard: monitor check failed on Prod');
    let subject = '';
    const fakeFetch = (async (_url: string, init: RequestInit) => {
      subject = JSON.parse(init.body as string).subject;
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;
    await sendEmailAlert({ RESEND_API_KEY: 'k' }, ['a@b.com'], monitor, failed, fakeFetch);
    expect(subject).toContain('monitor check failed');
    expect(subject).not.toContain('regression');
  });

  it('escapes Slack control characters in untrusted text', () => {
    const text = JSON.stringify(buildSlackPayload(monitor, [{ ...failed[0]!, message: '<!channel> & co' }]));
    expect(text).not.toContain('<!channel>');
  });
});

describe('Slack webhook redirects', () => {
  const slackUrl = 'https://hooks.slack.com/services/T00/B00/XXX';
  const publicDns = { resolveHost: async () => ['54.230.1.1'] };

  it('uses a redirect mode Workers support, and does not count a redirect as delivered', async () => {
    let mode: RequestRedirect | undefined;
    const fakeFetch = (async (_url: string, init: RequestInit) => {
      mode = init.redirect;
      return new Response(null, { status: 302, headers: { location: 'https://elsewhere.example' } });
    }) as unknown as typeof fetch;
    const res = await sendSlackAlert(slackUrl, monitor, alerts, fakeFetch, publicDns);
    expect(mode).toBe('manual'); // workerd throws on "error"
    expect(res).toMatchObject({ ok: false, error: 'HTTP 302' });
  });
});

describe('recovery', () => {
  const paged: Monitor = { ...monitor, alerts: { pagerduty: 'rk' } };
  const now = new Date('2026-01-01T12:00:00Z');

  function recorder() {
    const events: Array<{ event_action: string; dedup_key: string }> = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      events.push(JSON.parse(init.body as string));
      return new Response('{}', { status: 202 });
    }) as unknown as typeof fetch;
    return { events, fetchImpl };
  }

  it('alerts again when the same problem comes back, and resolves the incident', async () => {
    const store = new InMemoryStore();
    const { events, fetchImpl } = recorder();
    expect((await tellAfterCheck({}, store, paged, alerts, now, fetchImpl)).reason).toBe('sent');
    await tellAfterCheck({}, store, paged, [], now, fetchImpl);
    expect((await tellAfterCheck({}, store, paged, alerts, now, fetchImpl)).reason).toBe('sent');
    expect(events.map((e) => e.event_action)).toEqual(['trigger', 'resolve', 'trigger']);
    expect(new Set(events.map((e) => e.dedup_key)).size).toBe(1);
  });

  it('keeps a snooze and does nothing when no alert is open', async () => {
    const store = new InMemoryStore();
    const { events, fetchImpl } = recorder();
    await store.setAlertState({ monitorId: 'm1', lastFingerprint: 'x', snoozedUntil: '2026-02-01T00:00:00Z' });
    await tellAfterCheck({}, store, paged, [], now, fetchImpl);
    expect(await store.getAlertState('m1')).toMatchObject({ snoozedUntil: '2026-02-01T00:00:00Z' });
    expect((await store.getAlertState('m1'))?.lastFingerprint).toBeUndefined();
    await tellAfterCheck({}, store, paged, [], now, fetchImpl);
    expect(events).toHaveLength(1);
  });

  it('resolves the previous incident when a different alert set replaces it', async () => {
    const store = new InMemoryStore();
    const { events, fetchImpl } = recorder();
    await tellAfterCheck({}, store, paged, alerts, now, fetchImpl);
    await tellAfterCheck({}, store, paged, [{ ...alerts[0]!, route: '/other' }], now, fetchImpl);
    expect(events.map((e) => e.event_action)).toEqual(['trigger', 'trigger', 'resolve']);
    expect(events[2]!.dedup_key).toBe(events[0]!.dedup_key);
  });
});

describe('what each channel was told', () => {
  const now = new Date('2026-01-01T12:00:00Z');
  const hook = (name: string) => `https://hooks.slack.com/services/T/B/${name}`;
  const other: MonitorAlert[] = [{ ...alerts[0]!, route: '/other' }];

  /** The world outside: what arrived, in short, unless a service answers with something else than 200. */
  function outside() {
    const heard: string[] = [];
    const answers: Record<string, number> = {};
    const send = (async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      const [kind, what] = url.includes('pagerduty')
        ? ['pagerduty', `${body.routing_key} ${body.event_action} ${body.dedup_key}`]
        : url.includes('resend')
          ? ['email', `${body.to.join('+')}: ${body.subject}`]
          : ['slack', `${url.split('/').at(-1)}: ${body.text}`];
      if (answers[kind!]) return new Response('', { status: answers[kind!] });
      heard.push(what!);
      return Response.json({});
    }) as unknown as typeof fetch;
    return { heard, answers, send, taken: () => heard.splice(0) };
  }
  async function setup(channels: Monitor['alerts']) {
    const store = new InMemoryStore();
    const world = outside();
    const options = { resolveHost: async () => ['54.230.1.1'] };
    const current: Monitor = { ...monitor, alerts: channels };
    const env = { RESEND_API_KEY: 'only-for-tests' };
    return {
      store, world, current,
      bad: (what = alerts) => tellAfterCheck(env, store, current, what, now, world.send, options),
      good: () => tellAfterCheck(env, store, current, [], now, world.send, options),
    };
  }

  it('knows a check that fails as a whole by its problem, and sends all of its text', async () => {
    const { world, bad } = await setup({ slack: hook('one'), pagerduty: 'key-1' });
    const failed = (message: string, problem: string): MonitorAlert[] => [{ ...alerts[0]!, kind: 'error', message, problem }];
    await bad(failed('Installing failed: log at 10:41:07Z', 'Installing'));
    expect(JSON.stringify(buildSlackPayload(monitor, failed('Installing failed: log at 10:41:07Z', 'Installing')))).toContain('10:41:07Z');
    expect(world.taken()).toHaveLength(2);
    expect((await bad(failed('Installing failed: log at 11:41:09Z', 'Installing'))).reason).toBe('duplicate');
    expect(world.taken()).toEqual([]);
    await bad(failed('Starting failed', 'Starting'));
    expect(world.taken()).toEqual([expect.stringMatching(/^one: 🚨/), expect.stringMatching(/^key-1 trigger/), expect.stringMatching(/^key-1 resolve/)]);
  });

  it('tells a channel that comes during a problem at the next check, and the others not again', async () => {
    const { world, current, bad, good } = await setup(undefined);
    expect((await bad()).reason).toBe('no-channel');
    current.alerts = { slack: hook('one') };
    expect((await bad()).reason).toBe('sent');
    expect(world.taken()).toEqual([expect.stringMatching(/^one: 🚨/)]);
    current.alerts = { slack: hook('one'), email: ['a@b.test'] };
    await bad();
    expect(world.taken()).toEqual([expect.stringMatching(/^a@b\.test: 🚨/)]);
    current.alerts = { slack: hook('two'), email: ['A@b.test', 'c@d.test'] };
    await bad();
    expect(world.taken()).toEqual([expect.stringMatching(/^two: 🚨/), expect.stringMatching(/^c@d\.test: 🚨/)]);
    expect((await bad()).reason).toBe('duplicate');
    await good();
    await good();
    expect(world.taken()).toEqual([expect.stringMatching(/^two: ✅/), expect.stringMatching(/^A@b\.test\+c@d\.test: ✅/)]);
  });

  it('tries again only the channel that failed, for a problem and for its end', async () => {
    const { world, bad, good } = await setup({ slack: hook('one'), email: ['a@b.test'] });
    world.answers.email = 503;
    await bad();
    expect(world.taken()).toEqual([expect.stringMatching(/^one: 🚨/)]);
    delete world.answers.email;
    await bad();
    expect(world.taken()).toEqual([expect.stringMatching(/^a@b\.test: 🚨/)]);
    world.answers.slack = 503;
    await good();
    expect(world.taken()).toEqual([expect.stringMatching(/^a@b\.test: ✅/)]);
    delete world.answers.slack;
    await good();
    await good();
    expect(world.taken()).toEqual([expect.stringMatching(/^one: ✅/)]);
  });

  it('does not write for ever to a webhook that was deleted', async () => {
    const { store, world, bad, good } = await setup({ slack: hook('one') });
    await bad();
    world.answers.slack = 404;
    await good();
    expect((await store.getAlertState('m1'))!.told!.channels).toEqual({});
  });

  it('closes a PagerDuty incident with the key that opened it, also at the second try, and opens one with the new key', async () => {
    const { world, current, bad, good } = await setup({ pagerduty: 'old' });
    await bad();
    const [opened] = world.taken();
    current.alerts = { pagerduty: 'new' };
    await bad();
    const key = opened!.split(' ')[2];
    expect(world.taken()).toEqual([`new trigger ${key}`, `old resolve ${key}`]);
    current.alerts = undefined;
    world.answers.pagerduty = 503;
    await good();
    delete world.answers.pagerduty;
    await good();
    await good();
    expect(world.taken()).toEqual([`new resolve ${key}`]);
  });

  it('keeps the incident open while the next one cannot be opened', async () => {
    const { world, bad } = await setup({ pagerduty: 'key' });
    await bad();
    world.taken();
    world.answers.pagerduty = 503;
    await bad(other);
    delete world.answers.pagerduty;
    await bad(other);
    expect(world.taken().map((event) => event.split(' ')[1])).toEqual(['trigger', 'resolve']);
  });

  it('closes an incident that was opened when nothing could be saved afterwards', async () => {
    const { store, world, bad, good } = await setup({ pagerduty: 'key' });
    const save = store.saveTold.bind(store);
    let saves = 0;
    const spy = vi.spyOn(store, 'saveTold').mockImplementation(async (state) => {
      if (++saves > 1) throw new Error('D1 is down');
      return save(state);
    });
    await expect(bad()).rejects.toThrow('D1 is down');
    spy.mockRestore();
    // Another Worker takes over once that one had time enough.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 6 * 60_000 });
    await good();
    vi.useRealTimers();
    expect(world.taken().map((event) => event.split(' ')[1])).toEqual(['trigger', 'resolve']);
  });

  // R-1351
  it('closes an incident that it opened for a monitor that was deleted meanwhile', async () => {
    const { store, world, bad } = await setup({ pagerduty: 'key' });
    const save = store.saveTold.bind(store);
    let saves = 0;
    vi.spyOn(store, 'saveTold').mockImplementation(async (state) => (++saves > 1 ? false : save(state)));
    await bad();
    const events = world.taken();
    expect(events.map((event) => event.split(' ')[1])).toEqual(['trigger', 'resolve']);
    expect(events[1]!.split(' ')[2]).toBe(events[0]!.split(' ')[2]);
    vi.restoreAllMocks();
  });

  it('counts a problem from before the upgrade as told to every channel', async () => {
    const { store, world, current, bad, good } = await setup({ slack: hook('one'), pagerduty: 'key' });
    await store.setAlertState({ monitorId: 'm1', lastFingerprint: alertFingerprint(alerts) });
    expect((await bad()).reason).toBe('duplicate');
    current.alerts = { ...current.alerts, email: ['a@b.test'] };
    await bad();
    await good();
    expect(world.taken()).toEqual([
      expect.stringMatching(/^a@b\.test: 🚨/), expect.stringMatching(/^one: ✅/), expect.stringMatching(/^a@b\.test: ✅/), expect.stringMatching(/^key resolve/),
    ]);
  });

  it('says nothing while snoozed, and closes the incident all the same', async () => {
    const { store, world, bad, good } = await setup({ slack: hook('one'), pagerduty: 'key' });
    await bad();
    world.taken();
    await store.setAlertState({ monitorId: 'm1', snoozedUntil: '2026-02-01T00:00:00Z' });
    await bad(other);
    expect(world.taken()).toEqual([]);
    await good();
    expect(world.taken()).toEqual([expect.stringMatching(/^key resolve/)]);
    await store.setAlertState({ monitorId: 'm1', snoozedUntil: undefined });
    await good();
    expect(world.taken()).toEqual([expect.stringMatching(/^one: ✅/)]);
  });

  it('sends a test alert that says so, leaves no incident open and does not count as told', async () => {
    const { store, world, current, bad } = await setup({ email: ['a@b.test'], pagerduty: 'key' });
    await sendTestAlert({ RESEND_API_KEY: 'only-for-tests' }, current, alerts, world.send);
    const [mail, trigger, resolve] = world.taken();
    expect(mail).toContain('(test alert)');
    expect(resolve).toBe(trigger!.replace('trigger', 'resolve'));
    expect(await store.getAlertState('m1')).toBeNull();
    await bad();
    const real = world.taken();
    expect(real).toHaveLength(2);
    expect(real[1]).not.toBe(trigger);
  });
});

describe.each(['sqlite', 'memory'] as const)('the alert state in %s', (kind) => {
  it('keeps what a check wrote when somebody snoozes at the same moment, and the other way round', async () => {
    const { db } = createSqliteD1();
    await migrate(db);
    const store = kind === 'sqlite' ? new D1Store(db) : new InMemoryStore();
    await store.createUser({ id: 'u1', plan: 'pro', createdAt: '2026-01-01T00:00:00Z' });
    await store.createMonitor(monitor);
    const told = { channels: { 'email:a@b.test': 'k' }, incidents: [{ routingKey: 'r', key: 'k' }] };
    await store.setAlertState({ monitorId: 'm1', snoozedUntil: '2026-02-01T00:00:00Z' });
    await store.setAlertState({ monitorId: 'm1', told, lastFingerprint: 'x', lastAlertAt: '2026-01-01T00:00:00Z' });
    await store.setAlertState({ monitorId: 'm1', snoozedUntil: '2026-03-01T00:00:00Z' });
    expect(await store.getAlertState('m1')).toEqual({
      monitorId: 'm1', told, lastFingerprint: 'x', lastAlertAt: '2026-01-01T00:00:00Z', snoozedUntil: '2026-03-01T00:00:00Z',
    });
    await store.setAlertState({ monitorId: 'm1', snoozedUntil: undefined });
    expect((await store.getAlertState('m1'))!.snoozedUntil).toBeUndefined();
  });
});
