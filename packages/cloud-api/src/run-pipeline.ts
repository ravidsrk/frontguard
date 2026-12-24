/**
 * The work behind `POST /v1/run`.
 *
 * With a `RUN_QUEUE` binding a queue consumer does it, because `waitUntil` ends
 * 30 seconds after the response and a run takes minutes. Without the binding the
 * request's own `waitUntil` does it. Whatever still does not finish is failed and
 * refunded by {@link failStaleRuns} on the next cron tick.
 *
 * @module run-pipeline
 */

import type { BaselineBucket, BaselineRestore, MaskRegion } from './daytona-runner.js';
import { getStore, type Bindings } from './db/factory.js';
import type { Store } from './db/store.js';
import { recordDeadLetter } from './dead-letter.js';
import { completeCheckRun } from './github-callback.js';
import { emitRunTelemetry, runMetricsFromRun, type OtelEnv } from './otel/index.js';
import { processRun, type ProcessorEnv } from './processor.js';
import { linkReportImages } from './report-html.js';
import { runIdentity } from './run-identity.js';
import { persistScreenshots, type PendingScreenshot } from './storage/persist-screenshots.js';
import { getScreenshotStore, type R2Bucket } from './storage/screenshots.js';
import type { Run, RunJob, StoredRun } from './types.js';

/** A run waits this long in the queue at most, behind other runs and retries. */
const MAX_QUEUED_MS = 60 * 60_000;
/** Longer than a queue consumer may run (15 minutes), so a run this old was cut off. */
const MAX_RUNNING_MS = 20 * 60_000;
/** Stale runs handled per cron tick. */
const STALE_BATCH = 50;

export const STALE_RUN_ERROR = 'The run was interrupted before it finished. It does not count against your quota.';

type PipelineEnv = Bindings & OtelEnv & ProcessorEnv;

/** Gives back what a run reserved. */
export async function refundRun(store: Store, userId: string, job: RunJob): Promise<void> {
  if (job.teamId) {
    if (!(await store.getTeam(job.teamId))) return; // Its usage was deleted with it.
    await store.addTeamMemberUsage(job.teamId, userId, job.month, -1, -job.screenshots);
    await store.incrementTeamUsage(job.teamId, job.month, -1, -job.screenshots);
    if (job.aiCalls > 0) await store.incrementTeamAiCalls(job.teamId, job.month, -job.aiCalls);
  } else {
    await store.incrementUsage(userId, job.month, -1, -job.screenshots);
    if (job.aiCalls > 0) await store.incrementAiCalls(userId, job.month, -job.aiCalls);
  }
}

/** Does a queued run. Returns without doing anything when it was already started. */
export async function executeRun(env: PipelineEnv, runId: string, store: Store = getStore(env)): Promise<void> {
  if (!(await store.startRun(runId, new Date().toISOString()))) return;
  const stored = await store.getStoredRun(runId);
  if (!stored) return;
  const { userId, job } = stored;
  const run = withCheckRun(stored);

  let saved: readonly PendingScreenshot[] = [];
  try {
    const routePaths = run.routes.map((r) => (typeof r === 'string' ? r : r.path));
    const blobs = getScreenshotStore(env.SCREENSHOTS as R2Bucket | undefined);
    await processRun(
      run,
      env,
      async (shots) => {
        await persistScreenshots(store, blobs, userId, runId, shots, routePaths);
        saved = shots;
      },
      await resolveBaselines(env, store, run, userId),
      { allowAi: Boolean(run.ai) && job?.allowAi !== false, masks: await masksForRun(store, run, userId) },
    );
    if (run.reportHtml) run.reportHtml = linkReportImages(run.reportHtml, runId, saved);
  } catch (err) {
    run.status = 'failed';
    run.error = err instanceof Error ? err.message : String(err);
  }

  if (job) await meterSandboxTime(store, userId, job, run.duration);

  // The cron tick may have given up on this run and refunded it.
  if ((await store.getStoredRun(runId))?.run.status === 'failed') return;

  // A closed erasure lock parks the finished run and applies it if writes reopen.
  // A finished erasure skips the write so this cannot recreate rows.
  await store.commitFinishedRun(userId, run, async () => {
    if (run.status === 'failed') await recordFailure(store, run, userId);
  });
  await reportRun(env, run);
}

/** Fails runs that were queued or started too long ago, refunds them and tells their check runs. */
export async function failStaleRuns(env: PipelineEnv, now: Date = new Date()): Promise<number> {
  const store = getStore(env);
  const before = (ms: number) => new Date(now.getTime() - ms).toISOString();
  const ids = await store.listStaleRuns(before(MAX_QUEUED_MS), before(MAX_RUNNING_MS), STALE_BATCH);
  let failed = 0;
  for (const id of ids) {
    // One run that cannot be cleaned up must not hold up the others, nor its own check run.
    const attempt = (what: string, work: Promise<unknown>) =>
      work.catch((err: unknown) => console.error(`[runs] stale run ${id}: ${what} failed`, err));
    try {
      if (!(await store.failUnfinishedRun(id, STALE_RUN_ERROR))) continue;
      failed++;
      const stored = await store.getStoredRun(id);
      if (!stored) continue;
      if (stored.job) await attempt('refund', refundRun(store, stored.userId, stored.job));
      const run = withCheckRun(stored);
      await attempt('recording the failure', recordFailure(store, run, stored.userId));
      await reportRun(env, run);
    } catch (err) {
      console.error(`[runs] stale run ${id} could not be failed`, err);
    }
  }
  return failed;
}

function withCheckRun({ run, job }: StoredRun): Run {
  return { ...run, checkRunId: job?.checkRunId, installationId: job?.installationId };
}

function recordFailure(store: Store, run: Run, userId: string): Promise<void> {
  return recordDeadLetter(store, {
    kind: 'run',
    sourceId: run.id,
    userId,
    error: run.error ?? 'background run failed',
  });
}

/** Counts started minutes. Deleting runs does not lower this counter. */
async function meterSandboxTime(
  store: Store,
  userId: string,
  job: RunJob,
  durationMs: number | undefined,
): Promise<void> {
  if (!durationMs || !Number.isFinite(durationMs) || (await store.accountWritesClosed(userId))) return;
  const minutes = Math.ceil(durationMs / 60_000);
  try {
    if (job.teamId) await store.addTeamSandboxMinutes(job.teamId, job.month, minutes);
    else await store.addSandboxMinutes(userId, job.month, minutes);
  } catch (err) {
    console.error('[runs] sandbox minutes were not counted', err);
  }
}

/** Sends the outcome to the check run and the telemetry collector. Neither can fail the run. */
async function reportRun(env: PipelineEnv, run: Run): Promise<void> {
  const telemetry = emitRunTelemetry(env, runMetricsFromRun(run)).then((result) => {
    if (!result.ok) console.error(`[runs] telemetry for run ${run.id} was not sent: ${result.error}`);
  });
  const check = run.github ? completeCheckRun(env, run) : undefined;
  for (const result of await Promise.allSettled([telemetry, check])) {
    if (result.status === 'rejected') console.error(`[runs] reporting run ${run.id} failed`, result.reason);
  }
}

/**
 * The approved baselines of the pages in this run, so that the sandbox has something to
 * compare with (cloud-1). Routes come from the database, because object keys shorten them.
 */
async function resolveBaselines(
  env: PipelineEnv,
  store: Store,
  run: Run,
  userId: string,
): Promise<BaselineRestore | undefined> {
  const bucket = env.SCREENSHOTS as BaselineBucket | undefined;
  const identity = runIdentity(run);
  if (!bucket || !identity) return undefined;
  const withSlash = (route: string) => (route.startsWith('/') ? route : `/${route}`);
  const routes = new Set(run.routes.map((r) => withSlash(typeof r === 'string' ? r : r.path)));
  const baselines = (await store.listProjectBaselineScreenshots(identity, userId))
    .filter(
      (shot) =>
        routes.has(withSlash(shot.route)) &&
        run.viewports.includes(shot.viewport) &&
        run.browsers.includes(shot.browser),
    )
    .map(({ route, viewport, browser, r2Key }) => ({ route, viewport, browser, r2Key }));
  return baselines.length > 0 ? { bucket, baselines } : undefined;
}

/** The regions to ignore on the pages of a run or monitor check: those of its project or site. */
export async function masksForRun(store: Store, run: Run, userId: string): Promise<MaskRegion[]> {
  const scope = runIdentity(run);
  const perPage = await Promise.all(
    run.routes.flatMap((route) =>
      run.viewports.map((viewport) => store.listMasksForTarget(userId, route.path, viewport, scope)),
    ),
  );
  return perPage.flat().map(({ route, viewport, x, y, width, height }) => ({ route, viewport, x, y, width, height }));
}
