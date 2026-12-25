/** Route discovery shared by a pixel run, a baseline write, and judge mode. */

import type {
  CaptureRunnerName,
  FrontguardConfig,
  Route,
  RouteEntry,
} from './types.js';
import { loadSibling } from '../cli/load-sibling.js';
import type * as Crawler from '../discovery/crawler.js';
import type * as Filesystem from '../discovery/filesystem.js';
import { excludeSetting, isLeftOut, NOTHING_LEFT } from '../discovery/left-out.js';
import type * as Storybook from '../discovery/storybook.js';
import type * as Ladle from '../discovery/ladle.js';
import type * as Histoire from '../discovery/histoire.js';
import { nameRoutes } from '../discovery/page-names.js';
import { pageUrl, readableName, startPage } from '../discovery/story-url.js';
import {
  comparedRunner,
  selectedCaptureRunner,
  warnIfCaptureRunnerChanged,
} from '../discovery/capture-runner.js';
import { sharedBaselineFile } from './config.js';
import { SetupError } from './pipeline-errors.js';
import { Discovery, noStoryLeft, RUNNER_NAMES } from './pipeline-pages.js';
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
  const others = routes.map(({ path }) => path).filter((path) => path !== second);
  const via = routes.find(({ path }) => path === second)?.discoveredVia;
  return new SetupError(
    `${first} and ${second} would share one baseline file (${clash.file}), so one would be compared with a picture of the other.\n` +
      (via === 'crawl' || via === 'filesystem'
        ? `Leave one of them out, such as with ${excludeSetting(second!, others, config)}, or list the pages to check under routes.`
        : `Leave one of them out${via === 'config' ? ' of routes' : ''}.`),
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

const loadCrawler = () => loadSibling<typeof Crawler>('crawler', 'discovery/crawler');

/** The stories of a runner. Its server, when there is one, becomes `baseUrl`, because story paths belong to it. */
async function discoverStories(runner: CaptureRunnerName, config: FrontguardConfig, seen: Discovery): Promise<Route[]> {
  warnIfCaptureRunnerChanged(runner, config);
  const found =
    runner === 'storybook'
      ? await (await loadSibling<typeof Storybook>('storybook', 'discovery/storybook')).discoverStorybookRoutesForConfig(config)
      : runner === 'ladle'
        ? await (await loadSibling<typeof Ladle>('ladle', 'discovery/ladle')).discoverLadleRoutesForConfig(config)
        : await (await loadSibling<typeof Histoire>('histoire', 'discovery/histoire')).discoverHistoireRoutesForConfig(config);
  if (found) {
    seen.stories = new Set(found.known.map(readableName));
    seen.storiesLeftOut = found.leftOut && new Map([...found.leftOut].map(([story, why]) => [readableName(story), why]));
  }
  if (!found?.routes.length) return [];
  if (found.baseUrl) config.baseUrl = found.baseUrl;
  logger.info(
    `${RUNNER_NAMES[runner]} discovery returned ${plural(found.routes.length, 'route')}` +
      (found.baseUrl ? ` (baseUrl → ${found.baseUrl})` : ''),
  );
  return found.routes.map((route) => ({ ...route, path: readableName(route.path) }));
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

const someOf = (pages: string[]): string => pages.slice(0, 3).join(', ') + (pages.length > 3 ? ', …' : '');

/** The one place that decides which of the found pages are checked, by the names that their baselines have. */
function withoutExcluded(routes: Route[], config: FrontguardConfig, found: Discovery): Route[] {
  const excluded = (found.excluded ??= new Set());
  const kept = routes.filter(({ path }) => !isLeftOut(path, config));
  for (const route of routes) if (!kept.includes(route)) excluded.add(route.path);
  if (kept.length === 0) throw new SetupError(NOTHING_LEFT);
  if (excluded.size > 0) logger.info(`discover.exclude leaves out ${plural(excluded.size, 'page')}: ${someOf([...excluded])}`);
  return kept;
}

function noStories(runner: CaptureRunnerName, config: FrontguardConfig, found: Discovery): SetupError {
  const name = RUNNER_NAMES[runner];
  const settings = config[runner];
  const where = settings?.url ?? (settings && 'dir' in settings ? settings.dir : undefined) ?? config.baseUrl;
  return new SetupError(
    `${found.stories ? `Found no ${name} stories at` : `Could not read the list of ${name} stories from`} ${where}.\n` +
      (config.explicitBaseUrl && config[runner]?.url
        ? `Your config compares stories, so --url has to be the address of ${name}, not of the app.`
        : `Your config compares stories. Start or build ${name}, or remove ${runner} from the config to compare the pages of your app.`),
  );
}

/**
 * Discovers routes using the shared strategy:
 *   1. Explicit routes from config
 *   2. One optional story runner (Storybook, else Ladle, else Histoire)
 *   3. Crawl if `discover.startUrl` is set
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
      const areStories = runner === 'storybook' || stories.some((story) => picked.some((page) => typeof page === 'string' && readableName(page) === story.path));
      if (stories.length > 0 && areStories) {
        // One that is not in the list, or is left out of it, is still a story: the app does not have it.
        return toRouteObjects(picked).map((listed) => {
          const route = { ...listed, path: readableName(listed.path) };
          const story = stories.find(({ path }) => path === route.path);
          if (!story) logger.warn(`${RUNNER_NAMES[runner]} does not list ${route.path}, or your settings leave it out. Opening it anyway`);
          return story ?? { ...route, discoveredVia: runner };
        });
      }
      if (!found.stories) throw noStories(runner, config, found);
      config.baseUrl = appUrl;
    }
    logger.info(`Using ${plural(picked.length, 'configured route')}`);
    const listed = named(toRouteObjects(picked), config);
    const kept = listed.filter(({ path }) => isLeftOut(path, config));
    if (kept.length > 0) logger.info(`Checking ${someOf(kept.map(({ path }) => path))} although discover.exclude names ${kept.length === 1 ? 'it' : 'them'}, because pages listed under routes are always checked`);
    return listed;
  }

  // 2. One optional story runner. Explicit routes above still win. An unset
  //    runner leaves crawl and filesystem discovery unchanged. A directory-only
  //    index does not invent a file URL.
  if (runner) {
    const stories = await discoverStories(runner, config, found);
    if (stories.length > 0) {
      if (config.discover?.exclude.length && !config.discover.startUrl) logger.warn(`discover.exclude does not leave out stories. Use ${runner}.exclude`);
      return stories;
    }
    if (found.storiesLeftOut?.size) throw new SetupError(noStoryLeft(runner));
    // Whatever else answers at baseUrl is not what the config asks for, and comparing it would hide that.
    throw noStories(runner, config, found);
  }

  // 3. Crawl if a start is set. `discover.exclude` alone does not change how the pages are found.
  if (config.discover?.startUrl) {
    const start = config.discover.startUrl;
    logger.info(`Crawling from ${start.startsWith('/') ? pageUrl(config.baseUrl, start) : start}…`);
    found.via = 'crawl';
    return withoutExcluded(await (await loadCrawler()).discoverRoutes(config, found), config, found);
  }

  // 4. Try filesystem, fall back to crawl from '/'
  logger.info('No routes configured — attempting filesystem discovery…');
  const { discoverRoutesFromFilesystem } = await loadSibling<typeof Filesystem>('filesystem', 'discovery/filesystem');
  const fsRoutes = discoverRoutesFromFilesystem(process.cwd());
  if (fsRoutes && fsRoutes.length > 0) {
    logger.info(`Discovered ${fsRoutes.length} route(s) from filesystem`);
    found.via = 'filesystem';
    for (const { path } of fsRoutes) found.withFile.add(readableName(path));
    return withoutMissing(withoutExcluded(named(fsRoutes, config), config, found), config, found);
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
      ...config.discover,
    },
  };
  found.via = 'crawl';
  return withoutExcluded(await (await loadCrawler()).discoverRoutes(crawlConfig, found), config, found);
}
