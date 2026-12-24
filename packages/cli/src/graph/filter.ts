/**
 * Smart route filtering via dependency graph analysis.
 *
 * Main entry point that ties the parser and resolver together. Determines
 * which routes are affected by the current set of file changes, so only
 * those pages need to be re-rendered.
 *
 * This is purely an optimization — if anything fails, or the graph cannot
 * prove which routes are unaffected, it falls back to rendering ALL routes.
 * Smart filter should never cause missed regressions.
 *
 * A page is skipped only on proof that no change reaches it. The proof has these parts, and
 * without any of them every page is checked, with the reason in the log:
 * - `app.ts`: the framework has pages with fixed names, and nothing sends an address elsewhere
 * - `route-files.ts`: the files behind each address
 * - `parser.ts`: everything that they import, and nothing that did not resolve
 * - `shared-files.ts`: no code that a page can use without an import leads to a change
 * - `harmless.ts`: the only files that may change without being in the graph
 *
 * @module graph/filter
 */

import { resolve, sep } from 'node:path';
import type { Route, FrontguardConfig } from '../core/types.js';
import { buildDependencyGraph } from './parser.js';
import {
  mapRoutesToFiles,
  getChangedPaths,
  filterAffectedRoutes,
  incompleteAnalysisReason,
} from './resolver.js';
import { readApp } from './app.js';
import { completeGraph, sharedCodeReason } from './shared-files.js';
import { pinnedDiffBase } from './diff-base.js';
import { logger } from '../utils/logger.js';
import { plural } from '../utils/text.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Result of the smart filtering operation. */
export interface SmartFilterResult {
  /** Routes that should be rendered (affected by changes). */
  filtered: Route[];
  /** Routes that were skipped (not affected by changes). */
  skipped: Route[];
  /** Human-readable explanation of the filtering result. */
  reason: string;
  /** True when `reason` was already printed as a warning. */
  warned?: boolean;
}

// ---------------------------------------------------------------------------
// Helper
// ---------------------------------------------------------------------------

/**
 * Returns all routes with a given reason — the "include everything" fallback.
 */
function includeAll(routes: Route[], reason: string): SmartFilterResult {
  return {
    filtered: [...routes],
    skipped: [],
    reason,
  };
}

/** The same, for when the analysis cannot be trusted. That deserves a warning. */
function fallBack(routes: Route[], reason: string): SmartFilterResult {
  logger.warn(reason);
  return { ...includeAll(routes, reason), warned: true };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Analyzes changed files and dependency graph to determine which routes
 * need re-rendering.
 *
 * Flow:
 * 1. Honor an explicit renderer-fingerprint bypass (before the smart-render gate)
 * 2. Check if smart rendering is enabled
 * 3. Detect changed files via Git
 * 4. Map routes to their source file entry points
 * 5. Build dependency graph from route entry files
 * 6. Filter routes using transitive dependency analysis
 *
 * All failure modes fall back to rendering ALL routes with a warning.
 * This function NEVER throws — it catches everything and degrades gracefully.
 *
 * @param routes - All discovered routes to potentially filter
 * @param config - Frontguard configuration
 * @param options - Optional bypass. When `bypassReason` is set, every route is rendered and the reason is logged.
 * @returns Filtered + skipped routes with explanation
 */
export async function smartFilter(
  routes: Route[],
  config: FrontguardConfig,
  options?: { bypassReason?: string },
): Promise<SmartFilterResult> {
  // A browser-build or comparator change makes a scoped render untrustworthy.
  // Checked before the smart-render gate so the log says why every route ran.
  // The comparison warns about the setup itself, with every field that differs.
  if (options?.bypassReason) return includeAll(routes, options.bypassReason);

  // --all-routes asks for every route without turning off capture stabilization.
  if (config.includeAllRoutes) {
    return includeAll(routes, 'all routes requested; capture settings unchanged');
  }

  // Gate: smart rendering must be enabled
  if (!config.smartRender) {
    return includeAll(routes, 'smart rendering disabled');
  }

  // Gate: need routes to filter
  if (routes.length === 0) {
    return includeAll(routes, 'no routes to filter');
  }

  // A merge queue's origin/main is not the queued base. Without a pin, render
  // every route instead of diffing the wrong branch. #306 selects a per-PR base.
  if (process.env.GITHUB_EVENT_NAME === 'merge_group' && pinnedDiffBase() === null) {
    return includeAll(
      routes,
      'merge_group has no FRONTGUARD_DIFF_BASE; rendering all routes',
    );
  }

  // Step 1: Detect changed files, including deletions
  let cf: string[];
  let removedFiles: string[];
  try {
    const changed = getChangedPaths(process.cwd());
    if (changed.pinnedDiffError) return fallBack(routes, changed.pinnedDiffError);
    if (changed.unknownBase) return fallBack(routes, changed.unknownBase);
    // The report of an earlier run can lie in the project, also under a name of its own.
    const report = resolve(config.outputDir ?? 'frontguard-report') + sep;
    cf = changed.present.filter((file) => !file.startsWith(report));
    removedFiles = changed.removed.filter((file) => !file.startsWith(report));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return fallBack(routes, `could not detect changed files: ${msg}`);
  }

  if (cf.length === 0 && removedFiles.length === 0) {
    return includeAll(routes, 'git shows no changes');
  }

  logger.debug(`Changed files (${cf.length}):`);
  for (const f of cf.slice(0, 10)) {
    logger.debug(`  ${f}`);
  }
  if (cf.length > 10) {
    logger.debug(`  ... and ${cf.length - 10} more`);
  }

  // Step 2: Map routes to their source files, which only some frameworks make possible
  const app = readApp(process.cwd());
  if ('unknown' in app) return includeAll(routes, `${app.unknown}, so every page is checked`);
  const filesOf = (some: Route[]): Map<string, string[]> => mapRoutesToFiles(some, process.cwd(), config.baseUrl, app.framework);
  let routeFileMap: Map<string, string[]>;
  try {
    routeFileMap = filesOf(routes);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return fallBack(routes, `route-to-file mapping failed: ${msg}`);
  }

  // A click can lead to any page, so what such a route shows is not known.
  for (const route of routes) {
    if (route.actions?.some(({ type }) => type === 'click' || type === 'press')) routeFileMap.set(route.path, []);
  }

  // Collect all entry files for the dependency graph
  const allEntryFiles: string[] = [];
  for (const files of routeFileMap.values()) {
    allEntryFiles.push(...files);
  }

  // If no entry files were found, we can't do dependency analysis
  if (allEntryFiles.length === 0) {
    logger.debug('No route entry files found — rendering all routes');
    return includeAll(routes, 'no route entry files found on disk');
  }

  // Step 3: Build dependency graph
  let graph: Map<string, Set<string>>;
  try {
    graph = buildDependencyGraph(allEntryFiles, process.cwd());
    completeGraph(graph, process.cwd(), (path) => filesOf([{ path }]).get(path) ?? []);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return fallBack(routes, `dependency graph build failed: ${msg}`);
  }

  const gap = incompleteAnalysisReason({
    changedFiles: cf,
    removedFiles,
    graph,
    entryFiles: allEntryFiles,
    projectDir: process.cwd(),
  });
  if (gap) return fallBack(routes, gap);
  const shared = sharedCodeReason(cf, allEntryFiles, process.cwd(), graph, app);
  if (shared) return fallBack(routes, `${shared} — rendering all routes`);

  // Step 4: Filter affected routes
  let affected: Route[];
  try {
    affected = filterAffectedRoutes(routes, cf, graph, routeFileMap);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return fallBack(routes, `route filtering failed: ${msg}`);
  }

  // Build results
  const affectedPaths = new Set(affected.map((r) => r.path));
  const skipped = routes.filter((r) => !affectedPaths.has(r.path));

  // Determine reason
  let reason: string;
  if (affected.length === routes.length) {
    reason = `all ${routes.length} routes affected by ${plural(cf.length, 'changed file')}`;
  } else if (affected.length === 0) {
    // This shouldn't happen (routes with no mapping are always included),
    // but handle it gracefully — never miss a regression
    return fallBack(routes, 'smart filter returned empty — rendering all as safety fallback');
  } else {
    reason = `${affected.length}/${routes.length} routes affected by ${plural(cf.length, 'changed file')}`;
  }

  logger.info(`Dependency graph: ${reason}`);

  if (skipped.length > 0) {
    logger.info(
      `Skipping ${skipped.length} unaffected route(s): ${skipped.map((r) => r.path).join(', ')}`,
    );
  }

  return {
    filtered: affected,
    skipped,
    reason,
  };
}
