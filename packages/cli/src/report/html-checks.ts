/**
 * Pages of the HTML report for checks that run beside the pixel comparison:
 * accessibility, text snapshots, overflow, performance, scripts and judge mode.
 *
 * @module report/html-checks
 */

import type { RunResult } from '../core/types.js';
import { isHttpUrl } from '../discovery/story-url.js';
import { formatDeltaPct, formatPerfValue } from '../utils/text.js';
import { captureName } from './html-shot.js';
import { badge, escapeHtml, plural, statusIcon } from './html-util.js';
import { textSnapshotNote } from './verdict.js';

export interface CheckPage {
  id: string;
  /** Name in the list on the left. */
  title: string;
  count: number;
  html: string;
}

/** Only checks with something to report. A clean check stays out of the way. */
export function renderChecks(result: RunResult): CheckPage[] {
  return [
    judgements(result),
    accessibility(result),
    textSnapshots(result),
    horizontalOverflow(result),
    performance(result),
    thirdPartyScripts(result),
  ].filter((page): page is CheckPage => page !== null);
}

function page(id: string, title: string, count: number, intro: string, body: string, heading = title): CheckPage {
  return {
    id,
    title,
    count,
    html: `<section class="page ${id}" id="${id}" tabindex="-1">
  <h2>${heading}</h2>
  ${intro ? `<p>${intro}</p>` : ''}
  ${body}
</section>`,
  };
}

/** The size, the browser and the mode of a check, as far as it has them. */
const sizeOf = ({ viewport, browser, mode }: { viewport: number; browser?: string; mode?: string }): string =>
  escapeHtml([`${viewport} px`, browser, mode].filter(Boolean).join(', '));

const where = (row: { route: string } & Parameters<typeof sizeOf>[0]): string => `<h3><code>${escapeHtml(row.route)}</code> at ${sizeOf(row)}</h3>`;

/** A phone shows it as rows of their own. The roles keep it a table for screen readers there. */
function table(headings: string[], rows: string[][]): string {
  return `<div class="table-scroll" tabindex="0" role="region" aria-label="${headings.join(', ')}"><table role="table"><thead role="rowgroup"><tr role="row">${headings
    .map((h) => `<th role="columnheader" scope="col">${h}</th>`)
    .join('')}</tr></thead><tbody role="rowgroup">${rows
    .map((cells) => `<tr role="row">${cells.map((cell, i) => `<td role="cell" data-label="${headings[i]}">${cell}</td>`).join('')}</tr>`)
    .join('')}</tbody></table></div>`;
}

function textSnapshots(result: RunResult): CheckPage | null {
  const rows = result.textSnapshots ?? [];
  if (rows.length === 0) return null;
  const notable = rows.filter((row) => row.status !== 'match');
  const body = notable.length === 0
    ? '<p>Every text snapshot matches.</p>'
    : `<ul>${notable
        .map((row) => `<li><strong>${escapeHtml(textSnapshotNote(row))}</strong>: <code>${escapeHtml(row.route)}</code> at ${sizeOf(row)}${row.excerpt ? `<br>${escapeHtml(row.excerpt)}` : ''}</li>`)
        .join('')}</ul>`;
  return page(
    'text-snapshots',
    'Text snapshots',
    notable.length,
    'These do not change the pixel result. axe-core remains the accessibility check.',
    body,
  );
}

function horizontalOverflow(result: RunResult): CheckPage | null {
  const rows = (result.horizontalOverflow ?? []).filter((row) => row.flagged);
  if (rows.length === 0) return null;
  const body = rows
    .map((row) => `${where(row)}
      <p>The page is ${row.scrollWidth} px wide in a ${row.innerWidth} px window.</p>
      <ul>${row.elements
        .map((el) => `<li><code>${escapeHtml(el.selector)}</code> ${el.overflowPx}px past the right edge</li>`)
        .join('')}</ul>`)
    .join('\n');
  return page(
    'overflow-section',
    'Horizontal overflow',
    rows.length,
    'These pages scroll sideways because something is wider than the window. This does not change the pixel result or the exit code.',
    body,
  );
}

/** The first few, and how many there are in all: a rule often fails in every row of a list. */
function elements(targets: string[]): string {
  const more = targets.length - 5;
  return targets.slice(0, 5).map((target) => `<code>${escapeHtml(target)}</code>`).join('<br>') + (more > 0 ? `<br>and ${more} more` : '');
}

function accessibility(result: RunResult): CheckPage | null {
  const audits = (result.accessibility ?? []).filter((r) => r.violations.length > 0);
  if (audits.length === 0) return null;
  const total = audits.reduce((n, r) => n + r.violations.length, 0);
  const body = audits
    .map((audit) => where(audit) + table(
      ['Impact', 'Rule', 'What to do', 'Element'],
      audit.violations.map((v) => [
        badge(String(v.impact)),
        isHttpUrl(v.helpUrl)
          ? `<a href="${escapeHtml(v.helpUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(v.id)}</a>`
          : escapeHtml(v.id),
        escapeHtml(v.help),
        elements(v.nodes.map((node) => node.target?.join(', ') ?? '')),
      ]),
    ))
    .join('\n');
  return page('a11y-section', 'Accessibility', total, '', body, `Accessibility: ${plural(total, 'violation')}`);
}

function performance(result: RunResult): CheckPage | null {
  const perf = result.perf ?? [];
  const over = perf.flatMap((p) => p.violations.map((v) => [
    `<code>${escapeHtml(p.route)}</code>`,
    escapeHtml(captureName(p, result)),
    escapeHtml(v.metric),
    escapeHtml(formatPerfValue(v.actual, v.unit)),
    escapeHtml(formatPerfValue(v.budget, v.unit)),
  ]));
  const slower = perf.flatMap((p) => (p.regressions ?? []).map((r) => [
    `<code>${escapeHtml(p.route)}</code>`,
    escapeHtml(captureName(p, result)),
    escapeHtml(r.metric),
    escapeHtml(formatPerfValue(r.previous, r.unit)),
    escapeHtml(formatPerfValue(r.current, r.unit)),
    escapeHtml(formatDeltaPct(r.deltaPct)),
  ]));
  if (over.length + slower.length === 0) return null;
  const body = [
    over.length > 0
      ? `<h3>${over.length} over budget</h3>${table(['Route', 'Size', 'Metric', 'Actual', 'Budget'], over)}`
      : '',
    slower.length > 0
      ? `<h3>${slower.length} worse than the last run</h3>${table(['Route', 'Size', 'Metric', 'Last run', 'This run', 'Change'], slower)}`
      : '',
  ].join('\n');
  return page('perf-section', 'Performance', over.length + slower.length, '', body);
}

function thirdPartyScripts(result: RunResult): CheckPage | null {
  const changed = (result.thirdPartyScripts ?? []).filter((t) => t.added.length + t.removed.length > 0);
  if (changed.length === 0) return null;
  const body = changed
    .map((t) => `${where(t)}<ul>${t.added
      .map((o) => `<li><strong>Added</strong> <code>${escapeHtml(o)}</code></li>`)
      .join('')}${t.removed
      .map((o) => `<li><strong>Removed</strong> <code>${escapeHtml(o)}</code></li>`)
      .join('')}</ul>`)
    .join('\n');
  const count = changed.reduce((n, t) => n + t.added.length + t.removed.length, 0);
  return page('tps-section', 'Third-party scripts', count, 'Script hosts that appeared or went away since the last run.', body);
}

function judgements(result: RunResult): CheckPage | null {
  const rows = result.judgements ?? [];
  if (rows.length === 0) return null;
  const body = rows
    .map((j) => {
      const status = j.skipped ? 'flaky' : j.error ? 'error' : j.pass ? 'pass' : 'regression';
      const heading = `<h3>${statusIcon(status)} <code>${escapeHtml(j.route.path)}</code> at ${j.viewport} px, ${escapeHtml(j.browser)}${j.mode ? `, ${escapeHtml(j.mode)}` : ''}</h3>
        `;
      const verdict = j.error ? 'Error' : j.pass ? 'Pass' : 'Fail';
      // Nobody looked at this page, so there is no verdict and nothing to be confident about.
      if (j.skipped) {
        return `${heading}<p>Not judged. The limit of model calls (<code>ai.maxCalls</code>) was reached.</p>`;
      }
      const issues = j.error
        ? `<p>${escapeHtml(j.error)}</p>`
        : j.issues.length === 0
          ? '<p>No issues noted.</p>'
          : `<ul>${j.issues
              .map((i) => `<li>${badge(i.severity)} <strong>${escapeHtml(i.category)}</strong> ${escapeHtml(i.description)}${i.suggestion ? `<br>${escapeHtml(i.suggestion)}` : ''}</li>`)
              .join('')}</ul>`;
      return `${heading}<p>${verdict}, ${Math.round(j.confidence * 100)}% confident.${j.cropped ? ` The model saw the top ${j.cropped.shownHeight.toLocaleString('en-US')} px of ${j.cropped.pageHeight.toLocaleString('en-US')} px.` : ''}</p>${issues}`;
    })
    .join('\n');
  return page('judgements-section', 'Judge verdicts', rows.length, 'A model’s opinion of each page. Read it as advice.', body);
}
