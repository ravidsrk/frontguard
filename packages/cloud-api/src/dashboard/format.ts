/**
 * Words, dates and tables that the dashboard and the hosted report share.
 *
 * @module dashboard/format
 */

import { countResults, errorReason, isChange, isNewPage, isRegression, isResultError, morePages, NO_COMPARISON_ERROR, partlyChecked } from '../outcome.js';
import { count } from '../count.js';
import { breakable } from '../page-text.js';
import { differsPercent } from '../threshold.js';
import type { Run, RunResult } from '../types.js';

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** The name of a page in a sentence. See `page-text` for what `bdi` does here. */
export const pageHtml = (route: string): string => `<bdi class="mono">${breakable(escapeHtml(route))}</bdi>`;

export { count };

/** "2 Jan 2026, 00:00 UTC". */
export function dateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })} UTC`;
}

/** How many pages are named for each reason. */
const MAX_NAMED = 20;

/** One entry can stand for the links that the crawl had no room for, such as "21 more linked pages". Counts like the CLI. */
export const countPages = (pages: readonly string[]): number =>
  pages.reduce((sum, page) => sum + Number(/^(\d+) more linked pages?$/.exec(page)?.[1] ?? 1), 0);

const byReason = <T>(entries: readonly T[], reasonOf: (entry: T) => string): Map<string, T[]> => {
  const groups = new Map<string, T[]>();
  for (const entry of entries) groups.set(reasonOf(entry), [...(groups.get(reasonOf(entry)) ?? []), entry]);
  return groups;
};
const andMore = (more: number): string => (more > 0 ? ` and ${more} more` : '');
/** Reasons are about one page. */
const isAboutOne = (reason: string): boolean => /\b(it|its|this page)\b/i.test(reason);

/** What a dashboard page and the hosted report have as their title: what became of the run, or what it found. */
export function runTitle(run: Run, { lead, errors, added }: { lead?: string; errors?: number; added?: number } = {}): string {
  const results = run.results ?? [];
  const isFirstRun = run.error === NO_COMPARISON_ERROR;
  if (run.status === 'queued') return 'Waiting to start';
  if (run.status === 'running') return 'Taking screenshots';
  if (run.status === 'failed' && !isFirstRun) return 'This run failed';
  if (results.length === 0) return 'No results';
  const counts = countResults(results);
  const [notCompared, isNew] = [errors ?? counts.errors, added ?? results.filter(isNewPage).length];
  if (!lead && isFirstRun && notCompared === 0) return 'Nothing to compare with yet';
  const found = [
    ...(lead ? [lead] : counts.regressions ? [`${counts.regressions} of ${count(counts.total, 'screenshot')} regressed`] : []),
    ...(notCompared ? [`${notCompared} not compared`] : []),
    ...(isNew ? [`${isNew} new`] : []),
  ];
  // In a list, a comma or "but" would make the last part sound like the end of the whole run.
  if (!lead && counts.warnings) found.push(`${counts.warnings} ${found.length ? 'with a small change that passes' : 'changed, but not enough to fail'}`);
  if (found.length > 0) return found.join(', ');
  if (!run.notChecked?.length && partlyChecked(results, String).length > 0) return 'Nothing failed, some pages checked only in part';
  return run.notChecked?.length ? `Nothing failed, ${count(countPages(run.notChecked), 'page')} not checked` : 'Everything looks the same';
}

/** A title as HTML. A line can break between its parts, such as "2 changes to look at" and "2 not compared", and inside one only when it has no room. */
export function titleHtml(title: string): string {
  const parts = title.split(/(?<=,) /).map(escapeHtml);
  return parts.length === 1 ? parts[0]! : parts.map((part) => `<span style="display:inline-block">${part}</span>`).join(' ');
}

/** The pages that were not compared, one sentence of HTML for each reason. */
export function pagesInError(errors: readonly RunResult[]): string[] {
  // The browser ends its reason with the address of the page, which is named already.
  const reasonOf = (result: RunResult) => errorReason(result).replace(/ at https?:\/\/\S+$/, '').replace(/([^.!?])$/, '$1.');
  return [...byReason(errors, reasonOf)].map(([reason, pages]) => {
    const named = pages.slice(0, MAX_NAMED).map(({ route, viewport }) => `${pageHtml(route)} at ${viewport}px`).join(', ');
    const why = escapeHtml(reason);
    if (pages.length === 1) return `Not compared: ${named}.${why && ` ${why}`}`;
    // The reason is the news here. After twenty addresses nobody finds it.
    const first = why && ` ${isAboutOne(reason) ? 'The same for each: ' : ''}${why}`;
    return `${pages.length} not compared.${first} ${named}${andMore(pages.length - MAX_NAMED)}.`;
  });
}

/** The pages whose new screenshot is missing, and how to go on, as HTML. */
export function pagesWithoutPicture(pages: readonly Pick<RunResult, 'route' | 'viewport'>[], again: string): string {
  const named = pages.slice(0, MAX_NAMED).map(({ route, viewport }) => `${pageHtml(route)} at ${viewport}px`).join(', ');
  return pages.length === 1
    ? `The new screenshot of ${named} was not stored, so it cannot become a baseline. ${again}`
    : `The new screenshots of ${pages.length} pages were not stored, so they cannot become baselines. ${again} ${named}${andMore(pages.length - MAX_NAMED)}.`;
}

/** The pages that the CLI did not check, one sentence of HTML for each reason, in the words of the local report. */
export function pagesNotChecked({ notChecked = [], notCheckedReasons = {} }: Pick<Run, 'notChecked' | 'notCheckedReasons'>): string[] {
  const reasonOf = (page: string) => (Object.hasOwn(notCheckedReasons, page) && notCheckedReasons[page]) || 'the CLI left it out';
  return [...byReason(notChecked, reasonOf)].map(([reason, pages]) => {
    const named = pages.slice(0, MAX_NAMED).map(pageHtml).join(', ');
    const each = pages.length > 1 && isAboutOne(reason) ? 'each ' : '';
    // The CLI sends only a number for pages that it did not reach, and the sentence has it already.
    const list = pages.length === 1 && /^\d+ more linked pages?$/.test(pages[0]!) ? '' : `: ${named}${andMore(countPages(pages.slice(MAX_NAMED)))}`;
    return `${count(countPages(pages), 'page')} not checked, ${each}because ${escapeHtml(reason)}${list}.`;
  });
}

/** Names that fill more than a line or two open on a click. Not for a `<p>`, which cannot hold that. */
export const foldedNames = (names: string[], atOnce: number): string =>
  names.length <= atOnce + 1 ? names.join(', ') : `${names.slice(0, atOnce).join(', ')}<details><summary>and ${morePages(names.length - atOnce)}</summary>${names.slice(atOnce).join(', ')}</details>`;

/** The pages of which the screenshots show only a part, as HTML. */
export const pagesCutOff = (results: Run['results']): string[] =>
  partlyChecked(results, pageHtml, (names) => foldedNames(names, 3)).map((note) => `<div class="notice">${note.replace(/<\/details>\.$/, '</details>')}</div>`);

/** The badge of one screenshot, and how much of it differs if it was compared. */
export function describeResult(result: RunResult): { badge: string; differs?: string } {
  const badge = (tone: string, label: string) => `<span class="badge ${tone}">${escapeHtml(label)}</span>`;
  if (isResultError(result)) return { badge: badge('err', 'Not compared') };
  if (isNewPage(result)) return { badge: badge('new', 'New') };
  const differs = differsPercent(result.diffPercentage);
  if (isRegression(result)) return { badge: badge('err', 'Regression'), differs };
  if (isChange(result)) return { badge: badge('warn', 'Changed, passes'), differs };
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
