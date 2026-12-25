/**
 * Alert delivery (Task 6.2).
 *
 * Sends regression alerts to Slack (incoming webhook) and email (Resend API).
 * Both senders are best-effort: a failure is logged and returned as a result,
 * never thrown, so one failing channel never blocks the others or the cron run.
 *
 * @module alerts
 */

import { count } from '../count.js';
import type { Monitor, MonitorAlertState, MonitorStop, PagerDutyIncident, ToldRecord } from '../db/monitors.js';
import type { Store } from '../db/store.js';
import { compareDiffToThreshold } from '../threshold.js';
import {
  assertSafeSlackWebhookUrl,
  type HostResolver,
} from '../security/render-target.js';

const ALERT_FETCH_TIMEOUT_MS = 10_000;
const NO_EMAIL_KEY = 'RESEND_API_KEY not configured';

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
  /**
   * What an error alert is about, for a message that has more in it than that. A log can hold times, ids, ports
   * and paths, and with them the same problem would look like a new one at every check.
   */
  problem?: string;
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
        // The reason in brackets can differ from one check to the next while the same pages fail.
        return `error:${a.problem ?? (a.message ?? 'check-failed').replace(/( could not be compared: .*?) \(.*$/s, '$1')}`;
      }
      return `${a.route}@${a.viewport}:${alertSeverity(a.diffPercentage, a.threshold)}:${diffBucket(a.diffPercentage)}`;
    })
    .sort()
    .join('|');
}

/** Why a dispatch was (or wasn't) attempted — returned for logging/tests. */
export type AlertDispatchReason = 'sent' | 'snoozed' | 'duplicate' | 'no-channel' | 'no-alerts' | 'stopped';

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

/** What happened, in words: "2 visual regressions", "monitor check failed", or both. */
export function describeAlerts(alerts: MonitorAlert[]): string {
  const failed = alerts.filter((a) => a.kind === 'error').length;
  const regressions = alerts.length - failed;
  if (failed === 0) return count(regressions, 'visual regression');
  if (regressions === 0) return 'monitor check failed';
  return `${count(regressions, 'visual regression')}, ${count(failed, 'failed check')}`;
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
export const sendSlackAlert = (
  webhookUrl: string,
  monitor: Monitor,
  alerts: MonitorAlert[],
  fetchImpl: typeof fetch = fetch,
  opts?: { resolveHost?: HostResolver },
): Promise<AlertDeliveryResult> => postToSlack(webhookUrl, buildSlackPayload(monitor, alerts), fetchImpl, opts);

async function postToSlack(
  webhookUrl: string,
  payload: unknown,
  fetchImpl: typeof fetch,
  opts?: { resolveHost?: HostResolver },
): Promise<AlertDeliveryResult> {
  try {
    await assertSafeSlackWebhookUrl(webhookUrl, opts);
    const res = await fetchImpl(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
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

/** Closes a PagerDuty incident with the key that it was opened with. */
const endIncident = ({ routingKey, key }: PagerDutyIncident, fetchImpl: typeof fetch): Promise<AlertDeliveryResult> =>
  sendPagerDutyEvent({ routing_key: routingKey, event_action: 'resolve', dedup_key: key }, fetchImpl);

/**
 * Closes the PagerDuty incidents of a monitor that is not checked any more, but not the one that says so. Nobody would
 * close them otherwise. The next check opens one again if there still is a problem. One that cannot be closed now stays
 * on record, and the next cron tick tries again. Never throws. False when PagerDuty did not answer.
 */
export const endIncidentsWhileStopped = (store: Store, monitor: Monitor, fetchImpl: typeof fetch = fetch): Promise<boolean> =>
  closeIncidents(store, monitor, (incident) => !incident.isAboutStop, fetchImpl);

/**
 * Somebody turned a monitor on or off. If Frontguard had stopped it, the incident about that is over, and nobody has to
 * hear of it any more. Off, no other incident is left either. One that PagerDuty does not close now is closed by the next
 * check or cron tick. Never throws.
 */
export async function endAlertsAfterToggle(store: Store, monitor: Monitor, isOn: boolean, fetchImpl: typeof fetch = fetch): Promise<void> {
  await closeIncidents(store, monitor, (incident) => !isOn || !!incident.isAboutStop, fetchImpl, true);
}

/** Closes the incidents that are meant, and with `forgetsStop` nobody hears of a stop any more. */
async function closeIncidents(
  store: Store,
  monitor: Monitor,
  isMeant: (incident: PagerDutyIncident) => boolean,
  fetchImpl: typeof fetch,
  forgetsStop = false,
): Promise<boolean> {
  try {
    const state = await store.getAlertState(monitor.id);
    const incidents = (await readTold(monitor, state)).incidents.filter(isMeant);
    if (incidents.length === 0 && !(forgetsStop && state?.stop)) return true;
    const ended = new Set<string>();
    let isAnswered = true;
    const nameOf = ({ routingKey, key }: PagerDutyIncident) => `${routingKey} ${key}`;
    for (const incident of incidents) {
      const res = await endIncident(incident, fetchImpl);
      if (res.ok || isRefused(res)) ended.add(nameOf(incident));
      else {
        console.warn(`[alerts] PagerDuty resolve failed for monitor ${monitor.id} and is tried again: ${res.error}`);
        // The others would have to wait as long.
        isAnswered = false;
        break;
      }
    }
    // Read again, because a check that began before can have written meanwhile.
    const told = await readTold(monitor, await store.getAlertState(monitor.id));
    // One without an answer can be closed all the same, so the next check does not count on it.
    told.incidents = told.incidents
      .filter((incident) => !isMeant(incident) || !ended.has(nameOf(incident)))
      .map((incident) => (isMeant(incident) ? { routingKey: incident.routingKey, key: incident.key, isUnsure: true } : incident));
    await store.setAlertState({ monitorId: monitor.id, told, ...(forgetsStop ? { stop: undefined } : {}) });
    return isAnswered;
  } catch (err) {
    console.error(`[alerts] The incidents of monitor ${monitor.id} are left for the next check or cron tick`, err);
    return false;
  }
}

/** Closes the PagerDuty incidents of a monitor that is deleted. No check does it any more. Never throws. */
export async function endIncidentsOf(monitor: Monitor, state: MonitorAlertState | null, fetchImpl: typeof fetch = fetch): Promise<void> {
  for (const incident of (await readTold(monitor, state)).incidents) {
    const res = await endIncident(incident, fetchImpl);
    if (!res.ok) console.warn(`[alerts] An incident of the deleted monitor ${monitor.id} stays open: ${res.error}`);
  }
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
    return { channel: 'email', ok: false, error: NO_EMAIL_KEY };
  }
  if (recipients.length === 0) {
    return { channel: 'email', ok: false, error: 'No recipients' };
  }
  const pct = Math.round((data.used / data.limit) * 100);
  const tone = data.tier === 95 ? 'critical' : 'warning';
  const subject = `[Frontguard] ${pct}% of monthly runs used on the ${data.plan} plan`;
  const html = `<h2>${pct}% of your monthly run quota is used</h2>
<p>Your <strong>${escapeHtml(data.plan)}</strong> plan has used <strong>${data.used}</strong> of <strong>${data.limit}</strong> runs this month (${pct}%).</p>
<p>${data.tier === 95
    ? 'You are about to hit your monthly limit. Additional runs will be rejected once you reach 100%.'
    : "You're approaching your monthly limit. Consider upgrading to avoid interruption."}
</p>
<p><a href="https://frontguard.dev/pricing">Upgrade your plan →</a></p>`;
  return postEmail(env, { to: recipients, subject, html, tags: [{ name: 'kind', value: `usage-${tone}` }] }, fetchImpl);
}

/** Sends one email via the Resend API. Never throws. */
async function postEmail(
  env: AlertEnv,
  email: { to: string[]; subject: string; html: string; tags?: Array<{ name: string; value: string }> },
  fetchImpl: typeof fetch,
  /** What the email is about, when it can be sent again although it arrived. Resend sends the same one only once within 24 hours. */
  about?: string,
): Promise<AlertDeliveryResult> {
  if (!env.RESEND_API_KEY) {
    return { channel: 'email', ok: false, error: NO_EMAIL_KEY };
  }
  try {
    const body = JSON.stringify({ from: env.ALERT_FROM_EMAIL ?? 'alerts@frontguard.dev', ...email });
    // With the text, because Resend refuses the same key with another one, for example after the monitor was renamed.
    const key = about && (await pagerDutyDedupKey(about, body));
    const res = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        ...(key ? { 'Idempotency-Key': key } : {}),
      },
      body,
      signal: AbortSignal.timeout(ALERT_FETCH_TIMEOUT_MS),
    });
    return { channel: 'email', ok: res.ok, error: res.ok ? undefined : `HTTP ${res.status}` };
  } catch (err) {
    return { channel: 'email', ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Sends an email alert via the Resend API. Never throws. */
export const sendEmailAlert = (
  env: AlertEnv,
  recipients: string[],
  monitor: Monitor,
  alerts: MonitorAlert[],
  fetchImpl: typeof fetch = fetch,
  about?: string,
): Promise<AlertDeliveryResult> =>
  postEmail(
    env,
    { to: recipients, subject: `🚨 Frontguard: ${describeAlerts(alerts)} on ${monitor.name}`, html: buildEmailHtml(monitor, alerts) },
    fetchImpl,
    about,
  );

const RECOVERED = 'The last check found no problem.';

const recoverySlackPayload = (monitor: Monitor): unknown => {
  const name = escapeSlack(truncate(monitor.name, 200));
  return {
    text: `✅ Frontguard: ${name} is fine again`,
    blocks: [
      { type: 'header', text: { type: 'plain_text', text: '✅ Fine again' } },
      { type: 'section', text: { type: 'mrkdwn', text: `*Monitor:* ${name}\n*URL:* ${escapeSlack(monitor.url)}\n${RECOVERED}` } },
    ],
  };
};

const recoveryEmail = (monitor: Monitor) => ({
  subject: `✅ Frontguard: ${monitor.name} is fine again`,
  html: `<h2>✅ Frontguard — fine again</h2>
<p><strong>Monitor:</strong> ${escapeHtml(monitor.name)}<br/>
<strong>URL:</strong> ${escapeHtml(monitor.url)}</p>
<p>${RECOVERED}</p>`,
});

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
 * Sends a sample alert to every channel of a monitor. It says that it is a test, changes nothing about
 * what the channels were told, and closes the PagerDuty incident that it opens.
 */
export async function sendTestAlert(
  env: AlertEnv,
  monitor: Monitor,
  sample: MonitorAlert[],
  fetchImpl: typeof fetch = fetch,
): Promise<AlertDeliveryResult[]> {
  // With an id of its own, so that it is never the incident of a real problem.
  const test = { ...monitor, id: `${monitor.id}:test:${crypto.randomUUID()}`, name: `${monitor.name} (test alert)` };
  const deliveries = await dispatchAlerts(env, test, sample, fetchImpl);
  const routingKey = monitor.alerts?.pagerduty;
  if (routingKey) await endIncident({ routingKey, key: await pagerDutyDedupKey(test.id, alertFingerprint(sample)) }, fetchImpl);
  return deliveries;
}

/** A channel that gets messages, and the name under which it is remembered what it was told. */
interface MessageChannel {
  id: string;
  /** An address, or without one the Slack webhook. */
  email?: string;
}

/** The Slack webhook is a secret, so its name does not contain it. */
async function messageChannels({ alerts }: Monitor): Promise<MessageChannel[]> {
  const addresses = new Map((alerts?.email ?? []).map((email) => [email.toLowerCase(), email]));
  return [
    ...(alerts?.slack ? [{ id: await pagerDutyDedupKey('slack', alerts.slack) }] : []),
    ...[...addresses].map(([id, email]) => ({ id: `email:${id}`, email })),
  ];
}

/** What the channels were told. Before that was recorded for each, all were told of the last problem. */
async function readTold(monitor: Monitor, state: MonitorAlertState | null): Promise<ToldRecord> {
  if (state?.told) return structuredClone(state.told);
  if (!state?.lastFingerprint) return { channels: {}, incidents: [] };
  const key = await pagerDutyDedupKey(monitor.id, state.lastFingerprint);
  const routingKey = monitor.alerts?.pagerduty;
  return {
    channels: Object.fromEntries((await messageChannels(monitor)).map(({ id }) => [id, key])),
    incidents: routingKey ? [{ routingKey, key }] : [],
  };
}

/** The channel will not take this message later either, for example because its webhook was deleted. */
const isRefused = ({ error = '' }: AlertDeliveryResult): boolean => /^HTTP 4(?!08|29)/.test(error) || error === NO_EMAIL_KEY;

interface AlertOptions {
  resolveHost?: HostResolver;
  /**
   * The alert says that Frontguard stopped the monitor, so it is sent even while snoozed, and no later check sends it
   * again or ends it. The cron tick tries the channels that do not answer.
   */
  isAboutStop?: boolean;
}

/** How often the alert about a stop is sent to a channel that does not answer. */
const STOP_ALERT_TRIES = 8;
/** Doubles with each try, so that the last one is 21 hours after the first. */
const STOP_ALERT_PAUSE_MS = 10 * 60_000;

/**
 * Tells each channel of a monitor once of a problem, and once when it is over.
 *
 * - A channel is told when it was not told of exactly this problem: because the problem is new or
 *   changed, the channel is, or the last delivery to it failed.
 * - Without a problem, the channels that were told of one hear that it is over.
 * - While the monitor is snoozed no message is sent. What is still true then is told afterwards.
 * - PagerDuty has one incident per problem. It is closed when another replaces it, when the problem
 *   is over, also while snoozed, and when its key is taken off the monitor.
 * - That Frontguard stopped the monitor stays on record. A check that was under way then says nothing any more.
 */
async function tellChannels(
  env: AlertEnv,
  store: Store,
  monitor: Monitor,
  alerts: MonitorAlert[],
  now: Date,
  fetchImpl: typeof fetch,
  opts: AlertOptions = {},
): Promise<StatefulDispatchResult> {
  const state = await store.getAlertState(monitor.id);
  if (state?.stop && !opts.isAboutStop && !(await store.getMonitor(monitor.id))?.enabled) return { reason: 'stopped', deliveries: [] };
  /** None any more once a check goes on. */
  let stop = opts.isAboutStop ? state?.stop : undefined;
  if (opts.isAboutStop && !stop) return { reason: 'duplicate', deliveries: [] };
  const isSnoozed = !opts.isAboutStop && !!state?.snoozedUntil && new Date(state.snoozedUntil).getTime() > now.getTime();
  const isOver = alerts.length === 0;
  const fingerprint = isOver ? undefined : alertFingerprint(alerts);
  const problem = fingerprint === undefined ? undefined : await pagerDutyDedupKey(monitor.id, fingerprint);

  const told = await readTold(monitor, state);
  const channels = await messageChannels(monitor);
  const deliveries: AlertDeliveryResult[] = [];
  let lastFingerprint = isOver ? undefined : state?.lastFingerprint;
  let saved = JSON.stringify([state?.told ?? { channels: {}, incidents: [] }, state?.stop]);
  const save = async (): Promise<void> => {
    const isTold = !isOver && deliveries.some((delivery) => delivery.ok);
    if (isTold) lastFingerprint = fingerprint;
    const changed = JSON.stringify([told, stop]);
    if (changed === saved && lastFingerprint === state?.lastFingerprint) return;
    const next: MonitorAlertState = {
      monitorId: monitor.id,
      told,
      lastFingerprint,
      ...(isTold ? { lastAlertAt: now.toISOString() } : {}),
      // Left alone otherwise, because the monitor can have been stopped a moment ago.
      ...(state?.stop ? { stop } : {}),
    };
    // For a stop a second time when it fails, because what is not on record is sent again, and no check follows.
    await store.setAlertState(next).catch((err: unknown) => {
      if (!stop) throw err;
      return store.setAlertState(next);
    });
    saved = changed;
  };

  // A channel that was taken off is forgotten, so that it hears of an open problem when it comes back.
  const ids = new Set(channels.map(({ id }) => id));
  told.channels = Object.fromEntries(Object.entries(told.channels).filter(([id]) => ids.has(id)));

  const due = isSnoozed ? [] : channels.filter(({ id }) => (isOver ? told.channels[id] : told.channels[id] !== problem));
  if (stop) {
    const tries = stop.tries + 1;
    const nextTryAt = new Date(Math.max(now.getTime(), Date.now()) + STOP_ALERT_PAUSE_MS * 2 ** (tries - 1)).toISOString();
    // Before it is sent, so that it is tried again later, and not at every tick, when this Worker does not get to the end.
    stop = { ...stop, tries, nextTryAt };
    await save();
  }
  const settle = (to: MessageChannel[], delivery: AlertDeliveryResult): void => {
    deliveries.push(delivery);
    for (const { id } of to) {
      if (problem && delivery.ok) told.channels[id] = problem;
      if (!problem && (delivery.ok || isRefused(delivery))) delete told.channels[id];
    }
  };
  const slack = due.filter(({ email }) => !email);
  if (slack.length > 0) {
    const webhook = monitor.alerts!.slack!;
    settle(slack, isOver
      ? await postToSlack(webhook, recoverySlackPayload(monitor), fetchImpl, opts)
      : await sendSlackAlert(webhook, monitor, alerts, fetchImpl, opts));
  }
  const emails = due.filter(({ email }) => email);
  if (emails.length > 0) {
    const to = emails.map(({ email }) => email!);
    settle(emails, isOver
      ? await postEmail(env, { to, ...recoveryEmail(monitor) }, fetchImpl)
      : await sendEmailAlert(env, to, monitor, alerts, fetchImpl, stop && problem));
  }

  const routingKey = monitor.alerts?.pagerduty;
  const isThis = (incident: PagerDutyIncident) => incident.routingKey === routingKey && incident.key === problem;
  let isPaged = told.incidents.some((incident) => isThis(incident) && !incident.isUnsure);
  if (problem && routingKey && !isSnoozed && !isPaged) {
    // Recorded before it is opened, so that it is closed even when nothing can be saved afterwards.
    const others = told.incidents.filter((incident) => !isThis(incident));
    const opened: PagerDutyIncident = { routingKey, key: problem, ...(opts.isAboutStop ? { isAboutStop: true } : {}) };
    told.incidents = [...others, { ...opened, isUnsure: true }];
    await save();
    const delivery = await sendPagerDutyAlert(routingKey, monitor, alerts, fetchImpl);
    deliveries.push(delivery);
    isPaged = delivery.ok;
    if (delivery.ok) told.incidents = [...others, opened];
    else if (isRefused(delivery)) told.incidents = others;
  }
  const kept: PagerDutyIncident[] = [];
  for (const incident of told.incidents) {
    const isDone = isOver || incident.routingKey !== routingKey || (isPaged && !isThis(incident));
    if (!isDone) {
      kept.push(incident);
      continue;
    }
    const res = await endIncident(incident, fetchImpl);
    if (res.ok || isRefused(res)) continue;
    console.warn(`[alerts] PagerDuty resolve failed for monitor ${monitor.id} and is tried again: ${res.error}`);
    // One like any other now, also when it was about an earlier stop, so that the cron tick closes it.
    kept.push({ routingKey: incident.routingKey, key: incident.key, isUnsure: true });
  }
  told.incidents = kept;
  if (stop) {
    const isOpen = deliveries.some((delivery) => !delivery.ok && !isRefused(delivery));
    const isLast = stop.tries >= STOP_ALERT_TRIES;
    if (isOpen && isLast) console.error(`[alerts] Not every channel of monitor ${monitor.id} could be told that it was stopped`);
    if (!isOpen || isLast) stop = { ...stop, nextTryAt: undefined };
  }
  await save();

  if (isSnoozed) return { reason: 'snoozed', deliveries };
  if (deliveries.length > 0) return { reason: 'sent', deliveries };
  if (isOver) return { reason: 'no-alerts', deliveries };
  return { reason: channels.length === 0 && !routingKey ? 'no-channel' : 'duplicate', deliveries };
}

/** Tells each channel of a monitor of these alerts, unless it was told of the same ones or the monitor is snoozed. */
export async function dispatchAlertsWithState(
  env: AlertEnv,
  store: Store,
  monitor: Monitor,
  alerts: MonitorAlert[],
  now: Date = new Date(),
  fetchImpl: typeof fetch = fetch,
  opts?: AlertOptions,
): Promise<StatefulDispatchResult> {
  if (alerts.length === 0) return { reason: 'no-alerts', deliveries: [] };
  return tellChannels(env, store, monitor, alerts, now, fetchImpl, opts);
}

/** Each stop is a problem of its own, so that the channels hear of the next one as well. */
export const stopAlert = (monitor: Monitor, { reason, since }: MonitorStop): MonitorAlert => ({
  url: monitor.url,
  route: '(check failed)',
  viewport: 0,
  diffPercentage: 1,
  threshold: monitor.alertThreshold,
  kind: 'error',
  message: reason,
  problem: `${reason} ${since}`,
});

/** Tells the channels of a monitor that Frontguard stopped it, or those that did not answer before. Never throws. */
export async function tellOfStop(env: AlertEnv, store: Store, monitor: Monitor, now: Date, fetchImpl: typeof fetch = fetch): Promise<void> {
  try {
    const stop = (await store.getAlertState(monitor.id))?.stop;
    if (stop?.nextTryAt) await tellChannels(env, store, monitor, [stopAlert(monitor, stop)], now, fetchImpl, { isAboutStop: true });
  } catch (err) {
    console.error(`[alerts] The channels of monitor ${monitor.id} hear later that it was stopped`, err);
  }
}

/**
 * Once a check passes: tells the channels that heard of the problem that it is over, and closes its PagerDuty
 * incident. The same problem alerts again when it comes back.
 */
export async function clearAlertsAfterRecovery(
  env: AlertEnv,
  store: Store,
  monitor: Monitor,
  now: Date = new Date(),
  fetchImpl: typeof fetch = fetch,
  opts?: AlertOptions,
): Promise<void> {
  await tellChannels(env, store, monitor, [], now, fetchImpl, opts);
}
