/**
 * R2 blob purge for team and project deletion (DM-2).
 *
 * Enumerates every run under a project (or team's projects) in paginated chunks
 * so no screenshot/attachment/CAS prefix is orphaned when a project has more
 * runs than a single query page.
 *
 * @module storage/purge-team-blobs
 */

import type { Store } from '../db/store.js';
import { MAX_LIST_LIMIT } from '../limits.js';
import { deleteCasMemoryPrefix } from './cas-memory.js';
import { getScreenshotStore, runPrefix, type R2Bucket, type ScreenshotStore } from './screenshots.js';

/** Default page size when purging team/project run blobs in production. */
export const DEFAULT_TEAM_RUN_PURGE_PAGE_SIZE = MAX_LIST_LIMIT;

/** The answer when images could not be deleted. What they belong to stays, so that nothing is left behind unseen. */
export const IMAGES_NOT_DELETED = 'Not all images could be deleted, so nothing else was. Please try again.';

/** Whose folder the images of a run are in. */
export interface RunImages {
  ownerId: string;
  runId: string;
}

/**
 * Deletes all images and attachments of a run. Its owner's folder does not have everything: an attachment is in the
 * folder of who uploaded it, and a run that went over to the owner of the team keeps its images where they were.
 */
export async function deleteRunImages(store: Store, blobs: ScreenshotStore, ownerId: string, runId: string): Promise<void> {
  await blobs.deleteRun(ownerId, runId);
  const stored = [...(await store.listScreenshots(runId)), ...(await store.listAttachments(runId))];
  for (const { r2Key } of stored) if (!r2Key.startsWith(runPrefix(ownerId, runId))) await blobs.delete(r2Key);
}

/** Deletes what a run stored between the deletion of its images and that of its row. From then on it stores nothing. */
export async function purgeLateImages(blobs: Pick<ScreenshotStore, 'deleteRun'>, runs: readonly RunImages[]): Promise<void> {
  for (const { ownerId, runId } of runs) {
    await blobs.deleteRun(ownerId, runId).catch((err: unknown) => {
      console.error(`[storage] images that run ${runId} stored during its deletion were not deleted`, err);
    });
  }
}

/**
 * Purges R2 screenshot/attachment blobs for every run scoped to
 * one project, and throws when one cannot be deleted. Must run before {@link Store.deleteProject} while run rows still
 * exist so owners and attachment keys can be resolved. Returns the runs that have not finished, for {@link purgeLateImages}.
 */
export async function purgeProjectRunBlobs(
  store: Store,
  projectId: string,
  bucket: R2Bucket | undefined,
  pageSize = DEFAULT_TEAM_RUN_PURGE_PAGE_SIZE,
): Promise<RunImages[]> {
  const blobs = getScreenshotStore(bucket);
  const effectivePageSize = Math.max(1, Math.min(pageSize, MAX_LIST_LIMIT));
  const unfinished: RunImages[] = [];
  let offset = 0;
  for (;;) {
    const runs = await store.listProjectRuns(projectId, effectivePageSize, offset);
    for (const run of runs) {
      const ownerId = await store.getRunOwner(run.id);
      if (ownerId) {
        await deleteRunImages(store, blobs, ownerId, run.id);
        if (run.status === 'queued' || run.status === 'running') unfinished.push({ ownerId, runId: run.id });
      }
    }
    if (runs.length < effectivePageSize) break;
    offset += runs.length;
  }
  return unfinished;
}

/**
 * Purges R2 screenshot/attachment/CAS blobs for every run scoped
 * to a team's projects, and throws when one cannot be deleted. Must run before {@link Store.deleteTeam} while run rows
 * still exist so owners can be resolved. Returns the runs that have not finished.
 */
export async function purgeTeamRunBlobs(
  store: Store,
  teamId: string,
  bucket: R2Bucket | undefined,
  pageSize = DEFAULT_TEAM_RUN_PURGE_PAGE_SIZE,
): Promise<RunImages[]> {
  const blobs = getScreenshotStore(bucket);
  const projects = await store.listProjects(teamId);
  const unfinished: RunImages[] = [];
  for (const project of projects) {
    unfinished.push(...(await purgeProjectRunBlobs(store, project.id, bucket, pageSize)));
  }
  await blobs.deletePrefix(`cas/${teamId}/`);
  deleteCasMemoryPrefix(`cas/${teamId}/`);
  return unfinished;
}
