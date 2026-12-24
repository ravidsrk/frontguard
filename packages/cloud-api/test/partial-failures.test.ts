/** What is left when the second of two steps fails: no quota is lost, and no run is forgotten. */
import { afterEach, beforeEach, describe as describeBase, expect, it, vi } from 'vitest';
import { hashKey } from '../src/auth/keys.js';
import { D1Store } from '../src/db/d1-store.js';
import { currentMonth } from '../src/db/store.js';
import { app } from '../src/index.js';
import { setupApp } from './helpers/d1-app.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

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
