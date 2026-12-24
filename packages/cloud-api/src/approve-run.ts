/**
 * Approves a run's screenshots as the new baselines. The API, the team review
 * route and the dashboard all go through here, so they apply the same rules and
 * leave the same trail.
 *
 * @module approve-run
 */

import type { Store } from './db/store.js';
import type { BaselineApproval } from './db/teams.js';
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
    reviews: await reviewEventsForRun(store, run.id, approval),
    actorKind: options.actorKind ?? 'human',
    confirmHumanReview: options.confirmHumanReview ?? true,
    judgeMode: options.judgeMode ?? false,
    axeBlocked: options.axeBlocked ?? false,
    axeViolationSummary: options.axeViolationSummary,
    pixelmatchStatus: deriveRunPixelmatchStatus(run, NO_COMPARISON_ERROR),
  });
  const reason = (await nothingToApprove(store, run)) ?? gate.reason;

  if (reason === undefined) {
    await store.addApproval(approval);
    await store.updateRun(run.id, { baselinesApproved: true });
    await promoteRunCurrentScreenshotsToBaseline(store, run.id);
  }
  if (project) {
    const detail = reason === undefined ? { comment } : { reason, tally: gate.tally };
    try {
      await store.recordActivity({
        id: crypto.randomUUID(),
        teamId: project.teamId,
        userId,
        action: reason === undefined ? 'baseline.approved' : 'baseline.approval_blocked',
        target: run.id,
        metadata: JSON.stringify({ projectId: project.id, ...detail }),
        createdAt: approval.createdAt,
      });
    } catch (err) {
      console.error('[approve] activity was not recorded', err);
    }
  }
  return reason === undefined ? { approved: true, approval } : { approved: false, reason, tally: gate.tally };
}
