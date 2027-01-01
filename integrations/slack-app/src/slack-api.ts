/**
 * Slack Web API helpers — posting visual-regression results into a channel.
 *
 * @module slack-api
 */

import { onlyInPart, verdictTitle } from '@frontguard/cloud-api/outcome';

const SLACK_API_TIMEOUT_MS = 10_000;
/** Slack allows 3000 characters in a section. */
const MAX_SECTION = 2900;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]+/g;

/** Summary of a Frontguard run, for rendering into Slack. */
export interface RunSummary {
  url: string;
  /** The verdict in a few words, from the Cloud API. */
  title?: string;
  total: number;
  regressions: number;
  warnings: number;
  /** Pages that could not be compared. */
  errors?: number;
  /** The first of them, each with the reason. */
  failed?: string[];
  /** Pages without a baseline. */
  added?: number;
  /** Pages of which the screenshots show only a part. */
  partlyChecked?: number;
  /** Nothing could be compared, because no baselines are saved yet. */
  firstRun?: boolean;
  reportUrl?: string;
}

/**
 * Escapes text for Slack `mrkdwn` and strips control characters, so that URLs
 * and error strings cannot contain links or `<!channel>` mentions. Slack decodes
 * only these three entities: any other one would be shown as it is written.
 */
export function escapeSlackMrkdwn(input: string): string {
  return input
    .replace(CONTROL_CHARS_RE, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Escapes content rendered inside a Slack inline code span (`` `...` ``).
 * Neutralizes backticks, Slack `<...>` mentions/links, `&` entities, and
 * control chars while preserving harmless identifier underscores (e.g. `run_1`).
 */
export function escapeSlackCodeSpan(input: string): string {
  return escapeSlackMrkdwn(input).replace(/`/g, "'");
}

/** Slack refuses a whole message when one text in it is too long. */
export const shorten = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1).replace(/[\ud800-\udbff]$/, '')}…` : text);

/** How to go on after a first run. */
export const FIRST_RUN_HELP = 'Open the run and save the screenshots as baselines. Later runs are compared with them.';

/** The result in a few words, and how it looks. */
export function describeResult(summary: RunSummary): { badge: string; headline: string } {
  const { regressions, warnings, errors = 0, firstRun } = summary;
  const badge = regressions + errors > 0 ? '🔴' : firstRun || warnings > 0 ? '🟡' : '🟢';
  return { badge, headline: summary.title ?? verdictTitle({ regressions, warnings, errors, firstRun }) };
}

/** A self-hosted Cloud API may have no https. Slack opens the link in the browser of the reader. */
function isSafeButtonUrl(raw: string | undefined): raw is string {
  if (!raw || CONTROL_CHARS_RE.test(raw)) return false;
  try {
    const parsed = new URL(raw);
    return ['https:', 'http:'].includes(parsed.protocol) && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

/** Builds a Block Kit message for a run result. Exposed for testing. */
export function buildVisualResultBlocks(summary: RunSummary): unknown[] {
  const { badge, headline } = describeResult(summary);
  const safeUrl = escapeSlackMrkdwn(shorten(summary.url, 300));

  // The escaped text counts. The number of pages is in the headline anyway.
  const failed = (summary.failed ?? [])
    .map((line) => `• ${escapeSlackMrkdwn(line)}`)
    .reduce((all, line) => (all.length + line.length < MAX_SECTION ? `${all}\n${line}`.trim() : all), '');

  const blocks: unknown[] = [
    { type: 'header', text: { type: 'plain_text', text: `${badge} Frontguard — ${headline}` } },
    {
      type: 'section',
      fields: [
        { type: 'mrkdwn', text: `*URL:*\n${safeUrl}` },
        { type: 'mrkdwn', text: `*Tested:*\n${summary.total} ${summary.total === 1 ? 'screenshot' : 'screenshots'}` },
        { type: 'mrkdwn', text: `*Regressions:*\n${summary.regressions}` },
        { type: 'mrkdwn', text: `*Warnings:*\n${summary.warnings}` },
        ...(summary.added ? [{ type: 'mrkdwn', text: `*New pages:*\n${summary.added}` }] : []),
        ...(summary.errors ? [{ type: 'mrkdwn', text: `*Not compared:*\n${summary.errors}` }] : []),
      ],
    },
    ...(failed ? [{ type: 'section', text: { type: 'mrkdwn', text: failed } }] : []),
    ...(summary.partlyChecked ? [{ type: 'section', text: { type: 'mrkdwn', text: onlyInPart(summary.partlyChecked) } }] : []),
    ...(summary.firstRun ? [{ type: 'section', text: { type: 'mrkdwn', text: FIRST_RUN_HELP } }] : []),
  ];
  if (isSafeButtonUrl(summary.reportUrl)) {
    blocks.push({
      type: 'actions',
      elements: [
        { type: 'button', text: { type: 'plain_text', text: 'View report' }, url: summary.reportUrl },
      ],
    });
  }
  return blocks;
}

export interface PostResult {
  ok: boolean;
  error?: string;
}

/**
 * Posts a message to a channel via `chat.postMessage`. Never throws — returns a
 * result so a failed post can't break the caller.
 */
export async function postSlackMessage(
  token: string,
  channel: string,
  blocks: unknown[],
  fallbackText: string,
  fetchImpl: typeof fetch = fetch,
): Promise<PostResult> {
  try {
    const res = await fetchImpl('https://slack.com/api/chat.postMessage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ channel, text: fallbackText, blocks }),
      signal: AbortSignal.timeout(SLACK_API_TIMEOUT_MS),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    return { ok: !!data.ok, error: data.ok ? undefined : (data.error ?? `HTTP ${res.status}`) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
