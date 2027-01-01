/**
 * Approves a run's screenshots as the new baselines, or rejects them. The API, the team review
 * route and the dashboard all go through here, so they apply the same rules and
 * leave the same trail.
 *
 * An approval saves the pictures it names and no others, without those that another reviewer rejects. A page that was not compared can be broken, so it is
 * left out until somebody chooses its picture. A run is approved as soon as one of its pictures is saved.
 *
 * A change whose own picture was not stored cannot be accepted, and the others do not wait for an answer to it.
 *
 * Answers to single differences wait for each other: once every difference has one, the accepted ones become
 * baselines and the rejected ones are left out, in whatever order the answers came. A saved page stays saved until
 * somebody says no to it, also when whoever accepted it may not review any more. Which answers count: `page-answers.ts`.
 *
 * @module approve-run
 */

import { isolate } from './page-text.js';
import { isOfThisAddress } from './db/monitors.js';
import type { ScreenshotRecord, Store } from './db/store.js';
import type { BaselineApproval, TeamProject } from './db/teams.js';
import { rememberShots } from './known-pages.js';
import { recordAnswer } from './monitor-baselines.js';
import { isBaselineComparison, isRegression, isResultError, NO_COMPARISON_ERROR } from './outcome.js';
import { answerByShot, answerTo, readAnswers, type Answer } from './page-answers.js';
import { deriveRunPixelmatchStatus, evaluatePromotionGate, type PromotionGateInput, type PromotionGateResult } from './review-policy.js';
import { askedAbout, isSaved, nameOfResult, pictureName, picturesOfRun, resultsWithoutPictures, screenshotGroupKey, type PagePictures, type PictureName } from './run-pictures.js';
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
  | { approved: true; reason?: undefined; approval: BaselineApproval; notSaved: PictureName[]; stillRejected?: string }
  | { approved: false; reason: string; isRejected?: boolean; tally: PromotionGateResult['tally'] };

const NOTHING_COMPARED =
  'No page of this run was compared, so the approval would save nothing. Choose the screenshots to save on the page of the run in the dashboard, or send saveNotCompared.';

const NO_PICTURE = 'The new screenshots were not stored, so there is nothing to save. Start the run again.';

/** When a check fails, it is tried again, and the history has only the last try. */
export const NOT_IN_HISTORY = 'This run is not in the history of its monitor, so nothing would be compared with its pictures.';
export const EARLIER_ADDRESS = 'This check is of an earlier address of its monitor, so nothing would be compared with its pictures.';

export const NOT_FINISHED = 'The run has not finished yet.';

/** Why no answer about this run changes anything, if that is so. A run of a project counts anyway. */
export async function whyNoAnswerCounts(store: Store, run: Run): Promise<string | undefined> {
  if (run.status === 'queued' || run.status === 'running') return NOT_FINISHED;
  const monitorId = await store.getRunMonitor(run.id);
  if (!monitorId) return undefined;
  const monitor = run.projectId ? null : await store.getMonitor(monitorId);
  if (monitor && !isOfThisAddress(monitor, run)) return EARLIER_ADDRESS;
  return (await store.listMonitorsOfRun(run.id)).length === 0 ? NOT_IN_HISTORY : undefined;
}

/** Why a run has nothing to approve, whoever asks. */
async function nothingToApprove(store: Store, run: Run): Promise<string | undefined> {
  const noUse = await whyNoAnswerCounts(store, run);
  if (noUse) return noUse;
  if (run.status !== 'failed' || run.error !== NO_COMPARISON_ERROR) return undefined;
  // A first run is stored as failed, because there was nothing to compare with.
  const shots = await store.listScreenshots(run.id);
  return shots.some((s) => s.type === 'current' || s.type === 'baseline')
    ? undefined
    : 'The run has no screenshots to approve.';
}

/** What each reviewer says about these pages, with their names. `userId` says yes to them now. */
async function reviewsOf(store: Store, runId: string, userId: string, pages: PagePictures[]): Promise<Pick<PromotionGateInput, 'reviews' | 'names' | 'rejectedPages'>> {
  const about = new Map(pages.map((page) => [askedAbout(page).id, page]));
  const nos = new Map<PagePictures, string[]>();
  const says = new Map<string, Answer>();
  for (const { userId: id, screenshotId, decision } of (await readAnswers(store, runId)).counting) {
    const page = about.get(screenshotId);
    if (!page) continue;
    if (says.get(id) !== 'rejected') says.set(id, decision);
    if (decision === 'rejected' && id !== userId) nos.set(page, [...(nos.get(page) ?? []), id]);
  }
  says.set(userId, 'accepted');
  const names = new Map<string, string>();
  for (const id of says.keys()) {
    const user = await store.getUser(id);
    names.set(id, user?.githubLogin ?? user?.email ?? id);
  }
  const lines = pages.flatMap((page) => (nos.has(page) ? `${nameInText(page)} by ${nos.get(page)!.map((id) => names.get(id)).join(' and ')}` : []));
  const more = lines.length > MAX_NAMED ? `, and ${lines.length - MAX_NAMED} more` : '';
  return {
    reviews: [...says].map(([reviewerId, answer]) => ({ reviewerId, decision: answer === 'accepted' ? 'approve' : 'reject', timestampMs: 0 })),
    names,
    ...(lines.length > 0 ? { rejectedPages: `Still rejected: ${lines.slice(0, MAX_NAMED).join(', ')}${more}.` } : {}),
  };
}
/** So many rejected pages are named in a sentence. */
const MAX_NAMED = 10;
const nameInText = ({ shots: [shot] }: PagePictures): string => `${isolate(shot!.route)} @ ${shot!.viewport}px ${shot!.browser}`;

/** Why this person's yes to these pages may not be given, and who said what. */
async function checkApproval(
  store: Store,
  run: Run,
  userId: string,
  pages: PagePictures[],
  options: ApproveRunOptions = {},
): Promise<Pick<PromotionGateResult, 'reason' | 'isRejected' | 'tally'>> {
  const { rejectedPages, ...reviews } = await reviewsOf(store, run.id, userId, pages);
  const gate = evaluatePromotionGate({
    ...reviews,
    // Who asks about one page knows which one it is.
    ...(pages.length > 1 ? { rejectedPages } : {}),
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
async function takeBackOwnNo(store: Store, run: Run, userId: string, pages: PagePictures[], options: ApproveRunOptions = {}): Promise<boolean> {
  const { counting } = await readAnswers(store, run.id);
  const said = pages.filter((page) => {
    const nos = counting.filter(({ screenshotId, decision }) => screenshotId === askedAbout(page).id && decision === 'rejected');
    return nos.some((no) => no.userId === userId) && nos.some((no) => no.userId !== userId);
  });
  if (said.length === 0 || (await checkApproval(store, run, userId, [], options)).reason !== undefined) return false;
  await recordAnswers(store, run, said, userId, 'accepted');
  const project = run.projectId ? await store.getProjectById(run.projectId) : null;
  if (project) await recordActivity(store, project, newReview(run, userId, 'approved'), 'baseline.rejection_withdrawn', { pages: said.map(pictureName) });
  return true;
}

/**
 * Gives this yes, and again if a no of its own person is still in the way: another one can have come since the first look.
 * Whoever gives the last answer that was missing saves what is accepted, also when their own yes was refused.
 */
async function sayYes<T extends { reason?: string }>(store: Store, run: Run, takeBack: () => Promise<boolean>, attempt: () => Promise<T>): Promise<T> {
  let tookBack = await takeBack();
  let result = await attempt();
  while (await takeBack()) {
    tookBack = true;
    result = await attempt();
  }
  // Also when nothing was taken back: an answer can stop to count because its person may not review any more.
  await saveAccepted(store, run.id);
  return tookBack && result.reason !== undefined ? { ...result, reason: `${TAKEN_BACK} ${result.reason}` } : result;
}
const TAKEN_BACK = 'You took your rejection back, but another reviewer still rejects it.';

/** The `pages` of which others' rejections stand, as a sentence after a yes that counts for the rest. */
async function stillRejected(store: Store, run: Run, userId: string, pages: PagePictures[]): Promise<string | undefined> {
  const { rejectedPages } = pages.length > 0 ? await reviewsOf(store, run.id, userId, pages) : {};
  return rejectedPages && `Your answer counts for the other pages. ${rejectedPages}`;
}

/** The same for whoever opens the run after a yes that did not count for every page. */
export async function rejectedByOthers(store: Store, run: Run, userId: string): Promise<string | undefined> {
  const pages = picturesOfRun(run, await store.listScreenshots(run.id));
  return stillRejected(store, run, userId, pages.filter(await refusedByOthers(store, run, userId)));
}

/** Whether a reviewer other than this one says no to a page. */
async function refusedByOthers(store: Store, run: Run, userId: string): Promise<(page: PagePictures) => boolean> {
  const { counting } = await readAnswers(store, run.id);
  const refused = new Set(counting.flatMap((no) => (no.decision === 'rejected' && no.userId !== userId ? no.screenshotId : [])));
  return (page) => refused.has(askedAbout(page).id);
}

/**
 * Approves the run as a whole. The pages that were not compared are left out, unless the caller asks for them, and
 * so are those that another reviewer said no to.
 */
export async function approveRun(store: Store, run: Run, userId: string, options: ApproveRunOptions = {}): Promise<ApproveRunResult> {
  const pages = picturesOfRun(run, await store.listScreenshots(run.id));
  const wanted = pages.filter((page) => page.own && (options.saveNotCompared || !page.notCompared));
  const approve = async (): Promise<ApproveRunResult> => {
    const isRefused = await refusedByOthers(store, run, userId);
    const chosen = wanted.filter((page) => !isRefused(page));
    // When nothing else is left, the refusal names the person who said no.
    const saved = chosen.length > 0 ? chosen : wanted;
    const result = await savePages(store, run, userId, pages, saved, saved, options);
    // Somebody said no to one of them since. That stops none of the others.
    if (!result.approved && result.isRejected && chosen.length > 0) return approve();
    return result.approved ? { ...result, stillRejected: await stillRejected(store, run, userId, wanted.filter(isRefused)) } : result;
  };
  return sayYes(store, run, () => takeBackOwnNo(store, run, userId, wanted, options), approve);
}

const shotsOf = (pages: PagePictures[]): ScreenshotRecord[] => pages.flatMap(({ shots }) => shots);
const keyOf = ({ shots }: PagePictures): string => screenshotGroupKey(shots[0]!);

/**
 * Makes the pictures of the `chosen` pages of a run baselines, next to those that are. The user says yes to the
 * `accepted` pages with it.
 */
async function savePages(
  store: Store,
  run: Run,
  userId: string,
  pages: PagePictures[],
  chosen: PagePictures[],
  accepted: PagePictures[],
  { comment, ...options }: ApproveRunOptions = {},
): Promise<ApproveRunResult> {
  const project = run.projectId ? await store.getProjectById(run.projectId) : null;
  const approval = newReview(run, userId, 'approved', project?.id, comment);
  const checked = await checkApproval(store, run, userId, chosen, options);
  const { tally } = checked;
  const lost = resultsWithoutPictures(run, pages);
  const isLost = pages.some((page) => page.isChange && !page.own) || lost.some((result) => !isResultError(result));
  // What can be saved after all is the better hint, unless a page was compared.
  const canSaveMore = !isLost && pages.some((page) => page.notCompared && page.own);
  const nothing = canSaveMore ? NOTHING_COMPARED : isLost || lost.length > 0 ? NO_PICTURE : pages.length > 0 ? NOTHING_COMPARED : undefined;
  const reason = checked.reason ?? (chosen.length === 0 ? nothing : undefined);
  const leftOut = pages.filter((page) => !chosen.includes(page) && !isSaved(run, page));

  if (reason === undefined) {
    // From here on none of these pages is new, whatever fails or is taken back later.
    await rememberShots(store, run, shotsOf(chosen));
    const keys = new Set(chosen.map(keyOf));
    const isChosen = (shot: ScreenshotRecord) => keys.has(screenshotGroupKey(shot));
    // The images first: if one cannot be saved, the run is not approved and can be tried again.
    await promoteRunCurrentScreenshotsToBaseline(store, run.id, isChosen);
    await recordAnswer(store, run, 'yes', shotsOf(chosen), true);
    await recordAnswers(store, run, accepted, userId, 'accepted');
    await store.addApproval(approval);
    const acceptedIn = project ? await lookAcceptedIn(store, run, project.id, chosen) : {};
    await store.savePictures(run.id, (await store.listScreenshots(run.id)).filter(isChosen).map(({ id }) => id), acceptedIn);
    // Somebody may have said no while these were saved, when the run did not look approved yet.
    const answers = answerByShot((await readAnswers(store, run.id)).counting);
    await takeOut(store, run.id, chosen.filter((page) => answers.get(askedAbout(page).id)?.decision === 'rejected'));
  }
  if (project) {
    const detail = reason === undefined ? { comment } : { reason, tally };
    await recordActivity(store, project, approval, reason === undefined ? 'baseline.approved' : 'baseline.approval_blocked', detail);
  }
  return reason === undefined ? { approved: true, approval, notSaved: [...leftOut.map(pictureName), ...lost.map((result) => nameOfResult(run, result))] } : { approved: false, reason, isRejected: checked.isRejected, tally };
}

/**
 * For each picture that differs only a little from the baseline of its project, the run in which somebody accepted that
 * look of the page. Alerts name an open problem by it. Kept with the picture, so it outlives that run.
 */
async function lookAcceptedIn(store: Store, run: Run, projectId: string, chosen: PagePictures[]): Promise<Record<string, string>> {
  const similar = chosen.filter((page) => !isSaved(run, page) && page.result && isBaselineComparison(page.result) && !isRegression(page.result));
  if (similar.length === 0) return {};
  const saved = new Map((await store.listProjectBaselineScreenshots(projectId)).map((shot) => [screenshotGroupKey(shot), shot]));
  return Object.fromEntries(similar.flatMap((page) => {
    const before = saved.get(keyOf(page));
    return before ? page.shots.map(({ id }) => [id, before.acceptedIn ?? before.runId]) : [];
  }));
}

/**
 * Rejects a run. When it was approved, its images are no longer baselines, so later runs and
 * the checks of its monitor are compared with what was approved before. It is a no to each of its
 * pages. With `onlySaved` it is about the pictures that are baselines now, and no others.
 */
export async function rejectRun(
  store: Store,
  run: Run,
  userId: string,
  { comment, onlySaved = false }: { comment?: string; onlySaved?: boolean } = {},
): Promise<BaselineApproval> {
  const project = run.projectId ? await store.getProjectById(run.projectId) : null;
  const pages = picturesOfRun(run, await store.listScreenshots(run.id)).filter((page) => !onlySaved || isSaved(run, page));
  const approval = newReview(run, userId, 'rejected', project?.id, comment);
  // Somebody else took the last ones back meanwhile.
  if (onlySaved && pages.length === 0) return approval;
  await rememberShots(store, run, shotsOf(pages));
  await store.addApproval(approval);
  // Before the run loses its approval: if this fails, it can be rejected again.
  await recordAnswer(store, run, 'no', shotsOf(pages));
  // At the time of the review: migration 011 knows by that which reviews have their answers to pages already.
  await recordAnswers(store, run, pages, userId, 'rejected', approval.createdAt);
  await takeOut(store, run.id, pages); // with what somebody saved meanwhile
  if (project) await recordActivity(store, project, approval, 'baseline.rejected', { comment });
  return approval;
}

export type AcceptResult =
  | { accepted: true; reason?: undefined; promoted: boolean; /** The named pages that were not accepted: others reject them, or they have no new picture. */ refused: PagePictures[]; stillRejected?: string }
  | { accepted: false; reason: string; tally: PromotionGateResult['tally'] };

/**
 * Says yes to differences of a run. As soon as every difference has an answer, the accepted ones are saved. Pages
 * without a difference, new ones and those that were not compared, are saved only when their picture is in
 * `alsoSave`, whatever is said about the differences. A change whose own picture was not stored cannot be accepted. Pages
 * that another reviewer rejects are left out, and `stillRejected` names them. If no other page is left, the yes is refused.
 */
export async function acceptDifferences(
  store: Store,
  run: Run,
  accepted: ScreenshotRecord[],
  userId: string,
  alsoSave: ScreenshotRecord[] = [],
): Promise<AcceptResult> {
  const named = new Set([...accepted, ...alsoSave].map(({ id }) => id));
  const pages = picturesOfRun(run, await store.listScreenshots(run.id));
  const isNamed = ({ shots }: PagePictures) => shots.some(({ id }) => named.has(id));
  const wanted = pages.filter((page) => isNamed(page) && page.own);
  const lost = pages.filter((page) => isNamed(page) && !page.own);
  return sayYes(
    store,
    run,
    () => takeBackOwnNo(store, run, userId, wanted),
    async () => {
      if (wanted.length === 0 && lost.length > 0) {
        const { reason = NO_PICTURE, tally } = await checkApproval(store, run, userId, []);
        return { accepted: false, reason, tally };
      }
      const result = await accept(store, run, pages, wanted, userId);
      return result.accepted ? { ...result, refused: [...result.refused, ...lost], stillRejected: await stillRejected(store, run, userId, result.refused) } : result;
    },
  );
}

async function accept(store: Store, run: Run, pages: PagePictures[], wanted: PagePictures[], userId: string): Promise<AcceptResult> {
  const isRefused = await refusedByOthers(store, run, userId);
  const refused = wanted.filter(isRefused);
  const given = refused.length < wanted.length ? wanted.filter((page) => !refused.includes(page)) : wanted;
  const { reason, isRejected, tally } = await checkApproval(store, run, userId, given);
  // Somebody said no to one of them since. That stops none of the others.
  if (isRejected && refused.length < wanted.length) return accept(store, run, pages, wanted, userId);
  if (reason !== undefined) return { accepted: false, reason, tally };

  const isNamed = (page: PagePictures) => given.includes(page);
  const unsaved = await acceptedPages(store, run, pages, isNamed);
  const isChosen = (page: PagePictures) => (isNamed(page) ? !page.isChange || unsaved !== undefined : unsaved?.includes(page));
  const chosen = pages.filter(isChosen);
  const waiting = pages.filter((page) => isNamed(page) && !isChosen(page));
  if (chosen.length > 0) {
    const result = await savePages(store, run, userId, pages, chosen, chosen.filter(isNamed));
    if (!result.approved && result.isRejected) return accept(store, run, pages, wanted, userId);
    if (!result.approved) return { accepted: false, reason: result.reason, tally: result.tally };
  }
  if (waiting.length > 0) {
    await rememberShots(store, run, waiting.map(askedAbout));
    await recordAnswer(store, run, 'yes', waiting.map(askedAbout));
    // Only now are they shown as answered: if something failed before, they can be answered again.
    await recordAnswers(store, run, waiting, userId, 'accepted');
    // The last other answer may have come at the same moment. Then neither of the two saw all of them.
    if (await saveAccepted(store, run.id)) return { accepted: true, promoted: true, refused };
  }
  return { accepted: true, promoted: chosen.length > 0, refused };
}

/**
 * The accepted differences of a run that are no baselines yet, or undefined while a difference has no answer.
 * Those of `isYes` count as accepted, and `rejected` is being rejected now.
 */
async function acceptedPages(
  store: Store,
  run: Run,
  pages: PagePictures[],
  isYes: (page: PagePictures) => boolean = () => false,
  rejected?: ScreenshotRecord,
): Promise<PagePictures[] | undefined> {
  const answers = answerByShot((await readAnswers(store, run.id)).counting);
  const found: PagePictures[] = [];
  for (const page of pages) {
    if (!page.isChange || !page.own || askedAbout(page).id === rejected?.id || isSaved(run, page)) continue;
    const answer = isYes(page) ? 'accepted' : answerTo(run, page, answers);
    if (!answer) return undefined;
    if (answer === 'accepted') found.push(page);
  }
  return found;
}

/**
 * Saves the accepted differences of a run as soon as every difference has an answer. `rejected` is one that is being
 * rejected now. The approval is that of the person who accepted last. Returns whether it saved any.
 */
async function saveAccepted(store: Store, runId: string, rejected?: ScreenshotRecord): Promise<boolean> {
  const run = await store.getRun(runId);
  if (!run) return false;
  const pages = picturesOfRun(run, await store.listScreenshots(runId));
  const chosen = await acceptedPages(store, run, pages, undefined, rejected);
  const about = new Set(chosen?.map((page) => askedAbout(page).id));
  const last = (await readAnswers(store, runId)).counting.find(({ screenshotId, decision }) => decision === 'accepted' && about.has(screenshotId));
  if (!chosen || !last || (await checkApproval(store, run, last.userId, chosen)).reason !== undefined) return false;
  return (await savePages(store, run, last.userId, pages, chosen, [])).approved;
}

/**
 * Says no to one change of a run, by the screenshot that its answer is kept with (`askedAbout`). A small change needs no approval to become what a monitor
 * compares with, so "no" counts for it too. The page is no baseline of the run any more, and its other pages stay.
 * That is a decision about this difference and no review of the run, so the same person's yes to it is enough to
 * undo it, unless another reviewer said no as well. When it was the last one without an answer, the accepted ones are
 * saved. Returns whether the picture was a baseline (`revoked`), and whether others were saved (`promoted`).
 */
export async function rejectDifference(
  store: Store,
  run: Run,
  asked: ScreenshotRecord,
  userId: string,
): Promise<{ revoked: boolean; promoted: boolean }> {
  const page = picturesOfRun(run, await store.listScreenshots(run.id)).filter((other) => other.isChange && askedAbout(other).id === asked.id);
  await rememberShots(store, run, [asked]);
  // The decision comes last: if one of these fails, the page still asks about this difference.
  await recordAnswer(store, run, 'no', [asked]);
  const promoted = await saveAccepted(store, run.id, asked);
  await recordAnswers(store, run, page, userId, 'rejected');
  const revoked = await takeOut(store, run.id, page);
  if (revoked) {
    const project = run.projectId ? await store.getProjectById(run.projectId) : null;
    if (project) await recordActivity(store, project, newReview(run, userId, 'rejected'), 'baseline.rejected', { route: asked.route, viewport: asked.viewport });
  }
  // The last other answer may have come at the same moment. Then neither of the two saw all of them.
  return { revoked, promoted: (await saveAccepted(store, run.id)) || promoted };
}

/** Rejected pages are no baselines of the run any more. Returns whether one was. */
async function takeOut(store: Store, runId: string, rejected: PagePictures[]): Promise<boolean> {
  if (rejected.length === 0) return false;
  const run = await store.getRun(runId);
  const keys = new Set(rejected.map(keyOf));
  const pages = picturesOfRun(run, await store.listScreenshots(runId)).filter((page) => keys.has(keyOf(page)));
  if (!run || !pages.some((page) => isSaved(run, page))) return false;
  // Again, because they may have become baselines only after the answer was recorded.
  await recordAnswer(store, run, 'no', shotsOf(pages));
  return store.leaveOut(runId, shotsOf(pages).map(({ id }) => id));
}

/** Keeps what a person says about each of these pages. */
async function recordAnswers(store: Store, run: Run, pages: PagePictures[], userId: string, decision: Answer, createdAt = new Date().toISOString()): Promise<void> {
  await store.addScreenshotDecisions(
    pages.map((page) => ({ id: crypto.randomUUID(), screenshotId: askedAbout(page).id, runId: run.id, userId, decision, createdAt })),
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
