/**
 * What the reviewers of a run say about its pages. All rules about reviews start here, and there is one kind of answer:
 * a person says yes or no to one page. An answer to a whole run is an answer to each of its pages.
 *
 * - Of each person, the newest answer about a page counts, for as long as they may review the run.
 * - One no that counts rejects the page, whatever else its person or anybody else says about other pages.
 * - Without one, a yes that counts accepts it.
 * - A change whose own picture was not stored needs no answer. Nobody can accept it, but a no to it is kept.
 * - A page that is saved is accepted until somebody says no to it, also when whoever accepted it is gone.
 *
 * The reviews of a run (`baseline_approvals`) only tell who did what and when. No rule reads them.
 *
 * @module page-answers
 */

import { canUserApproveRun } from './auth/run-access.js';
import type { ScreenshotDecision, Store } from './db/store.js';
import { askedAbout, isSaved, type PagePictures } from './run-pictures.js';
import type { Run } from './types.js';

export type Answer = ScreenshotDecision['decision'];

export interface PageAnswers {
  /** The answers that count, newest first: at most one of each person about each page. */
  counting: ScreenshotDecision[];
  /** Those of people who may not review the run any more. */
  lapsed: ScreenshotDecision[];
}

/** Reads what everybody says about the pages of a run now. */
export async function readAnswers(store: Store, runId: string): Promise<PageAnswers> {
  const newest = new Map<string, ScreenshotDecision>();
  // The store lists the newest first.
  for (const decision of await store.listScreenshotDecisions(runId)) {
    const key = `${decision.userId} ${decision.screenshotId}`;
    if (!newest.has(key)) newest.set(key, decision);
  }
  const all = [...newest.values()];
  const mayReview = new Map<string, boolean>();
  for (const { userId } of all) if (!mayReview.has(userId)) mayReview.set(userId, await canUserApproveRun(store, runId, userId));
  return { counting: all.filter(({ userId }) => mayReview.get(userId)), lapsed: all.filter(({ userId }) => !mayReview.get(userId)) };
}

/** The answer to each page, by the screenshot that it is about: the newest no, or else the newest yes. */
export function answerByShot(answers: readonly ScreenshotDecision[]): Map<string, ScreenshotDecision> {
  const found = new Map<string, ScreenshotDecision>();
  for (const answer of answers) {
    const other = found.get(answer.screenshotId);
    if (!other || (other.decision === 'accepted' && answer.decision === 'rejected')) found.set(answer.screenshotId, answer);
  }
  return found;
}

/** The answer to a page, or undefined while it needs one. */
export const answerTo = (run: Run | null | undefined, page: PagePictures, byShot: ReadonlyMap<string, Pick<ScreenshotDecision, 'decision'>>): Answer | undefined =>
  isSaved(run, page) ? 'accepted' : byShot.get(askedAbout(page).id)?.decision;

/** The change to answer next after this one, if another needs an answer. It starts again at the first. */
export function nextToAnswer(run: Run, pages: readonly PagePictures[], answers: readonly ScreenshotDecision[], asked: string): string | undefined {
  const byShot = answerByShot(answers);
  const changes = pages.filter(({ isChange }) => isChange);
  const at = changes.findIndex((page) => askedAbout(page).id === asked);
  const next = [...changes.slice(at + 1), ...changes.slice(0, Math.max(at, 0))].find((page) => page.own && !answerTo(run, page, byShot));
  return next && askedAbout(next).id;
}
