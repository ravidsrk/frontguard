/**
 * API key management routes (Task 5.3).
 *
 * - `GET    /v1/keys`      → list the caller's keys (hashes masked).
 * - `POST   /v1/keys`      → mint a new key (plaintext returned once).
 * - `DELETE /v1/keys/:id`  → revoke a key by its listed id or whole hash.
 *
 * Mounted before the global `/v1/*` guard, so this router runs its own auth
 * (resolving the caller from their bearer key). In dev mode any token maps to a
 * per-token demo user, mirroring the main guard.
 *
 * @module routes/keys
 */

import { Hono } from 'hono';
import { z } from 'zod';
import type { Bindings } from '../db/factory.js';
import { getStore, isProduction } from '../db/factory.js';
import type { Store } from '../db/store.js';
import { allocateDemoUserId } from '../auth/demo-user.js';
import { generateApiKey, hashKey, MAX_KEYS_PER_USER } from '../auth/keys.js';
import { clientIpFromHeaders, enforceRateLimit } from '../rate-limit.js';

type Variables = { store: Store; userId: string };

const createKeySchema = z.object({
  name: z
    .string()
    .transform((name) => name.trim().slice(0, 100) || 'API key')
    .default('API key'),
});

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export const keyRoutes = new Hono<{ Bindings: Bindings; Variables: Variables }>();

// Per-router auth + rate limiting: resolve the caller to a userId.
keyRoutes.use('*', async (c, next) => {
  const clientIp = clientIpFromHeaders((name) => c.req.header(name));
  const apiKey = c.req.header('Authorization')?.replace('Bearer ', '');
  if (!apiKey) {
    const blocked = enforceRateLimit(c, `unauth:${clientIp}`);
    if (blocked) return blocked;
    return c.json({ error: 'Missing API key' }, 401);
  }

  const store = getStore(c.env);
  c.set('store', store);

  let userId: string;
  if (isProduction(c.env)) {
    const record = await store.getApiKey(await hashKey(apiKey));
    if (!record) {
      const blocked = enforceRateLimit(c, `unauth:${clientIp}`);
      if (blocked) return blocked;
      return c.json({ error: 'Invalid API key' }, 401);
    }
    userId = record.userId;
  } else {
    userId = await allocateDemoUserId(store, apiKey);
    if (!(await store.getUser(userId))) {
      await store.createUser({ id: userId, plan: 'free', createdAt: new Date().toISOString() });
    }
  }

  const blocked = enforceRateLimit(c, `user:${userId}`);
  if (blocked) return blocked;

  c.set('userId', userId);
  await next();
});

// GET /v1/keys — list keys (hash shortened, never full plaintext).
keyRoutes.get('/', async (c) => {
  const store = c.get('store');
  const keys = await store.listApiKeys(c.get('userId'));
  return c.json({
    keys: keys.map((k) => ({
      id: k.keyHash.slice(0, 12),
      name: k.name,
      createdAt: k.createdAt,
      lastUsedAt: k.lastUsedAt ?? null,
    })),
    total: keys.length,
  });
});

// POST /v1/keys — mint a new key.
keyRoutes.post('/', async (c) => {
  const store = c.get('store');
  const userId = c.get('userId');
  if (await store.accountWritesClosed(userId)) {
    return c.json({ error: 'Account erasure is in progress' }, 409);
  }
  // A body is optional, but one that is sent must make sense.
  const raw = await c.req.text();
  const parsed = createKeySchema.safeParse(raw.trim() ? parseJson(raw) : {});
  if (!parsed.success) return c.json({ error: 'The body must be JSON, with an optional name as text' }, 400);
  const { name } = parsed.data;

  const existingKeys = await store.listApiKeys(userId);
  if (existingKeys.length >= MAX_KEYS_PER_USER) {
    return c.json(
      { error: 'API key limit reached', limit: MAX_KEYS_PER_USER },
      429,
    );
  }

  const apiKey = generateApiKey();
  const keyHash = await hashKey(apiKey);
  await store.createApiKey({
    keyHash,
    userId: c.get('userId'),
    name,
    createdAt: new Date().toISOString(),
  });

  return c.json(
    {
      id: keyHash.slice(0, 12),
      name,
      apiKey,
      note: 'Store this key securely — it will not be shown again.',
    },
    201,
  );
});

// DELETE /v1/keys/:id — revoke a key by the id from the list, or by its whole hash.
keyRoutes.delete('/:id', async (c) => {
  const store = c.get('store');
  const id = c.req.param('id');
  const keys = await store.listApiKeys(c.get('userId'));
  // Anything shorter could match, and revoke, another key.
  const [match, ...others] = keys.filter((k) => k.keyHash === id || k.keyHash.slice(0, 12) === id);
  if (!match || others.length > 0) return c.json({ error: 'Key not found' }, 404);
  const deleted = await store.deleteApiKey(match.keyHash, c.get('userId'));
  return c.json({ deleted });
});
