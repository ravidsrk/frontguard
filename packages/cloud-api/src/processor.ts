import { redact } from './cli/utils/redact.js';
import { pageName } from './page-spelling.js';
import { judgeResults, shotKey } from './expected-pages.js';
import type { Opens, Run, RunResult } from './types.js';
import { generateReportHtml } from './report-html.js';
import { shotOfImage, type PendingScreenshot } from './storage/persist-screenshots.js';
import type { BaselineRestore, MaskRegion, RunResult as SandboxResult } from './daytona-runner.js';
import { isBaselineComparison, isResultError, NO_COMPARISON_ERROR } from './outcome.js';
import { SandboxError } from './sandbox-error.js';

/**
 * Optional hook invoked with the screenshots a run produced, so the caller can
 * persist them (R2 + metadata). Kept as a callback to keep `processRun`
 * decoupled from storage bindings and easy to test. It sets the `id` of each one it stored.
 */
export type ScreenshotSink = (screenshots: PendingScreenshot[]) => Promise<void>;

/** Error of a run on a server that has no sandbox to take screenshots in. */
export const NO_SANDBOX_ERROR = 'No screenshots were taken, because this server has no DAYTONA_API_KEY';

/**
 * Whether a run failed because no sandbox could be started, which costs nothing. A server without a key for sandboxes does
 * not count here: it never takes a picture.
 */
export const usedNoSandbox = ({ status, duration, error }: Pick<Run, 'status' | 'duration' | 'error'>): boolean =>
  status === 'failed' && duration === undefined && error !== NO_SANDBOX_ERROR;

/** Subset of the Worker env that `processRun` reads. */
export interface ProcessorEnv {
  DAYTONA_API_KEY?: string;
  OPENAI_API_KEY?: string;
  ANTHROPIC_API_KEY?: string;
  FRONTGUARD_OPENAI_KEY?: string;
  FRONTGUARD_ANTHROPIC_KEY?: string;
}

/**
 * Process a visual regression run.
 *
 * When `env.DAYTONA_API_KEY` is set, spins up an ephemeral Daytona sandbox
 * with Playwright and runs real screenshots. {@link judgeResults} then holds the
 * answer against what was asked for. The run is `completed` only when at least
 * one result is a baseline comparison. Otherwise it is `failed`.
 * With no Daytona key there is nothing to compare, so the run is `failed`
 * rather than reported `completed`.
 *
 * Workers do not expose Node's env globals, so the secret is read from the
 * Worker binding the caller passes in.
 *
 * If `onScreenshots` is supplied, any screenshots downloaded from the sandbox
 * are handed to it for persistence before the function resolves.
 *
 * `baselineRestore`, when supplied, carries the project's prior baselines so the
 * sandbox can compare against them instead of treating every screenshot as a
 * new baseline (cloud-1).
 */
export interface ProcessRunOptions {
  /**
   * Whether the caller's plan permits platform-hosted AI analysis.
   * Defaults to `true` when omitted so direct unit callers with explicit `run.ai`
   * continue to work; HTTP handlers pass the plan's actual entitlement.
   */
  allowAi?: boolean;
  /** Regions the run's owner chose to ignore. */
  masks?: MaskRegion[];
  /** The address and paths to open, when those of the run leave out a secret. */
  opens?: Opens;
}

/** The pictures of a run that were stored and that show a page, not a difference. */
function storedShots(run: Run, screenshots: readonly PendingScreenshot[]): Set<string> {
  const routes = run.routes.map((r) => (typeof r === 'string' ? r : r.path));
  const shots = screenshots.filter((image) => image.id && image.type === 'current').map((image) => shotOfImage(image, routes));
  return new Set(shots.flatMap((shot) => (shot ? [shotKey(shot)] : [])));
}

/** Puts the pages that the CLI left out on the run. One that was asked for has a result, which says why. */
function noteNotChecked(run: Run, { notChecked = [], notCheckedReasons = {} }: Pick<SandboxResult, 'notChecked' | 'notCheckedReasons'>): void {
  const asked = new Set(run.routes.map((r) => (typeof r === 'string' ? r : r.path)));
  const pages = notChecked.filter((page) => !asked.has(pageName(page)));
  if (pages.length === 0) return;
  const reasonOf = (page: string) => (Object.hasOwn(notCheckedReasons, page) ? [[pageName(page), redact(notCheckedReasons[page]!)]] : []);
  run.notChecked = pages.map(pageName);
  run.notCheckedReasons = Object.fromEntries(pages.flatMap(reasonOf));
}

export async function processRun(
  run: Run,
  env: ProcessorEnv,
  onScreenshots?: ScreenshotSink,
  baselineRestore?: BaselineRestore,
  options?: ProcessRunOptions,
): Promise<void> {
  run.status = 'running';

  try {
    const hasDaytona = !!env.DAYTONA_API_KEY;

    if (hasDaytona) {
      // Lazy-import to avoid loading @daytona/sdk when not needed
      const { executeInSandbox } = await import('./daytona-runner.js');
      const aiEnabled = run.ai != null && options?.allowAi !== false;
      const aiProvider = aiEnabled ? run.ai!.provider.toLowerCase() : undefined;
      const openaiKey =
        aiEnabled && aiProvider === 'openai'
          ? (env.OPENAI_API_KEY ?? env.FRONTGUARD_OPENAI_KEY)
          : undefined;
      const anthropicKey =
        aiEnabled && aiProvider === 'anthropic'
          ? (env.ANTHROPIC_API_KEY ?? env.FRONTGUARD_ANTHROPIC_KEY)
          : undefined;
      // Without its pictures a run still has results.
      const store = async (images: PendingScreenshot[]): Promise<void> => {
        try {
          await onScreenshots!(images);
        } catch (err) {
          console.error(`[runs] the images of run ${run.id} were not stored`, err);
        }
      };
      const sandboxResult = await executeInSandbox({
        url: options?.opens?.url ?? run.url,
        routes: options?.opens ? run.routes.map((route, i) => ({ ...route, opens: options.opens!.paths[i] })) : run.routes,
        viewports: run.viewports,
        browsers: run.browsers,
        threshold: run.threshold,
        maxHeight: run.maxHeight,
        viewportHeight: run.viewportHeight,
        ai: aiEnabled ? (run.ai ?? undefined) : undefined,
        ...(openaiKey ? { openaiKey } : {}),
        ...(anthropicKey ? { anthropicKey } : {}),
        daytonaApiKey: env.DAYTONA_API_KEY,
        baselineRestore,
        ...(options?.masks?.length ? { masks: options.masks } : {}),
        ...(onScreenshots ? { onImages: store } : {}),
      });

      if (typeof sandboxResult.duration === 'number' && Number.isFinite(sandboxResult.duration) && sandboxResult.duration >= 0) {
        run.duration = sandboxResult.duration;
      }

      // Before the judgement, because a first picture counts only once it is stored. Most were stored from the sandbox.
      const inMemory = (sandboxResult.screenshots ?? []).filter(({ bytes }) => typeof bytes !== 'function');
      if (onScreenshots && inMemory.length > 0) await store(inMemory);
      const stored = onScreenshots && storedShots(run, sandboxResult.screenshots ?? []);
      const results = judgeResults(run, sandboxResult.results, baselineRestore, sandboxResult.notRestored, stored, sandboxResult.notCheckedReasons);
      noteNotChecked(run, sandboxResult);

      run.results = results.map((r) => ({
        route: r.route,
        viewport: r.viewport,
        // Preserve the browser dimension — the sandbox emits one result per
        // browser×viewport×route, and the MCP diffId encodes browser so
        // multi-browser runs don't collapse to one diff (mcp-9).
        browser: r.browser,
        status: r.status,
        diffPercentage: r.diffPercentage,
        classification: r.classification,
        timestamp: r.timestamp || new Date().toISOString(),
        ...(r.truncatedHeight ? { truncatedHeight: r.truncatedHeight } : {}),
        ...(r.hiddenBelow ? { hiddenBelow: r.hiddenBelow } : {}),
        ...(r.error ? { error: redact(r.error) } : {}),
        // Carry the AI-generated fix through to D1 (results is a JSON blob) so
        // the MCP `get_suggested_fix` tool can return it instead of a canned
        // null (mcp-2).
        ...(r.suggestedFix ? { suggestedFix: r.suggestedFix } : {}),
      }));

      // Empty output and first-capture markers are not comparisons. The old
      // path still set `completed` after a CLI invocation that never diffed.
      // Images are still stored so a reviewer can approve them later. The run
      // stays `failed` because nothing was diffed.
      if (!results.some((r) => isBaselineComparison(r))) {
        run.status = 'failed';
        // Without a single picture there is nothing to save as a baseline, so say what went wrong.
        const hasPicture = stored ? stored.size > 0 : !results.every(isResultError);
        run.error = (!hasPicture && run.results.find((r) => r.error)?.error) || NO_COMPARISON_ERROR;
        return;
      }

      run.completedAt = new Date().toISOString();

      // The report of the CLI does not know what was found wrong with its answer.
      const isAsReported = results.length === sandboxResult.results.length && results.every((r, i) => r === sandboxResult.results[i]);
      if (isAsReported && sandboxResult.reportHtml && sandboxResult.reportHtml !== '<p>No report generated</p>') {
        run.reportHtml = sandboxResult.reportHtml;
      } else {
        run.reportHtml = generateReportHtml({ ...run, status: 'completed' });
      }
    } else {
      // No sandbox, so nothing was diffed against a baseline. Record the
      // marker the caller would have seen, but do not report the run completed.
      const results: RunResult[] = [];
      for (const route of run.routes) {
        for (const viewport of run.viewports) {
          results.push({
            route: typeof route === 'string' ? route : route.path,
            viewport,
            status: 'new_baseline',
            diffPercentage: 0,
            timestamp: new Date().toISOString(),
          });
        }
      }
      run.results = results;
      run.status = 'failed';
      run.error = NO_SANDBOX_ERROR;
      return;
    }

    run.status = 'completed';
    run.reportUrl = `/v1/reports/${run.id}`;
  } catch (err) {
    run.status = 'failed';
    run.error = redact(err instanceof Error ? err.message : String(err));
    // The sandbox was used, so its time counts even though the run failed.
    if (err instanceof SandboxError) run.duration = err.durationMs;
  }
}
