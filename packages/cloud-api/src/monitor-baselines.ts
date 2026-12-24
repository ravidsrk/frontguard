/**
 * What a monitor is compared with, and what must not be used for that any more.
 *
 * Each picture in the history of a monitor names the run whose picture it was compared with
 * (`comparedWith`). When a reviewer rejects a run, its picture and those that were compared with
 * it, directly or through others, are marked `rejected` once and for all. So nothing has to be
 * worked out from old reviews, which can be deleted with their run or their author.
 *
 * @module monitor-baselines
 */

import type { MonitorRun } from './db/monitors.js';
import type { BaselineApproval, Store } from './db/store.js';
import { buildMonitorScreenshotRefs, pageOf, parseMonitorScreenshots, type MonitorScreenshotRef } from './monitor-screenshots.js';
import type { Run } from './types.js';

/** Checks read at once. */
const PAGE_SIZE = 100;
/** A check that is stored while its history is being marked is found by another pass. */
const MAX_PASSES = 5;

/** Whether the last review of a run rejected it. */
const lastReviewRejects = (reviews: BaselineApproval[]): boolean =>
  [...reviews].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1)?.status === 'rejected';

/** Marks the pictures that must not be compared with once `run` is rejected. Safe to repeat. */
export async function dropBaseline(store: Store, run: Run): Promise<void> {
  const approvals = (await store.listApprovals(run.id)).filter((a) => a.status === 'approved').map((a) => a.createdAt).sort();
  const approvedAt = approvals[0] ?? (run.baselinesApproved ? run.createdAt : undefined);
  for (const monitorId of await store.listMonitorsOfRun(run.id)) {
    let passes = 0;
    while (passes++ < MAX_PASSES && (await markHistory(store, monitorId, run, approvedAt)) > 0);
  }
}

/** One pass through the checks of a monitor, oldest first, so that a check comes after what it was compared with. */
async function markHistory(store: Store, monitorId: string, run: Run, approvedAt: string | undefined): Promise<number> {
  const routes = (await store.getMonitor(monitorId))?.routes ?? [];
  const pages = new Set(buildMonitorScreenshotRefs(routes, await store.listScreenshots(run.id)).map(pageOf));
  /** Rejected pictures, as run and page. */
  const rejected = new Set([...pages].map((page) => `${run.id} ${page}`));
  // Checks from before December 2026 do not say what they were compared with. They count as
  // compared with the run if they are younger than its time as a baseline.
  let baselineSince = approvedAt;
  let marked = 0;
  let after: { createdAt: string; id: string } | undefined;
  for (;;) {
    const checks = await store.listGoodChecks(monitorId, run.createdAt, after, PAGE_SIZE);
    const changed = new Map<string, MonitorScreenshotRef[]>();
    for (const { check, approved } of checks) {
      const own = check.runId === run.id;
      if (own) baselineSince = check.createdAt;
      // A picture that a reviewer accepted is good, whatever it was compared with.
      else if (approved) continue;
      const refs = parseMonitorScreenshots(check.screenshots, routes);
      let found = 0;
      const next = refs.map((ref) => {
        const { comparedWith } = ref;
        const bad =
          ref.rejected ||
          own ||
          (comparedWith === undefined
            ? baselineSince !== undefined && check.createdAt >= baselineSince && pages.has(pageOf(ref))
            : rejected.has(`${comparedWith} ${pageOf(ref)}`));
        if (!bad) return ref;
        rejected.add(`${check.runId} ${pageOf(ref)}`);
        if (ref.rejected) return ref;
        found++;
        return { ...ref, rejected: true };
      });
      if (found > 0) changed.set(check.id, next);
    }
    if (changed.size > 0) await store.setCheckScreenshots(changed);
    marked += changed.size;
    const last = checks.at(-1)?.check;
    if (!last || checks.length < PAGE_SIZE) return marked;
    after = last;
  }
}

/** A check that was just stored loses the pictures whose baseline was rejected while it ran. */
export async function dropRejectedMeanwhile(store: Store, check: MonitorRun): Promise<void> {
  const refs = (check.screenshots ?? []) as MonitorScreenshotRef[];
  const isRejected = new Map<string, (ref: MonitorScreenshotRef) => boolean>();
  for (const { comparedWith } of refs) {
    if (!comparedWith || isRejected.has(comparedWith)) continue;
    const run = await store.getRun(comparedWith);
    if (!run || lastReviewRejects(await store.listApprovals(comparedWith))) {
      isRejected.set(comparedWith, () => true);
    } else if (run.baselinesApproved) {
      isRejected.set(comparedWith, () => false);
    } else {
      const [first] = await store.listGoodChecks(check.monitorId, run.createdAt, undefined, 1);
      const source = (first?.check.runId === comparedWith ? first.check.screenshots! : []) as MonitorScreenshotRef[];
      const pages = new Set(source.filter((ref) => ref.rejected).map(pageOf));
      isRejected.set(comparedWith, (ref) => pages.has(pageOf(ref)));
    }
  }
  const next = refs.map((ref) => (ref.comparedWith && isRejected.get(ref.comparedWith)!(ref) ? { ...ref, rejected: true } : ref));
  if (next.some((ref, i) => ref !== refs[i])) await store.setCheckScreenshots(new Map([[check.id, next]]));
}
