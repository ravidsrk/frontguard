/**
 * Accessibility audit plugin (Task 5.1).
 *
 * Runs `@axe-core/playwright` against each rendered route, in the same browser
 * pass timeframe as visual regression. Reports WCAG violations with rule id,
 * impact, affected element, and remediation guidance — surfaced in console,
 * HTML, and PR reports.
 *
 * Design:
 * - `@axe-core/playwright` is an **optional** peer dependency. If it (or
 *   Playwright) is unavailable, the plugin warns once and skips — it never
 *   fails the run for a missing dependency.
 * - By default a11y violations are reported as warnings and do **not** fail the
 *   run. Set `failOnViolation: true` to make violations at or above `impact`
 *   fail the build: `afterRender` throws, the run goes on to the comparison and the
 *   report, and then exits 2. `update-baselines` does not write.
 * - Results are stored on the plugin context metadata under
 *   {@link ACCESSIBILITY_RESULTS_KEY} so reporters can read them.
 *
 * @module plugins/accessibility
 */

import type { FrontguardPlugin, PluginContext } from '../core/plugins.js';
import type {
  AccessibilityResult,
  AccessibilityViolation,
  AccessibilityImpact,
  ColorScheme,
  RouteAction,
  ScreenshotResult,
  RunResult,
} from '../core/types.js';
import { resolveRedactSelectors, scrubPage } from '../render/redaction.js';
import { routeUrl } from '../discovery/story-url.js';
import { launchBrowser } from '../render/launch.js';
import { blockAddresses } from '../render/chromium-args.js';
import { executeRouteActions } from '../render/route-actions.js';
import { certificateOptions } from '../utils/local-https.js';
import { logger } from '../utils/logger.js';
import { withoutColors } from '../utils/text.js';

/** Metadata key under which a11y results are stored on the context. */
export const ACCESSIBILITY_RESULTS_KEY = 'accessibility:results';

/** Ordered impact levels (ascending severity). */
const IMPACT_ORDER: AccessibilityImpact[] = ['minor', 'moderate', 'serious', 'critical'];

/** Configuration for {@link createAccessibilityPlugin}. */
export interface AccessibilityConfig {
  /**
   * Minimum impact level to report. Violations below this are dropped.
   * Default: `'minor'` (report everything).
   */
  impact?: AccessibilityImpact;
  /** Axe rule ids to include (allowlist). If set, only these run. */
  rules?: string[];
  /** Axe rule ids to exclude (denylist). */
  excludeRules?: string[];
  /**
   * Fail the run when violations at/above `impact` are found.
   * Default: `false` (report as warnings only).
   */
  failOnViolation?: boolean;
}

/** Raw axe results shape (subset we consume). */
export interface RawAxeResults {
  violations: Array<{
    id: string;
    impact?: string | null;
    description: string;
    help: string;
    helpUrl: string;
    nodes: Array<{
      target?: unknown;
      failureSummary?: string;
      html?: string;
    }>;
  }>;
  passes?: unknown[];
  incomplete?: unknown[];
}

/** Returns true if `impact` is at or above the `min` threshold. */
export function meetsImpactThreshold(
  impact: AccessibilityImpact,
  min: AccessibilityImpact,
): boolean {
  return IMPACT_ORDER.indexOf(impact) >= IMPACT_ORDER.indexOf(min);
}

/** Normalises an axe impact string to our enum (defaults to 'minor'). */
export function normalizeImpact(impact?: string | null): AccessibilityImpact {
  return (IMPACT_ORDER as string[]).includes(impact ?? '')
    ? (impact as AccessibilityImpact)
    : 'minor';
}

/**
 * Pure transform: raw axe results → a structured {@link AccessibilityResult},
 * applying the configured impact threshold. Exposed for unit testing.
 */
export function parseAxeResults(
  raw: RawAxeResults,
  route: string,
  viewport: number,
  config: AccessibilityConfig = {},
): AccessibilityResult {
  const min = config.impact ?? 'minor';
  const violations: AccessibilityViolation[] = [];

  for (const v of raw.violations ?? []) {
    const impact = normalizeImpact(v.impact);
    if (!meetsImpactThreshold(impact, min)) continue;
    if (config.rules && !config.rules.includes(v.id)) continue;
    if (config.excludeRules && config.excludeRules.includes(v.id)) continue;

    violations.push({
      id: v.id,
      impact,
      description: v.description,
      help: v.help,
      helpUrl: v.helpUrl,
      nodes: (v.nodes ?? []).map((n) => ({
        target: Array.isArray(n.target) ? n.target.map(String) : [],
        failureSummary: n.failureSummary,
        html: n.html,
      })),
    });
  }

  return {
    route,
    viewport,
    violations,
    passes: Array.isArray(raw.passes) ? raw.passes.length : 0,
    incomplete: Array.isArray(raw.incomplete) ? raw.incomplete.length : 0,
  };
}

/**
 * Determines whether a set of results should fail the run, given config.
 * Returns the count of run-failing violations (0 = don't fail).
 */
export function countFailingViolations(
  results: AccessibilityResult[],
  config: AccessibilityConfig,
): number {
  if (!config.failOnViolation) return 0;
  const min = config.impact ?? 'serious';
  let count = 0;
  for (const r of results) {
    for (const v of r.violations) {
      if (meetsImpactThreshold(v.impact, min)) count++;
    }
  }
  return count;
}

/** Ends the audit when violations have to fail the run, and names the rules. */
function throwOnViolations(results: AccessibilityResult[], config: AccessibilityConfig): void {
  const failing = countFailingViolations(results, config);
  if (failing === 0) return;
  const min = config.impact ?? 'serious';
  const rules = new Set(
    results.flatMap((r) => r.violations.filter((v) => meetsImpactThreshold(v.impact, min)).map((v) => v.id)),
  );
  throw new Error(
    `Accessibility check failed: ${failing} violation(s) at or above the configured impact threshold: ${[...rules].sort().join(', ')}.`,
  );
}

/** The capture mode of a shot, or nothing for the normal one. */
function modeOf(shot: ScreenshotResult): string | undefined {
  const mode = (shot.mode ?? shot.route.mode)?.trim();
  return mode && mode !== 'default' ? mode : undefined;
}

/** One page is audited once per size and mode. The browser makes no difference. */
function auditKey(route: string, viewport: number, mode?: string): string {
  return `${route}\0${viewport}\0${mode ?? ''}`;
}

/**
 * Dynamically loads `@axe-core/playwright`. Returns `null` if unavailable.
 */
async function loadAxe(): Promise<unknown | null> {
  try {
    const mod = await import('@axe-core/playwright');
    return (mod as { default?: unknown }).default ?? mod;
  } catch {
    return null;
  }
}

/**
 * Dynamically loads Playwright. Returns `null` if unavailable.
 */
async function loadPlaywright(): Promise<typeof import('playwright') | null> {
  try {
    return await import('playwright');
  } catch {
    return null;
  }
}

/** Page setup copied from capture so the audit sees the same signed-in, themed, acted-on page. */
interface AuditPageSetup {
  storageState?: string;
  colorScheme?: ColorScheme;
  reducedMotion?: 'reduce' | 'no-preference';
  forcedColors?: 'active' | 'none';
  contrast?: 'more' | 'less' | 'no-preference';
  locale?: string;
  timezoneId?: string;
  viewportHeight?: number;
  pageTimeout?: number;
  waitForSelector?: string;
  actions?: RouteAction[];
  blockUrls: string[];
  redactSensitive?: boolean | string[];
}

/**
 * Runs an axe audit in a new Chromium page that uses the same storage state,
 * color scheme, viewport height, wait, and route actions as capture.
 */
async function auditUrl(
  AxeBuilder: new (args: { page: unknown }) => {
    withRules?: (r: string[]) => unknown;
    disableRules?: (r: string[]) => unknown;
    analyze: () => Promise<RawAxeResults>;
  },
  pw: typeof import('playwright'),
  url: string,
  viewport: number,
  config: AccessibilityConfig,
  setup: AuditPageSetup,
): Promise<RawAxeResults> {
  const browser = await launchBrowser(pw.chromium, 'chromium');
  const timeoutMs = setup.pageTimeout ?? 30_000;
  try {
    const contextOptions: Record<string, unknown> = {
      viewport: { width: viewport, height: setup.viewportHeight ?? 720 },
      ...certificateOptions(url),
    };
    if (setup.storageState) contextOptions.storageState = setup.storageState;
    if (setup.colorScheme) contextOptions.colorScheme = setup.colorScheme;
    if (setup.reducedMotion) contextOptions.reducedMotion = setup.reducedMotion;
    if (setup.forcedColors) contextOptions.forcedColors = setup.forcedColors;
    if (setup.contrast) contextOptions.contrast = setup.contrast;
    if (setup.locale) contextOptions.locale = setup.locale;
    if (setup.timezoneId) contextOptions.timezoneId = setup.timezoneId;
    const context = await browser.newContext(contextOptions);
    await blockAddresses(context, setup.blockUrls);
    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'networkidle', timeout: timeoutMs });
    if (setup.waitForSelector) {
      await page.waitForSelector(setup.waitForSelector, {
        state: 'visible',
        timeout: timeoutMs,
      });
    }
    if (setup.actions && setup.actions.length > 0) {
      await executeRouteActions(page, setup.actions, timeoutMs);
    }
    // The result has the HTML of what it reports.
    await scrubPage(page, resolveRedactSelectors(setup.redactSensitive), { keepPlaceholders: true });
    let builder = new AxeBuilder({ page });
    if (config.rules && builder.withRules) builder = builder.withRules(config.rules) as typeof builder;
    if (config.excludeRules && builder.disableRules) {
      builder = builder.disableRules(config.excludeRules) as typeof builder;
    }
    const results = await builder.analyze();
    await context.close();
    return results;
  } finally {
    await browser.close();
  }
}

/**
 * Creates the accessibility plugin.
 *
 * @param config - Plugin configuration.
 * @returns A {@link FrontguardPlugin}.
 */
export function createAccessibilityPlugin(config: AccessibilityConfig = {}): FrontguardPlugin {
  const supported = ['impact', 'rules', 'excludeRules', 'failOnViolation'];
  const unknown = Object.keys(config).filter((key) => !supported.includes(key));
  if (unknown.length > 0) {
    logger.warn(
      `Accessibility plugin: unknown option(s): ${unknown.join(', ')}. ` +
      `Supported options: ${supported.join(', ')}.`,
    );
  }
  let axeAvailable = false;
  // Results collected during `afterRender`, surfaced onto the RunResult in
  // `afterRun`. Kept in closure scope so `afterRun` is the canonical delivery
  // path regardless of how the pipeline later reads plugin metadata.
  let collected: AccessibilityResult[] = [];

  return {
    name: 'accessibility',

    async setup(ctx: PluginContext): Promise<void> {
      const axe = await loadAxe();
      const pw = await loadPlaywright();
      axeAvailable = !!axe && !!pw;
      if (!axeAvailable) {
        logger.warn(
          'Accessibility plugin: "@axe-core/playwright" not installed — skipping a11y audits. ' +
            'Install it: npm install -D @axe-core/playwright',
        );
      }
      collected = [];
      ctx.metadata.set(ACCESSIBILITY_RESULTS_KEY, [] as AccessibilityResult[]);
    },

    async afterRender(shots: ScreenshotResult[], ctx: PluginContext): Promise<void> {
      if (ctx.metadata.get('accessibility:offline') === true) {
        const offlineRaw = ctx.metadata.get('accessibility:offline-results');
        const offline = Array.isArray(offlineRaw) ? (offlineRaw as AccessibilityResult[]) : [];
        const wanted = new Set(shots.map((s) => auditKey(s.route.path, s.viewport, modeOf(s))));
        const matched = offline.filter((r) => wanted.has(auditKey(r.route, r.viewport, r.mode)));
        collected = matched;
        ctx.metadata.set(ACCESSIBILITY_RESULTS_KEY, matched);
        throwOnViolations(matched, config);
        const covered = new Set(matched.map((r) => auditKey(r.route, r.viewport, r.mode)));
        const missing = [...wanted].filter((k) => !covered.has(k));
        if (
          config.failOnViolation &&
          ctx.metadata.get('accessibility:require-complete') === true &&
          missing.length > 0
        ) {
          throw new Error(
            `Accessibility check failed: ${missing.length} audit(s) missing from offline review artifact.`,
          );
        }
        return;
      }
      if (!axeAvailable) {
        if (config.failOnViolation) {
          throw new Error('Accessibility check failed: @axe-core/playwright is not installed');
        }
        return;
      }
      const axe = (await loadAxe()) as {
        default?: unknown;
        AxeBuilder?: unknown;
      } | null;
      const pw = await loadPlaywright();
      if (!axe || !pw) {
        if (config.failOnViolation) {
          throw new Error('Accessibility check failed: @axe-core/playwright is not installed');
        }
        return;
      }

      // `@axe-core/playwright` default export is the AxeBuilder class.
      const AxeBuilder = (axe as { default?: unknown }).default ?? axe;
      const baseUrl = ctx.config.baseUrl;
      const results: AccessibilityResult[] = [];

      // De-duplicate by route+viewport+mode (browsers don't change a11y outcome, but modes can).
      const seen = new Set<string>();
      const auditFailures: NonNullable<RunResult['accessibilityIncomplete']> = [];
      for (const shot of shots) {
        const modeName = modeOf(shot);
        const key = auditKey(shot.route.path, shot.viewport, modeName);
        if (seen.has(key)) continue;
        seen.add(key);

        try {
          const url = routeUrl(baseUrl, shot.route);
          const modeCfg = shot.modeConfig ?? shot.route.modeConfig;
          const raw = await auditUrl(
            AxeBuilder as never,
            pw,
            url,
            shot.viewport,
            config,
            {
              storageState: ctx.config.auth?.storageState,
              colorScheme: modeCfg?.colorScheme ?? shot.route.colorScheme ?? ctx.config.colorScheme,
              reducedMotion: modeCfg?.reducedMotion,
              forcedColors: modeCfg?.forcedColors,
              contrast: modeCfg?.contrast,
              locale: modeCfg?.locale,
              timezoneId: modeCfg?.timezoneId,
              viewportHeight: ctx.config.viewportHeight,
              pageTimeout: ctx.config.pageTimeout,
              waitForSelector: shot.route.waitForSelector,
              actions: shot.route.actions,
              blockUrls: [...(ctx.config.blockUrls ?? []), ...(shot.route.blockUrls ?? [])],
              redactSensitive: ctx.config.redactSensitive,
            },
          );
          results.push({
            ...parseAxeResults(raw, shot.route.path, shot.viewport, config),
            ...(modeName ? { mode: modeName } : {}),
          });
        } catch (err) {
          const error = withoutColors(err instanceof Error ? err.message : String(err));
          auditFailures.push({
            route: shot.route.path,
            viewport: shot.viewport,
            ...(modeName ? { mode: modeName } : {}),
            error,
          });
          logger.debug(`Accessibility audit failed for ${shot.route.path}@${shot.viewport}: ${error}`);
        }
      }

      // Keep the closure copy in sync so `afterRun` can surface them onto the
      // RunResult, and retain the metadata write for backward compatibility.
      collected = results;
      ctx.metadata.set(ACCESSIBILITY_RESULTS_KEY, results);
      ctx.metadata.set('accessibility:incomplete', auditFailures);
      if (auditFailures.length > 0) {
        const names = auditFailures.map(
          ({ route, viewport, mode }) => `${route} @ ${viewport}px${mode ? ` (${mode})` : ''}`,
        );
        const more = names.length > 5 ? ` and ${names.length - 5} more` : '';
        logger.warn(
          `Accessibility: ${auditFailures.length} of ${seen.size} audit(s) did not finish, so nothing is known about ` +
            `${names.slice(0, 5).join(', ')}${more}. First error: ${auditFailures[0]!.error.split('\n')[0]}`,
        );
      }

      const totalViolations = results.reduce((n, r) => n + r.violations.length, 0);
      if (totalViolations > 0) {
        logger.info(
          `♿ Accessibility: ${totalViolations} violation(s) across ${results.length} page(s)`,
        );
        throwOnViolations(results, config);
      } else if (auditFailures.length === 0) {
        logger.debug('Accessibility: no violations found');
      }

      // Compare runs keep going so a pixel result still stands. Baseline writes
      // require every captured page to finish the audit.
      if (
        config.failOnViolation &&
        ctx.metadata.get('accessibility:require-complete') === true &&
        auditFailures.length > 0
      ) {
        throw new Error(
          `Accessibility check failed: ${auditFailures.length} audit(s) did not complete.`,
        );
      }
    },

    /**
     * Canonical delivery path (Task 5.1): attach the collected
     * {@link AccessibilityResult}s directly onto the {@link RunResult} so
     * reporters can render them without depending on plugin-metadata reads.
     *
     * Falls back to the context metadata if `afterRender` did not run in the
     * same plugin instance (e.g. when the metadata was populated externally),
     * keeping backward compatibility. Idempotent — assigns rather than appends,
     * so there is no double-counting.
     */
    afterRun(result: RunResult, ctx: PluginContext): void {
      let results = collected;
      if (results.length === 0) {
        const fromMeta = ctx.metadata.get(ACCESSIBILITY_RESULTS_KEY);
        if (Array.isArray(fromMeta) && fromMeta.length > 0) {
          results = fromMeta as AccessibilityResult[];
        }
      }
      if (results.length > 0) {
        result.accessibility = results;
      }
    },
  };
}
