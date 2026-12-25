/**
 * Where a baseline is on the baselines branch.
 *
 * @module storage/baseline-path
 */

import { createHash } from 'node:crypto';
import type { BrowserEngine } from '../core/types.js';
import { readableName } from '../discovery/story-url.js';

const VALID_BROWSERS = new Set<string>(['chromium', 'firefox', 'webkit']);

/** What the paths of an app with its own `project` start with. Without one, baselines are at the top. */
export function projectPrefix(project: string | undefined): string {
  return project ? `projects/${project}/` : '';
}

/**
 * Converts a route path to a safe filesystem path for baseline storage.
 *
 * - Strips leading, trailing and repeated slashes, and path traversal attempts.
 *   Git merges repeated slashes when it saves a path but not when it looks one
 *   up, so a baseline saved under `about//390` would never be found again.
 * - Preserves directory structure for safe characters only
 * - Converts `/` root to `_root`
 * - Letters outside ASCII become their codes, so that `/製品` and `/会社` get two files
 *
 * @example
 * sanitizeRoutePath('/checkout/step-1') // => 'checkout/step-1'
 * sanitizeRoutePath('/about/')          // => 'about'
 * sanitizeRoutePath('/über')            // => '_C3_BCber'
 * sanitizeRoutePath('/')                // => '_root'
 * sanitizeRoutePath('../../etc/passwd') // => '____etc_passwd'
 */
export function sanitizeRoutePath(route: string): string {
  return toFile(readableName(route).replace(/[^\x21-\x7e]+/g, encodeURIComponent));
}

/** Longer names are refused by most file systems. */
const MAX_NAME = 250;

function toFile(route: string): string {
  let sanitized = route.split('/').filter(Boolean).join('/').replace(/\.\./g, '_');
  if (!sanitized || sanitized === '.') sanitized = '_root';
  // Allow only safe characters: alphanumeric, underscore, hyphen, forward slash
  return sanitized
    .replace(/[^a-zA-Z0-9_\-\/]/g, '_')
    .split('/')
    .map((name) => (name.length > MAX_NAME ? `${name.slice(0, 200)}-${createHash('sha256').update(name).digest('hex').slice(0, 16)}` : name))
    .join('/');
}

/**
 * Builds the storage path for a baseline image within the orphan branch.
 *
 * Default mode uses `baselines/<sanitized-route>/<viewport>/<browser>.png`.
 * Named modes use `baselines/<sanitized-route>/<viewport>/<mode>/<browser>.png`.
 */
export function baselineStoragePath(route: string, viewport: number, browser: BrowserEngine, mode?: string): string {
  return inFolder(sanitizeRoutePath(route), viewport, browser, mode);
}

/**
 * Every path that the baseline can have, the current one first. Up to 0.2, every letter outside ASCII of a listed page became `_`, and
 * a crawled page had the codes as the link wrote them.
 */
export function baselineStoragePaths(route: string, viewport: number, browser: BrowserEngine, mode?: string): string[] {
  const name = readableName(route);
  const coded = name.replace(/[^\x21-\x7e]+/g, encodeURIComponent);
  const letters = name.replace(/%20|(?:%[89a-f][0-9a-f])+/gi, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
  const older = [letters, coded.replace(/%[0-9a-f]{2}/gi, (code) => code.toLowerCase())].map(toFile);
  return [...new Set([sanitizeRoutePath(route), ...older])].map((folder) => inFolder(folder, viewport, browser, mode));
}

function inFolder(folder: string, viewport: number, browser: BrowserEngine, mode?: string): string {
  if (!VALID_BROWSERS.has(browser)) {
    throw new Error(`Invalid browser engine "${String(browser)}"`);
  }
  if (!Number.isInteger(viewport) || viewport <= 0) {
    throw new Error(`Invalid viewport "${String(viewport)}"`);
  }
  const trimmed = typeof mode === 'string' ? mode.trim() : '';
  if (trimmed.length > 0 && trimmed !== 'default') {
    const safeMode = trimmed.replace(/\.\./g, '_').replace(/[^a-zA-Z0-9_\-]/g, '_') || 'default';
    return `baselines/${folder}/${viewport}/${safeMode}/${browser}.png`;
  }
  return `baselines/${folder}/${viewport}/${browser}.png`;
}
