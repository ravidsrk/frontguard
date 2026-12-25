/**
 * What a monitor is compared with, and what must not be used for that any more.
 *
 * Each picture in the history of a monitor names the run whose picture it was compared with
 * (`comparedWith`) and the last answer a reviewer gave about it (`answer`). A picture is
 * `rejected` while the answer is no, or while it has no answer of its own and the picture it was
 * compared with is rejected. An answer updates the pictures that depend on it, so nothing has
 * to be worked out from old reviews, which can be deleted with their run or their author.
 *
 * After a no, the page awaits a yes: a later check in which it still differs, however little, is
 * `needed` to be answered and is not used until then. So is its picture when there is nothing
 * left to compare the page with: it can show the same bug. That ends when a check finds no
 * difference, or with a yes. The store keeps these pages, because a check without a difference
 * leaves no picture, and history can be deleted.
 *
 * @module monitor-baselines
 */

import type { Bindings } from './db/factory.js';
import { isOfThisAddress, type MonitorRun, type PictureChange } from './db/monitors.js';
import type { BaselineApproval, ScreenshotRecord, Store } from './db/store.js';
import { buildMonitorScreenshotRefs, MONITOR_BROWSER, pageOf, parseMonitorScreenshots, type MonitorScreenshotRef } from './monitor-screenshots.js';
import type { Run } from './types.js';

/**
 * Whether this installation compares a page nobody approved with its oldest picture, not with the last
 * one that passed. A change below the threshold then does not become what the next check expects.
 */
export const hasFixedBaseline = (env: Bindings | undefined): boolean =>
  String(env?.FRONTGUARD_MONITOR_FIXED_BASELINE ?? '') === '1'; // `= 1` in wrangler.toml is a number

/** Checks read at once. */
const PAGE_SIZE = 100;
/** A check that is stored while its history is being updated is found by another pass. */
const MAX_PASSES = 5;

/** Whether the last review of a run rejected it. */
const lastReviewRejects = (reviews: BaselineApproval[]): boolean =>
  [...reviews].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1)?.status === 'rejected';

/** The pages of a run that somebody said no to last. */
async function rejectedPages(store: Store, runId: string): Promise<Set<string> | 'all'> {
  const [reviews, decisions, shots] = await Promise.all([
    store.listApprovals(runId), store.listScreenshotDecisions(runId), store.listScreenshots(runId),
  ]);
  if (lastReviewRejects(reviews)) return 'all';
  const isNo = (id: string) => decisions.find((d) => d.screenshotId === id)?.decision === 'rejected'; // newest first
  return new Set(shots.filter((shot) => shot.type === 'diff' && isNo(shot.id)).map(pageOf));
}

/** Drops empty marks, so that a picture nobody rejected looks like one that was never asked about. */
const marked = (ref: MonitorScreenshotRef, rejected: boolean, answer = ref.answer): MonitorScreenshotRef => {
  const { rejected: _rejected, answer: _answer, ...rest } = ref;
  return { ...rest, ...(answer ? { answer } : {}), ...(rejected ? { rejected } : {}) };
};

/**
 * Keeps the answer of a reviewer about the pages of `run` that these `shots` show, and updates the pictures
 * that were compared with them. `saves` says that a yes makes them baselines. Safe to repeat.
 */
export async function recordAnswer(store: Store, run: Run, answer: 'yes' | 'no', shots: ScreenshotRecord[], saves = false): Promise<void> {
  const approvals = (await store.listApprovals(run.id)).filter((a) => a.status === 'approved').map((a) => a.createdAt).sort();
  const approvedAt = approvals[0] ?? (run.baselinesApproved ? run.createdAt : undefined);
  for (const monitorId of await store.listMonitorsOfRun(run.id)) {
    const monitor = await store.getMonitor(monitorId);
    const routes = monitor?.routes ?? [];
    const pagesIn = (some: ScreenshotRecord[]) =>
      new Set(buildMonitorScreenshotRefs(routes, some).filter((ref) => ref.browser === MONITOR_BROWSER).map(pageOf));
    const pages = pagesIn(shots);
    if (pages.size === 0) continue;
    // Another run of the project says something about this monitor only as its baseline.
    const [first] = await store.listPicturedChecks(monitorId, run.createdAt, undefined, 1);
    const isCheck = first?.check.runId === run.id;
    const wasBaseline = pagesIn(run.baselinesApproved ? shots.filter((shot) => !shot.leftOut) : []);
    // A check of an address that the monitor had before says nothing about it any more, unless its project has the baseline.
    const isPast = isCheck && !run.projectId && !!monitor && !isOfThisAddress(monitor, run);
    const counts = isPast ? [] : [...(isCheck || (answer === 'yes' && saves) ? pages : answer === 'no' ? wasBaseline : [])];
    // Before the history, so that no check is taken meanwhile that would become the baseline.
    if (counts.length > 0 && answer === 'no') await store.awaitYes(monitorId, counts, new Date().toISOString());
    let passes = 0;
    while (passes++ < MAX_PASSES && (await updateHistory(store, monitorId, routes, run, pages, answer, approvedAt, saves)) > 0);
    if (counts.length > 0 && answer === 'yes') await store.stopAwaitingYes(monitorId, counts);
  }
}

/** One pass through the checks of a monitor, oldest first, so that a check comes after what it was compared with. */
async function updateHistory(
  store: Store,
  monitorId: string,
  routes: string[],
  run: Run,
  pages: Set<string>,
  answer: 'yes' | 'no',
  approvedAt: string | undefined,
  saves: boolean,
): Promise<number> {
  /** Whether a picture is rejected, by run and page: those of the answer, and all that depend on them. */
  const rejected = new Map([...pages].map((page) => [`${run.id} ${page}`, answer === 'no']));
  // Checks from before December 2026 do not say what they were compared with. They count as
  // compared with the run if they are younger than its time as a baseline.
  let baselineSince = approvedAt;
  let changes = 0;
  let after: { createdAt: string; id: string } | undefined;
  for (;;) {
    const checks = await store.listPicturedChecks(monitorId, run.createdAt, after, PAGE_SIZE);
    const changed = new Map<string, PictureChange[]>();
    for (const { check, approved } of checks) {
      const own = check.runId === run.id;
      if (own && check.status !== 'regression') baselineSince = check.createdAt;
      const refs = parseMonitorScreenshots(check.screenshots, routes);
      const next = refs.map((ref) => {
        const page = pageOf(ref);
        if (own) {
          if (!pages.has(page)) return saves && !run.baselinesApproved && !ref.leftOut ? { ...ref, leftOut: true } : ref;
          const { leftOut, ...rest } = ref;
          // A no takes only this picture out of what the approval saved.
          const isLeftOut = (Boolean(leftOut) && !saves) || (answer === 'no' && Boolean(run.baselinesApproved));
          const same = ref.answer === answer && Boolean(ref.rejected) === (answer === 'no') && isLeftOut === Boolean(leftOut);
          return same ? ref : marked(isLeftOut ? { ...rest, leftOut: true } : rest, answer === 'no', answer);
        }
        const said = ref.answer ?? (approved && !ref.leftOut ? 'yes' : undefined);
        let { comparedWith } = ref;
        const unknown = comparedWith === undefined && baselineSince !== undefined && check.createdAt >= baselineSince;
        if (unknown && answer === 'no' && !said && !ref.rejected && pages.has(page)) comparedWith = run.id;
        const inherited = comparedWith ? rejected.get(`${comparedWith} ${page}`) : undefined;
        if (inherited === undefined) return ref;
        const isRejected = said ? said !== 'yes' : inherited;
        rejected.set(`${check.runId} ${page}`, isRejected);
        return isRejected === Boolean(ref.rejected) ? ref : marked({ ...ref, comparedWith }, isRejected);
      });
      const pictures = refs.map((from, i) => ({ from, to: next[i]! }));
      if (pictures.some(({ from, to }) => from !== to)) changed.set(check.id, pictures);
    }
    if (changed.size > 0) await store.setCheckScreenshots(changed);
    changes += changed.size;
    const last = checks.at(-1)?.check;
    if (!last || checks.length < PAGE_SIZE) return changes;
    after = last;
  }
}

/** Marks the pictures of pages that somebody said no to. A page that looks as before has none. */
export const holdBack = (refs: MonitorScreenshotRef[], awaiting: Set<string>): MonitorScreenshotRef[] =>
  refs.map((ref) => (!ref.answer && awaiting.has(pageOf(ref)) ? marked(ref, true, 'needed') : ref));

/** A check that was just stored loses the pictures that were rejected, by their page or their baseline, while it ran. */
export async function dropRejectedMeanwhile(store: Store, check: MonitorRun): Promise<void> {
  const refs = (check.screenshots ?? []) as MonitorScreenshotRef[];
  const isRejected = new Map<string, (ref: MonitorScreenshotRef) => boolean>();
  for (const { comparedWith } of refs) {
    if (!comparedWith || isRejected.has(comparedWith)) continue;
    const run = await store.getRun(comparedWith);
    const [first] = run ? await store.listPicturedChecks(check.monitorId, run.createdAt, undefined, 1) : [];
    if (first?.check.runId === comparedWith) {
      const pages = new Set((first.check.screenshots as MonitorScreenshotRef[]).filter((ref) => ref.rejected).map(pageOf));
      isRejected.set(comparedWith, (ref) => pages.has(pageOf(ref)));
    } else {
      const pages = run ? await rejectedPages(store, comparedWith) : new Set<string>();
      isRejected.set(comparedWith, (ref) => !run || pages === 'all' || pages.has(pageOf(ref)));
    }
  }
  const held = holdBack(refs, await store.listPagesAwaitingYes(check.monitorId));
  const next = held.map((ref) => (ref.comparedWith && isRejected.get(ref.comparedWith)!(ref) ? marked(ref, true) : ref));
  const pictures = refs.map((from, i) => ({ from, to: next[i]! })).filter(({ from, to }) => from !== to);
  if (pictures.length > 0) await store.setCheckScreenshots(new Map([[check.id, pictures]]));
}
