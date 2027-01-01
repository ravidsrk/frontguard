/**
 * Origin-bound URL resolution and HTTP(S) URL guards.
 *
 * Kept free of Node imports so the renderer can use it without pulling the
 * story-index loader into the published library bundle.
 */

import { withoutSecretParams } from '../utils/redact.js';
import type { Route } from '../core/types.js';

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/** Returns true when `raw` is a syntactically valid `http:` or `https:` URL with no control chars. */
export function isHttpUrl(raw: string): boolean {
  if (typeof raw !== 'string' || !raw || CONTROL_CHAR_RE.test(raw)) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Parses and validates an `http:` or `https:` URL, throwing a descriptive error otherwise. */
export function assertHttpUrl(raw: string, label = 'URL'): URL {
  if (typeof raw !== 'string' || !raw || CONTROL_CHAR_RE.test(raw)) {
    throw new Error(`Invalid ${label}: contains control characters or is empty`);
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid ${label} "${raw}"`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Invalid ${label} "${raw}": only http:// and https:// URLs are allowed`);
  }
  return parsed;
}

/**
 * Validates an AI provider `baseUrl`: `https:` is always allowed; `http:` is
 * permitted only for loopback hosts (`localhost`, `127.0.0.1`, `[::1]`, `::1`).
 */
export function isSafeAiBaseUrl(raw: string): boolean {
  if (!isHttpUrl(raw)) return false;
  const parsed = new URL(raw);
  if (parsed.protocol === 'https:') return true;
  return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
}

/**
 * Returns true when `path` is an origin-bound relative route path:
 * starts with `/`, not `//`, contains no backslashes or control characters,
 * and resolves within `baseUrl`'s origin.
 */
export function isOriginBoundPath(
  path: string,
  baseUrl = 'https://frontguard.invalid',
): boolean {
  if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//')) return false;
  if (path.includes('\\') || CONTROL_CHAR_RE.test(path)) return false;
  try {
    const base = new URL(baseUrl);
    return new URL(path, base).origin === base.origin;
  } catch {
    return false;
  }
}

/**
 * Resolve a story preview against a hosted base without dropping the base directory.
 *
 * `new URL('/?story=a', 'https://example.com/components')` opens the site root.
 * Story paths are root-shaped (`/iframe.html?id=`, `/?story=`, `/__sandbox.html`).
 * Strip that leading slash and join onto a directory URL so `/components/` stays.
 */
export function joinStoryUrl(base: string, previewPath: string): string {
  const baseObj = assertHttpUrl(base, 'baseUrl');
  if (!isOriginBoundPath(previewPath, baseObj.href)) {
    throw new Error(
      `Invalid route path "${previewPath}": must be an origin-bound relative path starting with "/"`,
    );
  }
  const directory = new URL(baseObj);
  directory.pathname = `${baseFolder(baseObj)}/`;
  directory.search = '';
  directory.hash = '';
  const relative = previewPath.replace(/^\/+/, '');
  const resolved = new URL(relative, directory);
  if (resolved.origin !== baseObj.origin) {
    throw new Error(`Route path "${previewPath}" escapes baseUrl origin "${baseObj.origin}"`);
  }
  return resolved.href;
}

/**
 * The folder that an app lives under, without the last slash: `/shop` for
 * `https://example.com/shop/`, and an empty string at the root of a host.
 */
export function baseFolder(base: string | URL): string {
  return new URL(base).pathname.replace(/\/(?:[^/]*\.html?)?$/i, '');
}

/**
 * The part of an address after `#` that names a page, for an app that keeps its routes there: `#/pricing`
 * or `#!/pricing`. Empty for any other hash, which is a place in the page, and for `#/`, the start page.
 */
export function hashRoute(url: string | URL): string {
  const { hash } = new URL(url);
  return /^#!?\/./.test(hash) ? hash : '';
}

/** The address that was given, without a place in the page. This is what the route `/` opens. */
export function startUrl(base: string | URL): string {
  const url = new URL(base);
  url.hash = hashRoute(url);
  return url.href;
}

/**
 * The name of the page that `/` stands for: what the address has below its folder. It is `/` for
 * `https://example.com/shop`, and `/about.html?plan=pro#/x` for `https://example.com/shop/about.html?plan=pro#/x`.
 * Baselines are kept under this name, so that two addresses do not share one. A secret such as `?token=` is
 * not part of it.
 */
export function startPage(base: string | URL): string {
  const url = new URL(startUrl(base));
  const file = /[^/]*\.html?$/i.exec(url.pathname)?.[0] ?? '';
  // A route cannot have a backslash.
  const page = `/${/^index\.html?$/i.test(file) ? '' : file}${url.search}${url.hash}`;
  return withoutSecretParams(page).replaceAll('\\', '%5C');
}

/** True when `pathname` is `folder`, or is below it. */
export function isInFolder(pathname: string, folder: string): boolean {
  return pathname === folder || pathname.startsWith(`${folder}/`);
}

/**
 * The address of a page: the one place that puts a route onto `baseUrl`. The cases are in
 * test/discovery/page-addresses.json, which the tests of packages/cloud-api can read too.
 *
 * `/` is `baseUrl` itself, with its file name, query and `#/` route. Every other route is below its
 * folder: with `https://example.com/shop` as the base, `/cart` is `/shop/cart`. A route that already
 * starts with `/shop` stays as it is, and so does one from the crawler, which
 * read the whole path from the address. Story previews go through {@link joinStoryUrl}.
 */
export function pageUrl(base: string, path: string, discoveredVia?: string): string {
  if (discoveredVia === 'monitor') {
    return assertHttpUrl(path, 'monitor URL').href;
  }
  const baseObj = assertHttpUrl(base, 'baseUrl');
  if (discoveredVia === 'storybook' || discoveredVia === 'ladle' || discoveredVia === 'histoire') {
    return joinStoryUrl(base, path);
  }
  if (!isOriginBoundPath(path, baseObj.href)) {
    throw new Error(
      `Invalid route path "${path}": must be an origin-bound relative path starting with "/"`,
    );
  }
  if (discoveredVia !== 'crawl' && (path === '/' || path === startPage(baseObj))) return startUrl(baseObj);
  const folder = baseFolder(baseObj);
  const page = new URL(path, baseObj);
  if (discoveredVia === 'crawl' || !folder || isInFolder(page.pathname, folder)) return page.href;
  // The start page keeps the last slash, or the lack of one, of `baseUrl`.
  page.pathname = page.pathname === '/' ? baseObj.pathname : folder + page.pathname;
  return page.href;
}

/**
 * One way to write a page: letters of any script as they are, a space and other signs as in an address. A link says
 * `/%C3%BCber`, and a config or a file says `/über`. Signs that cannot be seen stay encoded, so that a name shows what it is.
 */
export function readableName(page: string): string {
  if (!/[^\x00-\x7f]| |%[89a-f]/i.test(page)) return page;
  const decoded = page.replace(/(?:%[89a-f][0-9a-f])+/gi, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
  return decoded.replace(/[^\x21-\x7e]/gu, (sign) => {
    if (/[\p{L}\p{M}\p{N}]/u.test(sign)) return sign;
    return /\p{Cs}/u.test(sign) ? '%EF%BF%BD' : encodeURIComponent(sign);
  });
}

/** The name of a page and the same one with or without the last slash. A link can have either. */
export function slashForms(page: string): string[] {
  const [, path = page, rest = ''] = /^([^?#]*)(.*)$/s.exec(page) ?? [];
  if (path === '/') return [page];
  return [page, (path.endsWith('/') ? path.slice(0, -1) : `${path}/`) + rest];
}

/** What to open for a route: its own address when the path leaves out a secret, and with the last slash that the app gives it. */
export function routeUrl(base: string, route: Pick<Route, 'path' | 'address' | 'lastSlash' | 'discoveredVia'>): string {
  const address = route.address ?? pageUrl(base, route.path, route.discoveredVia);
  if (route.address !== undefined || route.lastSlash === undefined) return address;
  const url = new URL(address);
  url.pathname = url.pathname.replace(/\/$/, '') + (route.lastSlash ? '/' : '');
  return url.href;
}
