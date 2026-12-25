/**
 * Stage 3 Cloud Content-Addressable Storage (CAS) routes.
 *
 * - `POST /v1/cas/check`          → check which SHA-256 PNG blobs already exist.
 * - `PUT  /v1/cas/blobs/:sha256`  → upload a SHA-256-verified PNG blob.
 * - `GET  /v1/cas/blobs/:sha256`  → fetch a cached PNG blob with immutable cache headers.
 *
 * Mounted after the `/v1/*` auth guard, so `userId` and `store` are set on the
 * context. Blobs are scoped per tenant (`cas/${scope}/${sha256}.png`).
 *
 * @module routes/cas
 */

import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { getPlan } from '../billing/plans.js';
import { teamsToName, teamThatPays } from '../billing/usage.js';
import type { Bindings } from '../db/factory.js';
import type { Store } from '../db/store.js';
import { can, type Team } from '../db/teams.js';
import { WAIT_FOR_SAME_REQUEST_MS } from '../limits.js';
import { fieldErrorsOf } from '../request-schemas.js';
import {
  casMemoryStore,
  MAX_CAS_MEMORY_BLOBS,
  resetCasMemoryStore,
} from '../storage/cas-memory.js';

export { MAX_CAS_MEMORY_BLOBS, resetCasMemoryStore };

/** Minimal R2 bucket interface supporting `head`, `get`, and `put`. */
export interface CasR2Bucket {
  head?(key: string): Promise<unknown | null>;
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
  put(
    key: string,
    value: ArrayBuffer | ArrayBufferView | string,
    options?: Record<string, unknown>,
  ): Promise<unknown>;
  delete?(key: string): Promise<unknown>;
}

type Variables = { store: Store; userId: string };

/** Maximum number of hashes allowed in a single `POST /v1/cas/check` call. */
export const MAX_CAS_CHECK_HASHES = 1000;

/** Bounded concurrency for R2 head() lookups during `POST /v1/cas/check`. */
const CAS_CHECK_CONCURRENCY = 20;

/** Maximum size in bytes of a single CAS PNG blob (25 MB). */
export const MAX_CAS_BLOB_BYTES = 25 * 1024 * 1024;

/** Standard 8-byte PNG file signature (`\x89PNG\r\n\x1a\n`). */
const PNG_MAGIC = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const SHA256_LOWER_HEX_RE = /^[0-9a-f]{64}$/;
const SHA256_HEX_RE = /^[0-9a-fA-F]{64}$/;

/** Returns true iff `buf` begins with the 8-byte PNG magic header. */
export function hasPngSignature(buf: ArrayBuffer | Uint8Array): boolean {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (bytes.byteLength < PNG_MAGIC.byteLength) return false;
  for (let i = 0; i < PNG_MAGIC.byteLength; i++) {
    if (bytes[i] !== PNG_MAGIC[i]) return false;
  }
  return true;
}

function currentMonth(): string {
  return new Date().toISOString().slice(0, 7);
}

/** Reads request body stream up to `maxBytes`, aborting early if exceeded. */
async function readBoundedBody(
  req: Request,
  maxBytes: number,
): Promise<{ ok: true; buffer: ArrayBuffer } | { ok: false; reason: 'empty' | 'too_large' }> {
  const contentLengthHeader = req.headers.get('content-length');
  if (contentLengthHeader !== null) {
    const contentLength = Number(contentLengthHeader);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      return { ok: false, reason: 'too_large' };
    }
  }

  if (!req.body) {
    return { ok: false, reason: 'empty' };
  }

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {});
          return { ok: false, reason: 'too_large' };
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  if (totalBytes === 0) {
    return { ok: false, reason: 'empty' };
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, buffer: merged.buffer };
}

type CasTenantResult =
  | { ok: true; scope: string; userId: string; teamId?: string; planId: string }
  | { ok: false; status: 400 | 403; error: string; reason?: string; teams?: unknown };

/**
 * Resolves the tenant scope (`teamId ?? user.id`) for CAS storage keys, and for a write the team
 * that pays, like `POST /v1/run` does. The scope of a request without a team is always the user.
 * Fails closed with 403 when `?teamId=` is specified for a team the caller does not
 * belong to, or when a write is attempted by a read-only team `viewer`.
 */
async function resolveCasTenant(
  c: Context<{ Bindings: Bindings; Variables: Variables }>,
  requireWrite = false,
): Promise<CasTenantResult> {
  const userId = c.get('userId');
  const store = c.get('store');
  const queryTeamId = c.req.query('teamId');
  if (queryTeamId) {
    if (!store) {
      return { ok: false, status: 403, error: 'Not a member of the requested team' };
    }
    const member = await store.getMember(queryTeamId, userId);
    if (!member) {
      return { ok: false, status: 403, error: 'Not a member of the requested team' };
    }
    if (requireWrite && !can(member.role, 'run_tests')) {
      return {
        ok: false,
        status: 403,
        error: 'Read-only viewers cannot upload CAS blobs to a team',
      };
    }
    const team = await store.getTeam(queryTeamId);
    return {
      ok: true,
      scope: queryTeamId,
      userId,
      teamId: queryTeamId,
      planId: team?.plan ?? 'free',
    };
  }
  const user = store ? await store.getUser(userId) : null;
  let paying: Team | undefined;
  if (requireWrite && user) {
    const { team, question } = await teamThatPays(store, user, 'Uploads on a paid plan require a team (?teamId=).');
    if (question) return { ok: false, status: 400, ...question };
    paying = team;
  }
  return { ok: true, scope: userId, userId, teamId: paying?.id, planId: paying?.plan ?? user?.plan ?? 'free' };
}

const refuse = (c: Context, { status, error, reason, teams }: CasTenantResult & { ok: false }) =>
  c.json({ error, reason, teams }, status);

/** Resolves the R2 bucket binding if configured. */
function getCasBucket(env: Bindings | undefined): CasR2Bucket | undefined {
  return (env?.SCREENSHOT_BUCKET ?? env?.SCREENSHOTS) as CasR2Bucket | undefined;
}

/** Builds the tenant-scoped CAS object key for a SHA-256 digest. */
export function casObjectKey(scope: string, sha256: string): string {
  return `cas/${scope}/${sha256}.png`;
}

/** Computes the lowercase hex SHA-256 digest of an ArrayBuffer. */
async function sha256Hex(buf: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export const casRoutes = new Hono<{ Bindings: Bindings; Variables: Variables }>();

/** What the contract has. The route says itself what is wrong with the hashes. */
export const casCheckSchema = z.strictObject({ hashes: z.array(z.string()) });

// POST /v1/cas/check — batch check which SHA-256 blobs already exist.
casRoutes.post('/check', async (c) => {
  let body: { hashes?: unknown };
  try {
    body = (await c.req.json()) as { hashes?: unknown };
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const { error } = casCheckSchema.safeParse(body);
  if (error?.issues.some(({ code }) => code === 'unrecognized_keys')) {
    return c.json({ error: 'Invalid request', details: fieldErrorsOf(error) }, 400);
  }
  if (!body || !Array.isArray(body.hashes)) {
    return c.json({ error: 'Invalid request: hashes must be an array of SHA-256 hex strings' }, 400);
  }

  if (body.hashes.length > MAX_CAS_CHECK_HASHES) {
    return c.json(
      { error: `Too many hashes: maximum ${MAX_CAS_CHECK_HASHES} hashes per request` },
      400,
    );
  }

  const hashes: string[] = [];
  for (const h of body.hashes) {
    if (typeof h !== 'string' || !SHA256_LOWER_HEX_RE.test(h)) {
      return c.json(
        { error: 'Invalid hash: each entry must be a 64-character lowercase hex SHA-256 string' },
        400,
      );
    }
    hashes.push(h);
  }

  const tenant = await resolveCasTenant(c, false);
  if (!tenant.ok) return refuse(c, tenant);

  const { scope } = tenant;
  const bucket = getCasBucket(c.env);
  const uniqueHashes = [...new Set(hashes)];
  const foundByHash = new Map<string, boolean>();

  if (bucket) {
    let cursor = 0;
    const workers = Array.from(
      { length: Math.min(CAS_CHECK_CONCURRENCY, uniqueHashes.length) },
      async () => {
        while (cursor < uniqueHashes.length) {
          const idx = cursor++;
          const hash = uniqueHashes[idx]!;
          const key = casObjectKey(scope, hash);
          const headObj =
            typeof bucket.head === 'function' ? await bucket.head(key) : await bucket.get(key);
          foundByHash.set(hash, headObj !== null && headObj !== undefined);
        }
      },
    );
    await Promise.all(workers);
  } else {
    for (const hash of uniqueHashes) {
      foundByHash.set(hash, casMemoryStore.has(casObjectKey(scope, hash)));
    }
  }

  const existing: string[] = [];
  const missing: string[] = [];
  for (const hash of hashes) {
    if (foundByHash.get(hash)) {
      existing.push(hash);
    } else {
      missing.push(hash);
    }
  }

  return c.json({
    existing,
    missing,
    totalRequested: hashes.length,
    deduplicatedCount: existing.length,
  });
});

// PUT /v1/cas/blobs/:sha256 — upload a SHA-256-verified PNG blob.
casRoutes.put('/blobs/:sha256', async (c) => {
  const sha256 = c.req.param('sha256');
  if (!SHA256_LOWER_HEX_RE.test(sha256)) {
    return c.json(
      { error: 'Invalid SHA-256 hash: must be a 64-character lowercase hex string' },
      400,
    );
  }

  const tenant = await resolveCasTenant(c, true);
  if (!tenant.ok) return refuse(c, tenant);

  const { scope, userId, teamId, planId } = tenant;
  const key = casObjectKey(scope, sha256);
  const bucket = getCasBucket(c.env);
  const store = c.get('store');

  if (store && (await store.accountWritesClosed(userId))) {
    return c.json({ error: 'Account erasure is in progress' }, 409);
  }

  const isStored = async (): Promise<boolean> => {
    if (!bucket) return casMemoryStore.has(key);
    return Boolean(typeof bucket.head === 'function' ? await bucket.head(key) : await bucket.get(key));
  };
  /** The last screenshot of the month may have gone to another upload of this image, which is storing it right now. */
  const isBeingStored = async (): Promise<boolean> => {
    for (const pause of WAIT_FOR_SAME_REQUEST_MS) {
      await new Promise((done) => setTimeout(done, pause));
      if (await isStored()) return true;
    }
    return false;
  };
  let alreadyExists = await isStored();

  // Pre-check monthly screenshot quota BEFORE buffering up to 25 MB of upload body.
  const plan = getPlan(planId);
  const screenshotLimit = plan.limits.screenshotsPerMonth;
  const month = currentMonth();
  const meterTeam = Boolean(teamId && plan.id !== 'free');
  const overLimit = async () => {
    const { hint, teams } = teamId ? { hint: '', teams: undefined } : await teamsToName(store, userId, '');
    const reason = `Monthly screenshot limit reached (${screenshotLimit} on the ${plan.name} plan).`;
    return c.json({ error: reason + hint, reason, limit: screenshotLimit, teams }, 402);
  };
  if (!alreadyExists && store && screenshotLimit !== null) {
    const currentCount = meterTeam
      ? (await store.getTeamUsage(teamId!, month)).screenshotsCount
      : (await store.getUsage(userId, month)).screenshotsCount;
    if (currentCount >= screenshotLimit) {
      alreadyExists = await isBeingStored();
      if (!alreadyExists) return overLimit();
    }
  }

  const readResult = await readBoundedBody(c.req.raw, MAX_CAS_BLOB_BYTES);
  if (!readResult.ok) {
    if (readResult.reason === 'empty') {
      return c.json({ error: 'Blob payload must not be empty' }, 400);
    }
    return c.json({ error: 'Blob payload exceeds maximum size of 25 MB' }, 413);
  }
  const buf = readResult.buffer;

  if (!hasPngSignature(buf)) {
    return c.json({ error: 'Invalid PNG payload: missing PNG signature' }, 400);
  }

  const actualHash = await sha256Hex(buf);
  if (actualHash !== sha256) {
    return c.json({ error: 'SHA-256 digest mismatch' }, 400);
  }

  const answer = { sha256, sizeBytes: buf.byteLength, key };

  /** Counts an upload, or with -1 gives it back. */
  const count = async (screenshots: 1 | -1) => {
    if (meterTeam) await store.incrementTeamUsage(teamId!, month, 0, screenshots);
    else await store.incrementUsage(userId, month, 0, screenshots);
  };
  let counted = false;
  let sharedOut = false;
  const giveBack = async () => {
    if (counted) await count(-1);
    if (sharedOut) await store.addTeamMemberUsage(teamId!, userId, month, 0, -1);
  };
  // Of two uploads of one new image at the same time, only one is stored and counted.
  let stored = true;
  try {
    if (!alreadyExists && store) {
      if (screenshotLimit !== null) {
        const reserved = meterTeam
          ? await store.tryReserveTeamScreenshots(teamId!, month, screenshotLimit, 1)
          : await store.tryReserveScreenshots(userId, month, screenshotLimit, 1);
        if (!reserved) {
          return (await isBeingStored()) ? c.json(answer, 201) : overLimit();
        }
      } else {
        await count(1);
      }
      counted = true;
      if (meterTeam) await store.addTeamMemberUsage(teamId!, userId, month, 0, 1);
      sharedOut = meterTeam;
    }

    if (bucket) {
      const object = await bucket.put(key, buf, {
        onlyIf: new Headers({ 'If-None-Match': '*' }),
        httpMetadata: {
          contentType: 'image/png',
          cacheControl: 'private, max-age=31536000, immutable',
        },
      });
      stored = object !== null;
    } else {
      stored = !casMemoryStore.has(key);
      if (!casMemoryStore.has(key) && casMemoryStore.size >= MAX_CAS_MEMORY_BLOBS) {
        const oldestKey = casMemoryStore.keys().next().value;
        if (oldestKey !== undefined) {
          casMemoryStore.delete(oldestKey);
        }
      }
      casMemoryStore.set(key, new Uint8Array(buf));
    }
  } catch (err) {
    // Nothing was stored, so nothing is used up.
    await giveBack();
    throw err;
  }
  // The team or account may have been deleted while this was uploaded, with everything that was stored by then. If this
  // cannot be found out, a later cron tick looks once more.
  const isGone = async () => Boolean(store && (teamId && scope === teamId ? !(await store.getTeam(teamId)) : await store.accountWritesClosed(userId)));
  if (await isGone().catch(() => false)) {
    // Its usage was deleted with it, so there is nothing to give back.
    if (bucket) await bucket.delete?.(key);
    else casMemoryStore.delete(key);
    return teamId && scope === teamId ? c.json({ error: 'The team was deleted' }, 404) : c.json({ error: 'Account erasure is in progress' }, 409);
  }
  if (!stored) await giveBack();

  return c.json(answer, 201);
});

// GET /v1/cas/blobs/:sha256 — fetch a CAS PNG blob.
casRoutes.get('/blobs/:sha256', async (c) => {
  const sha256Param = c.req.param('sha256');
  if (!SHA256_HEX_RE.test(sha256Param)) {
    return c.json({ error: 'Invalid SHA-256 hash: must be a 64-character hex string' }, 400);
  }

  const tenant = await resolveCasTenant(c, false);
  if (!tenant.ok) return refuse(c, tenant);

  const sha256 = sha256Param.toLowerCase();
  const key = casObjectKey(tenant.scope, sha256);
  const bucket = getCasBucket(c.env);

  let bytes: Uint8Array | null = null;
  if (bucket) {
    const obj = await bucket.get(key);
    if (obj) {
      bytes = new Uint8Array(await obj.arrayBuffer());
    }
  } else {
    bytes = casMemoryStore.get(key) ?? null;
  }

  if (!bytes) {
    return c.json({ error: 'CAS blob not found' }, 404);
  }

  return c.body(bytes as unknown as ArrayBuffer, 200, {
    'Content-Type': 'image/png',
    'Cache-Control': 'private, max-age=31536000, immutable',
    Vary: 'Authorization',
  });
});
