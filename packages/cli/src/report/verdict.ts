/**
 * The result of a run in a sentence or two. The report's headline and tab
 * title and the pull request comment all use these, so they never disagree
 * with each other or with the exit code.
 *
 * @module report/verdict
 */

import type { RunResult } from '../core/types.js';
import { runExitCode } from '../cli/exit-code.js';
import { errorText, plural } from '../utils/text.js';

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
  if (result.baselineUpdate) return `${plural(newPages, 'baseline')} saved`;
  if (result.fingerprintCheck?.strictFailure) return 'The baselines came from a different setup';

  const parts: string[] = [];
  const first = (): boolean => parts.length === 0;
  if (regressions > 0) parts.push(`${plural(regressions, 'shot')} regressed`);
  if (errors > 0) parts.push(`${first() ? plural(errors, 'shot') : errors} could not be compared`);
  if (newPages > 0) parts.push(first() ? `${plural(newPages, 'new shot')} without a baseline` : `${newPages} ${newPages === 1 ? 'is' : 'are'} new`);
  if (result.accessibilityFailure) parts.push(`${first() ? 'The' : 'the'} accessibility check failed`);
  if (parts.length > 0) return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0]!;

  if (result.perfBudgetFailed) return 'A page is over its performance budget';
  if (result.notChecked?.length) return `Nothing failed, ${plural(result.notChecked.length, 'page')} not checked`;
  return warnings > 0 ? 'Nothing failed' : 'Everything matches';
}

/** Which pages a run with `onlyChanged` left out. */
export function notCheckedNote(result: RunResult): string {
  const { notChecked = [] } = result;
  if (notChecked.length === 0) return '';
  const more = notChecked.length > 20 ? ` and ${notChecked.length - 20} more` : '';
  return `${notCheckedCount(result)}: ${notChecked.slice(0, 20).join(', ')}${more}. --all-routes checks every page.`;
}

/** Without the names, for places that fold the list away. */
export function notCheckedCount({ notChecked = [] }: RunResult): string {
  return `${plural(notChecked.length, 'page')} not checked, because your changes do not seem to reach ${notChecked.length === 1 ? 'it' : 'them'}`;
}

/** How much matches. Empty when the verdict has said it all. */
export function verdictNote(result: RunResult): string {
  if (isJudged(result)) return 'This is a model’s opinion. It does not fail the run.';
  const { total, passed, warnings } = result.summary;
  if (result.baselineUpdate || passed + warnings === 0) return '';
  if (passed === 0) return `${plural(warnings, 'shot')} changed, but not enough to fail.`;
  const matching = passed === total
    ? total === 1 ? 'The only shot matches its baseline' : `All ${total} shots match their baselines`
    : `${passed} of ${plural(total, 'shot')} ${passed === 1 ? 'matches its baseline' : 'match their baselines'}`;
  return `${matching}${warnings > 0 ? `, ${warnings} changed, but not enough to fail` : ''}.`;
}

/** One reason for every shot, such as an app that does not answer. A list of shots would only repeat it. */
export function sharedError(result: RunResult): string | undefined {
  const reasons = new Set(result.diffs.map((d) => (d.status === 'error' ? errorText(d.error ?? '') : '')));
  return reasons.size === 1 ? [...reasons][0] || undefined : undefined;
}

/** Pages that are taller than the screenshots of them. Nothing in the pictures shows that. */
export function cutPagesNote(result: RunResult): string | undefined {
  const cut = new Map(
    result.diffs.flatMap((diff): [string, string][] =>
      diff.truncatedHeight ? [[`${diff.route.path} @ ${diff.viewport}px`, `${diff.truncatedHeight} px tall`]] : [],
    ),
  );
  if (cut.size === 0) return undefined;
  const names = [...cut].map(([name, height]) => `${name} (${height})`);
  const more = names.length > 5 ? ` and ${names.length - 5} more` : '';
  return (
    `Only the first ${result.config.maxHeight} px of a page are checked. These go on below that: ` +
    `${names.slice(0, 5).join(', ')}${more}. Raise maxHeight in your config to check all of them.`
  );
}
