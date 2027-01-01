/**
 * Deletes the images of one run. `deletions.ts` does it for the many runs of a project or team.
 *
 * @module storage/run-images
 */

import type { Store } from '../db/store.js';
import { runPrefix, type ScreenshotStore } from './screenshots.js';

/** The answer when images could not be deleted. What they belong to stays, so that nothing is left behind unseen. */
export const IMAGES_NOT_DELETED = 'Not all images could be deleted, so nothing else was. Please try again.';

/**
 * Deletes all images and attachments of a run. Its owner's folder does not have everything: an attachment is in the
 * folder of who uploaded it, and a run that went over to the owner of the team keeps its images where they were.
 */
export async function deleteRunImages(store: Store, blobs: ScreenshotStore, ownerId: string, runId: string): Promise<void> {
  await blobs.deleteRun(ownerId, runId);
  const stored = [...(await store.listScreenshots(runId)), ...(await store.listAttachments(runId))];
  await blobs.deleteMany(stored.map(({ r2Key }) => r2Key).filter((key) => !key.startsWith(runPrefix(ownerId, runId))));
}

/** Deletes what a run stored between the deletion of its images and that of its row. From then on it stores nothing. */
export async function purgeLateImages(blobs: ScreenshotStore, ownerId: string, runId: string): Promise<void> {
  await blobs.deleteRun(ownerId, runId).catch((err: unknown) => {
    console.error(`[storage] images that run ${runId} stored during its deletion were not deleted`, err);
  });
}
