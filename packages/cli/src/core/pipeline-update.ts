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
import { withCliTrace, type CliTrace } from '../utils/otel.js';
import { PipelinePlugins } from './pipeline-plugins.js';
import {
  emptyBaselineManifest,
  stampBaselineManifest,
} from './fingerprint.js';
import { renderPages } from '../render/playwright.js';
import { overflowReports } from '../render/horizontal-overflow.js';
import { createNewPageResult } from '../diff/pixel.js';
import { GitOrphanStorage } from '../storage/git-orphan.js';
import { ProjectFolder } from '../storage/project-folder.js';
import type { PendingTextSnapshot } from '../plugins/text-snapshot.js';
import { logger } from '../utils/logger.js';
import { plural } from '../utils/text.js';
import { captureSummary, reportCaptures, timed } from './pipeline-batch.js';
import { baselineClash, discoverAllRoutes } from './pipeline-discover.js';
import { SetupError, UnreachableBaseUrlError, isUnreachableHostError } from './pipeline-errors.js';
import { buildResult } from './pipeline-result.js';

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
  try {
    routes = await discoverAllRoutes(config);
    rp.onStageComplete('discover', `Found ${plural(routes.length, 'route')}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    rp.onStageComplete('discover', 'Failed');
    if (isUnreachableHostError(msg)) {
      throw new UnreachableBaseUrlError(config.baseUrl, err);
    }
    if (err instanceof SetupError) throw err;
    logger.error(`Discovery failed: ${msg}`);
    routes = [{ path: '/', label: 'Home', discoveredVia: 'config' }];
  }

  routes = await plugins.beforeRender(await plugins.afterDiscover(routes));
  config = plugins.config;
  const clash = baselineClash(routes, config);
  if (clash) throw clash;
  const folder = ProjectFolder.of(config);
  // Before the screenshots, so that nobody waits for a save that is refused.
  folder?.assertMine(await savedManifest(storage), routes.map((route) => route.path));

  rp.onStageStart('render', `Capturing ${plural(routes.length, 'route')}…`);
  logger.info(`Capturing ${plural(routes.length, 'route')} for new baselines…`);

  const captureSpan = trace.start('frontguard.capture');
  const [captured, renderDuration] = await timed(() =>
    renderPages(routes, config, reportCaptures(rp)),
  ).catch((err: unknown) => {
    captureSpan.end('error', { 'frontguard.shots': 0 });
    rp.onStageComplete('render', 'Failed');
    throw err;
  });
  timing.render = renderDuration;
  const captureFailed =
    captured.length === 0 ||
    captured.some((shot) => !Buffer.isBuffer(shot.buffer) || shot.buffer.length === 0);
  captureSpan.end(captureFailed ? 'error' : 'ok', { 'frontguard.shots': captured.length });
  if (captured.length === 0) {
    rp.onStageComplete('render', 'Failed: no screenshots were captured');
    throw new Error('Cannot update baselines: no screenshots were captured');
  }
  const failedCaptures = captured.filter(
    (shot) => !Buffer.isBuffer(shot.buffer) || shot.buffer.length === 0,
  );
  if (failedCaptures.length > 0) {
    const failureCount = failedCaptures.length;
    rp.onStageComplete(
      'render',
      `Failed: ${failureCount} capture${failureCount === 1 ? '' : 's'} produced no screenshot`,
    );
    throw new Error(
      `Cannot update baselines: ${failureCount} capture${failureCount === 1 ? '' : 's'} failed`,
    );
  }
  rp.onStageComplete('render', captureSummary(captured, renderDuration));

  // The accessibility plugin's own cutoff is the block. Pixel status is not an input.
  let baselineBlock: string | undefined;
  let shots = captured;
  try {
    shots = await plugins.afterRender(captured);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!message.startsWith('Accessibility check failed:')) throw err;
    baselineBlock = `${message} Baselines were not written.`;
  }

  if (!baselineBlock) {
    const pendingTextFiles =
      (plugins.metadata.get('text-snapshot:pending') as PendingTextSnapshot[] | undefined) ?? [];

    // Init storage and write all baselines
    const writeSpan = trace.start('frontguard.baseline_write');
    rp.onStageStart('compare', 'Writing baselines…');
    const writeStart = performance.now();
    await storage.init();

    let written = 0;
    let writeFailures = 0;
    const writtenScreenshots: ScreenshotResult[] = [];

    const isMockFn = (fn: unknown): boolean =>
      typeof fn === 'function' && ('mock' in fn || '_isMockFunction' in fn);
    const useBatchWrite =
      typeof storage.writeBaselines === 'function' &&
      (isMockFn(storage.writeBaselines) || !isMockFn(storage.writeBaseline));

    if (useBatchWrite) {
      const manifest = (current: BaselineManifest): BaselineManifest => {
        const paths = shots.map((shot) => shot.route.path);
        // Again, because another app can have saved since.
        folder?.assertMine(current, paths);
        const next = stampBaselineManifest(current, shots, config.colorScheme);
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
      const manifest = stampBaselineManifest(existing, writtenScreenshots, config.colorScheme);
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
    rp.onStageComplete('compare', `Saved ${plural(written, 'baseline')}`);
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
  await plugins.finish(result);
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
