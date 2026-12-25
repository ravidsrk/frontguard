/**
 * Remembers the pages of runs, see `db/known-pages`.
 *
 * @module known-pages
 */

import type { PageHistory } from './db/known-pages.js';
import { isOfThisAddress, type Monitor } from './db/monitors.js';
import type { ScreenshotRecord, Store } from './db/store.js';
import { shotKey } from './expected-pages.js';
import { pagePath, runIdentity } from './run-identity.js';
import type { Run } from './types.js';

/** Where the baselines of a run come from, and so its pages. Nothing for an address that names no site. */
export async function historyOfRun(store: Store, run: Run, userId: string): Promise<PageHistory | undefined> {
  const site = runIdentity(run);
  if (!site) return undefined;
  return run.projectId && (await store.getProjectById(run.projectId)) ? { projectId: run.projectId } : { userId, site };
}

/** The pages of a monitor. It begins anew with another address. */
export const pagesOf = ({ id, addressSince }: Monitor): PageHistory => ({ monitorId: id, addressSince });

/** Remembers the pages that a person answered about. A check belongs to its monitor, and to the project of that. */
export async function rememberShots(store: Store, run: Run, shots: readonly ScreenshotRecord[]): Promise<void> {
  if (shots.length === 0) return;
  const [monitorId, userId] = [await store.getRunMonitor(run.id), await store.getRunOwner(run.id)];
  const monitor = monitorId ? await store.getMonitor(monitorId) : null;
  const history = userId ? await historyOfRun(store, run, userId) : undefined;
  const pages = [...new Set(shots.map((shot) => shotKey({ ...shot, route: pagePath(run, shot.route) })))];
  if (monitor && isOfThisAddress(monitor, run)) await store.rememberPages(pagesOf(monitor), [...new Set(shots.map(shotKey))]);
  if (history && (!monitorId || 'projectId' in history)) await store.rememberPages(history, pages);
}
