/**
 * The names of pages whose addresses hold a secret, such as `/invite?token=…`.
 *
 * @module discovery/page-names
 */

import { createHash } from 'node:crypto';
import type { Route } from '../core/types.js';
import { withoutSecretParams } from '../utils/redact.js';
import { isHttpUrl, pageUrl } from './story-url.js';

/**
 * Leaves secret parameters out of the path of a route, because the path becomes the name of its baseline
 * and goes into git, reports and comments. The page is still opened with them, at `address`.
 * Of pages that only a secret tells apart, the later ones get a short hash, so that each keeps its baseline.
 */
export function nameRoutes(routes: Route[], baseUrl: string): Route[] {
  const taken = new Map(routes.filter(({ path }) => withoutSecretParams(path) === path).map(({ path }) => [path, path]));
  return routes.map((route) => {
    let name = withoutSecretParams(route.path);
    if (name === route.path) return route;
    if ((taken.get(name) ?? route.path) !== route.path) {
      name += `${name.includes('#') ? '-' : '#'}${createHash('sha256').update(route.path).digest('hex').slice(0, 8)}`;
    }
    taken.set(name, route.path);
    return {
      ...route,
      path: name,
      ...(route.label === undefined ? {} : { label: route.label === route.path ? name : route.label }),
      // A monitored page is a whole address already.
      address: isHttpUrl(route.path) ? route.path : pageUrl(baseUrl, route.path, route.discoveredVia),
    };
  });
}
