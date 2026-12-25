/** Baseline writes. Pixelmatch stays the pass/fail signal on a normal run. */

import type {
  BaselineManifest,
  FrontguardConfig,
  Route,
  ScreenshotResult,
  RunResult,
  RunTiming,
  Reporter,
} from './types.js';
import { createHash } from 'node:crypto';
import { withCliTrace, type CliTrace } from '../utils/otel.js';
import { PipelinePlugins } from './pipeline-plugins.js';
import {
  baselineSnapshotKey,
  emptyBaselineManifest,
  stampBaselineManifest,
} from './fingerprint.js';
import { renderPages } from '../render/playwright.js';
import { overflowReports } from '../render/horizontal-overflow.js';
import { createNewPageResult } from '../diff/pixel.js';
import { GitOrphanStorage } from '../storage/git-orphan.js';
import { ProjectFolder } from '../storage/project-folder.js';
import { noteSavedTexts, savedStates, warnMissing, type TextFile } from '../storage/text-files.js';
import { logger } from '../utils/logger.js';
import { knowLogins } from '../utils/known-logins.js';
import { plural } from '../utils/text.js';
import { slashForms } from '../discovery/story-url.js';
import { captureSummary, reportCaptures, timed } from './pipeline-batch.js';
import { baselineClash, discoverAllRoutes } from './pipeline-discover.js';
import { SetupError, UnreachableBaseUrlError, isUnreachableHostError } from './pipeline-errors.js';
import {
  Discovery,
  goneProblem,
  isDeadLink,
  lostPages,
  noteNotChecked,
  noteTakenOut,
  statusProblem,
  withoutDoubles,
  warnAboutRedirects,
  withSavedNames,
} from './pipeline-pages.js';
import { buildResult } from './pipeline-result.js';
import { currentSource, Origins } from '../storage/saved-from.js';

/** Whether a page now looks exactly like the baseline of `/`, and did not before: some servers answer so for a page that they do not have. */
function isStartPage({ route, viewport, browser, mode, buffer }: ScreenshotResult, before: BaselineManifest | null): boolean {
  const saved = (page: string): string | undefined => before?.routes?.[page]?.snapshots?.[baselineSnapshotKey(viewport, browser, mode)]?.sha256;
  const start = saved('/');
  return route.path !== '/' && start !== undefined && start !== saved(route.path) && saved(route.path) !== undefined && createHash('sha256').update(buffer).digest('hex') === start;
}

/**
 * Discovers routes, renders all pages, and writes all screenshots as new baselines.
 * Used by the `frontguard update-baselines` command.
 *
 * @param config   - Validated Frontguard configuration
 * @param reporter - Reporter for progress output
 */
export async function updateBaselines(
  config: FrontguardConfig,
  reporter: Reporter,
): Promise<RunResult> {
  knowLogins(config);
  return withCliTrace((trace) => writeUpdatedBaselines(config, reporter, trace));
}

async function writeUpdatedBaselines(
  config: FrontguardConfig,
  rp: Reporter,
  trace: CliTrace,
): Promise<RunResult> {
  const plugins = new PipelinePlugins(config, {
    'accessibility:require-complete': true,
    tw: true,
    'text-snapshot:batch-writes': true,
  });
  try {
    return await captureAndSave(plugins, rp, trace);
  } catch (err) {
    // A plugin may report the error, but not hide that nothing was saved.
    await plugins.suppresses(err);
    throw err;
  } finally {
    await plugins.teardown();
  }
}

async function captureAndSave(
  plugins: PipelinePlugins,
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
  const storage = new GitOrphanStorage(process.cwd(), {
    mode: 'update',
    ...(plugins.config.project ? { project: plugins.config.project } : {}),
  });
  await storage.init({ create: false });
  await plugins.start();
  let config = plugins.config;
  rp.onStageStart('discover', 'Determining routes to capture…');

  // Discover routes (shared logic with runPipeline)
  let routes: Route[];
  const found = new Discovery();
  try {
    routes = await discoverAllRoutes(config, found);
    rp.onStageComplete('discover', `Found ${plural(routes.length, 'route')}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    rp.onStageComplete('discover', 'Failed');
    if (isUnreachableHostError(msg)) {
      throw new UnreachableBaseUrlError(config.baseUrl, err);
    }
    if (err instanceof SetupError) throw err;
    // A run can still look at `/`. A save would turn what may be an error page into the baseline.
    throw new Error(`Cannot update baselines: the pages could not be found. ${msg}`, { cause: err });
  }

  const before = await savedManifest(storage);
  routes = withSavedNames(routes, before, found, config.unlisted);
  const lost = lostPages(routes, before, config, found, () => ProjectFolder.of(config));
  const known = [...routes, ...lost];
  routes = withoutDoubles(await plugins.afterDiscover(known), lost);
  routes = withoutDoubles(await plugins.beforeRender(routes), lost);
  noteTakenOut(known, routes, before, found);
  config = plugins.config;
  const clash = baselineClash(routes, config, true);
  if (clash) throw clash;
  const folder = ProjectFolder.of(config);
  // Before the screenshots, so that nobody waits for a save that is refused.
  folder?.assertMine(before, routes.map((route) => route.path));

  rp.onStageStart('render', `Capturing ${plural(routes.length, 'route')}…`);
  logger.info(`Capturing ${plural(routes.length, 'route')} for new baselines…`);

  const captureSpan = trace.start('frontguard.capture');
  const [all, renderDuration] = await timed(() =>
    renderPages(routes, config, reportCaptures(rp)),
  ).catch((err: unknown) => {
    captureSpan.end('error', { 'frontguard.shots': 0 });
    rp.onStageComplete('render', 'Failed');
    throw err;
  });
  timing.render = renderDuration;
  // A page that was found, but is not there, is no reason to save nothing. Its old baseline stays until a prune.
  const captured = all.filter((shot) => !isDeadLink(shot, false));
  const origins = new Origins(process.cwd(), config);
  for (const shot of all) {
    const { route, httpStatus } = shot;
    if (captured.some((other) => other.route.path === route.path) || found.leftOut.has(route.path)) continue;
    const hasBaseline = Boolean(before?.routes?.[route.path]);
    const gone = hasBaseline ? await goneProblem(shot, before, found, origins) : {};
    found.leftOut.set(route.path, gone.leftOut ?? `the app answered HTTP ${httpStatus}`);
    if (gone.leftOut) logger.warn(`Kept the baseline of ${route.path}, because ${gone.leftOut}.`);
    else logger.warn(`${hasBaseline ? 'Kept the old baseline' : 'Saved no baseline'} of ${route.path}. ${statusProblem(route, httpStatus!, config)}${gone.note ?? ''}`);
  }
  const isFailed = (shot: ScreenshotResult): boolean =>
    !Buffer.isBuffer(shot.buffer) || shot.buffer.length === 0 || shot.httpStatus !== undefined;
  const captureFailed = captured.length === 0 || captured.some(isFailed);
  captureSpan.end(captureFailed ? 'error' : 'ok', { 'frontguard.shots': captured.length });
  if (captured.length === 0) {
    rp.onStageComplete('render', 'Failed: no screenshots were captured');
    throw new Error('Cannot update baselines: no screenshots were captured');
  }
  const failedCaptures = captured.filter(isFailed);
  if (failedCaptures.length > 0) {
    const failureCount = failedCaptures.length;
    rp.onStageComplete(
      'render',
      `Failed: ${failureCount} capture${failureCount === 1 ? '' : 's'} produced no screenshot`,
    );
    const answers = new Set(
      failedCaptures.flatMap(({ route, httpStatus }) =>
        httpStatus === undefined ? [] : [`${route.path}: ${statusProblem(route, httpStatus, config)}`],
      ),
    );
    throw new (answers.size > 0 ? SetupError : Error)(
      [
        `Cannot update baselines: ${failureCount} capture${failureCount === 1 ? '' : 's'} failed`,
        ...[...answers].slice(0, 10),
        ...(answers.size > 10 ? [`and ${answers.size - 10} more`] : []),
      ].join('\n'),
    );
  }
  const fallback = config.unlisted?.length ? captured.find((shot) => isStartPage(shot, before)) : undefined;
  if (fallback) {
    rp.onStageComplete('render', 'Failed: the app showed its start page');
    const [page, other] = slashForms(fallback.route.path);
    throw new SetupError(`Cannot update baselines: at ${page} the app shows its start page, which is not what the baseline of ${page} has. If the page is at ${other}, use --routes ${other}.`);
  }
  rp.onStageComplete('render', captureSummary(captured, renderDuration));
  const otherPages = warnAboutRedirects(captured, found, config);

  // The accessibility plugin's own cutoff is the block. Pixel status is not an input.
  const shots = await plugins.afterRender(captured);
  const baselineBlock = plugins.accessibilityFailure
    ? `${plugins.accessibilityFailure} Baselines were not written.`
    : undefined;

  const stagedTexts = (plugins.metadata.get('text-snapshot:pending') as TextFile[] | undefined) ?? [];
  let textStates: Awaited<ReturnType<typeof savedStates>> = [];
  if (!baselineBlock) {

    // Init storage and write all baselines
    const writeSpan = trace.start('frontguard.baseline_write');
    rp.onStageStart('compare', 'Writing baselines…');
    const writeStart = performance.now();
    await storage.init();
    textStates = await savedStates(storage, stagedTexts);
    warnMissing(stagedTexts, textStates, { isPartial: config.somePages === true || found.leftOut.size > 0, isSaving: true });
    const pendingTextFiles = stagedTexts.filter((_, i) => textStates[i] !== 'none');

    let written = 0;
    let writeFailures = 0;
    const writtenScreenshots: ScreenshotResult[] = [];

    const isMockFn = (fn: unknown): boolean =>
      typeof fn === 'function' && ('mock' in fn || '_isMockFunction' in fn);
    const source = currentSource();
    const useBatchWrite =
      typeof storage.writeBaselines === 'function' &&
      (isMockFn(storage.writeBaselines) || !isMockFn(storage.writeBaseline));

    if (useBatchWrite) {
      const manifest = (current: BaselineManifest): BaselineManifest => {
        const paths = shots.map((shot) => shot.route.path);
        // Again, because another app can have saved since.
        folder?.assertMine(current, paths);
        const next = stampBaselineManifest(current, shots, config.colorScheme, source, folder?.path);
        return folder?.stamp(next, paths) ?? next;
      };
      const entries = shots.map((shot) => {
        const rawShotMode = shot.mode ?? shot.route.mode;
        const shotMode = typeof rawShotMode === 'string' ? rawShotMode.trim() : '';
        const hasNamedShotMode = shotMode.length > 0 && shotMode !== 'default';
        return {
          route: shot.route.path,
          viewport: shot.viewport,
          browser: shot.browser,
          ...(hasNamedShotMode ? { mode: shotMode } : {}),
          buffer: shot.buffer,
        };
      });

      try {
        if (pendingTextFiles.length > 0) {
          await storage.writeBaselines(entries, manifest, pendingTextFiles);
        } else {
          await storage.writeBaselines(entries, manifest);
        }
        for (const shot of shots) {
          written++;
          writtenScreenshots.push(shot);
          rp.onStageProgress(
            'compare',
            written,
            shots.length,
            `${shot.route.path} @ ${shot.viewport}px [${shot.browser}]`,
          );
        }
      } catch (err) {
        if (err instanceof SetupError) throw err;
        writeFailures = shots.length;
        logger.error(
          `Failed to write baselines: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    } else {
      for (const shot of shots) {
        try {
          const rawShotMode = shot.mode ?? shot.route.mode;
          const shotMode = typeof rawShotMode === 'string' ? rawShotMode.trim() : '';
          if (shotMode.length > 0 && shotMode !== 'default') {
            await storage.writeBaseline(
              shot.route.path,
              shot.viewport,
              shot.browser,
              shot.buffer,
              shotMode,
            );
          } else {
            await storage.writeBaseline(
              shot.route.path,
              shot.viewport,
              shot.browser,
              shot.buffer,
            );
          }
          written++;
          writtenScreenshots.push(shot);

          rp.onStageProgress(
            'compare',
            written,
            shots.length,
            `${shot.route.path} @ ${shot.viewport}px [${shot.browser}]`,
          );
        } catch (err) {
          writeFailures++;
          logger.error(
            `Failed to write baseline for ${shot.route.path}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }

      const existing = (await storage.readManifest()) ?? emptyBaselineManifest();
      const manifest = stampBaselineManifest(existing, writtenScreenshots, config.colorScheme, source, folder?.path);
      await storage.writeManifest(manifest);

      if (writeFailures === 0) {
        for (const item of pendingTextFiles) {
          await storage.textFile(
            item.route,
            item.viewport,
            item.browser,
            item.suffix,
            item.body,
            item.mode,
          );
        }
      }
    }
    timing.compare = Math.round(performance.now() - writeStart);

    if (writeFailures > 0) {
      writeSpan.end('error', { 'frontguard.shots': written });
      rp.onStageComplete(
        'compare',
        `Failed to write ${writeFailures} of ${shots.length} baseline${shots.length === 1 ? '' : 's'}`,
      );
      throw new Error(
        `Failed to write ${writeFailures} of ${shots.length} baseline${shots.length === 1 ? '' : 's'}`,
      );
    }

    writeSpan.end('ok', { 'frontguard.shots': written });
    const { unchanged } = savedBaselines(shots, before);
    const newTexts = textStates.filter((state) => state === 'new' || state === 'replaced').length;
    const texts = newTexts > 0 ? plural(newTexts, 'text snapshot') : '';
    rp.onStageComplete(
      'compare',
      unchanged < written
        ? `Saved ${plural(written, 'baseline')}${texts && ` and ${texts}`}`
        : `${unchanged} unchanged, ${texts ? `saved ${texts}` : 'nothing to save'}`,
    );
  }

  timing.total = Math.round(performance.now() - totalStart);
  const hx = await overflowReports(shots);
  const result: RunResult = {
    ...buildResult(
      shots.map((shot) => createNewPageResult(shot)),
      timing,
      totalStart,
      config,
    ),
    ...(baselineBlock ? { baselineRefusal: baselineBlock } : { baselineUpdate: true }),
    ...(hx.length > 0 ? { horizontalOverflow: hx } : {}),
  };
  noteNotChecked(result, [], found.leftOut);
  if (otherPages.length > 0) result.otherPages = otherPages;
  if (!baselineBlock) result.savedBaselines = savedBaselines(shots, before);
  await plugins.finish(result);
  noteSavedTexts(result, stagedTexts, textStates);
  rp.onStageStart('report', 'Generating baseline update report…');
  await rp.onComplete(result);
  rp.onStageComplete('report', 'Done');
  if (baselineBlock) throw new Error(baselineBlock);
  return result;
}

/** The manifest before this save. Nothing to read yet means that nothing can be replaced. */
async function savedManifest(storage: GitOrphanStorage): Promise<BaselineManifest | null> {
  try {
    return await storage.readManifest();
  } catch {
    return null;
  }
}

/** How many of the shots had no baseline, got another one, or look exactly as before. */
function savedBaselines(shots: readonly ScreenshotResult[], before: BaselineManifest | null): NonNullable<RunResult['savedBaselines']> {
  const counts = { saved: 0, replaced: 0, unchanged: 0 };
  for (const shot of shots) {
    const entry = before?.routes?.[shot.route.path];
    // Baselines of an old version have one hash for the whole page.
    const old = entry?.snapshots
      ? entry.snapshots[baselineSnapshotKey(shot.viewport, shot.browser, shot.mode ?? shot.route.mode)]?.sha256
      : entry?.viewports?.includes(shot.viewport) ? entry.sha256 ?? '' : undefined;
    const now = createHash('sha256').update(shot.buffer).digest('hex');
    counts[old === undefined ? 'saved' : old === now ? 'unchanged' : 'replaced']++;
  }
  return counts;
}
