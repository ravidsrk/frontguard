/**
 * Giving back the quota of a run that did not happen.
 *
 * @module billing/refund
 */

import type { Store } from '../db/store.js';
import type { RunJob } from '../types.js';

/** Gives back what a run reserved. `shared` says whether it was also counted in its member's share of the pool. */
export async function refundRun(store: Store, userId: string, job: RunJob, shared = true): Promise<void> {
  if (job.teamId) {
    if (!(await store.getTeam(job.teamId))) return; // Its usage was deleted with it.
    if (shared) await store.addTeamMemberUsage(job.teamId, userId, job.month, -1, -job.screenshots);
    await store.incrementTeamUsage(job.teamId, job.month, -1, -job.screenshots);
    if (job.aiCalls > 0) await store.incrementTeamAiCalls(job.teamId, job.month, -job.aiCalls);
  } else {
    await store.incrementUsage(userId, job.month, -1, -job.screenshots);
    if (job.aiCalls > 0) await store.incrementAiCalls(userId, job.month, -job.aiCalls);
  }
}
