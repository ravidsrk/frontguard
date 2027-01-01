import type { Run } from './types.js';
import { FONT_PRELOAD, REPORT_STYLES } from './dashboard/styles.js';
import { cell, dateTime, describeResult, escapeHtml, pageHtml, pagesCutOff, pagesNotChecked, runTitle, table, titleHtml } from './dashboard/format.js';
import { errorReason, isResultError } from './outcome.js';
import { limitPercent } from './threshold.js';
import type { PendingScreenshot } from './storage/persist-screenshots.js';

/** A report is a document: it runs no scripts, and shows images of this host only. */
export const REPORT_CSP =
  "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'";

/** The CLI's report refers to files next to it. Points them at the stored screenshots. */
export function linkReportImages(html: string, runId: string, screenshots: readonly PendingScreenshot[]): string {
  return screenshots.reduce(
    (linked, { name, id }) =>
      id
        ? linked.replaceAll(
            `"images/${name.replace(/\.png$/, '')}.png"`,
            `"/dashboard/screenshots/${encodeURIComponent(runId)}/${id}/raw"`,
          )
        : linked,
    html,
  );
}

/** The CLI's report says which command saves a change. The baselines of a hosted run are saved on its page instead. `base` is for a report that is saved as a file. */
export const withRunPage = (html: string, runId: string, base = ''): string =>
  html.replace(/<p class="no-js">To keep a change,[^]*?<\/p>/, () =>
    `<p class="no-js">To keep a change, <a href="${escapeHtml(base.replace(/\/+$/, ''))}/dashboard/runs/${encodeURIComponent(runId)}">open the page of this run</a>.</p>`);

/** The report of a run whose CLI sent none: the numbers, without pictures. */
export function generateReportHtml(run: Run): string {
  const results = run.results ?? [];
  const title = runTitle(run);
  const facts: [string, string][] = [
    ['Site', run.url],
    ['Started', dateTime(run.createdAt)],
    ['Finished', run.completedAt ? dateTime(run.completedAt) : 'Not yet'],
    ['Limit', limitPercent(run.threshold)],
    ['Browsers', run.browsers.join(', ')],
    ['Pages', String(run.routes.length)],
    ['Widths', run.viewports.map((width) => `${width}px`).join(', ')],
  ];
  const rows = results.map((r) => {
    const { badge, differs } = describeResult(r);
    return `<tr role="row">
        ${cell('Page', pageHtml(r.route))}
        ${cell('Result', isResultError(r) && errorReason(r) ? `${badge}<br/><span class="mute reason">${escapeHtml(errorReason(r))}</span>` : badge)}
        ${cell('Width', `${r.viewport}px`)}
        ${cell('Differs', differs ?? '<span class="mute">Nothing to compare</span>')}
        ${cell('AI answer', escapeHtml(r.classification ?? 'None'))}
      </tr>`;
  });

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)} · Frontguard</title>
  ${FONT_PRELOAD}
  <style>${REPORT_STYLES}
.back { display: inline-flex; align-items: center; min-height: var(--target); overflow-wrap: anywhere; }
.facts { display: grid; grid-template-columns: auto 1fr; gap: var(--s2) var(--s5); margin: var(--s6) 0; overflow-wrap: anywhere; }
.facts dt { color: var(--mute); }
.facts dd { color: var(--ink); }
.notice { margin-bottom: var(--s5); padding: var(--s3) var(--s4); border-left: 4px solid var(--warn); background: var(--warn-tint); color: var(--ink); overflow-wrap: anywhere; }
.notice summary { width: fit-content; min-height: var(--target); align-content: center; text-decoration: underline; cursor: pointer; }
@media print {
  .notice details::details-content { height: auto; content-visibility: visible; }
  .notice summary { display: none; }
}
@media (min-width: 56.3125em) { td:first-child { min-width: 12rem; } }
footer { margin-top: var(--s6); color: var(--mute); font-size: var(--t-xs); }
  </style>
</head>
<body>
  <main class="wrap">
    <a class="back" href="/dashboard/runs/${escapeHtml(encodeURIComponent(run.id))}">Back to the run</a>
    <h1>${titleHtml(title)}</h1>
    <dl class="facts">${facts.map(([name, value]) => `<dt>${name}</dt><dd>${escapeHtml(value)}</dd>`).join('')}</dl>
    ${pagesNotChecked(run).map((note) => `<p class="notice">${note}</p>`).join('')}${pagesCutOff(run.results).join('')}
    ${rows.length ? table(['Page', 'Result', 'Width', 'Differs', 'AI answer'], rows) : ''}
    <footer>Run <code>${escapeHtml(run.id)}</code></footer>
  </main>
</body>
</html>`;
}
