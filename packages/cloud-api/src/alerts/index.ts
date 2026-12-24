/**
 * Alert delivery (Task 6.2).
 *
 * Sends regression alerts to Slack (incoming webhook) and email (Resend API).
 * Both senders are best-effort: a failure is logged and returned as a result,
 * never thrown, so one failing channel never blocks the others or the cron run.
 *
 * @module alerts
 */

import type { Monitor } from '../db/monitors.js';
import type { Store } from '../db/store.js';
import { compareDiffToThreshold } from '../threshold.js';
import {
  assertSafeSlackWebhookUrl,
  type HostResolver,
} from '../security/render-target.js';

const ALERT_FETCH_TIMEOUT_MS = 10_000;

/** A single regression or check-failure alert from a monitor run. */
export interface MonitorAlert {
  url: string;
  route: string;
  viewport: number;
  /** Changed pixels in percentage points (0-100). */
  diffPercentage: number;
  /** Alert threshold as a ratio (0-1). */
  threshold: number;
  /** Regression (default) or a hard check failure (target down / sandbox error). */
  kind?: 'regression' | 'error';
  /** Human-readable detail for error alerts. */
  message?: string;
}

/**
 * Alert severity tiers, derived from how far diff exceeds threshold.
 * - low: < 2× threshold (minor regression)
 * - medium: 2–4× threshold
 * - high: ≥ 4× threshold (major regression)
 */
export type AlertSeverity = 'low' | 'medium' | 'high';

/** Maps (diff, threshold) to a severity tier. */
export function alertSeverity(diffPercentage: number, threshold: number): AlertSeverity {
  if (threshold <= 0) return diffPercentage >= 10 ? 'high' : diffPercentage >= 2 ? 'medium' : 'low';
  if (compareDiffToThreshold(diffPercentage, threshold * 4) >= 0) return 'high';
  if (compareDiffToThreshold(diffPercentage, threshold * 2) >= 0) return 'medium';
  return 'low';
}

/**
 * Coarse-bins a diff percentage so the fingerprint changes only when the
 * magnitude meaningfully changes (not on every tiny fluctuation). Buckets:
 * 0=0%, 1=<1%, 2=1–5%, 3=5–10%, 4=10–25%, 5=≥25%.
 */
export function diffBucket(diffPercentage: number): number {
  if (diffPercentage <= 0) return 0;
  if (diffPercentage < 1) return 1;
  if (diffPercentage < 5) return 2;
  if (diffPercentage < 10) return 3;
  if (diffPercentage < 25) return 4;
  return 5;
}

/**
 * Builds a stable fingerprint of a regression set, used to suppress duplicate
 * alerts. Includes route+viewport plus per-alert severity and a coarse
 * diff-percentage bucket (P2-4) so an escalating regression — same routes,
 * worse magnitude — re-alerts instead of being swallowed as a duplicate.
 *
 * Bucketing (not the raw percentage) means tiny fluctuations still dedup:
 * 6.1% → 6.4% stays in bucket 3, no re-alert. 6% → 12% crosses to bucket 4
 * and *does* re-alert. Order-independent: alerts are sorted before joining.
 */
export function alertFingerprint(alerts: MonitorAlert[]): string {
  return alerts
    .map((a) => {
      if (a.kind === 'error') {
        return `error:${a.message ?? 'check-failed'}`;
      }
      return `${a.route}@${a.viewport}:${alertSeverity(a.diffPercentage, a.threshold)}:${diffBucket(a.diffPercentage)}`;
    })
    .sort()
    .join('|');
}

/** Why a dispatch was (or wasn't) attempted — returned for logging/tests. */
export type AlertDispatchReason = 'sent' | 'snoozed' | 'duplicate' | 'no-alerts';

/** Result of a stateful dispatch attempt. */
export interface StatefulDispatchResult {
  reason: AlertDispatchReason;
  deliveries: AlertDeliveryResult[];
}

/** Result of attempting to deliver to one channel. */
export interface AlertDeliveryResult {
  channel: 'slack' | 'email' | 'pagerduty';
  ok: boolean;
  error?: string;
}

/** Bindings needed for alert delivery (from Worker secrets). */
export interface AlertEnv {
  /** Resend API key for email. */
  RESEND_API_KEY?: string;
  /** From address for alert emails. */
  ALERT_FROM_EMAIL?: string;
  /** Public base URL for building report links. */
  PUBLIC_BASE_URL?: string;
}

/** Rows listed in one message. Slack and PagerDuty reject payloads that are too long. */
const MAX_ALERT_LINES = 20;
/** Longest error text shown per row. */
const MAX_MESSAGE_LENGTH = 300;
/** Longest route shown per row. */
const MAX_ROUTE_LENGTH = 80;

/** The first {@link MAX_ALERT_LINES} alerts, and how many were left out. */
function capAlerts(alerts: MonitorAlert[]): { shown: MonitorAlert[]; more: number } {
  const shown = alerts.slice(0, MAX_ALERT_LINES);
  return { shown, more: alerts.length - shown.length };
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** What happened, in words: "2 visual regression(s)", "monitor check failed", or both. */
export function describeAlerts(alerts: MonitorAlert[]): string {
  const failed = alerts.filter((a) => a.kind === 'error').length;
  const regressions = alerts.length - failed;
  if (failed === 0) return `${regressions} visual regression(s)`;
  if (regressions === 0) return 'monitor check failed';
  return `${regressions} visual regression(s), ${failed} failed check(s)`;
}

/** Slack reads only `&`, `<` and `>` as markup that text must escape. */
function escapeSlack(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Builds a Slack message payload (Block Kit) for a set of alerts.
 * Exposed for testing.
 */
export function buildSlackPayload(monitor: Monitor, alerts: MonitorAlert[]): unknown {
  const { shown, more } = capAlerts(alerts);
  const lines = shown.map((a) => {
    if (a.kind === 'error') {
      const message = a.message ?? 'target unreachable or sandbox error';
      return `• Check failed — ${escapeSlack(truncate(message, MAX_MESSAGE_LENGTH))}`;
    }
    const route = escapeSlack(truncate(a.route, MAX_ROUTE_LENGTH));
    return `• \`${route}\` @ ${a.viewport}px — *${a.diffPercentage.toFixed(2)}%* changed (threshold ${(a.threshold * 100).toFixed(1)}%)`;
  });
  if (more > 0) lines.push(`…and ${more} more`);
  const what = describeAlerts(alerts);
  const name = escapeSlack(truncate(monitor.name, 200));
  return {
    text: `🚨 Frontguard: ${what} on ${name}`,
    blocks: [
      {
        type: 'header',
        text: { type: 'plain_text', text: `🚨 ${what.charAt(0).toUpperCase()}${what.slice(1)}` },
      },
      {
        type: 'section',
        text: { type: 'mrkdwn', text: `*Monitor:* ${name}\n*URL:* ${escapeSlack(monitor.url)}` },
      },
      // 20 escaped rows can still pass Slack's 3000-character limit for one section.
      { type: 'section', text: { type: 'mrkdwn', text: truncate(lines.join('\n'), 3000) } },
    ],
  };
}

/**
 * Builds an HTML email body for a set of alerts. Exposed for testing.
 */
export function buildEmailHtml(monitor: Monitor, alerts: MonitorAlert[]): string {
  const rows = alerts
    .map((a) => {
      if (a.kind === 'error') {
        return `<tr><td colspan="3">${escapeHtml(a.message ?? 'Check failed')}</td></tr>`;
      }
      return `<tr><td>${escapeHtml(a.route)}</td><td>${a.viewport}px</td><td>${a.diffPercentage.toFixed(2)}%</td></tr>`;
    })
    .join('');
  return `<h2>🚨 Frontguard — ${describeAlerts(alerts)}</h2>
<p><strong>Monitor:</strong> ${escapeHtml(monitor.name)}<br/>
<strong>URL:</strong> ${escapeHtml(monitor.url)}</p>
<table border="1" cellpadding="6" cellspacing="0">
<thead><tr><th>Route</th><th>Viewport</th><th>Diff</th></tr></thead>
<tbody>${rows}</tbody></table>`;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * PagerDuty incident key for one alert set on one monitor. Hashed because
 * PagerDuty allows 255 characters and a fingerprint grows with every route.
 */
export async function pagerDutyDedupKey(monitorId: string, fingerprint: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`${monitorId}\n${fingerprint}`),
  );
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  return `frontguard-${hex}`;
}

/**
 * Builds a PagerDuty Events API v2 trigger for a set of alerts. Exposed for
 * testing. Identical alert sets share a `dedup_key`, so PagerDuty groups them
 * into one incident; a different set opens another.
 */
export function buildPagerDutyPayload(
  routingKey: string,
  monitor: Monitor,
  alerts: MonitorAlert[],
  dedupKey: string,
): unknown {
  const { shown, more } = capAlerts(alerts);
  const errors = shown.filter((a) => a.kind === 'error');
  return {
    routing_key: routingKey,
    event_action: 'trigger',
    dedup_key: dedupKey,
    payload: {
      summary: truncate(`Frontguard: ${describeAlerts(alerts)} on ${monitor.name}`, 1024),
      source: monitor.url,
      severity: 'warning',
      custom_details: {
        monitor: monitor.name,
        url: monitor.url,
        regressions: shown
          .filter((a) => a.kind !== 'error')
          .map((a) => ({
            route: a.route,
            viewport: a.viewport,
            diff_percentage: Number(a.diffPercentage.toFixed(2)),
            threshold: a.threshold,
          })),
        ...(errors.length > 0
          ? { errors: errors.map((a) => truncate(a.message ?? 'check failed', 500)) }
          : {}),
        ...(more > 0 ? { not_shown: more } : {}),
      },
    },
  };
}

/** Posts a Slack alert via an incoming webhook. Never throws. */
export async function sendSlackAlert(
  webhookUrl: string,
  monitor: Monitor,
  alerts: MonitorAlert[],
  fetchImpl: typeof fetch = fetch,
  opts?: { resolveHost?: HostResolver },
): Promise<AlertDeliveryResult> {
  try {
    await assertSafeSlackWebhookUrl(webhookUrl, opts);
    const res = await fetchImpl(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildSlackPayload(monitor, alerts)),
      // Workers accept only "follow" and "manual". A redirect is not a delivery.
      redirect: 'manual',
      signal: AbortSignal.timeout(ALERT_FETCH_TIMEOUT_MS),
    });
    return { channel: 'slack', ok: res.ok, error: res.ok ? undefined : `HTTP ${res.status}` };
  } catch (err) {
    return { channel: 'slack', ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** POSTs one event to the PagerDuty Events API v2. Never throws. */
async function sendPagerDutyEvent(event: unknown, fetchImpl: typeof fetch): Promise<AlertDeliveryResult> {
  try {
    const res = await fetchImpl('https://events.pagerduty.com/v2/enqueue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(event),
      signal: AbortSignal.timeout(ALERT_FETCH_TIMEOUT_MS),
    });
    return { channel: 'pagerduty', ok: res.ok, error: res.ok ? undefined : `HTTP ${res.status}` };
  } catch (err) {
    return { channel: 'pagerduty', ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Triggers a PagerDuty incident. Never throws. */
export async function sendPagerDutyAlert(
  routingKey: string,
  monitor: Monitor,
  alerts: MonitorAlert[],
  fetchImpl: typeof fetch = fetch,
): Promise<AlertDeliveryResult> {
  const dedupKey = await pagerDutyDedupKey(monitor.id, alertFingerprint(alerts));
  return sendPagerDutyEvent(buildPagerDutyPayload(routingKey, monitor, alerts, dedupKey), fetchImpl);
}

/** Closes the PagerDuty incident opened for `fingerprint`, when the monitor pages at all. */
async function resolvePagerDutyIncident(
  monitor: Monitor,
  fingerprint: string,
  fetchImpl: typeof fetch,
): Promise<void> {
  const routingKey = monitor.alerts?.pagerduty;
  if (!routingKey) return;
  const res = await sendPagerDutyEvent(
    {
      routing_key: routingKey,
      event_action: 'resolve',
      dedup_key: await pagerDutyDedupKey(monitor.id, fingerprint),
    },
    fetchImpl,
  );
  if (!res.ok) console.warn(`[alerts] PagerDuty resolve failed for monitor ${monitor.id}: ${res.error}`);
}

/**
 * Sends a usage-cap warning email via Resend (Task 15.7). Triggered when a
 * user's monthly run count crosses 80% or 95% of their plan limit. Never
 * throws — failures are reported on the return value.
 *
 * The dashboard caller persists the highest tier already alerted so we never
 * re-email the same tier in the same month.
 */
export async function sendUsageWarningEmail(
  env: AlertEnv,
  recipients: string[],
  data: { plan: string; tier: 80 | 95; used: number; limit: number },
  fetchImpl: typeof fetch = fetch,
): Promise<AlertDeliveryResult> {
  if (!env.RESEND_API_KEY) {
    return { channel: 'email', ok: false, error: 'RESEND_API_KEY not configured' };
  }
  if (recipients.length === 0) {
    return { channel: 'email', ok: false, error: 'No recipients' };
  }
  const pct = Math.round((data.used / data.limit) * 100);
  const rawPublic = env.PUBLIC_BASE_URL?.replace(/\/+$/, '');
  const siteBase =
    rawPublic && !/^https:\/\/api\.frontguard\.dev$/i.test(rawPublic)
      ? rawPublic
      : 'https://frontguard.dev';
  const upgradeUrl = `${siteBase}/pricing`;
  const tone = data.tier === 95 ? 'critical' : 'warning';
  const subject = `[Frontguard] ${pct}% of monthly runs used on the ${data.plan} plan`;
  const html = `<h2>${pct}% of your monthly run quota is used</h2>
<p>Your <strong>${escapeHtml(data.plan)}</strong> plan has used <strong>${data.used}</strong> of <strong>${data.limit}</strong> runs this month (${pct}%).</p>
<p>${data.tier === 95
    ? 'You are about to hit your monthly limit. Additional runs will be rejected once you reach 100%.'
    : "You're approaching your monthly limit. Consider upgrading to avoid interruption."}
</p>
<p><a href="${escapeHtml(upgradeUrl)}">Upgrade your plan →</a></p>`;
  try {
    const res = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
      },
      body: JSON.stringify({
        from: env.ALERT_FROM_EMAIL ?? 'alerts@frontguard.dev',
        to: recipients,
        subject,
        html,
        tags: [{ name: 'kind', value: `usage-${tone}` }],
      }),
      signal: AbortSignal.timeout(ALERT_FETCH_TIMEOUT_MS),
    });
    return { channel: 'email', ok: res.ok, error: res.ok ? undefined : `HTTP ${res.status}` };
  } catch (err) {
    return { channel: 'email', ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Sends an email alert via the Resend API. Never throws. */
export async function sendEmailAlert(
  env: AlertEnv,
  recipients: string[],
  monitor: Monitor,
  alerts: MonitorAlert[],
  fetchImpl: typeof fetch = fetch,
): Promise<AlertDeliveryResult> {
  if (!env.RESEND_API_KEY) {
    return { channel: 'email', ok: false, error: 'RESEND_API_KEY not configured' };
  }
  try {
    const res = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
      },
      body: JSON.stringify({
        from: env.ALERT_FROM_EMAIL ?? 'alerts@frontguard.dev',
        to: recipients,
        subject: `🚨 Frontguard: ${describeAlerts(alerts)} on ${monitor.name}`,
        html: buildEmailHtml(monitor, alerts),
      }),
      signal: AbortSignal.timeout(ALERT_FETCH_TIMEOUT_MS),
    });
    return { channel: 'email', ok: res.ok, error: res.ok ? undefined : `HTTP ${res.status}` };
  } catch (err) {
    return { channel: 'email', ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Dispatches alerts to all channels configured on a monitor. Returns a result
 * per attempted channel.
 */
export async function dispatchAlerts(
  env: AlertEnv,
  monitor: Monitor,
  alerts: MonitorAlert[],
  fetchImpl: typeof fetch = fetch,
  opts?: { resolveHost?: HostResolver },
): Promise<AlertDeliveryResult[]> {
  if (alerts.length === 0) return [];
  const results: AlertDeliveryResult[] = [];
  if (monitor.alerts?.slack) {
    results.push(await sendSlackAlert(monitor.alerts.slack, monitor, alerts, fetchImpl, opts));
  }
  if (monitor.alerts?.email && monitor.alerts.email.length > 0) {
    results.push(await sendEmailAlert(env, monitor.alerts.email, monitor, alerts, fetchImpl));
  }
  if (monitor.alerts?.pagerduty) {
    results.push(await sendPagerDutyAlert(monitor.alerts.pagerduty, monitor, alerts, fetchImpl));
  }
  return results;
}

/**
 * Dispatches alerts with deduplication and snooze support (Task 6.2).
 *
 * - **Snooze:** if the monitor is snoozed past `now`, nothing is sent.
 * - **Dedup:** if the regression set's fingerprint matches the last alerted
 *   fingerprint, the alert is suppressed (the same regression won't alert
 *   twice). A *different* regression set always alerts.
 *
 * Alert state is read from and written back to the {@link Store}.
 */
export async function dispatchAlertsWithState(
  env: AlertEnv,
  store: Store,
  monitor: Monitor,
  alerts: MonitorAlert[],
  now: Date = new Date(),
  fetchImpl: typeof fetch = fetch,
  opts?: { resolveHost?: HostResolver },
): Promise<StatefulDispatchResult> {
  if (alerts.length === 0) return { reason: 'no-alerts', deliveries: [] };

  const state = await store.getAlertState(monitor.id);

  // Snooze check.
  if (state?.snoozedUntil && new Date(state.snoozedUntil).getTime() > now.getTime()) {
    return { reason: 'snoozed', deliveries: [] };
  }

  // Dedup check.
  const fingerprint = alertFingerprint(alerts);
  if (state?.lastFingerprint === fingerprint) {
    return { reason: 'duplicate', deliveries: [] };
  }

  const deliveries = await dispatchAlerts(env, monitor, alerts, fetchImpl, opts);

  // Only record the fingerprint when at least one channel succeeded (or no
  // channel was configured) so transient delivery outages can retry on the next tick.
  if (deliveries.length === 0 || deliveries.some((d) => d.ok)) {
    // The new incident replaces the one for the previous alert set.
    if (state?.lastFingerprint) await resolvePagerDutyIncident(monitor, state.lastFingerprint, fetchImpl);
    await store.setAlertState({
      monitorId: monitor.id,
      lastFingerprint: fingerprint,
      lastAlertAt: now.toISOString(),
      snoozedUntil: state?.snoozedUntil,
    });
  }

  return { reason: 'sent', deliveries };
}


/**
 * Forgets the last alert once a check passes, so the same problem alerts again
 * when it comes back, and closes its PagerDuty incident. A snooze is kept.
 */
export async function clearAlertsAfterRecovery(
  store: Store,
  monitor: Monitor,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const state = await store.getAlertState(monitor.id);
  if (!state?.lastFingerprint) return;
  await resolvePagerDutyIncident(monitor, state.lastFingerprint, fetchImpl);
  await store.setAlertState({ ...state, lastFingerprint: undefined });
}
