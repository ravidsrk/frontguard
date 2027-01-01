/**
 * Three promises that hold after any history of a project with CI runs and monitors:
 *
 * 1. From every state in which a run or a monitor fails or waits, a person with the right role gets to green with
 *    nothing but "run again", a site that works, and the forms that the dashboard really shows. The forms are read
 *    from the HTML and sent as they stand there, so a sentence without its button fails here.
 * 2. No run is compared with a picture that nobody chose. It has to have been in a form that a person sent, or, for a
 *    monitor, to be the first or a slightly changed picture of a page that was fine.
 * 3. A page is new once. After it was compared, taken for the first time by a monitor, or answered about, it is never
 *    new again, whatever takes its baselines away: a no, a deleted run or image, old history that goes, an erased account.
 */
import { afterEach, describe as describeBase, expect, it, vi } from 'vitest';
import { apiRateLimiter } from '../src/rate-limit.js';
import type { executeInSandbox as Sandbox } from '../src/daytona-runner.js';
import { BASELINE_NOT_RESTORED, shotKey } from '../src/expected-pages.js';
import { runVerdict } from '../src/outcome.js';
import { pagesOfRun } from '../src/run-identity.js';
import { executeRun } from '../src/run-pipeline.js';
import { runMonitor } from '../src/scheduler.js';
import { deleteRunImages } from '../src/storage/run-images.js';
import { getScreenshotStore } from '../src/storage/screenshots.js';
import type { RunResult } from '../src/types.js';
import { image, makeMonitor, makeRun, result, sandboxAnswer, setupApp } from './helpers/d1-app.js';
import { formsOf, type OfferedForm } from './helpers/forms.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const executeInSandbox = vi.hoisted(() => vi.fn());
vi.mock('../src/daytona-runner.js', async (original) => ({ ...(await original<object>()), executeInSandbox }));
// A storage that is down stays down for the whole run, and nobody has to wait for it here.
vi.mock('../src/retry.js', async (original) => ({ ...(await original<object>()), withRetry: (work: () => unknown) => work() }));
const describe = nodeSqliteAvailable ? describeBase : describeBase.skip;
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const SEQUENCES = 120;
const STEPS = 25;
/** Runs, each with an answer, that a person may need at most: one that says what is wrong and one after the answer, with one to spare. */
const TRIES = 3;
const URL_OF_SITE = 'https://example.com';
const PAGES = ['/', '/cart', '/in?token=1111', '/in?token=2222', '/news-20261217', '/news-20261224'];

function randomFrom(seed: number): () => number {
  let state = seed * 2654435761;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

async function play(seed: number): Promise<void> {
  apiRateLimiter.reset();
  const random = randomFrom(seed);
  const pick = <T>(from: readonly T[]): T => from[Math.floor(random() * from.length)]!;
  const { store, env, bucket, visit } = await setupApp();
  await store.updateMemberRole('t', 'bob', 'admin');
  const log: string[] = [];
  const say = () => `seed ${seed}: ${log.join(', ')}`;
  let hour = 0;
  const now = () => new Date(Date.UTC(2026, 4, 1, hour));

  /** What each page looks like, by its real address. 0: it does not load. */
  const site = new Map(PAGES.map((path) => [path, 10]));
  let opened = ['/', '/cart'];
  let unchosen = '';
  const runs: string[] = [];
  let broken: '' | 'read' | 'write' | 'head' | 'answer' = '';
  /** The pictures that somebody chose, as page and byte, and those that a monitor may take by itself. */
  const chosen = new Set<string>();
  const ownOf = new Map<string, Set<string>>();
  /** The pages that are not new any more, for CI and for each monitor. */
  const seen = new Map(['ci', 'beside-ci', 'alone'].map((who) => [who, new Set<string>()]));
  let bobIsThere = true;
  /** The monitor whose check is under way. */
  let checking: string | undefined;

  const { get, put, head } = bucket;
  const failing = (kind: typeof broken, work: (...args: never[]) => unknown) => async (...args: unknown[]) => {
    if (broken === kind) throw new Error('R2 is down');
    return work.apply(bucket, args as never[]);
  };
  Object.assign(bucket, { get: failing('read', get), put: failing('write', put), head: failing('head', head) });

  /** The CLI in a few lines: it compares each page with the baseline it was given. */
  executeInSandbox.mockImplementation(async ({ url, routes, baselineRestore }: Parameters<typeof Sandbox>[0]) => {
    if (broken === 'answer') throw new Error('The sandbox stopped');
    const base = new Map<string, number>();
    const notRestored = [];
    for (const baseline of baselineRestore?.baselines ?? []) {
      const image = await bucket.get(baseline.r2Key).catch(() => null);
      if (!image) notRestored.push({ route: baseline.route, viewport: 1440, browser: 'chromium', reason: BASELINE_NOT_RESTORED });
      else base.set(shotKey(baseline), new Uint8Array(await image.arrayBuffer())[0]!);
    }
    for (const [page, byte] of base) {
      const isChosen = chosen.has(`${page} ${byte}`) || Boolean(checking && ownOf.get(checking)?.has(`${page} ${byte}`));
      unchosen ||= isChosen ? '' : `${say()}: ${checking ?? 'CI'} is compared with ${page} ${byte}, which nobody chose`;
    }
    const results: RunResult[] = [];
    const images: ReturnType<typeof image>[] = [];
    for (const { path, opens = path } of routes) {
      const looks = site.get(opens === new URL(url).pathname ? '/' : opens)!;
      const was = base.get(shotKey({ route: path, viewport: 1440, browser: 'chromium' }));
      if (!looks) {
        results.push({ ...result(path, 'error'), error: 'HTTP 500' });
        continue;
      }
      results.push(result(path, was === undefined ? 'new' : was === looks ? 'pass' : Math.abs(was - looks) > 5 ? 'regression' : 'changed'));
      if (was === looks) continue;
      if (was !== undefined) images.push(image(path, 'baseline', was), image(path, 'diff', 0));
      images.push(image(path, 'current', looks));
    }
    return { ...sandboxAnswer(results, images), notRestored };
  });

  /** Promise 3, for the results of one run. A monitor of the project knows the pages of the project. */
  function stayKnown(who: string, results: RunResult[]): void {
    const known = seen.get(who)!;
    for (const { route, status } of results) {
      const page = shotKey({ route, viewport: 1440, browser: 'chromium' });
      const isKnown = known.has(page) || (who === 'beside-ci' && seen.get('ci')!.has(page));
      if (status === 'new') expect(isKnown, `${say()}: ${route} is new again for ${who}`).toBe(false);
      if (status === 'error' || (status === 'new' && who === 'ci')) continue;
      known.add(page);
    }
  }
  const monitorOf = new Map<string, string>();
  /** Somebody answered about these pages of a run. */
  function answered(runId: string, shots: Array<{ route: string; viewport: number; browser: string }>): void {
    const monitorId = monitorOf.get(runId);
    for (const shot of shots) {
      if (monitorId) seen.get(monitorId)!.add(shotKey(shot));
      if (monitorId !== 'alone') seen.get('ci')!.add(shotKey(shot));
    }
  }

  const byteOf = (key: string): number | undefined => bucket.images.get(key)?.[0];

  async function ciRun(): Promise<{ id: string; conclusion: string }> {
    hour++;
    const id = `ci-${hour}`;
    runs.push(id);
    const { routes, opens } = pagesOfRun({ projectId: 'p', url: URL_OF_SITE }, opened.map((path) => ({ path })));
    await store.createRun(makeRun(id, { projectId: 'p', routes, createdAt: now().toISOString() }), bobIsThere && random() < 0.4 ? 'bob' : 'ann', {
      month: '2026-05', screenshots: 1, aiCalls: 0, allowAi: false, ...(opens ? { opens } : {}),
    });
    try {
      await executeRun(env, id, store);
    } catch (err) {
      // The queue sends it again, and the cron trigger ends it at last.
      if (!broken) throw err;
      return { id, conclusion: 'failure' };
    }
    expect(unchosen).toBe('');
    const done = (await store.getRun(id))!;
    stayKnown('ci', done.results ?? []);
    const { conclusion } = runVerdict(done);
    log.push(`${id} ${conclusion}`);
    return { id, conclusion };
  }

  async function check(id: string): Promise<{ status: string; runId?: string }> {
    hour++;
    checking = id;
    const { run } = await runMonitor(env, store, (await store.getMonitor(id))!, now(), async () => new Response('ok')).finally(() => (checking = undefined));
    expect(unchosen).toBe('');
    const results = (run.runId && (await store.getRun(run.runId))?.results) || [];
    const shots = run.runId ? await store.listScreenshots(run.runId) : [];
    if (run.runId) monitorOf.set(run.runId, id);
    stayKnown(id, results);
    for (const { route, status } of results) {
      if (status !== 'new' && status !== 'changed') continue;
      const shot = shots.find((s) => s.type === 'current' && s.route === route);
      if (shot) ownOf.set(id, (ownOf.get(id) ?? new Set()).add(`${shotKey(shot)} ${byteOf(shot.r2Key)}`));
    }
    if (run.runId) runs.push(run.runId);
    log.push(`check of ${id} ${run.status}`);
    return run;
  }

  /** Sends one of the forms of a run's page, and notes which pictures it named. False when the page has none that says yes. */
  async function sayYes(user: string, runId: string, choose: () => boolean): Promise<boolean> {
    const path = `/dashboard/runs/${runId}`;
    const forms = formsOf(await (await visit(user, path)).text());
    const isYes = ({ action }: OfferedForm['buttons'][number]) => action === `${path}/approve`;
    const form = forms.find(({ buttons }) => buttons.some(isYes));
    if (!form) return false;
    const ticked = form.choices.filter(choose);
    if (form.choices.length > 0 && ticked.length === 0) return false;
    const fields = ticked.map(({ name, value }): [string, string] => [name, value]);
    const res = await visit(user, `${path}/approve`, new URLSearchParams([...form.hidden, ...fields]));
    log.push(`${user} says yes to ${ticked.map(({ label }) => label).join('+') || 'all'} of ${runId}: ${res.status}`);
    // 200: the answer counts for some of the pages, and the page says which ones are still rejected.
    expect([200, 302, 409], say()).toContain(res.status);
    if (res.status === 409) return false;
    const shots = await store.listScreenshots(runId);
    const named = shots.filter((shot) => form.choices.length === 0 || ticked.some(({ value }) => value === shot.id)).map(shotKey);
    for (const shot of shots) if (shot.type === 'current' && named.includes(shotKey(shot))) chosen.add(`${shotKey(shot)} ${byteOf(shot.r2Key)}`);
    answered(runId, shots.filter((shot) => named.includes(shotKey(shot))));
    return true;
  }

  /** Takes back what was saved, or says no to one change. */
  async function sayNo(user: string, runId: string): Promise<void> {
    const path = `/dashboard/runs/${runId}`;
    const page = await visit(user, path);
    if (page.status !== 200) return; // Bob does not see the runs of a monitor without a project.
    const buttons = formsOf(await page.text()).flatMap((form) => form.buttons);
    const back = buttons.find(({ action }) => action.endsWith('/take-back'));
    const shots = await store.listScreenshots(runId);
    const diffs = shots.filter((shot) => shot.type === 'diff');
    const diff = diffs.length > 0 && (!back || random() < 0.7) ? pick(diffs) : undefined;
    const action = diff ? `${path}/diffs/${diff.id}/reject` : back?.action;
    if (!action) return;
    const others = shots.filter((shot) => !shot.leftOut && diff && shotKey(shot) !== shotKey(diff)).map(({ id }) => id);
    const { baselinesApproved } = (await store.getRun(runId))!;
    expect((await visit(user, action, {})).status, say()).toBe(302);
    log.push(`${user} says no to ${diff ? `${diff.route} of ` : ''}${runId}`);
    answered(runId, diff ? [diff] : shots.filter((shot) => !shot.leftOut));
    // A no to one page takes back only that page.
    if (!baselinesApproved || others.length === 0) return;
    expect((await store.getRun(runId))!.baselinesApproved, say()).toBe(true);
    const saved = (await store.listScreenshots(runId)).filter((shot) => !shot.leftOut).map(({ id }) => id);
    expect(saved, say()).toEqual(expect.arrayContaining(others));
  }

  const monitors = [
    makeMonitor({ id: 'beside-ci', projectId: 'p', url: URL_OF_SITE, routes: ['/', '/cart'] }),
    makeMonitor({ id: 'alone', url: URL_OF_SITE, routes: ['/', '/cart'] }),
  ];
  for (const monitor of monitors) await store.createMonitor(monitor);
  /** Mostly one of the last runs, as people answer about those. */
  const anyRun = (): string => pick(random() < 0.7 ? runs.slice(-2) : runs);

  /** The runs that the page of a monitor leads to. */
  const linkedRuns = async (id: string) => {
    const html = await (await visit('ann', `/dashboard/monitors/${id}`)).text();
    return [...new Set([...html.matchAll(/href="\/dashboard\/runs\/([^"/]+)"/g)].map(([, run]) => run!))];
  };

  async function getsToGreen(): Promise<void> {
    broken = '';
    for (const [path, looks] of site) if (!looks) site.set(path, 10);
    for (let tries = 0; ; tries++) {
      const { id, conclusion } = await ciRun();
      if (conclusion === 'success') break;
      expect(tries, `${say()}: CI stays ${conclusion}`).toBeLessThan(TRIES);
      expect(await sayYes('ann', id, () => true), `${say()}: no form for ${id}`).toBe(true);
    }
    for (const { id } of monitors) {
      for (let tries = 0; ; tries++) {
        const { status } = await check(id);
        const html = await (await visit('ann', `/dashboard/monitors/${id}`)).text();
        if (status === 'passed' && !html.includes('not compared')) break;
        expect(tries, `${say()}: ${id} stays ${status}`).toBeLessThan(TRIES);
        // What the page says is wrong has to lead to a run with a form.
        if (status === 'error') expect(html, say()).toMatch(/The last check failed|not compared until/);
        const [first] = await linkedRuns(id);
        expect(first && (await sayYes('ann', first, () => true)), `${say()}: no form for ${id}`).toBe(true);
      }
    }
  }

  /** Something happens to the site, the settings or the storage. */
  async function change(): Promise<void> {
    const dice = random();
    if (dice < 0.45) {
      // Hardly ever a look that a page had before, so that a picture nobody chose is told from one that somebody did.
      for (const path of [pick(opened), pick(opened)]) {
        const before = site.get(path)!;
        site.set(path, random() < 0.15 ? 0 : before && random() < 0.3 ? Math.min(255, before + 2) : 10 + Math.floor(random() * 240));
        log.push(`${path} looks like ${site.get(path)}`);
      }
    } else if (dice < 0.65) {
      const key = pick([...bucket.images.keys()]);
      bucket.images.delete(key);
      log.push(`${key} is gone`);
    } else if (dice < 0.85) {
      opened = ['/', ...PAGES.slice(1).filter(() => random() < 0.6)];
      for (const { id } of monitors) if (random() < 0.7) await store.updateMonitor(id, { routes: opened });
      log.push(`pages are ${opened.join(' ')}`);
    } else {
      broken = pick(['read', 'write', 'head', 'answer'] as const);
      log.push(`${broken} fails`);
    }
  }

  /** Baselines go without anybody saying a word about them. */
  async function lose(): Promise<void> {
    const dice = random();
    if (dice < 0.45) {
      const id = anyRun();
      const owner = await store.getRunOwner(id);
      if (!owner) return;
      await deleteRunImages(store, getScreenshotStore(env.SCREENSHOTS), owner, id);
      await store.deleteRun(id, owner);
      runs.splice(runs.indexOf(id), 1);
      log.push(`${id} is deleted`);
    } else if (dice < 0.8) {
      await store.pruneMonitorRuns('ann', new Date(Date.UTC(2026, 4, 1, hour - Math.floor(random() * 4))).toISOString());
      log.push('old history goes');
    } else if (bobIsThere) {
      expect(await store.eraseAccount('bob', getScreenshotStore(env.SCREENSHOTS))).toMatchObject({ erased: true });
      bobIsThere = false;
      log.push('bob is erased');
    }
  }

  await getsToGreen();
  for (let step = 0; step < STEPS; step++) {
    hour++;
    const user = random() < 0.7 || !bobIsThere ? 'ann' : 'bob';
    const dice = random();
    if (dice < 0.4) {
      await change();
      if (random() < 0.7) await (random() < 0.6 ? ciRun() : check(pick(monitors).id));
      broken = '';
    } else if (dice < 0.5) await ciRun();
    else if (dice < 0.6) await check(pick(monitors).id);
    else if (dice < 0.79) await sayYes(user, anyRun(), () => random() < 0.6);
    else if (dice < 0.89) await sayNo(user, anyRun());
    else if (dice < 0.96) await lose();
    else await getsToGreen();
  }
  await getsToGreen();
}

describe('a person can always get to green, and nothing is saved that nobody chose', () => {
  it(`in ${SEQUENCES} random histories`, { timeout: 180_000 }, async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(Date.UTC(2026, 4, 1)));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (let seed = 1; seed <= SEQUENCES; seed++) await play(seed);
  });
});
