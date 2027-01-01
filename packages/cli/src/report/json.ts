/**
 * JSON reporter for Frontguard.
 *
 * Outputs the full RunResult as formatted JSON to stdout.
 * Useful for CI pipelines, scripting, and machine consumption.
 * Image buffers are excluded from output to keep it manageable.
 *
 * @module report/json
 */

import type { Reporter, PipelineStage, RunResult, DiffResult, DiffCluster } from '../core/types.js';
import { DEFAULT_AI_MODELS } from '../core/config.js';
import { redactDeep } from '../utils/redact.js';
import { QuietProgress, STAGE_LABELS } from './progress.js';

// ---------------------------------------------------------------------------
// JSON Reporter
// ---------------------------------------------------------------------------

export class JSONReporter implements Reporter {
  readonly needsResult = true;

  constructor(private readonly print = (text: string): void => console.log(text)) {}

  private quiet = new QuietProgress();

  onStageStart(_stage: PipelineStage, _detail?: string): void {
    this.quiet.start();
  }

  onStageProgress(stage: PipelineStage, current: number, total: number, _detail?: string): void {
    this.quiet.show(STAGE_LABELS[stage] ?? stage, current, total);
  }

  onStageComplete(_stage: PipelineStage, _detail?: string): void {
    // No-op
  }

  onError(error: Error): void {
    const output = redactDeep({
      error: true,
      message: error.message,
      stack: error.stack,
    });
    this.print(JSON.stringify(output, null, 2));
  }

  onComplete(result: RunResult): void {
    const output = redactDeep(serializeRunResult(result));
    this.print(JSON.stringify(output, null, 2));
  }
}

// ---------------------------------------------------------------------------
// Serialization
// ---------------------------------------------------------------------------

interface SerializedDiff {
  route: string;
  label?: string;
  viewport: number;
  browser: string;
  mode?: string;
  status: string;
  /** Compared with a design and not with a baseline. `tolerance` is the limit, from 0 to 1. */
  design?: { tolerance: number };
  diffPercentage: number;
  windowMax?: number;
  hasBaselineImage: boolean;
  hasCurrentImage: boolean;
  hasDiffImage: boolean;
  comparisonMethod?: 'byte-identical' | 'pixelmatch';
  ssim?: number;
  ssimOverride?: boolean;
  clusters?: DiffCluster[];
  stability?: DiffResult['stability'];
  redactedCount?: number;
  /** Height of the whole page, when only its first `config.maxHeight` px were captured. */
  truncatedHeight?: number;
  /** Pixels below what shows of a part of the page that scrolls for itself. They are not in the screenshot. */
  hiddenBelow?: number;
  aiAnalysis?: {
    classification: string;
    explanation: string;
    severity: string;
    confidence: number;
    suggestedFix?: string;
  };
  /** Present when the analysis was skipped because `ai.maxCalls` was reached. */
  aiSkipped?: 'budget';
  suggestedFix?: {
    fixType: string;
    category: string;
    patch: string;
    confidence: number;
    explanation: string;
    target?: string;
    patternId?: string;
  };
  fixVerification?: {
    fixApplied: boolean;
    diffPercentage: number;
    verified: boolean;
    error?: string;
  };
  aiError?: string;
  dimensionNote?: string;
  /** Another site that a page without a baseline led to, such as a login. */
  landed?: string;
  error?: string;
}

interface SerializedRunResult {
  baselineUpdate?: boolean;
  baselineRefusal?: string;
  summary: RunResult['summary'];
  timing: RunResult['timing'];
  diffs: SerializedDiff[];
  judgements?: RunResult['judgements'];
  accessibility?: RunResult['accessibility'];
  accessibilityIncomplete?: RunResult['accessibilityIncomplete'];
  /** Why the accessibility plugin fails the run. Exit code 2. */
  accessibilityFailure?: RunResult['accessibilityFailure'];
  textSnapshots?: RunResult['textSnapshots'];
  horizontalOverflow?: RunResult['horizontalOverflow'];
  perf?: RunResult['perf'];
  /** True when a page is over a budget and the plugin was told to fail the run for it. Exit code 1. */
  perfBudgetFailed?: RunResult['perfBudgetFailed'];
  /** How this setup differs from the one that made the baselines. `strictFailure` means exit code 2. */
  fingerprintCheck?: RunResult['fingerprintCheck'];
  /** Pages in whose place the app showed another one, such as its login, in words. */
  otherPages?: RunResult['otherPages'];
  thirdPartyScripts?: RunResult['thirdPartyScripts'];
  /** Model-call accounting: one record per call, totals, and budget skips. */
  aiUsage?: RunResult['aiUsage'];
  /** Pages that were not checked. Without a reason in `notCheckedReasons`, `onlyChanged` left them out. */
  notChecked?: string[];
  notCheckedReasons?: Record<string, string>;
  /** What a baseline update did: shots without a baseline before, with another picture now, and as before. */
  savedBaselines?: RunResult['savedBaselines'];
  savedTexts?: RunResult['savedTexts'];
  config: {
    project?: string;
    baseUrl: string;
    viewports: number[];
    browsers: string[];
    threshold: number;
    maxHeight: number;
    outputDir: string;
    ai?: { provider: string; model: string };
  };
}

/**
 * Serialize RunResult to a JSON-safe structure.
 * Strips Buffer fields (images) and includes only metadata.
 */
function serializeRunResult(result: RunResult): SerializedRunResult {
  return {
    baselineUpdate: result.baselineUpdate,
    baselineRefusal: result.baselineRefusal,
    summary: result.summary,
    timing: result.timing,
    diffs: result.diffs.map(serializeDiff),
    judgements: result.judgements,
    accessibility: result.accessibility,
    accessibilityIncomplete: result.accessibilityIncomplete,
    accessibilityFailure: result.accessibilityFailure,
    // The whole text is only for `review.json`.
    textSnapshots: result.textSnapshots?.map(({ body: _body, before: _before, ...row }) => row),
    ...(result.horizontalOverflow ? { horizontalOverflow: result.horizontalOverflow } : {}),
    perf: result.perf,
    perfBudgetFailed: result.perfBudgetFailed,
    fingerprintCheck: result.fingerprintCheck,
    ...(result.otherPages ? { otherPages: result.otherPages } : {}),
    thirdPartyScripts: result.thirdPartyScripts,
    ...(result.aiUsage ? { aiUsage: result.aiUsage } : {}),
    ...(result.notChecked ? { notChecked: result.notChecked } : {}),
    ...(result.notCheckedReasons ? { notCheckedReasons: result.notCheckedReasons } : {}),
    ...(result.savedBaselines ? { savedBaselines: result.savedBaselines } : {}),
    ...(result.savedTexts ? { savedTexts: result.savedTexts } : {}),
    config: {
      ...(result.config.project ? { project: result.config.project } : {}),
      baseUrl: result.config.baseUrl,
      viewports: result.config.viewports,
      browsers: [...result.config.browsers],
      threshold: result.config.threshold,
      maxHeight: result.config.maxHeight,
      outputDir: result.config.outputDir,
      ai: result.config.ai
        ? {
            provider: result.config.ai.provider,
            model: result.config.ai.model ?? DEFAULT_AI_MODELS[result.config.ai.provider],
          }
        : undefined,
    },
  };
}

function serializeDiff(diff: DiffResult): SerializedDiff {
  const serialized: SerializedDiff = {
    route: diff.route.path,
    label: diff.route.label,
    viewport: diff.viewport,
    browser: diff.browser,
    ...(diff.mode ? { mode: diff.mode } : {}),
    status: diff.status,
    ...(diff.design ? { design: diff.design } : {}),
    diffPercentage: diff.diffPercentage,
    ...(diff.windowMax !== undefined ? { windowMax: diff.windowMax } : {}),
    hasBaselineImage: diff.comparedAgainstBaseline ?? !!diff.baselineImage,
    hasCurrentImage: !!diff.currentImage,
    hasDiffImage: !!diff.diffImage,
    comparisonMethod: diff.comparisonMethod,
    ...(diff.landed ? { landed: diff.landed.split(/[?#]/)[0] } : {}),
  };

  if (diff.ssim !== undefined) {
    serialized.ssim = diff.ssim;
  }

  if (diff.ssimOverride !== undefined) {
    serialized.ssimOverride = diff.ssimOverride;
  }

  if (diff.clusters && diff.clusters.length > 0) {
    serialized.clusters = diff.clusters;
  }

  if (diff.stability) {
    serialized.stability = diff.stability;
  }

  if (diff.truncatedHeight !== undefined) serialized.truncatedHeight = diff.truncatedHeight;
  if (diff.hiddenBelow !== undefined) serialized.hiddenBelow = diff.hiddenBelow;
  if (diff.redactedCount !== undefined) {
    serialized.redactedCount = diff.redactedCount;
  }

  if (diff.aiAnalysis) {
    serialized.aiAnalysis = {
      classification: diff.aiAnalysis.classification,
      explanation: diff.aiAnalysis.explanation,
      severity: diff.aiAnalysis.severity,
      confidence: diff.aiAnalysis.confidence,
      suggestedFix: diff.aiAnalysis.suggestedFix,
    };
  }

  if (diff.aiSkipped) {
    serialized.aiSkipped = diff.aiSkipped;
  }

  if (diff.suggestedFix) {
    serialized.suggestedFix = {
      fixType: diff.suggestedFix.fixType,
      category: diff.suggestedFix.category,
      patch: diff.suggestedFix.patch,
      confidence: diff.suggestedFix.confidence,
      explanation: diff.suggestedFix.explanation,
      target: diff.suggestedFix.target,
      ...(diff.suggestedFix.patternId ? { patternId: diff.suggestedFix.patternId } : {}),
    };
  }

  if (diff.fixVerification) {
    serialized.fixVerification = {
      fixApplied: diff.fixVerification.fixApplied,
      diffPercentage: diff.fixVerification.diffPercentage,
      verified: diff.fixVerification.verified,
      error: diff.fixVerification.error,
    };
  }

  if (diff.aiError) {
    serialized.aiError = diff.aiError;
  }

  if (diff.dimensionNote) {
    serialized.dimensionNote = diff.dimensionNote;
  }

  if (diff.error) {
    serialized.error = diff.error;
  }

  return serialized;
}
