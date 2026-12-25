/**
 * Every result of a page, with every choice of its three pictures that can have been stored, through the real pages
 * and the API. The rule in words:
 *
 * 1. The result says what a page is. A change gets a yes or a no. A new page, and one that was not compared, can be saved.
 * 2. Only the run's own picture can be accepted or saved. An older one never stands for it.
 * 3. Whatever is missing, the page shows what there is, and the other pages of the run do not wait.
 * 4. Once every change has an answer, the title says how many of them are baselines, or that they are rejected.
 * 5. What is saved says so, and a take-back takes back that and nothing else. The changes that nobody answered yet stay as they are.
 * 6. The page shows what was compared, not the copy that an approval made of a new picture.
 * 7. After an approval, `notSaved` names each page that the run took a picture of and that is no baseline.
 */
import { describe, expect, it } from 'vitest';
import { hashKey } from '../src/auth/keys.js';
import { BASELINE_NOT_RESTORED, judgeResults } from '../src/expected-pages.js';
import { app } from '../src/index.js';
import { NO_COMPARISON_ERROR } from '../src/outcome.js';
import { apiRateLimiter } from '../src/rate-limit.js';
import type { RunResult } from '../src/types.js';
import { makeMonitor, makeRun, result, setupApp } from './helpers/d1-app.js';
import { formsOf } from './helpers/forms.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

type Type = 'baseline' | 'current' | 'diff';
const TYPES: Type[] = ['baseline', 'current', 'diff'];
const SUBSETS = [0, 1, 2, 3, 4, 5, 6, 7].map((bits) => TYPES.filter((_, i) => bits & (1 << i)));
const STATUSES = ['new', 'changed', 'regression', 'error'] as const;
const KINDS = ['project', 'monitor', 'nothing compared'] as const;
const at = '2026-05-01T00:00:00.000Z';
const ID = 'r';
const shot = (route: string, type: Type) => ({ id: `${type} ${route}`, runId: ID, route, viewport: 1440, browser: 'chromium', type, r2Key: `${type}${route}`, createdAt: at });

/** What becomes of a new page whose picture was not stored. */
const lostError = judgeResults({ routes: [{ path: '/page' }], viewports: [1440], browsers: ['chromium'] }, [result('/page', 'new')], undefined, [], new Set())[0]!.error;

type Kind = (typeof KINDS)[number];
type Status = (typeof STATUSES)[number];

/** A run with this page and another one, which is a change with all its pictures, or a new page when nothing was compared. */
async function setup(kind: Kind, status: Status, types: readonly Type[], more: Partial<RunResult> = {}) {
  apiRateLimiter.reset();
  const { env, store, visit } = await setupApp();
  const isFirst = kind === 'nothing compared';
  const page: RunResult = { ...result('/page', status), ...(status === 'error' ? { error: types.length ? 'Save the new screenshot as its baseline.' : lostError } : {}), ...more };
  const results = [page, result('/other', isFirst ? 'new' : 'regression')];
  const run = makeRun(ID, { status: isFirst ? 'failed' : 'completed', ...(isFirst ? { error: NO_COMPARISON_ERROR } : {}), projectId: kind === 'monitor' ? undefined : 'p', routes: [{ path: '/page' }, { path: '/other' }], results, createdAt: at });
  await store.createRun(run, 'ann');
  const screenshots = [...types.map((type) => shot('/page', type)), ...(isFirst ? ['current' as const] : TYPES).map((type) => shot('/other', type))];
  await store.addScreenshots(screenshots);
  if (kind === 'monitor') {
    await store.createMonitor(makeMonitor({ routes: ['/page', '/other'], createdAt: at }));
    await store.addMonitorRun({ id: 'check', monitorId: 'm', userId: 'ann', runId: ID, status: 'regression', regressionsCount: 1, attempts: 1, screenshots: screenshots.map(({ id: _id, runId: _run, ...ref }) => ref), createdAt: at });
  }
  await store.createApiKey({ keyHash: await hashKey('fg_ann'), userId: 'ann', name: 'k', createdAt: at });
  const api = async (body: Record<string, unknown> = {}) => {
    const res = await app.request(`/v1/baselines/${ID}/approve`, { method: 'POST', headers: { Authorization: 'Bearer fg_ann', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, { ...env, ENVIRONMENT: 'production' });
    return { status: res.status, body: (await res.json()) as { notSaved?: Array<{ route: string }>; error?: string } };
  };
  const saved = async () => {
    if (!(await store.getRun(ID))!.baselinesApproved) return [];
    return [...new Set((await store.listScreenshots(ID)).filter((s) => !s.leftOut).map(({ route }) => route))].sort();
  };
  const path = `/dashboard/runs/${ID}`;
  const open = async (at = path) => {
    const res = await visit('ann', at);
    expect(res.status, at).toBe(200);
    const html = await res.text();
    return html.slice(html.indexOf('<main'), html.indexOf('</main>'));
  };
  const viewer = `${path}/diffs/${encodeURIComponent(shot('/page', types.includes('diff') ? 'diff' : types.includes('current') ? 'current' : 'baseline').id)}`;
  return { store, visit, api, saved, open, path, viewer };
}
const titleOf = (html: string) => /<h1[^>]*>([\s\S]*?)<\/h1>/.exec(html)![1]!.replace(/<[^>]*>/g, '');
const group = (html: string, route: string) => html.split('<section class="group">').find((part) => part.includes(`<h2><bdi>${route}</bdi> @`)) ?? '';

const CASES = KINDS.flatMap((kind) => STATUSES.flatMap((status) => SUBSETS.map((types) => ({ kind, status, types, have: types.join('+') || 'no picture' }))))
  // With a change, something was compared.
  .filter(({ kind, status }) => kind !== 'nothing compared' || status === 'new' || status === 'error');

describe.skipIf(!nodeSqliteAvailable)('a page and its pictures', () => {
  it.each(CASES)('$kind run, $status, stored: $have', async ({ kind, status, types }) => {
    const has = (type: Type) => types.includes(type);
    const isChange = status === 'changed' || status === 'regression';
    const isFirst = kind === 'nothing compared';
    /** Before December 2026 the first picture of a page was stored as its baseline. */
    const canAccept = has('current') || (status === 'new' && has('baseline'));
    const begin = () => setup(kind, status, types);

    const { open, viewer, path } = await begin();
    const page = await open();
    const part = group(page, '/page');
    const boxes = formsOf(page).flatMap(({ choices }) => choices).filter(({ label }) => label.includes('/page'));
    const savesAll = formsOf(page).some(({ hidden }) => hidden.some(([name]) => name === 'whole_run'));
    expect(savesAll).toBe(isFirst && !(status === 'error' && canAccept));
    expect(boxes.map(({ name }) => name)).toEqual(savesAll || !canAccept ? [] : [isChange ? 'diff_ids' : 'save_ids']);
    expect(part !== '').toBe(types.length > 0);
    expect(part.includes('Look closer')).toBe(isChange && types.length > 0);
    const title = titleOf(page);
    const ACCEPTED = 'Accepted as the new baselines';
    const ONE_SAVED = '1 of 2 changes is the new baseline';
    const toAnswer = (isChange && canAccept ? 1 : 0) + (isFirst ? 0 : 1);
    if (toAnswer > 0) expect(title).toContain(`${toAnswer} change${toAnswer > 1 ? 's' : ''} to look at`);
    else expect(title).not.toContain('to look at');
    if (isChange && types.length > 0) for (const type of TYPES) expect(part.includes(`alt="${{ baseline: 'Baseline', current: 'Current', diff: 'Difference' }[type]} of /page`), type).toBe(has(type));
    // Once each: a page that was not compared has its reason, and any other without its picture has this sentence.
    expect((page.match(/was not stored, so it cannot become a baseline/g) ?? []).length).toBe(status !== 'error' && !canAccept ? 1 : 0);

    if (isChange && types.length > 0) {
      const closer = await open(viewer);
      expect(part).toContain(`href="${viewer}"`);
      expect(closer.includes('Yes, accept it')).toBe(canAccept);
      expect(closer).toContain('it’s a bug');
      expect([...closer.matchAll(/name="mode" value="(\w+)"/g)].map(([, mode]) => mode)).toEqual([...(has('diff') ? ['overlay', 'heatmap'] : []), ...(has('baseline') && has('current') ? ['swipe'] : [])]);
      expect(closer).not.toContain('src=""');

      const no = await begin();
      expect((await no.visit('ann', `${viewer}/reject`, {})).status).toBe(302);
      expect(group(await no.open(), '/page')).toContain('<span class="group-decision rejected">');
      await no.visit('ann', `${path}/diffs/${encodeURIComponent('diff /other')}/accept`, {});
      expect(await no.saved()).toEqual(['/other']);
      expect(titleOf(await no.open())).toBe(ONE_SAVED);

      const yes = await begin();
      expect((await yes.visit('ann', `${viewer}/accept`, {})).status).toBe(canAccept ? 302 : 409);
      expect(await yes.saved()).toEqual([]);
      await yes.visit('ann', `${path}/diffs/${encodeURIComponent('diff /other')}/accept`, {});
      expect(await yes.saved()).toEqual(canAccept ? ['/other', '/page'] : ['/other']);
      const answered = await yes.open();
      expect(titleOf(answered)).toBe(canAccept ? ACCEPTED : ONE_SAVED);
      // R-794
      expect(group(answered, '/page').includes('alt="Baseline of /page')).toBe(has('baseline'));
      if (!has('baseline')) expect(await yes.open(viewer)).not.toContain('alt="Baseline"');
    } else {
      // No answer is offered, so nobody can send one either.
      expect((await (await begin()).visit('ann', `${viewer}/accept`, {})).status).toBe(404);
    }
    if (boxes.length > 0) {
      const ticked = await begin();
      const other = formsOf(await ticked.open()).flatMap(({ choices }) => choices).filter(({ label }) => label.includes('/other'));
      await ticked.visit('ann', `${path}/approve`, new URLSearchParams([...boxes, ...other].map(({ name, value }) => [name, value])));
      expect(await ticked.saved()).toEqual(['/other', '/page']);
      const after = await ticked.open();
      expect(titleOf(after)).toBe(ACCEPTED);
      await ticked.visit('ann', `${path}/take-back`, {});
      expect(await ticked.saved()).toEqual([]);
      const back = titleOf(await ticked.open());
      if (isChange) expect(back).toBe('2 of 2 changes are rejected');
      else if (isFirst) expect(back).not.toContain('baselines');
      else expect(back).toMatch(/^The change is rejected, 1 (new|not compared)$/);
    }
    // R-791
    if (boxes.length > 0 && !isChange && !isFirst) {
      const mixed = await begin();
      await mixed.visit('ann', `${path}/approve`, new URLSearchParams(boxes.map(({ name, value }) => [name, value])));
      expect(await mixed.saved()).toEqual(['/page']);
      const now = await mixed.open();
      expect(titleOf(now)).toBe(`1 change to look at, 1 ${status === 'new' ? 'new page' : 'page'} saved`);
      expect(group(now, '/page')).toContain('>saved as its baseline<');
      expect(group(now, '/other')).not.toContain('saved as its baseline');
      expect(now).toContain('Take back 1 saved page</button>');
      const answer = await mixed.visit('ann', `${path}/take-back`, {});
      const back = await mixed.open(answer.headers.get('location')!.replace(/#.*/, ''));
      expect(back).toContain('No screenshot of this run is used as a baseline any more.');
      expect(back).not.toContain('saved as its baseline');
      expect(titleOf(back)).toContain('1 change to look at');
      expect(group(back, '/other')).not.toContain('group-decision');
    }
    for (const saveNotCompared of [false, true]) {
      const ctx = await begin();
      const isSaved = canAccept && (status !== 'error' || saveNotCompared);
      const { status: code, body } = await ctx.api({ saveNotCompared });
      expect([code, body.notSaved?.map(({ route }) => route)]).toEqual([200, isSaved ? [] : ['/page']]);
      expect(await ctx.saved()).toEqual(isSaved ? ['/other', '/page'] : ['/other']);
      const now = titleOf(await ctx.open());
      if (isChange) expect(now).toBe(isSaved ? ACCEPTED : ONE_SAVED);
      else if (isSaved) expect(now).toBe(ACCEPTED);
      else if (canAccept) expect(now).toMatch(isFirst ? /^1 page without a saved baseline$/ : /^The change is the new baseline, 1 page without a saved baseline$/);
      else if (status === 'error') expect(now).toBe(`${ACCEPTED}, 1 not compared`);
    }
  });

  // R-791
  it('says which of several pages are saved while changes wait for an answer', async () => {
    const { store, visit } = await setupApp();
    const results = [result('/a', 'regression'), result('/b', 'regression'), result('/n1', 'new'), result('/n2', 'new')];
    await store.createRun(makeRun(ID, { status: 'completed', projectId: 'p', routes: results.map(({ route }) => ({ path: route })), results }), 'ann');
    await store.addScreenshots(results.flatMap(({ route, status }) => (status === 'new' ? ['current' as const] : TYPES).map((type) => shot(route, type))));
    const path = `/dashboard/runs/${ID}`;
    const now = async () => (await visit('ann', path)).text();
    expect(await now()).toContain('<p>Accepted changes become baselines once every change has an answer.</p>');
    await visit('ann', `${path}/approve`, { save_ids: 'current /n1' });
    const html = await now();
    expect(titleOf(html)).toBe('2 changes to look at, 1 of 2 new pages saved');
    expect(html).toContain('once every change has an answer. Pages marked “saved as its baseline” are baselines already.');
    expect(html.match(/>saved as its baseline</g)).toHaveLength(1);
    for (const route of ['/a', '/b']) await visit('ann', `${path}/diffs/${encodeURIComponent(`diff ${route}`)}/reject`, {});
    await visit('ann', `${path}/approve`, { save_ids: 'current /n2' });
    expect(titleOf(await now())).toBe('2 of 2 changes are rejected, 2 new pages saved');
    expect(await now()).toContain('Take back 2 saved pages');
  });

  // R-783
  it.each([
    ['a change without its new picture', { lost: 1, rejected: 0, saved: 3 }, '3 of 4 changes are the new baselines'],
    ['a rejected change', { lost: 0, rejected: 1, saved: 2 }, '2 of 3 changes are the new baselines'],
  ])('says what was saved next to %s, and something else once it is taken back', async (_what, { lost, rejected, saved }, title) => {
    const { store, visit } = await setupApp();
    const routes = Array.from({ length: lost + rejected + saved }, (_, i) => `/${i}`);
    await store.createRun(makeRun(ID, { status: 'completed', projectId: 'p', routes: routes.map((path) => ({ path })), results: routes.map((route) => result(route, 'regression')) }), 'ann');
    await store.addScreenshots(routes.flatMap((route, i) => TYPES.filter((type) => i >= lost || type !== 'current').map((type) => shot(route, type))));
    const path = `/dashboard/runs/${ID}`;
    const now = async () => titleOf(await (await visit('ann', path)).text());
    for (const route of routes.slice(lost)) await visit('ann', `${path}/diffs/${encodeURIComponent(`diff ${route}`)}/${route === '/0' ? 'reject' : 'accept'}`, {});
    expect(await now()).toBe(title);
    await visit('ann', `${path}/take-back`, {});
    expect(await now()).toBe(`3 of ${routes.length} changes are rejected`);
  });

  it('does not name a page that has nothing to save because it did not open', async () => {
    const { api } = await setup('project', 'error', [], { error: 'net::ERR_CONNECTION_REFUSED' });
    expect((await api()).body.notSaved).toEqual([]);
  });

  it('names a new page also when neither its baseline could be read nor its picture stored', async () => {
    const { api } = await setup('project', 'error', [], { error: `${BASELINE_NOT_RESTORED} (R2 is down)` });
    expect((await api()).body.notSaved).toMatchObject([{ route: '/page' }]);
  });
});
