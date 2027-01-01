/**
 * Playwright-based rendering engine for Frontguard.
 *
 * Captures full-page screenshots across multiple browser engines, viewports,
 * and routes in parallel using a configurable worker pool.
 *
 * @module render/playwright
 */

import {
  chromium,
  firefox,
  webkit,
  type Browser,
  type BrowserContext,
  type Page,
} from 'playwright';
import type {
  FrontguardConfig,
  Route,
  ScreenshotResult,
  BrowserEngine,
  CaptureModeConfig,
} from '../core/types.js';
import { resolveRouteModes } from '../core/config.js';
import { defaultWorkers } from '../core/default-workers.js';
import {
  isDeadHostError,
  isMissingBrowserError,
  isOutOfMemoryError,
  MissingBrowserError,
  UnreachableBaseUrlError,
} from '../core/pipeline-errors.js';
import { executeRouteActions } from './route-actions.js';
import { certificateOptions } from '../utils/local-https.js';
import { logger } from '../utils/logger.js';
import { oneLineError, plural, withoutColors } from '../utils/text.js';
import { cropToMaxHeight, pngHeight, hiddenInside, tallerThanAPng } from './crop.js';
import { canonicalize } from '../discovery/canonical.js';
import { routeUrl } from '../discovery/story-url.js';
import { STORYBOOK_READY_SCRIPT } from '../discovery/storybook.js';
import { captureStableScreenshot } from './stability.js';
import {
  matchesBlockedUrl,
  resolveFreezeTimestamp,
} from './chromium-args.js';
import { launchBrowser } from './launch.js';
import {
  addCss,
  coverRectsInPage,
  freezeTimeBeforeLoad,
  hideIgnored,
  loadLazyPictures,
  seedRandomBeforeLoad,
} from './page-scripts.js';
export { matchesBlockedUrl, resolveFreezeTimestamp };
import {
  coverPage,
  redactSensitiveDomHtml,
  resolveRedactSelectors,
  scrubPage,
} from './redaction.js';
import { loadSibling } from '../cli/load-sibling.js';
import type * as HiddenParts from './hidden-parts.js';
import { extractDomElementBoxes } from './dom-elements.js';
import { measureHorizontalOverflow } from './horizontal-overflow.js';
import {
  CAPTURE_DEVICE_SCALE_FACTOR,
  CAPTURE_SCREENSHOT_OPTIONS,
} from '../core/fingerprint.js';

export interface CaptureEnvironmentProbe {
  colorScheme?: string;
  reducedMotion?: string;
  forcedColors?: string;
  contrast?: string;
  devicePixelRatio?: number;
  language?: string;
  timeZone?: string;
  timeZoneMatches?: boolean;
}

export class CaptureEnvironmentMismatchError extends Error {
  readonly mismatches: string[];
  constructor(routePath: string, modeName: string | undefined, mismatches: string[]) {
    const modeLabel = modeName ? ` [mode=${modeName}]` : '';
    super(
      `Capture environment probe mismatch on ${routePath}${modeLabel}: ${mismatches.join('; ')}`,
    );
    this.name = 'CaptureEnvironmentMismatchError';
    this.mismatches = mismatches;
  }
}

export async function probeCaptureEnvironment(
  page: Pick<Page, 'evaluate'>,
  expected: CaptureModeConfig & { devicePixelRatio?: number },
  routePath = '/',
  modeName?: string,
): Promise<CaptureEnvironmentProbe | null> {
  if (typeof page.evaluate !== 'function') return null;
  let probe: unknown;
  try {
    probe = await page.evaluate((zone) => ({
      colorScheme: window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
      reducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 'reduce'
        : 'no-preference',
      forcedColors: window.matchMedia('(forced-colors: active)').matches ? 'active' : 'none',
      contrast: window.matchMedia('(prefers-contrast: more)').matches
        ? 'more'
        : window.matchMedia('(prefers-contrast: less)').matches
          ? 'less'
          : 'no-preference',
      devicePixelRatio: window.devicePixelRatio,
      language: navigator.language,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      // A zone can have several names: the browser says Asia/Calcutta for Asia/Kolkata. Clocks tell.
      ...(zone
        ? {
            timeZoneMatches: Array.from({ length: 12 }, (_, month) => new Date(Date.UTC(2026, month, 15))).every(
              (date) => date.toLocaleString('en-US') === date.toLocaleString('en-US', { timeZone: zone }),
            ),
          }
        : {}),
    }), expected.timezoneId);
  } catch {
    return null;
  }
  if (!probe || typeof probe !== 'object') return null;
  const actual = probe as CaptureEnvironmentProbe;
  const mismatches: string[] = [];

  if (
    expected.colorScheme &&
    typeof actual.colorScheme === 'string' &&
    actual.colorScheme !== expected.colorScheme
  ) {
    mismatches.push(`colorScheme expected ${expected.colorScheme}, got ${actual.colorScheme}`);
  }
  if (
    expected.reducedMotion &&
    typeof actual.reducedMotion === 'string' &&
    actual.reducedMotion !== expected.reducedMotion
  ) {
    mismatches.push(
      `reducedMotion expected ${expected.reducedMotion}, got ${actual.reducedMotion}`,
    );
  }
  if (
    expected.forcedColors &&
    typeof actual.forcedColors === 'string' &&
    actual.forcedColors !== expected.forcedColors
  ) {
    mismatches.push(`forcedColors expected ${expected.forcedColors}, got ${actual.forcedColors}`);
  }
  if (
    expected.contrast &&
    typeof actual.contrast === 'string' &&
    actual.contrast !== expected.contrast
  ) {
    mismatches.push(`contrast expected ${expected.contrast}, got ${actual.contrast}`);
  }
  if (
    expected.devicePixelRatio !== undefined &&
    typeof actual.devicePixelRatio === 'number' &&
    actual.devicePixelRatio !== expected.devicePixelRatio
  ) {
    mismatches.push(
      `devicePixelRatio expected ${expected.devicePixelRatio}, got ${actual.devicePixelRatio}`,
    );
  }
  if (
    expected.locale &&
    typeof actual.language === 'string' &&
    actual.language.toLowerCase() !== expected.locale.toLowerCase()
  ) {
    mismatches.push(`locale expected ${expected.locale}, got ${actual.language}`);
  }
  if (
    expected.timezoneId &&
    typeof actual.timeZone === 'string' &&
    !(actual.timeZoneMatches ?? actual.timeZone === expected.timezoneId)
  ) {
    mismatches.push(`timezoneId expected ${expected.timezoneId}, got ${actual.timeZone}`);
  }

  if (mismatches.length > 0) {
    throw new CaptureEnvironmentMismatchError(routePath, modeName, mismatches);
  }
  return actual;
}

/**
 * Bound for `document.fonts.ready`.
 *
 * The wait used to be unbounded. WebKit can leave the promise pending forever
 * (playwright#42986), and the Chromium headless shell can stall on a font load
 * (playwright#42962). Ten seconds covers a real font fetch. On timeout the
 * route fails and the run exits 2.
 */
export const FONT_READY_TIMEOUT_MS = 10_000;

async function waitForDocumentFonts(page: Page, rpath: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      page.evaluate(() => document.fonts.ready),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(
            new Error(
              `document.fonts.ready timed out after ${FONT_READY_TIMEOUT_MS}ms for route ${rpath}`,
            ),
          );
        }, FONT_READY_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Browser engine map
// ---------------------------------------------------------------------------

const engines = { chromium, firefox, webkit } as const;

// ---------------------------------------------------------------------------
// Internal types
// ---------------------------------------------------------------------------

/** A single unit of work: one route × viewport × mode × browser combination. */
export interface RenderTask {
  route: Route;
  viewport: number;
  browser: BrowserEngine;
  mode?: string;
  modeConfig?: CaptureModeConfig;
}

export type CaptureProgress = (done: number, total: number, task: RenderTask) => void;

/**
 * Expands routes × viewports × modes × browsers into the ordered capture plan.
 */
export function projectCaptureTasks(
  routes: Route[],
  config: Pick<FrontguardConfig, 'viewports' | 'browsers' | 'modes'>,
): RenderTask[] {
  const tasks: RenderTask[] = [];
  for (const route of routes) {
    const viewports =
      route.viewport && route.viewport.length > 0 ? route.viewport : config.viewports;
    const modes = resolveRouteModes(route, config.modes);
    for (const viewport of viewports) {
      for (const mode of modes) {
        for (const browser of config.browsers) {
          const taskRoute: Route = mode.name
            ? {
                ...route,
                mode: mode.name,
                modeConfig: mode.settings,
                ...(mode.settings?.colorScheme ? { colorScheme: mode.settings.colorScheme } : {}),
              }
            : route;
          tasks.push({
            route: taskRoute,
            viewport,
            browser,
            ...(mode.name ? { mode: mode.name, modeConfig: mode.settings } : {}),
          });
        }
      }
    }
  }
  return tasks;
}

/**
 * Computes the projected capture count for a set of routes and config.
 */
export function projectedCaptureCount(
  routes: Route[],
  config: Pick<FrontguardConfig, 'viewports' | 'browsers' | 'modes'>,
): number {
  return projectCaptureTasks(routes, config).length;
}

// ---------------------------------------------------------------------------
// Injected into pages
// ---------------------------------------------------------------------------

/** Freezes animations and transitions. */
const FREEZE_ANIMATIONS_CSS =
  '*,*::before,*::after,*::placeholder{animation-duration:0s!important;animation-delay:0s!important;transition-duration:0s!important;transition-delay:0s!important;}';

/**
 * Runs before the page's own scripts, because browsers report these two only to an observer.
 * Layout shifts count by their worst burst, not by their sum. A burst ends after a second
 * without a shift, and after five seconds at the latest: https://web.dev/articles/cls
 */
const OBSERVE_WEB_VITALS = `{
  window.__fg_entries = performance.getEntriesByType.bind(performance);
  try {
    window.__fg_cls = 0;
    new PerformanceObserver((list) => {
      const entries = list.getEntries();
      if (entries.length) window.__fg_lcp = entries[entries.length - 1].startTime;
    }).observe({ type: 'largest-contentful-paint', buffered: true });
    let burst = 0, first = 0, last = 0;
    new PerformanceObserver((list) => {
      for (const { startTime, value, hadRecentInput } of list.getEntries()) {
        if (hadRecentInput) continue;
        const goesOn = burst > 0 && startTime - last < 1000 && startTime - first < 5000;
        if (!goesOn) first = startTime;
        burst = goesOn ? burst + value : value;
        last = startTime;
        window.__fg_cls = Math.max(window.__fg_cls, burst);
      }
    }).observe({ type: 'layout-shift', buffered: true });
  } catch {}
}`;

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Render screenshots for every route × viewport × browser combination.
 *
 * Browsers are launched once and shared across all tasks for the same engine.
 * `config.workers` tasks run at a time, and a slow page holds up only its own
 * worker. A single page failure never kills the run.
 *
 * @param routes  - Routes to capture
 * @param config  - Frontguard configuration
 * @param onProgress - Called after each capture, whether or not it worked
 * @returns Array of screenshot results (one per task that succeeded or failed gracefully)
 */
export async function renderPages(
  routes: Route[],
  config: FrontguardConfig,
  onProgress?: CaptureProgress,
): Promise<ScreenshotResult[]> {
  const workers = config.workers ?? defaultWorkers();

  // --- Build the full task list ------------------------------------------------
  const tasks = projectCaptureTasks(routes, config);

  if (tasks.length === 0) {
    logger.warn('No render tasks to process — check routes, viewports, and browsers config.');
    return [];
  }

  // Remove duplicate Projected captures log (pipeline-run logs projected count).
  // --- Launch all required browsers once ---------------------------------------
  const browserMap = new Map<BrowserEngine, Browser>();
  const missing: BrowserEngine[] = [];

  for (const engine of config.browsers) {
    try {
      logger.debug(`Launching ${engine}…`);
      const launcher = engines[engine];
      const browser = await launchBrowser(launcher, engine);
      browserMap.set(engine, browser);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (isMissingBrowserError(err)) {
        missing.push(engine);
        logger.debug(message);
      } else if (isOutOfMemoryError(err)) {
        logger.error(`Not enough memory to start ${engine}. Lower \`workers\` in your config, or close other programs.`);
      } else {
        logger.error(`Failed to launch ${engine}: ${message}`);
      }
      // Continue — tasks for this engine will produce error results below.
    }
  }
  if (missing.length > 0) {
    const error = new MissingBrowserError(missing);
    if (browserMap.size === 0) throw error;
    logger.error(error.message.replace('\n', ' '));
  }

  const closeBrowsers = async () => {
    for (const [engine, browser] of browserMap) {
      try {
        await browser.close();
        logger.debug(`Closed ${engine}`);
      } catch {
        // Best-effort close
      }
    }
  };

  // --- Process the tasks: each worker takes the next one as soon as it is free ---
  const outcomes: PromiseSettledResult<ScreenshotResult>[] = [];
  const results: ScreenshotResult[] = [];
  let next = 0;
  let done = 0;
  let stopped: Error | undefined;

  // Results and errors come out in the order of the tasks, whichever page is ready first.
  const report = (): void => {
    for (let outcome = outcomes[results.length]; outcome; outcome = outcomes[results.length]) {
      if (outcome.status === 'fulfilled') {
        results.push(outcome.value);
        continue;
      }
      // Produce an error-state ScreenshotResult so downstream stages can report it
      const task = tasks[results.length];
      const errMsg = outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason);
      logger.error(`${task.route.path} @ ${task.viewport}px in ${task.browser}: ${oneLineError(errMsg)}`);
      results.push(failedCapture(task, `Render error: ${withoutColors(errMsg)}`));
    }
  };

  const capture = async (index: number): Promise<void> => {
    const task = tasks[index];
    const [outcome] = await Promise.allSettled([
      executeTaskWithRetry(task, config, browserMap).finally(() => onProgress?.(++done, tasks.length, task)),
    ]);
    outcomes[index] = outcome;
    if (outcome.status === 'rejected' && outcome.reason instanceof CaptureEnvironmentMismatchError) {
      stopped ??= outcome.reason;
    }
  };

  // Nothing answered, so every other page would fail the same way. Monitored
  // pages can be on different hosts, and a dead one has to reach the alerts.
  const isDead = (index: number): boolean => {
    const outcome = outcomes[index];
    return (
      outcome?.status === 'rejected' &&
      isDeadHostError(String(outcome.reason)) &&
      tasks[index].route.discoveredVia !== 'monitor'
    );
  };

  const first: Promise<void>[] = [];
  const work = async (): Promise<void> => {
    const index = next++;
    first[index] = capture(index);
    await first[index];
    if (isDead(index)) {
      await Promise.all(first);
      if (first.every((_, i) => isDead(i))) stopped ??= new UnreachableBaseUrlError(config.baseUrl);
    }
    if (!stopped) report();
    while (!stopped && next < tasks.length) {
      await capture(next++);
      if (!stopped) report();
    }
  };

  await Promise.all(Array.from({ length: Math.min(workers, tasks.length) }, work));

  await closeBrowsers();
  if (stopped) throw stopped;

  logger.info(`Rendering complete — ${results.filter((r) => r.buffer.length > 0).length}/${tasks.length} succeeded`);
  return results;
}

/** The result of a run in which no page could be captured, all for the same reason. */
export function failedCaptures(
  routes: Route[],
  config: FrontguardConfig,
  reason: Error,
): ScreenshotResult[] {
  return projectCaptureTasks(routes, config).map((task) => failedCapture(task, reason.message));
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** A capture without a picture. Later stages report the message. */
function failedCapture(task: RenderTask, error: string): ScreenshotResult {
  return {
    route: task.route,
    viewport: task.viewport,
    browser: task.browser,
    ...(task.mode ? { mode: task.mode, modeConfig: task.modeConfig } : {}),
    buffer: Buffer.alloc(0),
    domSnapshot: '',
    consoleErrors: [error],
    timestamp: Date.now(),
    duration: 0,
  };
}

/** Changes to a capture that fix verification needs. */
export interface CaptureExtras {
  /** Runs on the new context, before its page opens. */
  prepareContext?: (context: BrowserContext) => Promise<unknown>;
  /** Stylesheets added after the page has loaded. */
  css?: string[];
}

const TIMES = /\b\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?|\b\d{10,}\b/g;

/**
 * Whether the app answers `url` with its start page, and `other`, the same address with or without a last slash,
 * with a page. Some servers, such as Vite's, answer so for an address that they do not have.
 * What differs between two answers for the start page, such as a nonce or a token, does not count, and no time does: a clock
 * can stand still for two answers and go on before the third.
 */
async function isFallback(page: Page, url: string, other: string, config: FrontguardConfig): Promise<boolean> {
  const read = async (address: string): Promise<string | null> => {
    const answer = await page.context().request.get(address, { timeout: config.pageTimeout ?? 30_000 });
    return answer.ok() ? await answer.text() : null;
  };
  try {
    const home = routeUrl(config.baseUrl, { path: '/' });
    const [start, again, own, moved] = (await Promise.all([home, home, url, other].map(read))).map((html) => html?.replace(TIMES, '0').split(/(["'<>\s])/));
    if (!start || !again || !own || !moved) return false;
    const isStart = (html: string[]): boolean =>
      html.length === start.length && html.every((part, i) => part === start[i] || start[i] !== again[i]);
    return isStart(own) && !isStart(moved);
  } catch {
    return false;
  }
}

/**
 * Execute a single render task: open page, navigate, screenshot, close.
 */
export async function executeTask(
  task: RenderTask,
  config: FrontguardConfig,
  browserMap: Map<BrowserEngine, Browser>,
  extras: CaptureExtras = {},
): Promise<ScreenshotResult> {
  const startTime = Date.now();
  const consoleErrors: string[] = [];

  const browser = browserMap.get(task.browser);
  if (!browser) {
    throw new Error(
      `Browser "${task.browser}" is not available — it may have failed to launch.`,
    );
  }

  // --- Create context (handles auth storage state & colorScheme) -------------
  let context: BrowserContext;
  try {
    const contextOptions: Record<string, unknown> = {
      viewport: { width: task.viewport, height: config.viewportHeight ?? 720 },
      ...certificateOptions(config.baseUrl),
    };

    if (config.auth?.storageState) {
      contextOptions.storageState = config.auth.storageState;
    }

    const modeCfg = task.modeConfig ?? task.route.modeConfig;
    const effectiveColorScheme =
      modeCfg?.colorScheme ?? task.route.colorScheme ?? config.colorScheme;
    if (effectiveColorScheme) {
      contextOptions.colorScheme = effectiveColorScheme;
    }
    if (modeCfg?.reducedMotion) {
      contextOptions.reducedMotion = modeCfg.reducedMotion;
    }
    if (modeCfg?.forcedColors) {
      contextOptions.forcedColors = modeCfg.forcedColors;
    }
    if (modeCfg?.contrast) {
      contextOptions.contrast = modeCfg.contrast;
    }
    if (modeCfg?.locale) {
      contextOptions.locale = modeCfg.locale;
    }
    if (modeCfg?.timezoneId) {
      contextOptions.timezoneId = modeCfg.timezoneId;
    }

    context = await browser.newContext(contextOptions);
  } catch (err) {
    throw new Error(
      `Failed to create browser context for ${task.browser} @ ${task.viewport}px: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  let page: Page | undefined;

  try {
    // --- Block noisy third-party URLs if configured --------------------------
    const blockUrls = [...(config.blockUrls ?? []), ...(task.route.blockUrls ?? [])];
    let blockedRequestsCount = 0;
    if (
      blockUrls.length > 0 &&
      typeof (context as { route?: unknown }).route === 'function'
    ) {
      await context.route('**/*', async (route) => {
        try {
          const reqUrl = route.request().url();
          if (matchesBlockedUrl(reqUrl, blockUrls)) {
            blockedRequestsCount++;
            await route.abort('blockedbyclient');
          } else {
            await route.continue();
          }
        } catch {
          // Ignore errors when context/page closes mid-flight
        }
      });
    }

    await extras.prepareContext?.(context);

    // --- Observe LCP & CLS when the perf plugin is active ---------------------
    const hasPerfScript = typeof (config as { _perfScript?: string })._perfScript === 'string';
    // On the context and before the clock, which replaces `performance` with one that lists no requests.
    if (hasPerfScript && typeof (context as { addInitScript?: unknown }).addInitScript === 'function') {
      await context.addInitScript(OBSERVE_WEB_VITALS);
    }
    page = await context.newPage();

    // --- Collect console errors ------------------------------------------------
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });

    // --- Fixed clock and seeded random numbers (must be before navigation) ----
    await freezeTimeBeforeLoad(page, task.route.freezeTime ?? config.freezeTime);
    await seedRandomBeforeLoad(page, task.route.seedRandom ?? config.seedRandom);

    // --- Navigate --------------------------------------------------------------
    let url = routeUrl(config.baseUrl, task.route);
    logger.debug(`Navigating to ${url} [${task.browser} ${task.viewport}px]`);

    const open = async (address: string): Promise<number> =>
      (await page!.goto(address, { waitUntil: 'networkidle', timeout: config.pageTimeout ?? 30_000 }))?.status() ?? 200;
    let status = await open(url);
    if (task.route.eitherSlash) {
      const route = { ...task.route, eitherSlash: undefined, lastSlash: !new URL(url).pathname.endsWith('/') };
      const other = routeUrl(config.baseUrl, route);
      const isGone = [404, 410].includes(status);
      const answer = isGone || (status < 400 && (await isFallback(page, url, other, config))) ? await open(other) : 404;
      if (![404, 410].includes(answer)) {
        // Plugins, `review` and the next run open the page at this address too.
        [url, status, task] = [other, answer, { ...task, route }];
        consoleErrors.length = 0;
      } else if (isGone) {
        // Neither is there. The page of the run is the one that is listed, and a host can draw it and still say 404.
        consoleErrors.length = 0;
        status = await open(url);
      }
    }
    const expected = task.route.status;
    let openedByActions = false;
    let httpStatus = (expected === undefined ? status >= 400 : status !== expected) ? status : undefined;
    const sayStatus = (): void => logger.warn(`Route ${task.route.path} returned HTTP ${status}`);
    // The status in the settings can be the one of the page that the actions lead to.
    const canStillFit = status < 400 && (task.route.actions?.length ?? 0) > 0;
    if (httpStatus !== undefined && !canStillFit) sayStatus();

    // --- Smart render: freeze animations, wait for fonts -----------------------
    if (config.smartRender !== false) {
      await addCss(page, FREEZE_ANIMATIONS_CSS);

      // Wait for web fonts, but do not let a stuck document.fonts.ready hang the run.
      await waitForDocumentFonts(page, task.route.path);
    }

    // An action can lead to another page on purpose, so this looks before them.
    let landed: string | undefined = page.url?.();

    for (const content of extras.css ?? []) await addCss(page, content);

    // --- Optional per-route waitForSelector & pre-capture interaction steps ----
    if (task.route.waitForSelector) {
      await page.waitForSelector(task.route.waitForSelector, {
        state: 'visible',
        timeout: config.pageTimeout ?? 30_000,
      });
    }

    if (task.route.actions && task.route.actions.length > 0) {
      const { opened, loading } = await executeRouteActions(page, task.route.actions, config.pageTimeout ?? 30_000);
      if (loading.length > 0) {
        logger.warn(`${task.route.path} @ ${task.viewport}px: still loads ${loading.join(', ')} after its actions, so the picture can show too little. End the actions with a \`waitForSelector\` step, or put the address in \`blockUrls\``);
      }
      if (opened !== undefined) {
        // A login can answer 401 first.
        if (opened === expected || (expected === undefined && opened < 400)) httpStatus = undefined;
        else if (opened >= 400) {
          httpStatus = opened;
          openedByActions = true;
          logger.warn(`The actions of ${task.route.path} led to a page that returned HTTP ${opened}`);
        }
        // Another document has none of what was added to the first one.
        if (config.smartRender !== false) {
          await addCss(page, FREEZE_ANIMATIONS_CSS);
          await waitForDocumentFonts(page, task.route.path);
        }
        for (const content of extras.css ?? []) await addCss(page, content);
      }
      if (canStillFit && httpStatus === status) sayStatus();
      // They can log in, and the app then goes back to the page.
      if (landed && canonicalize(page.url()) === canonicalize(url)) landed = undefined;
    }

    // --- Storybook integration: wait for play() to complete --------------------
    // When the route was discovered from a Storybook server, the iframe URL
    // boots the preview *and* runs the story's optional `play()` function.
    // We need to wait for that to settle before screenshotting, otherwise we
    // capture pre-interaction state and the test is meaningless.
    if (task.route.discoveredVia === 'storybook') {
      try {
        const sbTimeout = Math.min(config.pageTimeout ?? 30_000, 30_000);
        const result = (await page.evaluate(
          `(${STORYBOOK_READY_SCRIPT})(${sbTimeout})`,
        )) as {
          ready: boolean;
          reason: string;
          elapsedMs: number;
          error?: string;
        };
        if (result.error) {
          logger.warn(
            `The story ${task.route.label ?? task.route.path} @ ${task.viewport}px is broken in Storybook: ${oneLineError(result.error)}. Look at its picture before you save it`,
          );
        }
        logger.debug(
          `Storybook ready (${result.reason}) for ${task.route.path} in ${result.elapsedMs}ms`,
        );
        // Belt-and-braces: a final RAF + tiny settle keeps any post-play
        // re-renders (e.g. focus rings, error boundaries) from being missed.
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))));
        await page.waitForTimeout(50);
      } catch (err) {
        logger.warn(
          `Storybook ready-wait failed for ${task.route.path}: ${(err as Error).message}`,
        );
      }
    }

    // --- Evaluate performance collection script if injected by plugin ----------
    // Before the pictures further down load: a visitor who does not scroll never gets them.
    let perfMetrics: ScreenshotResult['perfMetrics'];
    const perfScript = (config as { _perfScript?: string })._perfScript;
    if (typeof perfScript === 'string' && perfScript.trim().length > 0) {
      const rawPerf = await page.evaluate(perfScript).catch(() => undefined);
      if (
        rawPerf &&
        typeof rawPerf === 'object' &&
        typeof (rawPerf as { pageWeight?: unknown }).pageWeight === 'number'
      ) {
        perfMetrics = rawPerf as ScreenshotResult['perfMetrics'];
      }
    }

    // --- Load what is further down the page ------------------------------------
    const { showHiddenParts } = await loadSibling<typeof HiddenParts>('hidden-parts', 'render/hidden-parts');
    const blank = await showHiddenParts(page);
    if (blank > 0) logger.warn(`${task.route.path} @ ${task.viewport}px: ${plural(blank, 'part')} further down the page ${blank === 1 ? 'is' : 'are'} see-through until a visitor scrolls there, so ${blank === 1 ? 'it is' : 'they are'} not checked`);
    const late = await loadLazyPictures(page, { maxHeight: config.maxHeight, timeout: config.pageTimeout });
    if (late > 0) {
      logger.warn(
        `${task.route.path} @ ${task.viewport}px: ${plural(late, 'picture')} further down the page did not load in time`,
      );
    }

    // --- Apply ignore rules (hide matching elements) ---------------------------
    // Merge global ignore rules with any per-route ignore rules. Per-route
    // rules ADD to the global set, they do not replace it.
    const mergedIgnore = [...(config.ignore ?? []), ...(task.route.ignore ?? [])];
    await hideIgnored(page, mergedIgnore);

    // --- Apply rect-based ignore rules (cover boxes at page coordinates) ------
    const ignoredRects = mergedIgnore.flatMap((r) => (r.rect ? [r.rect] : []));
    if (ignoredRects.length > 0) await page.evaluate(coverRectsInPage, { rects: ignoredRects });

    // --- Apply sensitive input redaction if configured -------------------------
    const redactSelectors = resolveRedactSelectors(config.redactSensitive);
    let redactedCount: number | undefined;
    if (redactSelectors.length > 0) {
      redactedCount = await coverPage(page, redactSelectors);
    }

    // --- Probe matchMedia, devicePixelRatio, language, timeZone before capture -
    const modeSettings = task.modeConfig ?? task.route.modeConfig;
    const expectedColorScheme =
      modeSettings?.colorScheme ?? task.route.colorScheme ?? config.colorScheme;
    await probeCaptureEnvironment(
      page,
      {
        ...modeSettings,
        ...(expectedColorScheme ? { colorScheme: expectedColorScheme } : {}),
        devicePixelRatio: CAPTURE_DEVICE_SCALE_FACTOR,
      },
      task.route.path,
      task.mode ?? task.route.mode,
    );

    // --- Take screenshot (with optional stability convergence or anti-flake) ---
    let screenshotBuffer: Buffer;
    let stabilityMetadata: ScreenshotResult['stability'];
    const antiFlakeRenders = config.antiFlakeRenders ?? 1;

    const tall = await tallerThanAPng(page, config.maxHeight);
    const options = tall ? { ...CAPTURE_SCREENSHOT_OPTIONS, clip: tall.clip } : CAPTURE_SCREENSHOT_OPTIONS;

    if (config.waitForStability) {
      const stabilityOpts =
        typeof config.waitForStability === 'object' ? config.waitForStability : {};
      const stability = await captureStableScreenshot(
        async () => Buffer.from(await page!.screenshot(options)),
        async (ms) => {
          if (typeof page!.waitForTimeout === 'function') {
            await page!.waitForTimeout(ms);
          } else {
            await new Promise((r) => setTimeout(r, ms));
          }
        },
        stabilityOpts,
      );
      screenshotBuffer = stability.buffer;
      stabilityMetadata = {
        settled: stability.settled,
        attempts: stability.attempts,
        unstableRatio: stability.unstableRatio,
        ...(stability.motionClusters.length > 0
          ? { motionClusters: stability.motionClusters }
          : {}),
      };
      if (!stability.settled) {
        const topCluster = stability.motionClusters[0];
        const clusterHint = topCluster
          ? `; top unstable region at (${topCluster.bbox.x},${topCluster.bbox.y} ${topCluster.bbox.width}x${topCluster.bbox.height})`
          : '';
        logger.warn(
          `Route ${task.route.path} did not visually settle after ${stability.attempts} frames (${(stability.unstableRatio * 100).toFixed(2)}% variance${clusterHint})`,
        );
      }
    } else if (antiFlakeRenders > 1) {
      const buffers: Buffer[] = [];
      for (let i = 0; i < antiFlakeRenders; i++) {
        if (i > 0) await page.waitForTimeout(100);
        buffers.push(Buffer.from(await page.screenshot(options)));
      }
      screenshotBuffer = findConsensusScreenshot(buffers);
      logger.debug(`Anti-flake: took ${antiFlakeRenders} renders for ${task.route.path}`);
    } else {
      screenshotBuffer = Buffer.from(await page.screenshot(options));
    }

    // --- Crop to maxHeight if configured ---------------------------------------
    let truncatedHeight: number | undefined;
    const hiddenBelow = await hiddenInside(page);
    if (config.maxHeight && config.maxHeight > 0) {
      const pageHeight = tall?.height ?? pngHeight(screenshotBuffer);
      if (pageHeight > config.maxHeight) truncatedHeight = pageHeight;
      screenshotBuffer = Buffer.from(await cropToMaxHeight(screenshotBuffer, config.maxHeight));
    }

    // Same settled page as the screenshot, before other words change its width. A measurement failure stays unreported.
    const hx = await measureHorizontalOverflow(page);

    // --- Extract spatial DOM element bounding boxes for diff attribution ------
    const domElements = await extractDomElementBoxes(page);

    // --- Scrub sensitive DOM nodes BEFORE capturing HTML or element previews ---
    await scrubPage(page, redactSelectors);

    // --- Capture DOM snapshot (with optional sensitive attribute scrubbing) ----
    const rawDomSnapshot = await page.content();
    const domSnapshot =
      redactSelectors.length > 0 ? redactSensitiveDomHtml(rawDomSnapshot) : rawDomSnapshot;

    const duration = Date.now() - startTime;
    logger.debug(`Captured ${task.route.path} [${task.browser} ${task.viewport}px] in ${duration}ms`);

    return {
      route: task.route,
      viewport: task.viewport,
      browser: task.browser,
      ...(task.mode ?? task.route.mode
        ? {
            mode: task.mode ?? task.route.mode,
            modeConfig: task.modeConfig ?? task.route.modeConfig,
          }
        : {}),
      buffer: screenshotBuffer,
      domSnapshot,
      consoleErrors,
      timestamp: Date.now(),
      duration,
      ...(redactedCount !== undefined ? { redactedCount } : {}),
      ...(truncatedHeight !== undefined ? { truncatedHeight } : {}),
      ...(hiddenBelow > 0 ? { hiddenBelow } : {}),
      ...(stabilityMetadata !== undefined ? { stability: stabilityMetadata } : {}),
      ...(domElements.length > 0 ? { domElements } : {}),
      ...(hx ? { horizontalOverflow: hx } : {}),
      ...(perfMetrics ? { perfMetrics } : {}),
      ...(httpStatus !== undefined ? { httpStatus, ...(openedByActions ? { openedByActions } : {}) } : {}),
      ...(landed && canonicalize(landed) !== canonicalize(url) ? { landed } : {}),
      ...(blockUrls.length > 0 || blockedRequestsCount > 0 ? { blockedRequestsCount } : {}),
    };
  } catch (err) {
    if (!isOutOfMemoryError(err)) throw err;
    throw new Error(
      `The browser ran out of memory on ${task.route.path} @ ${task.viewport}px (${task.browser}). ` +
        'Lower `workers` or `maxHeight` in your config, or close other programs.',
      { cause: err },
    );
  } finally {
    // Always close the context (and its page) to free resources
    try {
      await context.close();
    } catch {
      // Best-effort cleanup
    }
  }
}

/**
 * Execute a render task with optional retries on failure.
 */
async function executeTaskWithRetry(
  task: RenderTask,
  config: FrontguardConfig,
  browserMap: Map<BrowserEngine, Browser>,
): Promise<ScreenshotResult> {
  const renderRetries = config.renderRetries ?? 0;
  for (let attempt = 0; attempt <= renderRetries; attempt++) {
    try {
      const shot = await executeTask(task, config, browserMap);
      if ((shot.httpStatus ?? 0) < 500 || attempt === renderRetries) return shot;
      logger.warn(`Render retry ${attempt + 1}/${renderRetries} for ${task.route.path}: it answered HTTP ${shot.httpStatus}`);
    } catch (err) {
      if (err instanceof CaptureEnvironmentMismatchError || attempt === renderRetries) throw err;
      const message = err instanceof Error ? err.message : String(err);
      logger.warn(`Render retry ${attempt + 1}/${renderRetries} for ${task.route.path}: ${message}`);
    }
  }
  // Unreachable, but TypeScript needs it
  throw new Error('Unreachable');
}

/**
 * Find the consensus screenshot from multiple renders.
 *
 * Fast path: if all buffers are byte-identical, return the first.
 * Slow path: pairwise comparison to find the frame matching the most others.
 */
function findConsensusScreenshot(buffers: Buffer[]): Buffer {
  if (buffers.length <= 1) return buffers[0];

  // Fast path: check if all buffers are identical
  const allIdentical = buffers.every((b) => b.equals(buffers[0]));
  if (allIdentical) {
    logger.debug(`Anti-flake: all ${buffers.length} renders identical (consensus reached, 0px variance)`);
    return buffers[0];
  }

  // Slow path: group identical buffers and return the most common one
  const groups: { buffer: Buffer; count: number }[] = [];
  for (const buf of buffers) {
    const existing = groups.find((g) => g.buffer.equals(buf));
    if (existing) {
      existing.count++;
    } else {
      groups.push({ buffer: buf, count: 1 });
    }
  }

  groups.sort((a, b) => b.count - a.count);
  logger.debug(`Anti-flake: ${buffers.length} renders, ${groups.length} unique frames, consensus group has ${groups[0].count} matches`);
  return groups[0].buffer;
}

export { executeRouteActions };


