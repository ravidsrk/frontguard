/**
 * Deletes the runs and images of monitors that no longer exist, and those of old checks.
 *
 * Deleting a monitor removes its history at once. Its runs can be thousands, more than one
 * request may delete, so the request takes a few and the cron trigger takes the rest.
 * The history of a monitor is cut to what its owner's plan keeps. The runs behind it follow.
 *
 * @module monitor-cleanup
 */

import { endIncidentsOf } from './alerts/index.js';
import { PLANS } from './billing/plans.js';
import type { Bindings } from './db/factory.js';
import type { Store } from './db/store.js';
import { deleteRunImages } from './storage/purge-team-blobs.js';
import { getScreenshotStore, type R2Bucket } from './storage/screenshots.js';

/** Runs deleted together with the monitor. */
const PER_REQUEST = 25;
/** Runs deleted per cron tick, which keeps it well below Cloudflare's limit of calls per request. */
const PER_TICK = 100;

/** No plan keeps the history of a monitor for a shorter time. */
const SHORTEST_HISTORY_MS = Math.min(...Object.values(PLANS).map((plan) => plan.limits.historyRetentionDays)) * 86_400_000;

/** Deletes a monitor of `userId` and what it stored. False when there is no such monitor. */
export async function deleteMonitorAndRuns(
  env: Bindings | undefined,
  store: Store,
  id: string,
  userId: string,
): Promise<boolean> {
  const monitor = await store.getMonitor(id);
  const alertState = await store.getAlertState(id);
  if (!(await store.deleteMonitor(id, userId))) return false;
  if (monitor) await endIncidentsOf(monitor, alertState);
  try {
    await deleteLeftoverMonitorRuns(env, store, new Date(), PER_REQUEST);
  } catch (err) {
    console.error(`[monitors] runs of monitor ${id} are left for the next cron tick`, err);
  }
  return true;
}

/**
 * Deletes finished monitor runs that nothing leads to any more, images first, so that a failure
 * leaves the row for another try. A run whose images are still baselines of a project stays.
 */
export async function deleteLeftoverMonitorRuns(
  env: Bindings | undefined,
  store: Store,
  now = new Date(),
  limit = PER_TICK,
): Promise<number> {
  const blobs = getScreenshotStore(env?.SCREENSHOTS as R2Bucket | undefined);
  const inUse = new Map<string, Promise<Set<string>>>();
  const baselineRuns = (projectId: string) => {
    const known = inUse.get(projectId);
    if (known) return known;
    const found = store.listProjectBaselineScreenshots(projectId).then((shots) => new Set(shots.map((s) => s.runId)));
    inUse.set(projectId, found);
    return found;
  };
  let deleted = 0;
  const before = new Date(now.getTime() - SHORTEST_HISTORY_MS).toISOString();
  for (const { run, userId } of await store.listLeftoverMonitorRuns(limit, before)) {
    if (run.projectId && run.baselinesApproved && (await baselineRuns(run.projectId)).has(run.id)) {
      await store.detachRunFromMonitor(run.id);
      continue;
    }
    try {
      await deleteRunImages(store, blobs, userId, run.id);
      if (await store.deleteRun(run.id, userId)) deleted++;
    } catch (err) {
      console.error(`[monitors] run ${run.id} was not deleted and is tried again`, err);
    }
  }
  return deleted;
}
