/**
 * Which pages a run or a monitor takes pictures of.
 *
 * @module page-selection
 */

import { SafeRenderTargetError } from './security/render-target.js';
import { sanitizeRoutePath } from './storage/screenshots.js';

/** The values without repeats. The CLI refuses a page that is listed twice. */
export const distinct = <T>(values: readonly T[]): T[] => [...new Set(values)];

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
