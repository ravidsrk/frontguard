import type { Run } from './types.js';
import { REPORT_STYLES } from './dashboard/styles.js';
import { PACKAGE_VERSION } from './version.js';
import { count, dateTime, describeResult, escapeHtml, isNewPage } from './dashboard/format.js';
import { countResults } from './outcome.js';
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

/** The report of a run whose CLI sent none: the numbers, without pictures. */
export function generateReportHtml(run: Run): string {
  const results = run.results ?? [];
  const { regressions, warnings, errors } = countResults(results);
  const added = results.filter(isNewPage).length;
  const found = [
    ...(regressions ? [`${regressions} of ${results.length} screenshots changed`] : []),
    ...(errors ? [`${errors} not compared`] : []),
    ...(added ? [`${added} new`] : []),
    ...(warnings && !regressions ? [count(warnings, 'small change')] : []),
  ];
  const title =
    run.status !== 'completed'
      ? `This run is ${run.status}`
      : results.length === 0
        ? 'No results yet'
        : found.join(', ') || 'No visual changes';
  const facts: [string, string][] = [
    ['Site', run.url],
    ['Started', dateTime(run.createdAt)],
    ['Finished', run.completedAt ? dateTime(run.completedAt) : 'Not yet'],
    ['Limit', `${(run.threshold * 100).toFixed(1)}%`],
    ['Browsers', run.browsers.join(', ')],
    ['Pages', String(run.routes.length)],
    ['Widths', run.viewports.map((width) => `${width}px`).join(', ')],
  ];
  const rows = results.map((r) => {
    const { badge, differs } = describeResult(r);
    return `<tr>
        <td class="mono">${escapeHtml(r.route)}</td>
        <td>${badge}</td>
        <td>${r.viewport}px</td>
        <td>${differs ?? '<span class="mute">Nothing to compare</span>'}</td>
        <td>${escapeHtml(r.classification ?? 'None')}</td>
      </tr>`;
  });

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)} · Frontguard</title>
  <style>${REPORT_STYLES}
.back { display: inline-flex; align-items: center; min-height: var(--target); }
.facts { display: grid; grid-template-columns: auto 1fr; gap: var(--s2) var(--s5); margin: var(--s6) 0; overflow-wrap: anywhere; }
.facts dt { color: var(--mute); }
.facts dd { color: var(--ink); }
.scroll { overflow-x: auto; }
.scroll .mono { min-width: 9rem; }
footer { margin-top: var(--s6); color: var(--mute); font-size: var(--t-xs); }
  </style>
</head>
<body>
  <main class="wrap">
    <a class="back" href="/dashboard/runs/${escapeHtml(encodeURIComponent(run.id))}">Back to the run</a>
    <h1>${escapeHtml(title)}</h1>
    <dl class="facts">${facts.map(([name, value]) => `<dt>${name}</dt><dd>${escapeHtml(value)}</dd>`).join('')}</dl>
    ${
      rows.length
        ? `<div class="scroll" tabindex="0" role="region" aria-label="Results"><table>
      <thead><tr><th scope="col">Page</th><th scope="col">Result</th><th scope="col">Width</th><th scope="col">Differs</th><th scope="col">AI answer</th></tr></thead>
      <tbody>${rows.join('\n')}</tbody>
    </table></div>`
        : ''
    }
    <footer>Run <code>${escapeHtml(run.id)}</code>, Frontguard ${escapeHtml(PACKAGE_VERSION)}</footer>
  </main>
</body>
</html>`;
}
