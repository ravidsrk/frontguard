/**
 * Approves a run's screenshots as the new baselines, or rejects them. The API, the team review
 * route and the dashboard all go through here, so they apply the same rules and
 * leave the same trail.
 *
 * @module approve-run
 */

import { canUserApproveRun } from './auth/run-access.js';
import type { ScreenshotRecord, Store } from './db/store.js';
import type { BaselineApproval, TeamProject } from './db/teams.js';
import { recordAnswer } from './monitor-baselines.js';
import { NO_COMPARISON_ERROR } from './processor.js';
import {
  deriveRunPixelmatchStatus,
  evaluatePromotionGate,
  reviewEventsForRun,
  type PromotionGateInput,
  type PromotionGateResult,
} from './review-policy.js';
import { promoteRunCurrentScreenshotsToBaseline } from './storage/persist-screenshots.js';
import type { Run } from './types.js';

/** What the reviewer sent along. Everything but the comment defaults to a person's plain approval. */
export type ApproveRunOptions = Partial<
  Pick<PromotionGateInput, 'actorKind' | 'confirmHumanReview' | 'judgeMode' | 'axeBlocked' | 'axeViolationSummary'>
> & { comment?: string };

export type ApproveRunResult =
  | { approved: true; approval: BaselineApproval }
  | { approved: false; reason: string; tally: PromotionGateResult['tally'] };

/** Why a run has nothing to approve, whoever asks. */
async function nothingToApprove(store: Store, run: Run): Promise<string | undefined> {
  if (run.status === 'queued' || run.status === 'running') return 'The run has not finished yet.';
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

export async function approveRun(
  store: Store,
  run: Run,
  userId: string,
  { comment, ...options }: ApproveRunOptions = {},
): Promise<ApproveRunResult> {
  const project = run.projectId ? await store.getProjectById(run.projectId) : null;
  const approval: BaselineApproval = {
    id: crypto.randomUUID(),
    runId: run.id,
    projectId: project?.id,
    reviewerUserId: userId,
    status: 'approved',
    comment,
    createdAt: new Date().toISOString(),
  };
  const gate = evaluatePromotionGate({
    ...(await standingReviews(store, approval)),
    actorKind: options.actorKind ?? 'human',
    confirmHumanReview: options.confirmHumanReview ?? true,
    judgeMode: options.judgeMode ?? false,
    axeBlocked: options.axeBlocked ?? false,
    axeViolationSummary: options.axeViolationSummary,
    pixelmatchStatus: deriveRunPixelmatchStatus(run, NO_COMPARISON_ERROR),
  });
  const reason = (await nothingToApprove(store, run)) ?? gate.reason;

  if (reason === undefined) {
    // The images first: if one cannot be saved, the run is not approved and can be tried again.
    await promoteRunCurrentScreenshotsToBaseline(store, run.id);
    await recordAnswer(store, run, 'yes');
    await store.addApproval(approval);
    await store.updateRun(run.id, { baselinesApproved: true });
  }
  if (project) {
    const detail = reason === undefined ? { comment } : { reason, tally: gate.tally };
    await recordReview(store, project, approval, reason === undefined ? 'baseline.approved' : 'baseline.approval_blocked', detail);
  }
  return reason === undefined ? { approved: true, approval } : { approved: false, reason, tally: gate.tally };
}

/**
 * Rejects a run. When it was approved, its images are no longer baselines, so later runs and
 * the checks of its monitor are compared with what was approved before. With `only`, the monitor
 * keeps comparing with the pictures of the other pages.
 */
export async function rejectRun(
  store: Store,
  run: Run,
  userId: string,
  comment?: string,
  only?: ScreenshotRecord,
): Promise<BaselineApproval> {
  const project = run.projectId ? await store.getProjectById(run.projectId) : null;
  const approval: BaselineApproval = {
    id: crypto.randomUUID(),
    runId: run.id,
    projectId: project?.id,
    reviewerUserId: userId,
    status: 'rejected',
    comment,
    createdAt: new Date().toISOString(),
  };
  await store.addApproval(approval);
  // Before the run loses its approval: if this fails, it can be rejected again.
  await recordAnswer(store, run, 'no', only);
  if (run.baselinesApproved) await store.updateRun(run.id, { baselinesApproved: false });
  if (project) await recordReview(store, project, approval, 'baseline.rejected', { comment });
  return approval;
}

/**
 * Answers for one difference of a run. A small change needs no approval to become what a monitor
 * compares with, so "no" counts for it too. A run is approved as a whole or not at all, so "no"
 * takes its approval back. Returns whether it did.
 */
export async function answerDifference(
  store: Store,
  run: Run,
  diff: ScreenshotRecord,
  userId: string,
  answer: 'yes' | 'no',
): Promise<boolean> {
  if (answer === 'no' && run.baselinesApproved) {
    await rejectRun(store, run, userId, undefined, diff);
    return true;
  }
  await recordAnswer(store, run, answer, diff);
  return false;
}

/** Adds a review to the team's activity. The review itself stands even if this fails. */
async function recordReview(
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
