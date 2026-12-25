/**
 * Which pages a run or a monitor takes pictures of.
 *
 * @module page-selection
 */

import { SafeRenderTargetError } from './security/render-target.js';
import { fileNameOf, sanitizeRoutePath } from './storage/screenshots.js';

/** The values without repeats. The CLI refuses a page that is listed twice. */
export const distinct = <T>(values: readonly T[]): T[] => [...new Set(values)];

/** The longest name a folder can have, and a baseline is in a folder named after its path. */
const MAX_PATH_PART = 255;

/** Refuses paths that a monitor could not compare with their baselines. */
export function assertComparable(paths: readonly string[]): void {
  assertSeparateBaselines(paths);
  const long = paths.find((path) => fileNameOf(path).split('/').some((part) => part.length > MAX_PATH_PART));
  if (long === undefined) return;
  throw new SafeRenderTargetError(
    'invalid_url',
    `This path is too long to compare: ${long.slice(0, 60)}… Between two slashes, and in a query, it can have up to ${MAX_PATH_PART} characters.`,
  );
}

/** Refuses two paths that the CLI would save as one baseline, such as `/v1.2` and `/v1_2`. */
export function assertSeparateBaselines(paths: readonly string[]): void {
  const byFile = new Map<string, string>();
  for (const path of paths) {
    const file = sanitizeRoutePath(path);
    const other = byFile.get(file);
    if (other !== undefined && other !== path) {
      throw new SafeRenderTargetError(
        'invalid_url',
        `The paths ${other} and ${path} would use the same baseline. Leave one out.`,
      );
    }
    byFile.set(file, path);
  }
}
