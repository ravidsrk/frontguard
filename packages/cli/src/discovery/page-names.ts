/**
 * What a page is called: the name of its baseline, in reports and in comments. Every command that
 * compares a page of the config with a saved baseline has to take the name from here.
 *
 * @module discovery/page-names
 */

import { createHash } from 'node:crypto';
import type { Route, RouteEntry } from '../core/types.js';
import { withoutSecretParams } from '../utils/redact.js';
import { isHttpUrl, pageUrl, readableName, slashForms, startPage } from './story-url.js';

/**
 * Names the pages, in the same order. `/` gets a name of its own when `baseUrl` leads to more than a folder.
 *
 * A path of another page can hold a secret, such as `/invite?token=…`. It is left out, because the name goes
 * into git, reports and comments. The page is still opened with it, at `address`. Pages that only
 * a secret tells apart each get a short hash, whatever order they come in, so that each keeps its baseline.
 */
export function nameRoutes(routes: Route[], baseUrl: string): Route[] {
  const start = baseUrl ? startPage(baseUrl) : '/';
  /** The paths that have each name. */
  const sharing = new Map<string, Set<string>>();
  for (const { path } of routes) {
    const name = readableName(withoutSecretParams(path));
    sharing.set(name, (sharing.get(name) ?? new Set()).add(readableName(path)));
  }
  return routes.map((route) => {
    // The crawler has read the whole path from the address.
    if (route.path === '/' && start !== '/' && route.discoveredVia !== 'crawl') return { ...route, path: start };
    const path = readableName(route.path);
    let name = readableName(withoutSecretParams(route.path));
    if (name === path) return path === route.path ? route : { ...route, path, ...(route.label === route.path ? { label: path } : {}) };
    if (sharing.get(name)!.size > 1) {
      name += `${name.includes('#') ? '-' : '#'}${createHash('sha256').update(route.path).digest('hex').slice(0, 8)}`;
    }
    return {
      ...route,
      path: name,
      ...(route.label === undefined ? {} : { label: route.label === route.path ? name : route.label }),
      // A monitored page is a whole address already.
      address: isHttpUrl(route.path) ? route.path : pageUrl(baseUrl, route.path, route.discoveredVia),
    };
  });
}

/** The name of a page before its hash, when it has one. */
export const nameWithoutHash = (name: string): string => /^(.+)[#-][0-9a-f]{8}$/.exec(name)?.[1] ?? name;

/** The names of the pages that a config lists, in the same order. */
export function routeNames(entries: readonly RouteEntry[], baseUrl: string): string[] {
  const routes = entries.map((entry): Route => ({ path: typeof entry === 'string' ? entry : entry.path, discoveredVia: 'config' }));
  return nameRoutes(routes, baseUrl).map(({ path }) => path);
}

/** The entries of a config that `page` means, by the path in the config or by the name in a report, and their names. */
export function entriesNamed(entries: readonly RouteEntry[], page: string, baseUrl: string): { entry: RouteEntry; name: string }[] {
  const names = routeNames(entries, baseUrl);
  const named = entries.map((entry, i) => ({ entry, name: names[i]! }));
  const pick = (wanted: string) => named.filter(({ entry, name }) => wanted === name || wanted === readableName(typeof entry === 'string' ? entry : entry.path));
  const [exact, other] = slashForms(readableName(page)).map(pick);
  return exact!.length > 0 ? exact! : other ?? [];
}
