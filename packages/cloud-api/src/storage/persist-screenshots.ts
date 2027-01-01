/**
 * Screenshot persistence (Task 5.4 wiring).
 *
 * Bridges the sandbox runner output to durable storage: raw PNG bytes go to
 * the {@link ScreenshotStore} (R2 in prod) under a per-user/run key, and the
 * metadata row goes to the {@link Store} (D1) so `GET /v1/screenshots/:runId`
 * can list and stream them.
 *
 * @module storage/persist-screenshots
 */

import type { Store, ScreenshotRecord } from '../db/store.js';
import { withUserMutation } from '../db/account-writes.js';
import { shotKey } from '../expected-pages.js';
import { withRetry } from '../retry.js';
import { type ScreenshotStore, screenshotKey } from './screenshots.js';

/** A screenshot produced by a run, before persistence. */
export interface PendingScreenshot {
  /** Reporter image basename, e.g. `home_1440_chromium_0_baseline`. */
  name: string;
  type: 'baseline' | 'current' | 'diff';
  /** The PNG, or how to read it. 300 whole pages do not fit into the memory of a Worker at once. */
  bytes: Uint8Array | (() => Promise<Uint8Array>);
  /** The page it shows, when the sandbox could tell. Otherwise it is read from the name. */
  route?: string;
  /** Id of the stored screenshot, once it was saved. */
  id?: string;
}

/** Parsed metadata recovered from a reporter image basename. */
export interface ParsedScreenshotName {
  route: string;
  viewport: number;
  browser: string;
  type: 'baseline' | 'current' | 'diff';
}

const KNOWN_BROWSERS = new Set(['chromium', 'firefox', 'webkit']);

function candidateFragmentsForRoute(route: string): string[] {
  const withoutLeadingSlash = route.replace(/^\//, '');
  const slashToUnderscore = withoutLeadingSlash.replace(/\//g, '_') || 'index';
  const slashToUnderscoreRoot = withoutLeadingSlash.replace(/\//g, '_') || '_root';
  const safeChars = route.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/^_+|_+$/g, '') || '_root';
  const slug = route.replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'root';
  return [
    slashToUnderscore,
    slashToUnderscoreRoot,
    safeChars,
    slug,
    ...(route === '/' ? ['_root', 'index', 'root', ''] : []),
  ];
}

/**
 * Reverse-parses a reporter image basename of the form
 * `<routeFragment>_<viewport>_<browser>_<diffIdx>_<type>` or
 * `<index>_<routeFragment>_<viewport>_<browser>_<diffIdx>_<type>`.
 *
 * When `knownRoutes` is supplied, matches `routeFragment` (with or without a
 * leading numeric index prefix) against the known route list so nested routes
 * like `/blog/post-1` are recovered losslessly instead of becoming `/blog_post-1`.
 */
export function parseScreenshotName(
  name: string,
  knownRoutes?: readonly string[],
): ParsedScreenshotName | null {
  const m = name.match(/^(.*)_(\d+)_([a-z]+)_(\d+)_(baseline|current|diff)$/);
  if (!m) return null;
  const [, rawFragment, viewportStr, browser, diffIdxStr, type] = m;
  if (!KNOWN_BROWSERS.has(browser)) return null;
  const viewport = Number(viewportStr);
  if (!Number.isFinite(viewport)) return null;

  const idxMatch = rawFragment.match(/^(\d+)_(.+)$/);
  const strippedFragment = idxMatch ? idxMatch[2] : rawFragment;
  const leadingIdx = idxMatch ? Number(idxMatch[1]) : null;
  const diffIdx = Number(diffIdxStr);

  if (knownRoutes && knownRoutes.length > 0) {
    const normalizedKnown = knownRoutes.map((r) => (r.startsWith('/') ? r : `/${r}`));
    const matches = normalizedKnown.filter((normalized) => {
      const fragments = candidateFragmentsForRoute(normalized);
      return fragments.includes(rawFragment) || fragments.includes(strippedFragment);
    });

    if (matches.length === 1) {
      return {
        route: matches[0],
        viewport,
        browser,
        type: type as ParsedScreenshotName['type'],
      };
    }

    if (matches.length > 1) {
      if (
        leadingIdx !== null &&
        leadingIdx >= 0 &&
        leadingIdx < normalizedKnown.length &&
        matches.includes(normalizedKnown[leadingIdx])
      ) {
        return {
          route: normalizedKnown[leadingIdx],
          viewport,
          browser,
          type: type as ParsedScreenshotName['type'],
        };
      }
      if (
        Number.isFinite(diffIdx) &&
        diffIdx >= 0 &&
        diffIdx < normalizedKnown.length &&
        matches.includes(normalizedKnown[diffIdx])
      ) {
        return {
          route: normalizedKnown[diffIdx],
          viewport,
          browser,
          type: type as ParsedScreenshotName['type'],
        };
      }
      // Ambiguous matches without an index mapping: preserve rawFragment so
      // distinct indexed filenames (e.g. 0_a_b vs 1_a_b) never overwrite each other.
      return {
        route: `/${rawFragment}`,
        viewport,
        browser,
        type: type as ParsedScreenshotName['type'],
      };
    }
  }

  // Best-effort route recovery when no knownRoutes match: strip optional
  // leading `${index}_` prefix emitted by the CLI HTML reporter and map root
  // sentinels (`_root`, `index`, `''`) to `/`.
  const fragment = idxMatch ? strippedFragment : rawFragment;
  const route =
    fragment === '_root' || fragment === 'index' || fragment === '' ? '/' : `/${fragment}`;
  return { route, viewport, browser, type: type as ParsedScreenshotName['type'] };
}

/**
 * Selects the effective baseline screenshot records from an approved baseline
 * run. For each `(route, viewport, browser)` tuple, prefers `'current'` (the
 * newly captured/approved image from that run) over `'baseline'` (which holds
 * the pre-approval image when a regression run was approved), falling back to
 * `'baseline'` when only `'baseline'` records exist.
 */
export function selectApprovedBaselineScreenshots(
  shots: readonly ScreenshotRecord[],
): ScreenshotRecord[] {
  const byKey = new Map<string, ScreenshotRecord>();
  for (const shot of shots) {
    if (shot.type !== 'baseline' && shot.type !== 'current') continue;
    const key = shotKey(shot);
    const existing = byKey.get(key);
    if (!existing || (existing.type === 'baseline' && shot.type === 'current')) {
      byKey.set(key, shot);
    }
  }
  return [...byKey.values()];
}

/**
 * Ensures an approved run has `'baseline'` screenshot records corresponding to
 * those of its `'current'` screenshots that are saved, so callers filtering by `type === 'baseline'`
 * find the approved images.
 */
export async function promoteRunCurrentScreenshotsToBaseline(
  store: Store,
  runId: string,
  isSaved: (shot: ScreenshotRecord) => boolean = () => true,
  now: () => string = () => new Date().toISOString(),
): Promise<void> {
  const shots = (await store.listScreenshots(runId)).filter(isSaved);
  const existingBaselines = new Set(
    shots
      .filter((s) => s.type === 'baseline')
      .map(shotKey),
  );
  const added: ScreenshotRecord[] = [];
  for (const shot of shots) {
    if (shot.type !== 'current') continue;
    const key = shotKey(shot);
    if (existingBaselines.has(key)) continue;
    existingBaselines.add(key);
    added.push({
      id: crypto.randomUUID(),
      runId: shot.runId,
      route: shot.route,
      viewport: shot.viewport,
      browser: shot.browser,
      type: 'baseline',
      r2Key: shot.r2Key,
      sizeBytes: shot.sizeBytes,
      width: shot.width,
      height: shot.height,
      createdAt: now(),
    });
  }
  await store.addScreenshots(added);
}

/** The page, size and browser that an image of the sandbox shows. */
export function shotOfImage(
  image: Pick<PendingScreenshot, 'name' | 'route'>,
  knownRoutes?: readonly string[],
): ParsedScreenshotName | null {
  const fromName = parseScreenshotName(image.name, knownRoutes);
  return fromName && { ...fromName, route: image.route ?? fromName.route };
}

/** The size of a PNG in pixels, from its first bytes. */
export function sizeOfPng(bytes: Uint8Array): { width: number; height: number } | undefined {
  if (bytes.byteLength < 24) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const isPng = view.getUint32(0) === 0x89504e47 && view.getUint32(12) === 0x49484452;
  const [width, height] = [view.getUint32(16), view.getUint32(20)];
  return isPng && width > 0 && height > 0 ? { width, height } : undefined;
}

/** So many images get their rows in one statement. */
const IMAGES_PER_BATCH = 25;

interface PersistOptions {
  now?: () => string;
  /** The routes that the run was asked for. Image names shorten them. */
  routes?: readonly string[];
  /** For each page, as `shotKey` names it, the run in which somebody accepted the look that it is compared with. */
  acceptedIn?: ReadonlyMap<string, string | undefined>;
}

/**
 * Persists a run's screenshots to blob storage + metadata store, one image in memory at a time.
 * A single failure does not abort the rest. Only a stored screenshot gets an `id`, and `judgeResults`
 * lets no first picture pass without one.
 * Returns the number of screenshots successfully persisted.
 *
 * An erasure of the same account in this process waits for a put or a statement that has begun, and they wait for it.
 * Nothing waits while an image is read, because the sandbox can stall. Images that were put while an erasure
 * closed writes, or after it, are deleted again: the lock stays closed after a successful one.
 * When the Worker ends in between, `sweepErasedAccounts` finds them.
 */
export async function persistScreenshots(
  store: Store,
  blobs: ScreenshotStore,
  userId: string,
  runId: string,
  screenshots: PendingScreenshot[],
  { now = () => new Date().toISOString(), routes, acceptedIn }: PersistOptions = {},
): Promise<number> {
  const stored = new Set<string>();
  const forget = (records: ScreenshotRecord[]) => Promise.all(records.map(({ r2Key }) => withRetry(() => blobs.delete(r2Key))));

  /** Puts one image into the blob storage. Answers with the row that it needs. */
  const put = async (shot: PendingScreenshot): Promise<ScreenshotRecord | undefined> => {
    const parsed = shotOfImage(shot, routes);
    if (!parsed) {
      console.error(`[storage] image ${shot.name} of run ${runId} shows no known page`);
      return undefined;
    }
    const r2Key = screenshotKey(userId, runId, parsed.type, parsed.route, parsed.viewport, parsed.browser);
    const accepted = acceptedIn?.get(shotKey(parsed));
    try {
      const bytes = typeof shot.bytes === 'function' ? await shot.bytes() : shot.bytes;
      await withUserMutation(userId, () => withRetry(() => blobs.put(r2Key, bytes)));
      return { id: crypto.randomUUID(), runId, ...parsed, r2Key, sizeBytes: bytes.byteLength, ...sizeOfPng(bytes), createdAt: now(), ...(accepted ? { acceptedIn: accepted } : {}) };
    } catch (err) {
      console.error(`[storage] image ${r2Key} was not stored`, err);
      return undefined;
    }
  };

  /** Adds the rows of images that were put. False when the account is closed for writing. */
  const addRows = async (added: Array<{ shot: PendingScreenshot; record: ScreenshotRecord }>): Promise<boolean> => {
    const records = added.map(({ record }) => record);
    if (await store.accountWritesClosed(userId)) {
      await forget(records);
      return false;
    }
    try {
      await withRetry(() => store.addScreenshots(records));
    } catch (err) {
      // The run may have been deleted meanwhile. Without a row nobody would find the images.
      await forget(records.filter(({ r2Key }) => !stored.has(r2Key)));
      throw err;
    }
    for (const { shot, record } of added) {
      stored.add(record.r2Key);
      shot.id = record.id;
      persisted++;
    }
    if (await store.accountWritesClosed(userId)) await forget(records);
    return true;
  };

  let persisted = 0;
  for (let i = 0; i < screenshots.length; i += IMAGES_PER_BATCH) {
    if (await store.accountWritesClosed(userId)) break;
    const added: Array<{ shot: PendingScreenshot; record: ScreenshotRecord }> = [];
    for (const shot of screenshots.slice(i, i + IMAGES_PER_BATCH)) {
      const record = await put(shot);
      if (record) added.push({ shot, record });
    }
    if (added.length === 0) continue;
    try {
      if (!(await withUserMutation(userId, () => addRows(added)))) break;
    } catch (err) {
      console.error(`[storage] ${added.length} images of run ${runId} were not stored`, err);
    }
  }
  return persisted;
}
