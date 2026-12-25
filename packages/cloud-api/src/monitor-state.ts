/**
 * What a monitor, or an entry of its history, is called. Every page asks here, so they all say the same.
 *
 * @module monitor-state
 */

import { checkedSomething, type Monitor, type MonitorRun, type MonitorRunStatus } from './db/monitors.js';

/** What the last real checks found, newest first. */
export type Outcomes = Array<Pick<MonitorRun, 'status' | 'attempts' | 'createdAt'>>;

/** How many real checks count for the stability of a monitor. */
export const OUTCOMES_THAT_COUNT = 30;

/** `not-checked`: nothing was opened, because Frontguard stopped the monitor or its minutes were used up. */
export type EntryState = MonitorRunStatus | 'not-checked';

/** `waiting`: there was no check yet, or none since its address or its pages changed. `not-checked` is only what Frontguard stopped. */
export type MonitorState = EntryState | 'waiting';

export const stateOfEntry = (entry: Pick<MonitorRun, 'status' | 'attempts'>): EntryState => (checkedSomething(entry) ? entry.status : 'not-checked');

/**
 * The result of the last real check, unless Frontguard does not check the monitor now: then `notChecked` says why.
 * That somebody paused it changes nothing about its result.
 */
export function stateOfMonitor(monitor: Monitor, notChecked?: string, outcomes?: Outcomes): MonitorState {
  if (notChecked) return 'not-checked';
  if (!monitor.lastStatus || (monitor.changedAt && !monitor.lastRunAt)) return 'waiting';
  if (monitor.lastStatus === 'passed' || monitor.lastStatus === 'regression') return monitor.lastStatus;
  // A stop is noted as an error too, so only the history tells what the last check found.
  return outcomes ? (outcomes[0]?.status ?? 'waiting') : 'error';
}

/** When the monitor last opened its pages. `lastRunAt` is also set by a turn that opened nothing, for example without minutes. */
export function lastCheckedAt(monitor: Monitor, outcomes?: Outcomes): string | undefined {
  if (!monitor.lastRunAt) return undefined;
  // The plan can have cut the history. Only a check sets these two.
  const isOfCheck = !outcomes || monitor.lastStatus === 'passed' || monitor.lastStatus === 'regression';
  return outcomes?.[0]?.createdAt ?? (isOfCheck ? monitor.lastRunAt : undefined);
}

export const isFailing = (state: MonitorState): boolean => state === 'regression' || state === 'error';
