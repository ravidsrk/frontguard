/** A sign-in with GitHub takes over what GitHub says about the person now: the verified address and the login. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { D1Store } from '../src/db/d1-store.js';
import { getMemoryStore, resetMemoryStore } from '../src/db/factory.js';
import { migrate } from '../src/db/migrate.js';
import type { Store } from '../src/db/store.js';
import { app } from '../src/index.js';
import { createNodeSqliteD1, nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

type Address = { email: string; primary: boolean; verified: boolean };
const oauth = { GITHUB_CLIENT_ID: 'i', GITHUB_CLIENT_SECRET: 's', API_BASE_URL: 'https://api.test' };
let env: object;
let store: Store;
/** What GitHub shows. No addresses means that it does not answer. */
let github: { id: number; login: string; email: string | null; addresses?: Address[] };

const verified = (email: string, primary = true): Address => ({ email, primary, verified: true });
async function signIn(of: typeof github) {
  github = of;
  const begun = await app.request('/auth/github', {}, env);
  const cookie = begun.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const state = new URL(begun.headers.get('location')!).searchParams.get('state')!;
  const res = await app.request(`/auth/github/callback?code=c&state=${state}`, { headers: { Cookie: cookie } }, env);
  expect(res.status).toBe(200);
  return store.getUserByGithubId(String(of.id));
}

describe.each(['memory', ...(nodeSqliteAvailable ? ['d1'] : [])])('signing in again (%s)', (kind) => {
  beforeEach(async () => {
    resetMemoryStore();
    if (kind === 'd1') {
      const { db } = createNodeSqliteD1();
      await migrate(db);
      [store, env] = [new D1Store(db), { ...oauth, DB: db }];
    } else [store, env] = [getMemoryStore(), oauth];
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.includes('/login/oauth/access_token')) return Response.json({ access_token: 't' });
      if (!url.endsWith('/user/emails')) return Response.json(github);
      return github.addresses ? Response.json(github.addresses) : new Response('', { status: 500 });
    });
  });
  afterEach(() => void vi.unstubAllGlobals());

  const kim = { id: 77, login: 'kim', email: null };

  it('takes over a changed address', async () => {
    expect(await signIn({ ...kim, addresses: [verified('old@corp.test')] })).toMatchObject({ email: 'old@corp.test' });
    const now = [verified('old@corp.test', false), verified('new@corp.test')];
    expect(await signIn({ ...kim, addresses: now })).toMatchObject({ email: 'new@corp.test' });
  });

  it.each([
    ['does not answer', undefined],
    ['shows none that is verified', [{ email: 'other@corp.test', primary: true, verified: false }]],
    ['shows none', []],
  ])('keeps the address when GitHub %s', async (_what, addresses) => {
    await signIn({ ...kim, addresses: [verified('old@corp.test')] });
    expect(await signIn({ ...kim, email: 'other@corp.test', addresses })).toMatchObject({ email: 'old@corp.test' });
  });

  it('does not take an address from the profile that GitHub did not call verified', async () => {
    expect((await signIn({ ...kim, email: 'boss@corp.test' }))?.email).toBeUndefined();
  });

  it('takes an address and a login from the account that had them before', async () => {
    const before = await signIn({ ...kim, addresses: [verified('team@corp.test')] });
    await store.createUser({ id: 'self-hosted', email: 'team@corp.test', plan: 'free', createdAt: '2026-01-01T00:00:00Z' });
    expect(await signIn({ id: 78, login: 'Kim', email: null, addresses: [verified('Team@corp.test')] })).toMatchObject({ email: 'Team@corp.test', githubLogin: 'Kim' });
    const { email, githubLogin, githubId } = (await store.getUser(before!.id))!;
    expect([email, githubLogin, githubId]).toEqual([undefined, undefined, '77']);
    expect(await store.getUser('self-hosted')).toMatchObject({ email: 'team@corp.test' });
  });
});
