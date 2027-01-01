/**
 * Screenshot blob storage (Task 5.4).
 *
 * Abstracts where screenshot PNGs live:
 * - {@link R2ScreenshotStore} — Cloudflare R2 (production).
 * - {@link MemoryScreenshotStore} — in-process map (dev & tests).
 *
 * Image *metadata* (route, viewport, r2 key) is tracked in the {@link Store}
 * (D1); the raw bytes live here. Keys are namespaced per-user so a run's blobs
 * are isolated by owner: `<userId>/<runId>/<route>-<vp>-<browser>-<type>.png`.
 *
 * @module storage/screenshots
 */

import { createHash } from 'node:crypto';
import { readableName } from '../cli/discovery/story-url.js';

/** Minimal R2 bucket typings (avoids @cloudflare/workers-types dependency). */
export interface R2Bucket {
  put(key: string, value: ArrayBuffer | ArrayBufferView | string): Promise<unknown>;
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
  /** Tells whether an object exists, without its bytes. */
  head?(key: string): Promise<unknown | null>;
  delete(key: string | string[]): Promise<void>;
  list(options?: { prefix?: string; cursor?: string }): Promise<{
    objects: Array<{ key: string }>;
    truncated?: boolean;
    cursor?: string;
  }>;
}

/** A stored screenshot reference. */
export interface ScreenshotBlob {
  key: string;
  bytes: Uint8Array;
}

/** Storage backend for screenshot bytes. */
export interface ScreenshotStore {
  put(key: string, bytes: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  delete(key: string): Promise<void>;
  deleteMany(keys: readonly string[]): Promise<void>;
  /** The keys of every object under a prefix, page by page. */
  list(prefix: string): AsyncIterable<string[]>;
  /** Deletes every object under a prefix (paginates past R2's 1,000-object cap), but for those that `keep` names. */
  deletePrefix(prefix: string, keep?: (key: string) => boolean): Promise<void>;
  /** Deletes every object under a run's prefix (scoped to the owning user). */
  deleteRun(userId: string, runId: string): Promise<void>;
}

/** Builds the per-user run prefix under which all of a run's blobs live. */
export function runPrefix(userId: string, runId: string): string {
  return `${userId}/${runId}/`;
}

/** Route in the form it has in an object key, without what tells similar routes apart. */
export function routeToSlug(route: string): string {
  return route.replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'root';
}

const MAX_SLUG = 800;

/**
 * Route in the form it has in an object key. A route that cannot be read back from
 * its slug gets a hash, because `/a/b`, `/a-b` and `/a_b` are different pages. So does a very long one, because
 * R2 refuses keys of more than 1024 bytes.
 */
export function routeSlug(route: string): string {
  const slug = routeToSlug(route);
  const readBack = slug === 'root' ? '/' : `/${slug}`;
  if (route === readBack && slug.length <= MAX_SLUG) return slug;
  let hash = 0x811c9dc5;
  for (let i = 0; i < route.length; i++) hash = Math.imul(hash ^ route.charCodeAt(i), 0x01000193) >>> 0;
  return `${slug.slice(0, MAX_SLUG)}_${hash.toString(16).padStart(8, '0')}`;
}

/**
 * Builds a deterministic, collision-safe object key for a screenshot.
 * The route path is sanitised into a filename-safe slug. Keys are namespaced
 * by owner so blobs are isolated per user:
 * `<userId>/<runId>/<route>-<viewport>-<browser>-<type>.png`.
 */
export function screenshotKey(
  userId: string,
  runId: string,
  type: 'baseline' | 'current' | 'diff',
  route: string,
  viewport: number,
  browser: string,
): string {
  const slug = routeSlug(route);
  return `${runPrefix(userId, runId)}${slug}-${viewport}-${browser}-${type}.png`;
}

const KNOWN_BROWSERS = new Set(['chromium', 'firefox', 'webkit']);

/** Parsed metadata recovered from a persisted screenshot object key. */
export interface ParsedScreenshotKey {
  route: string;
  viewport: number;
  browser: string;
  type: 'baseline' | 'current' | 'diff';
}

/**
 * Reverse-parses an object key produced by {@link screenshotKey}. Returns
 * `null` when the key does not match the expected shape.
 */
export function parseScreenshotKey(key: string): ParsedScreenshotKey | null {
  const filename = key.split('/').pop();
  if (!filename) return null;
  const base = filename.replace(/\.png$/i, '');
  const m = base.match(/^(.*)-(\d+)-([a-z]+)-(baseline|current|diff)$/);
  if (!m) return null;
  const [, slug, viewportStr, browser, type] = m;
  if (!KNOWN_BROWSERS.has(browser)) return null;
  const viewport = Number(viewportStr);
  if (!Number.isFinite(viewport)) return null;
  const route = slug === 'root' || slug === '' ? '/' : `/${slug}`;
  return { route, viewport, browser, type: type as ParsedScreenshotKey['type'] };
}

/**
 * Converts a route path to the safe filesystem segment the CLI uses for
 * baseline storage. Mirrors `sanitizeRoutePath` in the CLI's git-orphan
 * storage (`packages/cli/src/storage/baseline-path.ts`) so a baseline restored
 * into the sandbox lands at exactly the path the reporter reads back.
 *
 * `/` → `_root`; repeated and trailing slashes go; path traversal is collapsed; only `[A-Za-z0-9_-/]` survive.
 * Letters outside ASCII become their codes, and a very long name ends in a hash.
 */
export function sanitizeRoutePath(route: string): string {
  const coded = readableName(route).replace(/[^\x21-\x7e]+/g, encodeURIComponent);
  let sanitized = coded.split('/').filter(Boolean).join('/').replace(/\.\./g, '_');
  if (!sanitized || sanitized === '.') sanitized = '_root';
  return sanitized
    .replace(/[^a-zA-Z0-9_\-/]/g, '_')
    .split('/')
    .map((name) => (name.length > MAX_NAME ? `${name.slice(0, 200)}-${createHash('sha256').update(name).digest('hex').slice(0, 16)}` : name))
    .join('/');
}

/** Longer names are refused by most file systems. */
const MAX_NAME = 250;

/**
 * Path (relative to the repo/work dir) of a baseline PNG in the CLI's git
 * orphan-branch layout: `baselines/<sanitized-route>/<viewport>/<browser>.png`.
 *
 * The cloud runner restores prior baselines under this path and seeds them into
 * the `frontguard-baselines` orphan branch so `frontguard run` compares against
 * them instead of treating every screenshot as a new baseline (cloud-1).
 */
export function orphanBaselinePath(route: string, viewport: number, browser: string): string {
  return `baselines/${sanitizeRoutePath(route)}/${viewport}/${browser}.png`;
}

// ---------------------------------------------------------------------------
// R2 implementation
// ---------------------------------------------------------------------------

/** Cloudflare R2-backed screenshot store. */
export class R2ScreenshotStore implements ScreenshotStore {
  constructor(private readonly bucket: R2Bucket) {}

  async put(key: string, bytes: Uint8Array): Promise<void> {
    // R2 accepts ArrayBuffer; pass the underlying buffer slice.
    await this.bucket.put(key, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  }
  async get(key: string): Promise<Uint8Array | null> {
    const obj = await this.bucket.get(key);
    if (!obj) return null;
    return new Uint8Array(await obj.arrayBuffer());
  }
  async delete(key: string): Promise<void> {
    await this.bucket.delete(key);
  }
  async deleteMany(keys: readonly string[]): Promise<void> {
    for (let i = 0; i < keys.length; i += 1000) await this.bucket.delete(keys.slice(i, i + 1000));
  }
  async *list(prefix: string): AsyncGenerator<string[]> {
    let cursor: string | undefined;
    do {
      const page = await this.bucket.list(cursor ? { prefix, cursor } : { prefix });
      yield page.objects.map((o) => o.key);
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  }
  async deletePrefix(prefix: string, keep: (key: string) => boolean = () => false): Promise<void> {
    for await (const keys of this.list(prefix)) await this.deleteMany(keys.filter((key) => !keep(key)));
  }
  async deleteRun(userId: string, runId: string): Promise<void> {
    await this.deletePrefix(runPrefix(userId, runId));
  }
}

// ---------------------------------------------------------------------------
// In-memory implementation (dev & tests)
// ---------------------------------------------------------------------------

/** In-process screenshot store. Data is lost on restart. */
export class MemoryScreenshotStore implements ScreenshotStore {
  private blobs = new Map<string, Uint8Array>();

  async put(key: string, bytes: Uint8Array): Promise<void> {
    this.blobs.set(key, bytes);
  }
  async get(key: string): Promise<Uint8Array | null> {
    return this.blobs.get(key) ?? null;
  }
  async delete(key: string): Promise<void> {
    this.blobs.delete(key);
  }
  async deleteMany(keys: readonly string[]): Promise<void> {
    for (const key of keys) this.blobs.delete(key);
  }
  async *list(prefix: string): AsyncGenerator<string[]> {
    yield [...this.blobs.keys()].filter((key) => key.startsWith(prefix));
  }
  async deletePrefix(prefix: string, keep: (key: string) => boolean = () => false): Promise<void> {
    for (const key of [...this.blobs.keys()]) {
      if (key.startsWith(prefix) && !keep(key)) this.blobs.delete(key);
    }
  }
  async deleteRun(userId: string, runId: string): Promise<void> {
    await this.deletePrefix(runPrefix(userId, runId));
  }

  /** Test helper. */
  size(): number {
    return this.blobs.size;
  }
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

let memoryScreenshots: MemoryScreenshotStore | null = null;

/** Singleton in-memory screenshot store. */
export function getMemoryScreenshotStore(): MemoryScreenshotStore {
  if (!memoryScreenshots) memoryScreenshots = new MemoryScreenshotStore();
  return memoryScreenshots;
}

/** Resets the in-memory screenshot store (tests). */
export function resetMemoryScreenshotStore(): void {
  memoryScreenshots = new MemoryScreenshotStore();
}

/** Resolves the screenshot store for the given R2 binding (or memory). */
export function getScreenshotStore(bucket: R2Bucket | undefined): ScreenshotStore {
  if (bucket) return new R2ScreenshotStore(bucket);
  return getMemoryScreenshotStore();
}
