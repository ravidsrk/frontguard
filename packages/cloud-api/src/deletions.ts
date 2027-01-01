/**
 * Deletes the runs and images of deleted projects and teams.
 *
 * There can be thousands, more than one request may delete. So the request only hides them, which takes the same few
 * statements however many there are, and deletes the first. The cron trigger deletes the rest. Images go before the row of
 * their run, so that a failure leaves something to find them by.
 *
 * @module deletions
 */

import { inBatches } from './batches.js';
import { endSubscriptionsOfDeletedTeams } from './billing/cancel.js';
import type { Bindings } from './db/factory.js';
import { keepsImagesOf } from './db/account-erasure.js';
import type { HiddenRun, Store } from './db/store.js';
import { DELETED } from './db/teams.js';
import { cancelQueuedRun, type PipelineEnv } from './run-pipeline.js';
import { deleteCasMemoryPrefix } from './storage/cas-memory.js';
import { getScreenshotStore, type R2Bucket, type ScreenshotStore } from './storage/screenshots.js';

/** Runs whose rows are read and deleted together. */
const PAGE = 100;
/** Runs deleted together with their project or team. */
const PER_REQUEST = 100;
/** Runs deleted per cron tick. Each takes one or two calls to R2. */
const PER_TICK = 300;
/** Queued runs that a request gives back. The cron tick and the queue do the others. */
const CANCELLED_PER_REQUEST = 40;
const TEAMS_PER_TICK = 10;
const ACCOUNTS_PER_TICK = 3;
/** Cloudflare keeps six connections open at once. */
const AT_ONCE = 6;

/** After a project or team was deleted: gives its queued runs back, tells their GitHub checks, and deletes the first runs. */
export async function beginDeletion(env: PipelineEnv | undefined, store: Store): Promise<void> {
  try {
    await inBatches(await store.listHiddenQueuedRuns(CANCELLED_PER_REQUEST), AT_ONCE, (id) => cancelQueuedRun(env ?? {}, store, id));
    await deleteHiddenRuns(env, store, PER_REQUEST);
  } catch (err) {
    console.error('[deletions] the rest of what was deleted is left for the next cron tick', err);
  }
}

/** Deletes a limited number of hidden runs, and then the deleted teams that have none. Returns the number of runs. */
export async function deleteHiddenRuns(env: Bindings | undefined, store: Store, limit = PER_TICK): Promise<number> {
  const blobs = getScreenshotStore(env?.SCREENSHOTS as R2Bucket | undefined);
  let deleted = 0;
  while (deleted < limit) {
    const runs = await store.listHiddenRuns(Math.min(PAGE, limit - deleted));
    const done: string[] = [];
    await inBatches(runs, AT_ONCE, async (run) => {
      if (await deleteImages(blobs, run)) done.push(run.id);
    });
    await store.deleteRuns(done);
    deleted += done.length;
    // None are left, or the image storage has a problem.
    if (runs.length < PAGE || done.length < runs.length) break;
  }
  await endSubscriptionsOfDeletedTeams(env as { STRIPE_SECRET_KEY?: string } | undefined, store);
  const empty: string[] = [];
  for (const id of await store.listEmptyDeletedTeams(TEAMS_PER_TICK)) {
    try {
      await deleteTeamImages(blobs, store, id.slice(DELETED.length));
      empty.push(id);
    } catch (err) {
      console.error(`[deletions] the images that were uploaded to team ${id} are deleted at a later tick`, err);
    }
  }
  await store.forgetDeletedTeams(empty);
  return deleted;
}

/** No erasure takes that long. One that has not ended by then has failed, or its Worker has. */
const ERASURE_MS = 60 * 60_000;

/** Lets accounts store results again whose erasure ended without an answer. Whoever asked for it can ask again. */
export async function reopenAbandonedErasures(store: Store, now = new Date()): Promise<void> {
  for (const userId of await store.listAbandonedErasures(new Date(now.getTime() - ERASURE_MS).toISOString(), ACCOUNTS_PER_TICK)) {
    await store.reopenAccountWrites(userId);
    console.warn(`[deletions] the erasure of account ${userId} did not end, so it can be used again`);
  }
}

/**
 * Deletes what is left in the folders of erased accounts and deleted teams. A Worker that was storing images during that deletes them
 * itself, but it can end before that. Runs that went over to a team keep theirs.
 */
export async function sweepErasedAccounts(env: Bindings | undefined, store: Store, now = new Date()): Promise<void> {
  const blobs = getScreenshotStore(env?.SCREENSHOTS as R2Bucket | undefined);
  for (const userId of await store.listAccountsToSweep(now.toISOString(), ACCOUNTS_PER_TICK)) {
    try {
      if (userId.startsWith(DELETED)) {
        await deleteTeamImages(blobs, store, userId.slice(DELETED.length));
        await store.accountSwept(userId);
        continue;
      }
      for await (const keys of blobs.list(`${userId}/`)) {
        const runs = await store.existingRuns([...new Set(keys.map((key) => key.split('/')[1]!))]);
        const keeps = keepsImagesOf(runs);
        await blobs.deleteMany(keys.filter((key) => !keeps(key)));
      }
      await blobs.deletePrefix(`cas/${userId}/`);
      deleteCasMemoryPrefix(`cas/${userId}/`);
      await store.accountSwept(userId);
    } catch (err) {
      console.error(`[deletions] what is left of the images of the erased account ${userId} is deleted at a later tick`, err);
    }
  }
}

/** An integration can have created a deleted team again. Its images stay, and go when that one is deleted. */
async function deleteTeamImages(blobs: ScreenshotStore, store: Store, teamId: string): Promise<void> {
  if (await store.getTeam(teamId)) return;
  await blobs.deletePrefix(`cas/${teamId}/`);
  deleteCasMemoryPrefix(`cas/${teamId}/`);
}

async function deleteImages(blobs: ScreenshotStore, { id, userId, elsewhere }: HiddenRun): Promise<boolean> {
  try {
    await blobs.deleteRun(userId, id);
    await blobs.deleteMany(elsewhere);
    return true;
  } catch (err) {
    console.error(`[deletions] the images of run ${id} are deleted at a later tick`, err);
    return false;
  }
}
