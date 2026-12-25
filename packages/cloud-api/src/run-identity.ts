/**
 * What a run is a run of: the name its baselines and ignored regions are kept under.
 *
 * @module run-identity
 */

import { nameRoutes } from './cli/discovery/page-names.js';
import { baseFolder, hashRoute, isOriginBoundPath, pageUrl, readableName, startPage } from './cli/discovery/story-url.js';
import { withoutSecretParams } from './cli/utils/redact.js';
import type { Monitor } from './db/monitors.js';
import { pageName } from './page-spelling.js';
import type { Opens, Run } from './types.js';

/**
 * The run's project, else its repository, else the origin of its URL. Only the id of a
 * registered project is shared by a team. Every other name is private to one account.
 */
export function runIdentity(run: Pick<Run, 'projectId' | 'github' | 'url'>): string | undefined {
  if (run.projectId) return run.projectId;
  if (run.github?.owner && run.github.repo) return `${run.github.owner}/${run.github.repo}`;
  try {
    const { origin } = new URL(run.url);
    return origin === 'null' ? undefined : origin;
  } catch {
    return undefined;
  }
}

/** Pages of a site are told apart by their whole path. In a project or repository the folder is part of the address. */
const isKeptByOrigin = (run: Pick<Run, 'projectId' | 'github' | 'url'>): boolean => {
  const identity = runIdentity(run);
  return !run.projectId && identity !== undefined && identity.includes('://');
};

/** The path, query and hash of an address. A route cannot have a backslash. */
const pathOf = (address: string): string => {
  const { pathname, search, hash } = new URL(address);
  return (pathname + search + hash).replaceAll('\\', '%5C');
};

/**
 * The path under which the baselines and ignored regions of a page are kept. For a site it is the path that
 * the CLI opens, without secrets: with `https://example.com/shop`, `/cart` is `/shop/cart` and `/` is `/shop`.
 * In a project or repository the folder can be another one each time, such as `/pr-7/`, so there it is the
 * route itself.
 */
export function pagePath(run: Pick<Run, 'projectId' | 'github' | 'url'>, route: string): string {
  if (!isKeptByOrigin(run) || !isOriginBoundPath(route, run.url)) return readableName(route);
  // A page with more than a folder in its address has a name of its own. Older runs called it `/` too, but opened the folder.
  if (route === '/') return baseFolder(run.url) ? readableName(new URL(run.url).pathname) : '/';
  return pageName(pathOf(pageUrl(run.url, route)));
}

/** An address as people may see it: without secrets, and without a place in the page. */
const shownAddress = (url: string): string => withoutSecretParams(hashRoute(url) ? url : url.replace(/#.*$/s, ''));

/** An address and pages as they are named everywhere, and what is opened where that differs. */
export interface NamedPages {
  url: string;
  routes: string[];
  opens?: Opens;
}

/** The pages without repeats, with `/` for the page that the address leads to. Of two spellings the first one is opened. */
export function listPages(url: string, paths: readonly string[]): string[] {
  const start = readableName(startPage(url));
  const pages = new Map<string, string>();
  for (const path of paths) {
    const name = readableName(path);
    const page = name === start ? '/' : name;
    if (!pages.has(page)) pages.set(page, page === '/' ? '/' : path);
  }
  return [...pages.values()];
}

/** Names the pages as the CLI does. Two that only differ in a secret get names of their own. */
export function namePages(address: string, paths: readonly string[]): NamedPages {
  const asked = URL.canParse(address) ? listPages(address, paths) : [...paths];
  // Only something that was stored by hand.
  if (!URL.canParse(address) || !asked.every((path) => isOriginBoundPath(path, address))) return { url: address, routes: asked };
  const start = startPage(address);
  const routes = nameRoutes(asked.map((path) => ({ path: path === '/' ? start : path })), address).map(({ path }) => path);
  const url = shownAddress(address);
  const isSame = url === address && asked.every((path, i) => path === '/' || path === routes[i]);
  return { url, routes, ...(isSame ? {} : { opens: { url: address, paths: asked } }) };
}

/** A stored monitor with the names of its pages. */
export function namedMonitor(monitor: Monitor): Monitor {
  return { ...monitor, ...namePages(monitor.url, monitor.routes) };
}

/**
 * The address and pages of a new run. `https://example.com/pricing` without routes is the page `/pricing`
 * of its site. Runs of a site keep the origin and whole paths, so that its pages have separate baselines.
 */
export function pagesOfRun<T extends { path: string }>(
  run: Pick<Run, 'projectId' | 'github' | 'url'>,
  asked: T[] | undefined,
): { url: string; routes: Array<T | { path: string }>; opens?: Opens } {
  const { origin, pathname, search, hash } = new URL(run.url);
  const bySite = isKeptByOrigin(run);
  const address = bySite && (pathname !== '/' || search || hash) ? origin : run.url;
  const opened = (path: string) => (bySite ? pathOf(pageUrl(run.url, path)) : (listPages(run.url, [path])[0] ?? path));
  const pages = new Map<string, { path: string; route: T | { path: string } }>();
  for (const route of asked ?? [{ path: '/' }]) {
    const path = opened(route.path);
    const page = readableName(path);
    if (!pages.has(page)) pages.set(page, { path, route });
  }
  const named = namePages(address, [...pages.values()].map(({ path }) => path));
  return {
    url: named.url,
    routes: [...pages.values()].map(({ route }, i) => ({ ...route, path: named.routes[i]! })),
    ...(named.opens ? { opens: named.opens } : {}),
  };
}
