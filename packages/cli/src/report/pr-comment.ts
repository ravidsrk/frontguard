/**
 * The pull request comment, as Markdown.
 *
 * It answers what a reviewer asks, in this order: did it pass, what changed,
 * and what do I do now. Everything else is folded away or left to the report.
 *
 * Page names, selectors, errors and model text come from the app under test,
 * so all of them are escaped here.
 *
 * @module report/pr-comment
 */

import type { AccessibilityViolation, DiffResult, DiffStatus, RunResult } from '../core/types.js';
import { isHttpUrl } from '../discovery/story-url.js';
import { arePushedByAction, beforePush, pushCommand } from '../storage/baseline-state.js';
import { cleanCommentKey } from '../utils/comment-key.js';
import { redact } from '../utils/redact.js';
import { approveInCiUrl, setupNote } from '../utils/approve.js';
import { formatDeltaPct, formatPerfValue, oneLineError, plural } from '../utils/text.js';
import { captureName, captureVariant } from './html-shot.js';
import { formatPercent, formatSeconds } from './html-util.js';
import { cutPagesNote, notCheckedGroups, runFailed, sharedError, tally, textSnapshotNote, verdict, verdictNote } from './verdict.js';

/**
 * The hidden line that finds the comment again on the next run. Two jobs on one
 * pull request need different keys, or the second one replaces the first
 * one's comment.
 */
export function commentMarker(key: string | undefined): string {
  const name = cleanCommentKey(key);
  return name ? `<!-- frontguard-report:${name} -->` : '<!-- frontguard-report -->';
}

/** GitHub stops at 65,536 characters. */
const MAX_COMMENT_SIZE = 60_000;
/** Longer lists are for the report. */
const MAX_ROWS = 30;
const MAX_SHOTS = 10;

// ---------------------------------------------------------------------------
// Safe Markdown
// ---------------------------------------------------------------------------

function escapeHtml(text: string): string {
  return redact(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Plain words. Nothing in them becomes a tag, a link, bold, a new column, a mention or a reference to an issue. */
function words(text: string): string {
  // Our own commands stay as they are: an invisible character in them would be pasted into a terminal.
  // Other code could come from the tested page, and a stray backtick before it would make it plain text.
  return text.split(OUR_COMMAND).map((part, i) => {
    if (i % 2) return part;
    // Inside backticks a backslash would show.
    return safe(part).split(/(`[^`]*`)/).map((piece, n) => (n % 2 ? piece : piece.replace(/[*_~]/g, '\\$&'))).join('');
  }).join('');
}

const OUR_COMMAND = /(`npx -p @frontguard\/cli frontguard [a-z -]+`)/;

/** Text that may use bold and lists, such as a note of a model. */
function safe(text: string): string {
  return redact(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/([\\[\]|])/g, '\\$1')
    .replace(/@(?=[a-zA-Z0-9-])/g, '@\u200b')
    // GitHub makes a link of a bare address too. The text can come from the tested page.
    .replace(/:(?=\/\/)/g, ':\u200b')
    .replace(/\bwww(?=\.)/gi, '$&\u200b')
    .replace(/(^|\W)#(?=\d)/g, '$1#\u200b');
}

function quote(text: string): string {
  return safe(text)
    .split(/\r?\n/)
    // A line that starts with a slash could run another bot's command.
    .map((line) => `> ${line.replace(/^(\s*\/)/, '$1\u200b')}`)
    .join('\n');
}

const longestRun = (text: string): number => Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));

/** Inline code. A longer fence keeps backticks inside it literal. */
function code(raw: string): string {
  const text = redact(raw).replace(/[\r\n]+/g, ' ')
    // In a table a bar needs a backslash, and a backslash before it would undo that.
    .replace(/\\(?=\|)/g, '\\\u200b')
    .replace(/\|/g, '\\|');
  const fence = '`'.repeat(longestRun(text) + 1);
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${text}${pad}${fence}`;
}

function codeBlock(raw: string, language = ''): string {
  const text = redact(raw);
  const fence = '`'.repeat(Math.max(3, longestRun(text) + 1));
  return `${fence}${language}\n${text}\n${fence}`;
}

/** The first few names as code, and how many are left. */
function names(all: Iterable<string>, max = 3): string {
  const list = [...new Set(all)];
  const more = list.length > max ? ` and ${list.length - max} more` : '';
  return `${list.slice(0, max).map(code).join(', ')}${more}`;
}

function table(head: string[], rows: string[][], max = MAX_ROWS): string {
  const line = (cells: string[]): string => `| ${cells.join(' | ')} |`;
  const more = rows.length > max ? `\n\nAnd ${rows.length - max} more. The report has them all.` : '';
  return `${[line(head), line(head.map(() => ':---')), ...rows.slice(0, max).map(line)].join('\n')}${more}`;
}

/** A line to click. `summary` is HTML, `body` is Markdown. */
function fold(summary: string, body: string, open = false): string {
  return `<details${open ? ' open' : ''}>\n<summary>${summary}</summary>\n\n${body}\n\n</details>`;
}

// ---------------------------------------------------------------------------
// Where things are
// ---------------------------------------------------------------------------

/** The page of this run on GitHub, if there is one. */
function runPage(): string | undefined {
  const { GITHUB_SERVER_URL: server, GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: id } = process.env;
  const url = `${server}/${repo}/actions/runs/${id}`;
  return server && repo && /^\d+$/.test(id ?? '') && isHttpUrl(url) ? url : undefined;
}

/** How to get to the report. The workflow and the Action keep it as an artifact, on github.com only. */
function openReport(result: RunResult, key: string): string {
  const run = runPage();
  if (run?.startsWith('https://github.com/')) {
    return `download \`frontguard-report${key && `-${key}`}\` from [this run](${run}#artifacts) and open \`report.html\`.`;
  }
  return `open \`report.html\` in ${code(result.config.outputDir)}${run ? ` of [this run](${run})` : ''}.`;
}

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

// ---------------------------------------------------------------------------
// What changed
// ---------------------------------------------------------------------------

/** Worst first. */
const ORDER: DiffStatus[] = ['regression', 'error', 'new', 'flaky', 'changed', 'pass'];

/** Joined with a no-break space, because a phone would put the mark on a line of its own. */
const NBSP = '\u00a0';

function mark(diff: DiffResult | undefined, saved = false): string {
  switch (diff?.status) {
    case 'regression': return `✘${NBSP}${formatPercent(diff.diffPercentage)}`;
    case 'changed': return `⚠${NBSP}${formatPercent(diff.diffPercentage)}`;
    case 'error': return `✘${NBSP}error`;
    case 'new': return `★${NBSP}${saved ? 'saved' : 'new'}`;
    case 'flaky': return `~${NBSP}flaky`;
    case 'pass': return '✓';
    default: return '';
  }
}

interface Row {
  label: string;
  /** False when the row is only one browser or mode of its page. */
  wholePage: boolean;
  shots: DiffResult[];
}

/** One row per page. Browsers and modes get their own rows, so none hides another. */
function pageRows(result: RunResult): Row[] {
  const rows = new Map<string, Row>();
  for (const diff of result.diffs) {
    const extra = captureVariant(diff, result);
    const key = JSON.stringify([diff.route.path, ...extra]);
    const row = rows.get(key) ?? {
      label: [code(diff.route.path), ...extra.map(words)].join(', '),
      wholePage: extra.length === 0,
      shots: [],
    };
    row.shots.push(diff);
    rows.set(key, row);
  }
  // The same order as in the report.
  const worst = (row: Row): number => Math.min(...row.shots.map((d) => ORDER.indexOf(d.status)));
  const largest = (row: Row): number => Math.max(...row.shots.map((d) => d.diffPercentage));
  return [...rows.values()].sort((a, b) => worst(a) - worst(b) || largest(b) - largest(a));
}

const rowMatches = (row: Row): boolean => row.shots.every((d) => d.status === 'pass');

/** The elements that changed, or why a page could not be compared. */
function whatChanged(row: Row): string {
  const elements = row.shots.flatMap((d) => (d.clusters ?? []).flatMap((c) => c.targetSelector ?? []));
  const limits = new Set(row.shots.filter((d) => d.design && d.status === 'changed').map((d) => `The tolerance for the design is ${Number((d.design!.tolerance * 100).toFixed(4))}%`));
  const errors = new Set(row.shots.filter((d) => d.status === 'error').map((d) => shorten(oneLineError(d.error ?? ''))));
  return [names(elements), ...limits, ...[...errors].map(words)].filter(Boolean).join('. ');
}

function shorten(text: string, max = 300): string {
  return text.length > max ? `${text.slice(0, max).replace(/[\ud800-\udbff]$/, '')}…` : text;
}

function changes(result: RunResult): string {
  const rows = pageRows(result).filter((row) => !rowMatches(row));
  if (rows.length === 0) return '';
  const widths = [...new Set(rows.flatMap((row) => row.shots.map((d) => d.viewport)))].sort((a, b) => a - b);
  const details = rows.map(whatChanged);
  const hasDetails = details.some(Boolean);
  const list = table(
    ['Page', ...widths.map((width) => `${width}${NBSP}px`), ...(hasDetails ? ['What changed'] : [])],
    rows.map((row, i) => [
      row.label,
      ...widths.map((width) => mark(row.shots.find((d) => d.viewport === width), result.baselineUpdate)),
      ...(hasDetails ? [details[i]!] : []),
    ]),
  );
  // Without these, "✘ 0.4%" near "⚠ 5.2%" looks like a mistake.
  const sizes = (status: DiffStatus): number[] =>
    result.diffs.filter((d) => d.status === status && !d.ssimOverride && !d.design).map((d) => d.diffPercentage);
  const notes = [
    ...(Math.min(...sizes('regression')) < Math.max(...sizes('changed'))
      ? ['A smaller change can still fail, when its pixels are packed into one spot.']
      : []),
    ...(result.diffs.some((d) => d.status === 'changed' && d.ssimOverride)
      ? ['A change over the limit still passes when the shapes are the same and no color changed clearly.']
      : []),
  ];
  return [list, notes.join(' ')].filter(Boolean).join('\n\n');
}

function notChecked(result: RunResult): string {
  return notCheckedGroups(result)
    .map(({ count, pages, hint }) => fold(count, `${names(pages, 100)}.${hint && ` ${hint.replace('--all-routes', '`--all-routes`')}`}`))
    .join('\n\n');
}

function matchingPages(result: RunResult): string {
  const all = pageRows(result);
  const rows = all.filter(rowMatches);
  if (rows.length === 0) return '';
  const max = 100;
  const more = rows.length > max ? ` and ${rows.length - max} more` : '';
  const wholePages = rows.every((row) => row.wholePage);
  const what = plural(rows.length, wholePages ? 'page' : 'combination');
  const matches = rows.length === 1 ? 'matches' : 'match';
  return fold(
    `${what} ${rows.length === all.length ? 'checked' : matches}`,
    `${rows.slice(0, max).map((row) => row.label).join(wholePages ? ', ' : '; ')}${more}`,
  );
}

// ---------------------------------------------------------------------------
// One shot
// ---------------------------------------------------------------------------

function pictures(diff: DiffResult, result: RunResult): string {
  // This provider returns links to the run, not to pictures.
  if (result.config.imageUpload?.provider === 'github-artifacts') return '';
  const images = ([
    [diff.design ? 'Design' : 'Baseline', diff.baselineImageUrl],
    ['Current', diff.currentImageUrl],
    ['Changed pixels', diff.diffImageUrl],
  ] as const).filter((image): image is [typeof image[0], string] => image[1] !== undefined && isHttpUrl(image[1]));
  if (images.length === 0) return '';
  // Three of these fit side by side in a comment.
  const width = images.length === 3 ? 220 : 330;
  const cells = images.map(([name, url]) => {
    const src = escapeHtml(url);
    return `<td valign="top"><a href="${src}"><img src="${src}" width="${width}" alt="${name}"></a></td>`;
  });
  return `<table>\n<tr>${images.map(([name]) => `<th>${name}</th>`).join('')}</tr>\n<tr>${cells.join('')}</tr>\n</table>`;
}

const LOOKS_LIKE = {
  regression: 'a regression',
  intentional: 'an intended change',
  content_update: 'a content update',
};

const percent = (confidence: number): string => `${Math.round(confidence * 100)}%`;

function modelNote(diff: DiffResult): string {
  const ai = diff.aiAnalysis;
  if (!ai) return diff.aiError ? `The AI note is missing. ${words(shorten(oneLineError(diff.aiError)))}` : '';
  const advice = ai.suggestedFix && !diff.suggestedFix ? `\n${ai.suggestedFix}` : '';
  return `**AI note:** looks like ${LOOKS_LIKE[ai.classification] ?? words(ai.classification)}, ${percent(ai.confidence)} sure. This is advice. Pixels decide the result.\n\n${quote(`${ai.explanation}${advice}`)}`;
}

function suggestedFix(diff: DiffResult): string {
  const fix = diff.suggestedFix;
  if (!fix) return '';
  const { verified, error } = diff.fixVerification ?? {};
  const state = verified === undefined
    ? 'Not tested yet.'
    : error ? `⚠ Not verified: ${words(shorten(oneLineError(error)))}`
    : verified ? '✓ Verified: with it, the page matches its baseline.' : '⚠ Not verified: the page still looks different with it.';
  const target = fix.target ? ` for ${code(fix.target)}` : '';
  return `**Suggested fix**${target}, ${percent(fix.confidence)} sure. ${state}\n\n${quote(fix.explanation)}\n\n${codeBlock(fix.patch, 'css')}`;
}

/** A page that changed and got slower in the same run is worth saying in one place. */
function speed(diff: DiffResult, result: RunResult): string {
  // The other result of this shot says it.
  if (diff.design) return '';
  const perf = result.perf?.find((p) =>
    p.route === diff.route.path && p.viewport === diff.viewport &&
    (p.browser ?? diff.browser) === diff.browser && p.mode === diff.mode);
  const over = (perf?.violations ?? []).map((v) => `${words(v.metric)} is ${formatPerfValue(v.actual, v.unit)}, over its budget of ${formatPerfValue(v.budget, v.unit)}`);
  const worse = (perf?.regressions ?? []).map((r) => `${words(r.metric)} went from ${formatPerfValue(r.previous, r.unit)} to ${formatPerfValue(r.current, r.unit)}`);
  return over.length + worse.length > 0 ? `**Performance:** ${[...over, ...worse].join(', ')}.` : '';
}

/** Pictures and notes. Without them, the table above has said it all. */
function shots(result: RunResult): string {
  const blocks = result.diffs
    .filter((d) => d.status !== 'pass' && d.status !== 'error')
    .sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status))
    .flatMap((diff) => {
      const note = diff.dimensionNote ? words(diff.dimensionNote) : '';
      const parts = [pictures(diff, result), modelNote(diff), suggestedFix(diff), note, speed(diff, result)].filter(Boolean);
      if (parts.length === 0) return [];
      const name = `<code>${escapeHtml(diff.route.path)}</code> at ${escapeHtml(captureName(diff, result))}`;
      return [{ summary: `${name}: ${mark(diff)}`, body: parts.join('\n\n') }];
    });
  // When the run fails, the first one is open, so there is something to see without a click.
  const shown = blocks.slice(0, MAX_SHOTS).map(({ summary, body }, i) => fold(summary, body, i === 0 && runFailed(result)));
  if (blocks.length > MAX_SHOTS) shown.push(`And ${blocks.length - MAX_SHOTS} more. The report has them all.`);
  return shown.join('\n');
}

// ---------------------------------------------------------------------------
// What to do
// ---------------------------------------------------------------------------

function nextSteps(result: RunResult, key: string): string {
  if (!runFailed(result) || result.baselineRefusal) return '';
  const { regressions, newPages } = result.summary;
  const { total } = tally(result);
  if (regressions + newPages === 0) return '';

  const picturesAbove = result.diffs.some((d) => pictures(d, result) !== '');
  const look = picturesAbove ? `They are above. For a closer look, ${openReport(result, key)}` : capital(openReport(result, key));
  const steps = newPages === total
    ? [
        `**Look at the screenshots.** ${look}`,
        `**Save them as your baselines.** If you already did that on your machine, share them with \`${pushCommand()}\`. If not, [here is how to make them in CI](${approveInCiUrl(result)}).`,
        '**Run this check again.**',
      ]
    : [
        `**Look at the pictures.** ${look}`,
        '**Is it a mistake?** Fix it and push. This comment updates itself.',
        `**Is it what you wanted?** [Here is how to save it as the new baseline](${approveInCiUrl(result)}). Then run this check again.`,
      ];
  return `#### What to do\n\n${steps.map((step, i) => `${i + 1}. ${step}`).join('\n')}`;
}

// ---------------------------------------------------------------------------
// Other checks
// ---------------------------------------------------------------------------

function judgements(result: RunResult): string {
  const rows = result.judgements ?? [];
  if (rows.length === 0) return '';
  const lines = rows.slice(0, MAX_ROWS).map((j) => {
    const name = `${code(j.route.path)} at ${j.viewport} px${j.mode ? `, ${words(j.mode)}` : ''}`;
    if (j.skipped) return `- ~ ${name}: skipped, the limit of model calls was reached`;
    if (j.error) return `- ✘ ${name}: ${words(shorten(oneLineError(j.error)))}`;
    const issues = j.issues.map((issue) => `\n  - ${words(issue.category)}: ${words(oneLineError(issue.description))}${issue.suggestion ? ` ${words(oneLineError(issue.suggestion))}` : ''}`);
    return `- ${j.pass ? '✓' : '⚠'} ${name}${j.cropped ? ` (only the top ${j.cropped.shownHeight} of ${j.cropped.pageHeight} px)` : ''}${issues.join('')}`;
  });
  if (rows.length > MAX_ROWS) lines.push(`- and ${rows.length - MAX_ROWS} more`);
  return lines.join('\n');
}

function performance(result: RunResult): string {
  const rows = (result.perf ?? []).flatMap((p) => {
    const page = [code(p.route), words(captureName(p, result))];
    return [
      ...p.violations.map((v) => [...page, words(v.metric), formatPerfValue(v.actual, v.unit), `budget ${formatPerfValue(v.budget, v.unit)}`]),
      ...(p.regressions ?? []).map((r) => [...page, words(r.metric), formatPerfValue(r.current, r.unit), `last run ${formatPerfValue(r.previous, r.unit)} (${formatDeltaPct(r.deltaPct)})`]),
    ];
  });
  if (rows.length === 0) return '';
  return fold(
    `Performance: ${plural(rows.length, 'problem')}`,
    table(['Page', 'Size', 'Metric', 'This run', 'Compared with'], rows),
    // It is what failed the run, so it should not need a click.
    result.perfBudgetFailed === true,
  );
}

/** One row per rule. The same button on ten pages is one problem to fix. */
function accessibility(result: RunResult): string {
  const rules = new Map<string, { violation: AccessibilityViolation; pages: string[]; elements: string[] }>();
  let count = 0;
  for (const audit of result.accessibility ?? []) {
    for (const violation of audit.violations) {
      count += 1;
      const rule = rules.get(violation.id) ?? { violation, pages: [], elements: [] };
      rule.pages.push(audit.route);
      rule.elements.push(...violation.nodes.map((node) => node.target.join(' ')));
      rules.set(violation.id, rule);
    }
  }
  if (count === 0) return '';
  const rows = [...rules.values()].map(({ violation: v, pages, elements }) => [
    isHttpUrl(v.helpUrl) ? `[${words(v.id)}](${encodeURI(v.helpUrl).replace(/\)/g, '%29')})` : words(v.id),
    words(String(v.impact)),
    words(v.help),
    names(elements),
    names(pages),
  ]);
  return fold(`Accessibility: ${plural(count, 'violation')}`, table(['Rule', 'Impact', 'What to do', 'Elements', 'Pages'], rows), result.accessibilityFailure !== undefined);
}

function overflow(result: RunResult): string {
  const rows = (result.horizontalOverflow ?? []).filter((row) => row.flagged);
  if (rows.length === 0) return '';
  return fold(
    `Horizontal overflow: ${plural(rows.length, 'page scrolls', 'pages scroll')} sideways`,
    table(['Page', 'Size', 'Too wide'], rows.map((row) => [code(row.route), `${row.viewport} px${row.mode ? `, ${words(row.mode)}` : ''}`, names(row.elements.map((el) => el.selector))])),
  );
}

function scripts(result: RunResult): string {
  const changed = result.thirdPartyScripts ?? [];
  const list = (what: 'added' | 'removed', word: string): string[] => {
    const pages = new Map<string, string[]>();
    for (const entry of changed) {
      for (const origin of entry[what]) pages.set(origin, [...(pages.get(origin) ?? []), entry.route]);
    }
    return [...pages].map(([origin, routes]) => `- ${word} ${code(origin)} on ${names(routes)}`);
  };
  const lines = [...list('added', 'Added'), ...list('removed', 'Removed')];
  return lines.length > 0 ? fold(`Third-party scripts: ${plural(lines.length, 'change')}`, lines.join('\n')) : '';
}

function textSnapshots(result: RunResult): string {
  const rows = (result.textSnapshots ?? []).filter((row) => row.status !== 'match');
  if (rows.length === 0) return '';
  const count = (status: string, what: string): string[] => {
    const { length } = rows.filter((row) => row.status === status);
    return length > 0 ? [`${length} ${what}`] : [];
  };
  return fold(
    `Text snapshots: ${[...count('mismatch', 'changed'), ...count('replaced', 'changed and saved'), ...count('new', 'new'), ...count('error', 'not compared')].join(', ')}`,
    `They do not change the pixel result.\n\n${table(
      ['Page', 'Size', 'Snapshot', 'Difference'],
      rows.map((row) => [code(row.route), `${row.viewport} px, ${words([row.browser, row.mode].filter(Boolean).join(', '))}`, textSnapshotNote(row), row.excerpt ? code(row.excerpt) : '']),
    )}`,
  );
}

// ---------------------------------------------------------------------------
// The comment
// ---------------------------------------------------------------------------

/** Setup errors say what to do, with each command on its own line. Commands become a block to copy. */
function explain(reason: string): string {
  const blocks: Array<{ command: boolean; lines: string[] }> = [];
  for (const line of reason.split('\n').map((text) => text.trim()).filter(Boolean)) {
    const command = /^(npx|npm|git) /.test(line);
    const last = blocks.at(-1);
    if (last?.command === command) last.lines.push(line);
    else blocks.push({ command, lines: [line] });
  }
  return blocks
    .map((block) => (block.command
      ? codeBlock(block.lines.join('\n'))
      : words(block.lines.join(' ')).replace(/Here is how: https:\u200b(\/\/frontguard\.dev\/\S+)/, '[Here is how](https:$1).')))
    .join('\n\n');
}

function introduction(result: RunResult, reason: string | undefined): string {
  const makeInCi = `[Here is how to make new baselines in CI](${approveInCiUrl(result)}).`;
  if (reason) return explain(shorten(reason, 1000));
  if (result.baselineRefusal) return quote(shorten(result.baselineRefusal, 1000));
  const otherPages = words(shorten((result.otherPages ?? []).join(' '), 1000));
  if (result.baselineUpdate) return `${otherPages && `${otherPages}\n\n`}${arePushedByAction() ? 'The job pushes them to `origin` now, so later runs compare with them.' : `They are on this machine only. ${beforePush()}To use them in CI, run \`${pushCommand()}\`.`}`;
  if (result.fingerprintCheck?.strictFailure) {
    const lines = result.fingerprintCheck.lines.slice(0, 10).map((line) => `- ${code(line)}`);
    return `Your config has \`fingerprint: 'strict'\`, so this run does not count. ${makeInCi}\n\n${lines.join('\n')}`;
  }
  const note = result.summary.regressions > 0 ? setupNote(result) : undefined;
  const accessibilityNote = result.accessibilityFailure ? words(result.accessibilityFailure) : '';
  return [otherPages, words(verdictNote(result)), accessibilityNote, words(cutPagesNote(result) ?? ''), note ? `${note.join(' ')} ${makeInCi}` : ''].filter(Boolean).join('\n\n');
}

function footer(result: RunResult, started: boolean, linked: boolean): string {
  const run = runPage();
  const took = `[Frontguard](https://frontguard.dev) ${started ? `checked ${plural(result.summary.total, 'shot')} in` : 'stopped after'} ${formatSeconds(result.timing.total)}.`;
  const where = run ? `[See the run and its report](${run}#artifacts)` : `The report is in ${code(result.config.outputDir)}.`;
  return `<sub>${took}${linked ? '' : ` ${where}`}</sub>`;
}

/** What replaces the comment of an earlier run when this one could not start, for example because of a mistake in the config. */
export function renderFailure(message: string, commentKey?: string): string {
  const key = cleanCommentKey(commentKey);
  const run = runPage();
  return [
    commentMarker(key),
    `### ❌ Frontguard${key ? ` (${words(key)})` : ''}: the run stopped with an error`,
    'It has no result, so earlier results on this pull request do not count for its last commit.',
    `<pre>${escapeHtml(shorten(message, 5_000))}</pre>`,
    run && `<sub>[See the log of the run](${run})</sub>`,
  ].filter(Boolean).join('\n\n');
}

export function renderComment(result: RunResult, commentKey?: string): string {
  const key = cleanCommentKey(commentKey);
  const title = verdict(result);
  const reason = sharedError(result);
  const head = [
    commentMarker(key),
    `### ${runFailed(result) ? '❌' : '✅'} Frontguard${key ? ` (${words(key)})` : ''}: ${title.charAt(0).toLowerCase()}${title.slice(1)}`,
    introduction(result, reason),
  ];
  const list = reason ? '' : changes(result);
  const details = shots(result);
  const steps = nextSteps(result, key);
  const other = [
    judgements(result),
    performance(result),
    accessibility(result),
    overflow(result),
    scripts(result),
    textSnapshots(result),
    notChecked(result),
    matchingPages(result),
  ].filter(Boolean).join('\n');
  const cut = 'This comment got too long, so some of it is left out. The report has everything.';

  // Model text and page names can be any length. Drop the least important parts first.
  let text = '';
  for (const body of [[list, details, steps, other], [list, cut, steps, other], [list, cut, steps], [cut, steps]]) {
    text = redact([...head, ...body, footer(result, reason === undefined, steps !== '')].filter(Boolean).join('\n\n'));
    if (text.length <= MAX_COMMENT_SIZE) break;
  }
  return text;
}
