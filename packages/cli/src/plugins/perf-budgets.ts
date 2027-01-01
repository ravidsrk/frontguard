/**
 * Performance Budgets Plugin
 *
 * Collects performance metrics during rendering and enforces budget
 * thresholds. Fails the run (optionally) when budgets are exceeded.
 *
 * @module plugins/perf-budgets
 */

import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { FrontguardPlugin, PluginContext } from '../core/plugins.js';
import { warnAboutOptions } from './options.js';
import type {
  BrowserEngine,
  ScreenshotResult,
  DiffResult,
  RunResult,
  FrontguardConfig,
  Route,
  PerfReport,
} from '../core/types.js';

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

export interface PerfBudgetConfig {
  /** Performance budgets per metric. */
  budgets: {
    /** Largest Contentful Paint in ms. */
    lcp?: number;
    /** Cumulative Layout Shift. */
    cls?: number;
    /**
     * First Input Delay in ms.
     * @deprecated It needs a person's click, so it is never measured here. Use `tbt`.
     */
    fid?: number;
    /** Total Blocking Time in ms. */
    tbt?: number;
    /** Time to First Byte in ms. */
    ttfb?: number;
    /** Max page weight in KB. */
    maxPageWeight?: number;
    /** Max number of requests. */
    maxRequests?: number;
  };
  /** Fail the run if budgets are exceeded (vs just warning). */
  failOnBudgetExceeded?: boolean;
  /**
   * Track run-over-run regressions: persist this run's metrics and flag any
   * metric that degraded beyond {@link regressionThreshold} since the last run.
   * Surfaces "↑ since last run" deltas in reports, in addition to static budgets.
   */
  trackRegressions?: boolean;
  /** Directory where per-run metrics are persisted. Default `.frontguard/perf-history`. */
  historyDir?: string;
  /**
   * Relative increase that counts as a regression (0.2 = 20% worse than the
   * previous run). Default `0.2`.
   */
  regressionThreshold?: number;
}

/** Persisted metrics keyed by {@link metricKey}, for run-over-run comparison. */
type MetricsHistory = Record<string, PerfMetrics>;

const METRICS_HISTORY_FILE = 'metrics.json';

/** Metrics compared run-over-run. All are "lower is better". */
const TRACKED_METRICS: Array<{
  key: string;
  unit: string;
  /** Returns the comparable value (e.g. bytes → KB), or undefined if absent. */
  valueOf: (m: PerfMetrics) => number | undefined;
  /** From here on, a value counts as worse when the last one was 0. Without it, 0 says that nothing was measured. */
  worseThanNone?: number;
  /** A smaller rise is chance, however many percent it is. */
  minRise?: number;
}> = [
  { key: 'lcp', unit: 'ms', valueOf: (m) => m.lcp, minRise: 50 },
  { key: 'cls', unit: '', valueOf: (m) => m.cls, worseThanNone: 0.01, minRise: 0.01 },
  { key: 'ttfb', unit: 'ms', valueOf: (m) => m.ttfb, minRise: 50 },
  { key: 'pageWeight', unit: 'KB', valueOf: (m) => (m.pageWeight !== undefined ? m.pageWeight / 1024 : undefined) },
];

// ---------------------------------------------------------------------------
// Metric Types
// ---------------------------------------------------------------------------

export interface PerfMetrics {
  /** Number of resource requests. */
  resources: number;
  /** Total page weight in bytes. */
  pageWeight: number;
  /** Time to First Byte in ms. */
  ttfb: number;
  /** DOM Content Loaded time in ms. */
  domContentLoaded: number;
  /** Largest Contentful Paint in ms (estimated from DOM snapshot). */
  lcp?: number;
  /** Cumulative Layout Shift (estimated). */
  cls?: number;
}

export interface BudgetCheckResult {
  route: string;
  viewport: number;
  browser?: BrowserEngine;
  mode?: string;
  metrics: PerfMetrics;
  violations: BudgetViolation[];
  passed: boolean;
}

export interface BudgetViolation {
  metric: string;
  actual: number;
  budget: number;
  unit: string;
}

// ---------------------------------------------------------------------------
// Perf Script (injected via metadata for the renderer to pick up)
// ---------------------------------------------------------------------------

/**
 * Script injected into pages to collect performance metrics.
 * Results are stored in a hidden DOM element for extraction from domSnapshot.
 */
export const PERF_COLLECTION_SCRIPT = `
  (function() {
    try {
      // With \`freezeTime\`, the page's own \`performance\` lists nothing.
      var list = window.__fg_entries || function(type) { return performance.getEntriesByType(type); };
      var entries = list('resource');
      var navEntries = list('navigation');
      var nav = navEntries[0] || {};
      // Browsers report these two only to an observer. The renderer starts one before the page loads.
      var lcpVal = window.__fg_lcp;
      var clsVal = window.__fg_cls;

      var metrics = {
        resources: entries.length,
        pageWeight: entries.reduce(function(s, r) { return s + (r.transferSize || 0); }, 0),
        ttfb: nav.responseStart ? Math.max(0, nav.responseStart - (nav.requestStart || 0)) : 0,
        domContentLoaded: nav.domContentLoadedEventEnd
          ? Math.max(0, nav.domContentLoadedEventEnd - (nav.startTime || 0))
          : 0,
      };
      if (typeof lcpVal === 'number' && isFinite(lcpVal)) metrics.lcp = lcpVal;
      if (typeof clsVal === 'number' && isFinite(clsVal)) metrics.cls = clsVal;

      window.__frontguard_perf = metrics;

      try {
        var el = document.createElement('script');
        el.type = 'application/json';
        el.id = '__frontguard_perf_data';
        el.textContent = JSON.stringify(metrics);
        document.body.appendChild(el);
      } catch(e) {
        // A page with Trusted Types refuses this. The renderer takes the returned value.
      }
      return metrics;
    } catch(e) {
      // Silently fail — perf collection is best-effort
      return null;
    }
  })();
`;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Extract perf metrics from a DOM snapshot string.
 * Uses `lastIndexOf` so page content cannot spoof an earlier marker tag.
 */
export function extractMetricsFromSnapshot(domSnapshot: string): PerfMetrics | null {
  const markerStart = 'id="__frontguard_perf_data">';
  const idx = domSnapshot.lastIndexOf(markerStart);
  if (idx === -1) return null;

  const jsonStart = idx + markerStart.length;
  const jsonEnd = domSnapshot.indexOf('</script>', jsonStart);
  if (jsonEnd === -1) return null;

  try {
    return JSON.parse(domSnapshot.slice(jsonStart, jsonEnd)) as PerfMetrics;
  } catch {
    return null;
  }
}

/**
 * Check collected metrics against budget thresholds.
 */
export function checkBudgets(
  metrics: PerfMetrics,
  budgets: PerfBudgetConfig['budgets'],
): BudgetViolation[] {
  const violations: BudgetViolation[] = [];

  if (budgets.ttfb !== undefined && metrics.ttfb > budgets.ttfb) {
    violations.push({ metric: 'ttfb', actual: metrics.ttfb, budget: budgets.ttfb, unit: 'ms' });
  }

  if (budgets.lcp !== undefined && metrics.lcp !== undefined && metrics.lcp > budgets.lcp) {
    violations.push({ metric: 'lcp', actual: metrics.lcp, budget: budgets.lcp, unit: 'ms' });
  }

  if (budgets.cls !== undefined && metrics.cls !== undefined && metrics.cls > budgets.cls) {
    violations.push({ metric: 'cls', actual: metrics.cls, budget: budgets.cls, unit: '' });
  }

  if (budgets.tbt !== undefined) {
    // TBT is estimated from domContentLoaded — rough proxy
    const estimatedTbt = Math.max(0, metrics.domContentLoaded - 200);
    if (estimatedTbt > budgets.tbt) {
      violations.push({ metric: 'tbt', actual: estimatedTbt, budget: budgets.tbt, unit: 'ms' });
    }
  }

  if (budgets.maxPageWeight !== undefined) {
    const weightKB = metrics.pageWeight / 1024;
    if (weightKB > budgets.maxPageWeight) {
      violations.push({ metric: 'maxPageWeight', actual: weightKB, budget: budgets.maxPageWeight, unit: 'KB' });
    }
  }

  if (budgets.maxRequests !== undefined && metrics.resources > budgets.maxRequests) {
    violations.push({ metric: 'maxRequests', actual: metrics.resources, budget: budgets.maxRequests, unit: 'reqs' });
  }

  return violations;
}

/**
 * Names one screenshot, also in the history file. The same page in another mode or browser has
 * numbers of its own. Without a mode, a page in Chromium keeps the name that older files use.
 */
function metricKey(shot: Pick<DiffResult, 'route' | 'viewport' | 'browser' | 'mode'>): string {
  const browser = shot.browser === 'chromium' ? '' : shot.browser;
  return [shot.route.path, shot.viewport, shot.mode ?? shot.route.mode ?? '', browser].join('@').replace(/@+$/, '');
}

/**
 * Computes run-over-run regressions: tracked metrics whose value increased by
 * more than `threshold` (a fraction) relative to the previous run. Pure function,
 * exposed for testing. Metrics absent on either run are skipped, and so are those
 * that were 0, except layout shift: 0 is the normal value of a good page.
 */
export function computePerfRegressions(
  prev: PerfMetrics,
  curr: PerfMetrics,
  threshold: number,
): NonNullable<PerfReport['regressions']> {
  const regressions: NonNullable<PerfReport['regressions']> = [];
  for (const t of TRACKED_METRICS) {
    const prevV = t.valueOf(prev);
    const currV = t.valueOf(curr);
    if (prevV === undefined || currV === undefined || (prevV <= 0 && currV < (t.worseThanNone ?? Infinity)) || currV - prevV < (t.minRise ?? 0)) continue;
    const deltaPct = prevV > 0 ? (currV - prevV) / prevV : null;
    if (deltaPct === null || deltaPct > threshold) {
      regressions.push({ metric: t.key, previous: prevV, current: currV, deltaPct, unit: t.unit });
    }
  }
  return regressions;
}

function loadMetricsHistory(historyDir: string): MetricsHistory {
  const path = join(historyDir, METRICS_HISTORY_FILE);
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, 'utf-8')) as MetricsHistory;
  } catch {
    return {};
  }
}

function saveMetricsHistory(historyDir: string, history: MetricsHistory): void {
  mkdirSync(historyDir, { recursive: true });
  writeFileSync(join(historyDir, METRICS_HISTORY_FILE), JSON.stringify(history, null, 2));
}

// ---------------------------------------------------------------------------
// Plugin Factory
// ---------------------------------------------------------------------------

/**
 * Create a performance budgets plugin.
 *
 * Extracts performance metrics from DOM snapshots in afterRender,
 * checks them against configured budgets in afterCompare, and
 * optionally fails the run when budgets are exceeded.
 *
 * @param config - Performance budget configuration
 * @returns A FrontguardPlugin instance
 */
export function createPerfBudgetPlugin(config: PerfBudgetConfig): FrontguardPlugin {
  warnAboutOptions('Performance budget plugin', config, { budgets: 1, failOnBudgetExceeded: 1, trackRegressions: 1, historyDir: 1, regressionThreshold: 1 });
  warnAboutOptions('Performance budget plugin, budgets', config.budgets, { lcp: 1, cls: 1, fid: 1, tbt: 1, ttfb: 1, maxPageWeight: 1, maxRequests: 1 });
  const metricsMap = new Map<string, PerfMetrics>();
  const budgetResults: Array<BudgetCheckResult & { key: string }> = [];
  let hasBudgetFailures = false;

  return {
    name: 'frontguard-perf-budgets',

    // ----- setup -----
    setup(ctx: PluginContext): void {
      const budgetCount = Object.values(config.budgets).filter((v) => v !== undefined).length;

      if (budgetCount === 0) {
        ctx.logger.warn('[frontguard-perf-budgets] no budgets configured — plugin will have no effect');
      }

      if (config.budgets.fid !== undefined) {
        ctx.logger.warn(
          '[frontguard-perf-budgets] the fid budget is not checked: it needs a real click. Use tbt instead.',
        );
      }

      // Store perf script in metadata so the renderer can inject it
      ctx.metadata.set('perf:script', PERF_COLLECTION_SCRIPT);
      ctx.metadata.set('perf:budgets', config.budgets);
    },

    // ----- beforeRender — inject perf collection script into config -----
    beforeRender(input: { routes: Route[]; config: FrontguardConfig }): { routes: Route[]; config: FrontguardConfig } {
      return {
        routes: input.routes,
        config: {
          ...input.config,
          _perfScript: PERF_COLLECTION_SCRIPT,
        } as FrontguardConfig & { _perfScript: string },
      };
    },

    // ----- afterRender -----
    afterRender(shots: ScreenshotResult[], ctx: PluginContext): void {
      for (const shot of shots) {
        const metrics = shot.perfMetrics ?? extractMetricsFromSnapshot(shot.domSnapshot);
        if (metrics) metricsMap.set(metricKey(shot), metrics);
      }

      // Store metrics in shared metadata
      ctx.metadata.set('perf:metrics', new Map(metricsMap));
    },

    // ----- afterCompare -----
    afterCompare(diffs: DiffResult[], ctx: PluginContext): void {
      budgetResults.length = 0;
      hasBudgetFailures = false;
      const unmeasured = new Set<string>();

      for (const diff of diffs) {
        const key = metricKey(diff);
        const metrics = metricsMap.get(key);

        if (diff.design) continue;
        if (!metrics) {
          if (Object.keys(config.budgets).length > 0 && !diff.error) unmeasured.add(diff.route.path);
          continue;
        }

        const violations = checkBudgets(metrics, config.budgets);
        const passed = violations.length === 0;

        if (!passed) hasBudgetFailures = true;

        const mode = diff.mode ?? diff.route.mode;
        budgetResults.push({
          key,
          route: diff.route.path,
          viewport: diff.viewport,
          browser: diff.browser,
          ...(mode ? { mode } : {}),
          metrics,
          violations,
          passed,
        });
      }
      if (unmeasured.size > 0) ctx.logger.warn(`[perf-budgets] No numbers for ${[...unmeasured].join(', ')}, so the budgets were not checked there`);

      // Store results in metadata
      ctx.metadata.set('perf:results', [...budgetResults]);
      ctx.metadata.set('perf:hasBudgetFailures', hasBudgetFailures);
    },

    // ----- afterRun -----
    afterRun(result: RunResult, ctx: PluginContext): void {
      const total = budgetResults.length;
      const failed = budgetResults.filter((r) => !r.passed).length;

      // Run-over-run regression tracking: load the previous run's metrics so we
      // can flag any metric that degraded since last time, then persist this
      // run's metrics for the next comparison.
      const trackRegressions = config.trackRegressions ?? false;
      const historyDir = config.historyDir ?? '.frontguard/perf-history';
      const regressionThreshold = config.regressionThreshold ?? 0.2;
      const prevMetrics = trackRegressions ? loadMetricsHistory(historyDir) : {};
      const nextMetrics: MetricsHistory = trackRegressions ? { ...prevMetrics } : {};

      // Surface results onto the RunResult so reporters can correlate perf
      // budget violations with the visual diff of the same screenshot
      // (canonical-delivery pattern, mirroring the a11y plugin).
      if (budgetResults.length > 0) {
        result.perf = budgetResults.map((r): PerfReport => {
          const report: PerfReport = {
            route: r.route,
            viewport: r.viewport,
            browser: r.browser,
            ...(r.mode ? { mode: r.mode } : {}),
            metrics: {
              lcp: r.metrics.lcp,
              cls: r.metrics.cls,
              ttfb: r.metrics.ttfb,
              pageWeight: r.metrics.pageWeight,
              resources: r.metrics.resources,
            },
            violations: r.violations,
          };
          if (trackRegressions) {
            const prev = prevMetrics[r.key];
            if (prev) {
              const regressions = computePerfRegressions(prev, r.metrics, regressionThreshold);
              if (regressions.length > 0) report.regressions = regressions;
            }
            nextMetrics[r.key] = r.metrics;
          }
          return report;
        });
      }

      // Persist this run's metrics after results are built (transactional —
      // a run that aborts before afterRun won't advance the baseline).
      if (trackRegressions) saveMetricsHistory(historyDir, nextMetrics);

      // Store summary in metadata for reporters
      ctx.metadata.set('perf:summary', { total, passed: total - failed, failed });

      if (hasBudgetFailures && config.failOnBudgetExceeded) {
        result.perfBudgetFailed = true;
        process.exitCode = 1;
      }
    },
  };
}
