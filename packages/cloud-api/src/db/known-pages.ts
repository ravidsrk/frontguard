/**
 * Which pages were compared, saved or answered about before. Whether a page is new depends on this alone.
 *
 * Baselines come and go: one is taken back, its run or its owner is deleted, its image gets lost. The page is known all
 * the same. Without a usable baseline it waits for a yes, and is never taken for new. Only deleting the
 * project, the monitor or the account forgets its pages.
 *
 * @module db/known-pages
 */

/** Whose pages: those of a registered project, of a monitor at the address it has had since then, or of a site or repository of one user. */
export type PageHistory = { projectId: string } | { monitorId: string; addressSince?: string } | { userId: string; site: string };

/** The one name of a history. */
export const historyKey = (history: PageHistory): string =>
  'projectId' in history ? history.projectId : 'monitorId' in history ? [history.monitorId, history.addressSince].filter(Boolean).join(' ') : `${history.userId} ${history.site}`;

/** Storage of known pages (implemented by both stores). Pages are named by `shotKey`. */
export interface KnownPageStore {
  /** Nothing happens when the project, monitor or user is gone. */
  rememberPages(history: PageHistory, pages: string[]): Promise<void>;
  listKnownPages(histories: PageHistory[]): Promise<Set<string>>;
}
