/**
 * What ends has ended everywhere: a revoked key, a session that is over, an erased account, a member who left. And what
 * arrives twice counts once: the messages of the queue.
 */
import { afterEach, beforeEach, describe as describeBase, expect, it, vi } from 'vitest';
import { issueApiKey, MAX_KEYS_PER_USER } from '../src/auth/keys.js';
import { createCsrfToken, createSessionCookie, SESSION_MAX_AGE } from '../src/auth/session.js';
import { teamsErasedWith } from '../src/billing/cancel.js';
import type { RunQueueMessage } from '../src/db/factory.js';
import { D1Store } from '../src/db/d1-store.js';
import { InMemoryStore } from '../src/db/store.js';
import { app } from '../src/index.js';
import { consumeRunQueue } from '../src/queue.js';
import { apiRateLimiter } from '../src/rate-limit.js';
import { runScheduledChecks } from '../src/scheduler.js';
import { image, makeMonitor, makeRun, result, sandboxAnswer, SESSION_SECRET, setupApp } from './helpers/d1-app.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const executeInSandbox = vi.hoisted(() => vi.fn());
vi.mock('../src/daytona-runner.js', async (original) => ({ ...(await original<object>()), executeInSandbox }));
const describe = nodeSqliteAvailable ? describeBase : describeBase.skip;

let ctx: Awaited<ReturnType<typeof setupApp>>;
let env: typeof ctx.env;
let queue: RunQueueMessage[];
beforeEach(async () => {
  apiRateLimiter.reset();
  ctx = await setupApp();
  queue = [];
  env = { ...ctx.env, ENVIRONMENT: 'production', RUN_QUEUE: { send: async (message: RunQueueMessage) => void queue.push(message) } } as typeof env;
  for (const method of ['warn', 'error', 'log'] as const) vi.spyOn(console, method).mockImplementation(() => {});
  vi.stubGlobal('fetch', async (url: string) => {
    if (!String(url).includes('/dns-query')) throw new Error(`No request to ${url} was expected`);
    return Response.json({ Status: 0, Answer: String(url).includes('type=28') ? [] : [{ type: 1, data: '93.184.216.34' }] });
  });
  executeInSandbox.mockReset().mockImplementation(async () => sandboxAnswer([result('/', 'new')], [image('/', 'current', 1)]));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const call = (key: string, path: string, method = 'GET', body?: object) =>
  app.request(path, { method, headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }, env);
const newKey = async (user: string) => (await issueApiKey(ctx.store, user, 'ci'))!;
const start = (key: string, team = '?teamId=t') => call(key, `/v1/run${team}`, 'POST', { url: 'https://example.com', projectId: 'p' });

describe('API keys', () => {
  it('stop at the limit, also when many are asked for at the same moment, and one that is revoked makes room', async () => {
    const { apiKey, id } = await newKey('ann');
    const answers = await Promise.all(Array.from({ length: MAX_KEYS_PER_USER + 5 }, () => call(apiKey, '/v1/keys', 'POST')));
    expect(answers.filter(({ status }) => status === 201)).toHaveLength(MAX_KEYS_PER_USER - 1);
    expect(answers.filter(({ status }) => status === 429)).toHaveLength(6);
    const { apiKey: other } = (await answers.find(({ status }) => status === 201)!.json()) as { apiKey: string };
    expect((await call(other, `/v1/keys/${id}`, 'DELETE')).status).toBe(200);
    expect((await call(other, '/v1/keys', 'POST')).status).toBe(201);
  });

  it('do nothing after they were revoked, on every route, and the others go on', async () => {
    const [gone, kept] = [await newKey('ann'), await newKey('ann')];
    expect((await start(gone.apiKey)).status).toBe(202);
    const [{ runId }] = queue as [{ runId: string }];
    expect((await call(gone.apiKey, `/v1/keys/${gone.id}`, 'DELETE')).status).toBe(200);
    for (const [path, method] of [
      ['/v1/run?teamId=t', 'POST'], ['/v1/run/validate', 'POST'], ['/v1/runs', 'GET'], [`/v1/runs/${runId}`, 'GET'], [`/v1/runs/${runId}`, 'DELETE'], [`/v1/reports/${runId}`, 'GET'],
      ['/v1/keys', 'GET'], ['/v1/keys', 'POST'], ['/v1/monitors', 'GET'], ['/v1/teams', 'GET'], ['/v1/usage', 'GET'], ['/v1/billing/usage', 'GET'], ['/v1/account', 'DELETE'], ['/v1/cas/check', 'POST'],
    ]) expect((await call(gone.apiKey, path!, method)).status, `${method} ${path}`).toBe(401);
    expect((await call(kept.apiKey, `/v1/runs/${runId}`)).status).toBe(200);
  });

  it('of somebody who left the team do not reach its runs, and do not use its plan', async () => {
    const { apiKey } = await newKey('bob');
    expect((await start(apiKey)).status).toBe(202);
    const [{ runId }] = queue as [{ runId: string }];
    await ctx.store.removeMember('t', 'bob');
    expect((await call(apiKey, `/v1/runs/${runId}`)).status).toBe(404);
    expect((await call(apiKey, `/v1/runs/${runId}/approve`, 'POST', {})).status).toBeGreaterThanOrEqual(403);
    expect((await start(apiKey)).status).toBeGreaterThanOrEqual(403);
    expect(await ctx.store.listProjectRuns('p')).toHaveLength(1);
  });

  it('of an erased account are gone with it, and nothing makes the account again', async () => {
    const [first, second] = [await newKey('bob'), await newKey('bob')];
    expect((await call(first.apiKey, '/v1/account', 'DELETE')).status).toBe(200);
    for (const { apiKey } of [first, second]) {
      expect((await call(apiKey, '/v1/keys')).status).toBe(401);
      expect((await start(apiKey, '')).status).toBe(401);
    }
    expect(await ctx.store.getUser('bob')).toBeFalsy();
  });
});

describe('a session', () => {
  const inBrowser = async (cookie: string, path: string, form?: Record<string, string>) => {
    const token = await createCsrfToken(cookie, SESSION_SECRET);
    const headers = { Cookie: `fg_session=${cookie}`, Accept: 'text/html' };
    return app.request(path, form ? { method: 'POST', headers, body: new URLSearchParams({ ...form, _csrf: token }) } : { headers }, env);
  };
  const askedToSignIn = async (res: Response) => {
    if (res.status === 302) return expect(res.headers.get('location')).toMatch(/^\/(auth\/github|dashboard)/);
    expect([200, 401, 403]).toContain(res.status);
    expect(await res.text()).toMatch(/sign in/i);
  };
  const PATHS = ['/dashboard', '/dashboard/settings/keys', '/dashboard/settings/masks', '/dashboard/runs/r', '/dashboard/runs/r/report', '/dashboard/monitors/m'];

  beforeEach(async () => {
    await ctx.store.createMonitor(makeMonitor({ projectId: 'p' }));
    await ctx.store.createRun(makeRun('r', { projectId: 'p', status: 'completed', results: [result('/', 'new')] }), 'ann');
  });

  it('that is over shows nothing and changes nothing, although its form is still open', async () => {
    const old = await createSessionCookie('ann', SESSION_SECRET, SESSION_MAX_AGE, new Date(Date.now() - (SESSION_MAX_AGE + 1) * 1000));
    for (const path of PATHS) await askedToSignIn(await inBrowser(old, path));
    for (const [path, form] of [['/dashboard/monitors/m/delete', {}], ['/dashboard/settings/keys', { name: 'x' }], ['/dashboard/runs/r/approve', {}]] as const) await askedToSignIn(await inBrowser(old, path, form));
    expect(await ctx.store.getMonitor('m')).toBeTruthy();
    expect(await ctx.store.listApiKeys('ann')).toEqual([]);
    expect((await ctx.store.getRun('r'))!.baselinesApproved).toBeFalsy();
  });

  it('that ends in its last second has the whole time that was promised', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 4, 1) });
    const cookie = await createSessionCookie('ann', SESSION_SECRET);
    vi.setSystemTime(Date.now() + SESSION_MAX_AGE * 1000 - 1);
    expect(await (await inBrowser(cookie, '/dashboard')).text()).toContain('Home');
    vi.setSystemTime(Date.now() + 1);
    await askedToSignIn(await inBrowser(cookie, '/dashboard'));
  });

  it('of an erased account shows nothing and does not make the account again', async () => {
    const cookie = await createSessionCookie('bob', SESSION_SECRET);
    expect((await inBrowser(cookie, '/dashboard')).status).toBe(200);
    expect(await ctx.store.eraseAccount('bob')).toMatchObject({ erased: true });
    for (const path of PATHS) await askedToSignIn(await inBrowser(cookie, path));
    await askedToSignIn(await inBrowser(cookie, '/dashboard/settings/keys', { name: 'x' }));
    expect(await ctx.store.getUser('bob')).toBeFalsy();
    expect(await ctx.store.listApiKeys('bob')).toEqual([]);
  });

  it('of somebody who left the team does not reach the project any more', async () => {
    const cookie = await createSessionCookie('bob', SESSION_SECRET);
    expect((await inBrowser(cookie, '/dashboard/runs/r')).status).toBe(200);
    await ctx.store.removeMember('t', 'bob');
    for (const path of ['/dashboard/runs/r', '/dashboard/runs/r/report', '/dashboard/monitors/m']) expect((await inBrowser(cookie, path)).status, path).toBe(404);
  });
});

describe('two owners who erase their accounts at the same moment', () => {
  // The second is the only member then, so that the team and its subscription go with that account.
  it.each(['sqlite', 'memory'] as const)('never leave a team behind that nobody is in, whoever is faster (%s)', async (kind) => {
    for (let lead = 0; lead < 40; lead++) {
      const store = kind === 'sqlite' ? (await setupApp()).store : new InMemoryStore();
      if (kind === 'memory') {
        for (const id of ['ann', 'bob']) await store.createUser({ id, plan: 'business', createdAt: '2026-01-01T00:00:00Z' });
        await store.createTeam({ id: 't', name: 'Acme', plan: 'business', createdAt: '2026-01-01T00:00:00Z' }, 'ann');
        await store.createProject({ id: 'p', teamId: 't', name: 'shop', createdAt: '2026-01-01T00:00:00Z' });
        await store.addMember({ teamId: 't', userId: 'bob', role: 'member', createdAt: '2026-01-01T00:00:00Z' });
      }
      await store.updateMemberRole('t', 'bob', 'owner');
      for (const id of ['ann', 'bob']) await store.createRun(makeRun(`of-${id}`, { projectId: 'p', status: 'completed' }), id);
      const ended: string[] = [];
      const erase = async (user: string, wait: number) => {
        for (let i = 0; i < wait; i++) await Promise.resolve();
        return store.eraseAccount(user, undefined, async () => void ended.push(...(await teamsErasedWith(store, user)).map(({ id }) => id)));
      };
      const results = await Promise.all([erase('ann', 0), erase('bob', lead * 3)]);
      expect(results.map(({ erased }) => erased), `${lead}`).toEqual([true, true]);
      expect(await store.getTeam('t'), `${lead}`).toBeFalsy();
      expect(new Set(ended), `${lead}`).toEqual(new Set(['t']));
      for (const id of ['ann', 'bob']) expect(await store.getRun(`of-${id}`), `${lead}`).toBeFalsy();
    }
  });

  it('ends the subscription of the team once', async () => {
    await ctx.store.updateMemberRole('t', 'bob', 'owner');
    await ctx.store.updateTeam('t', { stripeSubscriptionId: 'sub_1' });
    const cancelled: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (init?.method === 'DELETE') cancelled.push(new URL(url).pathname);
      if (url.endsWith('/sub_1')) return Response.json({ id: 'sub_1', status: cancelled.length ? 'canceled' : 'active' });
      return Response.json({ data: [], has_more: false });
    });
    Object.assign(env, { STRIPE_SECRET_KEY: 'not-a-key' });
    const keys = [await newKey('ann'), await newKey('bob')];
    const answers = await Promise.all(keys.map(({ apiKey }) => call(apiKey, '/v1/account', 'DELETE')));
    expect(await Promise.all(answers.map((res) => res.json()))).toMatchObject([{ erased: true }, { erased: true }]);
    expect(cancelled).toEqual(['/v1/subscriptions/sub_1']);
    expect(await ctx.store.getTeam('t')).toBeFalsy();
  });
});

describe('a message of the queue that arrives again', () => {
  const deliver = async (bodies: RunQueueMessage[]) => {
    const said: string[] = [];
    await consumeRunQueue({ messages: bodies.map((body) => ({ body, ack: () => void said.push('ack'), retry: () => void said.push('retry') })) }, env);
    return said;
  };

  it('does not run or count a run again, one after the other or at the same moment', async () => {
    const { apiKey } = await newKey('ann');
    await start(apiKey);
    const [message] = queue as [{ runId: string }];
    await Promise.all([deliver([message]), deliver([message])]);
    const before = JSON.stringify([await ctx.store.getRun(message.runId), await ctx.store.listScreenshots(message.runId), ctx.raw.prepare('SELECT * FROM usage').all(), ctx.raw.prepare('SELECT * FROM team_usage').all()]);
    expect(await deliver([message, message])).toEqual(['ack', 'ack']);
    expect(JSON.stringify([await ctx.store.getRun(message.runId), await ctx.store.listScreenshots(message.runId), ctx.raw.prepare('SELECT * FROM usage').all(), ctx.raw.prepare('SELECT * FROM team_usage').all()])).toBe(before);
    expect(executeInSandbox).toHaveBeenCalledTimes(1);
  });

  it('does not check a monitor again, not even after the next check was claimed', async () => {
    await ctx.store.createMonitor(makeMonitor());
    vi.useFakeTimers({ toFake: ['Date'] });
    const tick = async (hour: number) => {
      vi.setSystemTime(Date.UTC(2026, 4, 1, hour));
      await runScheduledChecks(env, new Date());
      return queue.at(-1)!;
    };
    const first = await tick(1);
    await Promise.all([deliver([first]), deliver([first])]);
    expect(await ctx.store.listMonitorRuns('m')).toHaveLength(1);
    const second = await tick(3);
    expect(await deliver([first])).toEqual(['ack']);
    expect(await ctx.store.listMonitorRuns('m')).toHaveLength(1);
    await deliver([second, second]);
    expect(await ctx.store.listMonitorRuns('m')).toHaveLength(2);
  });

  it('is taken off the queue when its run or monitor is gone', async () => {
    await start((await newKey('ann')).apiKey);
    const [message] = queue as [{ runId: string }];
    await ctx.store.deleteRun(message.runId, 'ann');
    expect(await deliver([message, { monitorId: 'gone', leasedUntil: '2026-05-01T00:00:00Z', at: '2026-05-01T00:00:00Z' }])).toEqual(['ack', 'ack']);
    expect(executeInSandbox).not.toHaveBeenCalled();
  });
});

describe('a refused run', () => {
  it.each([
    ['its settings', 'ann', '?teamId=t', { threshold: 5 }, 400, 'settings', /threshold/],
    ['its address', 'ann', '?teamId=t', { url: 'http://127.0.0.1' }, 400, 'address', /./],
    ['the account, with several paid teams', 'ann', '', { projectId: undefined }, 400, 'account', /not set which team pays\.$/],
    ['the account, for a team without the caller', 'eve', '?teamId=t', { projectId: undefined }, 403, 'account', /no access to the team/],
    ['the account, for a project of such a team', 'eve', '', {}, 403, 'account', /the team of this project/],
    ['the account, for a project of another team than the one that pays', 'ann', '?teamId=second-id', {}, 400, 'account', /^The project belongs to another team/],
  ])('says that it is about %s', async (_what, user, query, body, status, about, reason) => {
    await ctx.store.createTeam({ id: 'second-id', name: 'Second', plan: 'business', createdAt: 'x' }, 'ann');
    const { apiKey } = await newKey(user);
    const asked = { url: 'https://example.com', projectId: 'p', ...body };
    const run = await call(apiKey, `/v1/run${query}`, 'POST', asked);
    expect(run.status).toBe(status);
    expect(await run.json()).toMatchObject({ about });
    const said = (await (await call(apiKey, `/v1/run/validate${query}`, 'POST', asked)).json()) as Record<string, string>;
    expect(said).toMatchObject({ valid: false, status, about });
    expect(said.reason ?? said.error).toMatch(reason);
    expect(said.reason ?? '').not.toMatch(/Acme|Second|second-id|teamId/);
    // Whoever wrote the settings can change that one, whatever the account may do.
    expect(said.setting).toBe(/of this project|^The project /.test(said.reason ?? '') ? 'projectId' : undefined);
  });
});

describe('an open PagerDuty incident', () => {
  it('is closed when its monitor goes with the account of its owner, and stays with one that goes to the team', async () => {
    await ctx.store.updateMemberRole('t', 'bob', 'owner');
    await ctx.store.createMonitor(makeMonitor({ id: 'private', alerts: { pagerduty: 'key' } }));
    await ctx.store.createMonitor(makeMonitor({ id: 'shared', projectId: 'p', alerts: { pagerduty: 'key' } }));
    for (const id of ['private', 'shared']) {
      await ctx.store.setAlertState({ monitorId: id, told: { channels: {}, incidents: [{ routingKey: 'old-key', key: id }] } });
    }
    const events: unknown[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      expect(url).toBe('https://events.pagerduty.com/v2/enqueue');
      events.push(JSON.parse(String(init.body)));
      return Response.json({});
    });
    const { apiKey } = await newKey('ann');
    expect((await call(apiKey, '/v1/account', 'DELETE')).status).toBe(200);
    expect(events).toEqual([{ routing_key: 'old-key', event_action: 'resolve', dedup_key: 'private' }]);
  });

  // R-1351
  it('is closed too when a check opens it while the images of the account are deleted', async () => {
    await ctx.store.updateMemberRole('t', 'bob', 'owner');
    await ctx.store.createMonitor(makeMonitor({ id: 'private', alerts: { pagerduty: 'key' } }));
    const erase = D1Store.prototype.eraseAccount;
    const spy = vi.spyOn(D1Store.prototype, 'eraseAccount').mockImplementation(async (id, blobs, end) => erase.call(ctx.store, id, blobs, async () => {
      await ctx.store.setAlertState({ monitorId: 'private', told: { channels: {}, incidents: [{ routingKey: 'key', key: 'late' }] } });
      return end?.();
    }));
    const events: unknown[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      events.push(JSON.parse(String(init.body)));
      return Response.json({});
    });
    const { apiKey } = await newKey('ann');
    expect((await call(apiKey, '/v1/account', 'DELETE')).status).toBe(200);
    expect(events).toEqual([{ routing_key: 'key', event_action: 'resolve', dedup_key: 'late' }]);
    spy.mockRestore();
  });

  it('is known to be gone by who saves it, in both stores', async () => {
    for (const store of [ctx.store, new InMemoryStore()]) {
      await store.createMonitor(makeMonitor({ id: 'there' }));
      await store.setAlertState({ monitorId: 'there', told: { channels: {}, incidents: [] } });
      expect(await store.saveTold({ monitorId: 'there', told: { channels: {}, incidents: [] } })).toBe(true);
      expect(await store.saveTold({ monitorId: 'gone', told: { channels: {}, incidents: [] } })).toBe(false);
    }
  });
});
