import type { MonitorScreenshotRef } from '../monitor-screenshots.js';
import type { Opens, StoredRun } from '../types.js';

/**
 * Monitor records and the monitor-store mixin (Task 6.1).
 *
 * A "monitor" is a saved configuration that runs visual checks against live
 * production URLs on a schedule (driven by a Workers Cron trigger). The cron
 * handler queries due monitors, runs them, and fires alerts on regressions.
 *
 * @module db/monitors
 */

/** Alert channel configuration for a monitor. */
export interface MonitorAlerts {
  /** Slack (or generic) incoming-webhook URL. */
  slack?: string;
  /** Email recipients. */
  email?: string[];
  /** PagerDuty Events API v2 routing (integration) key. */
  pagerduty?: string;
}

/** A saved monitor. The store takes `url` and `routes` as they were typed, and gives them back without secrets. */
export interface Monitor {
  id: string;
  userId: string;
  /** When set, approved project baselines take priority over the monitor's own runs. */
  projectId?: string;
  name: string;
  url: string;
  routes: string[];
  /** Set by the store when `url` or `routes` leave out a secret. */
  opens?: Opens;
  viewports: number[];
  intervalMinutes: number;
  /** Changed-pixel ratio from 0 to 1 that triggers an alert. */
  alertThreshold: number;
  alerts?: MonitorAlerts;
  enabled: boolean;
  lastRunAt?: string;
  lastStatus?: string;
  /** ISO timestamp until which this monitor is leased for execution (CONC-3). */
  leasedUntil?: string;
  createdAt: string;
}

/**
 * Alias for the saved monitor configuration. A "config" is the persisted
 * definition of what/when to check; a {@link MonitorRun} is one execution of it.
 */
export type MonitorConfig = Monitor;

/** The outcome status of a single monitor execution. */
export type MonitorRunStatus = 'passed' | 'regression' | 'error';

export type { MonitorScreenshotRef } from '../monitor-screenshots.js';

/**
 * A single execution of a monitor. Persisted to `monitor_runs` so history is
 * retained per monitor (not just the latest status on the monitor row).
 */
export interface MonitorRun {
  id: string;
  monitorId: string;
  userId: string;
  /** Underlying `runs.id` for screenshot comparison links (`/dashboard/runs/:runId`). None once it was deleted. */
  runId?: string;
  status: MonitorRunStatus;
  regressionsCount: number;
  /** How many attempts were made (1 = first try, 2 = one retry). */
  attempts: number;
  /**
   * Screenshots captured during the run. Each entry stores the original route
   * alongside the R2 key so nested paths round-trip (REL-2). Legacy rows may
   * still hold a bare `string[]` of R2 keys until rewritten.
   */
  screenshots?: MonitorScreenshotRef[] | string[];
  error?: string;
  createdAt: string;
  completedAt?: string;
}

/**
 * Per-monitor alert state used for deduplication and snoozing (Task 6.2).
 */
export interface MonitorAlertState {
  monitorId: string;
  /** Fingerprint of the last alerted regression set (for dedup). */
  lastFingerprint?: string;
  lastAlertAt?: string;
  /** ISO timestamp until which alerts are suppressed. */
  snoozedUntil?: string;
  /** None before it was recorded for each channel. */
  told?: ToldRecord;
  /** Set from the moment Frontguard stopped the monitor until its owner pauses it, or a check that began afterwards ends. */
  stop?: MonitorStop;
}

/** What the channels of a monitor were told, so that each hears once of a problem and once of its end. */
export interface ToldRecord {
  /** For each Slack webhook and address, the problem it was told of and that is not over as far as it knows. */
  channels: Record<string, string>;
  /** The PagerDuty incidents that have to be closed. */
  incidents: PagerDutyIncident[];
}

/** Why Frontguard stopped checking a monitor. No check tells its channels, so the cron tick does. */
export interface MonitorStop {
  reason: string;
  /** ISO timestamp. With the reason it says which stop this is, so that a later one is news again. */
  since: string;
  /** How often the channels were told, or were not reached. */
  tries: number;
  /** ISO timestamp from which the cron tick tells them. None once all have answered, or when it was tried too often. */
  nextTryAt?: string;
  /** Somebody turned the monitor on again, so nobody has to hear of it any more. */
  isOver?: boolean;
}

/**
 * How long the cron tick waits before it tells the channels. A check that was just about to tell them something else has
 * done so by then.
 */
const STOP_HEAD_START_MS = 60_000;

/** A stop that nobody has heard of yet. */
export const newStop = (reason: string, now: Date): MonitorStop => ({
  reason,
  since: now.toISOString(),
  tries: 0,
  // Queued checks carry the time of their tick, which can be long ago.
  nextTryAt: new Date(Math.max(now.getTime(), Date.now()) + STOP_HEAD_START_MS).toISOString(),
});

export interface PagerDutyIncident {
  routingKey: string;
  key: string;
  /** It was opened or closed without an answer, so it is opened again when its problem is still there. */
  isUnsure?: boolean;
  /** It says that Frontguard stopped the monitor, so it stays until the monitor goes on, or somebody pauses or deletes it. */
  isAboutStop?: boolean;
}

/** A picture as it was read, and as it should be. */
export interface PictureChange {
  from: MonitorScreenshotRef;
  to: MonitorScreenshotRef;
}

/** Storage operations for monitors (implemented by both stores). */
export interface MonitorStore {
  createMonitor(m: Monitor): Promise<void>;
  getMonitor(id: string): Promise<Monitor | null>;
  listMonitors(userId: string): Promise<Monitor[]>;
  updateMonitor(id: string, patch: Partial<Monitor>): Promise<void>;
  /**
   * The only way in which Frontguard itself stops a monitor that is on. Together or not at all: it is turned off and
   * taken out of its project, its history says why, and its channels hear it from the cron tick. A check under way loses
   * its lease, and with it the right to say anything. With `staysOn` the monitor is not turned off, because the
   * scheduler skips it until the plan of its owner is back; once it is stopped, nothing more happens. One that is paused is only taken out of its project. False when nothing was stopped.
   */
  stopMonitor(id: string, stop: MonitorStop, opts?: { staysOn?: boolean }): Promise<boolean>;
  /** Ends the stop of that moment, if it is still the latest one. */
  endStop(id: string, since: string): Promise<void>;
  /** Notes the result of a check and releases its lease, if it still has the lease. */
  finishCheck(id: string, lease: string | undefined, result: { lastRunAt: string; lastStatus: MonitorRunStatus }): Promise<void>;
  deleteMonitor(id: string, userId: string): Promise<boolean>;
  /**
   * Finished runs that nothing leads to any more: their monitor was deleted, or its history
   * no longer has them and they are older than `before` (ISO string). A run that is still
   * recorded a moment after it finished is younger than that.
   */
  listLeftoverMonitorRuns(limit: number, before: string): Promise<StoredRun[]>;
  /** Keeps a run although its monitor is gone. */
  detachRunFromMonitor(runId: string): Promise<void>;
  /**
   * Returns enabled monitors that are due to run — i.e. `lastRunAt` is null or
   * older than `intervalMinutes` relative to `now` — and those with a stop, which only a check ends.
   */
  listDueMonitors(now: Date): Promise<Monitor[]>;
  /**
   * Atomically claims a due monitor for execution (CONC-3). Returns the monitor
   * when the lease was acquired; null when another tick holds a valid lease or
   * the monitor is not due.
   */
  tryClaimDueMonitor(id: string, now: Date, leaseTtlMs: number): Promise<Monitor | null>;

  /**
   * Atomically replaces the lease of a queued monitor when its turn comes. Null when the lease
   * is not `lease` any more: it ended, or another delivery of the same message was first.
   */
  startQueuedMonitor(id: string, lease: string, now: Date, leaseTtlMs: number): Promise<Monitor | null>;

  // Monitor run history (Task 6.1) ------------------------------------------
  /** Records a completed monitor execution. */
  addMonitorRun(run: MonitorRun): Promise<void>;
  /** Lists recent runs for a monitor, newest first. */
  listMonitorRuns(monitorId: string, limit?: number): Promise<MonitorRun[]>;
  /**
   * Deletes monitor runs older than `cutoff` (ISO string), scoped to a single
   * user. Used to enforce per-plan history retention without touching other
   * tenants' history. What the next check is compared with stays: approved runs, and
   * the `passed` ones of {@link listMonitorBaselines} with the same `fixed`. Returns the number of rows removed.
   */
  pruneMonitorRuns(userId: string, cutoff: string, fixed: boolean): Promise<number>;

  /** Status and attempts of the last `perMonitor` runs of each of the user's monitors that checked something, by monitor id. */
  listRecentOutcomes(
    userId: string,
    perMonitor: number,
  ): Promise<Map<string, Array<Pick<MonitorRun, 'status' | 'attempts'>>>>;
  /**
   * The runs a new check can be compared with, best first and with screenshots.
   *
   * - `approved`: those a reviewer approved.
   * - `passed`: for each page, the last run that passed with a picture of it. A run has
   *   pictures only of pages that differ, so one run is not enough. A page without any uses
   *   a run in which other pages could not be compared. Never one that found a regression,
   *   or the broken page would be what the next check expects, and never one with a
   *   `rejected` picture of the page. With `fixed` it is the oldest of all these runs instead,
   *   so that small changes add up until a person approves one.
   *
   * They are looked up on their own, because a long outage fills the history with errors.
   */
  listMonitorBaselines(monitorId: string, fixed: boolean): Promise<{ approved: MonitorRun[]; passed: MonitorRun[] }>;
  /** Monitors with checks that can have been compared with a run: its own and those of its project. */
  listMonitorsOfRun(runId: string): Promise<string[]>;
  /**
   * The checks of a monitor since `since` (ISO string) that have screenshots,
   * oldest first and after `after`, and whether their run is approved.
   */
  listPicturedChecks(
    monitorId: string,
    since: string,
    after: { createdAt: string; id: string } | undefined,
    limit: number,
  ): Promise<Array<{ check: MonitorRun; approved: boolean }>>;
  /**
   * Changes pictures of checks, by check id. One whose answer is another one by now stays as it is, and
   * a check that has lost its pictures stays without. Older checks list only keys; they need all pictures.
   */
  setCheckScreenshots(changes: Map<string, PictureChange[]>): Promise<void>;
  /** From `since` (ISO string) on, checks of these pages of a monitor need a yes. Nothing happens when the monitor is gone. */
  awaitYes(monitorId: string, pages: string[], since: string): Promise<void>;
  /** Ends that for these pages, or only where it began no later than `until`. */
  stopAwaitingYes(monitorId: string, pages: string[], until?: string): Promise<void>;
  /** The pages of a monitor whose checks need a yes. */
  listPagesAwaitingYes(monitorId: string): Promise<Set<string>>;

  // Alert state (dedup + snooze, Task 6.2) ----------------------------------
  /** Returns the alert state for a monitor (or null if none recorded). */
  getAlertState(monitorId: string): Promise<MonitorAlertState | null>;
  /** Changes the fields that `state` has. A check and a snooze can come at the same moment, and neither may undo the other. */
  setAlertState(state: MonitorAlertState): Promise<void>;
  /**
   * Monitors that are not checked, because they are paused or their owner has none of `plans`, and that have
   * an incident open at PagerDuty that is not about that. One whose channels still have to hear of the stop is left
   * out, because that takes the place of the incident.
   */
  listStoppedMonitorsWithIncidents(plans: string[], limit: number): Promise<Monitor[]>;
  /** Monitors that are not checked, as above, and whose channels are due to hear of it at `now` (ISO string), the longest due first. */
  listMonitorsWithStopAlertDue(plans: string[], now: string, limit: number): Promise<Monitor[]>;
  /**
   * Monitors that are on, whose owner has none of `plans` any more, and that are not stopped yet. Only those whose
   * next check (last check plus interval) was due at most two days before `now`: about an older one nobody has to hear.
   */
  listMonitorsWithoutPlan(plans: string[], now: Date, limit: number): Promise<Monitor[]>;
}

/** Whether anybody hears when something is wrong with a monitor. */
export const hasChannel = ({ alerts }: Pick<Monitor, 'alerts'>): boolean =>
  !!(alerts?.slack || alerts?.email?.length || alerts?.pagerduty);

/** Without an attempt nothing was looked at: the monitor was stopped, or its minutes were used up. */
export const checkedSomething = ({ attempts }: Pick<MonitorRun, 'attempts'>): boolean => attempts > 0;

/** Cron ticks do not start to the second, so a check may come this much early. */
export const MONITOR_DUE_TOLERANCE_MS = 60_000;

/** Returns true if a monitor is due to run at `now`. */
export function isMonitorDue(monitor: Monitor, now: Date): boolean {
  if (!monitor.enabled) return false;
  if (!monitor.lastRunAt) return true;
  const last = new Date(monitor.lastRunAt).getTime();
  return now.getTime() - last >= monitor.intervalMinutes * 60_000 - MONITOR_DUE_TOLERANCE_MS;
}
