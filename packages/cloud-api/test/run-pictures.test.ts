/**
 * Every result of a page, with every choice of its three pictures that can have been stored, through the real pages
 * and the API. The rule in words:
 *
 * 1. The result says what a page is. A change gets a yes or a no. A new page, and one that was not compared, can be saved.
 * 2. Only the run's own picture can be accepted or saved. An older one never stands for it.
 * 3. Whatever is missing, the page shows what there is, and the other pages of the run do not wait.
 * 4. After an approval, `notSaved` names each page that the run took a picture of and that is no baseline.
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
const group = (html: string, route: string) => html.split('<section class="group">').find((part) => part.includes(`<h2>${route} @`)) ?? '';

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
    const title = /<h1[^>]*>([\s\S]*?)<\/h1>/.exec(page)![1]!.replace(/<[^>]*>/g, '');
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

      const yes = await begin();
      expect((await yes.visit('ann', `${viewer}/accept`, {})).status).toBe(canAccept ? 302 : 409);
      expect(await yes.saved()).toEqual([]);
      await yes.visit('ann', `${path}/diffs/${encodeURIComponent('diff /other')}/accept`, {});
      expect(await yes.saved()).toEqual(canAccept ? ['/other', '/page'] : ['/other']);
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
      expect(after).toContain('Accepted as the new baselines');
      await ticked.visit('ann', `${path}/take-back`, {});
      expect(await ticked.saved()).toEqual([]);
    }
    for (const saveNotCompared of [false, true]) {
      const ctx = await begin();
      const isSaved = canAccept && (status !== 'error' || saveNotCompared);
      const { status: code, body } = await ctx.api({ saveNotCompared });
      expect([code, body.notSaved?.map(({ route }) => route)]).toEqual([200, isSaved ? [] : ['/page']]);
      expect(await ctx.saved()).toEqual(isSaved ? ['/other', '/page'] : ['/other']);
    }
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
