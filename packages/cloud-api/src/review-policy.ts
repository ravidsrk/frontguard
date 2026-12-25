/**
 * Multi-user review policy and promotion gate for the hosted review design spike (#294).
 *
 * Rules:
 * - Only each reviewer's latest review counts.
 * - One active rejection of a run from any reviewer blocks promotion. Rejecting a single screenshot blocks that
 *   screenshot and no other, also in an approved run, unless the same reviewer accepted it later. A person who may
 *   no longer review the run cannot take a rejection back, so theirs does not count. A yes takes back one's own
 *   rejection also while another reviewer's still blocks.
 * - Promotion requires explicit human confirmation (`confirmHumanReview: true`, `actorKind: 'human'`).
 * - Judge mode (`judgeMode: true`) and model/agent verdicts cannot supply confirmation.
 * - `axe-core` blocking violations (`#288`) block promotion regardless of visual approvals.
 * - `pixelmatch` remains the sole pass/fail comparator; model text is marked advisory.
 */

import { isRegression } from './outcome.js';
import type { Store } from './db/store.js';

export type ReviewDecision = 'approve' | 'reject';
export type ActorKind = 'human' | 'agent' | 'model';

export interface ShotReviewEvent {
  reviewerId: string;
  decision: ReviewDecision;
  timestampMs: number;
  comment?: string;
}

/** A reviewer's decision about a run, as the store keeps it. */
export interface ReviewRecord {
  reviewerUserId: string;
  status: 'approved' | 'rejected';
  createdAt: string;
  comment?: string;
}

export interface AdvisoryModelNote {
  classification: 'regression' | 'intentional' | 'content_update';
  explanation: string;
  confidence: number;
}

export interface EvaluatedReviewTally {
  latestByReviewer: Map<string, ShotReviewEvent>;
  approvals: string[];
  rejections: string[];
  approved: boolean;
  blockedByRejection: boolean;
}

export interface PromotionGateInput {
  reviews: readonly ShotReviewEvent[];
  /** What to call the reviewers in a reason, by id. */
  names?: ReadonlyMap<string, string>;
  actorKind: ActorKind;
  confirmHumanReview: boolean;
  judgeMode?: boolean;
  axeBlocked?: boolean;
  axeViolationSummary?: string;
  pixelmatchStatus: 'pass' | 'changed' | 'regression' | 'new' | 'error';
  advisoryModelNote?: AdvisoryModelNote;
}

export interface PromotionGateResult {
  allowed: boolean;
  reason?: string;
  /** Nothing but the rejections of other reviewers is in the way. */
  isRejected?: boolean;
  pixelmatchStatus: PromotionGateInput['pixelmatchStatus'];
  modelNoteAdvisoryOnly: true;
  tally: {
    approvals: string[];
    rejections: string[];
  };
}

/**
 * Computes the effective review tally where only each reviewer's latest event counts
 * and any active rejection blocks.
 */
export function evaluateMultiUserReviews(
  events: readonly ShotReviewEvent[],
): EvaluatedReviewTally {
  const latestByReviewer = new Map<string, ShotReviewEvent>();

  for (const event of events) {
    const existing = latestByReviewer.get(event.reviewerId);
    if (!existing || event.timestampMs >= existing.timestampMs) {
      latestByReviewer.set(event.reviewerId, event);
    }
  }

  const approvals: string[] = [];
  const rejections: string[] = [];

  for (const [reviewerId, latest] of latestByReviewer.entries()) {
    if (latest.decision === 'approve') {
      approvals.push(reviewerId);
    } else {
      rejections.push(reviewerId);
    }
  }

  approvals.sort();
  rejections.sort();

  const blockedByRejection = rejections.length > 0;
  const approved = approvals.length > 0 && !blockedByRejection;

  return {
    latestByReviewer,
    approvals,
    rejections,
    approved,
    blockedByRejection,
  };
}

/**
 * Evaluates whether a baseline promotion is permitted under #294, #287, and #288.
 */
export function evaluatePromotionGate(input: PromotionGateInput): PromotionGateResult {
  const tally = evaluateMultiUserReviews(input.reviews);
  const base = {
    pixelmatchStatus: input.pixelmatchStatus,
    modelNoteAdvisoryOnly: true as const,
    tally: {
      approvals: tally.approvals,
      rejections: tally.rejections,
    },
  };

  if (input.judgeMode) {
    return {
      ...base,
      allowed: false,
      reason: 'Judge mode is advisory and cannot promote or confirm baselines (#287).',
    };
  }

  if (input.actorKind !== 'human' || !input.confirmHumanReview) {
    return {
      ...base,
      allowed: false,
      reason:
        'Baseline promotion requires explicit human confirmation (`confirmHumanReview: true` from a human reviewer).',
    };
  }

  if (input.axeBlocked) {
    return {
      ...base,
      allowed: false,
      reason: `Accessibility check failed (${input.axeViolationSummary ?? 'axe-core blocking violations'}). Baselines were not promoted (#288).`,
    };
  }

  if (input.pixelmatchStatus === 'error') {
    return {
      ...base,
      allowed: false,
      reason: 'Cannot promote a capture that failed with a render or comparison error.',
    };
  }

  if (tally.blockedByRejection) {
    return {
      ...base,
      allowed: false,
      isRejected: true,
      reason: `Promotion blocked by rejection from: ${tally.rejections.map((id) => input.names?.get(id) ?? id).join(', ')}.`,
    };
  }

  if (!tally.approved) {
    return {
      ...base,
      allowed: false,
      reason: 'Promotion requires at least one active reviewer approval.',
    };
  }

  return {
    ...base,
    allowed: true,
  };
}

/**
 * Everything the reviewers have said about a run, for {@link evaluatePromotionGate}: the
 * decision that is being made now, the earlier ones, and which of the screenshots it is `about` they rejected.
 */
export async function reviewEventsForRun(
  store: Pick<Store, 'listApprovals' | 'listScreenshotDecisions'>,
  runId: string,
  decision: ReviewRecord,
  about: ReadonlySet<string>,
): Promise<ShotReviewEvent[]> {
  const [earlier, screenshotDecisions] = await Promise.all([
    store.listApprovals(runId),
    store.listScreenshotDecisions(runId),
  ]);
  return approvalsToReviewEvents([decision, ...earlier, ...standingRejections(screenshotDecisions).filter(({ screenshotId }) => about.has(screenshotId))]);
}

/**
 * The rejections of single screenshots that still stand, as review records. A reviewer takes
 * one back by accepting the same screenshot later. Expects the store's order, newest first.
 */
export function standingRejections(
  decisions: ReadonlyArray<{
    userId: string;
    screenshotId: string;
    decision: 'accepted' | 'rejected';
    createdAt: string;
  }>,
): Array<ReviewRecord & { screenshotId: string }> {
  const decided = new Set<string>();
  const standing: Array<ReviewRecord & { screenshotId: string }> = [];
  for (const { userId, screenshotId, decision, createdAt } of decisions) {
    const key = `${userId}|${screenshotId}`;
    if (decided.has(key)) continue;
    decided.add(key);
    if (decision === 'rejected') standing.push({ reviewerUserId: userId, screenshotId, status: 'rejected', createdAt });
  }
  return standing;
}

/**
 * Converts review records into chronological {@link ShotReviewEvent} entries for
 * {@link evaluatePromotionGate}. Takes one newest-first list, or several in a row.
 */
export function approvalsToReviewEvents(approvals: readonly ReviewRecord[]): ShotReviewEvent[] {
  // Store queries return newest-first; reverse so equal-millisecond timestamps
  // preserve chronological write order. The sort is stable, so it keeps that.
  const time = (a: { createdAt: string }): number => Date.parse(a.createdAt) || 0;
  const ordered = approvals.slice().reverse().sort((a, b) => time(a) - time(b));
  let lastMs = 0;
  return ordered.map((a) => {
    const parsed = Date.parse(a.createdAt);
    const ts = Number.isFinite(parsed) ? Math.max(parsed, lastMs + 1) : lastMs + 1;
    lastMs = ts;
    return {
      reviewerId: a.reviewerUserId,
      decision: a.status === 'approved' ? 'approve' : 'reject',
      timestampMs: ts,
      comment: a.comment,
    };
  });
}

/**
 * Derives the pixelmatch comparator status for a run. First-capture runs that
 * have no prior baseline (`NO_COMPARISON_ERROR`) map to `'new'` so reviewers
 * can approve initial baselines; real execution failures map to `'error'`.
 */
export function deriveRunPixelmatchStatus(
  run: {
    status: string;
    error?: string;
    results?: ReadonlyArray<{ status: string; diffPercentage?: number }> | null;
  },
  noComparisonError: string,
): PromotionGateInput['pixelmatchStatus'] {
  if (run.status === 'failed') {
    if (run.error === noComparisonError) return 'new';
    return 'error';
  }
  const results = run.results ?? [];
  if (results.some(isRegression)) return 'regression';
  if (results.some((r) => (r.diffPercentage ?? 0) > 0)) return 'changed';
  return 'pass';
}
