/**
 * What a run is a run of: the name its baselines and ignored regions are kept under.
 *
 * @module run-identity
 */

import { distinct } from './page-selection.js';
import type { Run } from './types.js';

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

/**
 * The path under which the baselines and ignored regions of a page are kept. For a site it is the path that
 * the CLI opens (`pageUrl` in packages/cli): with `https://example.com/shop`, `/cart` is `/shop/cart` and
 * `/` is `/shop`. In a project or repository the folder can be another one each time, such as `/pr-7/`,
 * so there it is the route itself.
 */
export function pagePath(run: Pick<Run, 'projectId' | 'github' | 'url'>, route: string): string {
  if (!isKeptByOrigin(run)) return route;
  const base = new URL(run.url);
  const folder = base.pathname.replace(/\/(?:[^/]*\.html?)?$/i, '');
  if (!folder) return route;
  const page = new URL(route, base);
  if (page.pathname !== folder && !page.pathname.startsWith(`${folder}/`)) {
    page.pathname = page.pathname === '/' ? base.pathname : folder + page.pathname;
  }
  return page.pathname + page.search + page.hash;
}

/**
 * The page behind the `#` of an address, for an app that keeps its routes there: `/#/pricing` for
 * `https://example.com/#/pricing`, and the same with `#!/`. Other hashes lead to a place in the page,
 * and `#/` alone is its start page.
 */
function hashPage(url: string): string | undefined {
  const { hash } = new URL(url);
  return /^#!?\/./.test(hash) ? `/${hash}` : undefined;
}

/** `/` stands for the address itself, so with `https://example.com/#/pricing` it is the page `/#/pricing`. */
const startPage = (url: string, path: string): string => (path === '/' ? (hashPage(url) ?? path) : path);

/** What `/` is for a monitor: `/?plan=pro` for `https://example.com/pricing?plan=pro`. The CLI adds the folder. */
function monitoredPage(url: string): string {
  const page = `/${new URL(url).search}${hashPage(url)?.slice(1) ?? ''}`;
  // A route cannot have a backslash.
  return page.replaceAll('\\', '%5C');
}

/** The pages of a monitor. After a change of its address, `/` is the page of the new one (`before` is the old one). */
export function pagesOfMonitor(url: string, routes: readonly string[], before = url): string[] {
  const old = monitoredPage(before);
  const isOld = (path: string) => path === '/' || (/^\/[?#]/.test(path) && monitoredPage(new URL(path, before).href) === old);
  return distinct(routes.map((path) => (isOld(path) ? monitoredPage(url) : path)));
}

/**
 * The address and pages of a new run. `https://example.com/pricing` without routes is the page `/pricing`
 * of its site, and not the start page of a folder.
 */
export function pagesOfRun<T extends { path: string }>(
  run: Pick<Run, 'projectId' | 'github' | 'url'>,
  routes: T[] | undefined,
): { url: string; routes: Array<T | { path: string }> } {
  const { origin, pathname, search } = new URL(run.url);
  const bySite = isKeptByOrigin(run);
  const whole = (path: string) => (bySite ? pagePath(run, startPage(run.url, path)) : startPage(run.url, path));
  const page = bySite ? pathname + search + (hashPage(run.url)?.slice(1) ?? '') : whole('/');
  const asked = routes?.map((route) => ({ ...route, path: whole(route.path) })) ?? [{ path: page }];
  return {
    url: !bySite || (pathname === '/' && !search && !hashPage(run.url)) ? run.url : origin,
    routes: asked.filter(({ path }, i) => asked.findIndex((other) => other.path === path) === i),
  };
}
