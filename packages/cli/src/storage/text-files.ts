/**
 * The text snapshots that are saved next to a baseline picture.
 *
 * @module storage/text-files
 */

import type { BrowserEngine, RunResult, TextSnapshotReport } from '../core/types.js';
import { logger } from '../utils/logger.js';
import type { GitOrphanStorage } from './git-orphan.js';

export interface TextFile {
  route: string;
  viewport: number;
  browser: BrowserEngine;
  mode?: string;
  suffix: string;
  body: string;
  /** The selector that this page has no element for. Then an empty text replaces a saved one, and without a saved one there is nothing to save. */
  missing?: string;
}

export function textSuffix(kind: TextSnapshotReport['kind']): string {
  return kind === 'aria' ? '.aria.txt' : kind === 'json' ? '.json' : '.md';
}

export type SavedState = 'new' | 'replaced' | 'match' | 'none';

/** What saving these files does to the ones that are there, in the same order. Call it before they are written. */
export async function savedStates(storage: Pick<GitOrphanStorage, 'textFile'>, files: readonly TextFile[]): Promise<SavedState[]> {
  const states: SavedState[] = [];
  for (const { route, viewport, browser, suffix, mode, body, missing } of files) {
    const before = await storage.textFile(route, viewport, browser, suffix, undefined, mode);
    states.push(before === null || before === undefined ? (missing ? 'none' : 'new') : before === body ? 'match' : 'replaced');
  }
  return states;
}

/** Names a selector that is on no page, and the pages that a save leaves without a text. Call it with the texts of every page. */
export function warnMissing(files: readonly TextFile[], states: readonly (SavedState | 'mismatch')[], { isPartial, isSaving }: { isPartial: boolean; isSaving: boolean }): void {
  for (const missing of new Set(files.flatMap((file) => file.missing ?? []))) {
    const { suffix } = files.find((file) => file.missing === missing)!;
    const rows = files.flatMap((file, i) => (file.suffix === suffix ? [{ ...file, hasNone: states[i] === 'none' }] : []));
    if (!isPartial && rows.every((row) => row.hasNone)) {
      logger.warn(`No page has an element for the text snapshot selector ${missing}. Look for a typing mistake in it.`);
    } else if (isSaving && rows.some((row) => row.hasNone)) {
      // A text that comes late looks the same as none, so a person has to see this.
      const names = [...new Set(rows.filter((row) => row.hasNone).map((row) => row.route))].map((page) => {
        const widths = (hasNone: boolean): number[] => [...new Set(rows.filter((row) => row.route === page && row.hasNone === hasNone).map((row) => row.viewport))];
        return widths(false).length > 0 ? `${page} at ${widths(true).join(' and ')} px` : page;
      });
      const more = names.length > 5 ? ` and ${names.length - 5} more` : '';
      logger.warn(`No text of ${missing} is saved for ${names.slice(0, 5).join(', ')}${more}, because there was no such element after 2 seconds.`);
    }
  }
}

/** Puts on the result of an update what became of each text. */
export function noteSavedTexts(result: RunResult, files: readonly TextFile[], states: readonly SavedState[]): void {
  const idOf = (row: Omit<TextFile, 'suffix' | 'body' | 'missing'>, suffix: string): string =>
    JSON.stringify([row.route, row.viewport, row.browser, row.mode ?? '', suffix]);
  const byId = new Map(files.map((file, i) => [idOf(file, file.suffix), states[i] ?? (file.missing ? 'none' : undefined)]));
  result.textSnapshots = result.textSnapshots?.flatMap((row) => {
    const state = byId.get(idOf(row, textSuffix(row.kind)));
    return state === 'none' ? [] : [{ ...row, status: state ?? row.status }];
  });
  const count = (state: SavedState): number => states.filter((one) => one === state).length;
  if (states.length > count('none')) result.savedTexts = { saved: count('new'), replaced: count('replaced'), unchanged: count('match') };
}
