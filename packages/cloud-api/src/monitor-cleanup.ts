/**
 * Deletes the runs and images of monitors that no longer exist.
 *
 * Deleting a monitor removes its history at once. Its runs can be thousands, more than one
 * request may delete, so the request takes a few and the cron trigger takes the rest.
 *
 * @module monitor-cleanup
 */

import type { Bindings } from './db/factory.js';
import type { Store } from './db/store.js';
import { getScreenshotStore, type R2Bucket } from './storage/screenshots.js';

/** Runs deleted together with the monitor. */
const PER_REQUEST = 25;
/** Runs deleted per cron tick, which keeps it well below Cloudflare's limit of calls per request. */
const PER_TICK = 100;

/** Deletes a monitor of `userId` and what it stored. False when there is no such monitor. */
export async function deleteMonitorAndRuns(
  env: Bindings | undefined,
  store: Store,
  id: string,
  userId: string,
): Promise<boolean> {
  if (!(await store.deleteMonitor(id, userId))) return false;
  try {
    await deleteLeftoverMonitorRuns(env, store, PER_REQUEST);
  } catch (err) {
    console.error(`[monitors] runs of monitor ${id} are left for the next cron tick`, err);
  }
  return true;
}

/**
 * Deletes finished runs of deleted monitors, images first, so that a failure leaves the row
 * for another try. A run whose images are still baselines of a project stays.
 */
export async function deleteLeftoverMonitorRuns(
  env: Bindings | undefined,
  store: Store,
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
  for (const { run, userId } of await store.listLeftoverMonitorRuns(limit)) {
    if (run.projectId && run.baselinesApproved && (await baselineRuns(run.projectId)).has(run.id)) {
      await store.detachRunFromMonitor(run.id);
      continue;
    }
    await blobs.deleteRun(userId, run.id);
    for (const { r2Key } of await store.listAttachments(run.id)) await blobs.delete(r2Key);
    if (await store.deleteRun(run.id, userId)) deleted++;
  }
  return deleted;
}
