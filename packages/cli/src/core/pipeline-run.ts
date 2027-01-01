/** Pixelmatch run: discover, filter, render, compare, then optional advisory analysis. */

import type {
  BaselineManifest,
  FrontguardConfig,
  Route,
  ScreenshotResult,
  DiffResult,
  RunResult,
  RunTiming,
  Reporter,
  AccessibilityResult,
  AccessibilityViolation,
} from './types.js';
import { routeUrl, slashForms } from '../discovery/story-url.js';
import { withCliTrace, type CliTrace } from '../utils/otel.js';
import {
  mkdtempSync,
  rmSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  createFingerprintAccum,
  finishFingerprintCheck,
  fingerprintMode,
  formatFingerprintWarning,
  missingFingerprintWarning,
  noteComparedFingerprint,
  rendererBypassReason,
} from './fingerprint.js';
import { loadSibling } from '../cli/load-sibling.js';
import type * as SmartFilter from '../graph/filter.js';
import { failedCaptures, renderPages } from '../render/playwright.js';
import { overflowReports } from '../render/horizontal-overflow.js';
import type * as ComparePools from '../diff/compare-pool.js';
import { compareScreenshot, createNewPageResult } from '../diff/pixel.js';
import { isMonitoring } from '../utils/approve.js';
import { AIUsageTracker, formatAIUsage } from './ai-usage.js';
import { loadFixStage } from '../sandbox/load-fix-stage.js';
import { GitOrphanStorage } from '../storage/git-orphan.js';
import { ProjectFolder } from '../storage/project-folder.js';
import { logger } from '../utils/logger.js';
import { knowLogins } from '../utils/known-logins.js';
import { formatPercent, plural } from '../utils/text.js';
import { PipelinePlugins } from './pipeline-plugins.js';
import {
  AI_BATCH_SIZE,
  RENDER_CHUNK_SIZE,
  disposeBuffers,
  persistBufferToTemp,
  readTemp,
  processBatched,
  captureSummary,
  reportCaptures,
  seconds,
  timed,
} from './pipeline-batch.js';
import {
  SetupError,
  UnreachableBaseUrlError,
  isUnreachableHostError,
  pagesNotFound,
} from './pipeline-errors.js';
import { baselineClash, discoverAllRoutes, resolveThreshold } from './pipeline-discover.js';
import {
  Discovery,
  goneProblem,
  isDeadLink,
  lostPages,
  mayPassWithStatus,
  noteNotChecked,
  noteTakenOut,
  warnAboutLogins,
  RENAMED,
  renamedPages,
  statusProblem,
  withoutDoubles,
  isElsewhere,
  warnAboutRedirects,
  withSavedNames,
} from './pipeline-pages.js';
import { buildResult } from './pipeline-result.js';
import { Origins } from '../storage/saved-from.js';

/**
 * Runs the full Frontguard visual regression pipeline.
 *
 * Pipeline stages:
 * 1. **Discover** — Find routes via config, crawling, or filesystem detection
 * 2. **Filter**   — Placeholder for dependency-graph filtering (pass-through)
 * 3. **Render**   — Capture screenshots with Playwright
 * 4. **Compare**  — Diff against baselines using pixelmatch
 * 5. **Analyze**  — (Optional) AI-powered classification of changes
 * 6. **Report**   — Output results via configured reporter
 *
 * @param config   - Validated Frontguard configuration
 * @param reporter - Reporter for real-time progress output
 * @returns Complete run results with timing and diffs
 */
export async function runPipeline(
  config: FrontguardConfig,
  reporter: Reporter,
): Promise<RunResult> {
  knowLogins(config);
  return withCliTrace((trace) => runCapturedPipeline(config, reporter, trace));
}

async function runCapturedPipeline(
  config: FrontguardConfig,
  rp: Reporter,
  trace: CliTrace,
): Promise<RunResult> {
  const totalStart = performance.now();

  const timing: RunTiming = {
    discovery: 0,
    render: 0,
    compare: 0,
    ai: 0,
    total: 0,
  };

  // -----------------------------------------------------------------------
  // Plugin setup
  // -----------------------------------------------------------------------
  const plugins = new PipelinePlugins(config);

  // One message is enough for the person at the terminal. Scripts, pull request
  // comments and alerts are made from the result, so they need one in any case.
  const needsResult = rp.needsResult || plugins.has('afterRun');

  let tempDir: string | undefined;
  let removeTempDir = (): void => {};
  const diffs: DiffResult[] = [];

  try {
  await plugins.start();
  config = plugins.config;

  // -----------------------------------------------------------------------
  // Stage 1: DISCOVER
  // -----------------------------------------------------------------------
  let routes: Route[] = [];
  let found = new Discovery();
  let cannotCompare: SetupError | undefined;

  rp.onStageStart('discover', 'Determining routes to test…');
  try {
    const [discovered, duration] = await timed(() => discoverAllRoutes(config, found));

    routes = discovered;
    timing.discovery = duration;
    rp.onStageComplete('discover', `Found ${plural(routes.length, 'route')}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);

    // If the base URL is unreachable, falling back to "/" only produces N
    // more identical ECONNREFUSEDs — one per viewport — and a confusing
    // stack-of-errors report. Bail with a single clear message instead.
    if (isUnreachableHostError(msg)) {
      rp.onStageComplete(
        'discover',
        `Failed — ${config.baseUrl} is unreachable`,
      );
      if (!needsResult) throw new UnreachableBaseUrlError(config.baseUrl, err);
      found = new Discovery();
    } else {
      // A run of `/` alone would pass, and nobody would hear of the pages that were not checked.
      rp.onStageComplete('discover', 'Failed');
      cannotCompare = pagesNotFound(err);
      if (!needsResult) throw cannotCompare;
      found = new Discovery();
    }

    // Absolute fallback: just test the root
    routes = [{ path: '/', label: 'Home', discoveredVia: 'config' }];
  }

  if (routes.length === 0) {
    routes = [{ path: '/', label: 'Home', discoveredVia: 'config' }];
    logger.warn('No routes discovered — testing base URL only');
  }

  // Read the baseline manifest first. It names the pages that are checked although nothing leads to
  // them anymore, and a browser-build or pixelmatch change has to render every route. A missing or
  // unreadable manifest must not crash this stage and must not force that bypass.
  let cs: GitOrphanStorage | undefined;
  let comparisonStorageReady = false;
  let baselineManifest: BaselineManifest | null = null;
  let manifestReadable = false;
  let manifestReadAttempted = false;
  try {
    cs = new GitOrphanStorage(process.cwd(), { mayBeEmpty: isMonitoring(config), ...(config.project ? { project: config.project } : {}) });
    await cs.init();
    comparisonStorageReady = true;
  } catch (err) {
    // Nothing can be compared, so do not spend minutes on screenshots first.
    if (err instanceof SetupError) {
      if (!needsResult) throw err;
      cannotCompare = err;
    }
    const msg = err instanceof Error ? err.message : String(err);
    logger.debug(`Baseline storage unavailable before filtering: ${msg}`);
  }
  if (
    comparisonStorageReady &&
    cs &&
    typeof cs.readManifest === 'function'
  ) {
    manifestReadAttempted = true;
    try {
      baselineManifest = await cs.readManifest();
      manifestReadable = true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.debug(
        `Baseline manifest unreadable; skipping renderer fingerprint bypass: ${msg}`,
      );
    }
  }

  warnAboutLogins(baselineManifest, config);

  // Plugin hook: afterDiscover — can add, remove, or modify routes
  routes = withSavedNames(routes, baselineManifest, found, config.unlisted);
  const lost = lostPages(routes, baselineManifest, config, found, () => ProjectFolder.of(config));
  const known = [...routes, ...lost];
  routes = withoutDoubles(await plugins.afterDiscover(known), lost);
  noteTakenOut(known, routes, baselineManifest, found);
  cannotCompare = baselineClash(routes, config) ?? cannotCompare;
  if (cannotCompare && !needsResult) throw cannotCompare;

  // -----------------------------------------------------------------------
  // Stage 2: FILTER (dependency graph analysis)
  // -----------------------------------------------------------------------
  let fr: Route[] = routes;
  const notChecked: string[] = [];
  if (config.onlyChanged && !config.includeAllRoutes) {
    const bypassReason = manifestReadable
      ? rendererBypassReason(baselineManifest, config.browsers, {
          routes,
          viewports: config.viewports,
        })
      : undefined;

    rp.onStageStart('filter', 'Looking for pages that your changes reach…');
    try {
      const [filterResult, filterDuration] = await timed(async () => {
        const { smartFilter } = await loadSibling<typeof SmartFilter>('smart-filter', 'graph/filter');
        return smartFilter(routes, config, bypassReason ? { bypassReason } : undefined);
      });

      // The filter knows the code. It does not know that the app has just failed to show a page.
      const isInTrouble = ({ path }: Route): boolean => found.failing.has(path) || lost.some((page) => page.path === path);
      const skipped = filterResult.skipped.filter((route) => !isInTrouble(route));
      fr = skipped.length < filterResult.skipped.length ? routes.filter((route) => !skipped.includes(route)) : filterResult.filtered;
      notChecked.push(...skipped.map((route) => route.path));
      logger.info(`Smart filter: ${filterResult.reason} (${filterDuration}ms)`);

      rp.onStageComplete(
        'filter',
        notChecked.length === 0
          ? `Checking every route${filterResult.warned ? '' : `: ${filterResult.reason.replace(/; rendering all routes$/, '')}`}`
          : `Checking ${fr.length} of ${plural(routes.length, 'route')}: your changes do not seem to reach the rest (--all-routes checks them too)`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.warn(`Smart filter failed: ${msg} — rendering all ${routes.length} routes`);
      fr = routes;
      rp.onStageComplete('filter', 'Checking every route: could not tell which ones changed');
    }
  }

  const globalModeCount = config.modes ? Math.max(1, Object.keys(config.modes).length) : 1;
  const totalCombinations = fr.reduce((sum, r) => {
    const vpCount = r.viewport && r.viewport.length > 0 ? r.viewport.length : config.viewports.length;
    const modeCount =
      r.modes === false
        ? 1
        : Array.isArray(r.modes) && r.modes.length > 0
          ? r.modes.length
          : r.modes && typeof r.modes === 'object'
            ? Math.max(1, Object.keys(r.modes).length)
            : r.mode
              ? 1
              : globalModeCount;
    return sum + vpCount * modeCount * config.browsers.length;
  }, 0);

  // -----------------------------------------------------------------------
  // Stage 3: RENDER
  // -----------------------------------------------------------------------
  let shots: ScreenshotResult[] = [];

  // Plugin hook: beforeRender — can modify routes or config per-render
  const asked = fr;
  fr = withoutDoubles(await plugins.beforeRender(asked), lost);
  noteTakenOut(asked, fr, baselineManifest, found);
  const renamed = renamedPages([...routes, ...fr], baselineManifest);
  config = plugins.config;
  cannotCompare ??= baselineClash(fr, config);
  if (cannotCompare && !needsResult) throw cannotCompare;

  const captureSpan = trace.start('frontguard.capture');
  if (!cannotCompare) rp.onStageStart('render', `Capturing ${plural(totalCombinations, 'screenshot')}…`);
  logger.info(
    `Projected captures: ${totalCombinations} (${plural(fr.length, 'route')} × ${plural(config.viewports.length, 'viewport')}${globalModeCount > 1 ? ` × ${plural(globalModeCount, 'mode')}` : ''} × ${plural(config.browsers.length, 'browser')})`,
  );
  try {
    if (cannotCompare) throw cannotCompare;
    const [captured, duration] = await timed(() => renderPages(fr, config, reportCaptures(rp)));

    shots = captured;
    timing.render = duration;
    rp.onStageComplete('render', captureSummary(shots, duration));
    captureSpan.end(shots.length === 0 ? 'error' : 'ok', {
      'frontguard.shots': shots.length,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    captureSpan.end('error', { 'frontguard.shots': shots.length });
    if (err instanceof SetupError) {
      if (!cannotCompare) rp.onStageComplete('render', 'Failed');
      if (!needsResult) throw err;
      shots = failedCaptures(fr, config, err);
    } else {
      logger.error(`Render stage failed: ${msg}`);
      rp.onStageComplete('render', `Failed: ${msg}`);
      if (err instanceof Error && err.name === 'CaptureEnvironmentMismatchError') {
        throw err;
      }
    }
  }

  // Plugin hook: afterRender — can modify screenshots before comparison
  if (shots.length > 0) {
    if (notChecked.length + found.leftOut.size > 0) plugins.metadata.set('partial', true);
    shots = await plugins.afterRender(shots);
  }

  if (shots.length === 0) {
    logger.error('No screenshots were captured — cannot proceed with comparison');
    const emptyResult = buildResult([], timing, totalStart, config);
    noteNotChecked(emptyResult, notChecked, found.leftOut);
    // Nothing was checked: that is when an alert matters most.
    await plugins.finish(emptyResult);
    await rp.onComplete(emptyResult);
    return emptyResult;
  }

  // -----------------------------------------------------------------------
  // Stage 4: COMPARE (with memory management)
  // -----------------------------------------------------------------------
  // Create a temp directory for persisting images of changed pages
  // so we can free memory during comparison and restore lazily for reports.
  const compareTempDir = mkdtempSync(join(tmpdir(), 'frontguard-compare-'));
  tempDir = compareTempDir;
  // A signal ends the process without the `finally` below.
  removeTempDir = () => rmSync(compareTempDir, { recursive: true, force: true });
  process.once('exit', removeTempDir);

  // Track temp file paths for changed diffs so we can restore buffers for reporting
  const tempPaths = new Map<number, { baseline: string; current: string; diff: string }>();

  const compareSpan = trace.start('frontguard.compare');
  rp.onStageStart('compare', 'Comparing against baselines…');
  if (!cs) {
    cs = new GitOrphanStorage(process.cwd(), { mayBeEmpty: isMonitoring(config), ...(config.project ? { project: config.project } : {}) });
  }
  const storage = cs;
  if (!comparisonStorageReady && !cannotCompare) {
    try {
      await storage.init();
      comparisonStorageReady = true;
    } catch (err) {
      // The command prints the error that is thrown.
      rp.onStageComplete('compare', 'Failed');
      compareSpan.end('error', { 'frontguard.shots': 0 });
      throw err;
    }
  }
  if (!manifestReadAttempted && typeof storage.readManifest === 'function') {
    manifestReadAttempted = true;
    try {
      baselineManifest = await storage.readManifest();
      manifestReadable = true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.debug(
        `Baseline manifest unreadable; renderer fingerprint check skipped: ${msg}`,
      );
    }
  }

  const elsewhere = ProjectFolder.of(config)?.conflict(baselineManifest, shots.map((shot) => shot.route.path));
  if (elsewhere) logger.warn(elsewhere);

  const fingerprintAccum = createFingerprintAccum();
  const schemeNotes: string[] = [];
  const origins = new Origins(process.cwd(), config);
  const seenSchemes = new Set<string>();
  const { ComparePool } = await loadSibling<typeof ComparePools>('compare-pool', 'diff/compare-pool');
  const pool = new ComparePool(compareScreenshot);

  try {
    const [, duration] = await timed(async () => {
      let completed = 0;
      const batchResults = await processBatched(
        shots,
        pool.size,
        async (shot, i): Promise<{ diff?: DiffResult; index: number }> => {
          let diff: DiffResult;
          const gone = await goneProblem(shot, baselineManifest, found, origins);
          const isRenamed = renamed.has(shot.route.path);
          const answered = shot.httpStatus === undefined ? undefined : statusProblem(shot, config) + (gone.note ?? '');
          const problem = answered ?? (isRenamed ? RENAMED : undefined);

          // Resolve the effective threshold: per-route override wins over global.
          const effectiveThreshold = resolveThreshold(shot.route, config.threshold);

          const rawShotMode = shot.mode ?? shot.route.mode;
          const shotMode = typeof rawShotMode === 'string' ? rawShotMode.trim() : '';
          const hasNamedShotMode = shotMode.length > 0 && shotMode !== 'default';

          if (!Buffer.isBuffer(shot.buffer) || shot.buffer.length === 0) {
            const renderError =
              shot.consoleErrors.find((message) => message.startsWith('Render error:')) ??
              shot.consoleErrors[0] ??
              'Render produced no screenshot';
            diff = {
              route: shot.route,
              viewport: shot.viewport,
              browser: shot.browser,
              ...(hasNamedShotMode ? { mode: shotMode } : {}),
              status: 'error',
              diffPercentage: 0,
              error: renderError,
              ...(shot.stability ? { stability: shot.stability } : {}),
              ...(shot.redactedCount !== undefined ? { redactedCount: shot.redactedCount } : {}),
            };
          } else {
            const baseline = hasNamedShotMode
              ? await storage.readBaseline(
                  shot.route.path,
                  shot.viewport,
                  shot.browser,
                  shotMode,
                )
              : await storage.readBaseline(
                  shot.route.path,
                  shot.viewport,
                  shot.browser,
                );

            // A picture of an error page is not a picture of the page, so nobody can save it by mistake.
            const isBroken = {
              route: shot.route,
              viewport: shot.viewport,
              browser: shot.browser,
              ...(hasNamedShotMode ? { mode: shotMode } : {}),
              status: 'error' as const,
              diffPercentage: 0,
              error: problem,
            };
            if (isDeadLink(shot, isRenamed || Boolean(baseline ?? baselineManifest?.routes?.[shot.route.path]))) {
              found.leftOut.set(shot.route.path, `the app answered HTTP ${shot.httpStatus}`);
              return { index: i };
            }
            if (gone.leftOut) {
              found.leftOut.set(shot.route.path, gone.leftOut);
              return { index: i };
            }
            if (problem && (!baseline || isRenamed || !mayPassWithStatus(shot.route))) {
              diff = isBroken;
            } else if (!baseline) {
              // No baseline exists — this is a new page
              diff = createNewPageResult(shot);
              logger.debug(`New page: ${shot.route.path} @ ${shot.viewport}px [${shot.browser}]`);
            } else {
              noteComparedFingerprint(
                fingerprintAccum,
                baselineManifest,
                manifestReadable,
                shot,
              );
              if (manifestReadable && baselineManifest) {
                const snapKey = hasNamedShotMode
                  ? `${shot.viewport}/${shotMode}/${shot.browser}`
                  : `${shot.viewport}/${shot.browser}`;
                const stored =
                  baselineManifest.routes?.[shot.route.path]?.snapshots?.[snapKey]
                    ?.colorScheme;
                const current =
                  shot.modeConfig?.colorScheme ??
                  shot.route.modeConfig?.colorScheme ??
                  shot.route.colorScheme ??
                  config.colorScheme ??
                  'light';
                const pair = `${stored}:${current}`;
                if (
                  (stored === 'light' || stored === 'dark') &&
                  stored !== current &&
                  !seenSchemes.has(pair)
                ) {
                  seenSchemes.add(pair);
                  schemeNotes.push(
                    `${shot.route.path} @ ${shot.viewport}px [${shot.browser}] ${stored} vs ${current}`,
                  );
                }
              }
              // Compare against existing baseline using the effective threshold
              diff = await pool.compare(shot, baseline, effectiveThreshold, {
                enabled: config.ssimFallback,
                ssimThreshold: config.ssimThreshold,
              });
              if (hasNamedShotMode) {
                diff = { ...diff, mode: shotMode };
              }
              if (problem && diff.status === 'regression') diff = isBroken;
              else if (diff.status === 'regression' && lost.some(({ path }) => path === shot.route.path)) {
                // An app with its pages in code shows its first page, or "not found", for a page that it does not have.
                const note = await origins.elsewhereNote(baselineManifest, shot.route.path);
                if (note) diff.dimensionNote = [diff.dimensionNote, note].filter(Boolean).join(' ');
              }
              else if (problem) logger.warn(`${shot.route.path} looks like its baseline, but it answered HTTP ${shot.httpStatus}`);
            }
          }

          // Null out the screenshot buffer — it's been compared and is no longer needed
          (shot as { buffer: Buffer | null }).buffer = null!;

          completed++;
          rp.onStageProgress(
            'compare',
            completed,
            shots.length,
            `${shot.route.path} @ ${shot.viewport}px → ${diff.status} (${formatPercent(diff.diffPercentage)})`,
          );
          // Comparing never waits for anything, and Node frees the pictures and hears Ctrl-C only in between.
          await new Promise((done) => setImmediate(done));

          return { diff, index: i };
        },
      );

      // Collect results
      for (const [i, outcome] of batchResults.entries()) {
        if (outcome.status === 'fulfilled') {
          if (outcome.value.diff) diffs.push(outcome.value.diff);
        } else {
          const msg = outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason);
          const { route, viewport, browser, mode } = shots[i]!;
          const modeName = (mode ?? route.mode)?.trim();
          logger.error(`Comparison failed for ${route.path} @ ${viewport}px [${browser}]: ${msg}`);
          diffs.push({
            route,
            viewport,
            browser,
            ...(modeName && modeName !== 'default' ? { mode: modeName } : {}),
            status: 'error',
            diffPercentage: 0,
            error: msg,
          });
        }
      }
    });

    timing.compare = duration;
    const compared = diffs.filter((diff) => diff.status !== 'error').length;
    rp.onStageComplete('compare', compared > 0 ? `Compared ${plural(compared, 'screenshot')} in ${seconds(duration)}` : 'Failed: nothing to compare');
    compareSpan.end('ok', { 'frontguard.shots': diffs.length });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error(`Compare stage failed: ${msg}`);
    rp.onStageComplete('compare', `Failed: ${msg}`);
    compareSpan.end('error', { 'frontguard.shots': diffs.length });
  } finally {
    await pool.close();
  }

  const fingerprintCheck = finishFingerprintCheck(
    fingerprintAccum,
    fingerprintMode(config.fingerprint),
  );
  if (fingerprintCheck.lines.length > 0) {
    logger.warn(formatFingerprintWarning(fingerprintCheck.lines));
  }
  if (fingerprintCheck.missing) {
    logger.warn(missingFingerprintWarning());
  }
  if (schemeNotes.length > 0) {
    logger.warn(
      `Color scheme differs (${schemeNotes.join('; ')}). Not a pixel failure; same baseline file.`,
    );
  }

  const open = new Set(diffs.filter(({ status }) => status === 'new' || status === 'regression').map(({ route }) => route.path));
  const otherPages = warnAboutRedirects(shots, found, config, (page) => slashForms(page).some((name) => open.has(name)));
  for (const diff of diffs) {
    const landed = diff.status === 'new' && shots.find(({ route, viewport, browser }) => route === diff.route && viewport === diff.viewport && browser === diff.browser)?.landed;
    if (landed && isElsewhere(routeUrl(config.baseUrl, diff.route), landed)) diff.landed = landed;
  }
  const hx = await overflowReports(shots);

  // Free the screenshots array — all data has been extracted
  shots = [];

  // Plugin hook: afterCompare — can modify diff results or add custom analysis
  // Runs before buffer disposal so plugins (e.g. Figma compliance) can read diff.currentImage.
  {
    const modifiedDiffs = await plugins.afterCompare(diffs);
    // Only replace diffs if the hook returned a DIFFERENT array
    if (modifiedDiffs !== undefined && modifiedDiffs !== diffs) {
      diffs.length = 0;
      diffs.push(...modifiedDiffs);
    }
  }

  // Memory optimization: persist changed/regression/new images to temp dir
  // and free in-memory buffers now that afterCompare plugins have completed.
  for (let i = 0; i < diffs.length; i++) {
    const diff = diffs[i];
    const isChanged = diff.status === 'changed' || diff.status === 'regression' || diff.status === 'new';
    if (isChanged) {
      // Named by number: a route can be longer than a file name may be.
      tempPaths.set(i, {
        baseline: persistBufferToTemp(compareTempDir, `${i}_baseline`, diff.baselineImage),
        current: persistBufferToTemp(compareTempDir, `${i}_current`, diff.currentImage),
        diff: persistBufferToTemp(compareTempDir, `${i}_diff`, diff.diffImage),
      });
    }
    disposeBuffers(diff);
  }

  // -----------------------------------------------------------------------
  // Stage 5: ANALYZE (optional — AI, parallelised in batches)
  // -----------------------------------------------------------------------
  const aiUsage = config.ai ? new AIUsageTracker(config.ai.maxCalls) : undefined;
  if (config.ai && aiUsage) {
    // Restore image buffers from temp for changed diffs so AI can analyze them
    const aiDiffs: Array<{ diff: DiffResult; index: number }> = [];
    for (let i = 0; i < diffs.length; i++) {
      const d = diffs[i];
      // The design of an app is not a picture of it, and nobody agreed to send it.
      if (d.design) continue;
      if (d.status === 'changed' || d.status === 'regression') {
        // Restore buffers from temp so AI can access the images
        const paths = tempPaths.get(i);
        if (paths) {
          d.baselineImage = readTemp(paths.baseline);
          d.currentImage = readTemp(paths.current);
          d.diffImage = readTemp(paths.diff);
        }
        aiDiffs.push({ diff: d, index: i });
      }
    }

    if (aiDiffs.length > 0) {
      rp.onStageStart(
        'analyze',
        `Analyzing ${aiDiffs.length} change(s) with ${config.ai.provider}/${config.ai.model} (batch size: ${AI_BATCH_SIZE})…`,
      );

      const aiConfig = config.ai;
      let completed = 0;
      let analysisSkipped = 0;
      const analyzeSpan = trace.start('frontguard.analyze');
      const analyzeStartIndex = aiUsage.count;

      // Build an accessibility lookup so AI analysis can correlate a visual
      // change with known a11y issues on the same route × viewport (e.g. a
      // contrast regression that is also a visual change). Populated by the
      // accessibility plugin's afterRender hook, which runs before this stage.
      const a11yByKey = new Map<string, AccessibilityViolation[]>();
      const a11yMeta = plugins.metadata.get('accessibility:results');
      if (Array.isArray(a11yMeta)) {
        for (const r of a11yMeta as AccessibilityResult[]) {
          if (r?.violations?.length) a11yByKey.set(`${r.route}@${r.viewport}@${r.mode ?? ''}`, r.violations);
        }
      }

      try {
        const { analyzeWithAI } = await loadFixStage();
        const [analysisOutcomes, duration] = await timed(async () => {
          return processBatched(
            aiDiffs,
            AI_BATCH_SIZE,
            async ({ diff }) => {
              if (!aiUsage.tryReserve()) {
                // Budget reached: leave the pixel status alone and say why.
                diff.aiSkipped = 'budget';
                analysisSkipped++;
                completed++;
                rp.onStageProgress('analyze', completed, aiDiffs.length, `${diff.route.path} → skipped (ai.maxCalls)`);
                return undefined;
              }
              const accessibility = a11yByKey.get(`${diff.route.path}@${diff.viewport}@${diff.mode ?? ''}`);
              const analysis = await analyzeWithAI(
                diff,
                aiConfig,
                accessibility ? { accessibility } : undefined,
                { onCall: aiUsage.record },
              );
              diff.aiAnalysis = analysis;
              // Pixel comparison is the pass/fail signal. Classification is
              // advisory so a crawled page cannot prompt-inject a clean CI run.

              completed++;
              rp.onStageProgress(
                'analyze',
                completed,
                aiDiffs.length,
                `${diff.route.path} → ${analysis.classification} (${(analysis.confidence * 100).toFixed(0)}%)`,
              );

              return analysis;
            },
          );
        });

        let analysisFailures = 0;
        for (let i = 0; i < analysisOutcomes.length; i++) {
          const outcome = analysisOutcomes[i];
          if (outcome.status === 'fulfilled') continue;

          analysisFailures++;
          const diff = aiDiffs[i]?.diff;
          const msg = outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason);
          if (diff) {
            // Advisory AI failure must never mutate pixel-decided diff.status or exit codes.
            diff.aiError = `AI analysis failed: ${msg}`;
            completed++;
            rp.onStageProgress(
              'analyze',
              completed,
              aiDiffs.length,
              `${diff.route.path} → ai error (pixel status preserved)`,
            );
          }
        }

        timing.ai = duration;
        const analyzed = aiDiffs.length - analysisFailures - analysisSkipped;
        const skippedNote = analysisSkipped > 0 ? `; ${analysisSkipped} skipped (ai.maxCalls)` : '';
        if (analysisSkipped > 0) {
          logger.warn(
            `Skipped ${analysisSkipped} AI analysis call(s): ai.maxCalls (${aiConfig.maxCalls}) reached. Pixel results are unchanged.`,
          );
        }
        if (analysisFailures > 0) {
          logger.error(`AI analysis failed for ${analysisFailures} change(s)`);
          rp.onStageComplete(
            'analyze',
            `Analyzed ${analyzed} change(s); ${analysisFailures} failed${skippedNote} in ${duration}ms`,
          );
        } else {
          rp.onStageComplete(
            'analyze',
            `Analyzed ${analyzed} change(s)${skippedNote} in ${duration}ms`,
          );
        }
        analyzeSpan.end(analysisFailures > 0 ? 'error' : 'ok', aiUsage.spanAttributes(analyzeStartIndex));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        logger.error(`AI analysis stage failed: ${msg}`);
        rp.onStageComplete('analyze', `Failed: ${msg}`);
        analyzeSpan.end('error', aiUsage.spanAttributes(analyzeStartIndex));
      }

      // Free AI buffers again after analysis — they'll be restored for reporting
      for (const { diff } of aiDiffs) {
        disposeBuffers(diff);
      }
    } else {
      logger.debug('No changed pages to analyze with AI');
    }
  }

  // -----------------------------------------------------------------------
  // Stage 5.5: GENERATE FIXES (optional — AI CSS fixes for regressions)
  // -----------------------------------------------------------------------
  if (config.ai && config.generateFixes && aiUsage) {
    const aiConfig = config.ai;
    // Only attempt fixes for genuine regressions identified by AI.
    const regressionDiffs: Array<{ diff: DiffResult; index: number }> = [];
    for (let i = 0; i < diffs.length; i++) {
      const d = diffs[i];
      if (d.status === 'regression' && d.aiAnalysis?.classification === 'regression') {
        const paths = tempPaths.get(i);
        if (paths) {
          d.baselineImage = readTemp(paths.baseline);
          d.currentImage = readTemp(paths.current);
          d.diffImage = readTemp(paths.diff);
        }
        regressionDiffs.push({ diff: d, index: i });
      }
    }

    if (regressionDiffs.length > 0) {
      rp.onStageStart(
        'fix',
        `Generating fixes for ${regressionDiffs.length} regression(s)…`,
      );
      let fixCompleted = 0;
      let fixSkipped = 0;
      const fixSpan = trace.start('frontguard.fix');
      const fixStartIndex = aiUsage.count;

      const { generateFix, FIX_CATEGORIES, verifyFix, FixPatternDB, contextHashFor } =
        await loadFixStage();

      // Open the local fix-pattern DB (data moat). Degrades to no-op if
      // better-sqlite3 isn't available.
      const patternDB = new FixPatternDB();
      const patternsOn = await patternDB.open();

      try {
        const [, duration] = await timed(async () => {
          // Sequential to bound AI cost and (optional) sandbox usage.
          for (const { diff } of regressionDiffs) {
            let cachedPattern: ReturnType<typeof patternDB.findAcceptedPattern> = null;
            if (patternsOn) {
              for (const cat of FIX_CATEGORIES) {
                const hit = patternDB.findAcceptedPattern(contextHashFor(diff, cat));
                if (hit) {
                  cachedPattern = hit;
                  break;
                }
              }
            }
            if (!cachedPattern && !aiUsage.tryReserve()) {
              fixSkipped++;
              fixCompleted++;
              rp.onStageProgress('fix', fixCompleted, regressionDiffs.length, `${diff.route.path} → skipped (ai.maxCalls)`);
              continue;
            }
            try {
              const fix = await generateFix(diff, aiConfig, {
                onCall: aiUsage.record,
                patternLookup: cachedPattern ? () => cachedPattern : undefined,
              });
              if (fix) {
                if (patternsOn && !cachedPattern) {
                  const rec = patternDB.recordCandidate(fix, contextHashFor(diff, fix.category), {
                    route: diff.route.path,
                    viewport: diff.viewport,
                  });
                  if (rec) fix.patternId = rec.id;
                }
                diff.suggestedFix = fix;
                // Optional sandbox verification (cost-aware, opt-in).
                if (config.verifyFixes && config.baseUrl) {
                  diff.fixVerification = await verifyFix(diff, fix, config, {
                    baseUrl: config.baseUrl,
                    sandbox: config.fixSandbox ?? 'local',
                  });
                }
              }
            } catch (err) {
              logger.warn(
                `Fix generation failed for ${diff.route.path}: ${err instanceof Error ? err.message : String(err)}`,
              );
            }
            fixCompleted++;
            rp.onStageProgress('fix', fixCompleted, regressionDiffs.length, diff.route.path);
          }
        });
        timing.fix = duration;
        if (fixSkipped > 0) {
          logger.warn(`Skipped ${fixSkipped} fix generation call(s): ai.maxCalls (${aiConfig.maxCalls}) reached.`);
        }
        rp.onStageComplete(
          'fix',
          `Generated fixes in ${duration}ms${fixSkipped > 0 ? `; ${fixSkipped} skipped (ai.maxCalls)` : ''}`,
        );
        fixSpan.end('ok', aiUsage.spanAttributes(fixStartIndex));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        logger.error(`Fix generation stage failed: ${msg}`);
        rp.onStageComplete('fix', `Failed: ${msg}`);
        fixSpan.end('error', aiUsage.spanAttributes(fixStartIndex));
      } finally {
        patternDB.close();
      }

      // Free buffers again — restored for reporting below.
      for (const { diff } of regressionDiffs) {
        disposeBuffers(diff);
      }
    }
  }

  // -----------------------------------------------------------------------
  // Stage 6: BUILD RESULT (restore image buffers from temp in chunks)
  // -----------------------------------------------------------------------

  // Restore image buffers from temp directory in chunks for the report
  const diffIndices = Array.from(tempPaths.keys());
  for (let c = 0; c < diffIndices.length; c += RENDER_CHUNK_SIZE) {
    const chunk = diffIndices.slice(c, c + RENDER_CHUNK_SIZE);
    for (const idx of chunk) {
      const paths = tempPaths.get(idx)!;
      const diff = diffs[idx];
      if (!diff) continue;
      diff.baselineImage = readTemp(paths.baseline);
      diff.currentImage = readTemp(paths.current);
      diff.diffImage = readTemp(paths.diff);
    }
  }

  timing.total = Math.round(performance.now() - totalStart);
  const result = buildResult(diffs, timing, totalStart, config);
  noteNotChecked(result, notChecked, found.leftOut);
  if (otherPages.length > 0) result.otherPages = otherPages;
  if (fingerprintCheck) result.fingerprintCheck = fingerprintCheck;
  if (aiUsage) {
    result.aiUsage = aiUsage.summary();
    if (result.aiUsage.totals.calls > 0 || result.aiUsage.skipped.budget > 0) {
      logger.info(`AI usage: ${formatAIUsage(result.aiUsage)}`);
    }
  }

  // Surface accessibility results (Task 5.1) from plugin metadata onto the
  // result so reporters can render them.
  if (hx.length > 0) result.horizontalOverflow = hx;

  // -----------------------------------------------------------------------
  // Stage 6.5: UPLOAD IMAGES (optional — for PR comment thumbnails)
  // -----------------------------------------------------------------------
  if (config.imageUpload) {
    try {
      const { GITHUB_RUN_ID: job, GITHUB_RUN_ATTEMPT: attempt = '1' } = process.env;
      // GitHub keeps a copy of each picture, so a second try needs other addresses.
      const runId = job ? job + (attempt === '1' ? '' : `.${attempt}`) : `local-${Date.now()}`;
      const { uploadImages } = await loadFixStage();
      const count = await uploadImages(diffs, config, runId);
      if (count > 0) {
        logger.info(`Uploaded ${count} screenshot image(s) via ${config.imageUpload.provider}`);
      }
    } catch (err) {
      logger.warn(
        `Image upload stage failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // Plugin hook: afterRun — notifications, uploads, custom reporting
  await plugins.finish(result);

  // -----------------------------------------------------------------------
  // Stage 7: REPORT
  // -----------------------------------------------------------------------
  rp.onStageStart('report', 'Generating report…');
  await rp.onComplete(result);
  rp.onStageComplete('report', 'Done');

  return result;

  } catch (pipelineError) {
    // Plugin hook: onError — plugins can inspect or suppress errors
    if (!(await plugins.suppresses(pipelineError))) throw pipelineError;

    // Error suppressed by a plugin — return an empty result
    timing.total = Math.round(performance.now() - totalStart);
    return buildResult([], timing, totalStart, config);
  } finally {
    for (const diff of diffs) {
      disposeBuffers(diff);
    }
    if (tempDir) {
      try {
        process.removeListener('exit', removeTempDir);
        removeTempDir();
      } catch {
        logger.debug(`Could not clean up temp directory: ${tempDir}`);
      }
    }
    // Plugin hook: teardown — always called, even on error
    await plugins.teardown();
  }
}
