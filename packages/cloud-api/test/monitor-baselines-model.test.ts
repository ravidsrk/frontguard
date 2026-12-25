/**
 * Random histories of a monitor, against a model that is simple enough to be read as the rule.
 * For each page, a check is compared with the newest picture of a run a reviewer accepted, or else
 * with the newest one of a check that passed, or else of one in which another page failed. If that was a regression,
 * only the first picture of a page counts. With a fixed baseline it is the oldest of these instead. A picture
 * is out while its last answer is no, or while it has no answer and the one it was compared with is out.
 * After a no to a page, a picture that differs from what it was compared with, or was compared with nothing,
 * is out until somebody says yes to it. That ends with a check in which the page did not differ, or with a yes to the page.
 * Until then a check in which nothing else is wrong is an error, when there is no other picture of that page.
 * An answer to a whole run is an answer to each of its differences. A yes counts unless a no of another reviewer to the
 * same page, or to the whole run, stands. A yes that does not count takes back the own no it is about. Once every difference has an answer, the accepted ones are saved, in any order.
 * A yes saves only what it names: one to the differences saves no page without a difference, and one to the whole run
 * saves no page that was not compared unless that was asked for. The others stay as they were and can be saved later.
 * A no to one page of an approved run takes only that page back.
 * A page is new once. When it was compared, or somebody answered about it, and nothing is left to compare it with, it
 * is not compared, and its picture is out until somebody says yes, whatever took the baselines away.
 */
import { afterEach, describe as describeBase, expect, it, vi } from 'vitest';
import { approveRun, rejectRun } from '../src/approve-run.js';
import { hashKey } from '../src/auth/keys.js';
import { getMemoryStore, resetMemoryStore, type Bindings } from '../src/db/factory.js';
import type { Store } from '../src/db/store.js';
import { app } from '../src/index.js';
import { deleteLeftoverMonitorRuns } from '../src/monitor-cleanup.js';
import { executeRun } from '../src/run-pipeline.js';
import { apiRateLimiter } from '../src/rate-limit.js';
import { runMonitor } from '../src/scheduler.js';
import type { RunResult } from '../src/types.js';
import { browserFor, image, makeMonitor, makeRun, MemoryBucket, result, sandboxAnswer, SESSION_SECRET, setupApp } from './helpers/d1-app.js';
import { press } from './helpers/forms.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const executeInSandbox = vi.hoisted(() => vi.fn());
vi.mock('../src/daytona-runner.js', async (original) => ({ ...(await original<object>()), executeInSandbox }));
const describe = nodeSqliteAvailable ? describeBase : describeBase.skip;
afterEach(() => void vi.useRealTimers());

const STEPS = 30;

/** The same numbers for the same seed, so that a failure can be repeated. */
function randomFrom(seed: number): () => number {
  let state = seed * 2654435761;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

const PAGES = ['/', '/x'] as const;
type Page = (typeof PAGES)[number];

interface Picture {
  byte: number;
  /** The last answer about this picture, by itself or with its whole run, or that it needs a yes. */
  answer?: 'yes' | 'no' | 'needed';
  comparedWith?: Picture;
  /** The page was new. */
  first?: boolean;
  /** Whether the picture it was compared with was out when that one was deleted. */
  inherited?: boolean;
}

interface Taken {
  runId: string;
  at: number;
  /** `project` is a run of the project, not a check. */
  kind: 'passed' | 'error' | 'regression' | 'project';
  pictures: Partial<Record<Page, Picture>>;
  /** Pages with a difference to answer about. */
  diffs: Page[];
  /** Pages that waited for a yes and had nothing to be compared with. */
  notCompared: Page[];
  /** The pages that the approval of the run made baselines. */
  saved: Set<Page>;
  /** The answers given to single differences, oldest first. */
  decisions: Array<{ page: Page; decision: 'accepted' | 'rejected'; by: string }>;
  /** The answers given to the whole run, oldest first. */
  reviews: Array<{ decision: 'accepted' | 'rejected'; by: string }>;
  accepted: boolean;
}

const pagesOf = (run: Taken) => Object.keys(run.pictures) as Page[];
const isOut = (p: Picture): boolean =>
  p.answer ? p.answer !== 'yes' : p.comparedWith ? isOut(p.comparedWith) : Boolean(p.inherited);

class Model {
  runs: Taken[] = [];
  /** Pages of the monitor that somebody said no to. */
  waiting = new Set<Page>();
  /** Pages that are not new any more. The monitor of a project knows those of the project too. */
  known = new Set<Page>();
  knownInProject = new Set<Page>();
  constructor(private readonly inProject: boolean, private readonly fixed: boolean) {}
  isKnown(page: Page) {
    return this.known.has(page) || (this.inProject && this.knownInProject.has(page));
  }
  private newest(which: (run: Taken) => boolean) {
    return this.runs.filter(which).sort((a, b) => b.at - a.at)[0];
  }
  /** What is left to compare with when nobody accepted anything. */
  private good(page: Page) {
    const usable = (counts: (kind: Taken['kind'], picture: Picture) => boolean) =>
      this.newest(({ kind, pictures: { [page]: picture } }) => picture !== undefined && counts(kind, picture) && !isOut(picture));
    if (this.fixed) {
      const isGood = ({ kind, pictures: { [page]: p } }: Taken) => p && !isOut(p) && (kind === 'passed' || kind === 'error' || (kind === 'regression' && p.first));
      return this.runs.filter(isGood).sort((a, b) => a.at - b.at)[0];
    }
    return usable((kind) => kind === 'passed') ?? usable((kind, { first }) => kind === 'error' || (kind === 'regression' && Boolean(first)));
  }
  baseline(page: Page): Picture | undefined {
    return (this.newest((run) => run.saved.has(page)) ?? this.good(page))?.pictures[page];
  }
  answer(run: Taken, pages: Page[], answer: 'yes' | 'no') {
    for (const page of pages) {
      run.pictures[page]!.answer = answer;
      if (run.kind !== 'project') this.known.add(page);
      if (this.inProject) this.knownInProject.add(page);
      if (answer === 'yes') this.waiting.delete(page);
      // A run of the project says nothing about the monitor unless it was its baseline.
      else if (run.kind !== 'project' || run.saved.has(page)) this.waiting.add(page);
    }
  }
  /** An answer to a run that is about these pages. */
  answerAll(run: Taken, answer: 'yes' | 'no', by: string, pages = pagesOf(run)) {
    const decision = answer === 'yes' ? 'accepted' : 'rejected';
    this.answer(run, pages, answer);
    run.reviews.push({ decision, by });
    for (const page of run.diffs) if (pages.includes(page)) run.decisions.push({ page, decision, by });
    if (answer === 'yes') for (const page of pages) run.saved.add(page);
    else run.saved.clear();
    run.accepted = answer === 'yes';
  }
  /** Once every difference has an answer, the accepted ones that are no baselines yet are saved, for `by` or whoever accepted last. */
  saveAccepted(run: Taken, by?: string) {
    const last = (page: Page) => run.decisions.findLast((d) => d.page === page);
    if (!run.diffs.every(last)) return;
    const accepted = run.diffs.filter((page) => last(page)!.decision === 'accepted');
    const unsaved = accepted.filter((page) => !run.saved.has(page));
    if (by ? accepted.length === 0 : unsaved.length === 0) return;
    const reviewer = by ?? run.decisions.findLast((d) => unsaved.includes(d.page) && last(d.page) === d)!.by;
    if (!by && this.blocked(run, reviewer, accepted)) return;
    this.answer(run, accepted, 'yes');
    run.reviews.push({ decision: 'accepted', by: reviewer });
    for (const page of accepted) run.saved.add(page);
    run.accepted = true;
  }
  /** Whether a no of somebody else to the run or to one of these pages stands. */
  blocked(run: Taken, by: string, pages: Page[]) {
    const others = new Set([...run.decisions, ...run.reviews].map((d) => d.by).filter((other) => other !== by));
    return [...others].some((other) =>
      run.reviews.findLast((d) => d.by === other)?.decision === 'rejected' ||
      pages.some((page) => run.decisions.findLast((d) => d.by === other && d.page === page)?.decision === 'rejected'));
  }
  /** A yes to these pages that another no holds back still takes back what this person said. */
  takeBack(run: Taken, by: string, pages: Page[]) {
    const saysNo = (list: Array<{ decision: string }>) => list.at(-1)?.decision === 'rejected';
    const about = (page: Page) => run.decisions.filter((d) => d.by === by && d.page === page);
    const held = pages.filter((page) => run.diffs.includes(page) && this.blocked(run, by, [page]));
    const said = held.filter((page) => saysNo(about(page)));
    const noToRun = saysNo(run.reviews.filter((d) => d.by === by));
    if (said.length === 0 && !(noToRun && (held.length > 0 || this.blocked(run, by, [])))) return;
    run.reviews = run.reviews.filter((d) => d.by !== by || d.decision !== 'rejected');
    run.decisions = run.decisions.filter((d) => d.by !== by || d.decision !== 'rejected' || !said.includes(d.page));
  }
  forget(gone: Taken[]) {
    const pictures = new Set(gone.flatMap((run) => Object.values(run.pictures)));
    for (const next of this.runs.flatMap((run) => Object.values(run.pictures))) {
      if (!next.comparedWith || !pictures.has(next.comparedWith)) continue;
      next.inherited = isOut(next.comparedWith);
      next.comparedWith = undefined;
    }
    this.runs = this.runs.filter((run) => !gone.includes(run));
  }
  prune(before: number) {
    const kept = PAGES.map((page) => this.good(page));
    this.forget(this.runs.filter((run) => run.kind !== 'project' && run.at < before && !run.accepted && !kept.includes(run)));
  }
}

type App = { store: Store; env: Bindings & { DAYTONA_API_KEY: string }; bucket: MemoryBucket };

async function setup(kind: 'd1' | 'memory'): Promise<App> {
  if (kind === 'd1') {
    const ctx = await setupApp();
    await ctx.store.updateMemberRole('t', 'bob', 'admin');
    for (const id of ['ann', 'bob']) {
      await ctx.store.createApiKey({ keyHash: await hashKey(`fg_${id}`), userId: id, name: 'k', createdAt: '2026-01-01T00:00:00Z' });
    }
    return { ...ctx, env: { ...ctx.env, ENVIRONMENT: 'production' } };
  }
  resetMemoryStore();
  const store = getMemoryStore();
  const bucket = new MemoryBucket();
  const createdAt = '2026-01-01T00:00:00Z';
  for (const id of ['ann', 'bob']) await store.createUser({ id, plan: 'business', createdAt });
  await store.createTeam({ id: 't', name: 'Acme', plan: 'business', createdAt }, 'ann');
  await store.addMember({ teamId: 't', userId: 'bob', role: 'admin', createdAt });
  await store.createProject({ id: 'p', teamId: 't', name: 'shop', createdAt });
  return { store, bucket, env: { SCREENSHOTS: bucket, DAYTONA_API_KEY: 'k', DASHBOARD_SESSION_SECRET: SESSION_SECRET } as unknown as App['env'] };
}

async function play(kind: 'd1' | 'memory', seed: number, fixed: boolean): Promise<void> {
  apiRateLimiter.reset();
  const random = randomFrom(seed);
  const pick = <T>(from: readonly T[]): T | undefined => from[Math.floor(random() * from.length)];
  const inProject = seed % 2 === 0;
  const { store, env, bucket } = await setup(kind);
  if (fixed) env.FRONTGUARD_MONITOR_FIXED_BASELINE = '1';
  const visit = browserFor(env);
  await store.createMonitor(makeMonitor({ routes: [...PAGES], ...(inProject ? { projectId: 'p' } : {}) }));
  const model = new Model(inProject, fixed);
  const log: string[] = [];
  let hour = 0;
  let byte = 0;
  let bobIsThere = true;
  const now = () => new Date(Date.UTC(2026, 4, 1, hour));
  const nameOf = (run: Taken) => `#${Object.values(run.pictures).map((p) => p.byte).join('+')}`;

  /** One check, and whether it was given the pictures the model expects. */
  async function check(outcome: 'same' | 'down' | 'passed' | 'error' | 'regression'): Promise<void> {
    vi.setSystemTime(new Date(Date.UTC(2026, 4, 1, ++hour)));
    const before = Object.fromEntries(PAGES.map((page) => [page, model.baseline(page)])) as Record<Page, Picture | undefined>;
    const changed: Page[] = outcome === 'same' || outcome === 'down' ? [] : outcome !== 'error' && random() < 0.6 ? [...PAGES] : ['/'];
    const results: RunResult[] = PAGES.map((page) => {
      if (outcome === 'down' || (page === '/x' && outcome === 'error')) return result(page, 'error');
      if (!changed.includes(page)) return result(page, 'pass');
      if (!before[page]) return result(page, 'new');
      return result(page, page === '/' && outcome === 'regression' ? 'regression' : 'changed');
    });
    const isLost = (page: Page) => !before[page] && model.isKnown(page);
    const pictures: Taken['pictures'] = {};
    const images = changed.flatMap((page) => {
      const held = model.waiting.has(page) || isLost(page);
      pictures[page] = { byte: ++byte, comparedWith: before[page], ...(held ? { answer: 'needed' } : {}), first: !before[page] && !isLost(page) };
      const old = before[page];
      return [...(old ? [image(page, 'baseline', old.byte), image(page, 'diff', 0)] : []), image(page, 'current', byte)];
    });
    executeInSandbox.mockResolvedValue(sandboxAnswer(results, images));
    const { run } = await runMonitor(env, store, (await store.getMonitor('m'))!, now(), async () => new Response('ok'));
    const given: Array<{ route: string; r2Key: string }> = executeInSandbox.mock.lastCall![0].baselineRestore?.baselines ?? [];
    // A page that is not new is not compared with nothing: that is an error until somebody says yes to a picture of it.
    const lost = PAGES.some(isLost);
    const ended = outcome === 'passed' && lost ? 'error' : outcome;
    const taken: Taken = {
      runId: run.runId!, at: hour, kind: ended as Taken['kind'], pictures, diffs: changed.filter((page) => before[page]),
      notCompared: changed.filter(isLost), saved: new Set(), decisions: [], reviews: [], accepted: false,
    };
    log.push(`${outcome}${changed.length ? ` ${nameOf(taken)}` : ''}`);
    const say = `${kind}, seed ${seed}: ${log.join(', ')}`;
    expect(Object.fromEntries(given.map((b) => [b.route, bucket.images.get(b.r2Key)![0]])), say).toEqual(
      Object.fromEntries(PAGES.flatMap((page) => (before[page] ? [[page, before[page].byte]] : []))),
    );
    for (const page of PAGES) if (before[page] || pictures[page]?.first) model.known.add(page);
    for (const { route, status } of results) if (status === 'pass' && before[route as Page]) model.waiting.delete(route as Page);
    if (changed.length === 0) return;
    expect(run.status, say).toBe(ended);
    model.runs.push(taken);
  }

  async function projectRun(): Promise<void> {
    const runId = `project-${++byte}`;
    // The sandbox calls the page new although the project knows it, so nothing was compared.
    const notCompared = model.knownInProject.has('/') ? (['/'] as const).slice() : [];
    executeInSandbox.mockResolvedValue(sandboxAnswer([result('/', 'new')], [image('/', 'current', byte)]));
    await store.createRun(makeRun(runId, { projectId: 'p', createdAt: now().toISOString() }), 'ann');
    await executeRun(env, runId, store);
    model.runs.push({ runId, at: hour, kind: 'project', pictures: { '/': { byte } }, diffs: [], notCompared, saved: new Set(), decisions: [], reviews: [], accepted: false });
    log.push(`project run #${byte}`);
  }

  const isApproved = async (run: Taken) => Boolean((await store.getRun(run.runId))!.baselinesApproved);
  const diffId = async (run: Taken, page: Page) =>
    (await store.listScreenshots(run.runId)).find((s) => s.type === 'diff' && s.route === page)!.id;
  /** What Slack, GitHub and the command line call. */
  const api = (by: string, path: string, body: unknown = {}) =>
    app.request(path, { method: 'POST', headers: { Authorization: `Bearer fg_${by}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, env);
  const teamReview = (by: string, run: Taken, status: string, options = {}) => api(by, `/v1/teams/t/projects/p/runs/${run.runId}/review`, { status, ...options });

  /** Who still says no to what. */
  async function expectSameRejections(run: Taken): Promise<void> {
    const pageOfShot = new Map((await store.listScreenshots(run.runId)).map(({ id, route }) => [id, route]));
    const stored = (await store.listScreenshotDecisions(run.runId)).filter((d) => d.decision === 'rejected').map((d) => `${d.userId} ${pageOfShot.get(d.screenshotId)}`);
    expect(stored.sort(), log.join(', ')).toEqual(run.decisions.filter((d) => d.decision === 'rejected').map((d) => `${d.by} ${d.page}`).sort());
    const reviews = (await store.listApprovals(run.runId)).filter((r) => r.status === 'rejected').map((r) => r.reviewerUserId);
    expect(reviews.sort(), log.join(', ')).toEqual(run.reviews.filter((r) => r.decision === 'rejected').map((r) => r.by).sort());
  }

  async function accept(run: Taken, by: string): Promise<void> {
    const ways = ['store', 'dashboard', ...(kind === 'd1' ? ['api', ...(inProject ? ['team'] : [])] : [])] as const;
    const way = pick(ways)!;
    const saveNotCompared = way === 'dashboard' || random() < 0.5;
    const wanted = pagesOf(run).filter((page) => saveNotCompared || !run.notCompared.includes(page));
    // The dashboard names each page, so it is refused as a whole. The others save what nobody else said no to.
    const pages = way === 'dashboard' ? wanted : wanted.filter((page) => !model.blocked({ ...run, reviews: [] }, by, [page]));
    if (way === 'store') await approveRun(store, (await store.getRun(run.runId))!, by, { saveNotCompared });
    else if (way === 'api') await api(by, `/v1/baselines/${run.runId}/approve`, { saveNotCompared });
    else if (way === 'team') await teamReview(by, run, 'approved', { saveNotCompared });
    else await press(visit, by, `/dashboard/runs/${run.runId}`, run.diffs.length ? 'Accept selected' : 'Save as baselines');
    const allowed = pages.length > 0 && !model.blocked(run, by, pages);
    model.takeBack(run, by, wanted);
    log.push(`${by} ${allowed ? 'accepts' : 'may not accept'} ${pages.join('+')} of ${nameOf(run)} (${way})`);
    expect(await isApproved(run), log.join(', ')).toBe(run.accepted || allowed);
    if (allowed) model.answerAll(run, 'yes', by, pages);
    await expectSameRejections(run);
  }

  async function reject(run: Taken, by: string): Promise<void> {
    const ways = ['store', ...(run.accepted ? ['dashboard'] : []), ...(kind === 'd1' && inProject ? ['team'] : [])] as const;
    const way = pick(ways)!;
    if (way === 'store') await rejectRun(store, (await store.getRun(run.runId))!, by);
    else if (way === 'team') expect((await teamReview(by, run, 'rejected')).status).toBe(201);
    else {
      const res = await visit(by, `/dashboard/runs/${run.runId}/take-back`, {});
      expect(res.status, await res.text()).toBe(302);
    }
    model.answerAll(run, 'no', by, way === 'dashboard' ? [...run.saved] : pagesOf(run));
    log.push(`${by} rejects ${nameOf(run)} (${way})`);
  }

  /** "Yes, keep it" or "No, it's a bug" for one page. */
  async function answerOne(run: Taken, page: Page, decision: 'accepted' | 'rejected', by: string): Promise<void> {
    const path = `/dashboard/runs/${run.runId}`;
    const id = await diffId(run, page);
    const res = await (decision === 'accepted' && random() < 0.3
      ? visit(by, `${path}/approve`, { diff_ids: id })
      : visit(by, `${path}/diffs/${id}/${decision === 'accepted' ? 'accept' : 'reject'}`, {}));
    log.push(`${by} says ${decision} to ${page} of ${nameOf(run)}`);
    const refused = decision === 'accepted' && model.blocked(run, by, [page]);
    expect(refused ? [409] : [200, 302], log.join(', ')).toContain(res.status);
    if (refused) {
      model.takeBack(run, by, [page]);
      return expectSameRejections(run);
    }
    run.decisions.push({ page, decision, by });
    model.answer(run, [page], decision === 'accepted' ? 'yes' : 'no');
    if (decision === 'rejected' && run.saved.has(page)) {
      run.saved.delete(page);
      run.accepted = run.saved.size > 0;
    }
    model.saveAccepted(run, decision === 'accepted' ? by : undefined);
    expect(await isApproved(run), log.join(', ')).toBe(run.accepted);
  }

  for (let step = 0; step < STEPS; step++) {
    vi.setSystemTime(new Date(Date.UTC(2026, 4, 1, ++hour)));
    const dice = random();
    const reviewer = bobIsThere && inProject && random() < 0.5 ? 'bob' : 'ann';
    const any = pick(model.runs);
    if (dice < 0.35) {
      await check(model.baseline('/') ? pick(['passed', 'passed', 'error', 'regression'] as const)! : pick(['passed', 'error'] as const)!);
    } else if (dice < 0.42 && inProject) {
      await projectRun();
    } else if (dice < 0.53 && any && pagesOf(any).some((page) => !any.saved.has(page))) {
      await accept(any, reviewer);
    } else if (dice < 0.66) {
      const run = pick(model.runs.filter((r) => r.accepted)) ?? any;
      if (run) await reject(run, reviewer);
    } else if (dice < 0.82) {
      const run = pick(model.runs.filter((r) => r.diffs.length > 0));
      if (run) await answerOne(run, pick(run.diffs)!, random() < 0.6 ? 'rejected' : 'accepted', reviewer);
    } else if (dice < 0.89 && any) {
      for (const key of [...bucket.images.keys()]) if (key.includes(`/${any.runId}/`)) bucket.images.delete(key);
      await store.deleteRun(any.runId, 'ann');
      log.push(`run ${nameOf(any)} is deleted`);
      model.forget([any]);
    } else if (dice < 0.96) {
      const before = Math.floor(random() * (hour + 2));
      await store.pruneMonitorRuns('ann', new Date(Date.UTC(2026, 4, 1, before)).toISOString(), fixed);
      model.prune(before);
      await deleteLeftoverMonitorRuns(env, store, new Date(Date.UTC(2028, 0, 1)));
      log.push(`history before hour ${before} goes`);
    } else if (bobIsThere) {
      expect(await store.eraseAccount('bob')).toMatchObject({ erased: true });
      bobIsThere = false;
      for (const run of model.runs) {
        run.decisions = run.decisions.filter((d) => d.by !== 'bob');
        run.reviews = run.reviews.filter((d) => d.by !== 'bob');
      }
      log.push('bob is erased');
    }
    // Only the first of these ends the wait for a yes.
    await check(random() < 0.2 ? 'same' : 'down');
  }
}

describe.each([['d1', 40, false], ['memory', 400, false], ['d1', 40, true], ['memory', 400, true]] as const)('the baseline of a monitor in any history (%s, %i, fixed: %s)', (kind, sequences, fixed) => {
  it(`is what the model says in ${sequences} random ones`, { timeout: 120_000 }, async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (let seed = 1; seed <= sequences; seed++) await play(kind, seed, fixed);
  });
});
