/** What a monitor and an entry of its history are called: the same on every page and in the API (R-567, R-568, R-578, R-579). */
import { JSDOM } from 'jsdom';
import { beforeEach, describe as describeBase, expect, it } from 'vitest';
import { hashKey } from '../src/auth/keys.js';
import type { Monitor, MonitorRun } from '../src/db/monitors.js';
import { newStop } from '../src/db/monitors.js';
import { app } from '../src/index.js';
import { apiRateLimiter } from '../src/rate-limit.js';
import { OWNER_NOT_IN_TEAM, stopNotice, STOPPED_WITH_ACCOUNT } from '../src/stop-reasons.js';
import { browserFor, makeMonitor, setupApp } from './helpers/d1-app.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const describe = nodeSqliteAvailable ? describeBase : describeBase.skip;
const HOUR = 3_600_000;
const NO_PLAN = 'Production monitoring is not available on the Free plan.';
let ctx: Awaited<ReturnType<typeof setupApp>>;
beforeEach(async () => {
  apiRateLimiter.reset();
  ctx = await setupApp();
  await ctx.store.createApiKey({ keyHash: await hashKey('fg_ann'), userId: 'ann', name: 'k', createdAt: '2026-01-01T00:00:00Z' });
});

const ago = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();
const entry = (id: string, hours: number, over: Partial<MonitorRun> = {}): MonitorRun => ({
  id, monitorId: 'm', userId: 'ann', status: 'passed', regressionsCount: 0, attempts: 1, createdAt: ago(hours), ...over,
});
/** A monitor with a check every hour, the newest one first. */
async function add(statuses: MonitorRun['status'][], over: Partial<Monitor> = {}): Promise<void> {
  await ctx.store.createMonitor(makeMonitor({ createdAt: ago(1000), lastRunAt: ago(0.5), lastStatus: statuses[0], ...over }));
  for (const [i, status] of statuses.entries()) {
    await ctx.store.addMonitorRun(entry(`${over.id ?? 'm'}-${i}`, i + 0.5, { status, monitorId: over.id ?? 'm', ...(status === 'error' ? { error: 'HTTP 500' } : {}) }));
  }
}
const stop = async (reason = OWNER_NOT_IN_TEAM) => void expect(await ctx.store.stopMonitor('m', newStop(reason, new Date()))).toBe(true);
const toggle = async (id = 'm') => void expect((await browserFor(ctx.env)('ann', `/dashboard/monitors/${id}/toggle`, {})).status).toBe(302);

const visit = async (path: string): Promise<Document> => new JSDOM(await (await ctx.visit('ann', path)).text()).window.document;
const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const facts = (doc: Document) => Object.fromEntries([...doc.querySelectorAll('.facts > div')].map((el) => [text(el.querySelector('dt')), text(el.querySelector('dd'))]));
const page = () => visit('/dashboard/monitors/m');
const row = (doc: Document, name = 'Home') => [...doc.querySelectorAll('tbody tr')].find((el) => text(el).includes(name))!;
const resultIn = (doc: Document, name?: string) => text(row(doc, name).querySelector('[data-label=Result]'));
const frames = (doc: Document) => [...doc.querySelectorAll('.strip li > *')].map((el) => [el.className, text(el), el.getAttribute('title')!.split(',')[0]]);
const api = async (path: string) =>
  (await app.request(path, { headers: { Authorization: 'Bearer fg_ann' } }, { ...ctx.env, ENVIRONMENT: 'production' } as never)).json() as Promise<Record<string, unknown>>;

describe('a monitor that Frontguard turned off', () => {
  it('is not checked, and no error, on each page and in the API', async () => {
    await add(['passed', 'passed']);
    await stop();
    const list = await visit('/dashboard');
    expect(resultIn(list)).toMatch(/^Not checked/);
    expect(text(row(list).querySelector('[data-label=Checks]'))).toBe('1 page, stopped');
    expect(text(list.querySelector('h1'))).toBe('The checks of your site have stopped');

    const doc = await page();
    expect(facts(doc)).toMatchObject({ Result: 'Not checked', Checks: 'Stopped' });
    expect(frames(doc)).toEqual([['idle', '–', 'Not checked'], ['ok', '✓', 'Passed'], ['ok', '✓', 'Passed']]);
    expect(text(doc.body)).not.toMatch(/Error|✘/);
    for (const monitor of [await api('/v1/monitors/m'), ((await api('/v1/monitors')).monitors as object[])[0]]) {
      expect(monitor).toMatchObject({ enabled: false, notChecked: OWNER_NOT_IN_TEAM });
    }
  });

  it('has the result of its last real check once somebody resumes it, and says when the next one starts', async () => {
    await add(['passed', 'passed']);
    await stop();
    await toggle();
    expect(facts(await page())).toMatchObject({ Result: 'Passed', Checks: 'Every hour. The next check starts within 15 minutes.' });
    expect(text((await visit('/dashboard')).querySelector('h1'))).toBe('Your site looks right');
    expect(await api('/v1/monitors/m')).not.toHaveProperty('notChecked');
    await toggle();
    expect(facts(await page())).toMatchObject({ Result: 'Passed', Checks: 'Paused' });
    expect(resultIn(await visit('/dashboard'))).toMatch(/^Passed paused/);
  });

  it('never had a check, and has no result after it is resumed', async () => {
    await ctx.store.createMonitor(makeMonitor());
    await stop();
    await toggle();
    expect(facts(await page()).Result).toBe('Not checked yet');
  });
});

describe('why a monitor is not checked', () => {
  it('is in the API for one without a plan, and not for one that somebody paused', async () => {
    await add(['passed']);
    await add(['passed'], { id: 'off', name: 'Off', enabled: false });
    expect(await api('/v1/monitors/m')).not.toHaveProperty('notChecked');
    await ctx.store.updateUserPlan('ann', 'free');
    expect((await api('/v1/monitors/m')).notChecked).toContain(NO_PLAN);
    const { monitors } = await api('/v1/monitors') as { monitors: Array<{ id: string; notChecked?: string }> };
    expect(monitors.find(({ id }) => id === 'm')!.notChecked).toContain(NO_PLAN);
    expect(monitors.find(({ id }) => id === 'off')).not.toHaveProperty('notChecked');
  });

  it('is in the API for one whose team has used up its minutes', async () => {
    await add(['passed'], { projectId: 'p' });
    await ctx.store.addTeamSandboxMinutes('t', new Date().toISOString().slice(0, 7), 100_000);
    expect((await api('/v1/monitors/m')).notChecked).toMatch(/sandbox minutes for this month are used up/);
  });

  it('is said on its page in words that are true', async () => {
    expect(stopNotice(OWNER_NOT_IN_TEAM)).toMatch(/Resume it to go on without that project\.$/);
    // It still has its project.
    expect(stopNotice(STOPPED_WITH_ACCOUNT)).toMatch(/Resume it to go on\. Its checks then count towards your own plan\.$/);
    // To resume it would not help.
    expect(stopNotice(OWNER_NOT_IN_TEAM, NO_PLAN)).toBe(`Frontguard turned this monitor off, because you are no longer in the team of its project. ${NO_PLAN}`);

    await add(['passed']);
    await stop();
    await ctx.store.updateUserPlan('ann', 'free');
    const notice = (await page()).querySelector('.form-error');
    expect(text(notice)).toContain(NO_PLAN);
    expect(text(notice)).not.toContain('Resume');
    expect(notice!.querySelector('a')?.getAttribute('href')).toBe('https://frontguard.dev/pricing');
  });
});

describe('the title of the list', () => {
  it('counts only sites that are watched', async () => {
    await add(['passed'], { id: 'a', name: 'A' });
    await add(['error'], { id: 'b', name: 'B', enabled: false });
    expect(text((await visit('/dashboard')).querySelector('h1'))).toBe('No problems so far');
    await add(['regression'], { id: 'c', name: 'C' });
    expect(text((await visit('/dashboard')).querySelector('h1'))).toBe('1 of 3 sites needs a look');
    expect(resultIn(await visit('/dashboard'), 'B')).toMatch(/^Error paused/);
  });

  it('waits for a site whose first check found no minutes left, once there are some again (R-589)', async () => {
    const skipped = (id: string) => entry(id, 0.5, { status: 'error', attempts: 0, monitorId: id, error: 'Not checked: the minutes are used up.' });
    await ctx.store.createMonitor(makeMonitor({ createdAt: ago(1000), lastRunAt: ago(0.5), lastStatus: 'error', intervalMinutes: 10_080 }));
    await ctx.store.addMonitorRun(skipped('m'));
    const title = async () => text((await visit('/dashboard')).querySelector('h1'));
    expect(await title()).toBe('1 site, not checked yet');
    // "Not checked" alone is what Frontguard stopped. The entry in the history had no check, and never gets one.
    expect(resultIn(await visit('/dashboard'))).toMatch(/^Not checked yet/);
    expect(facts(await page())).toMatchObject({ Result: 'Not checked yet', Checks: 'Every 7 days. The next check starts within 15 minutes.' });
    expect(frames(await page())).toEqual([['idle', '–', 'Not checked']]);
    await toggle();
    expect(resultIn(await visit('/dashboard'))).toMatch(/^Not checked yet paused/);
    expect(facts(await page())).toMatchObject({ Result: 'Not checked yet', Checks: 'Paused' });
    await toggle();
    await add(['passed'], { id: 'b', name: 'B' });
    expect(await title()).toBe('No problems so far');
    expect(text((await visit('/dashboard')).querySelector('.head p'))).toMatch(/^1 not checked yet\./);
  });

  it('claims nothing while no watched site has a result (R-590)', async () => {
    await ctx.store.createMonitor(makeMonitor({ id: 'a', name: 'A' }));
    await add(['passed'], { id: 'b', name: 'B', enabled: false });
    const head = async () => {
      const doc = await visit('/dashboard');
      return [text(doc.querySelector('h1')), text(doc.querySelector('.head p')).split('. ')[0]];
    };
    expect(await head()).toEqual(['1 of 2 sites is not checked yet', '1 paused']);
    await ctx.store.createMonitor(makeMonitor({ id: 'c', name: 'C' }));
    expect(await head()).toEqual(['2 of 3 sites are not checked yet', '1 paused']);
    await add(['passed'], { id: 'd', name: 'D' });
    expect(await head()).toEqual(['No problems so far', '2 not checked yet, 1 paused']);
  });

  it('says when all are paused', async () => {
    await add(['error'], { enabled: false });
    expect(text((await visit('/dashboard')).querySelector('h1'))).toBe('Your site is paused');
    await add(['passed'], { id: 'b', name: 'B', enabled: false });
    expect(text((await visit('/dashboard')).querySelector('h1'))).toBe('All 2 sites are paused');
  });
});

describe('the history', () => {
  it('has a filter for what was not checked, which no other one shows', async () => {
    await add(['error', 'passed']);
    await ctx.store.addMonitorRun(entry('none', 0.2, { status: 'error', attempts: 0, error: 'Not checked: the minutes are used up.' }));
    const results = async (status: string) => {
      const doc = await visit(`/dashboard/monitors/m/history?status=${status}`);
      return [...doc.querySelectorAll('tbody [data-label=Result]')].map(text);
    };
    expect(await results('all')).toEqual(['Not checked', 'Error', 'Passed']);
    expect(await results('error')).toEqual(['Error']);
    expect(await results('not-checked')).toEqual(['Not checked']);
    const chips = [...(await visit('/dashboard/monitors/m/history')).querySelectorAll('[aria-label=Result] a')].map(text);
    expect(chips).toEqual(['All', 'Passed', 'Regression', 'Error', 'Not checked']);
  });

  // R-1011
  it('says how far back it goes, and leads to older checks with the same filters', async () => {
    await add(['regression', ...Array<'passed'>(119).fill('passed'), 'error']);
    const first = await visit('/dashboard/monitors/m/history?status=error');
    expect(text(first.querySelector('.empty'))).toBe('None of the last 100 checks match these filters.');
    const older = [...first.querySelectorAll('a')].find((a) => text(a) === 'Older checks')!.getAttribute('href')!;
    const second = await visit(`/dashboard/monitors/m/history${older}`);
    expect(second.querySelectorAll('tbody tr')).toHaveLength(1);
    expect(text(second.body)).toMatch(/1 of 21 checks before /);
    expect(text(second.body)).not.toContain('Older checks');
    const newest = [...second.querySelectorAll('a')].find((a) => text(a) === 'Newest checks')!.getAttribute('href')!;
    expect(newest).toBe('?status=error&attempts=all&sort=newest');
    expect(text((await visit('/dashboard/monitors/m/history')).body)).toContain('The last 100 checks');
    expect((await visit('/dashboard/monitors/m/history?before=nonsense')).querySelectorAll('tbody tr')).toHaveLength(100);
  });

  // R-1033
  it('says the time of a check that is older than a day', async () => {
    await add(['passed']);
    const at = new Date(Date.now() - 4 * 86_400_000);
    await ctx.store.addMonitorRun({ ...entry('old', 0, { status: 'passed', attempts: 1 }), createdAt: at.toISOString() });
    const when = [...(await visit('/dashboard/monitors/m/history')).querySelectorAll('tbody [data-label=When]')].map(text);
    expect(when[0]).toMatch(/ago$/);
    expect(when[1]).toMatch(new RegExp(`^${at.getUTCDate()} \\w+ \\d{4}, \\d\\d:\\d\\d UTC$`));
  });

  it('gives the same stability as the list and the page', async () => {
    // Two failures that are older than the last 30 checks.
    await add([...Array<'passed'>(30).fill('passed'), 'regression', 'regression']);
    const stability = [
      text(row(await visit('/dashboard')).querySelector('[data-label=Stability]')),
      facts(await page()).Stability,
      text((await visit('/dashboard/monitors/m/history')).querySelector('.head .badge')),
    ];
    expect(stability).toEqual(Array(3).fill('100 of 100'));
    // Entries without a check push none of the others out.
    for (let i = 0; i < 30; i++) await ctx.store.addMonitorRun(entry(`none-${i}`, 0.01 * i, { status: 'error', attempts: 0 }));
    expect(text((await visit('/dashboard/monitors/m/history')).querySelector('.head .badge'))).toBe('100 of 100');
  });
});

describe('a new address', () => {
  it('has none of what the earlier one had, but its history stays', async () => {
    await add(['error', 'regression']);
    for (const id of ['m-0', 'm-1']) ctx.raw.prepare('UPDATE monitor_runs SET run_id = ? WHERE id = ?').run(`run-${id}`, id);
    await ctx.store.updateMonitor('m', { url: 'https://other.test' });
    const doc = await page();
    expect(facts(doc)).toMatchObject({ Result: 'Not checked yet', Stability: 'Not known yet', Checks: 'Every hour. The next check starts within 15 minutes.' });
    expect(frames(doc)).toEqual([]);
    expect(text(doc.body)).not.toMatch(/See the latest run|The last check failed/);
    expect([...doc.querySelectorAll('tbody [data-label=When]')].map(text)).toEqual(Array(2).fill(expect.stringMatching(/ago, earlier address$/)));
    expect(resultIn(await visit('/dashboard'))).toMatch(/^Not checked yet/);
    expect(text((await visit('/dashboard')).querySelector('h1'))).toBe('1 site, not checked yet');
  });
});
