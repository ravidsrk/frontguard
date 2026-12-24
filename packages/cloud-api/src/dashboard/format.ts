/**
 * Words, dates and tables that the dashboard and the hosted report share.
 *
 * @module dashboard/format
 */

import { isRegression, isResultError } from '../outcome.js';
import { count } from '../count.js';
import type { Run, RunResult } from '../types.js';

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export { count };

/** "2 Jan 2026, 00:00 UTC". */
export function dateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })} UTC`;
}

/** Captured for the first time, so there was nothing to compare it with. */
export const isNewPage = (result: Pick<RunResult, 'status'>): boolean =>
  result.status === 'new' || result.status === 'new_baseline';

/** How many of the pages that were not checked are named for each reason. */
const MAX_NAMED = 20;

/** The pages that the CLI did not check, one sentence of HTML for each reason, in the words of the local report. */
export function pagesNotChecked({ notChecked = [], notCheckedReasons = {} }: Pick<Run, 'notChecked' | 'notCheckedReasons'>): string[] {
  const groups = new Map<string, string[]>();
  for (const page of notChecked) {
    const reason = (Object.hasOwn(notCheckedReasons, page) && notCheckedReasons[page]) || 'the CLI left it out';
    groups.set(reason, [...(groups.get(reason) ?? []), page]);
  }
  return [...groups].map(([reason, pages]) => {
    const named = pages.slice(0, MAX_NAMED).map((page) => `<span class="mono">${escapeHtml(page)}</span>`).join(', ');
    return `${count(pages.length, 'page')} not checked, because ${escapeHtml(reason)}: ${named}${pages.length > MAX_NAMED ? ` and ${pages.length - MAX_NAMED} more` : ''}.`;
  });
}

/** The badge of one screenshot, and how much of it differs if it was compared. */
export function describeResult(result: RunResult): { badge: string; differs?: string } {
  const badge = (tone: string, label: string) => `<span class="badge ${tone}">${escapeHtml(label)}</span>`;
  if (isResultError(result)) return { badge: badge('err', 'Not compared') };
  if (isNewPage(result)) return { badge: badge('new', 'New') };
  const differs = `${result.diffPercentage.toFixed(2)}%`;
  if (isRegression(result)) return { badge: badge('err', 'Regression'), differs };
  if (result.status === 'changed' || result.status === 'warning') return { badge: badge('warn', 'Changed, passes'), differs };
  if (result.status === 'pass' || result.status === 'passed') return { badge: badge('ok', 'Match'), differs };
  return { badge: badge('idle', result.status), differs };
}

/** A cell knows its heading, which stands next to it on a phone. */
export const cell = (heading: string, html: string): string => `<td role="cell" data-label="${heading}">${html}</td>`;

/** A table that a phone shows as rows. The roles keep it a table for screen readers there. */
export function table(headings: string[], rows: string[]): string {
  const head = headings.map((heading) => `<th role="columnheader" scope="col">${heading}</th>`).join('');
  return `<table role="table"><thead role="rowgroup"><tr role="row">${head}</tr></thead>
<tbody role="rowgroup">${rows.join('\n')}</tbody></table>`;
}
