/** Who used what of a team's pool, who hears when it runs low, and runs that were cut off. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getPlan } from '../src/billing/plans.js';
import { hashKey } from '../src/auth/keys.js';
import { evaluateSpendCap } from '../src/billing/spend-cap.js';
import { D1Store } from '../src/db/d1-store.js';
import { getMemoryStore, resetMemoryStore } from '../src/db/factory.js';
import { migrate } from '../src/db/migrate.js';
import { currentMonth, InMemoryStore, type Store } from '../src/db/store.js';
import { failStaleRuns } from '../src/run-pipeline.js';
import { runMonitor } from '../src/scheduler.js';
import { app } from '../src/index.js';
import { makeMonitor, makeRun, setupApp } from './helpers/d1-app.js';
import { createNodeSqliteD1, nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const month = currentMonth();
const at = '2026-01-01T00:00:00Z';
const stores: Array<[string, () => Promise<Store>]> = [
  ['memory', async () => new InMemoryStore()],
  ...(nodeSqliteAvailable
    ? [['D1', async () => {
        const { db } = createNodeSqliteD1();
        await migrate(db);
        return new D1Store(db);
      }] as [string, () => Promise<Store>]]
    : []),
];

afterEach(() => vi.restoreAllMocks());

describe.each(stores)('%s store', (_kind, create) => {
  async function proTeam(emails: Record<string, string | undefined>) {
    const store = await create();
    for (const [id, email] of Object.entries(emails)) await store.createUser({ id, email, plan: 'pro', createdAt: at });
    await store.createTeam({ id: 't', name: 'Acme', plan: 'pro', createdAt: at }, 'owner');
    await store.addMember({ teamId: 't', userId: 'member', role: 'member', createdAt: at });
    return store;
  }

  it("shows each member's share of a paid team's pool", async () => {
    const store = await proTeam({ owner: undefined, member: undefined });
    await store.incrementUsage('member', month, 9, 90); // personal runs are not the team's
    await store.addTeamMemberUsage('t', 'member', month, 1, 4);
    await store.addTeamMemberUsage('t', 'member', month, 1, 6);
    await store.addTeamMemberUsage('t', 'member', month, -1, -4);
    await store.addTeamMemberUsage('t', 'owner', month, -1, -4);
    const share = async () =>
      Object.fromEntries((await store.getTeamUsage('t', month)).perMember.map((m) => [m.userId, [m.runsCount, m.screenshotsCount]]));
    expect(await share()).toEqual({ owner: [0, 0], member: [1, 6] });
    // A free team has no pool.
    await store.applyStripeEvent('t', { type: 'x', plan: 'free', cancel: true });
    expect(await share()).toEqual({ owner: [0, 0], member: [9, 90] });
  });

  it('lists the teams of a user from the oldest to the newest', async () => {
    const store = await proTeam({ owner: undefined, member: undefined });
    const add = (id: string, createdAt: string) => store.createTeam({ id, name: id, plan: 'pro', createdAt }, 'member');
    await add('newer', '2026-03-01T00:00:00Z');
    await add('b', '2026-02-01T00:00:00Z');
    await add('a', '2026-02-01T00:00:00Z');
    expect((await store.listTeamsForUser('member')).map((team) => team.id)).toEqual(['t', 'a', 'b', 'newer']);
  });

  it('warns the owners of a team once per level, whoever submits', async () => {
    const store = await proTeam({ owner: 'owner@acme.example', member: 'member@acme.example' });
    const sent: string[][] = [];
    const mail = (async (_url: string, init: RequestInit) => {
      sent.push((JSON.parse(String(init.body)) as { to: string[] }).to);
      return new Response('{}');
    }) as unknown as typeof fetch;
    const submit = async (id: string) =>
      (await evaluateSpendCap({ RESEND_API_KEY: 'k' }, store, (await store.getUser(id))!, getPlan('pro'), month, new Date(), mail, 't')).reason;
    await store.incrementTeamUsage('t', month, 400, 0);
    expect([await submit('member'), await submit('owner'), await submit('member')]).toEqual(['sent', 'unchanged', 'unchanged']);
    await store.incrementTeamUsage('t', month, 80, 0);
    expect([await submit('owner'), await submit('member')]).toEqual(['sent', 'unchanged']);
    expect(sent).toEqual([['owner@acme.example'], ['owner@acme.example']]);
  });

  it('writes to the submitter when no owner has an address, and waits when nobody has one', async () => {
    const store = await proTeam({ owner: undefined, member: undefined });
    await store.incrementTeamUsage('t', month, 400, 0);
    const mail = vi.fn(async () => new Response('{}'));
    const submit = (email?: string) =>
      evaluateSpendCap({ RESEND_API_KEY: 'k' }, store, { id: 'member', email, plan: 'pro', createdAt: at }, getPlan('pro'), month, new Date(), mail as never, 't');
    expect((await submit()).reason).toBe('no-email');
    expect((await submit('member@acme.example')).reason).toBe('sent');
    expect(mail).toHaveBeenCalledTimes(1);
  });
});

describe('GET /v1/usage', () => {
  beforeEach(() => resetMemoryStore());
  const get = async (path: string) => {
    const res = await app.request(path, { headers: { Authorization: 'Bearer usage-key' } });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  it('shows the pool that runs of the key count against', async () => {
    const store = getMemoryStore();
    expect((await get('/v1/usage')).body).toMatchObject({ plan: 'free', runs: 0 });
    const [userId] = [...(store as unknown as { users: Map<string, unknown> }).users.keys()];
    await store.createTeam({ id: 't', name: 'Acme', plan: 'pro', createdAt: at }, userId!);
    await store.updateUserPlan(userId!, 'pro');
    await store.incrementTeamUsage('t', month, 7, 21);
    const pool = { plan: 'pro', teamId: 't', runs: 7, screenshots: 21, limits: { runs: 500 } };
    expect((await get('/v1/usage')).body).toMatchObject(pool);
    expect((await get('/v1/usage?teamId=t')).body).toMatchObject(pool);
    expect((await get('/v1/usage?teamId=other')).status).toBe(403);
  });
});

describe.runIf(nodeSqliteAvailable)('what is shown as used after an upgrade', () => {
  it('is the pool of the paid team, not the runs its owner made before', async () => {
    const { store, env, visit } = await setupApp();
    await store.updateTeam('t', { plan: 'pro' });
    await store.updateUserPlan('ann', 'pro');
    await store.incrementUsage('ann', month, 50, 200);
    await store.incrementTeamUsage('t', month, 3, 9);
    await store.createApiKey({ keyHash: await hashKey('fg_ann'), userId: 'ann', name: 'k', createdAt: at });
    const production = { ...env, ENVIRONMENT: 'production' };
    const billing = async (query = '') =>
      (await app.request(`/v1/billing/usage${query}`, { headers: { Authorization: 'Bearer fg_ann' } }, production)).json();
    const pool = { plan: 'pro', usage: { runs: 3, screenshots: 9 } };
    expect(await billing()).toMatchObject(pool);
    expect(await billing('?teamId=t')).toMatchObject(pool);
    expect(await (await visit('ann', '/dashboard')).text()).toContain('<strong>3 of 500</strong> runs, Pro');

    // The members of a free team each have their own.
    await store.updateTeam('t', { plan: 'free' });
    await store.updateUserPlan('ann', 'free');
    const own = { plan: 'free', usage: { runs: 50, screenshots: 200 } };
    expect(await billing()).toMatchObject(own);
    expect(await billing('?teamId=t')).toMatchObject(own);
  });
});

describe.runIf(nodeSqliteAvailable)('a member of a paid team who has the Free plan', () => {
  async function member() {
    const app_ = await setupApp();
    const { store, env } = app_;
    await store.updateUserPlan('bob', 'free');
    await store.incrementUsage('bob', month, 50, 60);
    await store.incrementTeamUsage('t', month, 3, 9);
    await store.createApiKey({ keyHash: await hashKey('fg_bob'), userId: 'bob', name: 'k', createdAt: at });
    const api = async (path: string, body?: unknown, method = 'POST') => {
      const headers = { Authorization: 'Bearer fg_bob', 'Content-Type': 'application/json' };
      const init = body === undefined ? { headers } : { method, headers, body: body instanceof Uint8Array ? body : JSON.stringify(body) };
      const res = await app.request(path, init as RequestInit, { ...env, ENVIRONMENT: 'production', RUN_QUEUE: { send: async () => {} } } as never);
      return { status: res.status, body: (await res.json()) as { error: string; plan: string; teams?: unknown } };
    };
    return { ...app_, api };
  }
  const run = { url: 'https://93.184.215.14' };
  const teams = [{ id: 't', name: 'Acme', plan: 'business' }];

  it('sees the runs that count for them, everywhere', async () => {
    const { api, visit } = await member();
    expect((await api('/v1/usage')).body).toMatchObject({ plan: 'free', runs: 50 });
    expect((await api('/v1/billing/usage')).body).toMatchObject({ plan: 'free', usage: { runs: 50, screenshots: 60 } });
    expect(await (await visit('bob', '/dashboard')).text()).toContain('<strong>50 of 50</strong> runs, Free');
  });

  it('is told how to use the plan of the team when a run is refused, and then can', async () => {
    const { api } = await member();
    expect(await api('/v1/run', run)).toMatchObject({
      status: 402,
      body: {
        error:
          'Monthly run limit reached (50 on the Free plan). To use the Business plan of Acme, add ?teamId=t or the projectId of one of its projects.',
        reason: 'Monthly run limit reached (50 on the Free plan).',
        teams,
      },
    });
    expect((await api('/v1/run', { ...run, ai: { provider: 'openai' } })).body).toMatchObject({ error: expect.stringContaining('?teamId=t'), teams });
    expect((await api('/v1/run?teamId=t', run)).status).toBe(202);
    expect((await api('/v1/run', { ...run, projectId: 'p' })).status).toBe(202);
  });

  it('is told so for every limit', async () => {
    const { api, store } = await member();
    await store.incrementUsage('bob', month, -10, 440);
    expect((await api('/v1/run', run)).body).toMatchObject({ error: expect.stringMatching(/screenshot limit.*\?teamId=t/), teams });
    expect((await api(`/v1/cas/blobs/${'a'.repeat(64)}`, new Uint8Array(1), 'PUT')).body).toMatchObject({
      error: 'Monthly screenshot limit reached (500 on the Free plan). To use the Business plan of Acme, add ?teamId=t.', teams,
    });
    await store.addSandboxMinutes('bob', month, 30);
    expect((await api('/v1/run', run)).body).toMatchObject({ error: expect.stringMatching(/sandbox compute limit.*\?teamId=t/), teams });
  });

  it('has what they upload counted in their share of the pool', async () => {
    const { api, store } = await member();
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const hash = await crypto.subtle.digest('SHA-256', png);
    const hex = [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
    for (let i = 0; i < 2; i++) expect((await api(`/v1/cas/blobs/${hex}?teamId=t`, png, 'PUT')).status).toBe(201);
    const { screenshotsCount, perMember } = await store.getTeamUsage('t', month);
    expect(screenshotsCount).toBe(10);
    expect(perMember.find((m) => m.userId === 'bob')).toMatchObject({ screenshotsCount: 1 });
  });

  it('is not told about a team they may only look at, or a free one', async () => {
    const { api, store } = await member();
    await store.updateMemberRole('t', 'bob', 'viewer');
    const alone = { error: 'Monthly run limit reached (50 on the Free plan).' };
    expect((await api('/v1/run', run)).body).toMatchObject(alone);
    await store.updateMemberRole('t', 'bob', 'member');
    await store.updateTeam('t', { plan: 'free' });
    expect((await api('/v1/run', run)).body).toMatchObject(alone);
    expect((await api('/v1/run?teamId=t', run)).body).toMatchObject(alone);
  });

  it('is told who can add a monitor', async () => {
    const { api, visit } = await member();
    const message = 'Production monitoring is not available on the Free plan. A monitor uses the plan of the person who adds it, so ask an owner of Acme to add it.';
    expect(await api('/v1/monitors', { name: 'x', ...run })).toMatchObject({ status: 402, body: { error: message } });
    expect(await (await visit('bob', '/dashboard')).text()).toContain(message);
  });

  it('is told which teams there are when several could pay', async () => {
    const { api, store } = await member();
    await store.updateUserPlan('bob', 'business');
    await store.createTeam({ id: 'u', name: 'Beta', plan: 'pro', createdAt: at }, 'bob');
    expect(await api('/v1/run', run)).toMatchObject({
      status: 400,
      body: { error: expect.stringMatching(/team scope.*Acme \(\?teamId=t\), Beta \(\?teamId=u\)/), teams: [...teams, { id: 'u', name: 'Beta', plan: 'pro' }] },
    });
  });
});

describe.runIf(nodeSqliteAvailable)('on the real database', () => {
  it('counts a run for the member who submitted it, and gives it back when it is cut off', async () => {
    const { store, env, raw } = await setupApp();
    const job = { teamId: 't', month, screenshots: 3, aiCalls: 0, allowAi: true };
    await store.incrementTeamUsage('t', month, 1, 3);
    await store.addTeamMemberUsage('t', 'bob', month, 1, 3);
    await store.createRun(makeRun('r'), 'bob', job);
    expect(await failStaleRuns(env)).toBe(1);
    expect(raw.prepare('SELECT runs_count, screenshots_count FROM team_member_usage').get()).toEqual({ runs_count: 0, screenshots_count: 0 });
    expect(await store.getTeamUsage('t', month)).toMatchObject({ runsCount: 0, screenshotsCount: 0 });
  });

  it('cleans up the other cut off runs when the team of one was deleted, or one fails', async () => {
    const { store, env, raw } = await setupApp();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const job = { month, screenshots: 1, aiCalls: 0, allowAi: true };
    await store.incrementUsage('ann', month, 1, 1);
    await store.createRun(makeRun('a', { createdAt: '2026-05-01T00:00:00.000Z' }), 'ann', { ...job, teamId: 'gone' });
    await store.createRun(makeRun('b', { createdAt: '2026-05-02T00:00:00.000Z' }), 'ann', job);
    expect(await failStaleRuns(env)).toBe(2);
    expect(log).not.toHaveBeenCalled();
    expect((await store.getUsage('ann', month)).runsCount).toBe(0);

    await store.createRun(makeRun('c', { createdAt: '2026-05-01T00:00:00.000Z' }), 'ann', job);
    await store.createRun(makeRun('d', { createdAt: '2026-05-02T00:00:00.000Z' }), 'ann', job);
    await store.incrementUsage('ann', month, 2, 2);
    raw.exec(`CREATE TRIGGER broken BEFORE UPDATE ON runs WHEN OLD.id = 'c' BEGIN SELECT RAISE(ABORT, 'D1 down'); END`);
    expect(await failStaleRuns(env)).toBe(1);
    // Not failed and not refunded, so that the next tick does both.
    expect([(await store.getRun('c'))!.status, (await store.getUsage('ann', month)).runsCount]).toEqual(['queued', 1]);
    raw.exec('DROP TRIGGER broken');
    expect(await failStaleRuns(env)).toBe(1);
    expect(await failStaleRuns(env)).toBe(0);
    expect(await store.getUsage('ann', month)).toMatchObject({ runsCount: 0, screenshotsCount: 0 });
    expect((await store.listBackgroundFailures()).map((f) => f.sourceId).sort()).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe.runIf(nodeSqliteAvailable)('somebody with a paid team of their own who works for a client', () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  async function contractor(own: string[] = ['studio']) {
    const app_ = await setupApp();
    const { store, env } = app_;
    for (const id of own) await store.createTeam({ id, name: id, plan: 'business', createdAt: at }, 'bob');
    await store.createApiKey({ keyHash: await hashKey('fg_bob'), userId: 'bob', name: 'k', createdAt: at });
    const api = async (path: string, body?: Uint8Array | object) => {
      const headers = { Authorization: 'Bearer fg_bob' };
      const init = !body ? { headers } : body instanceof Uint8Array ? { method: 'PUT', headers, body } : { method: 'POST', headers, body: JSON.stringify(body) };
      const res = await app.request(path, init as RequestInit, { ...env, ENVIRONMENT: 'production', RUN_QUEUE: { send: async () => {} } } as never);
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };
    const check = async () => {
      await store.createMonitor(makeMonitor({ id: 'private', userId: 'bob' }));
      return (await runMonitor({ ...env, DAYTONA_API_KEY: undefined } as never, store, (await store.getMonitor('private'))!, new Date())).run;
    };
    const runsOf = async (id: string) => (await store.getTeamUsage(id, month)).runsCount;
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', png));
    const blob = `/v1/cas/blobs/${[...digest].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
    return { ...app_, api, check, runsOf, blob };
  }

  it('has a monitor of their own counted on their team, and never on the client', async () => {
    const { store, api, check, runsOf } = await contractor();
    await store.addTeamSandboxMinutes('t', month, 1_000_000);
    expect((await check()).error ?? '').not.toContain('used up');
    expect([await runsOf('t'), await runsOf('studio')]).toEqual([0, 1]);
    expect((await api('/v1/usage')).body).toMatchObject({ runs: 1, teamId: 'studio' });
  });

  it('has it counted on their best plan, then on their oldest team', async () => {
    const { store, check, runsOf } = await contractor(['b-team', 'a-team', 'cheap']);
    await store.updateTeam('cheap', { plan: 'pro' });
    await check();
    expect(await Promise.all(['t', 'b-team', 'a-team', 'cheap'].map(runsOf))).toEqual([0, 0, 1, 0]);
  });

  it('has it counted on themselves when they own no paid team, while runs use the only one they are in', async () => {
    const { store, api, check, runsOf } = await contractor([]);
    await check();
    expect([await runsOf('t'), (await store.getUsage('bob', month)).runsCount]).toEqual([0, 1]);
    expect((await api('/v1/run', { url: 'https://93.184.215.14' })).status).toBe(202);
    expect(await runsOf('t')).toBe(1);
    expect((await api('/v1/usage')).body).toMatchObject({ runs: 1, teamId: 't' });
  });

  it('is asked which team pays for an upload, as for a run', async () => {
    const { store, api, blob } = await contractor();
    const answer = { status: 400, body: { reason: expect.not.stringContaining('teamId'), teams: [{ id: 'studio' }, { id: 't' }] } };
    expect(await api(blob, png)).toMatchObject(answer);
    expect(await api('/v1/run', { url: 'https://93.184.215.14' })).toMatchObject(answer);
    expect((await store.getUsage('bob', month)).screenshotsCount).toBe(0);
    expect((await api(`${blob}?teamId=studio`, png)).status).toBe(201);
  });

  it('cannot get a second quota by leaving out the team of an upload', async () => {
    const { store, api, blob } = await contractor([]);
    await store.updateTeam('t', { plan: 'pro' });
    await store.incrementTeamUsage('t', month, 0, 34_999);
    expect((await api(blob, png)).status).toBe(201);
    expect((await store.getTeamUsage('t', month)).screenshotsCount).toBe(35_000);
    const other = `/v1/cas/blobs/${'a'.repeat(64)}`;
    expect(await api(other, png)).toMatchObject({ status: 402, body: { error: 'Monthly screenshot limit reached (35000 on the Pro plan).' } });
    // Reading needs no team, and finds what was stored without one.
    expect((await api('/v1/cas/check', { hashes: [blob.split('/').at(-1)] })).body).toMatchObject({ deduplicatedCount: 1 });
  });
});
