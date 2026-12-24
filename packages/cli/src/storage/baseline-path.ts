/**
 * Where a baseline is on the baselines branch.
 *
 * @module storage/baseline-path
 */

import type { BrowserEngine } from '../core/types.js';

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
 *
 * @example
 * sanitizeRoutePath('/checkout/step-1') // => 'checkout/step-1'
 * sanitizeRoutePath('/about/')          // => 'about'
 * sanitizeRoutePath('/')                // => '_root'
 * sanitizeRoutePath('../../etc/passwd') // => '____etc_passwd'
 */
export function sanitizeRoutePath(route: string): string {
  let sanitized = route.split('/').filter(Boolean).join('/').replace(/\.\./g, '_');
  if (!sanitized || sanitized === '.') sanitized = '_root';
  // Allow only safe characters: alphanumeric, underscore, hyphen, forward slash
  return sanitized.replace(/[^a-zA-Z0-9_\-\/]/g, '_');
}

/**
 * Builds the storage path for a baseline image within the orphan branch.
 *
 * Default mode uses `baselines/<sanitized-route>/<viewport>/<browser>.png`.
 * Named modes use `baselines/<sanitized-route>/<viewport>/<mode>/<browser>.png`.
 */
export function baselineStoragePath(
  route: string,
  viewport: number,
  browser: BrowserEngine,
  mode?: string,
): string {
  if (!VALID_BROWSERS.has(browser)) {
    throw new Error(`Invalid browser engine "${String(browser)}"`);
  }
  if (!Number.isInteger(viewport) || viewport <= 0) {
    throw new Error(`Invalid viewport "${String(viewport)}"`);
  }
  const trimmed = typeof mode === 'string' ? mode.trim() : '';
  if (trimmed.length > 0 && trimmed !== 'default') {
    const safeMode = trimmed.replace(/\.\./g, '_').replace(/[^a-zA-Z0-9_\-]/g, '_') || 'default';
    return `baselines/${sanitizeRoutePath(route)}/${viewport}/${safeMode}/${browser}.png`;
  }
  return `baselines/${sanitizeRoutePath(route)}/${viewport}/${browser}.png`;
}
