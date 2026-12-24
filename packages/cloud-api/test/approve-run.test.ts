/** What can be approved, how single accepts add up, and the trail an approval leaves (C-13, C-14, C-29). */
import { beforeEach, describe, expect, it } from 'vitest';
import { approveRun, rejectRun } from '../src/approve-run.js';
import { allocateDemoUserId } from '../src/auth/demo-user.js';
import { CSRF_HEADER, createCsrfToken, createSessionCookie, sessionSecret } from '../src/auth/session.js';
import { getMemoryStore, resetMemoryStore } from '../src/db/factory.js';
import { app } from '../src/index.js';
import { NO_COMPARISON_ERROR } from '../src/outcome.js';
import type { Run } from '../src/types.js';

const user = 'alice';
const at = '2026-01-01T00:00:00Z';

async function seed(patch: Partial<Run> = {}, shotTypes: Array<'current' | 'diff'> = ['current', 'diff']) {
  const store = getMemoryStore();
  await store.createUser({ id: user, plan: 'free', createdAt: at });
  await store.createTeam({ id: 't1', name: 'Acme', plan: 'pro', createdAt: at }, user);
  await store.createProject({ id: 'p1', teamId: 't1', name: 'Web', createdAt: at });
  await store.createRun(
    {
      id: 'r1', status: 'completed', url: 'https://example.com', routes: [{ path: '/' }], viewports: [1440],
      browsers: ['chromium'], threshold: 0.01, ai: null, createdAt: at, results: [], reportUrl: null, projectId: 'p1',
      ...patch,
    },
    user,
  );
  for (const route of ['/', '/about']) {
    for (const type of shotTypes) {
      await store.addScreenshot({
        id: `${type}${route}`, runId: 'r1', route, viewport: 1440, browser: 'chromium', type, r2Key: `${type}${route}`, createdAt: at,
      });
    }
  }
  return store;
}

type SeededStore = Awaited<ReturnType<typeof seed>>;
async function addReviewer(store: SeededStore, who: { githubLogin?: string } = {}) {
  await store.createUser({ id: 'bob', plan: 'free', createdAt: at, ...who });
  await store.addMember({ teamId: 't1', userId: 'bob', role: 'member', reviewer: true, createdAt: at });
}

async function dashboard(path: string, body?: unknown, by = user) {
  const secret = sessionSecret({});
  const cookie = await createSessionCookie(by, secret);
  return app.request(`/dashboard/runs/r1${path}`, {
    method: 'POST',
    headers: {
      Cookie: `fg_session=${cookie}`,
      [CSRF_HEADER]: await createCsrfToken(cookie, secret),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body ?? {}),
  });
}
const accept = async (route: string) =>
  (await dashboard(`/diffs/${encodeURIComponent(`diff${route}`)}/accept`)).json() as Promise<Record<string, unknown>>;
const approveAll = () => dashboard('/approve', { diff_ids: ['diff/', 'diff/about'] });

beforeEach(() => resetMemoryStore());

describe('what can be approved', () => {
  it.each<[string, Partial<Run>, Array<'current' | 'diff'>, string]>([
    ['a queued run', { status: 'queued', results: null }, ['current', 'diff'], 'not finished'],
    ['a running run', { status: 'running', results: null }, ['current', 'diff'], 'not finished'],
    ['a first run without screenshots', { status: 'failed', error: NO_COMPARISON_ERROR }, ['diff'], 'no screenshots'],
    ['a run that broke', { status: 'failed', error: 'timed out' }, ['current', 'diff'], 'error'],
  ])('refuses %s', async (_what, patch, shots, reason) => {
    const store = await seed(patch, shots);
    const res = await approveAll();
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain(reason);
    expect((await store.getRun('r1'))?.baselinesApproved).toBeFalsy();
    expect(await store.listScreenshotDecisions('r1')).toEqual([]);
  });

  it('allows a first run that has screenshots', async () => {
    const store = await seed({ status: 'failed', error: NO_COMPARISON_ERROR });
    expect((await approveAll()).status).toBe(200);
    expect((await store.getRun('r1'))?.baselinesApproved).toBe(true);
  });
});

describe('accepting differences one by one', () => {
  it('approves the run with the last one', async () => {
    const store = await seed();
    expect(await accept('/')).toMatchObject({ ok: true, promoted: false });
    expect((await store.getRun('r1'))?.baselinesApproved).toBeFalsy();
    expect(await accept('/about')).toMatchObject({ ok: true, promoted: true });
    expect((await store.getRun('r1'))?.baselinesApproved).toBe(true);
  });

  it('counts earlier accepts when the rest is accepted together', async () => {
    const store = await seed();
    await accept('/');
    const res = await dashboard('/approve', { diff_ids: ['diff/about'] });
    expect(await res.json()).toMatchObject({ promoted: true });
    expect((await store.getRun('r1'))?.baselinesApproved).toBe(true);
  });

  it('does not approve while the latest decision on another one is a reject', async () => {
    const store = await seed();
    await accept('/');
    await dashboard(`/diffs/${encodeURIComponent('diff/')}/reject`);
    expect(await accept('/about')).toMatchObject({ promoted: false });
    expect((await store.getRun('r1'))?.baselinesApproved).toBeFalsy();
  });

  it.each([
    ['one', () => dashboard(`/diffs/${encodeURIComponent('diff/')}/accept`)],
    ['some', () => dashboard('/approve', { diff_ids: ['diff/'] })],
    ['all', approveAll],
  ])("saves nothing and says why when another reviewer's rejection stands: %s", async (_how, send) => {
    const store = await seed({}, ['current', 'diff']);
    await addReviewer(store);
    await store.addApproval({ id: 'a0', runId: 'r1', reviewerUserId: 'bob', status: 'rejected', createdAt: at });
    const res = await send();
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ ok: false, promoted: false, error: expect.stringContaining('bob') });
    expect(await store.listScreenshotDecisions('r1')).toEqual([]);
  });

  it.each([
    ['left the team', (store: SeededStore) => store.removeMember('t1', 'bob')],
    ['is no longer a reviewer', (store: SeededStore) => store.setReviewer('t1', 'bob', false)],
  ])('does not wait for a person who %s', async (_what, change) => {
    const store = await seed();
    await addReviewer(store);
    await store.addApproval({ id: 'a0', runId: 'r1', reviewerUserId: 'bob', status: 'rejected', createdAt: at });
    await change(store);
    expect(await (await approveAll()).json()).toMatchObject({ promoted: true });
  });

  it('names the person whose rejection stands, not their id', async () => {
    const store = await seed();
    await addReviewer(store, { githubLogin: 'bobby' });
    await store.addApproval({ id: 'a0', runId: 'r1', reviewerUserId: 'bob', status: 'rejected', createdAt: at });
    expect(await (await approveAll()).json()).toMatchObject({ error: 'Promotion blocked by rejection from: bobby.', tally: { rejections: ['bob'] } });
  });
});

describe('yes and no of two reviewers', () => {
  const says = (by: string, route: string, decision: 'accept' | 'reject') => dashboard(`/diffs/${encodeURIComponent(`diff${route}`)}/${decision}`, {}, by);
  const approved = async () => Boolean((await getMemoryStore().getRun('r1'))!.baselinesApproved);

  const saved = async () => {
    const shots = await getMemoryStore().listScreenshots('r1');
    return [...new Set(shots.filter((shot) => !shot.leftOut).map(({ route }) => route))].sort();
  };

  it.each([
    ['all at once', () => dashboard('/approve', { diff_ids: ['diff/', 'diff/about'] })],
    ['by the API', async () => approveRun(getMemoryStore(), (await getMemoryStore().getRun('r1'))!, user)],
  ])('takes a no to one page back with a yes to that page, in a run approved %s', async (_how, approve) => {
    await addReviewer(await seed());
    await approve();
    expect(await (await says('bob', '/', 'reject')).json()).toMatchObject({ revoked: true });
    // Only that page is taken back.
    expect(await approved()).toBe(true);
    expect(await saved()).toEqual(['/about']);
    expect((await says(user, '/about', 'accept')).status).toBe(409);
    expect(await (await says('bob', '/', 'accept')).json()).toMatchObject({ promoted: true });
    expect(await approved()).toBe(true);
    expect(await saved()).toEqual(['/', '/about']);
  });

  it('counts a no to the whole run as a no to each page', async () => {
    const store = await seed();
    await addReviewer(store);
    await says(user, '/', 'accept');
    await rejectRun(store, (await store.getRun('r1'))!, 'bob');
    expect(await (await says('bob', '/about', 'accept')).json()).toMatchObject({ promoted: false });
    expect(await (await says('bob', '/', 'accept')).json()).toMatchObject({ promoted: true });
  });
});

describe('approval trail', () => {
  it('is the same from the dashboard as from the API', async () => {
    const store = await seed();
    await approveAll();
    expect(await store.listApprovals('r1')).toEqual([
      expect.objectContaining({ projectId: 'p1', reviewerUserId: user, status: 'approved' }),
    ]);
    expect((await store.listActivity('t1')).map((a) => a.action)).toEqual(['baseline.approved']);
  });

  it('is written by POST /v1/baselines/:id/approve', async () => {
    const res = await app.request('/v1/teams', { headers: { Authorization: 'Bearer key' } });
    expect(res.status).toBe(200);
    const store = getMemoryStore();
    const demoUser = await allocateDemoUserId(store, 'key');
    await store.createRun({
      id: 'mine', status: 'completed', url: 'https://example.com', routes: [], viewports: [], browsers: [], threshold: 0,
      ai: null, createdAt: at, results: [], reportUrl: null,
    }, demoUser);
    const approved = await app.request('/v1/baselines/mine/approve', { method: 'POST', headers: { Authorization: 'Bearer key' } });
    expect(approved.status).toBe(200);
    expect(await store.listApprovals('mine')).toEqual([expect.objectContaining({ reviewerUserId: demoUser, status: 'approved' })]);
  });
});
