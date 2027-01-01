/**
 * The pages of the dashboard at `/dashboard`: data in, HTML out.
 *
 * @module dashboard/render
 */

import { checkedSomething, hasChannel, isMonitorDue, isOfThisAddress, type Monitor, type MonitorRun, type MonitorAlertState } from '../db/monitors.js';
import type { ApiKeyRecord, ScreenshotRecord, ScreenshotDecision } from '../db/store.js';
import type { IgnoreMask } from '../db/masks.js';
import type { RunAttachment } from '../db/attachments.js';
import { attachmentLabel } from '../db/attachments.js';
import { keyId, MAX_KEYS_PER_USER } from '../auth/keys.js';
import { CSRF_FIELD, CSRF_HEADER } from '../auth/session.js';
import { pageOf, type MonitorPage } from '../monitor-screenshots.js';
import { isFailing, lastCheckedAt, OUTCOMES_THAT_COUNT, stateOfEntry, stateOfMonitor, type EntryState, type MonitorState, type Outcomes } from '../monitor-state.js';
import { CHECK_NOT_FINISHED, countResults, isChange, isNewPage, isResultError, NO_COMPARISON_ERROR, runVerdict, TRIED_AGAIN } from '../outcome.js';
import { answerByShot, answerTo } from '../page-answers.js';
import { askedAbout, isSaved, nameOfResult, pictureName, pictureOf, picturesOfRun, resultsWithoutPictures, type PagePictures } from '../run-pictures.js';
import type { Run, RunResult } from '../types.js';
import { cell, count, dateTime, describeResult, escapeHtml, pageHtml, pagesCutOff, pagesInError, pagesNotChecked, pagesWithoutPicture, runTitle, table, titleHtml } from './format.js';
import { flakeScore, renderFlakeBadge } from './flake.js';
import { actionLink, MARK, renderDocument, renderNotice } from './page.js';
import { breakable, isolate } from '../page-text.js';
import { stopNotice } from '../stop-reasons.js';

export { escapeHtml };

/** Optional per-request security context for rendered dashboard HTML pages. */
export interface RenderSecurityOptions {
  /** Session-bound CSRF token embedded in POST forms and fetch calls. */
  csrfToken?: string;
  /** Per-response CSP nonce applied to inline `<script>` elements. */
  cspNonce?: string;
}

/** A form that was sent back: why, and what the person had typed. */
export interface FormProblem {
  error: string;
  /** Name of the field it is about. Without one the message stands on top of the page. */
  field?: string;
  values?: Record<string, string>;
  /** Shown next to an error that another plan would solve. */
  upgradeUrl?: string;
}

/** What a form did, by the `done` or `billing` in the address it leads to. */
const DONE: Record<string, string> = {
  'monitor-added': 'The monitor is added. Its first run starts within 15 minutes.',
  'monitor-deleted': 'The monitor is deleted.',
  'region-deleted': 'The region is deleted. Later comparisons include it again.',
  'key-revoked': 'The key is revoked.',
  answered: 'Your answer is saved.',
  'taken-back': 'Taken back. No screenshot of this run is used as a baseline any more.',
  paid: 'The checkout is complete. The plan changes when the payment arrives: within minutes for a card, and after some days for a bank debit.',
  cancelled: 'The checkout was cancelled, and nothing was charged.',
};

/** The sentence for `done`, or nothing. It comes from the address, so only known words count. */
const doneText = (done: string | undefined): string => (done && Object.hasOwn(DONE, done) ? DONE[done] : '');

/** That a form worked, below the title of the page it leads to. */
const renderDone = (done: string | undefined): string =>
  doneText(done) && `<p class="notice done" role="status">${doneText(done)}</p>`;

/** What a form did that worked only in part. It takes the focus, so it is read out. */
/** A role in a sentence, such as "an admin". */
export const withArticle = (role: string): string => `${/^[aeiou]/.test(role) ? 'an' : 'a'} ${role}`;

const renderPartly = (notice: string | undefined): string =>
  notice ? `<div class="notice" role="status" tabindex="-1" autofocus>${escapeHtml(notice)}</div>` : '';

/** The message on top of a page whose form was not accepted. It takes the focus, so it is read out. */
function renderProblem(problem: FormProblem | undefined): string {
  if (!problem || problem.field) return '';
  const upgrade = problem.upgradeUrl ? ` <a href="${escapeHtml(problem.upgradeUrl)}">About paid plans</a>` : '';
  return `<div class="form-error" role="alert" tabindex="-1" autofocus>${escapeHtml(problem.error)}${upgrade}</div>`;
}

/**
 * The attributes of a field and the hint and message below it. A refused field says why next to it and
 * takes the focus, because the top of the page can be far from it.
 */
function described(problem: FormProblem | undefined, name: string, id: string, hint = ''): { attributes: string; notes: string } {
  const wrong = problem?.field === name;
  const ids = [...(wrong ? [`${id}-error`] : []), ...(hint ? [`${id}-hint`] : [])];
  return {
    attributes: `${ids.length ? ` aria-describedby="${ids.join(' ')}"` : ''}${wrong ? ' aria-invalid="true" autofocus' : ''}`,
    notes: `${wrong ? `<p class="field-error" role="alert" id="${id}-error">${escapeHtml(problem.error)}</p>` : ''}${hint ? `<p class="hint" id="${id}-hint">${hint}</p>` : ''}`,
  };
}

const problemTitle = (problem: FormProblem | undefined, title: string): string =>
  problem ? `Error: ${title}` : title;

/** A page with one message, such as "not found", and a way back. */
export function renderMessage(
  title: string,
  message: string,
  back: { href: string; label: string } = { href: '/dashboard', label: 'Go to the dashboard' },
): string {
  return renderNotice(title, message, actionLink(back.href, back.label), '/dashboard');
}

/** Asks before something is deleted for good. */
export function renderConfirmDelete(
  what: { title: string; consequence: string; action: string; cancelHref: string; button?: string },
  security?: RenderSecurityOptions,
): string {
  return page(what.title, `<main class="wrap ask" id="main-content">
  <h1>${escapeHtml(what.title)}</h1>
  <p>${breakable(escapeHtml(what.consequence))}</p>
  <div class="actions">
    <form class="inline" method="post" action="${escapeHtml(what.action)}">${csrfInput(security?.csrfToken)}<button type="submit" class="danger solid">${what.button ?? 'Delete'}</button></form>
    <a class="btn" href="${escapeHtml(what.cancelHref)}">Cancel</a>
  </div>
</main>`);
}

/** Asks an invited person whether to join the team. */
export function renderInvitation(
  invite: { token: string; teamName: string; role: string },
  security?: RenderSecurityOptions,
): string {
  return page(`Join ${invite.teamName}`, `<main class="wrap ask" id="main-content">
  <h1>Join ${escapeHtml(invite.teamName)}?</h1>
  <p>You have been invited as ${withArticle(escapeHtml(invite.role))}.</p>
  <div class="actions">
    <form class="inline" method="post" action="/dashboard/invite/${encodePathSegment(invite.token)}">${csrfInput(security?.csrfToken)}<button type="submit" class="primary">Join the team</button></form>
    <a class="btn" href="/dashboard">Not now</a>
  </div>
</main>`);
}

/** Spend-cap header data for the dashboard. */
export interface SpendCap {
  /** Current month's run count. */
  runs: number;
  /** Plan's monthly run limit (null = unlimited). */
  runsLimit: number | null;
  /** Plan display name (Free, Pro, Business). */
  planName: string;
  /** Why no monitor can be added on this plan, if that is so. */
  monitorsBlocked?: string;
}

/**
 * Serialises a JS value safely for embedding inside an inline `<script>` tag.
 * Escapes `<`, `>`, `&`, and Unicode line/paragraph separators so attacker-
 * controlled strings can never break out via `</script>`, `<!--`, or line breaks.
 */
export function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/** What came out for a page, on one line. */
const outcomeHtml = ({ badge, differs }: ReturnType<typeof describeResult>): string =>
  differs ? `<span class="outcome">${badge} <span class="nums">${differs}</span></span>` : badge;

function csrfInput(csrfToken?: string): string {
  return csrfToken ? `<input type="hidden" name="${CSRF_FIELD}" value="${escapeHtml(csrfToken)}"/>` : '';
}

function scriptOpen(cspNonce?: string): string {
  return cspNonce ? `<script nonce="${escapeHtml(cspNonce)}">` : '<script>';
}

function encodePathSegment(segment: string): string {
  return escapeHtml(encodeURIComponent(segment));
}
/** What the bar on top shows to a person who is signed in. */
interface Bar {
  current?: 'monitors' | 'regions' | 'keys';
  spend?: SpendCap;
  csrfToken?: string;
}

/** The document around every page. Without `bar` there is only the logo on top. */
function page(title: string, main: string, bar?: Bar): string {
  const link = (id: Bar['current'], href: string, label: string) =>
    `<a href="${href}"${bar?.current === id ? ' aria-current="page"' : ''}>${label}</a>`;
  const signedIn = bar
    ? `<nav aria-label="Dashboard">${link('monitors', '/dashboard', 'Monitors')}${link('regions', '/dashboard/settings/masks', 'Ignored regions')}${link('keys', '/dashboard/settings/keys', 'API keys')}</nav>
  ${
    bar.csrfToken
      ? `<div class="bar-end">${renderSpendChip(bar.spend)}<form class="inline" method="post" action="/auth/logout">${csrfInput(bar.csrfToken)}<button type="submit">Sign out</button></form></div>`
      : ''
  }`
    : '';
  return renderDocument(title, main, { home: '/dashboard', bar: signedIn });
}

const RESULTS: Record<string, [tone: 'ok' | 'err' | 'idle', label: string, sign: string]> = {
  passed: ['ok', 'Passed', '✓'],
  completed: ['idle', 'Completed', ''],
  regression: ['err', 'Regression', '✘'],
  failed: ['err', 'Failed', '✘'],
  running: ['idle', 'Running', ''],
  queued: ['idle', 'Queued', ''],
  error: ['err', 'Error', '✘'],
  // States of a monitor or an entry of its history, see `monitor-state.ts`.
  'not-checked': ['idle', 'Not checked', '–'],
  waiting: ['idle', 'Not checked yet', ''],
};

/** Said in place of the buttons for an answer. */
const ONLY_REVIEWERS = 'Only a reviewer, admin or owner of the team can answer here.';

function statusBadge(status: string): string {
  const [tone, label] = RESULTS[status] ?? RESULTS.error;
  return `<span class="badge ${tone}">${label}</span>`;
}

/** What is there to see of a check: its screenshots, or why there are none. */
function checkCell(check: MonitorRun): string {
  const content = check.runId
    ? `<a href="/dashboard/runs/${encodePathSegment(check.runId)}">${check.screenshots?.length ? 'View screenshots' : 'View the run'}</a>`
    : `<span class="mute">${escapeHtml(check.error ?? 'Screenshots deleted')}</span>`;
  return `<td role="cell">${content}</td>`;
}

/** What to say when a monitor has pages that it cannot compare until somebody saves a picture. */
function pagesNotCompared(pages: MonitorPage[], who = 'you save'): string {
  const [are, them] = pages.length === 1 ? ['is', 'it'] : ['are', 'them'];
  const named = pages.slice(0, 3).map((p) => `${pageHtml(p.route)} at ${p.viewport}px`).join(', ');
  const more = pages.length > 3 ? ` and ${pages.length - 3} more` : '';
  return `${count(pages.length, 'page')} ${are} not compared until ${who} a picture of ${them}: ${named}${more}.`;
}

/** "3 of 4 changes are the new baselines", "The change is rejected". */
const ofChanges = (some: number, total: number, one: string, more = one): string =>
  total === 1 ? `The change is ${one}` : `${some} of ${total} changes ${some === 1 ? `is ${one}` : `are ${more}`}`;

/** How such a page gets a picture: from a run that has one, or from the next check. */
const howToSave = (toSave: string | undefined, paused: boolean): string =>
  toSave
    ? `<a href="/dashboard/runs/${encodePathSegment(toSave)}">Look at the new pictures</a>`
    : paused
      ? 'Resume the monitor to take a new picture.'
      : 'The next check takes a new picture.';

/** The new pages of a run that its monitor does not compare since: somebody said no to them. */
export function countWaiting(run: Run, notCompared: MonitorPage[]): number {
  const waiting = new Set(notCompared.map(pageOf));
  return (run.results ?? []).filter((result) => isNewPage(result) && waiting.has(pageOf(result))).length;
}

/** The state of a monitor. A check fails while a page is not compared, so then the number of those says enough. */
function monitorResult(state: MonitorState, notCompared: number): string {
  if (notCompared === 0 || state === 'not-checked') return statusBadge(state);
  const badge = `<span class="badge ${isFailing(state) ? 'err' : 'warn'}">${count(notCompared, 'page')} not compared</span>`;
  return state === 'regression' ? `${statusBadge(state)} ${badge}` : badge;
}

function renderPages(routes: Monitor['routes']): string {
  const names = routes.map(pageHtml);
  if (names.length <= PAGES_AT_ONCE + 1) return names.join(', ');
  return `${names.slice(0, PAGES_AT_ONCE).join(', ')}<details><summary>and ${names.length - PAGES_AT_ONCE} more</summary>${names.slice(PAGES_AT_ONCE).join(', ')}</details>`;
}

/** How many frames the strip has. The table has the other ones. */
const FRAMES = 50;

/** The last runs of a monitor, newest first, each a link to its pictures if it has any. */
function renderStrip(runs: MonitorRun[], now: Date): string {
  if (runs.length === 0) return '';
  const frames = runs
    .slice()
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .slice(0, FRAMES)
    .map((r) => {
      const [tone, label, sign] = RESULTS[stateOfEntry(r)] ?? RESULTS.error;
      const name = `${label}, ${timeOf(r, now)}`;
      return r.runId
        ? `<li><a class="${tone}" href="/dashboard/runs/${encodePathSegment(r.runId)}" title="${name}" aria-label="${name}">${sign}</a></li>`
        : `<li><span class="${tone}" role="img" title="${name}" aria-label="${name}">${sign}</span></li>`;
    });
  // Without a link in it, only its own focus lets a keyboard scroll it. Five frames fit on every phone.
  const focus = runs.length > 5 && !runs.some((r) => r.runId) ? ' tabindex="0"' : '';
  return `<ol class="film strip" aria-label="Last runs, newest first"${focus}>${frames.join('')}</ol>`;
}

/** From a day on with the time, or a whole day of checks would read the same. */
const timeOf = ({ createdAt }: MonitorRun, now: Date): string =>
  now.getTime() - Date.parse(createdAt) < 86_400_000 ? relativeTime(createdAt, now) : dateTime(createdAt);

/** When a check was, and whether it was of an address that the monitor had before. */
const whenOf = (monitor: Monitor, check: MonitorRun, now: Date): string =>
  `<time datetime="${escapeHtml(check.createdAt)}">${timeOf(check, now)}</time>${isOfThisAddress(monitor, check) ? '' : '<span class="mute">, earlier address</span>'}`;

/** Human-friendly relative time (e.g. "5m ago"). */
export function relativeTime(iso: string | undefined, now = new Date()): string {
  if (!iso) return 'never';
  const diffMs = now.getTime() - new Date(iso).getTime();
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

/**
 * How much of the plan is used this month. Empty without a plan. The bar turns amber at 80%
 * and red at 95%, when the spend emails go out as well.
 */
export function renderSpendChip(cap?: SpendCap): string {
  if (!cap) return '';
  if (cap.runsLimit == null) {
    return cap.planName ? `<p class="spend"><strong>${escapeHtml(cap.planName)}</strong> Unlimited runs</p>` : '';
  }
  const pct = cap.runsLimit > 0 ? Math.round(Math.min(1, cap.runs / cap.runsLimit) * 100) : 0;
  const tier = pct >= 95 ? ' crit' : pct >= 80 ? ' warn' : '';
  return `<p class="spend${tier}"><progress max="100" value="${pct}" aria-label="Runs used this month"></progress><span><strong>${cap.runs} of ${cap.runsLimit}</strong> runs, ${escapeHtml(cap.planName)}</span></p>`;
}

/**
 * Renders the dashboard page. When `sessioned` is true, interactive CRUD forms
 * and per-row controls are included (browser dashboard at `/dashboard`); when
 * false the page is read-only (back-compat `/v1/dashboard`).
 *
 * @param monitors    - The user's monitors.
 * @param recentRuns  - Recent runs (for the activity feed).
 * @param now         - Current time (injectable for tests).
 * @param sessioned   - Whether to render interactive CRUD controls.
 * @param flakeByMonitor - Optional per-monitor stability score (0–100).
 * @param spend       - Optional spend-cap info for the header bar.
 * @param problem     - Why the "create monitor" form was not accepted.
 * @param notCompared - How many pages of each monitor wait until somebody saves a picture of them.
 * @param notChecked - Why Frontguard does not check a monitor, for each where that is so.
 * @param done       - What the person did just now, as a key of {@link DONE}.
 * @param waitingInRun - How many new pages of a run its monitor does not compare, because somebody said no to them.
 * @param fixedBaseline - Whether a page nobody approved is compared with its oldest picture.
 * @param outcomes   - What the last real checks of each monitor found.
 */
export function renderDashboard(
  monitors: Monitor[],
  recentRuns: Run[],
  now = new Date(),
  sessioned = false,
  flakeByMonitor: Record<string, number> = {},
  spend?: SpendCap,
  security?: RenderSecurityOptions,
  problem?: FormProblem,
  notCompared: Record<string, number> = {},
  notChecked: Record<string, string> = {},
  done?: string,
  waitingInRun: Record<string, number> = {},
  fixedBaseline = false,
  outcomes?: Map<string, Outcomes>,
): string {
  const states = new Map(monitors.map((m) => [m.id, stateOfMonitor(m, notChecked[m.id], outcomes && (outcomes.get(m.id) ?? []))]));
  // What an earlier check found says nothing about a site that nobody looks at any more.
  const stopped = monitors.filter((m) => notChecked[m.id]);
  const paused = monitors.filter((m) => !m.enabled && !notChecked[m.id]).length;
  const watched = monitors.filter((m) => m.enabled && !notChecked[m.id]);
  const isToLook = (m: Monitor): boolean => !notChecked[m.id] && (isFailing(states.get(m.id)!) || (notCompared[m.id] ?? 0) > 0);
  const failing = watched.filter(isToLook).length;
  const waiting = watched.filter((m) => states.get(m.id) === 'waiting').length;
  const sites = count(monitors.length, 'site');
  const verdict =
    monitors.length === 0
      ? 'No monitors yet'
      : failing > 0
        ? `${failing} of ${sites} ${failing === 1 ? 'needs' : 'need'} a look`
        : stopped.length > 0
          ? stopped.length === monitors.length
            ? `The checks of your ${stopped.length === 1 ? 'site' : sites} have stopped`
            : `${stopped.length} of ${sites} ${stopped.length === 1 ? 'is' : 'are'} not checked`
        : watched.length === 0
          ? monitors.length === 1 ? 'Your site is paused' : `All ${sites} are paused`
        : waiting === monitors.length
          ? `${sites}, not checked yet`
        : waiting === watched.length
          ? `${waiting} of ${sites} ${waiting === 1 ? 'is' : 'are'} not checked yet`
          : waiting > 0 || paused > 0
            ? 'No problems so far'
            : monitors.length === 1
              ? 'Your site looks right'
              : `All ${sites} look right`;
  const notes = [
    ...(waiting > 0 && !verdict.endsWith('not checked yet') ? [`${waiting} not checked yet`] : []),
    ...(paused > 0 ? [`${paused} paused`] : []),
    ...(stopped.length > 0 && failing > 0 ? [`${stopped.length} not checked`] : []),
  ];
  // Why Frontguard turned one off is on its own page. The reason here is the plan, which can hold for many.
  const reasons = [...new Set(stopped.filter((m) => m.enabled).map((m) => notChecked[m.id]))];
  const lead =
    monitors.length === 0
      ? `A monitor takes screenshots of a live site on a schedule and tells you when it looks different.${sessioned ? '' : ' Create one with <code>POST /v1/monitors</code>.'}`
      : `${notes.length > 0 ? `${notes.join(', ')}. ` : ''}Each site is compared with what you last accepted, or else with ${fixedBaseline ? 'the oldest screenshots it still has' : 'the last check that passed'}.`;

  const hiddenCsrf = csrfInput(security?.csrfToken);
  // Those of the title first. In a long list nobody would find them. Paused or not, or the row would jump away at a press of Pause.
  const rank = (m: Monitor): number => (isToLook(m) ? 0 : notChecked[m.id] ? 1 : 2);
  const rows = [...monitors].sort((a, b) => rank(a) - rank(b)).map((m) => {
    const mid = encodePathSegment(m.id);
    const name = escapeHtml(m.name);
    const actions = sessioned
      ? `<td role="cell"><div class="actions">
          <form class="inline" method="post" action="/dashboard/monitors/${mid}/toggle">${hiddenCsrf}<input type="hidden" name="enabled" value="${m.enabled ? 0 : 1}"/><button type="submit" id="toggle-${mid}" aria-label="${m.enabled ? 'Pause' : 'Resume'} ${name}">${m.enabled ? 'Pause' : 'Resume'}</button></form>
          <a class="btn" href="/dashboard/monitors/${mid}/delete" aria-label="Delete ${name}">Delete</a>
        </div></td>`
      : '';
    return `<tr role="row">
        ${cell(
          'Site',
          `${sessioned ? `<a href="/dashboard/monitors/${mid}" class="mname">${name}</a>` : `<span class="mname">${name}</span>`}<br/><span class="mono mute">${escapeHtml(m.url)}</span>`,
        )}
        ${cell('Result', `${monitorResult(states.get(m.id)!, notCompared[m.id] ?? 0)}${m.enabled || stopped.includes(m) ? '' : ' <span class="mute">paused</span>'}${hasChannel(m) ? '' : `<br/>${sessioned ? `<a class="nobody" href="/dashboard/monitors/${mid}#alerts" aria-label="Nobody is alerted about ${name}. Add an alert">Nobody is alerted</a>` : 'Nobody is alerted'}`}`)}
        ${cell('Stability', flakeByMonitor[m.id] === undefined ? '<span class="mute">Not known yet</span>' : renderFlakeBadge(flakeByMonitor[m.id]))}
        ${cell('Checks', `${count(m.routes.length, 'page')}, ${stopped.includes(m) ? 'stopped' : `every ${interval(m.intervalMinutes)}`}`)}
        ${cell('Last run', relativeTime(lastCheckedAt(m, outcomes && (outcomes.get(m.id) ?? [])), now))}
        ${actions}
      </tr>`;
  });
  const list = rows.length
    ? table(['Site', 'Result', 'Stability', 'Checks', 'Last run', ...(sessioned ? ['<span class="sr">Actions</span>'] : [])], rows)
    : '';

  const activity = recentRuns.slice(0, 10).map((r) => {
    const url = `<span class="mono">${escapeHtml(r.url)}</span>`;
    return `<li>
          <span class="when">${relativeTime(r.completedAt ?? r.createdAt, now)}</span>
          <span class="what">${sessioned && r.id ? `<a href="/dashboard/runs/${encodePathSegment(r.id)}">${url}</a>` : url}</span>
          ${runOutcomeBadge(r, waitingInRun[r.id])}
        </li>`;
  });

  const add = !sessioned
    ? ''
    : spend?.monitorsBlocked && reasons.includes(spend.monitorsBlocked)
      ? ''
    : spend?.monitorsBlocked
      ? `<p class="notice">${escapeHtml(spend.monitorsBlocked)} <a href="https://frontguard.dev/pricing">About paid plans</a></p>`
      : `<details class="add section"${monitors.length === 0 || problem ? ' open' : ''}><summary>Add a monitor</summary>${renderCreateForm(security?.csrfToken, problem)}</details>`;

  return page(
    problemTitle(problem, 'Monitors'),
    `<main class="wrap" id="main-content">
  ${renderProblem(problem)}
  <div class="head"><div><h1 id="title" tabindex="-1">${verdict}</h1><p>${lead}</p></div></div>
  ${renderDone(done)}
  ${reasons.map((reason) => `<p class="notice">Not checked. ${escapeHtml(reason)} <a href="https://frontguard.dev/pricing">About paid plans</a></p>`).join('')}
  ${add}
  ${list}
  <section class="section"><h2>Recent runs</h2>
  ${activity.length ? `<ul class="lines">${activity.join('\n')}</ul>` : '<p class="empty">Nothing has run yet.</p>'}</section>
</main>`,
    sessioned ? { current: 'monitors', spend, csrfToken: security?.csrfToken } : undefined,
  );
}

/** "15 minutes", "hour", "2 days": what comes after "every". */
export function interval(minutes: number): string {
  for (const [size, unit] of [[1440, 'day'], [60, 'hour']] as const) {
    if (minutes % size === 0) return minutes === size ? unit : `${minutes / size} ${unit}s`;
  }
  return `${minutes} minutes`;
}

type FieldValue = (name: string, initial?: string) => string;

/** Where alerts go, and how large a change has to be. Used by a new monitor and an existing one. */
function alertFields(prefix: string, value: FieldValue, problem?: FormProblem): string {
  const threshold = described(problem, 'alertThreshold', `${prefix}-threshold`, 'Share of the page that differs, from 0 to 1. 0.05 is 5%.');
  const email = described(problem, 'email', `${prefix}-email`, 'Optional. Separate addresses with commas.');
  const slack = described(problem, 'slack', `${prefix}-slack`, 'Optional. Slack calls it an incoming webhook.');
  return `<div><label for="${prefix}-threshold">Alert from</label><input id="${prefix}-threshold" name="alertThreshold" type="number" min="0" max="1" step="any" required ${value('alertThreshold', '0.05')}${threshold.attributes}/>${threshold.notes}</div>
        <div><label for="${prefix}-email">Alert emails</label><input id="${prefix}-email" name="email" ${value('email')} placeholder="you@example.com, team@example.com"${email.attributes}/>${email.notes}</div>
        <div><label for="${prefix}-slack">Slack webhook</label><input id="${prefix}-slack" name="slack" type="url" ${value('slack')} placeholder="https://hooks.slack.com/…"${slack.attributes}/>${slack.notes}</div>`;
}

/** The "add a monitor" form. */
function renderCreateForm(csrfToken?: string, problem?: FormProblem): string {
  const value: FieldValue = (name, initial = '') => `value="${escapeHtml(problem?.values?.[name] ?? initial)}"`;
  const name = described(problem, 'name', 'create-name');
  const url = described(problem, 'url', 'create-url');
  const routes = described(problem, 'routes', 'create-routes', 'Separate paths with commas. Leave it empty for the home page.');
  const minutes = described(problem, 'intervalMinutes', 'create-interval');
  return `
    <form class="sheet" method="post" action="/dashboard/monitors">
      ${csrfInput(csrfToken)}
      <div class="fields">
        <div><label for="create-name">Name</label><input id="create-name" name="name" required maxlength="100" ${value('name')} placeholder="Marketing site"${name.attributes}/>${name.notes}</div>
        <div><label for="create-url">Address</label><input id="create-url" name="url" required type="url" ${value('url')} placeholder="https://example.com"${url.attributes}/>${url.notes}</div>
        <div><label for="create-routes">Pages</label><input id="create-routes" name="routes" ${value('routes')} placeholder="/, /pricing, /blog"${routes.attributes}/>${routes.notes}</div>
        <div><label for="create-interval">Minutes between checks</label><input id="create-interval" name="intervalMinutes" type="number" ${value('intervalMinutes', '60')} min="15" max="10080"${minutes.attributes}/>${minutes.notes}</div>
        ${alertFields('create', value, problem)}
      </div>
      <div class="actions"><button type="submit" class="primary">Create monitor</button></div>
    </form>`;
}

/** Where signing in starts, for a person who wants the page `next`. */
export const signInHref = (next: string): string => `/auth/github?redirect=${encodeURIComponent(next).replace(/%2F/g, '/')}`;

/** Renders the login page. Signing in leads to `next`, the page the person wanted. */
export function renderLogin(next = '/dashboard', done?: string, isInvited = false): string {
  return page('Sign in', `<main class="wrap ask" id="main-content">
  <h1>${isInvited ? 'You are invited to a team' : 'See what changed on your live sites'}</h1>
  ${renderDone(done)}
  <p>${isInvited ? 'Sign in to see which team it is and to join.' : 'Sign in to look at your monitors and the runs of your team.'}</p>
  ${actionLink(signInHref(next), 'Sign in with GitHub')}
</main>`);
}

/**
 * How a run ended, or what a completed run found: everything that somebody has to look at, in the order of its title.
 * `waiting` are the new pages that its monitor does not compare, because somebody said no to them.
 */
function runOutcomeBadge(run: Run, waiting = 0): string {
  const counts = countResults(run.results);
  const { regressions } = counts;
  const errors = counts.errors + waiting;
  const nothingCompared = run.error === NO_COMPARISON_ERROR;
  if (nothingCompared && errors === 0) return '<span class="badge new">First run</span>';
  if ((run.status !== 'completed' && !nothingCompared) || !run.results) return statusBadge(run.status);
  const added = run.results.filter(isNewPage).length - waiting;
  const found = [
    ...(regressions > 0 ? [`<span class="badge err">${count(regressions, 'regression')}</span>`] : []),
    ...(counts.warnings > 0 ? [`<span class="badge warn">${counts.warnings} changed, not enough to fail</span>`] : []),
    ...(errors > 0 ? [`<span class="badge err">${errors} not compared</span>`] : []),
    ...(added > 0 ? [`<span class="badge new">${added} new</span>`] : []),
  ];
  if (found.length === 0) return '<span class="badge ok">No regressions</span>';
  return found.length === 1 ? found[0]! : `<span>${found.join(' ')}</span>`;
}

/**
 * Renders the per-monitor detail page: configuration, an editable alert config
 * + snooze form, and a timeline of recent runs (newest first).
 *
 * @param monitor    - The monitor.
 * @param runs       - Recent monitor runs (already newest-first).
 * @param now        - Current time (injectable for tests).
 * @param alertState - Optional alert state for active snooze banner.
 * @param savedNow    - What was saved just now: `alerts` or `snooze`.
 * @param notChecked - Why Frontguard does not check this monitor, if that is so.
 * @param notCompared - The pages that wait until somebody saves a picture of them.
 * @param toSave     - The run that has such pictures.
 * @param outcomes   - What the last real checks found.
 * @param noMonitoring - Why no monitor of this person is checked, if that is so.
 * @param lastResults - What the newest run of the monitor found.
 */
export function renderMonitorDetail(
  monitor: Monitor,
  runs: MonitorRun[],
  now: Date | number = new Date(),
  alertState?: MonitorAlertState | null,
  security?: RenderSecurityOptions,
  problem?: FormProblem,
  savedNow?: string,
  notChecked?: string,
  notCompared: MonitorPage[] = [],
  toSave?: string,
  outcomes: Outcomes = runs.filter(checkedSomething).slice(0, OUTCOMES_THAT_COUNT),
  noMonitoring?: string,
  mayAnswer = true,
  lastResults: Run['results'] = null,
): string {
  const nowDate = typeof now === 'number' ? new Date(now) : now;
  const id = encodePathSegment(monitor.id);
  const typed = problem?.values ?? {};
  const saved: Record<string, string> = {
    slack: monitor.alerts?.slack ?? '',
    email: (monitor.alerts?.email ?? []).join(', '),
    alertThreshold: String(monitor.alertThreshold),
  };
  const value = (name: string) => `value="${escapeHtml(typed[name] ?? saved[name] ?? '')}"`;
  const hiddenCsrf = csrfInput(security?.csrfToken);

  const isSnoozed =
    alertState?.snoozedUntil && new Date(alertState.snoozedUntil).getTime() > nowDate.getTime();
  const snoozeBanner = isSnoozed
    ? `<div class="notice snooze-banner">Alerts snoozed until <time datetime="${escapeHtml(alertState!.snoozedUntil!)}">${escapeHtml(dateTime(alertState!.snoozedUntil!))}</time></div>`
    : '';

  const timeline = runs.map(
    (r) => `<tr role="row">
        ${cell('When', whenOf(monitor, r, nowDate))}
        ${cell('Result', statusBadge(stateOfEntry(r)))}
        ${cell('Regressions', String(r.regressionsCount))}
        ${cell('Attempts', String(r.attempts))}
        ${checkCell(r)}
      </tr>`,
  );

  const hours = described(problem, 'hours', 'snooze-hours', '0 turns alerts back on.');
  const state = stateOfMonitor(monitor, notChecked, outcomes);
  const ofThisAddress = runs.filter((r) => isOfThisAddress(monitor, r));
  const latest = ofThisAddress.find((r) => r.runId);
  // Frontguard turned it off, and says why in its own notice. So does a page that waits for a picture.
  const stop = monitor.enabled || !notChecked ? undefined : alertState?.stop;
  const lastCheck = ofThisAddress.find(checkedSomething);
  // The run that the button opens is older than a check that began and has none.
  const isLatest = !lastCheck?.error || !!lastCheck.runId;
  const lastError = state === 'error' && !notCompared.length ? lastCheck?.error : undefined;
  const triedAgain = lastError === CHECK_NOT_FINISHED && monitor.enabled && !notChecked ? ` ${TRIED_AGAIN}` : '';
  // A check that is under way has begun already, and a monitor without any says it below.
  const isLeased = !!monitor.leasedUntil && new Date(monitor.leasedUntil).getTime() > nowDate.getTime();
  const startsSoon = runs.length > 0 && !notChecked && !isLeased && monitor.enabled && (!!alertState?.stop || !checkedSomething(runs[0]!) || isMonitorDue(monitor, nowDate));
  let waiting = 'Nothing has run yet.';
  if (!monitor.enabled) waiting += ' This monitor is paused, so resume it to start the first run.';
  else if (!notChecked) waiting += ' The first run starts within 15 minutes.';

  return page(
    problemTitle(problem, monitor.name),
    `<main class="wrap" id="main-content">
  <a class="back" href="/dashboard">All monitors</a>
  ${renderProblem(problem)}
  ${notChecked && !stop ? `<p class="notice">Not checked. ${escapeHtml(notChecked)} <a href="https://frontguard.dev/pricing">About paid plans</a></p>` : ''}
  ${notCompared.length ? `<p class="notice">${pagesNotCompared(notCompared, mayAnswer ? undefined : 'a reviewer saves')} ${howToSave(toSave, !monitor.enabled)}</p>` : ''}
  ${stop ? `<p class="form-error">${escapeHtml(stopNotice(stop.reason, noMonitoring))}${noMonitoring ? ' <a href="https://frontguard.dev/pricing">About paid plans</a>' : ''}</p>` : ''}
  ${pagesCutOff({ results: lastResults, monitorId: monitor.id }).map((note) => `<p class="notice">${note}</p>`).join('')}
  ${lastError ? `<p class="form-error">The last check failed. ${escapeHtml(lastError)}${triedAgain}${lastCheck!.runId ? ` <a href="/dashboard/runs/${encodePathSegment(lastCheck!.runId)}">Look at that run</a>` : ''}</p>` : ''}
  ${snoozeBanner}
  ${hasChannel(monitor) ? '' : '<p class="notice">Nobody is alerted about this monitor. <a href="#alerts">Add an email address or a Slack webhook</a></p>'}
  <div class="head">
    <div><h1>${escapeHtml(monitor.name)}</h1><p><a class="mono site" href="${escapeHtml(monitor.url)}" rel="noreferrer">${escapeHtml(monitor.url)}</a></p></div>
    <form class="inline" method="post" action="/dashboard/monitors/${id}/toggle">${hiddenCsrf}<input type="hidden" name="enabled" value="${monitor.enabled ? 0 : 1}"/><input type="hidden" name="from" value="monitor"/><button type="submit" id="toggle-${id}">${monitor.enabled ? 'Pause' : 'Resume'}</button></form>
    ${latest ? `<a class="btn primary" href="/dashboard/runs/${encodePathSegment(latest.runId!)}">See the ${isLatest ? 'latest' : 'last finished'} run</a>` : ''}
  </div>
  <dl class="facts">
    <div><dt>Result</dt><dd>${monitorResult(state, notCompared.length)}</dd></div>
    <div><dt>Stability</dt><dd>${outcomes.length ? renderFlakeBadge(flakeScore(outcomes)) : 'Not known yet'}</dd></div>
    <div${monitor.routes.length > 3 ? ' class="wide"' : ''}><dt>Pages</dt><dd class="mono">${renderPages(monitor.routes)}</dd></div>
    <div><dt>Checks</dt><dd>${notChecked ? 'Stopped' : !monitor.enabled ? 'Paused' : `Every ${interval(monitor.intervalMinutes)}${startsSoon ? '. The next check starts within 15 minutes.' : ''}`}</dd></div>
  </dl>
  ${renderStrip(ofThisAddress, nowDate)}

  <section class="section"><h2>Run timeline</h2>
  ${timeline.length ? table(['When', 'Result', 'Regressions', 'Attempts', '<span class="sr">Screenshots</span>'], timeline) : `<p class="empty">${waiting}</p>`}
  ${runs.length ? `<p><a class="back" style="margin-top:0" href="/dashboard/monitors/${id}/history">All checks, with filters</a></p>` : ''}</section>

  <section class="section" id="alerts"><h2>Alerts</h2>
    <form class="sheet" method="post" action="/dashboard/monitors/${id}/alerts">
      ${hiddenCsrf}
      <div class="fields">${alertFields('alert', value, problem)}</div>
      <div class="actions"><button type="submit" id="save-alerts"${savedNow === 'alerts' ? ' aria-describedby="alerts-saved"' : ''}>Save alerts</button>${savedNow === 'alerts' ? '<span id="alerts-saved" class="badge ok" role="status">Saved</span>' : ''}</div>
    </form>
  </section>

  <section class="section"><h2>Quiet time</h2>
    <p>No alerts for a while, for example during a release.${monitor.enabled && !notChecked ? ' The checks go on.' : ''}</p>
    <form method="post" action="/dashboard/monitors/${id}/snooze" class="actions">
      ${hiddenCsrf}
      <label for="snooze-hours">Hours</label>
      <input id="snooze-hours" name="hours" type="number" value="${escapeHtml(typed.hours ?? '24')}" min="0" max="720" required style="width:7rem"${hours.attributes}/>
      <button type="submit" id="snooze"${savedNow === 'snooze' ? ' aria-describedby="snooze-saved"' : ''}>Snooze alerts</button>
      ${savedNow === 'snooze' ? `<span id="snooze-saved" class="badge ok" role="status">${isSnoozed ? `No alerts until ${escapeHtml(dateTime(alertState!.snoozedUntil!))}` : 'Alerts are on'}</span>` : ''}
      ${hours.notes}
    </form>
  </section>
</main>`,
    { current: 'monitors', csrfToken: security?.csrfToken },
  );
}

const SHOT_TYPES = [
  ['baseline', 'Baseline'],
  ['current', 'Current'],
  ['diff', 'Difference'],
] as const;

/**
 * Renders the screenshot comparison page for a run. Groups screenshots by
 * route + viewport + browser; each group shows baseline | current | diff
 * side by side. When `sessioned` is true the page becomes interactive: each
 * group has a select checkbox feeding a sticky "Accept N baselines" bulk
 * action, and the diff thumbnail links to the full-screen diff viewer.
 *
 * Image `src` URLs point at the session-authed `/dashboard/screenshots/...`
 * route (not the `/v1` guard).
 *
 * @param runId       - The run id.
 * @param screenshots - Screenshot metadata for the run.
 * @param opts        - Optional interactive features and run metadata.
 */
export function renderScreenshotComparison(
  runId: string,
  screenshots: ScreenshotRecord[],
  opts: {
    sessioned?: boolean;
    /** The answers that count, see `readAnswers`. */
    decisions?: ScreenshotDecision[];
    /** The answers of people who may not review the run any more. */
    lapsed?: ScreenshotDecision[];
    attachments?: RunAttachment[];
    run?: Run | null;
    csrfToken?: string;
    cspNonce?: string;
    problem?: FormProblem;
    /** What became of an answer that counts only in part. */
    notice?: string;
    /** What the person did just now, as a key of {@link DONE}. */
    done?: string;
    /** The monitor that made the run. */
    monitor?: Pick<Monitor, 'id' | 'name' | 'enabled'>;
    /** The pages of that monitor that wait until somebody saves a picture of them. */
    notCompared?: MonitorPage[];
    /** The run that has such pictures, if this person can open it. */
    toSave?: string;
    /** Why nothing can be saved here. `lastTry` is the run that the history of the monitor has instead of this one. */
    noUse?: { reason: string; lastTry?: string };
    /** Whether that monitor is paused. */
    paused?: boolean;
    /** False for a person whose role in the team does not let them answer. */
    mayAnswer?: boolean;
  } = {},
): string {
  const rid = escapeHtml(runId);
  const ridPath = encodePathSegment(runId);
  const sessioned = !!opts.sessioned;
  const canAnswer = sessioned && !opts.noUse && opts.mayAnswer !== false;
  const byShot = answerByShot(opts.decisions ?? []);
  const answerOf = (page: PagePictures) => (page.isChange ? answerTo(opts.noUse ? undefined : opts.run, page, byShot) : undefined);

  const groups = picturesOfRun(opts.run, screenshots);
  const approved = !!opts.run?.baselinesApproved && !opts.noUse;
  const toSave = groups.filter((group) => group.toSave);
  const changes = groups.filter((group) => group.isChange);
  /** The changes that somebody can accept. */
  const toAccept = changes.filter((group) => group.own);
  // Everything is new, so one button saves it all. Otherwise each picture is chosen by itself.
  const firstRun = toSave.length > 0 && changes.length === 0 && !approved && !toSave.some((group) => group.notCompared);

  const SAVED = 'saved as its baseline';
  const ALL_SAVED = 'Accepted as the new baselines';

  /** What this page can be answered with: a change, or its picture when it has nothing to be compared with. */
  const pick = (group: PagePictures, name: string): string => {
    const { isChange, own, toSave: picture } = group;
    if (!canAnswer || firstRun || !(isChange ? own : picture)) return '';
    const box = (field: string, id: string, label: string) =>
      `<label class="pick"><input type="checkbox" class="diff-select" autocomplete="off" data-answer="${answerOf(group) ?? ''}" name="${field}" value="${escapeHtml(id)}" form="bulk-approve-form" aria-label="${label}"/></label>`;
    return isChange ? box('diff_ids', askedAbout(group).id, `Select ${name}`) : box('save_ids', picture!.id, `Save ${name} as its baseline`);
  };

  const openGroups = toAccept.filter((group) => !answerOf(group));
  const open = openGroups.length;
  /** The pages without a change that can be saved, or are. */
  const others = groups.filter((group) => !group.isChange && (group.toSave || (approved && isSaved(opts.run, group))));
  const savedOthers = others.filter((group) => !group.toSave);
  const nSaved = approved ? groups.filter((group) => isSaved(opts.run, group)).length : 0;

  const groupsHtml = groups.map((group) => {
    const { shots, result, isChange } = group;
    const { route, viewport, browser } = shots[0]!;
    const decision = answerOf(group);
    const outcome = result && describeResult(result);
    const viewer = sessioned && isChange ? `/dashboard/runs/${ridPath}/diffs/${encodePathSegment(askedAbout(group).id)}` : '';
    const name = `${escapeHtml(isolate(route))} @ ${viewport}px`;

    // Without a change there is one picture to show, not a comparison with gaps.
    const types = isChange ? SHOT_TYPES : SHOT_TYPES.filter(([type]) => (pictureOf(group, 'current') ? type === 'current' : pictureOf(group, type)));
    const pictures = types.map(([type, label]) => {
      const shot = pictureOf(group, type);
      if (!shot) return `<figure><figcaption>${label}</figcaption><div class="none">None</div></figure>`;
      const img = `<img alt="${label} of ${name}" loading="lazy"${shot.width && shot.height ? ` width="${shot.width}" height="${shot.height}"` : ''} src="/dashboard/screenshots/${ridPath}/${encodePathSegment(shot.id)}/raw"/>`;
      return `<figure><figcaption>${label}</figcaption>${type === 'diff' && viewer ? `<a href="${viewer}">${img}</a>` : `<div class="pic">${img}</div>`}</figure>`;
    });

    return `<section class="group">
        <div class="group-head">
          <div class="group-title">${pick(group, name)}<h2><bdi>${breakable(escapeHtml(route))}</bdi> @ ${viewport}px</h2></div>
          ${browser ? `<span class="mute">${escapeHtml(browser)}</span>` : ''}
          ${outcome ? outcomeHtml(outcome) : ''}
          ${result?.classification ? `<span class="mute">AI answer: ${escapeHtml(result.classification)}</span>` : ''}
          ${decision ? `<span class="group-decision ${decision}">${decision}</span>` : ''}
          ${savedOthers.includes(group) || (open > 0 && approved && isSaved(opts.run, group)) ? `<span class="group-decision accepted">${SAVED}</span>` : ''}
          ${canAnswer && !firstRun && group.toSave ? '<span class="mute pick-hint">Select it to save this picture as its baseline</span>' : ''}
          ${viewer ? `<a class="btn" href="${viewer}">Look closer</a>` : ''}
        </div>
        <div class="film shots">${pictures.join('')}</div>
      </section>`;
  });

  const lapsed = openGroups.filter((group) => opts.lapsed?.some(({ screenshotId }) => screenshotId === askedAbout(group).id)).length;
  const withoutPicture = groups.filter((group) => !group.own && !group.notCompared && !(approved && isSaved(opts.run, group)));
  // An error has its reason next to its name already.
  const lostResults = opts.run ? resultsWithoutPictures(opts.run, groups).filter((result) => !isResultError(result)) : [];
  const lost = [...withoutPicture.map(pictureName), ...lostResults.map((result) => nameOfResult(opts.run!, result))];
  // Answered in full, but one was accepted and never saved. That can be an answer from before December 2026.
  const forgotten =
    open === 0 ? groups.filter((group) => answerOf(group) === 'accepted' && !(approved && isSaved(opts.run, group)) && !withoutPicture.includes(group)).length : 0;
  const results = opts.run?.results ?? [];
  // A first run is stored as failed, because there was nothing to compare with.
  const nothingCompared = opts.run?.error === NO_COMPARISON_ERROR;
  const errors = results.filter(isResultError);
  const failed = opts.run?.status === 'failed' && !nothingCompared;
  // The CLI keeps pictures only of pages that differ.
  const alike = results.filter(
    (r) => r.status === 'pass' && !screenshots.some((s) => pageOf(s) === pageOf(r) && (!r.browser || s.browser === r.browser)),
  ).length;
  const missing = !screenshots.length && (results.length === 0 || alike + errors.length < results.length);
  const dock = !canAnswer
    ? ''
    : toAccept.length || (toSave.length && !firstRun)
      ? `<form id="bulk-approve-form" class="film dock" method="post" action="/dashboard/runs/${ridPath}/approve">
    ${csrfInput(opts.csrfToken)}
    <span class="dock-q">${toAccept.length ? 'Meant to look like this?' : 'Which ones look right?'}</span>
    <span id="bulk-count" role="status">0 selected</span>
    <div class="actions">
      ${approved ? `<button type="submit" form="take-back-form">Take back ${count(nSaved, 'saved page')}</button>` : ''}
      <button type="button" id="select-all">Select all</button>
      <button type="submit" class="primary">${toAccept.length ? 'Accept selected' : 'Save as baselines'}</button>
    </div>
  </form>${approved ? `<form id="take-back-form" method="post" action="/dashboard/runs/${ridPath}/take-back">${csrfInput(opts.csrfToken)}</form>` : ''}`
      : firstRun
        ? `<form class="film dock" method="post" action="/dashboard/runs/${ridPath}/approve">
    ${csrfInput(opts.csrfToken)}<input type="hidden" name="whole_run" value="1"/>
    <span class="dock-q">Does everything look right?</span>
    <span>Later runs are compared with these screenshots.</span>
    <div class="actions"><button type="submit" class="primary">Save as baselines</button></div>
  </form>`
        : approved && screenshots.length > 0
          ? `<form class="film dock" method="post" action="/dashboard/runs/${ridPath}/take-back">
    ${csrfInput(opts.csrfToken)}
    <span>${nSaved === groups.length ? 'Later runs are compared with these screenshots.' : `Later runs are compared with what is ${SAVED}.`}</span>
    <div class="actions"><button type="submit">Take back${nSaved === groups.length ? '' : ` ${count(nSaved, 'saved page')}`}</button></div>
  </form>`
          : '';

  const busy = opts.run?.status === 'queued' || opts.run?.status === 'running';
  const unsaved = approved && toSave.length > 0 && open === 0;
  // Of a change without any picture there is only a result.
  const total = changes.length + lostResults.filter(isChange).length;
  const saved = approved ? changes.filter((group) => isSaved(opts.run, group)).length : 0;
  const rejected = changes.filter((group) => answerOf(group) === 'rejected').length;
  let lead: string | undefined;
  if (open > 0) lead = `${count(open, 'change')} to look at`;
  else if (approved && screenshots.length > 0 && !unsaved && saved === total) lead = ALL_SAVED;
  else if (saved > 0 || unsaved) {
    lead = [
      ...(saved > 0 ? [ofChanges(saved, total, 'the new baseline', 'the new baselines')] : []),
      ...(unsaved ? [`${count(toSave.length, 'page')} without a saved baseline`] : []),
    ].join(', ');
  } else if (rejected > 0 && forgotten === 0) lead = ofChanges(rejected, total, 'rejected');
  else if (toAccept.length > 0) lead = 'Every change has an answer';
  else if (total > 0 && !missing) lead = `${count(total, 'change')} without a new screenshot`;
  // The rest of the title is about the changes, and about the pages that are not saved.
  if (lead && lead !== ALL_SAVED && !unsaved && savedOthers.length > 0) {
    const pages = others.every((group) => group.result && isNewPage(group.result)) ? 'new page' : 'page';
    lead += `, ${savedOthers.length < others.length ? `${savedOthers.length} of ` : ''}${count(others.length, pages)} saved`;
  }
  // Every page that was not compared counts, unless its picture was saved since or the title has it already.
  const isDone = (result: RunResult) => {
    const group = groups.find((other) => other.result === result);
    return approved && group?.shots.some((shot) => shot.type === 'current') && (unsaved || !group.toSave);
  };
  const verdict =
    missing && !busy && !failed
      ? 'No screenshots'
      : opts.run
        ? runTitle(opts.run, { lead, errors: errors.filter((result) => !isDone(result)).length, ...(approved ? { added: 0 } : {}) })
        : (lead ?? count(groups.length, 'page'));
  // What happened, when the pictures do not say it, and how to go on.
  const again = opts.monitor ? monitorTriesAgain(opts.monitor) : 'Then start the run again.';
  const site = opts.run ? `<span class="mono">${escapeHtml(opts.run.url)}</span>` : 'the site';
  // An answer changes no check that has ended, so the pull request stays blocked until the check runs again.
  const { github } = opts.run ?? {};
  const checks = github && `https://github.com/${encodeURIComponent(github.owner)}/${encodeURIComponent(github.repo)}/${github.prNumber ? `pull/${github.prNumber}/checks` : `commit/${encodeURIComponent(github.commitSha ?? '')}`}`;
  const notes = [
    ...(opts.mayAnswer === false && !opts.noUse && !busy && (open > 0 || toSave.length > 0) ? [`<p>${ONLY_REVIEWERS}</p>`] : []),
    ...(opts.noUse && !busy
      ? [`<p class="notice">${opts.noUse.lastTry ? `The monitor tried this check again, so nothing can be saved here. <a href="/dashboard/runs/${encodePathSegment(opts.noUse.lastTry)}">Look at the last try</a>` : opts.noUse.reason}</p>`]
      : []),
    ...(canAnswer && open > 0 && toAccept.length > 1
      ? [`<p>Accepted changes become baselines once every change has an answer.${nSaved > 0 ? ` Pages marked “${SAVED}” are baselines already.` : ''}</p>`]
      : []),
    ...(canAnswer && lapsed > 0
      ? [`<p class="notice">${lapsed === 1 ? 'One was' : `${lapsed} were`} answered by somebody who may not review any more, so ${lapsed === 1 ? 'it needs' : 'they need'} another answer.</p>`]
      : []),
    ...(canAnswer && !busy && !missing && lost.length > 0
      ? [`<p class="notice">${pagesWithoutPicture(lost, startAgain(opts.monitor))}</p>`]
      : []),
    ...(canAnswer && forgotten > 0
      ? [`<p class="notice">${count(forgotten, 'accepted change')} ${forgotten === 1 ? 'is' : 'are'} not saved as a baseline. Accept ${forgotten === 1 ? 'it' : 'them'} again to save ${forgotten === 1 ? 'it' : 'them'}.</p>`]
      : []),
    ...(approved && checks && runVerdict(opts.run!).conclusion === 'failure'
      ? [`<p class="notice">The result on GitHub stays as it was. <a href="${escapeHtml(checks)}" rel="noreferrer">Run the check again on GitHub</a> to compare with the baselines you saved.</p>`]
      : []),
    ...(busy
      ? [`<p>Most runs take one to five minutes. <a href="/dashboard/runs/${ridPath}">Look again</a></p>`]
      : failed
        ? [
            `<p class="form-error">${escapeHtml(opts.run?.error ?? 'It stopped without a reason.')}</p>`,
            `<p>Check that ${site} opens in a browser. ${again}</p>`,
          ]
        : missing
          ? ['<p>No screenshots of this run are stored. Start a new run to see the pages as they are now.</p>']
          : []),
    ...(opts.notCompared?.length
      ? [`<p class="notice">${pagesNotCompared(opts.notCompared, opts.mayAnswer === false ? 'a reviewer saves' : undefined)}${firstRun || (opts.mayAnswer === false && opts.toSave === runId) ? '' : ` ${opts.toSave === runId ? 'Select the pictures below that look right and save them.' : howToSave(opts.toSave, !!opts.paused)}`}</p>`]
      : []),
    ...[...pagesInError(errors.filter((result) => !isDone(result))), ...pagesNotChecked(opts.run ?? {}), ...(opts.run ? pagesCutOff({ ...opts.run, monitorId: opts.monitor?.id }) : [])].map((note) => `<p class="notice">${note}</p>`),
    ...(alike > 0 && !missing
      ? [`<p class="same">${alike < results.length ? `${count(alike, 'page')} look${alike === 1 ? 's' : ''} the same. ` : ''}Pages without a difference keep no screenshots.</p>`]
      : []),
  ];
  const links = [
    ...(sessioned && opts.run?.reportHtml ? [`<a class="btn" href="/dashboard/runs/${ridPath}/report">Open the full report</a>`] : []),
    ...(sessioned && opts.attachments?.length
      ? [`<a class="btn" href="/dashboard/runs/${ridPath}/attachments">${count(opts.attachments.length, 'attachment')}</a>`]
      : []),
  ];
  const facts = opts.run
    ? `<dl class="facts">
    <div class="wide"><dt>Site</dt><dd class="mono">${escapeHtml(opts.run.url)}</dd></div>
    <div class="wide"><dt>Run</dt><dd>${runOutcomeBadge(opts.run, countWaiting(opts.run, opts.notCompared ?? []))}</dd></div>
    <div><dt>Started</dt><dd><time datetime="${escapeHtml(opts.run.createdAt)}">${escapeHtml(dateTime(opts.run.createdAt))}</time></dd></div>
    <div><dt>Name</dt><dd class="mono">${rid}</dd></div>
  </dl>`
    : '';

  const bulkScript = sessioned
    ? `${scriptOpen(opts.cspNonce)}
(function(){
  function updateCount(){
    var n = document.querySelectorAll('.diff-select:checked').length;
    var el = document.getElementById('bulk-count');
    if (el) el.textContent = n + ' selected';
  }
  // The browser would put ticks back by position, on other pages when one was saved. So they are kept by name, and
  // with the answer that the page had: a tick from before a "no" would turn it into a yes.
  function nameOf(b){ return b.value + ' ' + b.dataset.answer; }
  function keep(isSent){${opts.problem ? ' return;' : ''} // Not on a page that answers a form: with a state of its own the browser would ask for it with GET.
    var picked = isSent ? [] : Array.from(document.querySelectorAll('.diff-select:checked')).map(nameOf);
    history.replaceState({ picked: picked }, '');
  }
  var kept = (history.state && history.state.picked) || [];
  document.querySelectorAll('.diff-select').forEach(function(b){ b.checked = kept.indexOf(nameOf(b)) >= 0; });
  updateCount();
  document.addEventListener('change', function(e){
    if (e.target && e.target.classList && e.target.classList.contains('diff-select')) { updateCount(); keep(); }
  });
  var sa = document.getElementById('select-all');
  if (sa) sa.addEventListener('click', function(){
    var boxes = document.querySelectorAll('.diff-select');
    var allOn = Array.prototype.every.call(boxes, function(b){ return b.checked; });
    boxes.forEach(function(b){ b.checked = !allOn; });
    updateCount();
    keep();
  });
  // Room for each picture until it is there. Without it the boxes move away under the pointer.
  document.querySelectorAll('.shots img').forEach(function(img){
    var box = img.parentNode;
    if (img.complete && img.naturalWidth) return;
    function fail(){
      var none = document.createElement('div');
      none.className = 'none';
      none.textContent = 'Not loaded';
      // As much room as the picture has, so nothing below it moves.
      if (img.width && img.getAttribute('height')) none.style.minHeight = Math.min(460, box.clientWidth * img.getAttribute('height') / img.getAttribute('width')) + 'px';
      box.classList.remove('waiting');
      box.replaceChildren(none);
    }
    // It can have failed before this script ran. A lazy one that has not started is complete too, but has no address yet.
    if (img.complete && img.currentSrc) return fail();
    box.classList.add('waiting');
    img.addEventListener('load', function(){ box.classList.remove('waiting'); });
    img.addEventListener('error', fail);
  });
  var bulkForm = document.getElementById('bulk-approve-form');
  if (bulkForm) bulkForm.addEventListener('submit', function(e){
    var n = document.querySelectorAll('.diff-select:checked').length;
    if (n > 0) return;
    e.preventDefault();
    document.getElementById('bulk-count').textContent = 'Select a ${toAccept.length ? 'change' : 'screenshot'} first';
  });
  // The other button has a form of its own, so that Enter in a box never presses it.
  var dock = document.querySelector('form.dock');
  if (dock) document.addEventListener('submit', function(e){
    if (e.defaultPrevented) return;
    dock.classList.add('busy');
    // As long as the same answer is not sent again, see \`once\` in routes/dashboard.ts.
    setTimeout(function(){ dock.classList.remove('busy'); }, 10000);
    if (e.target === bulkForm) keep(true);
  });
  // Printing starts to load the pictures further down, but no browser waits long for them. So the paper says what is missing.
  var note = document.createElement('p'), printing = false;
  note.className = 'notice';
  // Also those that failed, which are gone from the page.
  var all = Array.from(document.images);
  function sayMissing(){
    var late = all.filter(function(i){ return !i.complete; }).length;
    if (!printing || late === 0) return note.remove();
    note.textContent = late + ' of ' + all.length + (all.length === 1 ? ' screenshot' : ' screenshots') + (late === 1 ? ' was' : ' were') + ' still loading. Close this and print again to see ' + (late === 1 ? 'it.' : 'them all.');
    document.querySelector('.group').before(note);
  }
  window.addEventListener('beforeprint', function(){ printing = true; sayMissing(); });
  window.addEventListener('afterprint', function(){
    printing = false;
    sayMissing();
    // For the next try. Before printing this would end the short wait of Chrome for lazy pictures.
    document.querySelectorAll('img[loading]').forEach(function(i){ i.loading = 'eager'; });
  });
  ['load', 'error'].forEach(function(type){ document.addEventListener(type, function(){ if (printing) sayMissing(); }, true); });
})();
</script>`
    : '';

  return page(
    problemTitle(opts.problem, 'Screenshots of a run'),
    `<main class="wrap" id="main-content">
  ${opts.monitor ? `<a class="back" href="/dashboard/monitors/${encodePathSegment(opts.monitor.id)}">${escapeHtml(opts.monitor.name)}</a>` : '<a class="back" href="/dashboard">All monitors</a>'}
  ${renderProblem(opts.problem)}
  <div class="head"><div><h1 id="title" tabindex="-1">${titleHtml(verdict)}</h1></div>${links.length ? `<div class="actions" style="flex:0 1 auto">${links.join('')}</div>` : ''}</div>
  ${renderPartly(opts.notice)}${renderDone(opts.done)}
  ${facts || `<p class="mute">Run <code>${rid}</code></p>`}
  ${notes.join('\n')}
  ${groupsHtml.join('\n')}
  ${dock}
  ${bulkScript}
</main>`,
    sessioned ? { csrfToken: opts.csrfToken } : undefined,
  );
}

// ---------------------------------------------------------------------------
// Per-monitor history view (Task 15.1)
// ---------------------------------------------------------------------------

/** Filter parameters for the history view. */
export interface HistoryFilters {
  status?: 'all' | EntryState;
  attempts?: 'all' | 'first-try' | 'retried';
  sort?: 'newest' | 'oldest';
  /** Only checks that began before this time. */
  before?: string;
}

/** How many checks a page of the history covers. */
export const HISTORY_PAGE = 100;
/** The pages of a monitor that are listed at once, and the other ones behind a button. */
const PAGES_AT_ONCE = 12;

/**
 * Renders a page of the history of a monitor. Each row shows status, attempts, and a link to the
 * run. Filterable by status + retry state; sortable newest/oldest.
 *
 * Filtering and sorting happen in the renderer so the route can pass the raw run list — keeps the
 * store API simple. A list longer than {@link HISTORY_PAGE} means that there are older ones.
 */
export function renderMonitorHistory(
  monitor: Monitor,
  found: MonitorRun[],
  filters: HistoryFilters = {},
  now = new Date(),
  security?: RenderSecurityOptions,
  outcomes: Outcomes = found.filter(checkedSomething),
): string {
  const status = filters.status ?? 'all';
  const attempts = filters.attempts ?? 'all';
  const sort = filters.sort ?? 'newest';
  const id = encodePathSegment(monitor.id);

  const runs = found.slice(0, HISTORY_PAGE);
  let filtered = runs.slice();
  if (status !== 'all') filtered = filtered.filter((r) => stateOfEntry(r) === status);
  if (attempts === 'first-try') filtered = filtered.filter((r) => r.attempts === 1);
  if (attempts === 'retried') filtered = filtered.filter((r) => r.attempts > 1);

  filtered.sort((a, b) => {
    const t = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    return sort === 'newest' ? -t : t;
  });

  const link = (change: HistoryFilters): string => {
    const all = { status, attempts, sort, before: filters.before, ...change };
    return escapeHtml(`?${new URLSearchParams(Object.entries(all).filter((entry): entry is [string, string] => Boolean(entry[1])))}`);
  };
  function chipLink(group: 'status' | 'attempts', value: string, label: string): string {
    const active = (group === 'status' ? status : attempts) === value;
    return `<a${active ? ' aria-current="true"' : ''} href="${link({ [group]: value })}">${escapeHtml(label)}</a>`;
  }
  const oldest = found.length > HISTORY_PAGE ? runs.at(-1)!.createdAt : undefined;
  const covered = `${filters.before ? '' : oldest ? 'the last ' : runs.length > 1 ? 'all ' : ''}${count(runs.length, 'check')}${filters.before ? ` before ${escapeHtml(dateTime(filters.before))}` : ''}`;
  const turns = [
    filters.before ? `<a class="btn" href="${link({ before: undefined })}">Newest checks</a>` : '',
    oldest ? `<a class="btn" href="${link({ before: oldest })}">Older checks</a>` : '',
  ].join('');

  const rows = filtered.map(
    (r) => `<tr role="row">
        ${cell('When', whenOf(monitor, r, now))}
        ${cell('Result', statusBadge(stateOfEntry(r)))}
        ${cell('Regressions', String(r.regressionsCount))}
        ${cell('Attempts', `${r.attempts}${r.attempts > 1 ? ' <span class="mute">retried</span>' : ''}`)}
        ${checkCell(r)}
      </tr>`,
  );

  return page(
    `${monitor.name} history`,
    `<main class="wrap" id="main-content">
  <a class="back" href="/dashboard/monitors/${id}">${escapeHtml(monitor.name)}</a>
  <div class="head"><div><h1>Run history</h1><p class="on-paper">${escapeHtml(monitor.name)}, ${escapeHtml(monitor.url)}</p>${outcomes.length ? `<p>Stability across last ${count(outcomes.length, 'run')}: ${renderFlakeBadge(flakeScore(outcomes))}</p><p class="mute">It drops when a run fails, and a little when a page needed a second try.</p>` : ''}</div></div>
  ${filters.before ? '' : renderStrip(filtered.filter((r) => isOfThisAddress(monitor, r)), now)}
  <div class="filters">
    <div role="group" aria-label="Result"><span>Result</span>
    ${chipLink('status', 'all', 'All')}
    ${chipLink('status', 'passed', 'Passed')}
    ${chipLink('status', 'regression', 'Regression')}
    ${chipLink('status', 'error', 'Error')}
    ${chipLink('status', 'not-checked', 'Not checked')}</div>
    <div role="group" aria-label="Attempts"><span>Attempts</span>
    ${chipLink('attempts', 'all', 'All')}
    ${chipLink('attempts', 'first-try', 'First try')}
    ${chipLink('attempts', 'retried', 'Retried')}</div>
    <div><a href="${link({ sort: sort === 'newest' ? 'oldest' : 'newest' })}">Show ${sort === 'newest' ? 'oldest' : 'newest'} first</a></div>
  </div>
  ${rows.length ? `<p class="mute">${rows.length === runs.length ? `${covered[0]!.toUpperCase()}${covered.slice(1)}` : `${rows.length} of ${covered}`}</p>` : ''}
  ${rows.length ? table(['When', 'Result', 'Regressions', 'Attempts', '<span class="sr">Screenshots</span>'], rows) : `<p class="empty">${runs.length ? runs.length === 1 ? `The only check${filters.before ? ` before ${escapeHtml(dateTime(filters.before))}` : ''} does not match these filters.` : `None of ${filters.before ? `the ${covered}` : covered.replace(/^all /, 'the ')} match these filters.` : filters.before ? `No checks before ${escapeHtml(dateTime(filters.before))}.` : 'Nothing has run yet.'}</p>`}
  ${turns ? `<div class="actions" style="margin-top:var(--s6)">${turns}</div>` : ''}
</main>`,
    { current: 'monitors', csrfToken: security?.csrfToken },
  );
}

// ---------------------------------------------------------------------------
// Diff viewer (Task 15.3)
// ---------------------------------------------------------------------------

const monitorTriesAgain = (monitor: Pick<Monitor, 'enabled'>): string =>
  monitor.enabled ? 'The monitor tries again at its next check.' : 'The monitor is paused, so resume it to try again.';
/** How to get the screenshots that are missing. Whoever does not own the monitor of the run is told of the run. */
const startAgain = (monitor?: Pick<Monitor, 'enabled'>): string => (monitor ? monitorTriesAgain(monitor) : 'Start the run again.');

/** A neighbour diff used for prev/next navigation in the viewer. */
export interface DiffNeighbour {
  id: string;
  route: string;
  viewport: number;
}

/** Inputs for the diff viewer page. */
export interface DiffViewerData {
  runId: string;
  /** The screenshot that an answer about this change is kept with. It has the page, the size and the browser. */
  about: ScreenshotRecord;
  /** Each of the three can be missing, because it was not stored. */
  diff?: ScreenshotRecord;
  baseline?: ScreenshotRecord;
  current?: ScreenshotRecord;
  prev?: DiffNeighbour;
  next?: DiffNeighbour;
  /** What the run says about this page and size. */
  result?: RunResult;
  /** The id of the change to go to after an answer. Without one it is the run. */
  nextOpen?: string;
  /** What was answered about this change, as a sentence. */
  answer?: string;
  /** The new screenshot of this change was not stored, so nobody can accept it. */
  hasNoPicture?: boolean;
  /** The monitor that made the run, when it is that of the person. */
  monitor?: Pick<Monitor, 'enabled'>;
  masks: IgnoreMask[];
  /** Why no answer changes anything, if that is so. */
  noUse?: string;
  /** False for a person whose role in the team does not let them answer, or ignore a region. */
  mayAnswer?: boolean;
  mayIgnore?: boolean;
  csrfToken?: string;
  cspNonce?: string;
  /** What the person did just now, as a key of {@link DONE}. */
  done?: string;
}

/**
 * Renders the full-screen diff viewer with overlay/heatmap/swipe toggle,
 * opacity/swipe slider, ignore regions (drawn with mouse, pen or finger, or typed
 * as numbers), and keyboard shortcuts (A/R/I/←/→; the letters can be switched off). The inline script sends answers and
 * regions with fetch, so a problem is shown without leaving the page. Without scripts the two answers are form buttons.
 */
export function renderDiffViewer(data: DiffViewerData): string {
  const ridPath = encodePathSegment(data.runId);
  const didPath = encodePathSegment(data.about.id);
  const route = escapeHtml(data.about.route);
  const viewport = data.about.viewport;
  const browser = escapeHtml(data.about.browser);
  const outcome = data.result && describeResult(data.result);
  const currentUrl = data.current
    ? `/dashboard/screenshots/${ridPath}/${encodePathSegment(data.current.id)}/raw`
    : '';
  const baselineUrl = data.baseline
    ? `/dashboard/screenshots/${ridPath}/${encodePathSegment(data.baseline.id)}/raw`
    : '';
  const diffUrl = data.diff ? `/dashboard/screenshots/${ridPath}/${encodePathSegment(data.diff.id)}/raw` : '';
  const canSwipe = !!data.baseline && !!data.current;
  const modes = [...(data.diff ? ['Overlay', 'Heatmap'] : []), ...(canSwipe ? ['Swipe'] : [])];
  const [stageName, stageUrl] = data.current ? ['Current', currentUrl] : data.diff ? ['Difference', diffUrl] : ['Baseline', baselineUrl];
  const changePath = `/dashboard/runs/${ridPath}/diffs/${didPath}`;

  const prevLink = data.prev
    ? `<a href="/dashboard/runs/${ridPath}/diffs/${encodePathSegment(data.prev.id)}" class="btn">Previous</a>`
    : '<span class="disabled" title="No previous diff">Previous</span>';
  const nextLink = data.next
    ? `<a href="/dashboard/runs/${ridPath}/diffs/${encodePathSegment(data.next.id)}" class="btn">Next</a>`
    : '<span class="disabled" title="No next diff">Next</span>';

  const masksJson = safeJsonForScript(
    data.masks.map((m) => ({ id: m.id, x: m.x, y: m.y, width: m.width, height: m.height, label: m.label ?? '' })),
  );

  const picture = (label: string, url: string) =>
    `<figure><figcaption>${label}</figcaption>${url ? `<div class="pic"><img alt="${label}" src="${url}"/></div>` : '<div class="none">None</div>'}</figure>`;
  const main = `<main class="wrap viewer" id="main-content">
  <div class="viewer-head">
    <a class="back" href="/dashboard/runs/${ridPath}">Back to the run</a>
    <div class="viewer-title"><h1 id="title" tabindex="-1"><bdi>${breakable(route)}</bdi></h1><span class="mute">${viewport}px, ${browser}</span>${outcome ? ` ${outcomeHtml(outcome)}` : ''}
    <nav class="nav-arrows" aria-label="Changes in this run">${prevLink}${nextLink}</nav></div>
  </div>
  <div class="viewer-toolbar">
    ${modes.length ? `<fieldset class="seg" aria-label="How to compare">
      ${modes.map((mode, i) => `<label><input type="radio" name="mode" value="${mode.toLowerCase()}"${i === 0 ? ' checked' : ''}/>${mode}</label>`).join('\n      ')}
    </fieldset>
    <label class="slide"><span id="slider-name">Strength</span><input type="range" id="stage-slider" min="0" max="100" value="50"/></label>` : ''}
    <button type="button" id="paint" aria-expanded="false" aria-controls="region-form"${data.mayIgnore === false ? ' hidden' : ''}>Ignore a region <kbd>I</kbd></button>
    <label class="switch"${data.mayAnswer === false && data.mayIgnore === false ? ' hidden' : ''}><input type="checkbox" id="keys-on" checked/>Letter keys</label>
  </div>

  <form id="region-form" class="sheet" tabindex="-1" aria-label="Ignore a region" hidden>
    <p id="region-help">Draw a rectangle on the picture, or enter it here in pixels of the screenshot. Later comparisons of <bdi>${breakable(route)}</bdi> at ${viewport}px in this project or site skip it.</p>
    <div class="fields narrow section" style="margin-top:var(--s4)">
      <div><label for="region-x">Left</label><input id="region-x" name="x" type="number" min="0" step="1" required aria-describedby="region-help"/></div>
      <div><label for="region-y">Top</label><input id="region-y" name="y" type="number" min="0" step="1" required/></div>
      <div><label for="region-width">Width</label><input id="region-width" name="width" type="number" min="1" step="1" required/></div>
      <div><label for="region-height">Height</label><input id="region-height" name="height" type="number" min="1" step="1" required/></div>
    </div>
    <div class="actions">
      <button type="submit" class="primary">Save region</button>
      <button type="button" id="region-cancel">Cancel</button>
    </div>
  </form>

  <div class="viewer-stage" id="stage">
    <p id="stage-note" class="stage-note" role="status"></p>
    <div class="stage-inner" id="stage-inner">
      ${canSwipe ? `<div id="baseline-pane" class="pane off"><img id="swipe-base-img" data-name="baseline" alt="Baseline" src="${baselineUrl}"/></div>` : ''}
      <div id="base-pane" class="pane"><img id="base-img" data-name="${stageName.toLowerCase()}" alt="${stageName}" src="${stageUrl}"/></div>
      ${data.diff ? `<div id="diff-overlay" class="pane diff-overlay"><img data-name="difference" alt="" src="${diffUrl}"/></div>` : ''}
      ${canSwipe ? `<div id="seam" class="layer seams" aria-hidden="true" hidden><div class="seam"><div><span>Baseline</span><span>Current</span></div>${MARK}</div></div>` : ''}
      <div id="mask-layer" class="layer"></div>
    </div>
  </div>

  <div class="film shots">${picture('Baseline', baselineUrl)}${picture('Current', currentUrl)}${picture('Difference', diffUrl)}</div>

  ${data.noUse || data.mayAnswer === false
    ? `<div class="film dock"><span>${data.noUse ?? ONLY_REVIEWERS}</span>${!data.noUse && data.answer ? `<span id="viewer-answer">${data.answer}</span>` : ''}<span id="viewer-status" role="status"></span></div>`
    : `<form class="film dock" method="post">
    ${csrfInput(data.csrfToken)}
    <span${data.hasNoPicture ? '' : ' class="dock-q"'}>${data.hasNoPicture ? pagesWithoutPicture([data.about], startAgain(data.monitor)) : 'Meant to look like this?'}</span>
    <span id="viewer-status" role="status">${doneText(data.done) && `${doneText(data.done)} This is the next change.`}</span>
    ${data.answer ? `<span id="viewer-answer">${data.answer}</span>` : ''}
    <div class="actions">
      <button type="submit" id="reject" formaction="${changePath}/reject">No, it’s a bug <kbd>R</kbd></button>
      ${data.hasNoPicture ? '' : `<button type="submit" id="approve" formaction="${changePath}/accept" class="primary">Yes, accept it <kbd>A</kbd></button>`}
    </div>
  </form>`}
</main>

${scriptOpen(data.cspNonce)}
(function(){
  var runId = ${safeJsonForScript(data.runId)};
  var diffId = ${safeJsonForScript(data.about.id)};
  var route = ${safeJsonForScript(data.about.route)};
  var viewport = ${safeJsonForScript(data.about.viewport)};
  var prevHref = ${data.prev ? safeJsonForScript(`/dashboard/runs/${encodeURIComponent(data.runId)}/diffs/${encodeURIComponent(data.prev.id)}`) : 'null'};
  var nextHref = ${data.next ? safeJsonForScript(`/dashboard/runs/${encodeURIComponent(data.runId)}/diffs/${encodeURIComponent(data.next.id)}`) : 'null'};
  var openHref = ${data.nextOpen ? safeJsonForScript(`/dashboard/runs/${encodeURIComponent(data.runId)}/diffs/${encodeURIComponent(data.nextOpen)}`) : 'null'};
  var existingMasks = ${masksJson};
  var csrfToken = ${safeJsonForScript(data.csrfToken ?? '')};
  var csrfHeader = ${safeJsonForScript(CSRF_HEADER)};

  function csrfHeaders(){
    var h = {};
    if (csrfToken) h[csrfHeader] = csrfToken;
    return h;
  }

  var stage = document.getElementById('stage');
  var inner = document.getElementById('stage-inner');
  var overlay = document.getElementById('diff-overlay');
  var maskLayer = document.getElementById('mask-layer');
  var baseImg = document.getElementById('base-img');
  var basePane = document.getElementById('base-pane');
  var baselinePane = document.getElementById('baseline-pane');
  var seam = document.getElementById('seam');
  var slider = document.getElementById('stage-slider');
  var currentMode = ${safeJsonForScript(modes[0]?.toLowerCase() ?? '')};

  // One geometry for every way to compare: the stage is as wide as the widest picture and as high as the highest, and
  // each picture has the same scale and starts at the top left. A page can be captured wider than its window, and the
  // difference is as large as the larger of the two.
  var images = Array.from(inner.querySelectorAll('img'));
  var size = { width: viewport, height: 600 };
  function measure(){
    var there = images.filter(function(img){ return img.naturalWidth > 0; });
    var failed = images.filter(function(img){ return img.complete && !img.naturalWidth; });
    if (there.length) {
      size.width = Math.max.apply(null, there.map(function(img){ return img.naturalWidth; }));
      size.height = Math.max.apply(null, there.map(function(img){ return img.naturalHeight; }));
      inner.style.setProperty('--wide', size.width + 'px');
      there.forEach(function(img){ img.style.width = (img.naturalWidth / size.width * 100) + '%'; });
    }
    // Paper shows the pictures side by side, also at one scale.
    var shots = document.querySelector('.shots');
    shots.style.setProperty('--wide', size.width + 'px');
    shots.style.setProperty('--slim', size.width / size.height);
    shots.querySelectorAll('img').forEach(function(img){
      if (img.naturalWidth) img.style.setProperty('--share', img.naturalWidth / size.width);
    });
    failed.forEach(function(img){ img.hidden = true; });
    var isLoading = there.length + failed.length < images.length;
    stage.classList.toggle('loading', isLoading);
    var names = failed.map(function(img){ return img.dataset.name; }).join(' and ');
    var text = isLoading ? 'Loading' : names && 'The ' + (failed.length > 2 ? '' : names + ' ') + (failed.length > 1 ? 'pictures' : 'picture') + ' could not be loaded. Reload the page to try again.';
    var note = document.getElementById('stage-note');
    if (note.textContent !== text) note.textContent = text;
    renderMasks();
  }
  images.forEach(function(img){
    img.addEventListener('load', measure);
    img.addEventListener('error', measure);
  });
  document.querySelectorAll('.shots img').forEach(function(img){
    function say(){
      var none = document.createElement('div');
      none.className = 'none';
      none.textContent = 'Not loaded';
      img.parentNode.replaceWith(none);
    }
    if (img.complete && !img.naturalWidth) say();
    else img.addEventListener('error', say);
    img.addEventListener('load', measure);
  });

  // The handle of the seam stays above the question, whose height depends on the window and the size of the text.
  var dock = document.querySelector('.dock');
  new ResizeObserver(function(){
    stage.style.setProperty('--dock', (getComputedStyle(dock).position === 'sticky' ? dock.offsetHeight : 0) + 'px');
  }).observe(dock);

  function addBox(m, className){
    var d = document.createElement('div');
    d.className = className;
    d.style.left = (m.x / size.width * 100) + '%';
    d.style.top = (m.y / size.height * 100) + '%';
    d.style.width = (m.width / size.width * 100) + '%';
    d.style.height = (m.height / size.height * 100) + '%';
    if (m.label) d.title = m.label;
    maskLayer.appendChild(d);
  }

  function renderMasks(){
    if (!maskLayer) return;
    while (maskLayer.firstChild) maskLayer.removeChild(maskLayer.firstChild);
    existingMasks.forEach(function(m){ addBox(m, 'mask'); });
    var draft = painting && readRegion();
    if (draft) addBox(draft, 'mask draft');
  }

  // Mode toggle: overlay vs heatmap vs swipe + slider control.
  function applyMode(){
    if (!currentMode) return;
    var val = Number(slider.value);
    document.getElementById('slider-name').textContent = currentMode === 'swipe' ? 'Position' : 'Strength';
    if (overlay) overlay.classList.remove('diff-overlay', 'heatmap');
    if (seam) seam.hidden = currentMode !== 'swipe';
    stage.classList.toggle('swiping', currentMode === 'swipe');
    // Out of sight they keep their place, so the stage has one size for every way to compare.
    if (overlay) overlay.classList.toggle('off', currentMode === 'swipe');
    if (baselinePane) baselinePane.classList.toggle('off', currentMode !== 'swipe');
    if (currentMode === 'swipe') {
      // Each on its own side only, or a longer one would show below the other.
      baselinePane.style.clipPath = 'inset(0 ' + (100 - val) + '% 0 0)';
      basePane.style.clipPath = 'inset(0 0 0 ' + val + '%)';
      seam.style.setProperty('--seam', val + '%');
    } else {
      basePane.style.clipPath = '';
      overlay.classList.add(currentMode === 'heatmap' ? 'heatmap' : 'diff-overlay');
      overlay.style.opacity = String(val / 100);
    }
  }

  document.querySelectorAll('input[name=mode]').forEach(function(r){
    r.addEventListener('change', function(){
      currentMode = r.value;
      applyMode();
    });
  });
  if (slider) {
    slider.addEventListener('input', applyMode);
    // The seam follows the pointer as well. A finger may be about to scroll the page, so touch waits for a sideways move.
    var drag = null;
    var follow = function(e){
      var box = inner.getBoundingClientRect();
      slider.value = String(Math.max(0, Math.min(100, (e.clientX - box.left) / box.width * 100)));
      applyMode();
    };
    inner.addEventListener('pointerdown', function(e){
      // Two fingers zoom.
      if (e.isPrimary === false) drag = null;
      if (currentMode !== 'swipe' || painting || e.button > 0 || e.isPrimary === false) return;
      drag = { x: e.clientX, y: e.clientY, isStarted: e.pointerType === 'mouse' };
      if (inner.setPointerCapture && e.pointerId !== undefined) inner.setPointerCapture(e.pointerId);
      e.preventDefault();
      if (drag.isStarted) follow(e);
    });
    inner.addEventListener('pointermove', function(e){
      if (!drag) return;
      drag.isStarted = drag.isStarted || Math.abs(e.clientX - drag.x) > Math.abs(e.clientY - drag.y);
      if (drag.isStarted) follow(e);
    });
    ['pointerup', 'pointercancel'].forEach(function(type){ inner.addEventListener(type, function(){ drag = null; }); });
  }

  // Ignore regions. The number fields hold the region; drawing on the image fills them in.
  var painting = false, dragStart = null;
  var paintButton = document.getElementById('paint');
  var regionForm = document.getElementById('region-form');
  var fields = {};
  ['x', 'y', 'width', 'height'].forEach(function(name){ fields[name] = document.getElementById('region-' + name); });

  function readRegion(){
    var region = {};
    for (var name in fields) {
      if (fields[name].value === '') return null;
      region[name] = Number(fields[name].value);
    }
    return region.width > 0 && region.height > 0 ? region : null;
  }
  function setPaintMode(on){
    painting = on;
    dragStart = null;
    regionForm.hidden = !on;
    paintButton.setAttribute('aria-expanded', String(on));
    stage.classList.toggle('painting', on);
    maskLayer.style.pointerEvents = on ? 'auto' : 'none';
    if (on) {
      setStatus('');
      if (!readRegion()) {
        // Start in the middle, so the region can be adjusted with the keyboard alone.
        var w = baseImg.naturalWidth || viewport, h = baseImg.naturalHeight || 600;
        fields.width.value = String(Math.round(w / 4));
        fields.height.value = String(Math.round(Math.min(h, 800) / 4));
        fields.x.value = String(Math.round(w * 3 / 8));
        fields.y.value = String(Math.round(Math.min(h, 800) * 3 / 8));
      }
      // A finger draws on the picture. A number field would open the keyboard over it.
      var touch = matchMedia('(pointer: coarse)').matches;
      (touch ? regionForm : fields.x).focus();
      // The picture is below the form, and most of it has to be in view to draw on it.
      if (touch) regionForm.scrollIntoView();
    } else {
      paintButton.focus();
    }
    renderMasks();
  }

  paintButton.addEventListener('click', function(){ setPaintMode(!painting); });
  document.getElementById('region-cancel').addEventListener('click', function(){ setPaintMode(false); });
  regionForm.addEventListener('input', renderMasks);
  regionForm.addEventListener('keydown', function(e){ if (e.key === 'Escape') setPaintMode(false); });
  regionForm.addEventListener('submit', function(e){
    e.preventDefault();
    var region = readRegion();
    if (!region) return;
    var body = new URLSearchParams({ run: runId, route: route, viewport: String(viewport) });
    for (var name in region) body.set(name, String(region[name]));
    send('/dashboard/masks', body).then(function(j){
      if (!j) return;
      existingMasks.push(j.mask);
      for (var field in fields) fields[field].value = '';
      setPaintMode(false);
      setStatus('Region saved. The next run skips it.');
    });
  });

  // Pointer events cover mouse, pen and touch.
  function pointAt(e){
    var rect = maskLayer.getBoundingClientRect();
    var scale = rect.width / size.width || 1;
    return {
      x: Math.max(0, Math.min(e.clientX - rect.left, rect.width || Infinity)) / scale,
      y: Math.max(0, Math.min(e.clientY - rect.top, rect.height || Infinity)) / scale,
    };
  }
  maskLayer.addEventListener('pointerdown', function(e){
    if (!painting || e.button > 0) return;
    dragStart = pointAt(e);
    if (maskLayer.setPointerCapture && e.pointerId !== undefined) maskLayer.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  maskLayer.addEventListener('pointermove', function(e){
    if (!painting || !dragStart) return;
    var p = pointAt(e);
    var w = Math.round(Math.abs(p.x - dragStart.x)), h = Math.round(Math.abs(p.y - dragStart.y));
    if (w < 4 || h < 4) return; // a tap, not a rectangle
    fields.x.value = String(Math.round(Math.min(p.x, dragStart.x)));
    fields.y.value = String(Math.round(Math.min(p.y, dragStart.y)));
    fields.width.value = String(w);
    fields.height.value = String(h);
    renderMasks();
  });
  ['pointerup', 'pointercancel'].forEach(function(type){
    maskLayer.addEventListener(type, function(){ dragStart = null; });
  });

  // One request at a time. The buttons keep the focus, so they are not disabled.
  var busy = false;
  var answers = [document.getElementById('approve'), document.getElementById('reject')].filter(Boolean);
  var senders = answers.concat(regionForm.querySelector('[type=submit]'));
  function setBusy(on){
    busy = on;
    senders.forEach(function(b){ b.setAttribute('aria-busy', String(on)); b.setAttribute('aria-disabled', String(on)); });
  }

  function setStatus(text){
    var status = document.getElementById('viewer-status');
    status.textContent = text;
    // In a very low window the bar with this line waits at the end of the page.
    if (text && text !== 'Saving' && getComputedStyle(status.closest('.dock')).position === 'static') status.scrollIntoView({ block: 'nearest' });
  }

  // Answers with the JSON of a successful request. Says what went wrong otherwise.
  function send(path, body){
    if (busy) return Promise.resolve(null);
    setBusy(true);
    setStatus('Saving');
    try { sessionStorage.setItem('fg-sent', Date.now()); } catch (e) {}
    return fetch(path, { method: 'POST', headers: csrfHeaders(), credentials: 'same-origin', body: body })
      .then(function(r){
        return r.json().catch(function(){ return {}; }).then(function(j){
          if (r.ok) { setBusy(false); setStatus(''); return j; }
          throw new Error(r.status === 401 ? 'You are signed out. Sign in in another tab, then try again.' : j.error || 'HTTP ' + r.status);
        });
      })
      .catch(function(err){
        setBusy(false);
        // Only a request that reached nothing ends with a TypeError, and each browser words it in its own way.
        setStatus('Not saved: ' + (err instanceof TypeError ? 'no connection. Check it, then try again.' : err.message));
        return null;
      });
  }
  function decide(decision){
    send('/dashboard/runs/' + encodeURIComponent(runId) + '/diffs/' + encodeURIComponent(diffId) + '/' + decision)
      .then(function(j){
        if (!j) return;
        setBusy(true);
        setStatus('Saved');
        location.href = (openHref || '/dashboard/runs/' + encodeURIComponent(runId)) + '?done=answered#title';
      });
  }
  function approve(){ if (document.getElementById('approve')) decide('accept'); }
  function reject(){ if (answers.length) decide('reject'); }
  // Without this script the buttons send the form.
  answers.forEach(function(button){
    button.addEventListener('click', function(e){ e.preventDefault(); (button.id === 'approve' ? approve : reject)(); });
  });

  // Speech input and a hand that slips can both press single letters, so they can be switched off.
  var keysSwitch = document.getElementById('keys-on');
  function useKeys(on){
    keysSwitch.checked = on;
    document.getElementById('main-content').classList.toggle('no-keys', !on);
  }
  try { useKeys(localStorage.getItem('frontguard-keys') !== 'off'); } catch (e) { useKeys(true); }
  keysSwitch.addEventListener('change', function(){
    useKeys(keysSwitch.checked);
    try { localStorage.setItem('frontguard-keys', keysSwitch.checked ? 'on' : 'off'); } catch (e) { /* It counts for this page only. */ }
  });

  document.addEventListener('keydown', function(e){
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    // A phone hides the switch, and then speech input could answer a change with nothing to stop it.
    if (keysSwitch.checked && getComputedStyle(keysSwitch.parentNode).display !== 'none' && /^[arxi]$/i.test(e.key)) {
      // A key that is held would answer the next change too, which nobody has seen.
      if (e.repeat) return;
      // After a click on a view, the slider or a box that has the focus. Only a field for text or numbers needs the letters.
      if (e.target.matches('input:not([type=radio], [type=range], [type=checkbox]), textarea, select')) return;
      if (e.key === 'a' || e.key === 'A') approve();
      else if (/^[rx]$/i.test(e.key)) reject();
      else if (!paintButton.hidden) { e.preventDefault(); setPaintMode(!painting); }
    } else if (/input|textarea|select/i.test(e.target.tagName)) {
      return;
    } else if (e.key === 'ArrowLeft' && prevHref) location.href = prevHref;
    else if (e.key === 'ArrowRight' && nextHref) location.href = nextHref;
    else if (e.key === 'Escape' && painting) setPaintMode(false);
  });

  applyMode();
  measure();
})();
</script>`;

  return page(`${isolate(data.about.route)} at ${data.about.viewport}px`, main, { csrfToken: data.csrfToken });
}

// ---------------------------------------------------------------------------
// Masks settings page (Task 15.5)
// ---------------------------------------------------------------------------

/** The regions that comparisons skip. */
export function renderMasksSettings(
  masks: IgnoreMask[],
  now = new Date(),
  security?: RenderSecurityOptions,
  projectNames: Record<string, string> = {},
  done?: string,
  isDeletable: (mask: IgnoreMask) => boolean = () => true,
  isViewer = false,
): string {
  const rows = masks.map((m) => {
    // Where the region is, on a page drawn as wide as the swatch.
    const pct = (n: number, of: number) => `${Math.min(100, (n / of) * 100).toFixed(1)}%`;
    const height = Math.max((m.viewport * 2) / 3, m.y + m.height);
    // A page can be wider than its window. The region stays on the swatch.
    const left = pct(m.x, m.viewport);
    const where = `left:min(${left}, 100% - 4px);max-width:calc(100% - ${left});top:min(${pct(m.y, height)}, 100% - 4px);width:${pct(m.width, m.viewport)};height:${pct(m.height, height)};min-width:4px;min-height:4px`;
    return `<li>
        <span class="swatch" aria-hidden="true"><i style="${where}"></i></span>
        <span class="what"><strong class="mono"><bdi>${breakable(escapeHtml(m.route))}</bdi></strong>${m.label ? ` ${escapeHtml(m.label)}` : ''}<br/><span class="mute nums">${m.width}×${m.height}px, ${m.x} from the left and ${m.y} from the top, on ${m.viewport}px screens. For ${m.scope ? escapeHtml(projectNames[m.scope] ?? m.scope) : 'all your sites'}. Added ${relativeTime(m.createdAt, now)}.</span></span>
        ${isDeletable(m) ? `<a class="btn" href="/dashboard/settings/masks/${encodePathSegment(m.id)}/delete" aria-label="Delete the region on ${escapeHtml(isolate(m.route))} at ${m.x}, ${m.y}">Delete</a>` : ''}
      </li>`;
  });
  return page('Ignored regions', `<main class="wrap" id="main-content">
  <div class="head"><div><h1 id="title" tabindex="-1">Ignored regions</h1><p>Comparisons skip these parts of a page, such as a clock or an ad. To add one, open a change and choose “Ignore a region”.${isViewer ? ' In a team where you are a viewer, you cannot.' : ''}</p></div></div>
  ${renderDone(done)}
  ${rows.length ? `<ul class="lines">${rows.join('\n')}</ul>` : '<p class="empty">No ignored regions yet.</p>'}
</main>`, { current: 'regions', csrfToken: security?.csrfToken });
}

/**
 * The API keys of a person. `created` is a key that was made just now, and the only time it can be read.
 */
export function renderApiKeys(
  keys: ApiKeyRecord[],
  now = new Date(),
  security?: RenderSecurityOptions,
  { created, problem, done }: { created?: { name: string; apiKey: string }; problem?: FormProblem; done?: string } = {},
): string {
  const rows = keys.map((k) => {
    const used = k.lastUsedAt ? `last used ${relativeTime(k.lastUsedAt, now)}` : 'never used';
    const made = relativeTime(k.createdAt, now);
    return `<li>
        <span class="what"><strong>${escapeHtml(k.name)}</strong><br/><span class="mute nums">Created ${made}, ${used}</span></span>
        <a class="btn" href="/dashboard/settings/keys/${keyId(k.keyHash)}/delete" aria-label="Revoke ${escapeHtml(k.name)}, created ${made}">Revoke</a>
      </li>`;
  });
  const list = rows.length ? `<ul class="lines">${rows.join('\n')}</ul>` : '<p class="empty">You have no API keys.</p>';
  const name = described(problem, 'name', 'key-name', 'Say where you use it, so that you know later which one to revoke.');
  const add =
    keys.length >= MAX_KEYS_PER_USER
      ? `<p class="notice section">You have ${keys.length} keys, which is as many as an account can have. Revoke one to create another.</p>`
      : `<details class="add section"${keys.length === 0 || problem ? ' open' : ''}><summary>Create a key</summary>
    <form class="sheet" method="post" action="/dashboard/settings/keys">
      ${csrfInput(security?.csrfToken)}
      <div class="fields"><div><label for="key-name">Name</label><input id="key-name" name="name" required maxlength="100" autocomplete="off" value="${escapeHtml(problem?.values?.name ?? '')}" placeholder="CI"${name.attributes}/>${name.notes}</div></div>
      <div class="actions"><button type="submit" class="primary">Create key</button></div>
    </form></details>`;
  const fresh = created
    ? `<section class="sheet new-key" aria-labelledby="new-key-title">
    <h2 id="new-key-title" tabindex="-1" autofocus>Copy your new key now</h2>
    <p>This is the key for ${escapeHtml(created.name)}. It is not shown again, so keep it like a password.</p>
    <p><code id="new-key">${escapeHtml(created.apiKey)}</code></p>
    <div class="actions"><button type="button" class="primary" id="copy-key">Copy</button><a class="btn" href="/dashboard/settings/keys">I have saved it</a><span id="copy-status" role="status"></span></div>
  </section>
  ${scriptOpen(security?.cspNonce)}
  // Loading this page again must not send the form again, which would create another key.
  history.replaceState(null, '', location.pathname);
  var again;
  document.getElementById('copy-key').addEventListener('click', async function () {
    var button = this;
    var key = document.getElementById('new-key');
    var status = document.getElementById('copy-status');
    try {
      await navigator.clipboard.writeText(key.textContent);
      // On the button too, because the text next to it can be below the window of a phone.
      status.className = 'sr';
      status.textContent = button.textContent = 'Copied';
      clearTimeout(again);
      again = setTimeout(function () { button.textContent = 'Copy'; }, 2000);
    } catch (err) {
      getSelection().selectAllChildren(key);
      status.className = '';
      status.textContent = 'Your browser did not allow it. The key is selected, so copy it yourself.';
      status.scrollIntoView({ block: 'nearest' });
    }
  });
  </script>`
    : '';
  return page(problemTitle(problem, 'API keys'), `<main class="wrap" id="main-content">
  ${renderProblem(problem)}
  <div class="head"><div><h1 id="title" tabindex="-1">API keys</h1><p>The command line, CI and the apps for GitHub, Slack, Vercel and Netlify use a key to act for you. If a key may have leaked, revoke it.</p></div></div>
  ${renderDone(done)}
  ${fresh}
  ${list}
  ${created ? '' : add}
</main>`, { current: 'keys', csrfToken: security?.csrfToken });
}

/** The files that a run kept. */
export function renderRunAttachments(runId: string, attachments: RunAttachment[], security?: RenderSecurityOptions): string {
  const ridPath = encodePathSegment(runId);
  const items = attachments.map(
    (a) => `<li>
        <span class="what"><a class="mono" href="/dashboard/runs/${ridPath}/attachments/${encodePathSegment(a.id)}/download">${escapeHtml(a.name)}</a><br/><span class="mute">${escapeHtml(attachmentLabel(a.kind))}${a.sizeBytes ? `, ${formatBytes(a.sizeBytes)}` : ''}</span></span>
      </li>`,
  );
  return page('Attachments', `<main class="wrap" id="main-content">
  <a class="back" href="/dashboard/runs/${ridPath}">Back to the run</a>
  <div class="head"><div><h1>Attachments</h1><p>Traces, page snapshots and logs that were kept during run <code>${escapeHtml(runId)}</code>.</p></div></div>
  ${items.length ? `<ul class="lines">${items.join('\n')}</ul>` : '<p class="empty">No attachments for this run.</p>'}
</main>`, { csrfToken: security?.csrfToken });
}

/** Human-readable byte size. */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
