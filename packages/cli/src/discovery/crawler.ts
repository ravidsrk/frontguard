/**
 * Route discovery via Playwright crawling.
 *
 * Performs a breadth-first crawl starting from a configured URL,
 * extracting same-origin links and building a list of renderable routes.
 * Includes cycle detection, API route filtering, URL canonicalization,
 * authentication support, and comprehensive error handling.
 *
 * @module discovery/crawler
 */

import type { FrontguardConfig, Route } from '../core/types.js';
import type { Discovery } from '../core/pipeline-pages.js';
import { isMissingBrowserError, MissingBrowserError, SetupError } from '../core/pipeline-errors.js';
import { certificateOptions, fetchFrom } from '../utils/local-https.js';
import { logger } from '../utils/logger.js';
import { withoutSecretParams } from '../utils/redact.js';
import { isExcluded, isLeftOut, NOTHING_LEFT, slashForms } from './left-out.js';
import { nameRoutes } from './page-names.js';
import { assertHttpUrl, baseFolder, hashRoute, isHttpUrl, isInFolder, isOriginBoundPath, pageUrl } from './story-url.js';
import { plural } from '../utils/text.js';
import { launchBrowser } from '../render/launch.js';

// Cached Playwright module to avoid repeated dynamic imports
let _playwrightModule: typeof import('playwright') | undefined;

/**
 * Paths that are an API or another non-page endpoint. The general words count
 * only at the start: `/docs/api/auth` and `/blog/webhooks` are pages.
 */
const API_PATTERNS = [
  /^\/api\//i,
  /^\/graphql/i,
  /^\/webhook/i,
  /\/_next\//i,
  /\/__/,
  /\/\.well-known\//i,
  /^\/sitemap/i,
  /\/robots\.txt$/i,
  /\/favicon\.ico$/i,
  /\/manifest\.json$/i,
];

/** File extensions that are definitely not renderable pages */
const NON_PAGE_EXTENSIONS = [
  '.pdf', '.zip', '.tar', '.gz', '.bz2',
  '.jpg', '.jpeg', '.png', '.gif', '.webp', '.avif', '.svg', '.ico',
  '.mp4', '.mp3', '.webm', '.ogg', '.wav',
  '.woff', '.woff2', '.ttf', '.eot',
  '.css', '.js', '.mjs', '.cjs', '.map',
  '.json', '.xml', '.rss', '.atom',
  '.txt', '.csv', '.xls', '.xlsx', '.doc', '.docx',
];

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
 * @returns Canonicalized URL string. It tells pages apart. What to open is {@link linkedAddress}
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

/** The canonical address with its last slash, if the link has one. Some servers answer only one of the two. */
function linkedAddress(link: string): string {
  const url = new URL(canonicalize(link));
  url.pathname = new URL(link).pathname;
  return url.href;
}

/**
 * Checks if a URL matches an API / non-page pattern.
 */
export function isApiRoute(url: string, baseUrl: URL): boolean {
  let { pathname } = new URL(url);
  // The app can live under a folder, as in `https://example.com/shop`.
  const folder = baseFolder(baseUrl);
  if (isInFolder(pathname, folder)) pathname = pathname.slice(folder.length);
  return API_PATTERNS.some((pattern) => pattern.test(pathname));
}

/**
 * Checks if a URL points to a non-page file by extension.
 */
export function isNonPageFile(url: string): boolean {
  try {
    const pathname = new URL(url).pathname.toLowerCase();
    return NON_PAGE_EXTENSIONS.some((ext) => pathname.endsWith(ext));
  } catch {
    return false;
  }
}

/** What a page is called that did not get as far as an address of its own. */
function nameOf(url: string): string {
  const { pathname, search } = new URL(url);
  return withoutSecretParams(pathname + search + hashRoute(url));
}

/**
 * Discovers routes by crawling from a start URL using Playwright.
 *
 * Performs a breadth-first crawl of the application, following same-origin
 * `<a href>` links up to a configurable depth and route count.
 *
 * Features:
 * - BFS crawl with configurable depth (default 3) and route cap (default 200)
 * - Cycle detection via canonical URL set
 * - API route detection and auto-filtering (`/api/*`, `/_next/*`, `/graphql*`)
 * - URL canonicalization (strips query params, normalizes slashes)
 * - User-provided exclude patterns (glob + regex)
 * - Non-HTML content-type detection and skip
 * - Playwright auth via storageState
 * - 10s per-page discovery timeout
 * - Clear error messages for unreachable base URLs and zero-route results
 *
 * @param config - Frontguard configuration with discover options
 * @param found - Gets the linked pages that are not checked, and why, the ones that failed, the ones that `discover.exclude` leaves out, and the folder that was searched
 * @returns Array of discovered routes with `discoveredVia: 'crawl'`
 * @throws Error if the base URL is unreachable or zero routes are found
 */
export async function discoverRoutes(
  config: FrontguardConfig,
  found: Pick<Discovery, 'leftOut' | 'failing' | 'scope' | 'beyond' | 'excluded'> = { leftOut: new Map(), failing: new Set() },
): Promise<Route[]> {
  const { leftOut } = found;
  const excluded = (found.excluded ??= new Set());
  if (!config.discover) {
    logger.warn('No discover options configured, returning empty routes');
    return [];
  }

  const {
    startUrl = '/',
    maxDepth = 3,
    maxRoutes = 200,
    exclude = [],
  } = config.discover;

  let baseUrlObj: URL;
  try {
    baseUrlObj = assertHttpUrl(config.baseUrl, 'baseUrl');
  } catch (err) {
    throw new Error(
      `Invalid baseUrl "${config.baseUrl}": ${err instanceof Error ? err.message : String(err)}. ` +
        'Provide a valid http:// or https:// URL like "http://localhost:3000" or "https://example.com".'
    );
  }
  const baseOrigin = baseUrlObj.origin;
  const folder = baseFolder(baseUrlObj);

  // Resolve and validate startUrl: must use http(s) and stay on baseOrigin
  let resolvedStartUrl: string;
  if (isOriginBoundPath(startUrl, baseUrlObj.href)) {
    resolvedStartUrl = pageUrl(config.baseUrl, startUrl);
  } else if (isHttpUrl(startUrl)) {
    const parsedStart = new URL(startUrl);
    if (parsedStart.origin !== baseOrigin) {
      throw new Error(
        `Invalid discover.startUrl "${startUrl}": origin "${parsedStart.origin}" differs from baseUrl origin "${baseOrigin}".`
      );
    }
    resolvedStartUrl = parsedStart.href;
  } else {
    throw new Error(
      `Invalid discover.startUrl "${startUrl}": must be an origin-bound path or http(s) URL.`
    );
  }

  // Lazy import to avoid loading Playwright when unused; cached after first load
  if (!_playwrightModule) {
    _playwrightModule = await import('playwright');
  }
  const { chromium } = _playwrightModule;

  logger.debug('Launching headless Chromium for route discovery');

  let browser;
  try {
    browser = await launchBrowser(chromium, 'chromium');
  } catch (launchErr) {
    try {
      const probe = await fetchFrom(resolvedStartUrl, {
        signal: AbortSignal.timeout(10_000),
      });
      if (probe.status >= 500) {
        throw new Error(`Server returned ${probe.status}`);
      }
    } catch (probeErr) {
      const cause = (probeErr as { cause?: { message?: string; code?: string } })?.cause;
      const msg = [
        probeErr instanceof Error ? probeErr.message : String(probeErr),
        cause?.message,
        cause?.code,
      ]
        .filter(Boolean)
        .join(' ');
      throw new Error(`Cannot reach base URL "${resolvedStartUrl}": ${msg}.`);
    }
    throw isMissingBrowserError(launchErr) ? new MissingBrowserError(['chromium'], launchErr) : launchErr;
  }

  // Build context options
  const contextOptions: Record<string, unknown> = {
    userAgent: 'Frontguard/0.1.0 (Visual Regression Crawler)',
    ...certificateOptions(resolvedStartUrl),
  };

  // Apply auth storage state if configured
  if (config.auth?.storageState) {
    logger.debug(`Applying auth storageState: ${config.auth.storageState}`);
    contextOptions.storageState = config.auth.storageState;
  }

  const context = await browser.newContext(contextOptions);

  const visited = new Set<string>();
  const routes: Route[] = [];

  // BFS queue: [address, depth]
  const startCanonical = canonicalize(resolvedStartUrl);
  // An app under `/shop/` starts there. At `/shop`, its links such as `about` would lead out of it.
  // One with a query or a `#/` route is a page of its own, too.
  const start = new URL(resolvedStartUrl);
  const startIsExact = start.pathname === `${folder}/` || start.search !== '' || hashRoute(start) !== '';
  const queue: Array<[string, number]> = [[resolvedStartUrl, 0]];
  /** Canonical addresses that were missing as they were linked, the addresses that were queued, and other links to the same pages. */
  const missing = new Set<string>();
  const queued = new Set([resolvedStartUrl]);
  const otherLinks = new Map<string, string>();
  /** The path that names a page. A page that answers without the last slash, too, has always been called that. */
  const nameFor = async (address: string, path: string): Promise<string> => {
    const plain = new URL(canonicalize(address));
    if (!new URL(address).pathname.endsWith('/') || plain.pathname === '/' || (startIsExact && address === resolvedStartUrl)) return path;
    try {
      const answer = await context.request.get(plain.href, { maxRedirects: 0, timeout: discoveryTimeout });
      if (answer.status() >= 300 && answer.status() < 500) return path;
    } catch {
      // It does not answer, like the page.
    }
    return plain.pathname;
  };
  visited.add(startCanonical);
  /** Pages on the same host, but not in the folder of `baseUrl`. They belong to something else. */
  const outside = new Set<string>();
  /** Linked pages that there was no room for. */
  const beyond = new Set<string>();

  let startPath = new URL(resolvedStartUrl).pathname;

  // Discovery timeout per page (10s — faster than full render, and never longer than that)
  const discoveryTimeout = Math.min(config.pageTimeout ?? 10_000, 10_000);

  try {
    // Verify the base URL is reachable before starting the crawl
    const testPage = await context.newPage();
    try {
      const testResponse = await testPage.goto(resolvedStartUrl, {
        waitUntil: 'domcontentloaded',
        timeout: discoveryTimeout,
      });
      if (!testResponse) {
        throw new Error('No response received');
      }
      if (testResponse.status() >= 500) {
        throw new Error(`Server returned ${testResponse.status()}`);
      }
      const landedUrl = testPage.url();
      if (!isHttpUrl(landedUrl) || new URL(landedUrl).origin !== baseOrigin) {
        throw new Error(`Start URL redirected off-origin to "${landedUrl}"`);
      }
      startPath = new URL(landedUrl).pathname;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await testPage.close();
      await context.close();
      await browser.close();
      throw new Error(
        `Cannot reach base URL "${resolvedStartUrl}": ${msg}. ` +
          'Suggestions:\n' +
          '  1. Verify the dev server is running (e.g. npm run dev)\n' +
          '  2. Check the baseUrl in your frontguard config\n' +
          '  3. Ensure the port is correct and not blocked by a firewall\n' +
          '  4. If using HTTPS, verify your certificates are valid'
      );
    }
    await testPage.close();
    // A start page outside the folder was asked for by name, or the app leads there. Then the whole host counts.
    const scope = isInFolder(startPath, folder) ? folder : '';
    found.scope = scope;

    // Hard cap on total visited URLs even when responses are non-HTML
    const maxVisited = Math.max(maxRoutes * 4, 100);
    let visitedAttempts = 0;

    // Main BFS loop
    while (queue.length > 0 && routes.length < maxRoutes && visitedAttempts < maxVisited) {
      const [currentUrl, depth] = queue.shift()!;
      visitedAttempts++;

      if (depth > maxDepth) continue;

      logger.debug(`Crawling: ${currentUrl} (depth: ${depth}, routes: ${routes.length})`);

      let page;
      let isRead = false;
      let opened = currentUrl;
      try {
        page = await context.newPage();
        page.on?.('request', (request) => {
          if (request.isNavigationRequest() && !request.frame().parentFrame()) opened = request.url();
        });

        const response = await page.goto(currentUrl, {
          waitUntil: 'domcontentloaded',
          timeout: discoveryTimeout,
        });

        // Verify post-redirect URL stays http(s) and same-origin
        const finalUrl = page.url();
        if (!isHttpUrl(finalUrl) || new URL(finalUrl).origin !== baseOrigin) {
          logger.debug(`Skipping off-origin redirect: ${currentUrl} -> ${finalUrl}`);
          await page.close();
          continue;
        }

        // A server that fails is an error of the app. The capture opens the page again and says so.
        const status = response?.status() ?? 200;
        if (status >= 500) throw new Error(`it answered HTTP ${status}`);

        // A link to a missing page is not a page to check. The links of the start page are still worth following.
        const canonical = canonicalize(currentUrl);
        if (status >= 400 && depth > 0) {
          missing.add(canonical);
          const other = otherLinks.get(canonical);
          if (other && !queued.has(other)) {
            queued.add(other);
            queue.unshift([other, depth]);
            continue;
          }
        }
        if (status >= 400) {
          leftOut.set(nameOf(currentUrl), `the app answered HTTP ${status}`);
          logger.warn(`Skipping ${nameOf(currentUrl)}: it answered HTTP ${status}`);
        }
        // The path of the page that answered. An app can move `/` to `/#/home` by itself. It keeps the name that was asked for, as its baselines do.
        const rpath = (status < 400 ? await nameFor(currentUrl, new URL(finalUrl).pathname) : new URL(finalUrl).pathname) + new URL(currentUrl).search + hashRoute(currentUrl);
        const name = withoutSecretParams(rpath);
        // A link such as `/account` can lead to a page that the config leaves out. The links of the start page are followed in any case.
        const isLeftOutHere = isLeftOut(name, config) || (canonicalize(finalUrl) !== canonical && isExcluded(canonicalize(finalUrl), exclude));
        if (isLeftOutHere) {
          logger.debug(`Excluded by pattern: ${currentUrl} -> ${finalUrl}`);
          excluded.add(name).add(nameOf(finalUrl));
        }
        if ((status >= 400 || isLeftOutHere) && depth > 0) {
          await page.close();
          continue;
        }

        // Skip non-HTML responses
        const contentType = response?.headers()['content-type'] ?? '';
        if (!contentType.includes('text/html') && !contentType.includes('application/xhtml')) {
          logger.debug(`Skipping non-HTML: ${currentUrl} (${contentType})`);
          await page.close();
          continue;
        }

        visited.add(canonicalize(finalUrl));

        // Add to discovered routes (deduplicate by path)
        isRead = true;
        if (status < 400 && !isLeftOutHere && !routes.some((r) => r.path === rpath)) {
          const title = await page.title().catch(() => '');
          routes.push({
            path: rpath,
            label: title || rpath,
            discoveredVia: 'crawl',
          });
          logger.debug(`Discovered route: ${rpath} (${title || 'no title'})`);
        }

        // Don't follow links at max depth
        if (depth >= maxDepth) {
          await page.close();
          continue;
        }

        // Extract all <a href> links from the page
        const links = await page.evaluate(() => {
          return Array.from(document.querySelectorAll('a[href]'))
            .map((a) => (a as HTMLAnchorElement).href)
            .filter(
              (href) =>
                href &&
                !href.startsWith('javascript:') &&
                !href.startsWith('mailto:') &&
                !href.startsWith('tel:') &&
                !href.startsWith('data:') &&
                !href.startsWith('blob:')
            );
        });

        for (const link of links) {
          const canonical = canonicalize(link);

          // Skip already visited
          if (visited.has(canonical) && !missing.has(canonical)) {
            if (!queued.has(linkedAddress(link))) otherLinks.set(canonical, linkedAddress(link));
            continue;
          }

          // Only follow http(s) same-origin links
          if (!isHttpUrl(canonical)) continue;
          try {
            const linkOrigin = new URL(canonical).origin;
            if (linkOrigin !== baseOrigin) continue;
          } catch {
            continue;
          }

          // Check user-defined exclude patterns
          if (isExcluded(canonical, exclude)) {
            logger.debug(`Excluded by pattern: ${canonical}`);
            excluded.add(nameOf(canonical));
            continue;
          }

          if (!isInFolder(new URL(canonical).pathname, scope)) {
            outside.add(new URL(canonical).pathname);
            continue;
          }

          // Skip API / non-page routes
          if (isApiRoute(canonical, baseUrlObj)) {
            logger.debug(`Skipping API route: ${canonical}`);
            continue;
          }

          // Skip non-page files
          if (isNonPageFile(canonical)) continue;

          // Infinite loop protection
          if (visited.size >= maxVisited) {
            beyond.add(canonical);
            continue;
          }
          const address = linkedAddress(link);
          if (queued.has(address)) continue;
          queued.add(address);
          visited.add(canonical);
          queue.push([address, depth + 1]);
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        // A link can start a download, or lead to another host that does not answer. Neither is a page of this app.
        const isPage = new URL(opened).origin === baseOrigin && !/Download is starting|net::ERR_ABORTED/.test(reason);
        if (!isRead && !isPage) {
          logger.debug(`Skipping ${currentUrl}: ${reason}`);
          continue;
        }
        logger.warn(`Failed to crawl ${currentUrl}: ${reason}`);
        const name = nameOf(new URL(await nameFor(currentUrl, new URL(currentUrl).pathname), baseOrigin).href + new URL(currentUrl).search + hashRoute(currentUrl));
        if (!isRead) found.failing.add(name);
        if (!isRead && !routes.some(({ path }) => path === name)) routes.push({ path: name, label: name, discoveredVia: 'crawl' });
      } finally {
        if (page && !page.isClosed()) {
          await page.close();
        }
      }
    }
    const limit = routes.length >= maxRoutes ? `discover.maxRoutes is ${maxRoutes}` : `the crawl stops after ${maxVisited} addresses`;
    for (const [url] of queue) leftOut.set(nameOf(url), limit);
    const pages = new Set([...beyond].filter((url) => !visited.has(url)).map(nameOf));
    found.beyond = { pages, limit: maxVisited };
  } finally {
    await context.close();
    await browser.close();
  }

  if (outside.size > 0) {
    logger.info(
      `Left out ${plural(outside.size, 'linked page')} outside ${folder}/, the path of baseUrl: ` +
        [...outside].slice(0, 3).join(', ') + (outside.size > 3 ? ', …' : ''),
    );
  }

  // Validate results
  if (routes.length === 0 && isLeftOut(nameOf(startCanonical), config)) throw new SetupError(NOTHING_LEFT);
  if (routes.length === 0) {
    throw new Error(
      `Zero routes discovered starting from "${resolvedStartUrl}". ` +
        'This usually means:\n' +
        '  1. The start page has no <a href> links to follow\n' +
        '  2. All links are to external domains\n' +
        '  3. The page relies entirely on JavaScript navigation (try increasing pageTimeout)\n' +
        '  4. All discovered URLs matched exclude patterns\n' +
        '  5. The start page answered with an error, such as HTTP 401 or 404\n' +
        'Try adding routes manually in your frontguard config.'
    );
  }

  for (const { path } of routes) for (const name of slashForms(path)) leftOut.delete(name);
  if (routes.length >= maxRoutes) {
    logger.warn(
      `Route discovery hit the ${maxRoutes} route cap. ` +
        'Increase discover.maxRoutes or narrow exclude patterns to discover more.'
    );
  }

  logger.info(
    `Crawler discovered ${routes.length} route(s) (visited ${visited.size} URLs, depth: ${maxDepth})`
  );

  return nameRoutes(routes, config.baseUrl);
}
