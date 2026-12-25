/**
 * The text snapshots that are saved next to a baseline picture.
 *
 * @module storage/text-files
 */

import type { BrowserEngine, RunResult, TextSnapshotReport } from '../core/types.js';
import type { GitOrphanStorage } from './git-orphan.js';

export interface TextFile {
  route: string;
  viewport: number;
  browser: BrowserEngine;
  mode?: string;
  suffix: string;
  body: string;
}

export function textSuffix(kind: TextSnapshotReport['kind']): string {
  return kind === 'aria' ? '.aria.txt' : kind === 'json' ? '.json' : '.md';
}

type SavedState = 'new' | 'replaced' | 'match';

/** What saving these files does to the ones that are there, in the same order. Call it before they are written. */
export async function savedStates(storage: Pick<GitOrphanStorage, 'textFile'>, files: readonly TextFile[]): Promise<SavedState[]> {
  const states: SavedState[] = [];
  for (const { route, viewport, browser, suffix, mode, body } of files) {
    const before = await storage.textFile(route, viewport, browser, suffix, undefined, mode);
    states.push(before === null || before === undefined ? 'new' : before === body ? 'match' : 'replaced');
  }
  return states;
}

/** Puts on the result of an update what became of each text. */
export function noteSavedTexts(result: RunResult, files: readonly TextFile[], states: readonly SavedState[]): void {
  const idOf = (row: Omit<TextFile, 'suffix' | 'body'>, suffix: string): string =>
    JSON.stringify([row.route, row.viewport, row.browser, row.mode ?? '', suffix]);
  const byId = new Map(files.map((file, i) => [idOf(file, file.suffix), states[i]!]));
  result.textSnapshots = result.textSnapshots?.map((row) => ({ ...row, status: byId.get(idOf(row, textSuffix(row.kind))) ?? row.status }));
  const count = (state: SavedState): number => states.filter((one) => one === state).length;
  if (states.length > 0) result.savedTexts = { saved: count('new'), replaced: count('replaced'), unchanged: count('match') };
}
