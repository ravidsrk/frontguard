/**
 * What tells two addresses of one page from two pages.
 *
 * @module discovery/canonical
 */

import { hashRoute } from './story-url.js';

/**
 * Canonicalizes a URL for consistent comparison and cycle detection.
 *
 * - Strips query parameters
 * - Strips a hash that leads to a place in the page. One such as `#/pricing` is a page of its own
 * - Normalizes trailing slashes (preserves root `/`)
 * - Lowercases the origin
 *
 * @param url - Raw URL string
 * @param keepHash - Whether to preserve any hash
 * @returns Canonicalized URL string. It tells pages apart. What to open is the address as it was linked
 */
export function canonicalize(url: string, keepHash = false): string {
  try {
    const parsed = new URL(url);
    parsed.search = '';
    if (!keepHash) {
      parsed.hash = hashRoute(parsed).replace(/\?.*$/, '').replace(/([^/!#])\/$/, '$1');
    }
    // Normalize trailing slash (keep root /)
    let pathname = parsed.pathname;
    if (pathname.length > 1 && pathname.endsWith('/')) {
      pathname = pathname.slice(0, -1);
    }
    parsed.pathname = pathname;
    return parsed.href;
  } catch {
    return url;
  }
}
