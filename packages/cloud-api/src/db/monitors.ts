import type { MonitorAlert } from '../alerts/index.js';
import { readableName } from '../cli/discovery/story-url.js';
import type { MonitorScreenshotRef } from '../monitor-screenshots.js';
import { namedMonitor } from '../run-identity.js';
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
  /** How many checks began since the last one that had a result, the one under way included. The Worker can end in the middle. */
  unfinishedChecks?: number;
  createdAt: string;
  /** Set by the store when the monitor is resumed, or its address, pages or project change. The next check is due at once. */
  changedAt?: string;
  /** Set by the store when the address changes. What is older shows the earlier address, so nothing is compared with it. */
  addressSince?: string;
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
  /** What the channels are to know now. None after somebody turned the monitor on or off, until the next check. */
  news?: MonitorNews;
  /** ISO timestamp until which one Worker alone tells the channels, so that none hears something twice. */
  tellingUntil?: string;
}

/**
 * What the last check found, or that Frontguard stopped the monitor. It is saved together with the result or the stop. The
 * cron tick tells the channels that could not be told at once. Newer news takes its place, so nobody hears an old state.
 */
export interface MonitorNews {
  /** Which news this is, so that a Worker that still sends the one before changes nothing about it. */
  id: string;
  /** Empty when the check found no problem. */
  alerts: MonitorAlert[];
  /** The run of the check, if it made one. */
  runId?: string;
  /** It is about `stop`, which says why, so it has no alerts of its own. */
  isAboutStop?: boolean;
  /** How often the channels were told, or were not reached. */
  tries: number;
  /** ISO timestamp from which the cron tick tells them. None once all have answered, or when it was tried too often. */
  nextTryAt?: string;
  /** Nothing is left to do but messages, and the monitor is snoozed. They are sent once that ends. */
  isHeld?: boolean;
}

/** What the channels of a monitor were told, so that each hears once of a problem and once of its end. */
export interface ToldRecord {
  /** For each Slack webhook and address, the problem it was told of and that is not over as far as it knows. */
  channels: Record<string, string>;
  /** What each of these problems is, with the difference of its pages as it was told. See `withTold`. */
  problems?: Record<string, { fingerprint: string; sizes: Record<string, number>; addressSince?: string }>;
  /** The PagerDuty incidents that have to be closed. */
  incidents: PagerDutyIncident[];
}

/** Why Frontguard stopped checking a monitor. */
export interface MonitorStop {
  reason: string;
  /** ISO timestamp. With the reason it says which stop this is, so that a later one is news again. */
  since: string;
  /** Somebody turned the monitor on again, so nobody has to hear of it any more. */
  isOver?: boolean;
}

/** A stop that nobody has heard of yet. */
export const newStop = (reason: string, now: Date): MonitorStop => ({ reason, since: now.toISOString() });

/** How long the cron tick leaves news to the Worker that saved it. */
const NEWS_HEAD_START_MS = 60_000;

/** `after` milliseconds from now. Queued checks carry the time of their tick, which can be long ago. */
export const laterThan = (now: Date, after: number): string => new Date(Math.max(now.getTime(), Date.now()) + after).toISOString();

/** What makes news of something that no channel was told of yet. */
export const newNews = (now: Date): Pick<MonitorNews, 'id' | 'tries' | 'nextTryAt'> => ({
  id: crypto.randomUUID(),
  tries: 0,
  nextTryAt: laterThan(now, NEWS_HEAD_START_MS),
});

/** What a check that ended `now` found. */
export const newsOfCheck = (alerts: MonitorAlert[], now: Date, runId?: string): MonitorNews => ({ ...newNews(now), alerts, ...(runId ? { runId } : {}) });

export const newsOfStop = ({ since }: MonitorStop): MonitorNews => ({ ...newsOfCheck([], new Date(since)), isAboutStop: true });

/** What a change by its owner does to the checks and alerts of a monitor. */
export interface ChangeOfMonitor {
  /** What changes in the monitor besides what the owner asked for. */
  also: Partial<Monitor>;
  /**
   * - `paused`: a stop is forgotten, and nobody has to hear anything any more.
   * - `resumed`: as well, but a stop stays on record until a check has ended.
   * - `unknown`: what the last check found is not true of the monitor any more.
   * - `channels`: the news is told again to those that did not hear it, because a channel is new or was put right.
   */
  alerts?: 'paused' | 'resumed' | 'unknown' | 'channels';
}

/** With and without a last slash it is the same site. */
const sameAddress = (a: string, b: string): boolean => a === b || (URL.canParse(a) && URL.canParse(b) && new URL(a).href === new URL(b).href);

const samePages = (a: Monitor, b: Monitor): boolean => {
  const listed = ({ routes, viewports }: Monitor) => JSON.stringify([routes.map(readableName).sort(), [...viewports].sort()]);
  return listed(a) === listed(b);
};

/**
 * Compares two versions of a stored monitor. A check that is under way loses its lease when it would report something that
 * is not true any more. After a resume, and when other things are to be checked, a check is due at once. Those have no
 * result until then.
 * An address that differs only in a secret is the same one, so its pictures and pages still count.
 */
export function changeOfMonitor(from: Monitor, to: Monitor, now = Date.now()): ChangeOfMonitor {
  const [was, is] = [namedMonitor(from), namedMonitor(to)];
  // Later than any check that began before it.
  const at = new Date(Math.max(now, Date.parse(from.changedAt ?? '') || 0) + 1).toISOString();
  const isToggled = from.enabled !== to.enabled;
  const isChanged = !sameAddress(from.url, to.url) || from.projectId !== to.projectId || !samePages(from, to);
  const also: Partial<Monitor> = {
    ...(isToggled || isChanged ? { leasedUntil: undefined } : {}),
    ...(isChanged ? { lastRunAt: undefined, lastStatus: undefined } : {}),
    // Also when it goes on: nobody knows how the page looks by now, and a pause closed its incident.
    ...(isChanged || (isToggled && to.enabled) ? { changedAt: at } : {}),
    ...(!sameAddress(was.url, is.url) ? { addressSince: at } : {}),
  };
  if (isToggled) return { also, alerts: to.enabled ? 'resumed' : 'paused' };
  if (isChanged) return { also, alerts: 'unknown' };
  return { also, ...(JSON.stringify(from.alerts) !== JSON.stringify(to.alerts) ? { alerts: 'channels' } : {}) };
}

/** Whether a check from that moment shows the address that the monitor has now. */
export const isOfThisAddress = ({ addressSince = '' }: Monitor, { createdAt }: { createdAt: string }): boolean => createdAt >= addressSince;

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

/** Pages as `pageOf` names them, by monitor id. */
export type PagesOfMonitors = ReadonlyMap<string, readonly string[]>;

/** Storage operations for monitors (implemented by both stores). */
export interface MonitorStore {
  createMonitor(m: Monitor): Promise<void>;
  getMonitor(id: string): Promise<Monitor | null>;
  getMonitors(ids: string[]): Promise<Monitor[]>;
  listMonitors(userId: string): Promise<Monitor[]>;
  /** What its owner changes. What follows from that for its checks and alerts, see {@link changeOfMonitor}, changes with it or not at all. */
  updateMonitor(id: string, patch: Partial<Monitor>): Promise<void>;
  /** Gives back the lease of a check that is not done, if it still has the lease. */
  releaseLease(id: string, lease: string | undefined): Promise<void>;
  /** The same for many monitors that were claimed at once. */
  releaseLeases(ids: string[], lease: string | undefined): Promise<void>;
  /**
   * The only way in which Frontguard itself stops a monitor that is on. Together or not at all: it is turned off and
   * taken out of its project, its history says why, and its channels hear it from the cron tick. A check under way loses
   * its lease, and with it the right to say anything. With `staysOn` the monitor is not turned off, because the
   * scheduler skips it until the plan of its owner is back; once it is stopped, nothing more happens. One that is paused is
   * only taken out of its project. False when nothing was stopped.
   */
  stopMonitor(id: string, stop: MonitorStop, opts?: { staysOn?: boolean }): Promise<boolean>;
  /** Turns many off at once, all or none. */
  stopMonitors(ids: string[], stop: MonitorStop): Promise<void>;
  /**
   * Together or not at all, and only if the check still has its lease: notes its result, saves what the channels have to
   * hear, ends an earlier stop and releases the lease. Whatever stops, pauses, resumes or changes a monitor takes the lease,
   * so false says that the result does not count any more.
   */
  finishCheck(id: string, lease: string | undefined, result: { lastRunAt: string; lastStatus: MonitorRunStatus }, news: MonitorNews): Promise<boolean>;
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
   * Returns enabled monitors that are due to run — i.e. `lastRunAt` is null, before `changedAt` or
   * older than `intervalMinutes` relative to `now` — and those with a stop, which only a check ends, or whose last
   * turn was no check. Not those that a check has a lease for. The scheduler leaves out those whose plan or minutes
   * are not back yet.
   */
  listDueMonitors(now: Date): Promise<DueMonitor[]>;
  /**
   * Atomically claims a due monitor for execution (CONC-3). Returns the monitor
   * when the lease was acquired; null when another tick holds a valid lease or
   * the monitor is not due.
   */
  tryClaimDueMonitor(id: string, now: Date, leaseTtlMs: number): Promise<Monitor | null>;
  /** The same for many at once, in any order. Answers with those that it got. */
  tryClaimDueMonitors(ids: string[], now: Date, leaseTtlMs: number): Promise<Monitor[]>;

  /**
   * Begins the check of a claimed monitor with a new lease, and counts it as unfinished until it has a result. Null when
   * its lease ended, somebody else has it or the monitor was switched off meanwhile.
   */
  startCheck(id: string, lease: string, now: Date, leaseTtlMs: number): Promise<Monitor | null>;

  // Monitor run history (Task 6.1) ------------------------------------------
  /** Records a completed monitor execution. */
  addMonitorRun(run: MonitorRun): Promise<void>;
  /** Lists recent runs for a monitor, newest first. With `before`, only those that began earlier. */
  listMonitorRuns(monitorId: string, limit?: number, before?: string): Promise<MonitorRun[]>;
  /**
   * Deletes monitor runs older than `cutoff` (ISO string), scoped to a single
   * user. Used to enforce per-plan history retention without touching other
   * tenants' history. What the next check is compared with stays: approved runs, and
   * the `passed` ones of {@link listMonitorBaselines} with the same `fixed`. Returns the number of rows removed.
   */
  pruneMonitorRuns(userId: string, cutoff: string, fixed: boolean): Promise<number>;

  /** Status, attempts and time of the last `perMonitor` runs of each of the user's monitors that checked something, by monitor id. */
  listRecentOutcomes(
    userId: string,
    perMonitor: number,
  ): Promise<Map<string, Array<Pick<MonitorRun, 'status' | 'attempts' | 'createdAt'>>>>;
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
  /** Monitors with checks that can have been compared with a run: those of its project, those with a page that waits for a yes since it, and the one whose check it is (`isCheck`, if that has pictures). */
  listMonitorsOfRun(runId: string): Promise<Array<{ id: string; isCheck: boolean }>>;
  /**
   * The checks of these monitors since `since` (ISO string) that have screenshots, one monitor after the other,
   * oldest first and after `after`, and whether their run is approved.
   */
  listPicturedChecks(
    monitorIds: string[],
    since: string,
    after: Pick<MonitorRun, 'monitorId' | 'createdAt' | 'id'> | undefined,
    limit: number,
  ): Promise<Array<{ check: MonitorRun; approved: boolean }>>;
  /**
   * Changes pictures of checks, by check id. One whose answer is another one by now stays as it is, and
   * a check that has lost its pictures stays without. Older checks list only keys; they need all pictures.
   */
  setCheckScreenshots(changes: Map<string, PictureChange[]>): Promise<void>;
  /**
   * From `since` (ISO string) on, checks of these pages need a yes, because of a no to this run. They are listed by monitor id.
   * Nothing happens when a monitor is gone.
   */
  awaitYes(pages: PagesOfMonitors, since: string, runId: string): Promise<void>;
  /** Ends that for these pages, or only where it began no later than `until`. */
  stopAwaitingYes(pages: PagesOfMonitors, until?: string): Promise<void>;
  /** Takes back the no to this run. One to another run stays. */
  stopAwaitingYesTo(runId: string, pages: PagesOfMonitors): Promise<void>;
  /** The pages of a monitor whose checks need a yes. */
  listPagesAwaitingYes(monitorId: string): Promise<Set<string>>;
  /** The same for all monitors of a person, by monitor id. One without such pages is not in it. */
  listAllPagesAwaitingYes(userId: string): Promise<Map<string, Set<string>>>;

  // Alert state (dedup + snooze, Task 6.2) ----------------------------------
  /** Returns the alert state for a monitor (or null if none recorded). */
  getAlertState(monitorId: string): Promise<MonitorAlertState | null>;
  /** The same for many, by monitor id. */
  getAlertStates(monitorIds: string[]): Promise<Map<string, MonitorAlertState>>;
  /** Changes the fields that `state` has. A check and a snooze can come at the same moment, and neither may undo the other. */
  setAlertState(state: MonitorAlertState): Promise<void>;
  /**
   * Lets one Worker alone tell the channels of a monitor until `until`, and returns what there is to tell. Null while
   * another one does it (`now` is an ISO string), or when there is nothing on record.
   */
  startTelling(monitorId: string, now: string, until: string): Promise<MonitorAlertState | null>;
  /** As `setAlertState`, but only for a state that is there, and `news` only if it is still the same one. False when the monitor is gone. */
  saveTold(state: MonitorAlertState): Promise<boolean>;
  /**
   * Monitors that are not checked, because they are paused or their owner has none of `plans`, and that have
   * an incident open at PagerDuty that is not about a stop, or about one that somebody has ended. One whose channels still have to hear of the stop is left
   * out, because that takes the place of the incident.
   */
  listStoppedMonitorsWithIncidents(plans: string[], limit: number): Promise<Monitor[]>;
  /**
   * Monitors whose channels are due to hear something at `now` (ISO string), the longest due first: of a stop when they
   * are not checked, as above, and else of what the last check found, unless a newer check is under way, or only messages
   * are left and they are snoozed.
   */
  listMonitorsWithNews(plans: string[], now: string, limit: number): Promise<Monitor[]>;
  /**
   * Monitors that are on, whose owner has none of `plans` any more, and that are not stopped yet. Only those whose
   * next check (last check, change or resume, plus interval) was due at most two days before `now`: about an older one nobody has to hear.
   */
  listMonitorsWithoutPlan(plans: string[], now: Date, limit: number): Promise<Monitor[]>;
}

/** Whether anybody hears when something is wrong with a monitor. */
export const hasChannel = ({ alerts }: Pick<Monitor, 'alerts'>): boolean =>
  !!(alerts?.slack || alerts?.email?.length || alerts?.pagerduty);

/** Without an attempt nothing was looked at: the monitor was stopped, or its minutes were used up. */
export const checkedSomething = ({ attempts }: Pick<MonitorRun, 'attempts'>): boolean => attempts > 0;

/** A monitor whose turn it is. */
export interface DueMonitor extends Monitor {
  /** Its interval is not over, but its last turn was no check, see {@link checkedSomething}. */
  wasSkipped?: true;
}

/** Cron ticks do not start to the second, so a check may come this much early. */
export const MONITOR_DUE_TOLERANCE_MS = 60_000;

/** Returns true if a monitor is due to run at `now`. */
export function isMonitorDue(monitor: Monitor, now: Date): boolean {
  if (!monitor.enabled) return false;
  if (!monitor.lastRunAt || monitor.lastRunAt < (monitor.changedAt ?? '')) return true;
  const last = new Date(monitor.lastRunAt).getTime();
  return now.getTime() - last >= monitor.intervalMinutes * 60_000 - MONITOR_DUE_TOLERANCE_MS;
}
