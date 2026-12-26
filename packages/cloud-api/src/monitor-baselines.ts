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
import { isOfThisAddress, type Monitor, type MonitorRun, type PictureChange } from './db/monitors.js';
import type { ScreenshotRecord, Store } from './db/store.js';
import { buildMonitorScreenshotRefs, MONITOR_BROWSER, pageOf, parseMonitorScreenshots, type MonitorScreenshotRef } from './monitor-screenshots.js';
import { answerByShot, readAnswers } from './page-answers.js';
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

/**
 * The rejected pages of a run. The no of a person who may not review any more counts here until somebody says yes,
 * as it does in the history of a monitor.
 */
async function rejectedPages(store: Store, runId: string): Promise<Set<string>> {
  const [{ counting }, decisions, shots] = await Promise.all([
    readAnswers(store, runId), store.listScreenshotDecisions(runId), store.listScreenshots(runId),
  ]);
  const answers = answerByShot(counting);
  const isNo = (id: string) => [answers.get(id), decisions.find((d) => d.screenshotId === id)].some((d) => d?.decision === 'rejected'); // newest first
  return new Set(shots.filter(({ id }) => isNo(id)).map(pageOf));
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
  const found = await store.listMonitorsOfRun(run.id);
  const monitors = new Map((await store.getMonitors(found.map(({ id }) => id))).map((monitor) => [monitor.id, monitor]));
  const histories = new Map<string, Answered>();
  const counts = new Map<string, string[]>();
  for (const { id, isCheck } of found) {
    const monitor = monitors.get(id);
    const routes = monitor?.routes ?? [];
    const pagesIn = (some: ScreenshotRecord[]) =>
      new Set(buildMonitorScreenshotRefs(routes, some).filter((ref) => ref.browser === MONITOR_BROWSER).map(pageOf));
    const pages = pagesIn(shots);
    if (pages.size === 0) continue;
    // Another run of the project says something about this monitor only as its baseline.
    const wasBaseline = pagesIn(run.baselinesApproved ? shots.filter((shot) => !shot.leftOut) : []);
    // What the monitor compares with now: the baselines of its project, and its own checks of the address it has.
    const isOfProject = Boolean(run.projectId) && monitor?.projectId === run.projectId;
    const isPast = !!monitor && !isOfProject && (isCheck ? !isOfThisAddress(monitor, run) : Boolean(run.projectId));
    histories.set(id, { routes, pages, wasBaseline, ...(isPast ? { pastOf: monitor } : {}) });
    counts.set(id, isPast ? [] : [...(isCheck || (answer === 'yes' && saves) ? pages : answer === 'no' ? wasBaseline : [])]);
  }
  if (histories.size === 0) return;
  // Before the history, so that no check is taken meanwhile that would become the baseline.
  if (answer === 'no') await store.awaitYes(counts, new Date().toISOString());
  let passes = 0;
  while (passes++ < MAX_PASSES && (await updateHistories(store, histories, run, answer, approvedAt, saves)) > 0);
  if (answer === 'yes') await store.stopAwaitingYes(counts);
}

/** A monitor, and which of its pages the answer is about. */
interface Answered {
  routes: string[];
  pages: Set<string>;
  /** Those that the approval of the run had saved before the answer. */
  wasBaseline: Set<string>;
  /** Set when the monitor has left the project or the address of the run. Only what it still has from there is affected. */
  pastOf?: Monitor;
}

/**
 * One pass through the checks of these monitors, one monitor after the other and its oldest check first, so that a check
 * comes after what it was compared with. All together, because a project can have hundreds of monitors.
 */
async function updateHistories(
  store: Store,
  histories: ReadonlyMap<string, Answered>,
  run: Run,
  answer: 'yes' | 'no',
  approvedAt: string | undefined,
  saves: boolean,
): Promise<number> {
  const progress = new Map(
    [...histories].map(([id, { pages }]) => [
      id,
      {
        /** Whether a picture is rejected, by run and page: those of the answer, and all that depend on them. */
        rejected: new Map([...pages].map((page) => [`${run.id} ${page}`, answer === 'no'])),
        // Checks from before December 2026 do not say what they were compared with. They count as
        // compared with the run if they are younger than its time as a baseline.
        baselineSince: approvedAt,
      },
    ]),
  );
  let changes = 0;
  const freed = new Map<string, Set<string>>();
  const refused = new Map<string, Set<string>>();
  let after: MonitorRun | undefined;
  for (;;) {
    const checks = await store.listPicturedChecks([...histories.keys()], run.createdAt, after, PAGE_SIZE);
    const changed = new Map<string, PictureChange[]>();
    for (const { check, approved } of checks) {
      const { routes, pages, wasBaseline } = histories.get(check.monitorId)!;
      const history = progress.get(check.monitorId)!;
      const own = check.runId === run.id;
      if (own && check.status !== 'regression') history.baselineSince = check.createdAt;
      const refs = parseMonitorScreenshots(check.screenshots, routes);
      const next = refs.map((ref) => {
        const page = pageOf(ref);
        if (own) {
          // The others of the run are no baselines, except for one that somebody else saves at the same moment.
          if (!pages.has(page)) return saves && !run.baselinesApproved && !ref.leftOut && ref.answer !== 'yes' ? { ...ref, leftOut: true } : ref;
          const { leftOut, ...rest } = ref;
          // A no takes only this picture out of what the approval saved.
          // A yes that saves nothing yet leaves the picture out until something does.
          const isLeftOut = !saves && (Boolean(leftOut) || (answer === 'no' ? Boolean(run.baselinesApproved) : !wasBaseline.has(page)));
          const same = ref.answer === answer && Boolean(ref.rejected) === (answer === 'no') && isLeftOut === Boolean(leftOut);
          return same ? ref : marked(isLeftOut ? { ...rest, leftOut: true } : rest, answer === 'no', answer);
        }
        const said = ref.answer ?? (approved && !ref.leftOut ? 'yes' : undefined);
        let { comparedWith } = ref;
        const unknown = comparedWith === undefined && history.baselineSince !== undefined && check.createdAt >= history.baselineSince;
        if (unknown && answer === 'no' && !said && !ref.rejected && pages.has(page)) comparedWith = run.id;
        const inherited = comparedWith ? history.rejected.get(`${comparedWith} ${page}`) : undefined;
        if (inherited === undefined) return ref;
        const isRejected = said ? said !== 'yes' : inherited;
        history.rejected.set(`${check.runId} ${page}`, isRejected);
        return isRejected === Boolean(ref.rejected) ? ref : marked({ ...ref, comparedWith }, isRejected);
      });
      const pictures = refs.map((from, i) => ({ from, to: next[i]! }));
      if (pictures.some(({ from, to }) => from !== to)) changed.set(check.id, pictures);
    }
    // First, so that no check is taken meanwhile that would become the baseline.
    if (answer === 'no') await store.awaitYes(pagesOfPast(histories, checks, changed, ({ from, to }) => Boolean(to.rejected) && !from.rejected), new Date().toISOString());
    else {
      collect(freed, pagesOfPast(histories, checks, changed, ({ from, to }) => Boolean(from.rejected) && !to.rejected));
      collect(refused, pagesOfPast(histories, checks, changed, ({ to }) => to.answer === 'no'));
    }
    if (changed.size > 0) await store.setCheckScreenshots(changed);
    changes += changed.size;
    const last = checks.at(-1)?.check;
    if (!last || checks.length < PAGE_SIZE) {
      // A no that the monitor got for a check of its own stays.
      await store.stopAwaitingYes(new Map([...freed].map(([id, pages]) => [id, [...pages].filter((page) => !refused.get(id)?.has(page))])));
      return changes;
    }
    after = last;
  }
}

const collect = (all: Map<string, Set<string>>, some: ReadonlyMap<string, string[]>): void => {
  for (const [id, pages] of some) all.set(id, new Set([...(all.get(id) ?? []), ...pages]));
};

/** The pages of monitors that have left the run, but have pictures of their address now that are as `isWanted` says. */
function pagesOfPast(
  histories: ReadonlyMap<string, Answered>,
  checks: Array<{ check: MonitorRun }>,
  changed: ReadonlyMap<string, PictureChange[]>,
  isWanted: (change: PictureChange) => boolean,
): Map<string, string[]> {
  const pages = new Map<string, string[]>();
  for (const { check } of checks) {
    const monitor = histories.get(check.monitorId)?.pastOf;
    if (!monitor || !isOfThisAddress(monitor, check)) continue;
    const pictures = changed.get(check.id) ?? parseMonitorScreenshots(check.screenshots, monitor.routes).map((ref) => ({ from: ref, to: ref }));
    const wanted = pictures.filter(isWanted).map(({ to }) => pageOf(to));
    if (wanted.length > 0) pages.set(monitor.id, [...new Set([...(pages.get(monitor.id) ?? []), ...wanted])]);
  }
  return pages;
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
    const [first] = run ? await store.listPicturedChecks([check.monitorId], run.createdAt, undefined, 1) : [];
    if (first?.check.runId === comparedWith) {
      const pages = new Set((first.check.screenshots as MonitorScreenshotRef[]).filter((ref) => ref.rejected).map(pageOf));
      isRejected.set(comparedWith, (ref) => pages.has(pageOf(ref)));
    } else {
      const pages = run ? await rejectedPages(store, comparedWith) : new Set<string>();
      isRejected.set(comparedWith, (ref) => !run || pages.has(pageOf(ref)));
    }
  }
  const held = holdBack(refs, await store.listPagesAwaitingYes(check.monitorId));
  const next = held.map((ref) => (ref.comparedWith && isRejected.get(ref.comparedWith)!(ref) ? marked(ref, true) : ref));
  const pictures = refs.map((from, i) => ({ from, to: next[i]! })).filter(({ from, to }) => from !== to);
  if (pictures.length > 0) await store.setCheckScreenshots(new Map([[check.id, pictures]]));
}
