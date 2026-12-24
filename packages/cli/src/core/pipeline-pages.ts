/**
 * Which pages a run checks beyond the ones it finds, and what an answer such as 404 means for a page.
 *
 * A page with a baseline is checked until somebody prunes it. A page that breaks often loses its links or
 * its file too, so a run that only looked at what it finds would pass.
 */

import type { BaselineManifest, FrontguardConfig, Route, RunResult, ScreenshotResult } from './types.js';
import { resolveRouteModes } from './config.js';
import { isExcluded } from '../discovery/crawler.js';
import { baseFolder, isHttpUrl, isInFolder, isOriginBoundPath, pageUrl, startPage } from '../discovery/story-url.js';
import { shotsFromManifest } from '../storage/prune-baselines.js';
import type { ProjectFolder } from '../storage/project-folder.js';
import { CLI_COMMAND, plural } from '../utils/text.js';
import { logger } from '../utils/logger.js';

/** What `discoverAllRoutes` learns besides the pages. */
export class Discovery {
  /** How the app was searched. Absent when the config lists its pages, or compares stories. */
  via?: 'crawl' | 'filesystem';
  /** Pages that were found but are not checked, and why. */
  readonly leftOut = new Map<string, string>();
}

const isGone = (status: number): boolean => status === 404 || status === 410;

/** True for a page that Frontguard found by itself. Nobody has said that it exists. */
const wasFound = ({ discoveredVia }: Route): boolean => discoveredVia === 'crawl' || discoveredVia === 'filesystem';

/**
 * True when a search of this app could have saved the baseline of `page`. Other baselines are of
 * `frontguard monitor`, of stories, of another app, or of an address that this one replaces.
 */
export function isFoundPage(
  page: string,
  manifest: BaselineManifest,
  config: Pick<FrontguardConfig, 'baseUrl'>,
  via: 'crawl' | 'filesystem',
  folder?: ProjectFolder,
): boolean {
  if (isHttpUrl(page) || !isOriginBoundPath(page, config.baseUrl)) return false;
  const entry = manifest.routes[page];
  if (folder?.isElsewhere(entry?.folder)) return false;
  const runners = Object.values(entry?.snapshots ?? {}).map(({ fingerprint }) => fingerprint?.captureRunner ?? 'routes');
  if (runners.some((runner) => runner !== 'routes')) return false;
  if (via === 'filesystem') return page !== '/' || startPage(config.baseUrl) === '/';
  return isInFolder(new URL(page, config.baseUrl).pathname, baseFolder(config.baseUrl));
}

/** True when `discover.exclude` leaves out `page`. */
export function isLeftOutByConfig(page: string, config: Pick<FrontguardConfig, 'baseUrl' | 'discover'>): boolean {
  return isExcluded(pageUrl(config.baseUrl, page, 'crawl'), config.discover?.exclude ?? []);
}

/** The pages with a baseline for the sizes, browsers and modes of this run that the search did not find. */
export function lostPages(
  routes: readonly Route[],
  manifest: BaselineManifest | null,
  config: FrontguardConfig,
  found: Discovery,
  folder: () => ProjectFolder | undefined,
): Route[] {
  const { via } = found;
  if (!via || !manifest?.routes) return [];
  const known = new Set(routes.map(({ path }) => path));
  const saved = new Set<string>();
  for (const { route, viewport, browser, mode } of shotsFromManifest(manifest)) {
    if (known.has(route) || !config.viewports.includes(viewport) || !config.browsers.some((name) => name === browser)) continue;
    if (resolveRouteModes(route, config.modes).some(({ name }) => (name ?? '') === (mode ?? ''))) saved.add(route);
  }
  if (saved.size === 0) return [];
  const mine = folder();
  const lost = [...saved].filter((page) => isFoundPage(page, manifest, config, via, mine) && !isLeftOutByConfig(page, config));
  for (const page of lost) found.leftOut.delete(page);
  if (lost.length > 0) logger.info(`Also checking ${plural(lost.length, 'page')} that ${lost.length === 1 ? 'has a baseline but was' : 'have a baseline but were'} not found: ${lost.join(', ')}`);
  return lost.map((path) => ({ path, label: path, discoveredVia: via }));
}

/** `routes` as a plugin gave them back. When it added one of `lost` itself, its settings win. */
export function withoutDoubles(routes: Route[], lost: readonly Route[]): Route[] {
  if (lost.length === 0) return routes;
  const own = new Set(routes.filter((route) => !lost.includes(route)).map(({ path }) => path));
  return routes.filter((route) => !lost.includes(route) || !own.has(route.path));
}

/** A page that nobody listed, has no baseline, and does not exist: a link that leads nowhere. */
export function isDeadLink({ httpStatus, route }: ScreenshotResult, hasBaseline: boolean): boolean {
  return httpStatus !== undefined && isGone(httpStatus) && !hasBaseline && wasFound(route);
}

/** What is wrong with a page that answered, but not with the status that it should have. */
export function statusProblem(route: Route, status: number): string {
  const what = `The page answered HTTP ${status}.`;
  if (route.status !== undefined) return `The page answered HTTP ${status}, and its route has status: ${route.status}.`;
  if (status === 401 || status === 403) return `${what} If it needs a login, set auth.storageState.`;
  if (route.discoveredVia === 'monitor') return what;
  const prune = `run \`${CLI_COMMAND} prune-baselines --apply\``;
  if (wasFound(route)) return isGone(status) ? `${what} If it is gone on purpose, ${prune}.` : what;
  const gone = isGone(status) ? ` If it is gone on purpose, take it out of routes and ${prune}.` : '';
  return `${what}${gone} If it should answer like this, set status: ${status} on its route.`;
}

/**
 * True when a listed page may pass with an answer such as 404: it still looks like its baseline, so
 * the answer is nothing new. Some hosts send every page of an app with 404, and the page is fine.
 */
export function mayPassWithStatus(route: Route): boolean {
  return route.status === undefined && !wasFound(route);
}

/** Puts the pages that were not checked on the result. */
export function noteNotChecked(result: RunResult, unreached: readonly string[], leftOut: ReadonlyMap<string, string>): void {
  const pages = new Set([...unreached, ...leftOut.keys()]);
  if (pages.size > 0) result.notChecked = [...pages];
  if (leftOut.size > 0) result.notCheckedReasons = Object.fromEntries(leftOut);
}
