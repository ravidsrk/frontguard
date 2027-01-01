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

import type { BaselineRestore, MaskRegion, MissingBaseline } from './daytona-runner.js';
import { inBatches } from './batches.js';
import { getStore, type Bindings } from './db/factory.js';
import type { IgnoreMask } from './db/masks.js';
import type { Store } from './db/store.js';
import { recordDeadLetter } from './dead-letter.js';
import { BASELINE_GONE, NO_IMAGE_STORAGE, pagesNotNew, shotKey, shotsOfRun } from './expected-pages.js';
import { historyOfRun } from './known-pages.js';
import { completeCheckRun } from './github-callback.js';
import { emitRunTelemetry, runMetricsFromRun, type OtelEnv } from './otel/index.js';
import { processRun, usedNoSandbox, type ProcessorEnv } from './processor.js';
import { byteLength, MAX_RUNNING_MINUTES, MAX_VALUE_BYTES } from './limits.js';
import { DELETED_RUN_ERROR, DELETED_RUNNING_ERROR, STALE_RUN_ERROR } from './outcome.js';
import { generateReportHtml, linkReportImages } from './report-html.js';
import { withRetry } from './retry.js';
import { redact } from './cli/utils/redact.js';
import { pagePath, runIdentity } from './run-identity.js';
import { persistScreenshots, type PendingScreenshot } from './storage/persist-screenshots.js';
import { getScreenshotStore, type R2Bucket } from './storage/screenshots.js';
import type { Opens, Run, RunJob, StoredRun } from './types.js';

/** A run waits this long in the queue at most, behind other runs and retries. */
const MAX_QUEUED_MS = 60 * 60_000;
const MAX_RUNNING_MS = MAX_RUNNING_MINUTES * 60_000;
/** Results of GitHub checks sent again per cron tick. */
const CHECKS_PER_TICK = 40;
/** Cloudflare keeps six connections open at once. */
const CHECKS_AT_ONCE = 6;
/** The GitHub App knows for this long which run belongs to a check. */
const CHECK_WAITS_MS = 24 * 60 * 60_000;
/** A check that was not told its result is told again after these pauses, and then by the cron trigger. */
const CHECK_RETRY_AFTER_MS = [500, 2_000];
/** Stale runs handled per cron tick. */
const STALE_BATCH = 20;

export { STALE_RUN_ERROR };

export type PipelineEnv = Bindings & OtelEnv & ProcessorEnv;

/**
 * Does a queued run. Returns without doing anything when it was already started. Everything the sandbox
 * needs is read before the run starts, so that after a failure of the database the run is still
 * queued and the next try can do it. Of two tries at the same time, only one starts it.
 */
export async function executeRun(env: PipelineEnv, runId: string, store: Store = getStore(env)): Promise<void> {
  const stored = await store.getStoredRun(runId);
  if (stored?.run.status !== 'queued') return;
  // Its project was deleted while it waited.
  if (!(await store.getRunOwner(runId))) return void (await cancelQueuedRun(env, store, runId));
  const { userId, job } = stored;
  const run = withCheckRun(stored);
  const [baselines, masks] = [await resolveBaselines(env, store, run, userId, job?.opens), await masksForRun(store, run, userId)];
  if (!(await store.startRun(runId, new Date().toISOString()))) return;
  if (baselines) run.hasBaseline = true;

  let saved: readonly PendingScreenshot[] = [];
  try {
    const routePaths = run.routes.map((r) => (typeof r === 'string' ? r : r.path));
    const blobs = getScreenshotStore(env.SCREENSHOTS as R2Bucket | undefined);
    await processRun(
      run,
      env,
      async (shots) => {
        // Nobody would ever see them.
        if (!(await store.getRunOwner(runId))) return;
        const acceptedIn = new Map(baselines?.baselines.map((one) => [shotKey(one), one.acceptedIn]));
        await persistScreenshots(store, blobs, userId, runId, shots, { routes: routePaths, acceptedIn });
        saved = shots;
      },
      baselines,
      { allowAi: Boolean(run.ai) && job?.allowAi !== false, masks, opens: job?.opens },
    );
    if (run.reportHtml) run.reportHtml = linkReportImages(run.reportHtml, runId, saved);
    // As JSON, because that is how a run waits while its account is closed for erasure.
    if (run.reportHtml && byteLength(JSON.stringify(run.reportHtml)) > MAX_VALUE_BYTES) {
      console.warn(`[runs] the report of run ${runId} is too long to be stored, so it gets a short one`);
      run.reportHtml = generateReportHtml(run);
    }
  } catch (err) {
    run.status = 'failed';
    run.error = redact(err instanceof Error ? err.message : String(err));
  }

  if (job) await meterSandboxTime(store, userId, job, run.duration);

  // The cron tick may have given up on this run and refunded it.
  if ((await store.getStoredRun(runId))?.run.status === 'failed') return;
  // Deleted meanwhile, alone or with its project, team or account. Its images were not stored, so it is not judged.
  const isDeleted = !(await store.getRunOwner(runId));
  if (isDeleted) {
    const hasBaseline = Boolean(run.hasBaseline) || (await mayHaveBaseline(store, runId));
    Object.assign(run, { status: 'failed', error: DELETED_RUNNING_ERROR, results: null, reportHtml: undefined, hasBaseline });
  }

  // No sandbox was started, which is not the fault of who asked. The run gives back what it reserved, once.
  if (usedNoSandbox(run) && !(await store.failUnfinishedRun(runId, run.error ?? STALE_RUN_ERROR, run.hasBaseline))) return;

  // A closed erasure lock parks the finished run and applies it if writes reopen.
  // A finished erasure skips the write so this cannot recreate rows.
  await store.commitFinishedRun(userId, run, async () => {
    if (run.status === 'failed' && !isDeleted) await recordFailure(store, run, userId);
  });
  await reportRun(env, store, run);
}

/** Fails runs that were queued or started too long ago, refunds them and tells their check runs. */
export async function failStaleRuns(env: PipelineEnv, now: Date = new Date()): Promise<number> {
  const store = getStore(env);
  const before = (ms: number) => new Date(now.getTime() - ms).toISOString();
  const ids = await store.listStaleRuns(before(MAX_QUEUED_MS), before(MAX_RUNNING_MS), STALE_BATCH);
  let failed = 0;
  for (const id of ids) {
    // One run that cannot be cleaned up must not hold up the others.
    if (await giveUpRun(env, store, id)) failed++;
  }
  return failed;
}

/** Fails a run that did not finish, refunds it and tells its check run. False when it had finished, or cannot be failed now. */
export async function giveUpRun(env: PipelineEnv, store: Store, id: string): Promise<boolean> {
  let failed = false;
  try {
    const isDeleted = !(await store.getRunOwner(id));
    if (isDeleted && (await cancelQueuedRun(env, store, id))) return true;
    failed = await store.failUnfinishedRun(id, isDeleted ? DELETED_RUNNING_ERROR : STALE_RUN_ERROR, await mayHaveBaseline(store, id));
    const stored = failed ? await store.getStoredRun(id) : null;
    if (!stored) return failed;
    const run = withCheckRun(stored);
    await recordFailure(store, run, stored.userId).catch((err: unknown) =>
      console.error(`[runs] stale run ${id}: recording the failure failed`, err),
    );
    await reportRun(env, store, run);
  } catch (err) {
    console.error(`[runs] stale run ${id} could not be failed`, err);
  }
  return failed;
}

/**
 * For a run that is deleted while it waits for its turn: gives back what it reserved and tells its GitHub check. False when
 * it is not queued any more. A check that could not be told now is told by the cron tick, if the run is still there.
 */
export async function cancelQueuedRun(env: PipelineEnv, store: Store, id: string): Promise<boolean> {
  const stored = await store.getStoredRun(id);
  if (stored?.run.status !== 'queued') return false;
  // A required check must not let the change through that nobody compared.
  const hasBaseline = await mayHaveBaseline(store, id);
  if (!(await store.failUnfinishedRun(id, DELETED_RUN_ERROR, hasBaseline))) return false;
  const run = { ...withCheckRun(stored), hasBaseline };
  if (run.checkRunId) await tellCheck(env, store, { ...run, status: 'failed', error: DELETED_RUN_ERROR });
  return true;
}

/** Whether a run has something to be compared with. When that cannot be read it counts as yes, so that nothing passes unseen. */
async function mayHaveBaseline(store: Store, id: string): Promise<boolean> {
  try {
    const stored = await store.getStoredRun(id);
    if (!stored) return false;
    // Noted when its project was deleted, and with it the baselines.
    if (stored.run.hasBaseline) return true;
    const { expected, missing } = await findBaselines(store, stored.run, stored.userId, stored.job?.opens);
    return expected.length + missing.length > 0;
  } catch (err) {
    console.error(`[runs] the baselines of stale run ${id} could not be read`, err);
    return true;
  }
}

/** Sends the outcome to the check run, or notes that it has to be sent again. */
async function tellCheck(env: PipelineEnv, store: Store, run: Run, retryAfterMs?: readonly number[]): Promise<void> {
  const told = await completeCheckRun(env, run, fetch, retryAfterMs).catch((err: unknown) => {
    console.error(`[github] check run ${run.checkRunId} was not completed for run ${run.id}`, err);
    return false;
  });
  await store.setCheckDue(run.id, told ? null : new Date().toISOString());
}

/** Sends the results that GitHub checks still wait for, for as long as the GitHub App takes them. */
export async function tellWaitingChecks(env: PipelineEnv, now: Date = new Date()): Promise<void> {
  const store = getStore(env);
  const ids = await store.listChecksDue(CHECKS_PER_TICK);
  const attempts = ids.map(async (id) => {
    const stored = await store.getStoredRun(id);
    if (!stored) return;
    if (now.getTime() - new Date(stored.run.createdAt).getTime() < CHECK_WAITS_MS) {
      return tellCheck(env, store, withCheckRun(stored));
    }
    console.error(`[github] check run ${stored.job?.checkRunId} was never completed for run ${id}, giving up`);
    await store.setCheckDue(id, null);
  });
  attempts.push(tellChecksOfErasedRuns(env, store, CHECKS_PER_TICK - ids.length, now));
  for (const result of await Promise.allSettled(attempts)) {
    if (result.status === 'rejected') console.error('[github] a waiting check run could not be handled', result.reason);
  }
}

/** The same for runs whose account was erased. Right after that, and then with each cron tick. */
export async function tellChecksOfErasedRuns(env: PipelineEnv, store: Store, limit = CHECKS_PER_TICK, now: Date = new Date()): Promise<void> {
  if (limit <= 0) return;
  await inBatches(await store.listChecksOfErasedRuns(now.toISOString(), limit), CHECKS_AT_ONCE, async (run) => {
    if (now.getTime() - new Date(run.createdAt).getTime() < CHECK_WAITS_MS) return tellCheck(env, store, run);
    console.error(`[github] check run ${run.checkRunId} was never completed for run ${run.id}, giving up`);
    await store.setCheckDue(run.id, null);
  });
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
async function reportRun(env: PipelineEnv, store: Store, run: Run): Promise<void> {
  const telemetry = emitRunTelemetry(env, runMetricsFromRun(run)).then((result) => {
    if (!result.ok) console.error(`[runs] telemetry for run ${run.id} was not sent: ${result.error}`);
  });
  const check = run.checkRunId ? tellCheck(env, store, run, CHECK_RETRY_AFTER_MS) : undefined;
  for (const result of await Promise.allSettled([telemetry, check])) {
    if (result.status === 'rejected') console.error(`[runs] reporting run ${run.id} failed`, result.reason);
  }
}

/**
 * The approved baselines of the pages in this run, and the pages without one that are not new.
 * Routes come from the database, because object keys shorten them.
 */
async function findBaselines(
  store: Store,
  run: Run,
  userId: string,
  opens: Opens | undefined,
): Promise<{ expected: BaselineRestore['baselines']; missing: MissingBaseline[] }> {
  const identity = runIdentity(run);
  const history = await historyOfRun(store, run, userId);
  if (!identity || !history) return { expected: [], missing: [] };
  const asked = new Set(shotsOfRun(run).map(shotKey));
  const saved = await store.listProjectBaselineScreenshots(identity, userId);
  const expected = saved
    .filter((shot) => asked.has(shotKey(shot)))
    .map(({ route, viewport, browser, r2Key, runId, acceptedIn }) => ({ route, viewport, browser, r2Key, acceptedIn: acceptedIn ?? runId }));
  const found = new Set(expected.map(shotKey));
  // Baselines from before pages were remembered.
  await store.rememberPages(history, saved.map(shotKey));
  return { expected, missing: pagesNotNew(shotsOfRun(run), { found, known: await store.listKnownPages([history]), missing: [], opens }) };
}

/** What the sandbox compares with (cloud-1), and the pages whose baseline is not there any more. */
async function resolveBaselines(
  env: PipelineEnv,
  store: Store,
  run: Run,
  userId: string,
  opens: Opens | undefined,
): Promise<BaselineRestore | undefined> {
  const bucket = env.SCREENSHOTS as R2Bucket | undefined;
  const { expected, missing } = await findBaselines(store, run, userId, opens);
  const baselines: BaselineRestore['baselines'] = [];
  for (const baseline of expected) {
    const reason = await whyNoImage(bucket, baseline.r2Key);
    if (reason) missing.push({ route: baseline.route, viewport: baseline.viewport, browser: baseline.browser, reason });
    else baselines.push(baseline);
  }
  return baselines.length + missing.length > 0 ? { bucket, baselines, missing } : undefined;
}

/** Why a stored image cannot be compared with, if that is so. */
export async function whyNoImage(bucket: R2Bucket | undefined, r2Key: string): Promise<string | undefined> {
  if (!bucket) return NO_IMAGE_STORAGE;
  const { head } = bucket;
  if (!head || (await withRetry(() => head.call(bucket, r2Key)))) return undefined;
  console.warn(`[storage] baseline ${r2Key} is gone from the bucket`);
  return BASELINE_GONE;
}

/**
 * The saved regions of some pages of a run at some widths, each with the route as the run names it. A region without a scope
 * is older, and may name the route as the run did.
 */
export async function masksOfPages(store: Store, run: Run, userId: string, routes: readonly string[], viewports: readonly number[]): Promise<IgnoreMask[]> {
  const pages = routes.map((route) => ({ route, page: pagePath(run, route) }));
  const all = await store.listMasksForTargets(userId, [...new Set(pages.flatMap(({ route, page }) => [route, page]))], viewports, runIdentity(run));
  return pages.flatMap(({ route, page }) =>
    viewports.flatMap((viewport) => {
      const here = all.filter((mask) => mask.viewport === viewport);
      const older = page === route ? [] : here.filter((mask) => mask.route === route && !mask.scope);
      return [...here.filter((mask) => mask.route === page), ...older].map((mask) => ({ ...mask, route }));
    }),
  );
}

/** The regions to ignore on the pages of a run or monitor check: those of its project or site. */
export async function masksForRun(store: Store, run: Run, userId: string): Promise<MaskRegion[]> {
  const masks = await masksOfPages(store, run, userId, run.routes.map(({ path }) => path), run.viewports);
  return masks.map(({ route, viewport, x, y, width, height }) => ({ route, viewport, x, y, width, height }));
}
