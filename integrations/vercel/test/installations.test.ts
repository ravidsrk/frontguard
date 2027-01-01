/** Which installation pays, late retries, and failures that must be seen (C-05, C-06, C-18, C-31, C-37, C-46). */
import { createHmac } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker, { type HandlerEnv, type KVNamespace } from '../src/handler.js';

const API = 'https://api.example.com';
let runs: Array<{ url: string; auth: string }>;
let requests: Array<{ key: string | null; projectId?: string }>;
let answer: () => Response;
let logged: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  runs = [];
  requests = [];
  answer = () => Response.json({ id: 'run_1' }, { status: 202 });
  logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url.includes('api.vercel.com')) {
      return Response.json({ access_token: 'tok', installation_id: 'icfg_1', team_id: 'team_a', user_id: 'usr_1' });
    }
    runs.push({ url, auth: (init.headers as Record<string, string>).Authorization! });
    const { projectId } = JSON.parse(String(init.body)) as { projectId?: string };
    requests.push({ key: new Headers(init.headers).get('Idempotency-Key'), projectId });
    return answer();
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function memoryKv(entries: Record<string, unknown> = {}): KVNamespace {
  const store = new Map(Object.entries(entries).map(([k, v]) => [k, JSON.stringify(v)]));
  return {
    get: async (key) => store.get(key) ?? null,
    put: async (key, value) => void store.set(key, value),
    delete: async (key) => void store.delete(key),
  };
}

const pinned = { FRONTGUARD_API_KEY: 'fg_one', FRONTGUARD_SINGLE_TENANT_VERCEL_ID: 'team_a' };

async function deployed(env: HandlerEnv, change: Record<string, unknown> = {}, createdAt = Date.now(), event: Record<string, unknown> = {}) {
  const body = JSON.stringify({
    id: 'evt_1',
    type: 'deployment.succeeded',
    ...event,
    createdAt,
    payload: { target: null, team: { id: 'team_a' }, user: { id: 'usr_1' }, deployment: { id: 'dpl_1', url: 'a.vercel.app' }, ...change },
  });
  const res = await worker.request(
    '/api/webhook',
    { method: 'POST', body, headers: { 'x-vercel-signature': createHmac('sha1', 's').update(body).digest('hex') } },
    { VERCEL_CLIENT_SECRET: 's', FRONTGUARD_API_URL: API, ...env },
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe('API key of an installation', () => {
  it('never shares one key between installations', async () => {
    for (const env of [{ FRONTGUARD_API_KEY: 'fg_one' }, { ...pinned, FRONTGUARD_SINGLE_TENANT_VERCEL_ID: 'team_b' }]) {
      expect((await deployed(env)).body).toMatchObject({ triggered: false, reason: expect.stringContaining('No Frontguard API key') });
    }
    // The key of the person who deployed is not the key of the team.
    await deployed({ ...pinned, FRONTGUARD_SINGLE_TENANT_VERCEL_ID: 'usr_1' });
    expect(runs).toEqual([]);
  });

  it('says that a stored key is damaged, instead of that there is none', async () => {
    const damaged = [{ KV: memoryKv({ 'credentials:team_a': { apiKey: '' } }) }, { FRONTGUARD_INSTALLATION_KEYS: '{oops' }];
    for (const env of damaged) {
      expect((await deployed({ ...pinned, ...env })).body).toEqual({
        triggered: false, reason: 'The stored API key of this installation cannot be read. Save it again.',
      });
    }
    expect(runs).toEqual([]);
  });

  it('takes it from the pin, the map or KV, with an optional team', async () => {
    const personal = { team: null };
    await deployed({ ...pinned, FRONTGUARD_TEAM_ID: 'fg team' });
    await deployed({ FRONTGUARD_INSTALLATION_KEYS: JSON.stringify({ team_a: 'fg_map' }) });
    await deployed({ FRONTGUARD_INSTALLATION_KEYS: JSON.stringify({ usr_1: { apiKey: 'fg_user', teamId: 't2' } }) }, personal);
    await deployed({ KV: memoryKv({ 'credentials:team_a': { apiKey: 'fg_kv', teamId: 't3' } }) });
    expect(runs).toEqual([
      { url: `${API}/v1/run?teamId=fg%20team`, auth: 'Bearer fg_one' },
      { url: `${API}/v1/run`, auth: 'Bearer fg_map' },
      { url: `${API}/v1/run?teamId=t2`, auth: 'Bearer fg_user' },
      { url: `${API}/v1/run?teamId=t3`, auth: 'Bearer fg_kv' },
    ]);
  });
});

it('makes Vercel send the event again when KV does not answer', async () => {
  const KV = { ...memoryKv(), get: async (key: string) => {
    if (key.startsWith('credentials:')) throw new Error('KV down');
    return null;
  } };
  const body = JSON.stringify({ id: 'evt_1', type: 'deployment.succeeded', createdAt: Date.now(), payload: { target: null, team: { id: 'team_a' }, deployment: { id: 'dpl_1', url: 'a.vercel.app' } } });
  const res = await worker.request(
    '/api/webhook',
    { method: 'POST', body, headers: { 'x-vercel-signature': createHmac('sha1', 's').update(body).digest('hex') } },
    { VERCEL_CLIENT_SECRET: 's', FRONTGUARD_API_URL: API, ...pinned, KV },
  );
  expect(res.status).toBe(500);
  expect(runs).toEqual([]);
});

describe('the project a preview is compared with', () => {
  const project = (id: string) => ({ project: { id } });
  it('comes from the credential, for each Vercel project or for all', async () => {
    const FRONTGUARD_INSTALLATION_KEYS = JSON.stringify({
      team_a: { apiKey: 'fg', projectId: 'fp-rest', projects: { prj_shop: 'fp-shop', prj_empty: ' ' } },
    });
    for (const id of ['prj_shop', 'prj_docs', 'prj_empty', 'constructor']) {
      await deployed({ FRONTGUARD_INSTALLATION_KEYS }, project(id));
    }
    await deployed({ ...pinned, FRONTGUARD_PROJECT_ID: 'fp-one' }, project('prj_shop'));
    await deployed(pinned, project('prj_shop'));
    expect(requests.map((r) => r.projectId)).toEqual(['fp-shop', 'fp-rest', 'fp-rest', 'fp-rest', 'fp-one', undefined]);
  });
});

it('starts no run when the project of a credential cannot be read, because it would be compared with something else', async () => {
  for (const damaged of [{ projects: { prj_shop: 7 } }, { projects: { prj_shop: { id: 'fp-shop' } } }, { projects: 'fp-shop' }, { projects: ['fp-shop'] }, { projectId: 7 }]) {
    const FRONTGUARD_INSTALLATION_KEYS = JSON.stringify({ team_a: { apiKey: 'fg', ...damaged } });
    expect((await deployed({ FRONTGUARD_INSTALLATION_KEYS }, { project: { id: 'prj_shop' } })).body, JSON.stringify(damaged)).toEqual({
      triggered: false, reason: 'The stored API key of this installation cannot be read. Save it again.',
    });
  }
  expect(runs).toEqual([]);
});

it('does not test production, where Vercel really puts the target', async () => {
  expect((await deployed(pinned, { target: 'production' })).body).toMatchObject({ triggered: false, reason: 'Skipping production deployment' });
  expect(runs).toEqual([]);
});

describe('deliveries that Vercel repeats', () => {
  it('accepts one that is hours old, once', async () => {
    const env = { ...pinned, KV: memoryKv() };
    const hoursAgo = (hours: number) => Date.now() - hours * 3_600_000;
    expect((await deployed(env, {}, hoursAgo(23))).body.triggered).toBe(true);
    expect((await deployed(env, {}, hoursAgo(23))).body.reason).toMatch(/Duplicate/);
    expect((await deployed(env, {}, hoursAgo(25))).status).toBe(401);
    // Nothing remembers deliveries without KV.
    expect((await deployed(pinned, {}, hoursAgo(1))).status).toBe(401);
  });

  it('uses one key per deployment, so that a repeat does not start another run', async () => {
    answer = () => new Response('', { status: 503 });
    await deployed(pinned);
    await deployed(pinned);
    await deployed(pinned, { deployment: { id: 'dpl_2', url: 'a.vercel.app' } });
    expect(requests.map((r) => r.key)).toEqual(['vercel-dpl_1', 'vercel-dpl_1', 'vercel-dpl_2']);
  });

  it('asks for a repeat only when it can help', async () => {
    answer = () => Response.json({ error: 'Monthly run limit reached' }, { status: 402 });
    expect(await deployed(pinned)).toMatchObject({ status: 200, body: { triggered: false, error: expect.stringContaining('402 Monthly run limit') } });
    answer = () => Response.json({ error: 'Limit reached. To use the Pro plan of Acme, add ?teamId=t1.', reason: 'Limit reached.', teams: [{ id: 't1', name: 'Acme', plan: 'pro' }] }, { status: 402 });
    // The answer goes to Vercel, so the ids of the teams are only in our own log.
    expect((await deployed(pinned)).body.error).toBe(
      'Cloud API run request failed: 402 Limit reached. Ask whoever set up Frontguard here to set the Frontguard team that pays.',
    );
    expect(logged).toHaveBeenLastCalledWith(
      expect.stringContaining('Set teamId next to the API key of this installation to the Frontguard team that pays: t1.'),
    );
    answer = () => new Response('', { status: 503 });
    expect((await deployed(pinned)).status).toBe(502);
    expect(logged).toHaveBeenCalledTimes(3);
  });
});

describe('installation', () => {
  async function install(env: HandlerEnv) {
    const oauth = { VERCEL_CLIENT_ID: 'id', VERCEL_CLIENT_SECRET: 's', VERCEL_INTEGRATION_SLUG: 'fg', VERCEL_REDIRECT_URI: 'https://x.example/api/install', FRONTGUARD_API_URL: API, ...env };
    const start = await worker.request('/api/install', {}, oauth);
    const state = new URL(start.headers.get('location')!).searchParams.get('state');
    const cookie = start.headers.get('set-cookie')!.split(';')[0]!;
    const res = await worker.request(`/api/install?code=c&state=${state}`, { headers: { cookie } }, oauth);
    return (await res.json()) as Record<string, unknown>;
  }

  it('says when the Cloud API refused to register it', async () => {
    answer = () => Response.json({ error: 'Vercel integration is not configured' }, { status: 503 });
    expect(await install(pinned)).toMatchObject({ installed: true, warning: expect.stringContaining('HTTP 503 Vercel integration is not configured') });
    expect(logged).toHaveBeenCalledOnce();
    answer = () => Response.json({ installed: true }, { status: 201 });
    expect(await install(pinned)).not.toHaveProperty('warning');
  });

  it('says when it has no API key, without using the key of another owner', async () => {
    expect(await install({ FRONTGUARD_API_KEY: 'fg_one' })).toMatchObject({ installed: true, warning: expect.stringContaining('No Frontguard API key') });
    expect(runs).toEqual([]);
  });
});

describe('removing an installation', () => {
  const custom = { deployment: { id: 'dpl_1', url: 'preview.acme.example' } };
  const personal = { ...custom, team: null };
  const accounts = [
    { access_token: 't', installation_id: 'icfg_mine', user_id: 'usr_1' },
    { access_token: 't', installation_id: 'icfg_team', user_id: 'usr_1', team_id: 'team_a' },
  ];
  async function setup(order = accounts) {
    const KV = memoryKv();
    const env = { FRONTGUARD_INSTALLATION_KEYS: JSON.stringify({ team_a: 'fg', usr_1: 'fg' }), KV, VERCEL_CLIENT_ID: 'id', VERCEL_INTEGRATION_SLUG: 'fg', VERCEL_REDIRECT_URI: 'https://x.example/api/install' };
    const submit = globalThis.fetch;
    for (const account of order) {
      vi.stubGlobal('fetch', async (url: string, init: RequestInit) =>
        url.includes('api.vercel.com') ? Response.json(account) : submit(url, init));
      const start = await worker.request('/api/install', {}, { VERCEL_CLIENT_SECRET: 's', ...env });
      const state = new URL(start.headers.get('location')!).searchParams.get('state');
      const cookie = start.headers.get('set-cookie')!.split(';')[0]!;
      await worker.request(`/api/install?code=c&state=${state}`, { headers: { cookie } }, { VERCEL_CLIENT_SECRET: 's', ...env });
    }
    let events = 0;
    const send = (type: string, change: Record<string, unknown>) => deployed(env, change, Date.now(), { id: `evt_${++events}`, type });
    return {
      tested: async (change: Record<string, unknown>) => (await send('deployment.succeeded', change)).body.triggered,
      remove: (id: string, change: Record<string, unknown> = {}) => send('integration-configuration.removed', { configuration: { id }, ...change }),
    };
  }

  it.each([['first', accounts], ['last', [...accounts].reverse()]])(
    'of a team leaves the one its installer has for themselves, installed %s',
    async (_when, order) => {
      const { tested, remove } = await setup(order);
      expect([await tested(custom), await tested(personal)]).toEqual([true, true]);
      await remove('icfg_team');
      expect([await tested(personal), await tested(custom)]).toEqual([true, false]);
    },
  );

  it('of oneself leaves the one of the team', async () => {
    const { tested, remove } = await setup();
    await remove('icfg_mine', { team: null });
    expect([await tested(personal), await tested(custom)]).toEqual([false, true]);
  });

  it('that was already replaced leaves the new one', async () => {
    const { tested, remove } = await setup([{ ...accounts[1]!, installation_id: 'icfg_old' }, accounts[1]!]);
    await remove('icfg_old');
    expect(await tested(custom)).toBe(true);
  });
});

it('finishes a removal that KV interrupted when Vercel sends it again', async () => {
  const store: Record<string, string> = { 'integration:icfg_1': '{"teamId":"team_a"}', 'team:team_a': '{"configurationId":"icfg_1"}' };
  let down = true;
  const KV = {
    get: async (key: string) => store[key] ?? null,
    put: async (key: string, value: string) => void (store[key] = value),
    delete: async (key: string) => {
      if (down && key.startsWith('team:')) throw new Error('KV down');
      delete store[key];
    },
  };
  const removed = { id: 'evt_9', type: 'integration-configuration.removed' };
  const event = { configuration: { id: 'icfg_1' }, team: undefined };
  // The answer is a plain 500.
  await expect(deployed({ KV }, event, Date.now(), removed)).rejects.toThrow(/Internal S/);
  down = false;
  expect((await deployed({ KV }, event, Date.now(), removed)).status).toBe(200);
  expect(Object.keys(store)).toEqual(['delivery:evt_9']);
});

it('is deployed as a Worker that serves the URLs of the manifest', () => {
  const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  expect(existsSync(new URL('../vercel.json', import.meta.url))).toBe(false);
  for (const [, url] of read('manifest.yml').matchAll(/https:\/\/(\S+\/api\/\w+)/g)) {
    // A route matches a query only when it ends with a star, and Vercel returns with `?code=`.
    expect(read('wrangler.toml')).toContain(`pattern = "${url}*"`);
  }
});
