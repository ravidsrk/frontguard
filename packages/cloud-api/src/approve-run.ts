/**
 * Approves a run's screenshots as the new baselines, or rejects them. The API, the team review
 * route and the dashboard all go through here, so they apply the same rules and
 * leave the same trail.
 *
 * An approval saves the pictures it names and no others. A page that was not compared can be broken, so it is
 * left out until somebody chooses its picture. A run is approved as soon as one of its pictures is saved.
 *
 * @module approve-run
 */

import { canUserApproveRun } from './auth/run-access.js';
import { isOfThisAddress } from './db/monitors.js';
import type { ScreenshotRecord, Store } from './db/store.js';
import type { BaselineApproval, TeamProject } from './db/teams.js';
import { rememberShots } from './known-pages.js';
import { recordAnswer } from './monitor-baselines.js';
import { NO_COMPARISON_ERROR } from './outcome.js';
import {
  deriveRunPixelmatchStatus,
  evaluatePromotionGate,
  reviewEventsForRun,
  type PromotionGateInput,
  type PromotionGateResult,
} from './review-policy.js';
import { picturesOfRun, screenshotGroupKey, type PagePictures } from './run-pictures.js';
import { promoteRunCurrentScreenshotsToBaseline } from './storage/persist-screenshots.js';
import type { Run } from './types.js';

/** What the reviewer sent along. Everything but the comment defaults to a person's plain approval. */
export type ApproveRunOptions = Partial<
  Pick<PromotionGateInput, 'actorKind' | 'confirmHumanReview' | 'judgeMode' | 'axeBlocked' | 'axeViolationSummary'>
> & {
  comment?: string;
  /** Saves the pictures of pages that were not compared as well. Their old baseline is gone, renamed or rejected. */
  saveNotCompared?: boolean;
};

export type ApproveRunResult =
  | { approved: true; approval: BaselineApproval; leftOut: PagePictures[] }
  | { approved: false; reason: string; tally: PromotionGateResult['tally'] };

const NOTHING_COMPARED =
  'No page of this run was compared, so the approval would save nothing. Choose the screenshots to save on the page of the run in the dashboard, or send saveNotCompared.';

/** When a check fails, it is tried again, and the history has only the last try. */
export const NOT_IN_HISTORY = 'This run is not in the history of its monitor, so nothing would be compared with its pictures.';
export const EARLIER_ADDRESS = 'This check is of an earlier address of its monitor, so nothing would be compared with its pictures.';

/** Why no answer about this run changes anything, if that is so. A run of a project counts anyway. */
export async function whyNoAnswerCounts(store: Store, run: Run): Promise<string | undefined> {
  const monitorId = await store.getRunMonitor(run.id);
  if (!monitorId) return undefined;
  const monitor = run.projectId ? null : await store.getMonitor(monitorId);
  if (monitor && !isOfThisAddress(monitor, run)) return EARLIER_ADDRESS;
  return (await store.listMonitorsOfRun(run.id)).length === 0 ? NOT_IN_HISTORY : undefined;
}

/** Why a run has nothing to approve, whoever asks. */
async function nothingToApprove(store: Store, run: Run): Promise<string | undefined> {
  if (run.status === 'queued' || run.status === 'running') return 'The run has not finished yet.';
  const noUse = await whyNoAnswerCounts(store, run);
  if (noUse) return noUse;
  if (run.status !== 'failed' || run.error !== NO_COMPARISON_ERROR) return undefined;
  // A first run is stored as failed, because there was nothing to compare with.
  const shots = await store.listScreenshots(run.id);
  return shots.some((s) => s.type === 'current' || s.type === 'baseline')
    ? undefined
    : 'The run has no screenshots to approve.';
}

/** The reviews of the people who may review the run now, with their names. */
async function standingReviews(store: Store, approval: BaselineApproval): Promise<Pick<PromotionGateInput, 'reviews' | 'names'>> {
  const reviews = await reviewEventsForRun(store, approval.runId, approval);
  const names = new Map<string, string>();
  for (const id of new Set(reviews.map((review) => review.reviewerId))) {
    if (id !== approval.reviewerUserId && !(await canUserApproveRun(store, approval.runId, id))) continue;
    const user = await store.getUser(id);
    names.set(id, user?.githubLogin ?? user?.email ?? id);
  }
  return { reviews: reviews.filter((review) => names.has(review.reviewerId)), names };
}

/** Why this approval may not be given, and who said what. */
async function checkApproval(
  store: Store,
  run: Run,
  approval: BaselineApproval,
  options: ApproveRunOptions = {},
): Promise<Pick<PromotionGateResult, 'reason' | 'tally'>> {
  const gate = evaluatePromotionGate({
    ...(await standingReviews(store, approval)),
    actorKind: options.actorKind ?? 'human',
    confirmHumanReview: options.confirmHumanReview ?? true,
    judgeMode: options.judgeMode ?? false,
    axeBlocked: options.axeBlocked ?? false,
    axeViolationSummary: options.axeViolationSummary,
    pixelmatchStatus: deriveRunPixelmatchStatus(run, NO_COMPARISON_ERROR),
  });
  return { reason: (await nothingToApprove(store, run)) ?? gate.reason, tally: gate.tally };
}

const newReview = (run: Run, userId: string, status: BaselineApproval['status'], projectId?: string, comment?: string): BaselineApproval => ({
  id: crypto.randomUUID(),
  runId: run.id,
  projectId,
  reviewerUserId: userId,
  status,
  comment,
  createdAt: new Date().toISOString(),
});

/** Approves the run as a whole. The pages that were not compared are left out, unless the caller asks for them. */
export async function approveRun(store: Store, run: Run, userId: string, options: ApproveRunOptions = {}): Promise<ApproveRunResult> {
  const pages = picturesOfRun(run, await store.listScreenshots(run.id));
  const chosen = pages.filter((page) => options.saveNotCompared || !page.notCompared);
  return savePages(store, run, userId, pages, chosen, options);
}

/** Makes the pictures of the `chosen` pages of a run baselines, and leaves out the others that are none yet. */
async function savePages(
  store: Store,
  run: Run,
  userId: string,
  pages: PagePictures[],
  chosen: PagePictures[],
  { comment, ...options }: ApproveRunOptions = {},
): Promise<ApproveRunResult> {
  const project = run.projectId ? await store.getProjectById(run.projectId) : null;
  const approval = newReview(run, userId, 'approved', project?.id, comment);
  const checked = await checkApproval(store, run, approval, options);
  const { tally } = checked;
  const reason = checked.reason ?? (chosen.length === 0 && pages.length > 0 ? NOTHING_COMPARED : undefined);
  const leftOut = pages.filter((page) => !chosen.includes(page) && !isSaved(run, page));

  if (reason === undefined) {
    // From here on none of these pages is new, whatever fails or is taken back later.
    await rememberShots(store, run, chosen.flatMap(({ shots }) => shots));
    // The images first: if one cannot be saved, the run is not approved and can be tried again.
    await store.leaveOut(run.id, [...leftOut, ...pages.filter(hasNoPicture)].flatMap(({ shots }) => shots.map(({ id }) => id)));
    await promoteRunCurrentScreenshotsToBaseline(store, run.id);
    await recordAnswer(store, run, 'yes', chosen.flatMap(({ shots }) => shots), true);
    await recordDecisions(store, run, chosen.flatMap(({ diff }) => diff ?? []), userId, 'accepted');
    await store.addApproval(approval);
    await store.updateRun(run.id, { baselinesApproved: true });
  }
  if (project) {
    const detail = reason === undefined ? { comment } : { reason, tally };
    await recordActivity(store, project, approval, reason === undefined ? 'baseline.approved' : 'baseline.approval_blocked', detail);
  }
  return reason === undefined ? { approved: true, approval, leftOut } : { approved: false, reason, tally };
}

/** Whether the pictures of this page are baselines already. */
const isSaved = (run: Run, { shots }: PagePictures): boolean => Boolean(run.baselinesApproved) && shots.some((shot) => !shot.leftOut);

/** The run's own picture of a changed page was not stored. The one it was compared with must not count as new. */
const hasNoPicture = ({ diff, shots }: PagePictures): boolean => diff !== undefined && !shots.some((shot) => shot.type === 'current');

/**
 * Rejects a run. When it was approved, its images are no longer baselines, so later runs and
 * the checks of its monitor are compared with what was approved before. It is a no to each of its
 * differences too. With `onlySaved` it is about the pictures that are baselines now, and no others.
 */
export async function rejectRun(
  store: Store,
  run: Run,
  userId: string,
  { comment, onlySaved = false }: { comment?: string; onlySaved?: boolean } = {},
): Promise<BaselineApproval> {
  const project = run.projectId ? await store.getProjectById(run.projectId) : null;
  const shots = (await store.listScreenshots(run.id)).filter((shot) => !(onlySaved && shot.leftOut));
  const approval = newReview(run, userId, 'rejected', project?.id, comment);
  await rememberShots(store, run, shots);
  await store.addApproval(approval);
  // Before the run loses its approval: if this fails, it can be rejected again.
  await recordAnswer(store, run, 'no', shots);
  await recordDecisions(store, run, shots.filter((shot) => shot.type === 'diff'), userId, 'rejected');
  if (run.baselinesApproved) await store.updateRun(run.id, { baselinesApproved: false });
  if (project) await recordActivity(store, project, approval, 'baseline.rejected', { comment });
  return approval;
}

export type AcceptResult =
  | { accepted: true; promoted: boolean }
  | { accepted: false; reason: string; tally: PromotionGateResult['tally'] };

/**
 * Says yes to differences of a run. With the last open one, all of them are saved. Pages without a difference,
 * new ones and those that were not compared, are saved only when their picture is in `alsoSave`, whatever is said
 * about the differences. When the run may not be approved, for example because another reviewer's no stands,
 * nothing is saved.
 */
export async function acceptDifferences(
  store: Store,
  run: Run,
  accepted: ScreenshotRecord[],
  userId: string,
  alsoSave: ScreenshotRecord[] = [],
): Promise<AcceptResult> {
  const latest = new Map<string, string>();
  for (const { screenshotId, decision } of await store.listScreenshotDecisions(run.id)) {
    if (!latest.has(screenshotId)) latest.set(screenshotId, decision); // newest first
  }
  for (const { id } of accepted) latest.set(id, 'accepted');
  const pages = picturesOfRun(run, await store.listScreenshots(run.id));
  const diffs = pages.flatMap(({ diff }) => diff ?? []);
  const complete = diffs.length > 0 && diffs.every(({ id }) => latest.get(id) === 'accepted');
  const saved = new Set(alsoSave.map(({ id }) => id));
  const chosen = pages.filter((page) => (page.diff ? complete : page.shots.some(({ id }) => saved.has(id))));

  if (chosen.length > 0) {
    const result = await savePages(store, run, userId, pages, chosen);
    if (!result.approved) return { accepted: false, reason: result.reason, tally: result.tally };
  }
  if (!complete && accepted.length > 0) {
    const { reason, tally } = await checkApproval(store, run, newReview(run, userId, 'approved'));
    if (reason !== undefined) return { accepted: false, reason, tally };
    await rememberShots(store, run, accepted);
    await recordAnswer(store, run, 'yes', accepted);
    // Only now are they shown as answered: if something failed before, they can be answered again.
    await recordDecisions(store, run, accepted, userId, 'accepted');
  }
  return { accepted: true, promoted: chosen.length > 0 };
}

/**
 * Says no to one difference of a run. A small change needs no approval to become what a monitor
 * compares with, so "no" counts for it too. The page is no baseline of the run any more, and its other pages stay.
 * That is a decision about this difference and no review of the run, so the same person's yes to it is enough to
 * undo it. Returns whether the picture was a baseline.
 */
export async function rejectDifference(store: Store, run: Run, diff: ScreenshotRecord, userId: string): Promise<boolean> {
  const revoked = Boolean(run.baselinesApproved) && !diff.leftOut;
  await rememberShots(store, run, [diff]);
  // Before the picture is left out: if one of these fails, it can be rejected again.
  await recordAnswer(store, run, 'no', [diff]);
  await recordDecisions(store, run, [diff], userId, 'rejected');
  if (!revoked) return false;
  const shots = await store.listScreenshots(run.id);
  const saved = shots.filter((shot) => !shot.leftOut && screenshotGroupKey(shot) !== screenshotGroupKey(diff));
  if (saved.length > 0) await store.leaveOut(run.id, shots.filter((shot) => !saved.includes(shot)).map(({ id }) => id));
  else await store.updateRun(run.id, { baselinesApproved: false });
  const project = run.projectId ? await store.getProjectById(run.projectId) : null;
  if (project) await recordActivity(store, project, newReview(run, userId, 'rejected'), 'baseline.rejected', { route: diff.route, viewport: diff.viewport });
  return true;
}

/** What a person said about each of these differences. The newest decision about one counts. */
async function recordDecisions(store: Store, run: Run, diffs: ScreenshotRecord[], userId: string, decision: 'accepted' | 'rejected') {
  const createdAt = new Date().toISOString();
  await Promise.all(
    diffs.map(({ id }) => store.addScreenshotDecision({ id: crypto.randomUUID(), screenshotId: id, runId: run.id, userId, decision, createdAt })),
  );
}

/** Tells the team what was decided. The decision stands even if this fails. */
async function recordActivity(
  store: Store,
  project: TeamProject,
  review: BaselineApproval,
  action: string,
  detail: Record<string, unknown>,
): Promise<void> {
  try {
    await store.recordActivity({
      id: crypto.randomUUID(),
      teamId: project.teamId,
      userId: review.reviewerUserId,
      action,
      target: review.runId,
      metadata: JSON.stringify({ projectId: project.id, ...detail }),
      createdAt: review.createdAt,
    });
  } catch (err) {
    console.error('[approve] activity was not recorded', err);
  }
}
