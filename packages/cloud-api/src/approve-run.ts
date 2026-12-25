/**
 * Approves a run's screenshots as the new baselines, or rejects them. The API, the team review
 * route and the dashboard all go through here, so they apply the same rules and
 * leave the same trail.
 *
 * An approval saves the pictures it names and no others. A page that was not compared can be broken, so it is
 * left out until somebody chooses its picture. A run is approved as soon as one of its pictures is saved.
 *
 * Answers to single differences wait for each other: once every difference has one, the accepted ones become
 * baselines and the rejected ones are left out, in whatever order the answers came.
 *
 * @module approve-run
 */

import { canUserApproveRun } from './auth/run-access.js';
import { isOfThisAddress } from './db/monitors.js';
import type { ScreenshotDecision, ScreenshotRecord, Store } from './db/store.js';
import type { BaselineApproval, TeamProject } from './db/teams.js';
import { rememberShots } from './known-pages.js';
import { recordAnswer } from './monitor-baselines.js';
import { NO_COMPARISON_ERROR } from './outcome.js';
import {
  deriveRunPixelmatchStatus,
  evaluatePromotionGate,
  reviewEventsForRun,
  standingRejections,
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

/** The reviews of the people who may review the run now, with their names. Of single differences only those in `about`. */
async function standingReviews(
  store: Store,
  approval: BaselineApproval,
  about: ScreenshotRecord[],
): Promise<Pick<PromotionGateInput, 'reviews' | 'names'>> {
  const reviews = await reviewEventsForRun(store, approval.runId, approval, new Set(about.map(({ id }) => id)));
  const names = new Map<string, string>();
  for (const id of new Set(reviews.map((review) => review.reviewerId))) {
    if (id !== approval.reviewerUserId && !(await canUserApproveRun(store, approval.runId, id))) continue;
    const user = await store.getUser(id);
    names.set(id, user?.githubLogin ?? user?.email ?? id);
  }
  return { reviews: reviews.filter((review) => names.has(review.reviewerId)), names };
}

/** Why this approval of these differences may not be given, and who said what. */
async function checkApproval(
  store: Store,
  run: Run,
  approval: BaselineApproval,
  about: ScreenshotRecord[],
  options: ApproveRunOptions = {},
): Promise<Pick<PromotionGateResult, 'reason' | 'isRejected' | 'tally'>> {
  const gate = evaluatePromotionGate({
    ...(await standingReviews(store, approval, about)),
    actorKind: options.actorKind ?? 'human',
    confirmHumanReview: options.confirmHumanReview ?? true,
    judgeMode: options.judgeMode ?? false,
    axeBlocked: options.axeBlocked ?? false,
    axeViolationSummary: options.axeViolationSummary,
    pixelmatchStatus: deriveRunPixelmatchStatus(run, NO_COMPARISON_ERROR),
  });
  const nothing = await nothingToApprove(store, run);
  return { reason: nothing ?? gate.reason, isRejected: !nothing && gate.isRejected, tally: gate.tally };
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

/**
 * With a yes, a person takes back their own no, also when nothing is saved because another reviewer's no stands. Or
 * two who said no to the same page could never undo it, because each would wait for the other. Before the rules are
 * applied, so that of two who take it back at the same moment, at least one finds no rejection any more. Only a yes
 * that is refused needs this: one that counts replaces the no. Returns whether there was a no to take back.
 */
async function takeBackOwnNo(store: Store, run: Run, userId: string, diffs: ScreenshotRecord[], options: ApproveRunOptions = {}): Promise<boolean> {
  const mine = standingRejections(await store.listScreenshotDecisions(run.id)).filter((no) => no.reviewerUserId === userId);
  const saidNoToRun = (await store.listApprovals(run.id)).find((review) => review.reviewerUserId === userId)?.status === 'rejected';
  if (mine.length === 0 && !saidNoToRun) return false;
  const approval = newReview(run, userId, 'approved');
  const { reason, isRejected } = await checkApproval(store, run, approval, [], options);
  if (reason !== undefined && !isRejected) return false;
  const refused = await refusedByOthers(store, run, userId);
  const blocked = diffs.filter(({ id }) => isRejected || refused.has(id));
  const said = blocked.filter(({ id }) => mine.some((no) => no.screenshotId === id));
  if (said.length === 0 && !(saidNoToRun && (isRejected || blocked.length > 0))) return false;
  await store.withdrawRejections(run.id, userId, said.map(({ id }) => id));
  const project = run.projectId ? await store.getProjectById(run.projectId) : null;
  if (project) await recordActivity(store, project, approval, 'baseline.rejection_withdrawn', { pages: said.map(({ route, viewport }) => ({ route, viewport })) });
  return true;
}
const TAKEN_BACK = 'You took your rejection back, but another reviewer still rejects it.';

/** The differences that a reviewer other than this one said no to. */
async function refusedByOthers(store: Store, run: Run, userId: string): Promise<Set<string>> {
  const refused = standingRejections(await store.listScreenshotDecisions(run.id)).filter((no) => no.reviewerUserId !== userId);
  const counts = new Map<string, boolean>();
  for (const { reviewerUserId: id } of refused) if (!counts.has(id)) counts.set(id, await canUserApproveRun(store, run.id, id));
  return new Set(refused.flatMap((no) => (counts.get(no.reviewerUserId) ? no.screenshotId : [])));
}

/**
 * Approves the run as a whole. The pages that were not compared are left out, unless the caller asks for them, and
 * so are those that another reviewer said no to.
 */
export async function approveRun(store: Store, run: Run, userId: string, options: ApproveRunOptions = {}): Promise<ApproveRunResult> {
  const pages = picturesOfRun(run, await store.listScreenshots(run.id));
  const wanted = pages.filter((page) => options.saveNotCompared || !page.notCompared);
  const tookBack = await takeBackOwnNo(store, run, userId, diffsOf(wanted), options);
  const refused = await refusedByOthers(store, run, userId);
  const chosen = wanted.filter(({ diff }) => !diff || !refused.has(diff.id));
  // When nothing else is left, the refusal names the person who said no.
  const saved = chosen.length > 0 ? chosen : wanted;
  const result = await savePages(store, run, userId, pages, saved, diffsOf(saved), options);
  return result.approved || !tookBack ? result : { ...result, reason: `${TAKEN_BACK} ${result.reason}` };
}

const diffsOf = (pages: PagePictures[]): ScreenshotRecord[] => pages.flatMap(({ diff }) => diff ?? []);

/**
 * Makes the pictures of the `chosen` pages of a run baselines, and leaves out the others that are none yet.
 * The user says yes to the `accepted` differences with it.
 */
async function savePages(
  store: Store,
  run: Run,
  userId: string,
  pages: PagePictures[],
  chosen: PagePictures[],
  accepted: ScreenshotRecord[],
  { comment, ...options }: ApproveRunOptions = {},
): Promise<ApproveRunResult> {
  const project = run.projectId ? await store.getProjectById(run.projectId) : null;
  const approval = newReview(run, userId, 'approved', project?.id, comment);
  const checked = await checkApproval(store, run, approval, diffsOf(chosen), options);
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
    await recordDecisions(store, run, accepted, userId, 'accepted');
    await store.addApproval(approval);
    await store.updateRun(run.id, { baselinesApproved: true });
    // Somebody may have said no while these were saved, when the run did not look approved yet.
    const latest = latestDecisions(await store.listScreenshotDecisions(run.id));
    for (const diff of diffsOf(chosen)) if (latest.get(diff.id)?.decision === 'rejected') await takeOut(store, run.id, diff);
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

/** The newest decision about each difference, which is the one that counts. The store lists the newest first. */
const latestDecisions = (decisions: ScreenshotDecision[]): Map<string, ScreenshotDecision> =>
  new Map(decisions.map((decision) => [decision.screenshotId, decision] as const).reverse());

/**
 * Says yes to differences of a run. As soon as every difference has an answer, the accepted ones are saved. Pages
 * without a difference, new ones and those that were not compared, are saved only when their picture is in
 * `alsoSave`, whatever is said about the differences. When one of them may not be approved, for example because
 * another reviewer's no to it stands, nothing is saved.
 */
export async function acceptDifferences(
  store: Store,
  run: Run,
  accepted: ScreenshotRecord[],
  userId: string,
  alsoSave: ScreenshotRecord[] = [],
): Promise<AcceptResult> {
  const tookBack = await takeBackOwnNo(store, run, userId, accepted);
  const result = await accept(store, run, accepted, userId, alsoSave);
  return result.accepted || !tookBack ? result : { ...result, reason: `${TAKEN_BACK} ${result.reason}` };
}

async function accept(store: Store, run: Run, accepted: ScreenshotRecord[], userId: string, alsoSave: ScreenshotRecord[]): Promise<AcceptResult> {
  const latest = latestDecisions(await store.listScreenshotDecisions(run.id));
  const now = new Set(accepted.map(({ id }) => id));
  const pages = picturesOfRun(run, await store.listScreenshots(run.id));
  const complete = diffsOf(pages).every(({ id }) => now.has(id) || latest.has(id));
  const isYes = ({ id }: ScreenshotRecord) => now.has(id) || latest.get(id)?.decision === 'accepted';
  const saved = new Set(alsoSave.map(({ id }) => id));
  const chosen = pages.filter(({ diff, shots }) => (diff ? complete && isYes(diff) : shots.some(({ id }) => saved.has(id))));
  const waiting = complete ? [] : accepted;

  if (waiting.length > 0) {
    const { reason, tally } = await checkApproval(store, run, newReview(run, userId, 'approved'), waiting);
    if (reason !== undefined) return { accepted: false, reason, tally };
  }
  if (chosen.length > 0) {
    const result = await savePages(store, run, userId, pages, chosen, complete ? accepted : []);
    if (!result.approved) return { accepted: false, reason: result.reason, tally: result.tally };
  }
  if (waiting.length > 0) {
    await rememberShots(store, run, waiting);
    await recordAnswer(store, run, 'yes', waiting);
    // Only now are they shown as answered: if something failed before, they can be answered again.
    await recordDecisions(store, run, waiting, userId, 'accepted');
    // The last other answer may have come at the same moment. Then neither of the two saw all of them.
    if (await saveAccepted(store, run.id)) return { accepted: true, promoted: true };
  }
  return { accepted: true, promoted: chosen.length > 0 };
}

/**
 * Saves the accepted differences of a run that are no baselines yet, if every difference has an answer. `rejected`
 * is one that is being rejected now. The approval is that of the person who accepted last. Returns whether it saved any.
 */
async function saveAccepted(store: Store, runId: string, rejected?: ScreenshotRecord): Promise<boolean> {
  const run = await store.getRun(runId);
  if (!run) return false;
  const latest = latestDecisions(await store.listScreenshotDecisions(runId));
  const pages = picturesOfRun(run, await store.listScreenshots(runId));
  if (diffsOf(pages).some(({ id }) => id !== rejected?.id && !latest.has(id))) return false;
  const chosen = pages.filter(({ diff }) => diff && diff.id !== rejected?.id && latest.get(diff.id)!.decision === 'accepted');
  const unsaved = diffsOf(chosen.filter((page) => !isSaved(run, page) && !hasNoPicture(page)));
  if (unsaved.length === 0) return false;
  const [last] = unsaved.map(({ id }) => latest.get(id)!).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const { reason } = await checkApproval(store, run, newReview(run, last!.userId, 'approved'), diffsOf(chosen));
  return reason === undefined && (await savePages(store, run, last!.userId, pages, chosen, [])).approved;
}

/**
 * Says no to one difference of a run. A small change needs no approval to become what a monitor
 * compares with, so "no" counts for it too. The page is no baseline of the run any more, and its other pages stay.
 * That is a decision about this difference and no review of the run, so the same person's yes to it is enough to
 * undo it, unless another reviewer said no as well. When it was the last one without an answer, the accepted ones are
 * saved. Returns whether the picture was a baseline (`revoked`), and whether others were saved (`promoted`).
 */
export async function rejectDifference(
  store: Store,
  run: Run,
  diff: ScreenshotRecord,
  userId: string,
): Promise<{ revoked: boolean; promoted: boolean }> {
  await rememberShots(store, run, [diff]);
  // The decision comes last: if one of these fails, the page still asks about this difference.
  await recordAnswer(store, run, 'no', [diff]);
  const promoted = await saveAccepted(store, run.id, diff);
  await recordDecisions(store, run, [diff], userId, 'rejected');
  const revoked = await takeOut(store, run.id, diff);
  if (revoked) {
    const project = run.projectId ? await store.getProjectById(run.projectId) : null;
    if (project) await recordActivity(store, project, newReview(run, userId, 'rejected'), 'baseline.rejected', { route: diff.route, viewport: diff.viewport });
  }
  // The last other answer may have come at the same moment. Then neither of the two saw all of them.
  return { revoked, promoted: promoted || (await saveAccepted(store, run.id)) };
}

/** A rejected page is no baseline of the run any more. Returns whether it was one. */
async function takeOut(store: Store, runId: string, diff: ScreenshotRecord): Promise<boolean> {
  const run = await store.getRun(runId);
  const shots = await store.listScreenshots(runId);
  const isOfPage = (shot: ScreenshotRecord) => screenshotGroupKey(shot) === screenshotGroupKey(diff);
  if (!run?.baselinesApproved || shots.every((shot) => shot.leftOut || !isOfPage(shot))) return false;
  // Again, because it may have become a baseline only after the answer was recorded.
  await recordAnswer(store, run, 'no', [diff]);
  const saved = shots.filter((shot) => !shot.leftOut && !isOfPage(shot));
  if (saved.length > 0) await store.leaveOut(runId, shots.filter((shot) => !saved.includes(shot)).map(({ id }) => id));
  else await store.updateRun(runId, { baselinesApproved: false });
  return true;
}

/** Keeps what a person said about each of these differences. */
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
