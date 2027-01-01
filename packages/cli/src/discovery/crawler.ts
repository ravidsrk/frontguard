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

import { settling, type Settling } from '../render/settling.js';
import type { Page, Response } from 'playwright';
import type { FrontguardConfig, Route } from '../core/types.js';
import type { Discovery } from '../core/pipeline-pages.js';
import { isMissingBrowserError, MissingBrowserError, SetupError } from '../core/pipeline-errors.js';
import { certificateOptions, fetchFrom } from '../utils/local-https.js';
import { logger } from '../utils/logger.js';
import { withoutSecretParams } from '../utils/redact.js';
import { canonicalize } from './canonical.js';
import { isExcluded, isLeftOut, LOGS_OUT, NOTHING_LEFT } from './left-out.js';
import { LoginCheck, loginEnded } from './login-check.js';
import { nameRoutes } from './page-names.js';
import { assertHttpUrl, baseFolder, hashRoute, isHttpUrl, isInFolder, isOriginBoundPath, pageUrl, readableName, slashForms } from './story-url.js';
import { plural } from '../utils/text.js';
import { blockAddresses } from '../render/chromium-args.js';
import { launchBrowser } from '../render/launch.js';
import { inPage } from '../render/page-scripts.js';

export { canonicalize };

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
  return readableName(withoutSecretParams(pathname + search + hashRoute(url)));
}

/** Runs in the page. */
function linksInPage(): string[] {
  const found: string[] = [];
  // A menu can be a web component.
  const visit = (root: Document | ShadowRoot): void => {
    for (const el of root.querySelectorAll('*')) {
      if (el.localName === 'a') {
        const { href } = el as HTMLAnchorElement | SVGAElement;
        if (typeof href === 'string') found.push(href);
        else if (href?.baseVal) {
          // That of a link in an SVG is as it is written. Not with `URL`: a page can have something else by that name.
          const link = document.createElement('a');
          link.href = href.baseVal;
          found.push(link.href);
        }
      }
      if (el.shadowRoot) visit(el.shadowRoot);
    }
  };
  visit(document);
  return found.filter((href) => href && !/^(?:javascript|mailto|tel|data|blob):/.test(href));
}

/** The first word of `delete`, `delete-item`, `deleteItem` and `delete.php`, but not of `deleted` or `how-to-delete`. */
const DELETES = /^(?:[Dd]elete|[Rr]emove|[Dd]estroy|[Tt]rash|[Uu]nsubscribe|DELETE|REMOVE|DESTROY|TRASH|UNSUBSCRIBE)(?![a-z])/;
/** Ids look different in each app, such as `7`, `item7` or `V1StGXR8_Z5jdHi6B-myT`, and nearly all have a digit. A version such as `v1.2` is none. */
const hasId = (part: string): boolean => /\d/.test(part.replace(/%[\da-f]{2}/gi, '')) && !/^(?:v\d[\d.]*|\d+(?:\.\d+)+)$/i.test(part);

const ARTICLES = /^(?:blog|news|posts?|articles?|guides?|docs|help|magazin|magazine)$/i;
/** With a login, the others can be parts of an admin page, such as `/posts/delete-all-drafts`. */
const READ_ONLY = /^(?:blog|guides?|help|magazin|magazine)$/i;
const ADMIN = /^(?:admin|dashboard|manage|cms)$/i;
const DELETING_WORD = /^(?:delete|remove|destroy|unsubscribe)(?!(?:d|rs?|ers?)$)|(?:delete|remove|destroy|unsubscribe)$/;
/** A file of an older app, such as `delete.php`, `deleteuser.php` and `order_item_delete.php`, but not `how-to-remove-rust.php`. */
function isDeletingFile(part: string): boolean {
  const name = /^([\w-]+)\.(?:php|aspx?|jsp|cgi|do)$/i.exec(part)?.[1];
  const words = name?.toLowerCase().split(/[-_]+/) ?? [];
  return words[0] !== 'how' && (words.at(-1) === 'del' || words.some((word) => DELETING_WORD.test(word)));
}
/** Three or more words of which the last is no verb, such as `remove-old-paint.php`. */
const ARTICLE_FILE = /^[a-z\d]+(?:-[a-z\d]+)+-(?!(?:del|delete|remove|destroy|unsubscribe)\.)[a-z\d]+\.\w+$/i;
/** As in `?route=account/address/delete`. One with a slash in front is an address to go on to. */
const ROUTE_VALUE = /^\w[\w-]*(?:\/[\w-]+)*\/(?:delete|remove|destroy)$/i;
/** What tells one part of a list from another is no id. */
const LIST_PART = /(?:^|&)(?:page|offset|limit|sort)=[^&]*/gi;

/**
 * Older apps act on a link such as `/delete/7`. Without an id it can be a page of docs, which does no harm unless there is a
 * login. Two or more words after the verb can be an article, such as `/blog/2024/05/delete-old-files`, when only a date is
 * before it. In doubt a link is not opened, because the run names it then, and nothing brings back what it deletes.
 */
export function deletesSomething(name: string, hasLogin: boolean): boolean {
  const [, path = '', query = '', hash = ''] = /^([^?#]*)(?:\?([^#]*))?(.*)$/s.exec(name) ?? [];
  if (query.split(/[&=]/).some((part) => DELETES.test(part) || part === 'del' || ROUTE_VALUE.test(part))) return true;
  const parts = [...path.split('/'), ...hash.split(/[#/?&=]/)].filter(Boolean);
  return parts.some((part, i) => {
    const isBeforeId = [...parts.slice(i + 1), ...query.replace(LIST_PART, '').split(/[&=]/)].some(hasId);
    if (isBeforeId && /(?:[-_](?:delete|remove|destroy)|^del)$/i.test(part)) return true;
    const before = parts.slice(0, i);
    const isText = (it: string): boolean => (hasLogin ? READ_ONLY : ARTICLES).test(it) && !before.some((folder) => ADMIN.test(folder));
    const isArticle = before.some(isText);
    if (isDeletingFile(part) && !(isArticle && !isBeforeId && ARTICLE_FILE.test(part))) return true;
    const [verb] = DELETES.exec(part) ?? [];
    if (!verb) return false;
    if (/^trash[-_]?(?:can|bag|bin)s?(?![a-z])/i.test(part)) return false;
    const words = part.slice(verb.length).replace(/\.[a-z]+$/, '').split(/[-_.]|(?=[A-Z][a-z])/).filter(Boolean);
    const nouns = words.filter((word) => !/\d/.test(word)).length;
    if (isBeforeId || (nouns < 2 && words.length > nouns)) return true;
    // Its own id, such as in `delete-blog-post-12`, but not a year or a version in the name of an article.
    if (words.some((word, at) => hasId(word) && !(isArticle && (at < words.length - 1 || /^(?:19|20)\d\d$/.test(word))))) return true;
    if (nouns < 2 && before.some(hasId)) return true;
    // The usual page of what is in the trash, such as `/mail/trash`.
    if (/^trash$/i.test(part) && i === parts.length - 1 && i < 2) return false;
    if (nouns < 2) return hasLogin;
    const year = before.findIndex((it) => /^(?:19|20)\d\d$/.test(it));
    const isPost = year === 0 || isText(before[year - 1] ?? '');
    const isDate = (it: string, at: number): boolean => isPost && at >= year && at < year + 3 && (at === year || /^\d\d?$/.test(it));
    return before.some((it, at) => hasId(it) && !isDate(it, at)) || (hasLogin && !isPost && !isArticle);
  });
}

/** The title and the links of a page. When it goes on to another page meanwhile, those of that one. */
async function readPage(page: Page, settled: () => Promise<unknown>): Promise<{ title: string; links: string[] }> {
  for (let tries = 1; ; tries++) {
    try {
      const title = await page.title().catch(() => '');
      const links = await page.evaluate<string[]>(inPage(linksInPage));
      return { title, links };
    } catch (err) {
      if (tries === 3 || !/context was destroyed|navigat/i.test(String(err))) throw err;
      await page.waitForLoadState('domcontentloaded', { timeout: 10_000 });
      await settled();
    }
  }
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
 * - 10s per-page discovery timeout. The start page has the whole `pageTimeout`, because a dev server compiles it first
 * - Clear error messages for unreachable base URLs and zero-route results
 *
 * @param config - Frontguard configuration with discover options
 * @param found - Gets the linked pages that are not checked, and why, the ones that failed, the ones that `discover.exclude` leaves out, and the folder that was searched
 * @returns Array of discovered routes with `discoveredVia: 'crawl'`
 * @throws Error if the base URL is unreachable or zero routes are found
 */
export async function discoverRoutes(
  config: FrontguardConfig,
  found: Pick<Discovery, 'leftOut' | 'failing' | 'scope' | 'beyond' | 'excluded' | 'idleLogin'> & { redirects?: Map<string, string> } = { leftOut: new Map(), failing: new Set() },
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
  const login = config.auth?.storageState;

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
  const deleting = new Set<string>();
  // As in the capture. A request that never ends would keep each page waiting here too.
  await blockAddresses(context, config.blockUrls ?? []);
  const slow = new Map<string, number>();
  /** The addresses that a warning has named, and the pages after it that were read before one of them answered. */
  const named = new Set<string>();
  const readEarly: string[] = [];

  const visited = new Set<string>();
  const routes: Route[] = [];

  // BFS queue: [address, depth]
  const startCanonical = canonicalize(resolvedStartUrl);
  const queue: Array<[string, number]> = [[resolvedStartUrl, 0]];
  /** Canonical addresses that were missing as they were linked, the addresses that were queued, and other links to the same pages. */
  const missing = new Set<string>();
  const queued = new Set([resolvedStartUrl]);
  const otherLinks = new Map<string, string>();
  visited.add(startCanonical);
  /** Pages on the same host, but not in the folder of `baseUrl`. They belong to something else. */
  const outside = new Set<string>();
  /** Linked pages that there was no room for. */
  const beyond = new Set<string>();
  /** Linked pages that are more than `maxDepth` links from the start page. */
  const tooDeep = new Set<string>();

  let startPath = new URL(resolvedStartUrl).pathname;

  // Discovery timeout per page (10s — faster than full render, and never longer than that)
  const discoveryTimeout = Math.min(config.pageTimeout ?? 10_000, 10_000);
  const loginCheck = login
    ? new LoginCheck(
        async (hasLogin) => {
          // A new context has the login as it was saved, like that of each picture.
          const another = await browser.newContext({ ...contextOptions, ...(hasLogin ? {} : { storageState: undefined }) });
          await blockAddresses(another, config.blockUrls ?? []);
          return another;
        },
        async (page) => (await readPage(page, async () => {})).links,
        discoveryTimeout,
        slow,
      )
    : undefined;

  try {
    // Verify the base URL is reachable before starting the crawl
    const testPage = await context.newPage();
    // The crawl goes on with this page. A slow one would take as long again, and could fail then.
    let start: { page: Page; response: Response; waits: Settling } | undefined;
    try {
      const waits = settling(testPage, slow);
      const testResponse = await testPage.goto(resolvedStartUrl, {
        waitUntil: 'domcontentloaded',
        timeout: config.pageTimeout ?? 30_000,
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
      start = { page: testPage, response: testResponse, waits };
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
        const first = start;
        start = undefined;
        page = first?.page ?? (await context.newPage());
        const waits = first?.waits ?? settling(page, slow);
        page.on?.('request', (request) => {
          if (request.isNavigationRequest() && !request.frame().parentFrame()) opened = request.url();
        });

        const response = first?.response ?? (await page.goto(currentUrl, {
          waitUntil: 'domcontentloaded',
          timeout: discoveryTimeout,
        }));

        // Verify post-redirect URL stays http(s) and same-origin
        const finalUrl = page.url();
        if (isHttpUrl(finalUrl)) loginCheck?.opened.push({ asked: currentUrl, landed: finalUrl });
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
        const rpath = readableName(new URL(finalUrl).pathname + new URL(currentUrl).search + hashRoute(currentUrl));
        const name = withoutSecretParams(rpath);
        if (status < 400 && canonicalize(finalUrl) !== canonical) found.redirects?.set(nameOf(currentUrl), finalUrl);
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

        // An app can draw its links a moment later, or go on to another page by itself.
        // Everything depends on the start page, so it gets as long as in the capture. Of the others there can be hundreds.
        const limit = depth === 0 ? (config.pageTimeout ?? 30_000) : discoveryTimeout;
        const settled = (): Promise<string[]> => waits(depth === 0 ? 500 : 100, limit);
        const waiting = await settled();
        const unnamed = waiting.filter((address) => !named.has(address));
        for (const address of unnamed) named.add(address);
        if (waiting.length > 0 && unnamed.length === 0) readEarly.push(nameOf(currentUrl));
        if (unnamed.length > 0) {
          logger.warn(
            `${nameOf(currentUrl)} still loads ${unnamed.slice(0, 3).map((address) => withoutSecretParams(address)).join(', ')}${unnamed.length > 3 ? ', …' : ''}. ` +
              'Links that appear only after that are not found. If the page does not need it, add it to blockUrls. If it does, list your pages under routes',
          );
        }
        const { title, links } = await readPage(page, settled);
        if (!isHttpUrl(page.url()) || new URL(page.url()).origin !== baseOrigin) {
          if (depth === 0) throw new Error(`Start URL redirected off-origin to "${page.url()}"`);
          logger.debug(`Skipping off-origin redirect: ${currentUrl} -> ${page.url()}`);
          await page.close();
          continue;
        }

        await loginCheck?.remember(currentUrl, page, links, waiting.length === 0, limit);

        // Add to discovered routes (deduplicate by path)
        isRead = true;
        if (status < 400 && !isLeftOutHere && !routes.some(({ path }) => slashForms(path).includes(rpath))) {
          routes.push({
            path: rpath,
            label: title || rpath,
            discoveredVia: 'crawl',
          });
          logger.debug(`Discovered route: ${rpath} (${title || 'no title'})`);
        }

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

          // Check user-defined exclude patterns, and links that log out
          if (isExcluded(canonical, exclude) || (login && LOGS_OUT.test(nameOf(canonical)))) {
            logger.debug(`Excluded by pattern: ${canonical}`);
            excluded.add(nameOf(canonical));
            continue;
          }

          if (!isInFolder(new URL(canonical).pathname, scope)) {
            outside.add(readableName(new URL(canonical).pathname));
            continue;
          }

          if (deletesSomething(nameOf(canonical), Boolean(login))) {
            deleting.add(nameOf(canonical));
            continue;
          }

          // Skip API / non-page routes
          if (isApiRoute(canonical, baseUrlObj)) {
            logger.debug(`Skipping API route: ${canonical}`);
            continue;
          }

          // Skip non-page files
          if (isNonPageFile(canonical)) continue;

          if (depth >= maxDepth) {
            tooDeep.add(canonical);
            continue;
          }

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
        // Without the links of the start page every other page would be missed.
        if (depth === 0) throw err;
        const reason = err instanceof Error ? err.message : String(err);
        // A link can start a download, or lead to another host that does not answer. Neither is a page of this app.
        const isPage = new URL(opened).origin === baseOrigin && !/Download is starting|net::ERR_ABORTED/.test(reason);
        if (!isRead && !isPage) {
          logger.debug(`Skipping ${currentUrl}: ${reason}`);
          continue;
        }
        logger.warn(`Failed to crawl ${currentUrl}: ${reason}`);
        const name = nameOf(currentUrl);
        if (!isRead) found.failing.add(name);
        if (!isRead && !routes.some(({ path }) => slashForms(path).includes(name))) routes.push({ path: name, label: name, discoveredVia: 'crawl' });
      } finally {
        if (page && !page.isClosed()) {
          await page.close();
        }
      }
    }
    const ended = await loginCheck?.endedAt();
    if (ended && login) throw new SetupError(loginEnded(loginCheck!.opened, ended, login, nameOf));
    found.idleLogin = loginCheck?.changesNothing;
    if (deleting.size > 0) {
      if (deleting.size > 3) logger.info(`Links that are not followed: ${[...deleting].join(', ')}`);
      logger.note(
        `Links that could delete something are not followed: ${[...deleting].slice(0, 3).join(', ')}${deleting.size > 3 ? `, and ${deleting.size - 3} more` : ''}. ` +
          'One that has a baseline is checked all the same. To check another, save its baseline with --routes',
      );
    }
    const limit = routes.length >= maxRoutes ? `discover.maxRoutes is ${maxRoutes}` : `the crawl stops after ${maxVisited} addresses`;
    for (const [url] of queue) leftOut.set(nameOf(url), limit);
    const pages = new Set([...beyond].filter((url) => !visited.has(url)).map(nameOf));
    found.beyond = { pages, limit: maxVisited };
  } finally {
    await context.close();
    await browser.close();
  }

  if (readEarly.length > 0) {
    logger.warn(
      `${readEarly.slice(0, 3).join(', ')}${readEarly.length > 3 ? ` and ${plural(readEarly.length - 3, 'more page')}` : ''} still loaded it too when ${readEarly.length === 1 ? 'its' : 'their'} links were read, so links can be missing`,
    );
  }

  if (outside.size > 0) {
    logger.note(
      `Left out ${plural(outside.size, 'linked page')} outside ${folder}/, the path of baseUrl: ` +
        [...outside].slice(0, 3).join(', ') + (outside.size > 3 ? ', …' : ''),
    );
  }

  const deeper = [...new Set([...tooDeep].filter((url) => !visited.has(url)).map(nameOf))];
  if (deeper.length > 0) {
    logger.note(
      `Not opened, because more than ${plural(maxDepth, 'link')} from ${nameOf(startCanonical)}: ${deeper.slice(0, 3).join(', ')}${deeper.length > 3 ? `, and ${deeper.length - 3} more` : ''}. ` +
        'One that has a baseline is checked all the same. To check them, raise discover.maxDepth, or list your pages under routes',
    );
  }

  if (routes.length === 1 && leftOut.size + excluded.size + outside.size === 0 && maxDepth > 0 && maxRoutes > 1) {
    const start = nameOf(startCanonical);
    const ledBack = [...(found.redirects?.keys() ?? [])].filter((page) => page !== start).length;
    logger.note(
      ledBack > 0
        ? `${plural(ledBack, 'page')} that ${start} links to lead${ledBack === 1 ? 's' : ''} back to it, so it is the only one. If they need a sign-in, set auth.storageState`
        : `${start} links to no other page of your app, so it is the only one. List pages under routes to check more`,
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
