/**
 * A mistyped option of a plugin has no effect, and can switch off a check without a word.
 *
 * @module plugins/options
 */

import { logger } from '../utils/logger.js';

/** Warns about options that a plugin does not have. `supported` names all of them, which the compiler checks. */
export function warnAboutOptions<T extends object>(plugin: string, options: T, supported: Record<keyof Required<T>, 1>): void {
  const names = Object.keys(supported);
  const unknown = Object.keys(options ?? {}).filter((key) => !names.includes(key));
  if (unknown.length > 0) logger.warn(`${plugin}: unknown option(s): ${unknown.join(', ')}. Supported options: ${names.join(', ')}.`);
}
