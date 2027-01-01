/**
 * Alert delivery (Task 6.2).
 *
 * Sends regression alerts to Slack (incoming webhook) and email (Resend API).
 * Both senders are best-effort: a failure is logged and returned as a result,
 * never thrown, so one failing channel never blocks the others or the cron run.
 *
 * @module alerts
 */

import { breakable, cut, isolate } from '../page-text.js';
import { count } from '../count.js';
import { laterThan, type Monitor, type MonitorAlertState, type MonitorStop, type PagerDutyIncident, type ToldRecord } from '../db/monitors.js';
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
  /** The difference that the channel was told of, when this one is the same problem to it. */
  toldSize?: number;
  /** The run with the picture that the page was compared with. */
  baseline?: string;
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
 * and *does* re-alert. Then 9.9% and 10.1% in turn are still one problem, because
 * the difference that was told counts, see {@link withTold}.
 * Order-independent: alerts are sorted before joining.
 */
export function alertFingerprint(alerts: MonitorAlert[]): string {
  return alerts
    .map((a) => {
      if (a.kind === 'error') {
        // The reason in brackets can differ from one check to the next while the same pages fail.
        return `error:${a.problem ?? (a.message ?? 'check-failed').replace(/( could not be compared: .*?) \(.*$/s, '$1')}`;
      }
      const size = a.toldSize ?? a.diffPercentage;
      return `${pageOf(a)}:${alertSeverity(size, a.threshold)}:${diffBucket(size)}`;
    })
    .sort()
    .join('|');
}

/** A page and the picture that it is compared with. With another one, such as after a yes, a difference is another problem. */
const pageOf = ({ route, viewport, baseline }: MonitorAlert): string => `${route}@${viewport}${baseline ? ` ${baseline}` : ''}`;

/**
 * The alerts as somebody knows them who was told these sizes. A page with a picture that changes can differ a little more
 * and less from check to check, and would be a new problem each time that it passes a limit. So one that differs less than
 * what was told is the same problem, until it has less than half of that.
 */
function withTold(alerts: MonitorAlert[], sizes: Record<string, number> = {}): MonitorAlert[] {
  return alerts.map((alert) => {
    const size = Object.hasOwn(sizes, pageOf(alert)) ? sizes[pageOf(alert)]! : 0;
    return alert.kind !== 'error' && size > alert.diffPercentage && alert.diffPercentage >= size / 2 ? { ...alert, toldSize: size } : alert;
  });
}

const sizesOf = (alerts: MonitorAlert[]): Record<string, number> =>
  Object.fromEntries(alerts.filter(({ kind }) => kind !== 'error').map((alert) => [pageOf(alert), alert.toldSize ?? alert.diffPercentage]));

/** Why a dispatch was (or wasn't) attempted — returned for logging/tests. */
export type AlertDispatchReason = 'sent' | 'snoozed' | 'duplicate' | 'no-channel' | 'no-alerts';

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

/** What happened, in words: "2 visual regressions", "monitor check failed", or both. */
export function describeAlerts(alerts: MonitorAlert[]): string {
  const failed = alerts.filter((a) => a.kind === 'error').length;
  const regressions = alerts.length - failed;
  if (failed === 0) return count(regressions, 'visual regression');
  if (regressions === 0) return 'monitor check failed';
  return `${count(regressions, 'visual regression')}, ${count(failed, 'failed check')}`;
}

/** Where the alerts of a monitor can be looked at. */
export interface AlertLink {
  text: string;
  href: string;
}

/**
 * The run of the check, or else the monitor. The whole team of a project may see its runs, but only the owner a monitor.
 * Undefined when nobody said at which address people open the dashboard.
 */
export function linkOfAlerts({ PUBLIC_BASE_URL: base }: AlertEnv, monitor: Pick<Monitor, 'id' | 'projectId'>, alerts: MonitorAlert[], runId?: string): AlertLink | undefined {
  if (!base) return undefined;
  const open = (path: string) => `${base.replace(/\/+$/, '')}/dashboard/${path}`;
  if (runId) return { text: alerts.some((alert) => alert.kind !== 'error') ? 'Look at the changes' : 'Look at the run', href: open(`runs/${encodeURIComponent(runId)}`) };
  return { text: `Look at the monitor${monitor.projectId ? ' (only its owner can open it)' : ''}`, href: open(`monitors/${encodeURIComponent(monitor.id)}`) };
}

/** Longest name of a monitor in a message, and longest address. Both are whole in the dashboard. */
const MAX_NAME_LENGTH = 200;
const MAX_ADDRESS_LENGTH = 1024;
/** Slack refuses a message with a longer section. It counts `&amp;` as five characters. */
const MAX_SLACK_SECTION = 3000;

/** Slack reads only `&`, `<` and `>` as markup that text must escape. `max` is how much is left of it afterwards. */
function escapeSlack(text: string, max = MAX_SLACK_SECTION): string {
  const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  // Shortened before it is escaped, because half an `&amp;` would be shown as it is.
  return escaped.length > max ? escapeSlack(cut(text, Math.min(max, text.length - 1)), max) : escaped;
}

/** The part of a Slack message that says which monitor it is about. */
const slackMonitor = (monitor: Monitor, more = ''): unknown => ({
  type: 'section',
  text: { type: 'mrkdwn', text: `*Monitor:* ${slackName(monitor)}\n*URL:* ${escapeSlack(monitor.url, MAX_ADDRESS_LENGTH)}${more}` },
});
const slackName = (monitor: Monitor): string => escapeSlack(monitor.name, MAX_NAME_LENGTH);

/** As many rows as fit in one section, and how many did not. */
function slackRows(alerts: MonitorAlert[]): string {
  const { shown } = capAlerts(alerts);
  const lines = shown.map((a) => {
    if (a.kind === 'error') return `• Check failed — ${escapeSlack(cut(a.message ?? 'target unreachable or sandbox error', MAX_MESSAGE_LENGTH))}`;
    // The marks of `isolate` stand inside, because Slack reads a backtick as the start of code only after a space.
    const route = `\`${isolate(escapeSlack(cut(a.route, MAX_ROUTE_LENGTH)))}\``;
    return `• ${route} @ ${a.viewport}px — *${a.diffPercentage.toFixed(2)}%* changed (threshold ${(a.threshold * 100).toFixed(1)}%)`;
  });
  const text = () => [...lines, ...(alerts.length > lines.length ? [`…and ${alerts.length - lines.length} more`] : [])].join('\n');
  while (text().length > MAX_SLACK_SECTION) lines.pop();
  return text();
}

/**
 * Builds a Slack message payload (Block Kit) for a set of alerts.
 * Exposed for testing.
 */
export function buildSlackPayload(monitor: Monitor, alerts: MonitorAlert[], link?: AlertLink): unknown {
  const what = describeAlerts(alerts);
  return {
    text: `🚨 Frontguard: ${what} on ${slackName(monitor)}`,
    blocks: [
      {
        type: 'header',
        text: { type: 'plain_text', text: `🚨 ${what.charAt(0).toUpperCase()}${what.slice(1)}` },
      },
      slackMonitor(monitor),
      { type: 'section', text: { type: 'mrkdwn', text: slackRows(alerts) } },
      // In a link Slack also reads `|`, which stands before its text.
      ...(link ? [{ type: 'section', text: { type: 'mrkdwn', text: `<${escapeSlack(link.href).replaceAll('|', '%7C')}|${link.text}>` } }] : []),
    ],
  };
}

/** The name of a monitor in the subject of an email. Resend refuses a subject with a line break. */
const subjectName = ({ name }: Monitor): string => cut(name.replace(/[\s\p{Cc}]+/gu, ' ').trim(), MAX_NAME_LENGTH);

/** For the text of an email: a long address or route is cut, so that a phone does not have to scroll sideways. Mail programs know one or the other. */
export const BREAK_ANYWHERE = 'overflow-wrap:anywhere;word-break:break-word';
/** For the short cells next to a long route, which would be cut in its place. */
const WHOLE = 'style="white-space:nowrap"';

/**
 * Builds an HTML email body for a set of alerts. Exposed for testing.
 */
export function buildEmailHtml(monitor: Monitor, alerts: MonitorAlert[], link?: AlertLink): string {
  const errors = alerts.filter((a) => a.kind === 'error').map((a) => `\n<p>${escapeHtml(a.message ?? 'Check failed')}</p>`);
  const rows = alerts
    .filter((a) => a.kind !== 'error')
    .map((a) => `<tr><td><bdi>${breakable(escapeHtml(a.route))}</bdi></td><td ${WHOLE}>${a.viewport}px</td><td ${WHOLE}>${a.diffPercentage.toFixed(2)}%</td></tr>`);
  const table = `
<table border="1" cellpadding="6" cellspacing="0">
<thead><tr><th>Route</th><th ${WHOLE}>Viewport</th><th ${WHOLE}>Diff</th></tr></thead>
<tbody>${rows.join('')}</tbody></table>`;
  return `<div style="${BREAK_ANYWHERE}">
<h2>🚨 Frontguard — ${describeAlerts(alerts)}</h2>
<p><strong>Monitor:</strong> ${escapeHtml(monitor.name)}<br/>
<strong>URL:</strong> ${escapeHtml(cut(monitor.url, MAX_ADDRESS_LENGTH))}</p>${link ? `\n<p><a href="${escapeHtml(link.href)}">${link.text}</a></p>` : ''}${errors.join('')}${rows.length > 0 ? table : ''}
</div>`;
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
  link?: AlertLink,
): unknown {
  const { shown, more } = capAlerts(alerts);
  const errors = shown.filter((a) => a.kind === 'error');
  return {
    routing_key: routingKey,
    event_action: 'trigger',
    dedup_key: dedupKey,
    ...(link ? { links: [link] } : {}),
    payload: {
      summary: cut(`Frontguard: ${describeAlerts(alerts)} on ${monitor.name}`, 1024),
      source: cut(monitor.url, MAX_ADDRESS_LENGTH),
      severity: 'warning',
      custom_details: {
        monitor: cut(monitor.name, MAX_NAME_LENGTH),
        url: cut(monitor.url, MAX_ADDRESS_LENGTH),
        regressions: shown
          .filter((a) => a.kind !== 'error')
          .map((a) => ({
            route: cut(a.route, MAX_ADDRESS_LENGTH),
            viewport: a.viewport,
            diff_percentage: Number(a.diffPercentage.toFixed(2)),
            threshold: a.threshold,
          })),
        ...(errors.length > 0
          ? { errors: errors.map((a) => cut(a.message ?? 'check failed', 500)) }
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
  opts?: { resolveHost?: HostResolver; link?: AlertLink },
): Promise<AlertDeliveryResult> => postToSlack(webhookUrl, buildSlackPayload(monitor, alerts, opts?.link), fetchImpl, opts);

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

/** The name of a problem of a monitor. At another address it is another problem. */
const problemKey = ({ id, addressSince }: Monitor, fingerprint: string): Promise<string> =>
  pagerDutyDedupKey(addressSince ? `${id} ${addressSince}` : id, fingerprint);

/** Triggers a PagerDuty incident. Never throws. */
export async function sendPagerDutyAlert(
  routingKey: string,
  monitor: Monitor,
  alerts: MonitorAlert[],
  fetchImpl: typeof fetch = fetch,
  link?: AlertLink,
  key?: string,
): Promise<AlertDeliveryResult> {
  const dedupKey = key ?? (await problemKey(monitor, alertFingerprint(alerts)));
  return sendPagerDutyEvent(buildPagerDutyPayload(routingKey, monitor, alerts, dedupKey, link), fetchImpl);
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
  closeIncidents(store, monitor, (incident, { stop }) => !incident.isAboutStop || !stop || !!stop.isOver, fetchImpl);

/**
 * Somebody turned a monitor on or off. If Frontguard had stopped it, the incident about that is over. Off, no other
 * incident is left either. One that PagerDuty does not close now is closed by the next check or cron tick. Never throws.
 */
export async function endIncidentsAfterToggle(store: Store, monitor: Monitor, isOn: boolean, fetchImpl: typeof fetch = fetch): Promise<void> {
  await closeIncidents(store, monitor, (incident) => !isOn || !!incident.isAboutStop, fetchImpl);
}

type SaveTold = (told: Omit<MonitorAlertState, 'monitorId'>, isLast?: boolean) => Promise<void>;

/** For so long one Worker alone tells the channels of a monitor. It is less than the time between two cron ticks. */
const TELLING_MS = 5 * 60_000;

/** Does `work` while no other Worker tells the channels of the monitor. Undefined when another one does, or nothing is on record. */
async function whileTelling<T>(
  store: Store,
  monitorId: string,
  now: Date,
  fetchImpl: typeof fetch,
  work: (state: MonitorAlertState, save: SaveTold) => Promise<T>,
): Promise<T | undefined> {
  const state = await store.startTelling(monitorId, laterThan(now, 0), laterThan(now, TELLING_MS));
  if (!state) return undefined;
  let isTelling = true;
  const save: SaveTold = async (told, isLast = false) => {
    const next = { ...told, monitorId, ...(isLast ? { tellingUntil: undefined } : {}) };
    // A second time when it fails, because what is not on record is sent again.
    const isThere = await store.saveTold(next).catch(() => store.saveTold(next));
    // The monitor was deleted meanwhile, maybe with its account. Who did that cannot know of an incident that was just opened.
    if (isThere === false) for (const incident of next.told?.incidents ?? []) await endIncident(incident, fetchImpl);
    if (isLast) isTelling = false;
  };
  try {
    return await work(state, save);
  } finally {
    if (isTelling) await save({}, true).catch((err: unknown) => console.warn(`[alerts] The channels of monitor ${monitorId} hear nothing for some minutes`, err));
  }
}

/** Closes the incidents that are meant. */
async function closeIncidents(
  store: Store,
  monitor: Monitor,
  isMeantIn: (incident: PagerDutyIncident, state: MonitorAlertState) => boolean,
  fetchImpl: typeof fetch,
): Promise<boolean> {
  try {
    const isAnswered = await whileTelling(store, monitor.id, new Date(), fetchImpl, async (state, save) => {
      const told = await readTold(monitor, state);
      const isMeant = (incident: PagerDutyIncident) => isMeantIn(incident, state);
      if (!told.incidents.some(isMeant)) return true;
      const kept: PagerDutyIncident[] = [];
      let isAnswered = true;
      for (const incident of told.incidents) {
        // After one without an answer the others would have to wait as long.
        const res = isMeant(incident) && isAnswered ? await endIncident(incident, fetchImpl) : undefined;
        if (res && (res.ok || isRefused(res))) continue;
        if (res) {
          console.warn(`[alerts] PagerDuty resolve failed for monitor ${monitor.id} and is tried again: ${res.error}`);
          isAnswered = false;
        }
        // One without an answer can be closed all the same, so the next check does not count on it.
        kept.push(isMeant(incident) ? { routingKey: incident.routingKey, key: incident.key, isUnsure: true } : incident);
      }
      await save({ told: { ...told, incidents: kept } }, true);
      return isAnswered;
    });
    return isAnswered ?? true;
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
<p><a href="https://frontguard.dev/pricing">About paid plans</a></p>`;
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
  link?: AlertLink,
): Promise<AlertDeliveryResult> =>
  postEmail(
    env,
    { to: recipients, subject: `🚨 Frontguard: ${describeAlerts(alerts)} on ${subjectName(monitor)}`, html: buildEmailHtml(monitor, alerts, link) },
    fetchImpl,
    about,
  );

const RECOVERED = 'The last check found no problem.';

const recoverySlackPayload = (monitor: Monitor): unknown => {
  return {
    text: `✅ Frontguard: ${slackName(monitor)} is fine again`,
    blocks: [
      { type: 'header', text: { type: 'plain_text', text: '✅ Fine again' } },
      slackMonitor(monitor, `\n${RECOVERED}`),
    ],
  };
};

const recoveryEmail = (monitor: Monitor) => ({
  subject: `✅ Frontguard: ${subjectName(monitor)} is fine again`,
  html: `<h2>✅ Frontguard — fine again</h2>
<p style="${BREAK_ANYWHERE}"><strong>Monitor:</strong> ${escapeHtml(monitor.name)}<br/>
<strong>URL:</strong> ${escapeHtml(cut(monitor.url, MAX_ADDRESS_LENGTH))}</p>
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
  opts?: { resolveHost?: HostResolver; link?: AlertLink },
): Promise<AlertDeliveryResult[]> {
  if (alerts.length === 0) return [];
  const results: AlertDeliveryResult[] = [];
  if (monitor.alerts?.slack) {
    results.push(await sendSlackAlert(monitor.alerts.slack, monitor, alerts, fetchImpl, opts));
  }
  if (monitor.alerts?.email && monitor.alerts.email.length > 0) {
    results.push(await sendEmailAlert(env, monitor.alerts.email, monitor, alerts, fetchImpl, undefined, opts?.link));
  }
  if (monitor.alerts?.pagerduty) {
    results.push(await sendPagerDutyAlert(monitor.alerts.pagerduty, monitor, alerts, fetchImpl, opts?.link));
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
  const deliveries = await dispatchAlerts(env, test, sample, fetchImpl, { link: linkOfAlerts(env, monitor, sample) });
  const routingKey = monitor.alerts?.pagerduty;
  if (routingKey) await endIncident({ routingKey, key: await problemKey(test, alertFingerprint(sample)) }, fetchImpl);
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

/** How often news is sent to a channel that does not answer. */
const NEWS_TRIES = 8;
/** Doubles with each try, so that the last one is 21 hours after the first. */
const NEWS_PAUSE_MS = 10 * 60_000;

/**
 * Tells the channels of a monitor what they still have to hear: what the last check found, or that Frontguard stopped the
 * monitor. It is on record, see `MonitorNews`, so the cron tick tries those again that do not answer, and only those.
 *
 * - A channel is told when it was not told of exactly this problem: because the problem is new or
 *   changed, the channel is, or the last delivery to it failed.
 * - Without a problem, the channels that were told of one hear that it is over.
 * - While the monitor is snoozed no message is sent, unless Frontguard stopped it. What is still true then is told afterwards.
 * - PagerDuty has one incident per problem. It is closed when another replaces it, when the problem
 *   is over, also while snoozed, and when its key is taken off the monitor.
 * - Whether the result of a check counts, and whether it ends a stop, was decided when it was saved.
 */
export async function tellNews(
  env: AlertEnv,
  store: Store,
  monitorId: string,
  now: Date = new Date(),
  fetchImpl: typeof fetch = fetch,
  opts?: { resolveHost?: HostResolver },
): Promise<StatefulDispatchResult> {
  const result = await whileTelling(store, monitorId, now, fetchImpl, async (state, save) => {
    // Read now, because somebody can have changed its channels since the check began.
    const monitor = state.news?.nextTryAt ? await store.getMonitor(monitorId) : null;
    return monitor && tellChannels(env, monitor, state, save, now, fetchImpl, opts);
  });
  return result ?? { reason: 'duplicate', deliveries: [] };
}

async function tellChannels(
  env: AlertEnv,
  monitor: Monitor,
  state: MonitorAlertState,
  saveTold: SaveTold,
  now: Date,
  fetchImpl: typeof fetch,
  opts?: { resolveHost?: HostResolver },
): Promise<StatefulDispatchResult> {
  let news = state.news!;
  const { isAboutStop, id: about } = news;
  if (isAboutStop && !state.stop) return { reason: 'duplicate', deliveries: [] };
  const alerts = isAboutStop ? [stopAlert(monitor, state.stop!)] : news.alerts;
  const link = linkOfAlerts(env, monitor, alerts, news.runId);
  const isSnoozed = !isAboutStop && !!state.snoozedUntil && new Date(state.snoozedUntil).getTime() > now.getTime();
  const isOver = alerts.length === 0;
  const fingerprint = isOver ? undefined : alertFingerprint(alerts);

  const told = await readTold(monitor, state);
  const problems = { ...told.problems };
  /** The problem to somebody who was told of the one with this key. */
  const problemAfter = async (before?: string): Promise<{ key?: string; alerts: MonitorAlert[] }> => {
    if (isOver) return { alerts };
    const old = before ? problems[before] : undefined;
    const isHere = old?.addressSince === monitor.addressSince;
    const known = withTold(alerts, isHere ? old?.sizes : undefined);
    const problem = { fingerprint: alertFingerprint(known), sizes: sizesOf(known), addressSince: monitor.addressSince };
    // One from before the upgrade says nothing about the baseline.
    const isOld = before && !old && before === (await problemKey(monitor, alertFingerprint(alerts.map(({ baseline: _, ...alert }) => alert))));
    const key = before && (isOld || (old && isHere && old.fingerprint === problem.fingerprint)) ? before : await problemKey(monitor, problem.fingerprint);
    problems[key] ??= problem;
    return { key, alerts: known };
  };
  const channels = await messageChannels(monitor);
  const deliveries: AlertDeliveryResult[] = [];
  let lastFingerprint = isOver ? undefined : state.lastFingerprint;
  const save = async (isLast = false): Promise<void> => {
    const isTold = !isOver && deliveries.some((delivery) => delivery.ok);
    if (isTold) lastFingerprint = fingerprint;
    const open = new Set([...Object.values(told.channels), ...told.incidents.map(({ key }) => key)]);
    told.problems = Object.fromEntries(Object.entries(problems).filter(([key]) => open.has(key)));
    await saveTold({ told, lastFingerprint, ...(isTold ? { lastAlertAt: now.toISOString() } : {}), news }, isLast);
  };

  // A channel that was taken off is forgotten, so that it hears of an open problem when it comes back.
  const ids = new Set(channels.map(({ id }) => id));
  told.channels = Object.fromEntries(Object.entries(told.channels).filter(([id]) => ids.has(id)));

  const toTell = new Map(await Promise.all(channels.map(async ({ id }) => [id, (await problemAfter(told.channels[id])).key] as const)));

  const routingKey = monitor.alerts?.pagerduty;
  const mine = told.incidents.filter((incident) => incident.routingKey === routingKey);
  const page = await problemAfter((mine.filter(({ isUnsure }) => !isUnsure).at(-1) ?? mine.at(-1))?.key);
  const isThis = (incident: PagerDutyIncident) => incident.routingKey === routingKey && incident.key === page.key;
  let isPaged = told.incidents.some((incident) => isThis(incident) && !incident.isUnsure);
  const isDone = (incident: PagerDutyIncident) => isOver || incident.routingKey !== routingKey || (isPaged && !isThis(incident));
  const notTold = channels.filter(({ id }) => (isOver ? told.channels[id] : told.channels[id] !== toTell.get(id)));
  const opens = page.key && routingKey && !isPaged ? { routingKey, key: page.key, ...(isAboutStop ? { isAboutStop } : {}) } : undefined;
  const due = isSnoozed ? [] : notTold;
  const pages = opens && !isSnoozed;

  if (due.length > 0 || pages || told.incidents.some(isDone)) {
    const tries = news.tries + 1;
    // Before it is sent, so that it is tried again later, and not at every tick, when this Worker does not get to the end.
    news = { ...news, isHeld: undefined, tries, nextTryAt: laterThan(now, NEWS_PAUSE_MS * 2 ** (tries - 1)) };
    // On record before it is opened, so that it is closed even when nothing can be saved afterwards.
    if (pages) told.incidents = [...told.incidents.filter((incident) => !isThis(incident)), { ...opens, isUnsure: true }];
    await save();
  }

  /** Whether something did not arrive that can arrive later. */
  let isOpen = false;
  const note = (delivery: AlertDeliveryResult): AlertDeliveryResult => {
    isOpen ||= !delivery.ok && !isRefused(delivery);
    return delivery;
  };
  const settle = (to: MessageChannel[], delivery: AlertDeliveryResult): void => {
    deliveries.push(note(delivery));
    for (const { id } of to) {
      const key = toTell.get(id);
      if (key && delivery.ok) told.channels[id] = key;
      if (!key && (delivery.ok || isRefused(delivery))) delete told.channels[id];
    }
  };
  const slack = due.filter(({ email }) => !email);
  if (slack.length > 0) {
    const webhook = monitor.alerts!.slack!;
    settle(slack, isOver
      ? await postToSlack(webhook, recoverySlackPayload(monitor), fetchImpl, opts)
      : await sendSlackAlert(webhook, monitor, alerts, fetchImpl, { ...opts, link }));
  }
  const emails = due.filter(({ email }) => email);
  if (emails.length > 0) {
    const to = emails.map(({ email }) => email!);
    settle(emails, isOver
      ? await postEmail(env, { to, ...recoveryEmail(monitor) }, fetchImpl, about)
      : await sendEmailAlert(env, to, monitor, alerts, fetchImpl, about, link));
  }

  if (pages) {
    const delivery = note(await sendPagerDutyAlert(opens.routingKey, monitor, page.alerts, fetchImpl, link, opens.key));
    deliveries.push(delivery);
    isPaged = delivery.ok;
    if (delivery.ok || isRefused(delivery)) {
      told.incidents = [...told.incidents.filter((incident) => !isThis(incident)), ...(delivery.ok ? [opens] : [])];
    }
  }
  const kept: PagerDutyIncident[] = [];
  for (const incident of told.incidents) {
    if (!isDone(incident)) {
      kept.push(incident);
      continue;
    }
    const res = await endIncident(incident, fetchImpl);
    if (res.ok || isRefused(res)) continue;
    console.warn(`[alerts] PagerDuty resolve failed for monitor ${monitor.id} and is tried again: ${res.error}`);
    // The cron tick closes the incidents of a stopped monitor by itself, also after the last try.
    if (!isAboutStop) note(res);
    // One like any other now, also when it was about an earlier stop, so that the cron tick closes it.
    kept.push({ routingKey: incident.routingKey, key: incident.key, isUnsure: true });
  }
  told.incidents = kept;

  const isLastTry = news.tries >= NEWS_TRIES;
  if (isOpen && isLastTry) console.error(`[alerts] Not every channel of monitor ${monitor.id} could be told`);
  if (!isOpen && isSnoozed && (notTold.length > 0 || opens)) news = { ...news, isHeld: true, tries: 0, nextTryAt: laterThan(now, 0) };
  else if (!isOpen || isLastTry) news = { ...news, nextTryAt: undefined };
  await save(true);

  if (isSnoozed) return { reason: 'snoozed', deliveries };
  if (deliveries.length > 0) return { reason: 'sent', deliveries };
  if (isOver) return { reason: 'no-alerts', deliveries };
  return { reason: channels.length === 0 && !routingKey ? 'no-channel' : 'duplicate', deliveries };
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
