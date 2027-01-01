/**
 * Monitoring scheduler (Task 6.1).
 *
 * Invoked by a Cloudflare Workers Cron trigger. On each tick it:
 *   1. Loads monitors that are due (interval elapsed).
 *   2. Runs a visual check for each (via the processor / Daytona sandbox),
 *      retrying once on failure before marking the run as `error`.
 *   3. Persists a {@link MonitorRun} history record and updates the monitor's
 *      latest status.
 *   4. Meters usage against the owner's plan.
 *   5. Dispatches alerts on regressions and check failures.
 *   6. Prunes monitor-run history beyond the owner's plan retention window.
 *
 * The scheduled handler is exported and attached to the Worker's `scheduled`
 * lifecycle event in `index.ts`.
 *
 * @module scheduler
 */

import { isolate } from './page-text.js';
import { count } from './count.js';
import { getStore, type Bindings, type RunQueueMessage } from './db/factory.js';
import { isOfThisAddress, newsOfCheck, newStop, type DueMonitor, type Monitor, type MonitorRun, type MonitorRunStatus } from './db/monitors.js';
import type { ScreenshotRecord, Store } from './db/store.js';
import { currentMonth } from './db/store.js';
import { can, type PayerReads } from './db/teams.js';
import { processRun, usedNoSandbox, type ProcessorEnv } from './processor.js';
import {
  endIncidentsWhileStopped,
  stopAlert,
  tellNews,
  type AlertEnv,
  type MonitorAlert,
} from './alerts/index.js';
import { checkLimit, getPlan, hasFeature, PLANS } from './billing/plans.js';
import { ownPaidTeam, planThatPays, whoCanMonitor } from './billing/usage.js';
import { plannedScreenshotCount } from './limits.js';
import { CHECK_NOT_FINISHED, errorReason, isNewPage, isRegression, isResultError, NO_COMPARISON_ERROR, TRIED_AGAIN } from './outcome.js';
import { pagesOf } from './known-pages.js';
import { failedStep } from './sandbox-error.js';
import type { Run, RunResult } from './types.js';
import { getScreenshotStore, type R2Bucket } from './storage/screenshots.js';
import { persistScreenshots, type PendingScreenshot } from './storage/persist-screenshots.js';
import type { BaselineRestore, MissingBaseline } from './daytona-runner.js';
import { BASELINE_REJECTED, isElsewhere, pagesNotNew, shotKey, shotsOfRun } from './expected-pages.js';
import {
  baselineRestoreFromRefs,
  buildMonitorScreenshotRefs,
  MONITOR_BROWSER,
  pageOf,
  parseMonitorScreenshots,
  promoteRefsForBaselineStorage,
  type MonitorPage,
  type MonitorScreenshotRef,
} from './monitor-screenshots.js';
import { dropRejectedMeanwhile, hasFixedBaseline, holdBack } from './monitor-baselines.js';
import { recordDeadLetter } from './dead-letter.js';
import { OWNER_MAY_NOT_CHECK, OWNER_NOT_IN_TEAM, PROJECT_GONE } from './stop-reasons.js';
import { masksForRun, whyNoImage } from './run-pipeline.js';

/** Summary of a single scheduler tick (returned for logging/tests). */
export interface SchedulerTickResult {
  /** Monitors that were due at tick start. */
  checked: number;
  /** Monitors actually executed this tick (may be less than `checked`). */
  processed: number;
  /** Due monitors left for a later tick because of the per-tick cap. */
  deferred: number;
  alerted: number;
  errors: number;
  pruned: number;
  /** Monitors skipped because the owner's plan lacks production monitoring, or its minutes are still used up. */
  skipped: number;
}

/** Result of executing a monitor: the alerts and the persisted run record. */
export interface MonitorExecution {
  alerts: MonitorAlert[];
  run: Pick<MonitorRun, 'status' | 'attempts' | 'regressionsCount' | 'error'> & Partial<MonitorRun>;
}

/** Maximum attempts per monitor execution (1 initial + 1 retry). */
const MAX_ATTEMPTS = 2;

/**
 * So many checks in a row may begin and have no result, because their Worker ended. A Worker also ends when Cloudflare
 * updates it, so the first one is only tried again. That takes one lease, and then the turn says what is wrong.
 */
const MAX_UNFINISHED = 2;

/**
 * Maximum monitors executed per cron tick without a queue. Each run can take up to 5 minutes;
 * the cron fires every 15 minutes, so unbounded sequential execution silently
 * drops late monitors when the Worker is killed (REL-4).
 */
export const MONITORS_PER_TICK = 3;

/** So often a tick looks for other monitors when somebody else took those that it wanted. */
const CLAIM_ROUNDS = 3;

/** Monitors handed to the queue per cron tick, when there is one. */
export const MONITORS_QUEUED_PER_TICK = 200;

/** Lease of a queued monitor: time to wait for its turn. */
const QUEUED_MONITOR_LEASE_TTL_MS = 60 * 60_000;

/** Lease once its turn came. Cloudflare stops a queue consumer after 15 minutes. */
const CONSUMER_LEASE_TTL_MS = 15 * 60_000;

/** Parallel monitor executions within a single tick. */
export const MONITOR_CONCURRENCY = 2;

/**
 * Lease duration while a monitor executes (CONC-3). Covers two 5-minute sandbox
 * attempts; overlapping cron ticks cannot reclaim until this expires.
 */
export const MONITOR_LEASE_TTL_MS = 10 * 60_000;

/** Scheduler env: Worker bindings + alert delivery secrets. */
export type SchedulerEnv = Bindings & AlertEnv & ProcessorEnv;

interface CheckAttempt {
  run: Run;
  screenshotRefs: MonitorScreenshotRef[];
  hasPriorBaseline: boolean;
  /** The pages that are known once this check is in the history. */
  seen: string[];
  /** No page can be compared until somebody saves a picture, so a second try would end the same. */
  mustWait: boolean;
  /** For each page that fails, the run in which its baseline was accepted. */
  acceptedIn: ReadonlyMap<string, string>;
}


/**
 * Re-verifies that the monitor owner is still an active member with `run_tests`
 * capability on the monitor's team project. If revoked (or project deleted), the
 * monitor is stopped, so that cron ticks cannot keep reading team baselines.
 */
async function verifyMonitorProjectAccess(
  store: Store,
  monitor: Monitor,
): Promise<{ ok: true; teamId?: string } | { ok: false; reason: string }> {
  if (!monitor.projectId) return { ok: true };
  const project = await store.getProjectById(monitor.projectId);
  if (!project) return { ok: false, reason: PROJECT_GONE };
  const member = await store.getMember(project.teamId, monitor.userId);
  if (!member) return { ok: false, reason: OWNER_NOT_IN_TEAM };
  if (!can(member.role, 'run_tests')) {
    return {
      ok: false,
      reason: OWNER_MAY_NOT_CHECK,
    };
  }
  return { ok: true, teamId: project.teamId };
}

/**
 * Orders due monitors oldest-due-first so deferred monitors are prioritized on
 * the next tick and cannot be starved by short-interval monitors (REL-4).
 */
export function sortMonitorsByDuePriority(monitors: Monitor[]): Monitor[] {
  return [...monitors].sort((a, b) => {
    const aLast = a.lastRunAt ? new Date(a.lastRunAt).getTime() : 0;
    const bLast = b.lastRunAt ? new Date(b.lastRunAt).getTime() : 0;
    if (aLast !== bLast) return aLast - bLast;
    return a.id.localeCompare(b.id);
  });
}

/** Builds a check-failure alert after the retry budget is exhausted (REL-6). */
function buildErrorAlert(monitor: Monitor, message: string, problem?: string): MonitorAlert {
  return {
    url: monitor.url,
    route: '(check failed)',
    viewport: 0,
    diffPercentage: 1,
    threshold: monitor.alertThreshold,
    kind: 'error',
    message,
    ...(problem ? { problem } : {}),
  };
}

/**
 * One alert per regression, plus one for all pages that could not be compared.
 * Those pages were not checked, so the monitor must not report them as passing.
 */
function alertsFromResults(monitor: Monitor, results: RunResult[], acceptedIn?: ReadonlyMap<string, string>): MonitorAlert[] {
  const alerts: MonitorAlert[] = results.filter(isRegression).map((r) => ({
    url: monitor.url,
    route: r.route,
    viewport: r.viewport,
    diffPercentage: r.diffPercentage,
    threshold: monitor.alertThreshold,
    ...(acceptedIn?.has(pageOf(r)) ? { baseline: acceptedIn.get(pageOf(r)) } : {}),
  }));
  const failed = results.filter(isResultError);
  if (failed.length > 0) {
    const routes = [...new Set(failed.map((r) => r.route))].sort();
    const named = routes.slice(0, 5).map(isolate).join(', ') + (routes.length > 5 ? ` and ${routes.length - 5} more` : '');
    const reason = failed.map(errorReason).find(Boolean);
    alerts.push(
      buildErrorAlert(
        monitor,
        `${failed.length} of ${count(results.length, 'screenshot')} could not be compared: ${named}${reason ? ` (${reason})` : ''}`,
      ),
    );
  }
  return alerts;
}

/** What a check is compared with. `runOf` says for each page which run took the picture, `ofProject` which ones its project has. */
interface MonitorBaseline {
  restore: BaselineRestore & { missing: MissingBaseline[] };
  runOf: Map<string, string>;
  ofProject: Map<string, ScreenshotRecord>;
}

/**
 * What the next check is compared with (REL-2). For each page of the monitor, the first of:
 *   1. The project's approved baseline, when the monitor belongs to a project and its
 *      owner is still an active team member with `run_tests` permission.
 *   2. The newest run of this monitor that a person approved.
 *   3. The last run of this monitor that passed with a picture of the page, or the one with its first picture.
 *      With FRONTGUARD_MONITOR_FIXED_BASELINE=1, the oldest of these.
 * When there was such a picture and none is left in the bucket, the page is `missing` and not compared,
 * until somebody saves a new one. It must not start again by itself: the page can be broken by now.
 * The same goes for a page whose pictures were all rejected, and for every other one that is not new.
 */
async function resolveMonitorBaseline(
  env: Bindings | undefined,
  store: Store,
  monitor: Monitor,
): Promise<MonitorBaseline | undefined> {
  const bucket = env?.SCREENSHOTS as R2Bucket | undefined;
  const pages = shotsOfRun({ routes: monitor.routes.map((path) => ({ path })), viewports: monitor.viewports, browsers: [MONITOR_BROWSER] });
  const missing = new Map<string, MissingBaseline>();
  const found = new Map<string, BaselineRestore['baselines'][number]>();
  const runOf = new Map<string, string>();
  const ofProject = new Map<string, ScreenshotRecord>();
  const complete = () => found.size >= monitor.routes.length * monitor.viewports.length;
  const add = async (runId: string, refs: MonitorScreenshotRef[]): Promise<void> => {
    for (const baseline of baselineRestoreFromRefs(refs, bucket)?.baselines ?? []) {
      const { route, viewport, browser } = baseline;
      const checked = monitor.routes.includes(route) && monitor.viewports.includes(viewport) && browser === MONITOR_BROWSER;
      const page = pageOf(baseline);
      if (!checked || found.has(page)) continue;
      const reason = await whyNoImage(bucket, baseline.r2Key);
      if (reason) {
        missing.set(page, { route, viewport, browser, reason });
        continue;
      }
      found.set(page, baseline);
      missing.delete(page);
      runOf.set(page, runId);
    }
  };

  if (monitor.projectId) {
    const project = await store.getProjectById(monitor.projectId);
    const member = project && (await store.getMember(project.teamId, monitor.userId));
    if (!member || !can(member.role, 'run_tests')) {
      // Taken away since the check began. The next one says so and turns the monitor off.
      const reason = 'The baselines of its project cannot be read any more';
      return { restore: { bucket, baselines: [], missing: pages.map((page) => ({ ...page, reason })) }, runOf, ofProject };
    }
    for (const shot of await store.listProjectBaselineScreenshots(monitor.projectId, monitor.userId)) {
      const refs = buildMonitorScreenshotRefs(monitor.routes, [shot]);
      await add(shot.runId, refs);
      for (const page of refs.map(pageOf)) if (runOf.get(page) === shot.runId) ofProject.set(page, shot);
    }
  }

  if (!complete()) {
    const { approved, passed } = await store.listMonitorBaselines(monitor.id, hasFixedBaseline(env));
    for (const prior of approved) {
      await add(prior.runId!, parseMonitorScreenshots(prior.screenshots, monitor.routes).filter((ref) => !ref.leftOut));
    }
    for (const prior of passed) {
      const good = parseMonitorScreenshots(prior.screenshots, monitor.routes).filter((ref) => !ref.rejected && (prior.status !== 'regression' || ref.first));
      await add(prior.runId!, good);
    }
  }

  const awaiting = found.size < pages.length ? await store.listPagesAwaitingYes(monitor.id) : new Set<string>();
  for (const shot of pages) {
    const page = pageOf(shot);
    if (awaiting.has(page) && !found.has(page) && !missing.has(page)) missing.set(page, { ...shot, reason: BASELINE_REJECTED });
  }

  const known = await store.listKnownPages([pagesOf(monitor), ...(monitor.projectId ? [{ projectId: monitor.projectId }] : [])]);
  const notNew = pagesNotNew(pages, { found: new Set([...found.values()].map(shotKey)), known, missing: [...missing.values()], opens: monitor.opens });
  if (found.size + notNew.length === 0) return undefined;
  return { restore: { bucket, baselines: [...found.values()], missing: notNew }, runOf, ofProject };
}

/** The pages of a monitor that are in `awaiting`, as `pageOf` names them. */
export const pagesAwaitingYes = (monitor: Monitor, awaiting: ReadonlySet<string>): MonitorPage[] =>
  monitor.routes.flatMap((route) => monitor.viewports.map((viewport) => ({ route, viewport }))).filter((page) => awaiting.has(pageOf(page)));

/**
 * The pages of a monitor that are not watched: somebody said no to them, and there is no other
 * picture to compare them with, so they wait until somebody saves one.
 */
export async function listPagesNotCompared(
  env: Bindings | undefined,
  store: Store,
  monitor: Monitor,
  awaiting?: ReadonlySet<string>,
): Promise<MonitorPage[]> {
  const pages = pagesAwaitingYes(monitor, awaiting ?? (await store.listPagesAwaitingYes(monitor.id)));
  if (pages.length === 0) return [];
  const baseline = await resolveMonitorBaseline(env, store, monitor);
  return pages.filter((page) => !baseline?.runOf.has(pageOf(page)));
}

/** The newest run of a monitor with a picture of one of these pages that nobody said no to. */
export async function findRunToSave(store: Store, monitor: Monitor, pages: MonitorPage[]): Promise<string | undefined> {
  if (pages.length === 0) return undefined;
  const wanted = new Set(pages.map(pageOf));
  const checks = await store.listMonitorRuns(monitor.id, 50); // newest first
  return checks.find(
    (check) => check.runId && isOfThisAddress(monitor, check) && parseMonitorScreenshots(check.screenshots, monitor.routes)
      .some((shot) => shot.type !== 'diff' && shot.answer !== 'no' && wanted.has(pageOf(shot))),
  )?.runId;
}

/**
 * For each page that fails, the run in which somebody accepted its baseline. Each approved pull request in which the page
 * differs a little saves a new picture, but nobody said yes to another look of it, so an open problem is still the same one.
 */
function findAcceptedIn(results: RunResult[], baseline: MonitorBaseline | undefined): Map<string, string> {
  const found = new Map<string, string>();
  for (const page of results.filter(isRegression).map(pageOf)) {
    const shot = baseline?.ofProject.get(page);
    const runId = shot ? (shot.acceptedIn ?? shot.runId) : baseline?.runOf.get(page);
    if (runId) found.set(page, runId);
  }
  return found;
}

/** Executes a single check attempt against a monitor's URL (REL-2 baseline wiring). */
async function attemptCheck(
  monitor: Monitor,
  now: Date,
  env: SchedulerEnv,
  store: Store,
): Promise<CheckAttempt> {
  const startedAt = new Date().toISOString();
  const baseline = await resolveMonitorBaseline(env, store, monitor);
  const hasPriorBaseline = baseline !== undefined;

  const run: Run = {
    id: crypto.randomUUID(),
    status: 'queued',
    url: monitor.url,
    routes: monitor.routes.map((path) => ({ path })),
    viewports: monitor.viewports,
    browsers: [MONITOR_BROWSER],
    threshold: monitor.alertThreshold,
    ai: null,
    createdAt: now.toISOString(),
    results: null,
    reportUrl: null,
    ...(monitor.projectId ? { projectId: monitor.projectId } : {}),
  };

  await store.createRun(run, monitor.userId, undefined, { monitorId: monitor.id });
  await store.startRun(run.id, new Date().toISOString());

  const blobs = getScreenshotStore(env.SCREENSHOTS as R2Bucket | undefined);
  const onScreenshots = async (shots: PendingScreenshot[]): Promise<void> => {
    const acceptedIn = new Map([...(baseline?.ofProject.values() ?? [])].map((shot) => [shotKey(shot), shot.acceptedIn ?? shot.runId]));
    await persistScreenshots(store, blobs, monitor.userId, run.id, shots, { routes: monitor.routes, acceptedIn });
  };

  await processRun(run, env, onScreenshots, baseline?.restore, {
    allowAi: false,
    opens: monitor.opens,
    masks: await masksForRun(store, run, monitor.userId),
  });
  await store.commitFinishedRun(monitor.userId, run);

  // The pages that look like their baseline again. A no that came meanwhile may be about that baseline.
  const unchanged = (run.results ?? []).filter((r) => r.status === 'pass').map(pageOf).filter((page) => baseline?.runOf.has(page));
  if (unchanged.length > 0) await store.stopAwaitingYes(new Map([[monitor.id, unchanged]]), startedAt);
  const firstTime = new Set((run.results ?? []).filter(isNewPage).map(pageOf));
  const refs = buildMonitorScreenshotRefs(
    monitor.routes,
    await store.listScreenshots(run.id),
  ).map((ref) => ({ ...ref, comparedWith: baseline?.runOf.get(pageOf(ref)) ?? null, ...(firstTime.has(pageOf(ref)) ? { first: true } : {}) }));
  // A page that could not be compared can be broken, so no later check may use its picture without a yes.
  const notCompared = (run.results ?? []).filter(isResultError).map(pageOf);
  const screenshotRefs = holdBack(refs, new Set([...(await store.listPagesAwaitingYes(monitor.id)), ...notCompared]));
  const reasons = new Map(baseline?.restore.missing.map((page) => [pageOf(page), page.reason]));
  const mustWait = run.results?.every((r) => r.error !== undefined && (r.error === reasons.get(pageOf(r)) || isElsewhere(r.error))) ?? false;
  const seen = [...(baseline?.restore.baselines ?? []), ...screenshotRefs.filter((ref) => ref.first)].map(shotKey);
  return { run, screenshotRefs, hasPriorBaseline, mustWait, seen, acceptedIn: findAcceptedIn(run.results ?? [], baseline) };
}

/** Counts a check against the pool that pays for it, unless the user's account has been closed for erasure. */
async function countCheck(
  store: Store,
  monitor: Monitor,
  teamId: string | undefined,
  month: string,
  durationMs: number,
): Promise<void> {
  if (await store.accountWritesClosed(monitor.userId)) return;
  const screenshotCount = plannedScreenshotCount(monitor.routes, monitor.viewports, [MONITOR_BROWSER]);
  const sandboxMinutes = Math.ceil(durationMs / 60_000);
  if (teamId) {
    await store.incrementTeamUsage(teamId, month, 1, screenshotCount);
    await store.addTeamMemberUsage(teamId, monitor.userId, month, 1, screenshotCount);
    if (sandboxMinutes > 0) await store.addTeamSandboxMinutes(teamId, month, sandboxMinutes);
  } else {
    await store.incrementUsage(monitor.userId, month, 1, screenshotCount);
    if (sandboxMinutes > 0) await store.addSandboxMinutes(monitor.userId, month, sandboxMinutes);
  }
}

/**
 * Who pays for the checks of a monitor, and why nothing is left for them this month, if that is so. They
 * count against the team of the project, or else a team the owner of the monitor owns, or else the owner.
 */
async function allowanceOf(
  store: PayerReads,
  userId: string,
  projectTeamId: string | undefined,
  month: string,
): Promise<{ teamId?: string; usedUp?: string }> {
  const team = projectTeamId ? await store.getTeam(projectTeamId) : null;
  const paying = team && getPlan(team.plan).id !== 'free' ? team : await ownPaidTeam(store, await store.getUser(userId));
  const { plan, teamId } = await planThatPays(store, userId, paying);
  const usage = teamId ? await store.getTeamUsage(teamId, month) : await store.getUsage(userId, month);
  const { allowed, limit } = checkLimit(plan, 'sandboxMinutesPerMonth', usage.sandboxMinutesUsed ?? 0);
  return { teamId, ...(allowed ? {} : { usedUp: `the ${plan.name} plan's ${limit} sandbox minutes for this month are used up.` }) };
}

/** Why the monitors of this person and project have no minutes left this month, if that is so. */
async function whyNoMinutes(store: PayerReads, userId: string, projectId: string | undefined, now: Date): Promise<string | undefined> {
  const project = projectId ? await store.getProjectById(projectId) : null;
  return (await allowanceOf(store, userId, project?.teamId, currentMonth(now))).usedUp;
}

/** The checks of a monitor belong to the plan of its owner. */
const planMonitors = (planId: string | undefined): boolean => hasFeature(getPlan(planId), 'productionMonitoring');

/** The plans whose monitors are checked. */
const plansWithMonitors = (): string[] => Object.keys(PLANS).filter(planMonitors);

/** Why no monitor of this person is checked, whatever it is. Undefined when their plan has monitoring. */
export async function whyNoMonitoring(store: Store, userId: string): Promise<string | undefined> {
  const user = await store.getUser(userId);
  if (!user || planMonitors(user.plan)) return undefined;
  return `Production monitoring is not available on the ${getPlan(user.plan).name} plan.${await whoCanMonitor(store, user.id)}`;
}

/**
 * Why Frontguard does not check these monitors of one owner, by monitor id: because of the plan or its minutes, or because
 * it turned the monitor off. One that somebody paused is not in the answer.
 */
export async function whyNotChecked(store: Store, monitors: Monitor[], now = new Date()): Promise<Record<string, string>> {
  const userId = monitors[0]?.userId;
  if (!userId) return {};
  const noMonitoring = await whyNoMonitoring(store, userId);
  const payers = await store.readPayers([userId], [...new Set(monitors.flatMap(({ projectId }) => projectId ?? []))], currentMonth(now));
  const states = await store.getAlertStates(monitors.flatMap(({ id, enabled }) => (enabled ? [] : [id])));
  const reasons = await Promise.all(
    monitors.map(async ({ id, projectId, enabled }) => {
      if (!enabled) {
        const stop = states.get(id)?.stop;
        return [id, stop && !stop.isOver ? stop.reason : undefined] as const;
      }
      const usedUp = noMonitoring ? undefined : await whyNoMinutes(payers, userId, projectId, now);
      return [id, noMonitoring ?? (usedUp && usedUp.charAt(0).toUpperCase() + usedUp.slice(1))] as const;
    }),
  );
  return Object.fromEntries(reasons.flatMap(([id, reason]) => (reason ? [[id, reason]] : [])));
}

/**
 * Saves the result of a check, and then tells the channels. Whatever they do not hear now they hear from the cron tick.
 * Nothing happens when the result does not count any more. One after a stop, which it ends, counts only with a plan.
 */
async function finishAndTell(
  env: SchedulerEnv,
  store: Store,
  monitor: Monitor,
  status: MonitorRunStatus,
  alerts: MonitorAlert[],
  now: Date,
  fetchImpl: typeof fetch,
  runId?: string,
): Promise<void> {
  // The tick can have begun just before the last change, and this is the check that it asked for.
  const lastRunAt = [now.toISOString(), monitor.changedAt ?? ''].sort().at(-1)!;
  const result = { lastRunAt, lastStatus: status };
  const finish = async (): Promise<boolean> => {
    const isStopped = !!(await store.getAlertState(monitor.id))?.stop;
    if (isStopped && !planMonitors((await store.getUser(monitor.userId))?.plan)) return false;
    return store.finishCheck(monitor.id, monitor.leasedUntil, result, newsOfCheck(alerts, now, runId));
  };
  const failures: unknown[] = [];
  // Again when it fails, because nothing is told before it is saved, and the whole check would be done and paid for again.
  // The failure is recorded all the same.
  const counts = await finish().catch((err: unknown) => {
    failures.push(err);
    return finish();
  });
  if (counts) await tellNews(env, store, monitor.id, now, fetchImpl);
  if (failures.length > 0) throw failures[0];
}

/**
 * Runs one monitor: executes a check (retrying once on failure), records a
 * history entry, meters usage, updates status, and fires alerts.
 */
export async function runMonitor(
  env: SchedulerEnv,
  store: Store,
  monitor: Monitor,
  tick: Date,
  fetchImpl: typeof fetch = fetch,
): Promise<MonitorExecution> {
  // A tick can begin just before the address changes, and still check the new one.
  const now = new Date(Math.max(tick.getTime(), Date.parse(monitor.addressSince ?? '') || 0));
  // Re-verify active project team membership before reading baselines or executing.
  const access = await verifyMonitorProjectAccess(store, monitor);
  if (!access.ok) {
    const stop = newStop(access.reason, now);
    const isStopped = await store.stopMonitor(monitor.id, stop);
    // At once, as after any check. The cron tick does it when this fails.
    if (isStopped) await tellOrLeave(env, store, monitor.id, now, fetchImpl);
    return { alerts: isStopped ? [stopAlert(monitor, stop)] : [], run: { status: 'error', attempts: 0, regressionsCount: 0, error: access.reason } };
  }

  const month = currentMonth(now);
  const { teamId: meterTeamId, usedUp } = await allowanceOf(store, monitor.userId, access.teamId, month);

  let alerts: MonitorAlert[] = [];
  let status: MonitorRunStatus = 'passed';
  let lastError: string | undefined;
  /** What the last try could not compare, when it had an answer for the pages. */
  let notCompared: MonitorAlert | undefined;
  let attempts = 0;
  let isCounted = false;
  let succeeded = false;
  let screenshotRefs: MonitorScreenshotRef[] = [];
  let seen: string[] = [];
  let lastRunId: string | undefined;
  let totalDurationMs = 0;

  if (usedUp) {
    status = 'error';
    lastError = `Not checked: ${usedUp}`;
  }
  const isLost = !usedUp && (monitor.unfinishedChecks ?? 0) > MAX_UNFINISHED;
  if (isLost) {
    status = 'error';
    lastError = CHECK_NOT_FINISHED;
  }

  while (!usedUp && !isLost && attempts < MAX_ATTEMPTS && !succeeded) {
    attempts++;
    notCompared = undefined;
    try {
      const attempt = await attemptCheck(monitor, now, env, store);
      const { run, hasPriorBaseline } = attempt;
      lastRunId = run.id;
      ({ screenshotRefs, seen } = attempt);
      // A check whose sandbox never started costs nothing.
      if (!usedNoSandbox(run)) isCounted = true;
      if (typeof run.duration === 'number' && Number.isFinite(run.duration) && run.duration > 0) {
        totalDurationMs += run.duration;
      }

      // First capture for a monitor with no prior baseline: keep the captured
      // screenshots as the initial baseline so subsequent ticks can diff cleanly
      // instead of deadlocking forever on NO_COMPARISON_ERROR. A page that could not
      // be captured is reported like in any other check.
      const firstCapture =
        run.status === 'failed' &&
        !hasPriorBaseline &&
        run.error === NO_COMPARISON_ERROR &&
        screenshotRefs.length > 0;

      // processRun marks failures on the run without throwing (REL-6).
      if (run.status === 'failed' && !firstCapture && !attempt.mustWait) {
        notCompared = alertsFromResults(monitor, run.results ?? []).find((a) => a.kind === 'error');
        throw new Error(notCompared?.message ?? run.error ?? 'check failed');
      }

      alerts = alertsFromResults(monitor, run.results ?? [], attempt.acceptedIn);
      const regressed = alerts.some((a) => a.kind !== 'error');
      status = regressed ? 'regression' : alerts.length > 0 ? 'error' : 'passed';
      lastError = regressed ? undefined : alerts[0]?.message;
      succeeded = true;
    } catch (err) {
      status = 'error';
      alerts = [];
      lastError = err instanceof Error ? err.message : String(err);
    }
  }

  if (!succeeded && lastError) {
    // The check failed as a whole. Its text can be the end of a log, so the step says whether it is the same problem as before.
    alerts = [notCompared ?? buildErrorAlert(monitor, isLost ? `${lastError} ${TRIED_AGAIN}` : lastError, usedUp ? lastError : (failedStep(lastError) ?? 'check failed'))];
  }

  // Persist the run history record, linking directly to the underlying `runs.id`.
  const monitorRun: MonitorRun = {
    id: crypto.randomUUID(),
    monitorId: monitor.id,
    userId: monitor.userId,
    ...(lastRunId ? { runId: lastRunId } : {}),
    status,
    regressionsCount: alerts.filter((a) => a.kind !== 'error').length,
    attempts: isLost ? MAX_UNFINISHED : attempts,
    screenshots:
      screenshotRefs.length > 0 ? promoteRefsForBaselineStorage(screenshotRefs) : undefined,
    error: lastError,
    createdAt: now.toISOString(),
    completedAt: new Date().toISOString(),
  };
  // Before the history: a page is never new again once a check can be compared with it.
  await store.rememberPages(pagesOf(monitor), seen);
  await store.addMonitorRun(monitorRun);

  // None of these may keep another from being done. What failed is recorded by the caller.
  const failures: unknown[] = [];
  const attempt = (work: Promise<unknown>) => work.catch((err: unknown) => void failures.push(err));
  await attempt(finishAndTell(env, store, monitor, status, alerts, now, fetchImpl, lastRunId));
  await attempt(dropRejectedMeanwhile(store, monitorRun));
  if (isCounted) await attempt(countCheck(store, monitor, meterTeamId, month, totalDurationMs));
  for (const err of failures.slice(1)) console.error(`[scheduler] a check of monitor ${monitor.id} was not finished`, err);
  if (failures.length > 0) throw failures[0];

  if (status === 'error' && lastError) {
    await recordDeadLetter(store, {
      kind: 'monitor',
      sourceId: monitor.id,
      userId: monitor.userId,
      error: lastError,
      attempt: monitorRun.attempts,
      context: { monitorRunId: monitorRun.id, runId: lastRunId },
    });
  }

  return { alerts, run: monitorRun };
}

/**
 * Prunes monitor-run history for a user beyond their plan's retention window.
 * Returns the number of rows removed.
 */
async function pruneForUser(env: SchedulerEnv, store: Store, userId: string, now: Date): Promise<number> {
  try {
    const user = await store.getUser(userId);
    const plan = getPlan(user?.plan);
    const cutoff = new Date(now.getTime() - plan.limits.historyRetentionDays * 86_400_000).toISOString();
    return await store.pruneMonitorRuns(userId, cutoff, hasFixedBaseline(env));
  } catch (err) {
    console.error(`[scheduler] old checks of user ${userId} were not deleted and are tried again`, err);
    return 0;
  }
}

/** Whether the monitors of this account are checked now. Not while it is being erased. */
async function canMonitor(store: Store, userId: string): Promise<boolean> {
  return !(await store.accountWritesClosed(userId)) && planMonitors((await store.getUser(userId))?.plan ?? 'free');
}

/** Runs a claimed monitor. What goes wrong is recorded, so other monitors are not affected. */
async function checkMonitor(
  env: SchedulerEnv,
  store: Store,
  monitor: Monitor,
  now: Date,
  fetchImpl: typeof fetch,
): Promise<{ alerted: boolean; failed: boolean }> {
  try {
    // The plan can have ended while it waited for its turn. The cron tick tells everybody.
    if (!(await canMonitor(store, monitor.userId))) {
      await store.releaseLease(monitor.id, monitor.leasedUntil);
      return { alerted: false, failed: false };
    }
    const { alerts, run } = await runMonitor(env, store, monitor, now, fetchImpl);
    return { alerted: alerts.length > 0, failed: run.status === 'error' };
  } catch (err) {
    try {
      await recordDeadLetter(store, {
        kind: 'monitor',
        sourceId: monitor.id,
        userId: monitor.userId,
        error: err instanceof Error ? err.message : String(err),
        attempt: 0,
        context: { phase: 'runScheduledChecks' },
      });
    } catch (dlErr) {
      console.warn('[scheduler] dead-letter write failed', dlErr);
    }
    return { alerted: false, failed: true };
  }
}

/** Runs a monitor from the queue once, unless its lease ended or it was switched off meanwhile. */
export async function runQueuedMonitor(
  env: SchedulerEnv,
  message: Extract<RunQueueMessage, { monitorId: string }>,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const store = getStore(env);
  const monitor = await store.startCheck(message.monitorId, message.leasedUntil, new Date(), CONSUMER_LEASE_TTL_MS);
  if (!monitor) return;
  const now = new Date(message.at);
  await checkMonitor(env, store, monitor, now, fetchImpl);
  await pruneForUser(env, store, monitor.userId, now);
}

/** Runs `fn` over `items` with at most `concurrency` in flight. */
async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let next = 0;
  async function worker(): Promise<void> {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      results[i] = await fn(items[i]!);
    }
  }
  const workers = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: workers }, () => worker()));
  return results;
}

/**
 * Monitors per cron tick that are stopped because their plan ended, whose incidents are closed, and whose news are told.
 * Each takes about six statements, and all that a tick does stays below 1,000, which is what D1 takes on Workers Free, see `test/tick-queries.test.ts`.
 */
const STOPPED_PER_TICK = 30;
/** No other one is begun after that time. */
const STOPPED_TIME_MS = 20_000;

/** Stops the monitors whose plan ended. They stay on, so that they go on by themselves when the plan is back. */
async function stopMonitorsWithoutPlan(store: Store, now: Date): Promise<void> {
  try {
    const withoutPlan = await store.listMonitorsWithoutPlan(plansWithMonitors(), now, STOPPED_PER_TICK);
    if (withoutPlan.length === 0) return;
    const plans = await store.listPlansOf(unique(withoutPlan.map(({ userId }) => userId)));
    for (const monitor of withoutPlan) {
      // Without an answer the account is being erased.
      const plan = plans.has(monitor.userId) ? getPlan(plans.get(monitor.userId)) : undefined;
      if (!plan || planMonitors(plan.id)) continue;
      // Who left the team lost its plan too, but that is not what to tell them, and the monitor cannot go on with a plan.
      const access = await verifyMonitorProjectAccess(store, monitor);
      if (!access.ok) {
        await store.stopMonitor(monitor.id, newStop(access.reason, now));
        continue;
      }
      const reason = `Not checked: production monitoring is not available on the ${plan.name} plan.`;
      await store.stopMonitor(monitor.id, newStop(reason, now), { staysOn: true });
    }
  } catch (err) {
    console.error('[scheduler] the monitors without a plan were not stopped and are looked at again at the next tick', err);
  }
}

/** Tells the channels of a monitor its news. What goes wrong is left to a later tick. */
async function tellOrLeave(env: SchedulerEnv, store: Store, monitorId: string, now: Date, fetchImpl: typeof fetch): Promise<void> {
  try {
    await tellNews(env, store, monitorId, now, fetchImpl);
  } catch (err) {
    console.error(`[scheduler] the channels of monitor ${monitorId} hear its news at a later tick`, err);
  }
}

/** Tells the channels that did not hear what the last check found, or that Frontguard stopped their monitor. */
async function tellAllNews(env: SchedulerEnv, store: Store, now: Date, fetchImpl: typeof fetch): Promise<void> {
  const until = Date.now() + STOPPED_TIME_MS;
  try {
    const due = await store.listMonitorsWithNews(plansWithMonitors(), now.toISOString(), STOPPED_PER_TICK);
    // A channel that does not answer holds up only its own monitor.
    await mapWithConcurrency(due, MONITOR_CONCURRENCY, async ({ id }) => {
      if (Date.now() < until) await tellOrLeave(env, store, id, now, fetchImpl);
    });
  } catch (err) {
    console.error('[scheduler] some channels were not told their news and hear it at the next tick', err);
  }
}

/** Closes what is open at PagerDuty for monitors that are not checked any more. */
async function endStoppedIncidents(store: Store, fetchImpl: typeof fetch): Promise<void> {
  const until = Date.now() + STOPPED_TIME_MS;
  try {
    for (const monitor of await store.listStoppedMonitorsWithIncidents(plansWithMonitors(), STOPPED_PER_TICK)) {
      // PagerDuty is down for the others as well, and each could wait for as long.
      if (!(await endIncidentsWhileStopped(store, monitor, fetchImpl)) || Date.now() > until) break;
    }
  } catch (err) {
    console.error('[scheduler] the incidents of stopped monitors were not closed and are tried again', err);
  }
}

/**
 * Executes one scheduler tick across all due monitors.
 */
export async function runScheduledChecks(
  env: SchedulerEnv,
  now: Date = new Date(),
  fetchImpl: typeof fetch = fetch,
): Promise<SchedulerTickResult> {
  const store = getStore(env);
  let told: Promise<void> | undefined;
  const stopAndTell = () =>
    (told ??= stopMonitorsWithoutPlan(store, now)
      .then(() => endStoppedIncidents(store, fetchImpl))
      .then(() => tellAllNews(env, store, now, fetchImpl)));
  try {
    // Next to the checks, which must not wait for it, but known which they are: they have newer news.
    return await checkDueMonitors(env, store, now, fetchImpl, stopAndTell);
  } finally {
    // Also when no check could be begun. The Worker ends with the tick.
    await stopAndTell();
  }
}

const unique = (ids: string[]): string[] => [...new Set(ids)];

/**
 * Leaves out the monitors whose last turn was no check while they still have no minutes. They get another turn as soon
 * as there are some, and until then an entry for each interval.
 */
async function withMinutes(store: Store, due: DueMonitor[], now: Date): Promise<Monitor[]> {
  const skipped = due.filter(({ wasSkipped }) => wasSkipped);
  if (skipped.length === 0) return due;
  const payers = await store.readPayers(unique(skipped.map(({ userId }) => userId)), unique(skipped.flatMap(({ projectId }) => projectId ?? [])), currentMonth(now));
  const usedUp = new Set<Monitor>();
  for (const monitor of skipped) if (await whyNoMinutes(payers, monitor.userId, monitor.projectId, now)) usedUp.add(monitor);
  return due.filter((monitor) => !usedUp.has(monitor));
}

/** Calls `onClaimed` when it is known which monitors are checked. */
async function checkDueMonitors(
  env: SchedulerEnv,
  store: Store,
  now: Date,
  fetchImpl: typeof fetch,
  onClaimed: () => void,
): Promise<SchedulerTickResult> {
  const due = await store.listDueMonitors(now);

  let alerted = 0;
  let errors = 0;
  const prunedUsers = new Set<string>();
  let pruned = 0;

  // D1 takes a limited number of statements from one tick, so none of this may be asked for each monitor.
  const plans = due.length > 0 ? await store.listPlansOf(unique(due.map(({ userId }) => userId))) : new Map<string, string>();
  const allowed = due.filter(({ userId }) => planMonitors(plans.get(userId)));
  const eligible = await withMinutes(store, allowed, now);
  const skipped = due.length - eligible.length;

  const queue = env.RUN_QUEUE;
  const waiting = sortMonitorsByDuePriority(eligible).map(({ id }) => id);
  const [most, lease] = queue ? [MONITORS_QUEUED_PER_TICK, QUEUED_MONITOR_LEASE_TTL_MS] : [MONITORS_PER_TICK, MONITOR_LEASE_TTL_MS];
  const toProcess: Monitor[] = [];
  // Another tick can have taken some of them a moment ago.
  for (let round = 0; round < CLAIM_ROUNDS && toProcess.length < most && waiting.length > 0; round++) {
    const claimed = await store.tryClaimDueMonitors(waiting.splice(0, most - toProcess.length), now, lease);
    toProcess.push(...sortMonitorsByDuePriority(claimed));
  }
  const deferred = eligible.length - toProcess.length;
  onClaimed();

  if (queue) {
    const notQueued: Monitor[] = [];
    for (const monitor of toProcess) {
      try {
        await queue.send({ monitorId: monitor.id, leasedUntil: monitor.leasedUntil!, at: now.toISOString() });
      } catch (err) {
        errors++;
        console.error(`[scheduler] monitor ${monitor.id} was not queued`, err);
        notQueued.push(monitor);
      }
    }
    if (notQueued.length > 0) await store.releaseLeases(notQueued.map(({ id }) => id), notQueued[0]!.leasedUntil);
  } else {
    const begin = Date.now();
    await mapWithConcurrency(toProcess, MONITOR_CONCURRENCY, async ({ id, leasedUntil }) => {
      // The last ones have waited for the others.
      const monitor = await store.startCheck(id, leasedUntil!, new Date(now.getTime() + Date.now() - begin), MONITOR_LEASE_TTL_MS).catch((err: unknown) => {
        errors++;
        console.error(`[scheduler] the check of monitor ${id} did not begin`, err);
        return null;
      });
      if (!monitor) return;
      const outcome = await checkMonitor(env, store, monitor, now, fetchImpl);
      if (outcome.alerted) alerted++;
      if (outcome.failed) errors++;
      // Prune each owner's history at most once per tick.
      if (!prunedUsers.has(monitor.userId)) {
        prunedUsers.add(monitor.userId);
        pruned += await pruneForUser(env, store, monitor.userId, now);
      }
    });
  }

  return {
    checked: due.length,
    processed: toProcess.length,
    deferred,
    alerted,
    errors,
    pruned,
    skipped,
  };
}
