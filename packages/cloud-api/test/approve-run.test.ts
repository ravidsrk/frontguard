/** What can be approved, how single accepts add up, and the trail an approval leaves (C-13, C-14, C-29). */
import { beforeEach, describe, expect, it } from 'vitest';
import { acceptDifferences, approveRun, rejectDifference, rejectRun } from '../src/approve-run.js';
import { allocateDemoUserId } from '../src/auth/demo-user.js';
import { CSRF_FIELD, CSRF_HEADER, createCsrfToken, createSessionCookie, sessionSecret } from '../src/auth/session.js';
import { getMemoryStore, resetMemoryStore } from '../src/db/factory.js';
import { app } from '../src/index.js';
import { NO_COMPARISON_ERROR } from '../src/outcome.js';
import { readAnswers } from '../src/page-answers.js';
import type { Run } from '../src/types.js';
import { makeRun, setupApp } from './helpers/d1-app.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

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
const open = async (path: string, by = user) =>
  (await app.request(`/dashboard/runs/r1${path}`, { headers: { Cookie: `fg_session=${await createSessionCookie(by, sessionSecret({}))}` } })).text();
const openRun = () => open('');
/** Like the buttons without a script. */
async function dashboardForm(path: string, fields: Array<[string, string]> = []) {
  const secret = sessionSecret({});
  const cookie = await createSessionCookie(user, secret);
  return app.request(`/dashboard/runs/r1${path}`, {
    method: 'POST',
    headers: { Cookie: `fg_session=${cookie}`, Accept: 'text/html', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams([[CSRF_FIELD, await createCsrfToken(cookie, secret)], ...fields]).toString(),
  });
}
/** Sends the form and opens the page that it leads to. */
async function pageAfter(...form: Parameters<typeof dashboardForm>): Promise<string> {
  const res = await dashboardForm(...form);
  // R-866: a page that answers the form itself would send it again after the Back button.
  expect([res.status, res.headers.get('Location')]).toEqual([302, '/dashboard/runs/r1?done=partly']);
  return open('?done=partly');
}
const accept = async (route: string) =>
  (await dashboard(`/diffs/${encodeURIComponent(`diff${route}`)}/accept`)).json() as Promise<Record<string, unknown>>;
/** The pages of the run that later runs are compared with. */
async function savedPages(): Promise<string[]> {
  const run = await getMemoryStore().getRun('r1');
  if (!run?.baselinesApproved) return [];
  const shots = await getMemoryStore().listScreenshots('r1');
  return [...new Set(shots.filter((shot) => !shot.leftOut).map(({ route }) => route))].sort();
}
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

  it('leaves out one whose latest decision is a reject', async () => {
    const store = await seed();
    await accept('/');
    await dashboard(`/diffs/${encodeURIComponent('diff/')}/reject`);
    expect((await store.getRun('r1'))?.baselinesApproved).toBeFalsy();
    expect(await accept('/about')).toMatchObject({ promoted: true });
    expect(await savedPages()).toEqual(['/about']);
  });

  // R-701: a yes was lost when another change got a no after it.
  const no = async (route: string) => (await dashboard(`/diffs/${encodeURIComponent(`diff${route}`)}/reject`)).json();
  it.each<[string, Array<() => Promise<unknown>>]>([
    ['yes, no', [() => accept('/'), () => no('/about')]],
    ['no, yes', [() => no('/about'), () => accept('/')]],
    ['yes to both, then no', [() => accept('/'), () => accept('/about'), () => no('/about')]],
    ['no to both, then yes', [() => no('/about'), () => no('/'), () => accept('/')]],
    ['yes with a tick, then no', [() => dashboard('/approve', { diff_ids: ['diff/'] }), () => no('/about')]],
    ['both at the same moment', [() => Promise.all([accept('/'), no('/about')])]],
  ])('saves the accepted one and leaves the rejected one out: %s', async (_order, answers) => {
    const store = await seed();
    for (const answer of answers) await answer();
    expect(await savedPages()).toEqual(['/']);
    expect((await store.listApprovals('r1'))[0]).toMatchObject({ reviewerUserId: user, status: 'approved' });
    // Both answers can still be changed.
    await no('/');
    expect(await savedPages()).toEqual([]);
    await accept('/about');
    expect(await savedPages()).toEqual(['/about']);
  });

  it('says that accepted ones wait for the other answers', async () => {
    await seed();
    const read = async () => (await app.request('/dashboard/runs/r1', { headers: { Cookie: `fg_session=${await createSessionCookie(user, sessionSecret({}))}` } })).text();
    const waits = 'Accepted changes become baselines once every change has an answer.';
    expect(await read()).toContain(waits);
    await accept('/');
    expect(await read()).toContain(waits);
    await no('/about');
    expect(await read()).not.toContain(waits);
  });

  it('offers to save one that was accepted before a no and never became a baseline', async () => {
    const store = await seed();
    const [yes, reject] = [['d1', 'diff/', 'accepted'], ['d2', 'diff/about', 'rejected']] as const;
    for (const [id, screenshotId, decision] of [yes, reject]) await store.addScreenshotDecision({ id, screenshotId, runId: 'r1', userId: user, decision, createdAt: at });
    const read = async () => (await app.request('/dashboard/runs/r1', { headers: { Cookie: `fg_session=${await createSessionCookie(user, sessionSecret({}))}` } })).text();
    expect(await read()).toContain('1 accepted change is not saved as a baseline. Accept it again to save it.');
    await accept('/');
    expect(await savedPages()).toEqual(['/']);
    expect(await read()).not.toContain('not saved as a baseline');
  });

  it.each([
    ['one', () => dashboard(`/diffs/${encodeURIComponent('diff/')}/accept`)],
    ['some', () => dashboard('/approve', { diff_ids: ['diff/'] })],
    ['all', approveAll],
  ])("saves nothing and says why when another reviewer's rejection stands: %s", async (_how, send) => {
    const store = await seed({}, ['current', 'diff']);
    await addReviewer(store);
    await rejectRun(store, (await store.getRun('r1'))!, 'bob');
    const res = await send();
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ ok: false, promoted: false, error: expect.stringContaining('bob') });
    expect((await store.listScreenshotDecisions('r1')).filter(({ userId }) => userId === user)).toEqual([]);
  });

  it.each([
    ['left the team', (store: SeededStore) => store.removeMember('t1', 'bob')],
    ['is no longer a reviewer', (store: SeededStore) => store.setReviewer('t1', 'bob', false)],
  ])('does not wait for a person who %s', async (_what, change) => {
    const store = await seed();
    await addReviewer(store);
    await rejectRun(store, (await store.getRun('r1'))!, 'bob');
    await change(store);
    expect(await (await approveAll()).json()).toMatchObject({ promoted: true });
  });

  it('names the person whose rejection stands, not their id', async () => {
    const store = await seed();
    await addReviewer(store, { githubLogin: 'bobby' });
    await rejectRun(store, (await store.getRun('r1'))!, 'bob');
    expect(await (await approveAll()).json()).toMatchObject({ error: 'Promotion blocked by rejection from: bobby. Still rejected: / @ 1440px chromium by bobby, /about @ 1440px chromium by bobby.', tally: { rejections: ['bob'] } });
  });
});

describe('yes and no of two reviewers', () => {
  const says = (by: string, route: string, decision: 'accept' | 'reject') => dashboard(`/diffs/${encodeURIComponent(`diff${route}`)}/${decision}`, {}, by);
  const approved = async () => Boolean((await getMemoryStore().getRun('r1'))!.baselinesApproved);

  const saved = savedPages;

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
    expect((await says(user, '/', 'accept')).status).toBe(409);
    // Their no is about that page and stops no yes to another.
    expect((await says(user, '/about', 'accept')).status).toBe(200);
    expect(await saved()).toEqual(['/about']);
    expect(await (await says('bob', '/', 'accept')).json()).toMatchObject({ promoted: true });
    expect(await approved()).toBe(true);
    expect(await saved()).toEqual(['/', '/about']);
  });

  it('counts a no to the whole run as a no to each page', async () => {
    const store = await seed();
    await addReviewer(store);
    await says(user, '/', 'accept');
    await rejectRun(store, (await store.getRun('r1'))!, 'bob');
    expect(await saved()).toEqual([]);
    expect((await says(user, '/about', 'accept')).status).toBe(409);
    expect(await (await says('bob', '/about', 'accept')).json()).toMatchObject({ promoted: true });
    expect(await saved()).toEqual(['/about']);
    expect(await (await says('bob', '/', 'accept')).json()).toMatchObject({ promoted: true });
    expect(await saved()).toEqual(['/', '/about']);
  });

  // R-726: a partly accepted run got a review of its own, and that was taken for the last word about every page.
  it.each([
    ['that page', async () => void (await says('bob', '/about', 'reject'))],
    ['the whole run', async (store: SeededStore) => void (await rejectRun(store, (await store.getRun('r1'))!, 'bob'))],
  ])('keeps a no to %s when its person accepts another page', async (_what, sayNo) => {
    const store = await seed();
    await addReviewer(store);
    await sayNo(store);
    expect((await says('bob', '/', 'accept')).status).toBe(200);
    expect(await saved()).toEqual(['/']);
    expect((await says(user, '/about', 'accept')).status).toBe(409);
    expect(await approveRun(store, (await store.getRun('r1'))!, user)).toMatchObject({ approved: true, notSaved: [{ route: '/about' }] });
    expect(await saved()).toEqual(['/']);
    await says('bob', '/about', 'accept');
    expect(await saved()).toEqual(['/', '/about']);
  });

  it('takes both pages out when two people reject one each at the same moment', async () => {
    await addReviewer(await seed());
    await approveAll();
    await Promise.all([says(user, '/', 'reject'), says('bob', '/about', 'reject')]);
    expect(await saved()).toEqual([]);
    expect(await approved()).toBe(false);
  });

  const compared: Partial<Run> = { results: ['/', '/about'].map((route) => ({ route, viewport: 1440, browser: 'chromium', status: 'changed', diffPercentage: 0.1, timestamp: at })) };
  // R-729
  it('waits for another yes when whoever accepted a page left before it was saved, and says so', async () => {
    const store = await seed(compared);
    await addReviewer(store);
    await says('bob', '/', 'accept');
    await store.removeMember('t1', 'bob');
    await says(user, '/about', 'reject');
    expect(await saved()).toEqual([]);
    const page = await openRun();
    expect(page).toContain('1 change to look at');
    expect(page).toContain('One was answered by somebody who may not review any more, so it needs another answer.');
    await says(user, '/', 'accept');
    expect(await saved()).toEqual(['/']);
    expect(await openRun()).not.toContain('may not review any more');
  });

  it('keeps a page that was saved while its reviewer was there', async () => {
    const store = await seed(compared);
    await addReviewer(store);
    await says('bob', '/', 'accept');
    await says(user, '/about', 'reject');
    await store.removeMember('t1', 'bob');
    expect(await saved()).toEqual(['/']);
    expect(await openRun()).toContain('1 of 2 changes is the new baseline');
    await says(user, '/about', 'accept');
    expect(await saved()).toEqual(['/', '/about']);
  });

  // R-728: the page asked for another yes, and no yes could save it.
  it('says that a change without its own picture cannot be saved', async () => {
    const store = await seed({}, ['diff']);
    await store.addScreenshot({ id: 'current/', runId: 'r1', route: '/', viewport: 1440, browser: 'chromium', type: 'current', r2Key: 'c', createdAt: at });
    await approveAll();
    expect(await saved()).toEqual(['/']);
    const page = await openRun();
    expect(page).toContain('The new screenshot of <bdi class="mono">/about</bdi> at 1440px was not stored, so it cannot become a baseline. Start the run again.');
    expect(page).not.toContain('Accept it again');
  });

  // R-753: neither no was taken back, so both got a 409 for ever.
  it('lets two people who rejected one page each accept both, one after the other', async () => {
    await addReviewer(await seed(), { githubLogin: 'bobby' });
    await says(user, '/', 'reject');
    await says('bob', '/about', 'reject');
    const first = await approveAll();
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({
      ok: true, accepted: 1, ids: ['diff/'], promoted: true,
      stillRejected: 'Your answer counts for the other pages. Still rejected: /about @ 1440px chromium by bobby.',
    });
    expect(await saved()).toEqual(['/']);
    expect(await (await dashboard('/approve', { diff_ids: ['diff/', 'diff/about'] }, 'bob')).json()).toMatchObject({ accepted: 2, promoted: true });
    expect(await saved()).toEqual(['/', '/about']);
  });

  it('shows on the page of the run what is still rejected and by whom, without a script', async () => {
    await addReviewer(await seed());
    await says('bob', '/about', 'reject');
    const html = await pageAfter('/approve', [['diff_ids', 'diff/'], ['diff_ids', 'diff/about']]);
    // R-775: it is no error, because the yes counted.
    expect(html).not.toMatch(/<title>Error|role="alert"/);
    expect(html).toMatch(/class="notice" role="status"[^>]*>Your answer counts for the other pages\. Still rejected: \/about @ 1440px chromium by bob\./);
    expect(await saved()).toEqual(['/']);
  });

  it('says of a first run what is still rejected', async () => {
    const store = await seed({ status: 'failed', error: NO_COMPARISON_ERROR }, ['current']);
    await addReviewer(store);
    await rejectRun(store, (await store.getRun('r1'))!, 'bob');
    expect(await (await dashboardForm('/approve', [['whole_run', '1']])).text()).toContain('Still rejected: / @ 1440px chromium by bob, /about @ 1440px chromium by bob.');
  });

  // R-760: nobody can accept it, so the others do not wait for an answer to it.
  it('offers no yes to a change without its own picture, and saves the others without an answer to it', async () => {
    const store = await seed(compared, ['diff']);
    for (const type of ['baseline', 'current'] as const) await store.addScreenshot({ id: `${type}/`, runId: 'r1', route: '/', viewport: 1440, browser: 'chromium', type, r2Key: type, createdAt: at });
    await store.addScreenshot({ id: 'baseline/about', runId: 'r1', route: '/about', viewport: 1440, browser: 'chromium', type: 'baseline', r2Key: 'b', createdAt: at });
    const note = 'The new screenshot of <bdi class="mono">/about</bdi> at 1440px was not stored, so it cannot become a baseline. Start the run again.';
    const viewer = await open(`/diffs/${encodeURIComponent('diff/about')}`);
    expect(viewer).toContain(note);
    expect(viewer).not.toContain('Yes, accept it');
    expect(viewer).not.toContain('value="swipe"');
    expect(viewer).toContain('it’s a bug');
    const other = await open(`/diffs/${encodeURIComponent('diff/')}`);
    expect(other).toContain('Yes, accept it');
    expect(other).toContain('value="swipe"');
    const page = await openRun();
    expect(page).toContain(note);
    expect(page).toContain('1 change to look at');
    expect(page).not.toContain('value="diff/about"');

    const refused = await says(user, '/about', 'accept');
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: expect.stringContaining('were not stored') });
    expect(await store.listScreenshotDecisions('r1')).toEqual([]);
    expect((await dashboardForm(`/diffs/${encodeURIComponent('diff/')}/accept`)).headers.get('Location')).toBe('/dashboard/runs/r1?done=answered#title');
    expect(await saved()).toEqual(['/']);
    expect(await openRun()).toContain('1 of 2 changes is the new baseline');
    expect((await says(user, '/about', 'reject')).status).toBe(200);
    expect(await openRun()).toContain('1 of 2 changes is the new baseline');
  });

  // R-755
  it.each([
    ['only its difference', ['diff']], ['only what it was compared with', ['baseline']], ['nothing', []],
  ] as Array<[string, Array<'diff' | 'baseline'>]>)('names a changed page of which %s was stored, and saves nothing when no other is left', async (_what, types) => {
    const store = await seed(compared, []);
    const add = (route: string, type: 'diff' | 'baseline' | 'current') => store.addScreenshot({ id: `${type}${route}`, runId: 'r1', route, viewport: 1440, browser: 'chromium', type, r2Key: type, createdAt: at });
    for (const type of types) await add('/about', type);
    const run = async () => approveRun(store, (await store.getRun('r1'))!, user);
    expect(await run()).toMatchObject({ approved: false, reason: expect.stringContaining('were not stored') });
    expect(await approved()).toBe(false);
    for (const type of ['baseline', 'current', 'diff'] as const) await add('/', type);
    expect(await run()).toMatchObject({ approved: true, notSaved: [{ route: '/about', viewport: 1440, browser: 'chromium' }] });
    expect(await saved()).toEqual(['/']);
    expect(await openRun()).toContain('The new screenshot of <bdi class="mono">/about</bdi> at 1440px was not stored');
  });

  // R-756
  it.each(['memory', ...(nodeSqliteAvailable ? ['d1'] : [])])('takes out a page too that somebody saves while the run is rejected (%s)', async (kind) => {
    const store = kind === 'd1' ? (await setupApp()).store : await seed();
    if (kind === 'd1') await store.createRun(makeRun('r1', { status: 'completed', projectId: 'p' }), 'ann');
    const [ann, bob] = kind === 'd1' ? ['ann', 'bob'] : [user, 'bob'];
    if (kind === 'd1') await store.setReviewer('t', 'bob', true);
    else await addReviewer(store as SeededStore);
    const shot = (route: string, type: 'current' | 'diff') => ({ id: `${type}${route}`, runId: 'r1', route, viewport: 1440, browser: 'chromium', type, r2Key: `${type}${route}`, createdAt: at });
    if (kind === 'd1') for (const type of ['current', 'diff'] as const) await store.addScreenshot(shot('/', type));
    else await rejectDifference(store, (await store.getRun('r1'))!, shot('/about', 'diff'), ann!);
    await store.addScreenshot(shot('/new', 'current'));
    await acceptDifferences(store, (await store.getRun('r1'))!, [shot('/', 'diff')], ann!);
    const before = structuredClone((await store.getRun('r1'))!);
    expect(before.baselinesApproved).toBe(true);
    const add = store.addApproval.bind(store);
    store.addApproval = async (approval) => {
      store.addApproval = add;
      expect(await acceptDifferences(store, (await store.getRun('r1'))!, [], bob!, [shot('/new', 'current')])).toMatchObject({ promoted: true });
      return add(approval);
    };
    await rejectRun(store, before, ann!);
    expect((await store.getRun('r1'))!.baselinesApproved).toBe(false);
  });

  // R-754: it answered that the no was saved, and there was no page yet that it could be about.
  it.each(['queued', 'running'] as const)('refuses a no to a %s run', async (status) => {
    const store = await seed({ status, results: null });
    await app.request('/v1/teams', { headers: { Authorization: 'Bearer key' } });
    await store.addMember({ teamId: 't1', userId: await allocateDemoUserId(store, 'key'), role: 'admin', createdAt: at });
    const res = await app.request('/v1/teams/t1/projects/p1/runs/r1/review', {
      method: 'POST', headers: { Authorization: 'Bearer key', 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'rejected' }),
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ reviewed: false, status: 'rejected', error: 'The run has not finished yet.' });
    const pressed = await says(user, '/', 'reject');
    expect(pressed.status).toBe(409);
    expect(await pressed.json()).toMatchObject({ error: 'The run has not finished yet.' });
    expect(await store.listApprovals('r1')).toEqual([]);
    expect(await store.listScreenshotDecisions('r1')).toEqual([]);
    expect(await open(`/diffs/${encodeURIComponent('diff/')}`)).toContain('The run has not finished yet.');
  });

  // R-732
  it('shows the answer on the page of a change, and goes on to the next one without an answer', async () => {
    const store = await seed();
    await addReviewer(store);
    const press = async (route: string, decision: 'accept' | 'reject') => (await dashboardForm(`/diffs/${encodeURIComponent(`diff${route}`)}/${decision}`)).headers.get('Location');
    const answer = async (by = user) => /id="viewer-answer">([^<]*)</.exec(await open(`/diffs/${encodeURIComponent('diff/')}`, by))?.[1];
    expect(await answer()).toBeUndefined();
    expect(await press('/about', 'accept')).toContain('/diffs/diff%2F?done=answered');
    expect(await press('/', 'reject')).toBe('/dashboard/runs/r1?done=answered#title');
    expect(await answer()).toBe('You rejected this.');
    expect(await answer('bob')).toBe('Another reviewer rejected this.');
    await says('bob', '/', 'reject');
    expect(await answer()).toBe('You and another reviewer rejected this.');
  });

  // R-715: each waited for the other, for good.
  describe('who both said no to a page', () => {
    const page = '/about';
    const ways: Record<string, (by: string) => Promise<Response>> = {
      'a yes in the dashboard': (by) => says(by, page, 'accept'),
      'a tick in the dashboard': (by) => dashboard('/approve', { diff_ids: [`diff${page}`] }, by),
      'POST /v1/baselines/:runId/approve': (by) => api(by, '/v1/baselines/r1/approve', {}),
      'the team review route': (by) => api(by, '/v1/teams/t1/projects/p1/runs/r1/review', { status: 'approved' }),
    };
    const keys: Record<string, string> = {};
    const api = (by: string, path: string, body: object) =>
      app.request(path, { method: 'POST', headers: { Authorization: `Bearer ${keys[by]}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    /** Two reviewers with API keys, and what each of them says no to. */
    async function bothSayNo(how: 'page' | 'run') {
      const store = await seed();
      await store.updateMemberRole('t1', user, 'owner');
      for (const key of ['one', 'two']) {
        await app.request('/v1/teams', { headers: { Authorization: `Bearer ${key}` } });
        const id = await allocateDemoUserId(store, key);
        await store.addMember({ teamId: 't1', userId: id, role: 'member', reviewer: true, createdAt: at });
        keys[id] = key;
      }
      const [one, two] = Object.keys(keys) as [string, string];
      for (const by of [one, two]) {
        if (how === 'page') await says(by, page, 'reject');
        else await rejectRun(store, (await store.getRun('r1'))!, by);
      }
      return { store, one, two };
    }
    beforeEach(() => void Object.keys(keys).forEach((id) => delete keys[id]));

    for (const [name, yes] of Object.entries(ways)) {
      const wholeRun = name.startsWith('POST') || name.startsWith('the team');
      it(`can both take it back, one after the other: ${name}`, async () => {
        const { store, one, two } = await bothSayNo('page');
        const first = await yes(one);
        if (wholeRun) {
          expect(first.ok).toBe(true);
          expect(((await first.json()) as { notSaved: unknown }).notSaved).toEqual([{ route: page, viewport: 1440, browser: 'chromium' }]);
        } else {
          expect(first.status).toBe(409);
          expect(((await first.json()) as { error: string }).error).toMatch(/^You took your rejection back, but another reviewer still rejects it\./);
        }
        expect(await saved()).not.toContain(page);
        const no = (await readAnswers(store, 'r1')).counting.filter(({ screenshotId, decision }) => screenshotId === `diff${page}` && decision === 'rejected');
        expect(no.map(({ userId }) => userId)).toEqual([two]);
        expect((await store.listActivity('t1')).map(({ action }) => action)).toContain('baseline.rejection_withdrawn');
        expect((await yes(two)).ok).toBe(true);
        await says(one, '/', 'accept');
        expect(await saved()).toEqual(['/', page]);
      });

      it(`can both take it back at the same moment: ${name}`, async () => {
        const { one, two } = await bothSayNo('page');
        const answers = await Promise.all([yes(one), yes(two)]);
        expect(answers.some(({ ok }) => ok)).toBe(true);
        await says(one, '/', 'accept');
        expect(await saved()).toEqual(['/', page]);
      });

      it(`can both take back a no to the whole run: ${name}`, async () => {
        const { one, two } = await bothSayNo('run');
        expect((await yes(one)).status).toBe(409);
        expect(await saved()).toEqual([]);
        expect((await yes(two)).ok).toBe(true);
        // The first one still says no to the other page, which only a yes to the whole run takes back.
        expect(await saved()).toEqual(wholeRun ? ['/', page] : [page]);
      });
    }

    for (const how of ['one after the other', 'at the same moment']) {
      it.skipIf(!nodeSqliteAvailable)(`can both take it back in a database, ${how}`, async () => {
        const { store } = await setupApp();
        await store.setReviewer('t', 'bob', true);
        await store.createRun(makeRun('r', { status: 'completed', results: [], projectId: 'p' }), 'ann');
        for (const type of ['current', 'diff'] as const) await store.addScreenshot({ id: type, runId: 'r', route: '/', viewport: 1440, browser: 'chromium', type, r2Key: type, createdAt: at });
        const run = async () => (await store.getRun('r'))!;
        const diff = (await store.listScreenshots('r')).find(({ type }) => type === 'diff')!;
        for (const by of ['ann', 'bob']) await rejectDifference(store, await run(), diff, by);
        const yes = async (by: string) => acceptDifferences(store, await run(), [diff], by);
        if (how === 'at the same moment') {
          expect((await Promise.all([yes('ann'), yes('bob')])).some(({ accepted }) => accepted)).toBe(true);
        } else {
          expect(await yes('ann')).toMatchObject({ accepted: false });
          expect((await run()).baselinesApproved).toBeFalsy();
          expect(await yes('bob')).toMatchObject({ accepted: true });
        }
        expect((await run()).baselinesApproved).toBe(true);
      });
    }

    it('keeps the no when the yes is refused for another reason, or is no yes of a person', async () => {
      const { store, one } = await bothSayNo('page');
      const run = (await store.getRun('r1'))!;
      for (const options of [{ judgeMode: true }, { actorKind: 'agent' as const }, { axeBlocked: true }]) {
        expect(await approveRun(store, run, one, options)).toMatchObject({ approved: false });
      }
      expect(await store.listScreenshotDecisions('r1')).toHaveLength(2);
    });

    it('keeps a no that nobody else shares', async () => {
      const { store, one } = await bothSayNo('page');
      await says(one, '/', 'reject');
      await says(one, page, 'accept');
      expect((await readAnswers(store, 'r1')).counting.filter(({ userId, decision }) => userId === one && decision === 'rejected').map(({ screenshotId }) => screenshotId)).toEqual(['diff/']);
    });
  });

  it("saves one person's yes when the other's no was the last answer, in the name of the first", async () => {
    const store = await seed();
    await addReviewer(store);
    await says(user, '/', 'accept');
    expect(await (await says('bob', '/about', 'reject')).json()).toEqual({ ok: true, rejected: 1, revoked: false, promoted: true });
    expect(await saved()).toEqual(['/']);
    expect(await store.listApprovals('r1')).toEqual([expect.objectContaining({ reviewerUserId: user, status: 'approved' })]);
  });

  it.each([['before', true], ['after', false]])('gives the same when one approves the run by the API %s the other says no to a page', async (_when, first) => {
    const store = await seed();
    await addReviewer(store);
    const approve = async () => approveRun(store, (await store.getRun('r1'))!, user);
    if (first) await approve();
    await says('bob', '/about', 'reject');
    if (!first) expect(await approve()).toMatchObject({ approved: true, notSaved: [{ route: '/about' }] });
    expect(await saved()).toEqual(['/']);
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
