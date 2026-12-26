/**
 * Finds room that was added to a page or taken away, which moved everything below it.
 * A pixel comparison sees all of that as changed. A person needs to know it only moved.
 *
 * @module report/shift
 */

import { PNG } from 'pngjs';
import { assertSafePngBounds } from '../diff/png-safe.js';

export interface Shift {
  /** Where the two pages stop being the same, in pixels from the top. */
  at: number;
  /** How far the rest moved. Below zero means up. */
  by: number;
}

/** Larger pages are not worth the wait: this only explains a result, it never makes one. */
const MAX_PIXELS = 30_000_000;
/** Part of the rows under the change that has to turn up again, moved by the same distance. */
const MIN_MATCH = 0.6;

function rowsOf(buffer: Buffer): { width: number; rows: string[] } | null {
  const { width, height } = assertSafePngBounds(buffer);
  if (width * height > MAX_PIXELS) return null;
  const { data } = PNG.sync.read(buffer);
  const stride = width * 4;
  return { width, rows: Array.from({ length: height }, (_, y) => data.toString('latin1', y * stride, (y + 1) * stride)) };
}

/** Rows that appear once. Empty space repeats, so it says nothing about where it came from. */
function uniqueRows(rows: readonly string[], from: number): Map<string, number> {
  const at = new Map<string, number>();
  rows.forEach((row, y) => {
    if (y >= from) at.set(row, at.has(row) ? -1 : y);
  });
  for (const [row, y] of at) if (y < 0) at.delete(row);
  return at;
}

const found = new WeakMap<Buffer, { baseline: Buffer; shift: Shift | null }>();

/** Reading two large pictures takes a second or more, so the answer is kept with the picture. */
export function findShift(baseline: Buffer | undefined, current: Buffer | undefined): Shift | null {
  if (!baseline?.length || !current?.length) return null;
  const known = found.get(current);
  if (known?.baseline === baseline) return known.shift;
  const shift = lookForShift(baseline, current);
  found.set(current, { baseline, shift });
  return shift;
}

function lookForShift(baseline: Buffer, current: Buffer): Shift | null {
  try {
    const before = rowsOf(baseline);
    const after = rowsOf(current);
    if (!before || !after || before.width !== after.width) return null;

    let at = 0;
    while (at < before.rows.length && before.rows[at] === after.rows[at]) at += 1;

    const old = uniqueRows(before.rows, at);
    const votes = new Map<number, number>();
    for (const [row, y] of uniqueRows(after.rows, at)) {
      const from = old.get(row);
      if (from !== undefined) votes.set(y - from, (votes.get(y - from) ?? 0) + 1);
    }
    const [by, count] = [...votes].sort((a, b) => b[1] - a[1])[0] ?? [0, 0];
    return by !== 0 && old.size >= 8 && count >= old.size * MIN_MATCH ? { at, by } : null;
  } catch {
    return null;
  }
}
