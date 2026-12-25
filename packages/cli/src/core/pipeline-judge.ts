/** Experimental judge mode. Verdicts are advisory and do not set regressions. */

import type {
  FrontguardConfig,
  Route,
  ScreenshotResult,
  RunResult,
  RunTiming,
  Reporter,
  JudgeResult,
} from './types.js';
import { withCliTrace, type CliTrace } from '../utils/otel.js';
import { failedCaptures, renderPages } from '../render/playwright.js';
import { overflowReports } from '../render/horizontal-overflow.js';
import { loadFixStage } from '../sandbox/load-fix-stage.js';
import { AIUsageTracker, formatAIUsage } from './ai-usage.js';
import { logger } from '../utils/logger.js';
import { plural } from '../utils/text.js';
import {
  AI_BATCH_SIZE,
  captureSummary,
  processBatched,
  reportCaptures,
  timed,
} from './pipeline-batch.js';
import {
  UnreachableBaseUrlError,
  isUnreachableHostError,
  SetupError,
} from './pipeline-errors.js';
import { discoverAllRoutes } from './pipeline-discover.js';
import { withPreviewUrl } from './pipeline-plugins.js';
import { Discovery, statusProblem, warnAboutUselessExclude } from './pipeline-pages.js';
import { buildJudgeResult } from './pipeline-result.js';

/**
 * Runs the **model-as-judge** (zero-baseline) pipeline (Task 8.4).
 *
 * Flow: `discover → render → judge → report`. No baselines are read or written.
 * Each rendered screenshot is evaluated against design intent (Figma frame when
 * configured, otherwise UI heuristics). Returns a {@link RunResult} whose
 * `judgements` array carries the verdicts; `diffs` is left empty.
 *
 * @experimental Gated behind `--mode judge --experimental`.
 */
export async function runJudgePipeline(
  config: FrontguardConfig,
  reporter: Reporter,
): Promise<RunResult> {
  return withCliTrace(async (trace) => judgeCapturedPages(await withPreviewUrl(config), reporter, trace));
}

async function judgeCapturedPages(
  config: FrontguardConfig,
  rp: Reporter,
  trace: CliTrace,
): Promise<RunResult> {
  const totalStart = performance.now();
  const timing: RunTiming = { discovery: 0, render: 0, compare: 0, ai: 0, total: 0 };

  if (!config.ai) {
    throw new Error('Judge mode requires AI configuration (config.ai with a provider + model).');
  }

  // Stage 1: DISCOVER ------------------------------------------------------
  rp.onStageStart('discover', 'Determining routes to judge…');
  let routes: Route[] = [];
  let cannotJudge: SetupError | undefined;
  try {
    const found = new Discovery();
    const [discovered, duration] = await timed(() => discoverAllRoutes(config, found));
    routes = discovered;
    warnAboutUselessExclude(found, config);
    timing.discovery = duration;
    rp.onStageComplete('discover', `Found ${plural(routes.length, 'route')}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (isUnreachableHostError(msg)) {
      rp.onStageComplete(
        'discover',
        `Failed — ${config.baseUrl} is unreachable`,
      );
      if (!rp.needsResult) throw new UnreachableBaseUrlError(config.baseUrl, err);
    } else if (err instanceof SetupError) {
      rp.onStageComplete('discover', 'Failed');
      if (!rp.needsResult) throw err;
      cannotJudge = err;
    } else {
      logger.error(`Discovery failed: ${msg}`);
      rp.onStageComplete('discover', 'Failed — falling back to /');
    }
    routes = [{ path: '/', label: 'Home', discoveredVia: 'config' }];
  }
  if (routes.length === 0) {
    routes = [{ path: '/', label: 'Home', discoveredVia: 'config' }];
  }

  const totalCombinations = routes.length * config.viewports.length * config.browsers.length;

  // Stage 2: RENDER --------------------------------------------------------
  let shots: ScreenshotResult[] = [];
  const captureSpan = trace.start('frontguard.capture');
  rp.onStageStart('render', `Capturing ${plural(totalCombinations, 'screenshot')}…`);
  try {
    if (cannotJudge) throw cannotJudge;
    const [captured, duration] = await timed(() => renderPages(routes, config, reportCaptures(rp)));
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
      rp.onStageComplete('render', 'Failed');
      if (!rp.needsResult) throw err;
      logger.error(msg.replace(/\n/g, '\n    '));
      shots = failedCaptures(routes, config, err);
    } else {
      logger.error(`Render stage failed: ${msg}`);
      rp.onStageComplete('render', `Failed: ${msg}`);
    }
  }

  if (shots.length === 0) {
    const empty = buildJudgeResult([], timing, totalStart, config);
    await rp.onComplete(empty);
    return empty;
  }

  // Stage 3: JUDGE ---------------------------------------------------------
  rp.onStageStart('analyze', `Judging ${plural(shots.length, 'screenshot')} with ${config.ai.provider}/${config.ai.model}…`);
  const judgements: JudgeResult[] = [];
  const judgeConfig = config.judge;
  const aiUsage = new AIUsageTracker(config.ai.maxCalls);
  const judgeSpan = trace.start('frontguard.analyze');
  const { fetchDesignReference, judgeScreenshot } = await loadFixStage();

  // Cache Figma references per route (share in-flight promise across concurrent viewports).
  const referenceCache = new Map<string, Promise<Buffer | null>>();
  async function referenceFor(rpath: string): Promise<Buffer | undefined> {
    if (!judgeConfig?.figmaFileKey || !judgeConfig.figmaPages) return undefined;
    let pending = referenceCache.get(rpath);
    if (!pending) {
      pending = fetchDesignReference(
        {
          fileKey: judgeConfig.figmaFileKey,
          pages: judgeConfig.figmaPages,
          scale: judgeConfig.figmaScale,
        },
        rpath,
      );
      referenceCache.set(rpath, pending);
    }
    const resolved = await pending;
    return resolved ?? undefined;
  }

  const [judgeOutcomes, judgeDuration] = await timed(async () => {
    return processBatched(shots, AI_BATCH_SIZE, async (shot, index) => {
      if (shot.httpStatus !== undefined) throw new Error(statusProblem(shot.route, shot.httpStatus, config));
      if (shot.buffer.length === 0) throw new Error(shot.consoleErrors[0] ?? 'There is no screenshot of this page.');
      if (!aiUsage.tryReserve()) {
        judgements.push({
          route: shot.route,
          viewport: shot.viewport,
          browser: shot.browser,
          ...(shot.mode ? { mode: shot.mode } : {}),
          pass: false,
          confidence: 0,
          issues: [],
          withDesignReference: false,
          skipped: 'budget',
        });
        rp.onStageProgress('analyze', index + 1, shots.length, `${shot.route.path} @ ${shot.viewport}px → skipped (ai.maxCalls)`);
        return;
      }
      const figmaReference = await referenceFor(shot.route.path);
      const verdict = await judgeScreenshot(shot, { ai: config.ai!, figmaReference, onCall: aiUsage.record });
      judgements.push(verdict);
      rp.onStageProgress(
        'analyze',
        index + 1,
        shots.length,
        `${shot.route.path} @ ${shot.viewport}px → ${verdict.pass ? 'pass' : 'fail'}`,
      );
    });
  });
  let judgeFailures = 0;
  for (let i = 0; i < judgeOutcomes.length; i++) {
    const outcome = judgeOutcomes[i];
    if (outcome.status === 'fulfilled') continue;

    judgeFailures++;
    const shot = shots[i];
    if (!shot) continue;
    const msg = outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason);
    judgements.push({
      route: shot.route,
      viewport: shot.viewport,
      browser: shot.browser,
      ...(shot.mode ? { mode: shot.mode } : {}),
      pass: false,
      confidence: 0,
      issues: [],
      withDesignReference: false,
      error: `Judge failed: ${msg}`,
    });
    rp.onStageProgress(
      'analyze',
      i + 1,
      shots.length,
      `${shot.route.path} @ ${shot.viewport}px → error`,
    );
  }
  timing.ai = judgeDuration;
  if (judgeFailures > 0) {
    logger.error(`Judge failed for ${judgeFailures} screenshot(s)`);
  }
  if (aiUsage.skipped > 0) {
    logger.warn(`Skipped ${aiUsage.skipped} judge call(s): ai.maxCalls (${config.ai.maxCalls}) reached.`);
  }
  judgeSpan.end(judgeFailures > 0 ? 'error' : 'ok', aiUsage.spanAttributes(0));
  rp.onStageComplete(
    'analyze',
    `Judged ${judgements.length} screenshot(s) in ${judgeDuration}ms${judgeFailures > 0 ? `; ${judgeFailures} failed` : ''}`,
  );

  timing.total = Math.round(performance.now() - totalStart);
  const result = buildJudgeResult(judgements, timing, totalStart, config);
  result.aiUsage = aiUsage.summary();
  if (result.aiUsage.totals.calls > 0 || result.aiUsage.skipped.budget > 0) {
    logger.info(`AI usage: ${formatAIUsage(result.aiUsage)}`);
  }
  const hx = await overflowReports(shots);
  if (hx.length > 0) result.horizontalOverflow = hx;
  await rp.onComplete(result);
  return result;
}
