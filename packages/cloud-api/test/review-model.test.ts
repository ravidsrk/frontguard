/**
 * Random reviews of one run by several people whose roles change, against the rule in words:
 *
 * 1. A person says yes or no to a page. Of each person, only the last word about a page counts, and only while they may review.
 * 2. A no takes the page out of the baselines. An answer to a whole run is one to each page that it is about.
 * 3. A yes to a page of which another person's no counts is refused. It still turns the own no to such a page into a yes.
 *    The other pages that the person named, or the rest of the whole run, get the yes all the same.
 * 4. A yes to a page without a difference, or to a whole run, saves the pages at once.
 * 5. After each yes, refused or not, and after each no to one page, once every changed page with a new picture is saved or has an answer that counts, the changed pages
 *    with a yes and without a no are saved.
 * 6. A saved page stays saved until somebody says no to it, whoever comes or goes.
 * 7. A page whose new picture was not stored cannot get a yes and is never saved.
 *
 * Two answers at the same moment end like one after the other. Only "Take back" is about what was saved when it was pressed.
 */
import { describe, expect, it } from 'vitest';
import { acceptDifferences, approveRun, rejectDifference, rejectRun } from '../src/approve-run.js';
import { InMemoryStore, type Store } from '../src/db/store.js';
import { answerByShot, answerTo, readAnswers } from '../src/page-answers.js';
import { askedAbout, isSaved, picturesOfRun } from '../src/run-pictures.js';
import { makeRun, result, setupApp } from './helpers/d1-app.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const CHANGED = ['/a', '/b', '/c', '/no-picture'];
const PAGES = [...CHANGED, '/new', '/not-compared'];
const PEOPLE = ['ann', 'bob', 'eve'];
const STEPS = 14;
const at = '2026-01-01T00:00:00Z';

type Act =
  | { how: 'yes' | 'no'; by: string; pages: string[] }
  | { how: 'yes to all' | 'no to all'; by: string; notComparedToo?: boolean }
  | { how: 'take back'; by: string };

class Rule {
  says = new Map<string, 'yes' | 'no'>();
  saved = new Set<string>();
  constructor(private readonly may: ReadonlySet<string>) {}
  copy(): Rule {
    const copy = new Rule(this.may);
    copy.says = new Map(this.says);
    copy.saved = new Set(this.saved);
    return copy;
  }
  answer(page: string): 'yes' | 'no' | undefined {
    const words = [...this.may].map((who) => this.says.get(`${who} ${page}`));
    return words.includes('no') ? 'no' : words.includes('yes') ? 'yes' : undefined;
  }
  private isRefused = (page: string, by: string) => [...this.may].some((who) => who !== by && this.says.get(`${who} ${page}`) === 'no');
  private save(pages: string[]) {
    for (const page of pages) this.saved.add(page);
  }
  private settle() {
    if (CHANGED.every((page) => page === '/no-picture' || this.saved.has(page) || this.answer(page))) this.save(CHANGED.filter((page) => this.answer(page) === 'yes'));
  }
  do(act: Act, toTakeBack: ReadonlySet<string> = this.saved): void {
    const { how, by } = act;
    if (how === 'no' || how === 'no to all' || how === 'take back') {
      for (const page of how === 'no' ? act.pages : how === 'no to all' ? PAGES : [...toTakeBack]) {
        this.says.set(`${by} ${page}`, 'no');
        this.saved.delete(page);
      }
      if (how === 'no') this.settle();
      return;
    }
    const named = how === 'yes' ? act.pages : PAGES.filter((page) => act.notComparedToo || page !== '/not-compared');
    const wanted = named.filter((page) => page !== '/no-picture');
    const refused = wanted.filter((page) => this.isRefused(page, by));
    for (const page of refused) if (this.says.get(`${by} ${page}`) === 'no') this.says.set(`${by} ${page}`, 'yes');
    const given = wanted.filter((page) => !refused.includes(page));
    for (const page of given) this.says.set(`${by} ${page}`, 'yes');
    this.save(how === 'yes' ? given.filter((page) => !CHANGED.includes(page)) : given);
    this.settle();
  }
  key = () => JSON.stringify([[...this.says].sort(), [...this.saved].sort()]);
  state = () => PAGES.map((page) => `${page} ${this.saved.has(page) ? 'saved' : (this.answer(page) ?? 'open')}`).join(', ');
}

function randomFrom(seed: number): () => number {
  let state = seed * 2654435761;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** The same store, whose every call takes a while, so that two answers overlap in all ways. */
const slow = (store: Store, random: () => number): Store =>
  new Proxy(store, {
    get(target, name) {
      const value = Reflect.get(target, name) as unknown;
      if (typeof value !== 'function') return value;
      const wait = async () => {
        for (let i = Math.floor(random() * 4); i > 0; i--) await new Promise((done) => setImmediate(done));
      };
      return async (...args: unknown[]) => {
        await wait();
        const answer = await (value as (...given: unknown[]) => Promise<unknown>).apply(target, args);
        await wait();
        return answer;
      };
    },
  });

async function newRun(kind: string): Promise<Store> {
  let store: Store;
  if (kind === 'd1') store = (await setupApp()).store;
  else {
    store = new InMemoryStore();
    for (const id of PEOPLE) await store.createUser({ id, plan: 'business', createdAt: at });
    await store.createTeam({ id: 't', name: 'Acme', plan: 'business', createdAt: at }, 'ann');
    await store.addMember({ teamId: 't', userId: 'bob', role: 'member', createdAt: at });
    await store.createProject({ id: 'p', teamId: 't', name: 'shop', createdAt: at });
  }
  await store.updateMemberRole('t', 'bob', 'admin');
  await store.addMember({ teamId: 't', userId: 'eve', role: 'member', reviewer: true, createdAt: at });
  const results = PAGES.map((page) => result(page, page === '/new' ? 'new' : page === '/not-compared' ? 'error' : 'changed'));
  await store.createRun(makeRun('r', { status: 'completed', projectId: 'p', routes: PAGES.map((path) => ({ path })), results }), 'ann');
  for (const page of PAGES) {
    const types = page === '/no-picture' ? ['baseline', 'diff'] : CHANGED.includes(page) ? ['baseline', 'current', 'diff'] : ['current'];
    for (const type of types as Array<'baseline' | 'current' | 'diff'>) {
      await store.addScreenshot({ id: `${type} ${page}`, runId: 'r', route: page, viewport: 1440, browser: 'chromium', type, r2Key: `${type} ${page}`, createdAt: at });
    }
  }
  return store;
}

async function perform(store: Store, act: Act): Promise<void> {
  const run = structuredClone((await store.getRun('r'))!);
  const pages = picturesOfRun(run, await store.listScreenshots('r'));
  const asked = (route: string) => askedAbout(pages.find(({ shots }) => shots[0]!.route === route)!);
  if (act.how === 'yes to all') await approveRun(store, run, act.by, { saveNotCompared: act.notComparedToo });
  else if (act.how === 'no to all') await rejectRun(store, run, act.by);
  else if (act.how === 'take back') await (run.baselinesApproved && rejectRun(store, run, act.by, { onlySaved: true }));
  else if (act.how === 'no') await rejectDifference(store, run, asked(act.pages[0]!), act.by);
  else {
    const shots = act.pages.map(asked);
    await acceptDifferences(store, run, shots.filter(({ type }) => type === 'diff'), act.by, shots.filter(({ type }) => type !== 'diff'));
  }
}

async function stateOf(store: Store): Promise<string> {
  const run = await store.getRun('r');
  const byShot = answerByShot((await readAnswers(store, 'r')).counting);
  const pages = picturesOfRun(run, await store.listScreenshots('r'));
  const words = { accepted: 'yes', rejected: 'no' } as const;
  return PAGES.map((route) => {
    const page = pages.find(({ shots }) => shots[0]!.route === route)!;
    const answer = answerTo(run, page, byShot);
    return `${route} ${isSaved(run, page) ? 'saved' : answer ? words[answer] : 'open'}`;
  }).join(', ');
}

/** How often the histories came to what they are for. */
const reached = { 'no to a page, yes to another': 0, 'yes of somebody who left': 0, 'two who said no': 0, 'two at once': 0 };

async function play(kind: string, seed: number): Promise<void> {
  const random = randomFrom(seed);
  const pick = <T>(from: readonly T[]): T => from[Math.floor(random() * from.length)]!;
  const store = await newRun(kind);
  const may = new Set(PEOPLE);
  /** What can be true. After two answers at once, only a later step can show which was first. */
  let rules = [new Rule(may)];
  const log: string[] = [];
  const draw = (): Act => {
    const by = pick([...may]);
    const dice = random();
    if (dice < 0.4) return { how: 'yes', by, pages: random() < 0.7 ? [pick(PAGES)] : PAGES.filter(() => random() < 0.4).concat(pick(PAGES)).filter((page, i, all) => all.indexOf(page) === i) };
    if (dice < 0.75) return { how: 'no', by, pages: [pick(CHANGED)] };
    if (dice < 0.85) return { how: 'yes to all', by, notComparedToo: random() < 0.5 };
    return { how: dice < 0.92 ? 'no to all' : 'take back', by };
  };
  for (let step = 0; step < STEPS; step++) {
    const who = pick(['bob', 'eve']);
    const [rule] = rules as [Rule];
    if (random() < 0.2) {
      if (may.has(who)) {
        if (random() < 0.5) await store.removeMember('t', who);
        else {
          await store.updateMemberRole('t', who, 'member');
          await store.setReviewer('t', who, false);
        }
        may.delete(who);
        if (PAGES.some((page) => rule.says.get(`${who} ${page}`) === 'yes' && !rule.saved.has(page))) reached['yes of somebody who left']++;
        log.push(`${who} may not review`);
      } else {
        await store.removeMember('t', who);
        await store.addMember({ teamId: 't', userId: who, role: 'admin', createdAt: at });
        may.add(who);
        log.push(`${who} may review`);
      }
    } else {
      const acts = random() < 0.3 ? [draw(), draw()] : [draw()];
      log.push(acts.map((act) => JSON.stringify(act)).join(' and at once '));
      for (const { by } of acts) {
        const words = PAGES.map((page) => rule.says.get(`${by} ${page}`));
        if (words.includes('no') && words.includes('yes')) reached['no to a page, yes to another']++;
      }
      if (PAGES.some((page) => [...may].filter((by) => rule.says.get(`${by} ${page}`) === 'no').length > 1)) reached['two who said no']++;
      if (acts.length > 1) reached['two at once']++;
      const used = acts.length > 1 ? slow(store, random) : store;
      await Promise.all(acts.map((act) => perform(used, act)));
      const orders = acts.length > 1 ? [acts, [...acts].reverse()] : [acts];
      rules = rules.flatMap((before) => orders.flatMap((order) => [undefined, before.saved].map((saved) => {
        const next = before.copy();
        for (const act of order) next.do(act, saved);
        return next;
      })));
    }
    const now = await stateOf(store);
    const possible = [...new Set(rules.map((next) => next.state()))];
    expect(possible, `${kind}, seed ${seed}:\n${log.join('\n')}`).toEqual(expect.arrayContaining([now]));
    rules = [...new Map(rules.filter((next) => next.state() === now).map((next) => [next.key(), next])).values()];
  }
}

describe.each([['memory', 1000], ...(nodeSqliteAvailable ? [['d1', 150] as const] : [])] as const)('any reviews of a run (%s)', (kind, histories) => {
  it(`end as the rule says in ${histories} random histories`, { timeout: 120_000 }, async () => {
    for (let seed = 1; seed <= histories; seed++) await play(kind, seed);
    expect(Object.values(reached).every((times) => times > histories / 5), JSON.stringify(reached)).toBe(true);
    for (const key of Object.keys(reached) as Array<keyof typeof reached>) reached[key] = 0;
  });
});
