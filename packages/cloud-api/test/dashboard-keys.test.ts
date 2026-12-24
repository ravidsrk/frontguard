/** The API keys page of the dashboard: for somebody who lost a key, or whose key leaked. */
import { afterEach, beforeEach, describe as describeBase, expect, it, vi } from 'vitest';
import { hashKey, MAX_KEYS_PER_USER } from '../src/auth/keys.js';
import { createSessionCookie } from '../src/auth/session.js';
import { D1Store } from '../src/db/d1-store.js';
import { app } from '../src/index.js';
import { apiRateLimiter } from '../src/rate-limit.js';
import { SESSION_SECRET, setupApp } from './helpers/d1-app.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const describe = nodeSqliteAvailable ? describeBase : describeBase.skip;
const PATH = '/dashboard/settings/keys';
let ctx: Awaited<ReturnType<typeof setupApp>>;
beforeEach(async () => {
  apiRateLimiter.reset();
  ctx = await setupApp();
});
afterEach(() => void vi.restoreAllMocks());

const addKey = async (user: string, name: string, over: { createdAt?: string; lastUsedAt?: string } = {}) => {
  const keyHash = await hashKey(`${user}-${name}`);
  await ctx.store.createApiKey({ keyHash, userId: user, name, createdAt: '2026-01-01T00:00:00Z', ...over });
  return keyHash.slice(0, 12);
};
const names = async (user = 'ann') => (await ctx.store.listApiKeys(user)).map((k) => k.name).sort();
const page = async (user = 'ann') => (await ctx.visit(user, PATH)).text();

describe('the API keys page', () => {
  it('lists the keys of the person, with when each was used', async () => {
    expect(await page()).toContain('You have no API keys');
    await addKey('ann', '<b>CI</b>', { lastUsedAt: new Date(Date.now() - 5 * 60_000).toISOString() });
    await addKey('ann', 'Laptop');
    await addKey('bob', 'Key of Bob');
    const html = await page();
    expect(html).toContain('&lt;b&gt;CI&lt;/b&gt;');
    expect(html).toContain('last used 5m ago');
    expect(html).toContain('never used');
    expect(html).not.toContain('Key of Bob');
    expect(html).toContain(`href="${PATH}" aria-current="page"`);
    expect(await (await ctx.visit('ann', '/dashboard')).text()).toContain(`href="${PATH}"`);
  });

  it('creates a key that works, and shows it only once', async () => {
    const res = await ctx.visit('ann', PATH, { name: ' CI ' });
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const key = /fg_[0-9a-f]{48}/.exec(await res.text())![0];
    const used = await app.request('/v1/keys', { headers: { Authorization: `Bearer ${key}` } }, { ...ctx.env, ENVIRONMENT: 'production' } as never);
    expect(await used.json()).toMatchObject({ total: 1, keys: [{ name: 'CI' }] });
    expect(await page()).not.toContain('fg_');
  });

  it.each([
    ['', 'Enter a name.'],
    ['x'.repeat(101), 'Name must be 100 characters or fewer'],
  ])('says next to the field why the name %j is refused', async (name, error) => {
    const res = await ctx.visit('ann', PATH, { name });
    const html = await res.text();
    expect(res.status).toBe(400);
    expect(html).toContain(error);
    expect(html).toContain('aria-invalid="true"');
    expect(await names()).toEqual([]);
  });

  it('creates no more keys than an account can have, and says what to do', async () => {
    for (let i = 0; i < MAX_KEYS_PER_USER; i++) await addKey('ann', `k${i}`);
    const html = await page();
    expect(html).toContain('Revoke one to create another');
    expect(html).not.toContain('name="name"');
    const res = await ctx.visit('ann', PATH, { name: 'one more' });
    expect(res.status).toBe(409);
    expect(await res.text()).toContain('Revoke one to create another');
    expect(await names()).toHaveLength(MAX_KEYS_PER_USER);
  });

  it('creates no more than that from requests at the same time', async () => {
    for (let i = 1; i < MAX_KEYS_PER_USER; i++) await addKey('ann', `k${i}`);
    const answers = await Promise.all(['a', 'b', 'c'].map((name) => ctx.visit('ann', PATH, { name })));
    expect(answers.map((res) => res.status).sort()).toEqual([200, 409, 409]);
    expect(await names()).toHaveLength(MAX_KEYS_PER_USER);
  });

  it('revokes a key after asking', async () => {
    const id = await addKey('ann', 'Leaked');
    await addKey('ann', 'Laptop');
    const ask = await (await ctx.visit('ann', `${PATH}/${id}/delete`)).text();
    expect(ask).toContain('Revoke Leaked?');
    expect(ask).toContain('>Revoke</button>');
    expect(await names()).toEqual(['Laptop', 'Leaked']);
    const res = await ctx.visit('ann', `${PATH}/${id}/delete`, {});
    expect([res.status, res.headers.get('Location')]).toEqual([302, `${PATH}?done=key-revoked#title`]);
    expect(await names()).toEqual(['Laptop']);
    expect((await ctx.visit('ann', `${PATH}/${id}/delete`)).status).toBe(404);
  });

  it('does not show or revoke the key of somebody else', async () => {
    const id = await addKey('bob', 'Key of Bob');
    expect((await ctx.visit('ann', `${PATH}/${id}/delete`)).status).toBe(404);
    await ctx.visit('ann', `${PATH}/${id}/delete`, {});
    expect(await names('bob')).toEqual(['Key of Bob']);
  });

  it('takes a form only from its own page', async () => {
    const id = await addKey('ann', 'Laptop');
    for (const [path, name] of [[PATH, 'CI'], [`${PATH}/${id}/delete`, '']]) {
      const headers = { Cookie: `fg_session=${await createSessionCookie('ann', SESSION_SECRET)}`, Accept: 'text/html' };
      const res = await app.request(path!, { method: 'POST', headers, body: new URLSearchParams({ name: name! }) }, ctx.env);
      expect(res.status).toBe(403);
    }
    expect(await names()).toEqual(['Laptop']);
  });

  it('asks a visitor to sign in, and leads back', async () => {
    const res = await app.request(PATH, { headers: { Accept: 'text/html' } }, ctx.env);
    expect(await res.text()).toContain(`/auth/github?redirect=${PATH}`);
  });

  it('creates nothing for an account that is being deleted, or when the database fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(D1Store.prototype, 'createApiKey').mockRejectedValueOnce(new Error('D1 down'));
    const failed = await ctx.visit('ann', PATH, { name: 'CI' });
    expect(failed.status).toBe(500);
    expect(await failed.text()).toContain('Something went wrong');
    vi.spyOn(D1Store.prototype, 'accountWritesClosed').mockResolvedValueOnce(true);
    expect((await ctx.visit('ann', PATH, { name: 'CI' })).status).toBe(409);
    expect(await names()).toEqual([]);
  });
});
