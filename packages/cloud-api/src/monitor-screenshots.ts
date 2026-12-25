/**
 * Monitor-run screenshot metadata (REL-2).
 *
 * R2 object keys slug route paths for filenames, so nested routes like
 * `/foo/bar` cannot be recovered by reverse-sanitizing the key. Each persisted
 * monitor screenshot therefore carries the original route explicitly in the
 * `monitor_runs.screenshots` JSON blob.
 *
 * @module monitor-screenshots
 */

import type { ScreenshotRecord } from './db/store.js';
import type { BaselineRestore } from './daytona-runner.js';
import { shotKey } from './expected-pages.js';
import { pageKey, pageName, spellingsOf } from './page-spelling.js';
import { parseScreenshotKey, routeToSlug, routeSlug, type R2Bucket } from './storage/screenshots.js';

/** A screenshot captured during a monitor run, with lossless route metadata. */
export interface MonitorScreenshotRef {
  r2Key: string;
  route: string;
  viewport: number;
  browser: string;
  type: 'baseline' | 'current' | 'diff';
  /**
   * The run whose picture this one was compared with, null when there was none. Missing in
   * checks from before December 2026.
   */
  comparedWith?: string | null;
  /**
   * The last answer of a reviewer about this picture. `needed` when there is none yet, but the
   * page still differed after somebody had said no to it.
   */
  answer?: 'yes' | 'no' | 'needed';
  /** The answer is not yes, or it is missing and the picture this one was compared with is rejected. No check may use it. */
  rejected?: boolean;
  /** The first picture of the page. It is compared with although the check found a regression elsewhere. */
  first?: boolean;
  /** The run is approved without this picture, so the approval does not make it a baseline. */
  leftOut?: boolean;
}

/** What monitors take their pictures with. */
export const MONITOR_BROWSER = 'chromium';

/** A page of a monitor, which always uses the same browser. */
export type MonitorPage = Pick<MonitorScreenshotRef, 'route' | 'viewport'>;

export const pageOf = ({ route, viewport }: MonitorPage): string => pageKey(`${viewport} ${route}`);

/** Extracts the route slug embedded in an R2 object key filename. */
export function slugFromR2Key(key: string): string | null {
  const filename = key.split('/').pop();
  if (!filename) return null;
  const base = filename.replace(/\.png$/i, '');
  const m = base.match(/^(.*)-(\d+)-([a-z]+)-(baseline|current|diff)$/);
  return m?.[1] ?? null;
}

/**
 * Maps an R2 slug back to the monitor's original route by matching against the
 * configured route list — never by reverse-sanitizing the slug alone.
 */
export function matchRouteFromSlug(slug: string, routes: string[]): string | undefined {
  for (const route of routes) {
    if (spellingsOf(route).some((name) => routeSlug(name) === slug)) return route;
  }
  // Keys from before the hash: only usable when a single route fits.
  const similar = routes.filter((route) => spellingsOf(route).some((name) => routeToSlug(name) === slug));
  return similar.length === 1 ? similar[0] : undefined;
}

/** Builds lossless refs from persisted screenshot metadata + monitor routes. */
export function buildMonitorScreenshotRefs(
  routes: string[],
  shots: ScreenshotRecord[],
): MonitorScreenshotRef[] {
  const refs: MonitorScreenshotRef[] = [];
  for (const shot of shots) {
    const slug = slugFromR2Key(shot.r2Key);
    const route =
      slug != null && !routes.includes(shot.route) ? matchRouteFromSlug(slug, routes) : undefined;
    refs.push({
      r2Key: shot.r2Key,
      route: route ?? shot.route,
      viewport: shot.viewport,
      browser: shot.browser,
      type: shot.type,
    });
  }
  return refs;
}

/**
 * Normalizes `monitor_runs.screenshots` JSON — supports legacy `string[]` keys
 * and the current {@link MonitorScreenshotRef} objects.
 */
export function parseMonitorScreenshots(
  raw: MonitorScreenshotRef[] | string[] | undefined,
  routes: string[],
): MonitorScreenshotRef[] {
  if (!raw?.length) return [];
  if (typeof raw[0] === 'string') {
    return (raw as string[])
      .map((r2Key) => {
        const parsed = parseScreenshotKey(r2Key);
        if (!parsed) return null;
        const slug = slugFromR2Key(r2Key);
        const route = slug != null ? matchRouteFromSlug(slug, routes) : undefined;
        if (!route) return null;
        return {
          r2Key,
          route,
          viewport: parsed.viewport,
          browser: parsed.browser,
          type: parsed.type,
        };
      })
      .filter((r): r is MonitorScreenshotRef => r != null);
  }
  // Older checks have the secrets of an address in the names of its pages, and other spellings.
  return (raw as MonitorScreenshotRef[]).map((ref) => ({ ...ref, route: pageName(ref.route) }));
}

/** Screenshot types that may seed the sandbox baseline on the next tick. */
const BASELINE_SOURCE_TYPES = new Set<MonitorScreenshotRef['type']>(['baseline', 'current']);

/**
 * One image per page, viewport and browser: the one the run took, or else the baseline it
 * was compared with. Runs stored before December 2026 call both `baseline`, so the
 * object key decides.
 */
function imagePerPage(refs: MonitorScreenshotRef[]): MonitorScreenshotRef[] {
  const taken = (ref: MonitorScreenshotRef) =>
    ref.type === 'current' || parseScreenshotKey(ref.r2Key)?.type === 'current';
  const pages = new Map<string, MonitorScreenshotRef>();
  for (const ref of refs) {
    if (!BASELINE_SOURCE_TYPES.has(ref.type)) continue;
    const page = shotKey(ref);
    const known = pages.get(page);
    if (!known || (taken(ref) && !taken(known))) pages.set(page, ref);
  }
  return [...pages.values()];
}

/**
 * What a monitor run keeps in its history: one image per page as `baseline`, so the next
 * tick's restore path accepts first-run screenshots without approval, and the differences.
 */
export function promoteRefsForBaselineStorage(refs: MonitorScreenshotRef[]): MonitorScreenshotRef[] {
  return [
    ...imagePerPage(refs).map((ref) => ({ ...ref, type: 'baseline' as const })),
    ...refs.filter((ref) => !BASELINE_SOURCE_TYPES.has(ref.type)),
  ];
}

/** Resolves a {@link BaselineRestore} from prior monitor-run screenshot refs. */
export function baselineRestoreFromRefs(
  refs: MonitorScreenshotRef[],
  bucket: R2Bucket | undefined,
): BaselineRestore | undefined {
  const baselines = imagePerPage(refs).map(({ route, viewport, browser, r2Key }) => ({ route, viewport, browser, r2Key }));
  return baselines.length > 0 ? { bucket, baselines } : undefined;
}
