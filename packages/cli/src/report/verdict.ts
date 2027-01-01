/**
 * The result of a run in a sentence or two. The report's headline and tab
 * title and the pull request comment all use these, so they never disagree
 * with each other or with the exit code.
 *
 * @module report/verdict
 */

import type { DiffResult, RunResult } from '../core/types.js';
import { runExitCode } from '../cli/exit-code.js';
import { MAX_PNG_DIMENSION, MAX_PNG_PIXELS } from '../diff/png-safe.js';
import { errorText, isolate, plural } from '../utils/text.js';

/** Judge mode compares nothing. A model gives its opinion instead. */
export function isJudged(result: RunResult): boolean {
  return result.diffs.length === 0 && (result.judgements?.length ?? 0) > 0;
}

export function resultExitCode(result: RunResult): 0 | 1 | 2 {
  const { summary, fingerprintCheck, perfBudgetFailed, accessibilityFailure } = result;
  return runExitCode(
    summary,
    fingerprintCheck,
    summary.regressions,
    perfBudgetFailed === true,
    accessibilityFailure !== undefined,
  );
}

/** True when the command ends with exit code 1 or 2, which makes a check in CI red. */
export function runFailed(result: RunResult): boolean {
  if (result.baselineUpdate) return false;
  if (result.baselineRefusal) return true;
  return resultExitCode(result) !== 0;
}

/** The result in a few words. */
export function verdict(result: RunResult): string {
  const { regressions, newPages, errors, warnings, total } = result.summary;
  if (isJudged(result)) {
    return errors > 0 ? `${plural(errors, 'shot')} could not be judged` : `${plural(result.judgements!.length, 'shot')} judged`;
  }
  if (total === 0) return 'Nothing was compared';
  if (result.baselineRefusal) return 'Baselines were not saved';
  if (result.baselineUpdate) {
    const kept = result.savedBaselines?.unchanged ?? 0;
    const { saved = 0, replaced = 0 } = result.savedTexts ?? {};
    const texts = saved + replaced > 0 ? `, ${plural(saved + replaced, 'text snapshot')} saved` : '';
    return `${plural(newPages, 'baseline')} saved${kept > 0 ? `, ${kept === newPages ? 'none of them changed' : `${kept} of them unchanged`}` : ''}${texts}`;
  }
  if (result.fingerprintCheck?.strictFailure) return 'The baselines came from a different setup';

  const parts: string[] = [];
  const first = (): boolean => parts.length === 0;
  if (regressions > 0) parts.push(`${plural(regressions, 'shot')} regressed`);
  if (errors > 0) parts.push(`${first() ? plural(errors, 'shot') : errors} could not be compared`);
  if (newPages > 0) parts.push(first() ? `${plural(newPages, 'new shot')} without a baseline` : `${newPages} ${newPages === 1 ? 'is' : 'are'} new`);
  if (result.accessibilityFailure) parts.push(`${first() ? 'The' : 'the'} accessibility check failed`);
  if (parts.length > 0) return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0]!;

  if (result.perfBudgetFailed) return 'A page is over its performance budget';
  if (result.notChecked?.length) return `Nothing failed, ${plural(countPages(result.notChecked), 'page')} not checked`;
  return warnings > 0 ? 'Nothing failed' : 'Everything matches';
}

/** One entry can stand for the links that the crawl had no room for, such as "21 more linked pages". */
export function countPages(pages: readonly string[]): number {
  return pages.reduce((sum, page) => sum + Number(/^(\d+) more linked pages?$/.exec(page)?.[1] ?? 1), 0);
}

/** Most reasons are about one page. `packages/mcp/src/tools/list-regressions.ts` and the dashboard use the same words. */
const isAboutOne = (reason: string): boolean => /\b(it|its|this page)\b/i.test(reason);

/** The pages that were not checked, by reason. `count` is `what`, a comma and `why`, for places that need one sentence. */
export function notCheckedGroups({ notChecked = [], notCheckedReasons = {} }: RunResult): { count: string; what: string; why: string; pages: string[]; hint: string }[] {
  const groups = new Map<string, string[]>();
  for (const page of notChecked) {
    const reason = notCheckedReasons[page] ?? '';
    groups.set(reason, [...(groups.get(reason) ?? []), page]);
  }
  return [...groups].map(([reason, pages]) => {
    const what = `${plural(countPages(pages), 'page')} not checked`;
    const why = `${pages.length > 1 && isAboutOne(reason) ? 'each ' : ''}because ${reason || `your changes do not seem to reach ${pages.length === 1 ? 'it' : 'them'}`}`;
    return { count: `${what}, ${why}`, what, why, pages, hint: reason ? '' : '--all-routes checks every page.' };
  });
}

/** Which pages a run left out. */
export function notCheckedNote(result: RunResult): string {
  return notCheckedGroups(result)
    .map(({ count, pages, hint }) => {
      const more = pages.length > 20 ? ` and ${pages.length - 20} more` : '';
      return `${count}: ${pages.slice(0, 20).join(', ')}${more}.${hint && ` ${hint}`}`;
    })
    .join('\n');
}

/** What was compared with baselines, and what a plugin compared with a design. The summary of a run counts both. */
export function tally({ summary, diffs }: RunResult): { total: number; passed: number; warnings: number; design: { total: number; differ: number } } {
  const designs = diffs.filter((diff) => diff.design);
  const differ = designs.filter((diff) => diff.status === 'changed').length;
  return {
    total: summary.total - designs.length,
    passed: summary.passed - (designs.length - differ),
    warnings: summary.warnings - differ,
    design: { total: designs.length, differ },
  };
}

/** How many shots look like their design. Empty when there is none. */
export function designNote({ total, differ }: { total: number; differ: number }): string {
  if (total === 0) return '';
  if (differ === 0) return total === 1 ? 'The shot that has a design matches it.' : `All ${total} shots with a design match it.`;
  return `${differ} of ${plural(total, 'shot')} with a design ${differ === 1 ? 'differs' : 'differ'} from it. That does not fail the run.`;
}

/** The limit that a shot was compared with, from 0 to 1. */
export function limitOf(diff: DiffResult, result: RunResult): number {
  return diff.design?.tolerance ?? diff.route.threshold ?? result.config.threshold;
}

/** How much matches. Empty when the verdict has said it all. */
export function verdictNote(result: RunResult): string {
  if (isJudged(result)) return 'This is a model’s opinion. It does not fail the run.';
  const { total, passed, warnings, design } = tally(result);
  if (result.baselineUpdate) return '';
  return [baselineNote(total, passed, warnings), designNote(design)].filter(Boolean).join(' ');
}

function baselineNote(total: number, passed: number, warnings: number): string {
  if (passed + warnings === 0) return '';
  if (passed === 0) return `${plural(warnings, 'shot')} changed, but not enough to fail.`;
  const matching = passed === total
    ? total === 1 ? 'The only shot matches its baseline' : `All ${total} shots match their baselines`
    : `${passed} of ${plural(total, 'shot')} ${passed === 1 ? 'matches its baseline' : 'match their baselines'}`;
  return `${matching}${warnings > 0 ? `, ${warnings} changed, but not enough to fail` : ''}.`;
}

const TEXT_KINDS = { aria: 'Accessibility tree', json: 'JSON', markdown: 'Markdown' };
const TEXT_STATUSES = { match: 'matches', mismatch: 'changed', new: 'is new', replaced: 'changed, and is saved', error: 'was not compared' };

/** What happened to one text snapshot: "Accessibility tree changed". */
export function textSnapshotNote({ kind, status }: Pick<NonNullable<RunResult['textSnapshots']>[number], 'kind' | 'status'>): string {
  return `${TEXT_KINDS[kind]} ${TEXT_STATUSES[status]}`;
}

/** One reason for every shot, such as an app that does not answer. A list of shots would only repeat it. */
export function sharedError(result: RunResult): string | undefined {
  const reasons = new Set(result.diffs.map((d) => (d.status === 'error' ? errorText(d.error ?? '') : '')));
  return reasons.size === 1 ? [...reasons][0] || undefined : undefined;
}

const NAMED = 5;

/** Each page where `height` gives a number, with its widths. Browsers can draw it a little higher or lower, and the highest counts. */
function pagesOver({ diffs }: RunResult, height: 'truncatedHeight' | 'hiddenBelow'): string[] {
  const pages = new Map<string, Map<number, number>>();
  for (const { route, viewport, [height]: pixels } of diffs) {
    if (!pixels) continue;
    const widths = pages.get(route.path) ?? new Map<number, number>();
    pages.set(route.path, widths.set(viewport, Math.max(pixels, widths.get(viewport) ?? 0)));
  }
  const unit = height === 'hiddenBelow' ? 'more' : 'tall';
  return [...pages].map(([path, widths]) => `${isolate(path)} at ${[...widths].map(([width, pixels]) => `${width}px (${pixels} px ${unit})`).join(' and ')}`);
}

/** All of the pages when they are too many for {@link cutPagesNote} to name. */
export function cutPages(result: RunResult): string[] {
  const lists = [pagesOver(result, 'truncatedHeight'), pagesOver(result, 'hiddenBelow')];
  return lists.some((pages) => pages.length > NAMED) ? lists.flat() : [];
}

/** Pages that go on below the screenshots of them. Nothing in the pictures shows that. With `isListed`, {@link cutPages} stands below. */
export function cutPagesNote(result: RunResult, isListed = false): string | undefined {
  const pagesWith = (height: 'truncatedHeight' | 'hiddenBelow'): string => {
    const names = pagesOver(result, height);
    if (isListed && names.length > 1) return `${names.length} pages, listed here`;
    return names.slice(0, NAMED).join(', ') + (names.length > NAMED ? ` and ${names.length - NAMED} more page${names.length - NAMED === 1 ? '' : 's'}` : '');
  };
  const { maxHeight } = result.config;
  const cut = pagesWith('truncatedHeight');
  const advice = maxHeight < MAX_PNG_DIMENSION ? 'Raise maxHeight in your config to check more of them.' : 'A screenshot cannot be taller. Check the rest as a page of its own, or with a selector in the Playwright plugin.';
  const inside = pagesWith('hiddenBelow');
  return [
    cut && `Only the first ${maxHeight} px of a page are checked${maxHeight * Math.max(...result.diffs.map(({ viewport }) => viewport)) > MAX_PNG_PIXELS ? ', or fewer where the page is wide' : ''}. These go on below that: ${cut}. ${advice}`,
    inside && `These pages scroll inside a part of the page, and only what shows without scrolling is checked: ${inside}. Raise viewportHeight in your config by that much to check all of it.`,
  ].filter(Boolean).join(' ') || undefined;
}
