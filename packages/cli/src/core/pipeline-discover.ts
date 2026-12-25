/** Route discovery shared by a pixel run, a baseline write, and judge mode. */

import type {
  CaptureRunnerName,
  FrontguardConfig,
  Route,
  RouteEntry,
} from './types.js';
import { discoverRoutes, excludeOnly } from '../discovery/crawler.js';
import { discoverRoutesFromFilesystem } from '../discovery/filesystem.js';
import { discoverStorybookRoutesForConfig } from '../discovery/storybook.js';
import { discoverLadleRoutesForConfig } from '../discovery/ladle.js';
import { discoverHistoireRoutesForConfig } from '../discovery/histoire.js';
import { nameRoutes } from '../discovery/page-names.js';
import { pageUrl, startPage } from '../discovery/story-url.js';
import {
  comparedRunner,
  selectedCaptureRunner,
  warnIfCaptureRunnerChanged,
} from '../discovery/capture-runner.js';
import { sharedBaselineFile } from './config.js';
import { SetupError } from './pipeline-errors.js';
import { Discovery, RUNNER_NAMES } from './pipeline-pages.js';
import { fetchFrom } from '../utils/local-https.js';
import { logger } from '../utils/logger.js';
import { plural } from '../utils/text.js';

/**
 * Converts explicit route entries from config into Route objects.
 *
 * Each entry is either a plain path string or a {@link RouteConfig} object
 * carrying per-route `threshold`, `ignore`, and `viewport` overrides. The
 * overrides are copied onto the runtime Route so the compare stage can apply
 * them without re-reading the config.
 */
export function toRouteObjects(entries: RouteEntry[]): Route[] {
  return entries.map((entry) => {
    if (typeof entry === 'string') {
      return {
        path: entry,
        label: entry === '/' ? 'Home' : entry,
        discoveredVia: 'config' as const,
      };
    }
    return {
      path: entry.path,
      label: entry.label ?? (entry.path === '/' ? 'Home' : entry.path),
      discoveredVia: 'config' as const,
      threshold: entry.threshold,
      ignore: entry.ignore,
      viewport: entry.viewport,
      waitForSelector: entry.waitForSelector,
      colorScheme: entry.colorScheme,
      actions: entry.actions,
      freezeTime: entry.freezeTime,
      seedRandom: entry.seedRandom,
      blockUrls: entry.blockUrls,
      mode: entry.mode,
      status: entry.status,
      modes: entry.modes,
    };
  });
}

/**
 * Resolves the effective pixel-diff threshold for a route, preferring the
 * per-route override when present and falling back to the global threshold.
 *
 * @param route           - The route being compared.
 * @param globalThreshold - The global config threshold (fraction 0–1).
 * @returns The threshold to use for this route.
 */
export function resolveThreshold(route: Route, globalThreshold: number): number {
  return typeof route.threshold === 'number' ? route.threshold : globalThreshold;
}

/**
 * Why these routes cannot be compared: one would be checked against the picture of another.
 * A save goes through files, and macOS and Windows see `/Shop` and `/shop` as one file.
 */
export function baselineClash(routes: Route[], config: FrontguardConfig, saving = false): SetupError | undefined {
  const ignoreCase = saving && ['darwin', 'win32'].includes(process.platform);
  const clash = sharedBaselineFile(routes, config, ignoreCase);
  if (!clash) return undefined;
  const [first, second] = clash.paths;
  return new SetupError(
    `${first} and ${second} would share one baseline file (${clash.file}), so one would be compared with a picture of the other.\n` +
      `Leave one of them out, such as with discover.exclude: ${JSON.stringify([excludeOnly(second!, [first!])])}, or list the pages to check under routes.`,
  );
}

/** The pages under the names of their baselines. A page that is there as `/` and by its own name is one page. */
export function named(routes: Route[], config: FrontguardConfig): Route[] {
  const start = config.baseUrl ? startPage(config.baseUrl) : '/';
  const isStart = ({ path, discoveredVia }: Route): boolean => start !== '/' && path === '/' && discoveredVia !== 'crawl';
  const isDouble = routes.some(({ path }) => path === start);
  if (routes.some(isStart)) logger.info(`/ is ${start}, because baseUrl leads there`);
  return nameRoutes(isDouble ? routes.filter((route) => !isStart(route)) : routes, config.baseUrl);
}

/** The stories of a runner. Its server, when there is one, becomes `baseUrl`, because story paths belong to it. */
async function discoverStories(runner: CaptureRunnerName, config: FrontguardConfig, seen: Discovery): Promise<Route[]> {
  warnIfCaptureRunnerChanged(runner, config);
  const found =
    runner === 'storybook'
      ? await discoverStorybookRoutesForConfig(config)
      : runner === 'ladle'
        ? await discoverLadleRoutesForConfig(config)
        : await discoverHistoireRoutesForConfig(config);
  if (found) seen.stories = new Set(found.known);
  if (!found?.routes.length) return [];
  if (found.baseUrl) config.baseUrl = found.baseUrl;
  logger.info(
    `${RUNNER_NAMES[runner]} discovery returned ${plural(found.routes.length, 'route')}` +
      (found.baseUrl ? ` (baseUrl → ${found.baseUrl})` : ''),
  );
  return found.routes;
}

/**
 * Leaves out pages that the app does not have. A file can be one that this app does not serve, and
 * a picture of "not found" would become its baseline. A page behind a login can say the same
 * to somebody who is not signed in, so with `auth` all of them stay.
 */
async function withoutMissing(routes: Route[], config: FrontguardConfig, found: Discovery): Promise<Route[]> {
  if (config.auth) return routes;
  const missing = new Set<Route>();
  const open = [...routes];
  const ask = async (): Promise<void> => {
    for (let route = open.shift(); route; route = open.shift()) {
      try {
        const response = await fetchFrom(pageUrl(config.baseUrl, route.path), {
          signal: AbortSignal.timeout(config.pageTimeout ?? 30_000),
        });
        await response.body?.cancel();
        if (response.status === 404) missing.add(route);
        else if (response.status >= 400) found.failing.add(route.path);
      } catch {
        // The capture says what is wrong with it.
        found.failing.add(route.path);
      }
    }
  };
  await Promise.all([ask(), ask(), ask(), ask()]);
  if (missing.size === 0) return routes;
  if (missing.size === routes.length) {
    throw new SetupError(
      `${config.baseUrl} answers 404 for every page that was found in the project's files.\n` +
        'Check baseUrl, or list the pages to check under routes.',
    );
  }
  for (const { path } of missing) found.leftOut.set(path, 'the app answered HTTP 404');
  logger.warn(
    `Left out ${plural(missing.size, 'page')} that the app answers with 404: ${[...missing].map(({ path }) => path).join(', ')}. ` +
      'To check one anyway, list it under routes.',
  );
  return routes.filter((route) => !missing.has(route));
}

/**
 * Discovers routes using the shared strategy:
 *   1. Explicit routes from config
 *   2. One optional story runner (Storybook, else Ladle, else Histoire)
 *   3. Crawl if discover options are set
 *   4. Filesystem discovery, falling back to crawl from '/'
 *
 * Used by both `runPipeline` and `updateBaselines` to avoid duplication.
 */
export async function discoverAllRoutes(config: FrontguardConfig, found = new Discovery()): Promise<Route[]> {
  const runner = selectedCaptureRunner(config);

  // 1. Explicit routes from config
  if (config.routes && config.routes.length > 0) {
    const picked = config.routes;
    // Stories picked with --routes keep the server and the settings that they have in a full run.
    if (runner && comparedRunner(config)) {
      const appUrl = config.baseUrl;
      const stories = await discoverStories(runner, config, found);
      // `/?story=` can also be a page of the app. A path of Storybook cannot.
      const areStories = runner === 'storybook' || stories.some((story) => picked.includes(story.path));
      if (stories.length > 0 && areStories) {
        // One that is not in the list, or is left out of it, is still a story: the app does not have it.
        return toRouteObjects(picked).map((route) => {
          const story = stories.find(({ path }) => path === route.path);
          if (!story) logger.warn(`${RUNNER_NAMES[runner]} does not list ${route.path}, or your settings leave it out. Opening it anyway`);
          return story ?? { ...route, discoveredVia: runner };
        });
      }
      config.baseUrl = appUrl;
    }
    logger.info(`Using ${plural(picked.length, 'configured route')}`);
    return named(toRouteObjects(picked), config);
  }

  // 2. One optional story runner. Explicit routes above still win. An unset
  //    runner leaves crawl and filesystem discovery unchanged. A directory-only
  //    index does not invent a file URL.
  if (runner) {
    const stories = await discoverStories(runner, config, found);
    if (stories.length > 0) return stories;
    // Whatever else answers there is not what the config asks for, and comparing it would hide that.
    if (config.explicitBaseUrl && config[runner]?.url) {
      throw new SetupError(
        `Found no ${RUNNER_NAMES[runner]} stories at ${config[runner].url}.\n` +
          `Your config compares stories, so --url has to be the address of ${RUNNER_NAMES[runner]}, not of the app.`,
      );
    }
    logger.warn(`${RUNNER_NAMES[runner]} configured but no stories were discovered — falling through to other strategies`);
  }

  // 3. Crawl if discover options are set
  if (config.discover) {
    const start = config.discover.startUrl ?? '/';
    logger.info(`Crawling from ${start.startsWith('/') ? pageUrl(config.baseUrl, start) : start}…`);
    found.via = 'crawl';
    return discoverRoutes(config, found);
  }

  // 4. Try filesystem, fall back to crawl from '/'
  logger.info('No routes configured — attempting filesystem discovery…');
  const fsRoutes = discoverRoutesFromFilesystem(process.cwd());
  if (fsRoutes && fsRoutes.length > 0) {
    logger.info(`Discovered ${fsRoutes.length} route(s) from filesystem`);
    found.via = 'filesystem';
    for (const { path } of fsRoutes) found.withFile.add(path);
    return named(await withoutMissing(fsRoutes, config, found), config);
  }

  // 5. Fall back: crawl from baseUrl
  logger.info(`Filesystem discovery found nothing — crawling from ${pageUrl(config.baseUrl, '/')}`);
  const crawlConfig: FrontguardConfig = {
    ...config,
    discover: {
      startUrl: '/',
      maxDepth: 3,
      maxRoutes: 50,
      exclude: [],
    },
  };
  found.via = 'crawl';
  return discoverRoutes(crawlConfig, found);
}
