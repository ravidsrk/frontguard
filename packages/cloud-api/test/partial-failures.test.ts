/** What is left when the second of two steps fails: no quota is lost, and no run is forgotten. */
import { afterEach, beforeEach, describe as describeBase, expect, it, vi } from 'vitest';
import { hashKey } from '../src/auth/keys.js';
import { createCsrfToken, createSessionCookie, CSRF_FIELD } from '../src/auth/session.js';
import { D1Store } from '../src/db/d1-store.js';
import { currentMonth } from '../src/db/store.js';
import { deleteHiddenRuns } from '../src/deletions.js';
import { app } from '../src/index.js';
import { evaluateSpendCap } from '../src/billing/spend-cap.js';
import { getPlan } from '../src/billing/plans.js';
import { runMonitor } from '../src/scheduler.js';
import { image, makeMonitor, makeRun, result, sandboxAnswer, SESSION_SECRET, setupApp } from './helpers/d1-app.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const executeInSandbox = vi.hoisted(() => vi.fn());
vi.mock('../src/daytona-runner.js', async (original) => ({ ...(await original<object>()), executeInSandbox }));

const describe = nodeSqliteAvailable ? describeBase : describeBase.skip;
const month = currentMonth();
const url = 'https://93.184.215.14';
let ctx: Awaited<ReturnType<typeof setupApp>>;
let queued: unknown[];
beforeEach(async () => {
  ctx = await setupApp();
  queued = [];
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await ctx.store.updateTeam('t', { plan: 'pro' });
  for (const id of ['ann', 'eve']) {
    await ctx.store.createApiKey({ keyHash: await hashKey(`fg_${id}`), userId: id, name: 'k', createdAt: '2026-01-01T00:00:00Z' });
  }
  await ctx.store.updateUserPlan('eve', 'free');
});
afterEach(() => void vi.restoreAllMocks());

async function api(user: string, path: string, body: unknown, method = 'POST') {
  const res = await app.request(
    path,
    {
      method,
      headers: { Authorization: `Bearer fg_${user}`, 'Content-Type': 'application/json' },
      body: (body instanceof Uint8Array ? body : JSON.stringify(body)) as BodyInit,
    },
    { ...ctx.env, ENVIRONMENT: 'production', RUN_QUEUE: { send: async (m: unknown) => void queued.push(m) } } as never,
  );
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}
const failOnce = (method: 'tryReserveScreenshots' | 'tryReserveTeamScreenshots' | 'addTeamMemberUsage' | 'recordActivity' | 'createRun') =>
  vi.spyOn(D1Store.prototype, method).mockRejectedValueOnce(new Error('D1 down'));
const used = async (user: string) => {
  const { runsCount, screenshotsCount } = user === 'ann' ? await ctx.store.getTeamUsage('t', month) : await ctx.store.getUsage(user, month);
  return [runsCount, screenshotsCount];
};

describe('a run that could not be created', () => {
  it.each([
    ['ann', 'tryReserveTeamScreenshots'],
    ['ann', 'addTeamMemberUsage'],
    ['ann', 'createRun'],
    ['eve', 'tryReserveScreenshots'],
  ] as const)('does not count for %s when %s fails', async (user, method) => {
    failOnce(method);
    expect((await api(user, '/v1/run', { url })).status).toBe(500);
    expect(await used(user)).toEqual([0, 0]);
    expect((await api(user, '/v1/run', { url })).status).toBe(202);
    expect((await used(user))[0]).toBe(1);
  });

  it('leaves the share of its member as it was when it is refused or fails', async () => {
    const share = async () => (await ctx.store.getTeamUsage('t', month)).perMember.find((m) => m.userId === 'ann');
    expect((await api('ann', '/v1/run', { url })).status).toBe(202);
    const before = await share();
    expect(before).toMatchObject({ runsCount: 1 });
    failOnce('addTeamMemberUsage');
    expect((await api('ann', '/v1/run', { url })).status).toBe(500);
    await ctx.store.incrementTeamUsage('t', month, 0, 34_999);
    expect((await api('ann', '/v1/run', { url })).status).toBe(402);
    expect(await share()).toEqual(before);
  });

  it('is started although the activity of the team could not be written', async () => {
    failOnce('recordActivity');
    const { status, body } = await api('ann', '/v1/run', { url, projectId: 'p' });
    expect(status).toBe(202);
    expect(queued).toEqual([{ runId: body.id }]);
  });
});

describe('an upload that could not be stored', () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  async function upload(user: string) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', png));
    return (await api(user, `/v1/cas/blobs/${[...digest].map((b) => b.toString(16).padStart(2, '0')).join('')}`, png, 'PUT')).status;
  }

  it.each(['ann', 'eve'])('does not count for %s', async (user) => {
    vi.spyOn(ctx.bucket, 'put').mockRejectedValueOnce(new Error('R2 down'));
    expect(await upload(user)).toBe(500);
    expect(await used(user)).toEqual([0, 0]);
    expect((await ctx.store.getTeamUsage('t', month)).perMember.filter((m) => m.screenshotsCount > 0)).toEqual([]);
    expect(await upload(user)).toBe(201);
    expect(await used(user)).toEqual([0, 1]);
  });

  it('does not count when the share of its member could not be written', async () => {
    failOnce('addTeamMemberUsage');
    expect(await upload('ann')).toBe(500);
    expect(await used('ann')).toEqual([0, 0]);
  });
});

describe('something whose images cannot be deleted', () => {
  it('stays as a run that can be deleted again, instead of leaving images nobody knows of', async () => {
    const path = '/v1/runs/r';
    await ctx.store.createRun(makeRun('r', { status: 'completed', projectId: 'p' }), 'ann');
    await ctx.bucket.put('ann/r/x.png', new ArrayBuffer(1));
    vi.spyOn(ctx.bucket, 'delete').mockRejectedValueOnce(new Error('R2 down'));
    expect(await api('ann', path, {}, 'DELETE')).toMatchObject({ status: 503, body: { deleted: false, error: expect.stringContaining('try again') } });
    expect(await ctx.store.getRun('r')).not.toBeNull();
    expect(await api('ann', path, {}, 'DELETE')).toMatchObject({ status: 200, body: { deleted: true } });
    expect([await ctx.store.getRun('r'), ctx.bucket.images.size]).toEqual([null, 0]);
  });

  it.each([
    ['project', '/v1/teams/t/projects/p'],
    ['team', '/v1/teams/t'],
  ])('goes with its %s at once, and a later cron tick deletes the images', async (_what, path) => {
    await ctx.store.createRun(makeRun('r', { status: 'completed', projectId: 'p' }), 'ann');
    await ctx.bucket.put('ann/r/x.png', new ArrayBuffer(1));
    const down = vi.spyOn(ctx.bucket, 'delete').mockRejectedValue(new Error('R2 down'));
    expect(await api('ann', path, {}, 'DELETE')).toMatchObject({ status: 200, body: { deleted: true } });
    expect(await deleteHiddenRuns(ctx.env, ctx.store)).toBe(0);
    expect([await ctx.store.getRun('r'), ctx.bucket.images.size]).toEqual([null, 1]);
    down.mockRestore();
    expect(await deleteHiddenRuns(ctx.env, ctx.store)).toBe(1);
    expect([await ctx.store.getStoredRun('r'), ctx.bucket.images.size]).toEqual([null, 0]);
  });
});

it.runIf(nodeSqliteAvailable)('an attachment that could not be saved leaves no file behind', async () => {
  await ctx.store.createRun(makeRun('r', { status: 'completed' }), 'ann');
  vi.spyOn(D1Store.prototype, 'addAttachment').mockRejectedValueOnce(new Error('D1 down'));
  const cookie = await createSessionCookie('ann', SESSION_SECRET);
  const body = new FormData();
  body.set('file', new File(['x'], 'trace.txt'));
  body.set(CSRF_FIELD, await createCsrfToken(cookie, SESSION_SECRET));
  const res = await app.request('/dashboard/runs/r/attachments', { method: 'POST', body, headers: { Cookie: `fg_session=${cookie}` } }, ctx.env);
  expect(res.status).toBe(500);
  expect(ctx.bucket.images.size).toBe(0);
});

describe('a message that could not be sent', () => {
  it('warns the owners of a team about its usage with the next run', async () => {
    await ctx.store.updateUserIdentity('ann', { email: 'ann@example.com' });
    await ctx.store.incrementTeamUsage('t', month, 450, 0);
    const answers = [500, 200, 200];
    const mail = vi.fn(async () => new Response('{}', { status: answers.shift() }));
    const warn = async () =>
      evaluateSpendCap({ RESEND_API_KEY: 'k' }, ctx.store, (await ctx.store.getUser('ann'))!, getPlan('pro'), month, new Date(), mail as never, 't');
    expect(await warn()).toMatchObject({ delivery: { ok: false } });
    expect(await warn()).toMatchObject({ delivery: { ok: true } });
    expect(await warn()).toMatchObject({ reason: 'unchanged' });
  });

  it('warns a person on the Free plan with the next run', async () => {
    await ctx.store.updateUserIdentity('eve', { email: 'eve@example.com' });
    await ctx.store.incrementUsage('eve', month, getPlan('free').limits.runsPerMonth! - 1, 0);
    const answers = [500, 200];
    const mail = vi.fn(async () => new Response('{}', { status: answers.shift() }));
    const warn = async () =>
      evaluateSpendCap({ RESEND_API_KEY: 'k' }, ctx.store, (await ctx.store.getUser('eve'))!, getPlan('free'), month, new Date(), mail as never);
    expect(await warn()).toMatchObject({ delivery: { ok: false } });
    expect(await warn()).toMatchObject({ delivery: { ok: true } });
    expect(await warn()).toMatchObject({ reason: 'unchanged' });
  });

  it.each([
    ['the look at its baseline', 'getRun'],
    ['the state of the monitor', 'finishCheck'],
  ] as const)('does not depend on %s', async (_what, method) => {
    await ctx.store.createMonitor(makeMonitor({ alerts: { slack: 'https://hooks.slack.com/services/T/B/x' } }));
    const check = (answer: unknown, send: typeof fetch) => {
      executeInSandbox.mockResolvedValue(answer);
      return ctx.store.getMonitor('m').then((m) => runMonitor(ctx.env, ctx.store, m!, new Date(), send));
    };
    await check(sandboxAnswer([result('/', 'new')], [image('/', 'current', 1)]), async () => new Response('ok'));
    const posted: string[] = [];
    const real = ctx.store.addMonitorRun.bind(ctx.store);
    vi.spyOn(ctx.store, 'addMonitorRun').mockImplementation(async (run) => {
      await real(run);
      vi.spyOn(ctx.store, method).mockRejectedValueOnce(new Error('D1 down'));
    });
    const second = check(
      sandboxAnswer([result('/', 'regression')], [image('/', 'baseline', 1), image('/', 'current', 2), image('/', 'diff', 3)]),
      async (to) => {
        posted.push(String(to));
        return new Response('ok');
      },
    );
    await expect(second).rejects.toThrow('D1 down'); // so that it is recorded as failed background work
    expect(posted).toEqual(['https://hooks.slack.com/services/T/B/x']);
  });

  it('does not depend on the usage of a check being counted', async () => {
    const posted: string[] = [];
    executeInSandbox.mockResolvedValue(sandboxAnswer([result('/', 'regression')], [image('/', 'current', 1)]));
    await ctx.store.createMonitor(makeMonitor({ alerts: { slack: 'https://hooks.slack.com/services/T/B/x' } }));
    vi.spyOn(ctx.store, 'incrementTeamUsage').mockRejectedValueOnce(new Error('D1 down'));
    const check = runMonitor(ctx.env, ctx.store, (await ctx.store.getMonitor('m'))!, new Date(), async (to) => {
      posted.push(String(to));
      return new Response('ok');
    });
    await expect(check).rejects.toThrow('D1 down'); // so that it is recorded as failed background work
    expect(posted).toContain('https://hooks.slack.com/services/T/B/x');
  });
});

describe('the project of a run', () => {
  const github = { owner: 'Acme', repo: 'site' };

  it('has to exist, or be the name of the repository', async () => {
    const answer = await api('eve', '/v1/run', { url, github, projectId: 'pp' });
    expect(answer).toMatchObject({ status: 404, body: { error: 'There is no project with the id "pp". Check the id, or leave out projectId.' } });
    expect(await used('eve')).toEqual([0, 0]);
    for (const projectId of ['Acme/site', 'acme/SITE', undefined]) {
      expect((await api('eve', '/v1/run', { url, github, projectId })).status).toBe(202);
    }
  });
});
