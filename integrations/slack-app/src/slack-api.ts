/**
 * Slack Web API helpers — posting visual-regression results into a channel.
 *
 * @module slack-api
 */

const SLACK_API_TIMEOUT_MS = 10_000;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]+/g;

/** Summary of a Frontguard run, for rendering into Slack. */
export interface RunSummary {
  url: string;
  total: number;
  regressions: number;
  warnings: number;
  /** Pages that could not be compared. */
  errors?: number;
  /** The first of them, each with the reason. */
  failed?: string[];
  /** Pages without a baseline. */
  added?: number;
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

/** How to go on after a first run. */
export const FIRST_RUN_HELP = 'Open the run and save the screenshots as baselines. Later runs are compared with them.';

/** The result in a few words, and how it looks. */
export function describeResult(summary: RunSummary): { badge: string; headline: string } {
  const { regressions, warnings, errors = 0 } = summary;
  if (summary.firstRun) return { badge: '🟡', headline: 'First run, nothing to compare with yet' };
  if (regressions > 0) return { badge: '🔴', headline: `${regressions} visual regression(s)` };
  if (errors > 0) return { badge: '🔴', headline: `${errors} page(s) could not be compared` };
  if (warnings > 0) return { badge: '🟡', headline: `${warnings} visual change(s) to review` };
  return { badge: '🟢', headline: 'No visual regressions' };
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
  const safeUrl = escapeSlackMrkdwn(summary.url);

  const blocks: unknown[] = [
    { type: 'header', text: { type: 'plain_text', text: `${badge} Frontguard — ${headline}` } },
    {
      type: 'section',
      fields: [
        { type: 'mrkdwn', text: `*URL:*\n${safeUrl}` },
        { type: 'mrkdwn', text: `*Tested:*\n${summary.total} page(s)` },
        { type: 'mrkdwn', text: `*Regressions:*\n${summary.regressions}` },
        { type: 'mrkdwn', text: `*Warnings:*\n${summary.warnings}` },
        ...(summary.added ? [{ type: 'mrkdwn', text: `*New pages:*\n${summary.added}` }] : []),
        ...(summary.errors ? [{ type: 'mrkdwn', text: `*Not compared:*\n${summary.errors}` }] : []),
      ],
    },
    ...(summary.failed?.length
      ? [{ type: 'section', text: { type: 'mrkdwn', text: summary.failed.map((line) => `• ${escapeSlackMrkdwn(line)}`).join('\n') } }]
      : []),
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
