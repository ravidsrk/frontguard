/**
 * Random histories of a monitor, against a model that is simple enough to be read as the rule:
 * a check is compared with the newest picture a reviewer accepted, or else with the newest one of
 * a check that passed, or else of one in which another page failed. Taking an approval back also
 * drops every picture that was compared with it, unless a reviewer accepted that one itself.
 */
import { afterEach, describe as describeBase, expect, it, vi } from 'vitest';
import { approveRun, rejectRun } from '../src/approve-run.js';
import { InMemoryStore, type Store } from '../src/db/store.js';
import { deleteLeftoverMonitorRuns } from '../src/monitor-cleanup.js';
import { executeRun } from '../src/run-pipeline.js';
import { runMonitor } from '../src/scheduler.js';
import type { RunResult } from '../src/types.js';
import { image, makeMonitor, makeRun, MemoryBucket, result, sandboxAnswer, setupApp } from './helpers/d1-app.js';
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

interface Picture {
  byte: number;
  runId: string;
  at: number;
  /** `project` is a run of the project, not a check. */
  kind: 'passed' | 'error' | 'regression' | 'project';
  comparedWith?: Picture;
  accepted: boolean;
  dropped: boolean;
}

class Model {
  pictures: Picture[] = [];
  private newest(which: (p: Picture) => boolean) {
    return this.pictures.filter(which).sort((a, b) => b.at - a.at)[0];
  }
  /** What is left to compare with when nobody accepted anything. */
  private good() {
    return this.newest((p) => p.kind === 'passed' && !p.dropped) ?? this.newest((p) => p.kind === 'error' && !p.dropped);
  }
  baseline() {
    return this.newest((p) => p.accepted) ?? this.good();
  }
  takeBack(picture: Picture) {
    picture.accepted = false;
    const drop = (p: Picture) => {
      p.dropped = true;
      for (const next of this.pictures) if (next.comparedWith === p && !next.accepted && !next.dropped) drop(next);
    };
    drop(picture);
  }
  prune(before: number) {
    const good = this.good();
    this.pictures = this.pictures.filter((p) => p.kind === 'project' || p.at >= before || p.accepted || p === good);
  }
}

async function setup(kind: 'd1' | 'memory'): Promise<{ store: Store; env: Parameters<typeof runMonitor>[0]; bucket: MemoryBucket }> {
  if (kind === 'd1') {
    const ctx = await setupApp();
    await ctx.store.updateMemberRole('t', 'bob', 'admin');
    return ctx;
  }
  const store = new InMemoryStore();
  const bucket = new MemoryBucket();
  const createdAt = '2026-01-01T00:00:00Z';
  for (const id of ['ann', 'bob']) await store.createUser({ id, plan: 'business', createdAt });
  await store.createTeam({ id: 't', name: 'Acme', plan: 'business', createdAt }, 'ann');
  await store.addMember({ teamId: 't', userId: 'bob', role: 'admin', createdAt });
  await store.createProject({ id: 'p', teamId: 't', name: 'shop', createdAt });
  return { store, bucket, env: { SCREENSHOTS: bucket, DAYTONA_API_KEY: 'k' } };
}

async function play(kind: 'd1' | 'memory', seed: number): Promise<void> {
  const random = randomFrom(seed);
  const pick = <T>(from: T[]): T | undefined => from[Math.floor(random() * from.length)];
  const inProject = seed % 2 === 0;
  const { store, env, bucket } = await setup(kind);
  await store.createMonitor(makeMonitor({ routes: ['/', '/x'], ...(inProject ? { projectId: 'p' } : {}) }));
  const model = new Model();
  const log: string[] = [];
  let hour = 0;
  let byte = 0;
  let bobIsThere = true;
  const now = () => new Date(Date.UTC(2026, 4, 1, hour));

  /** One check, and whether it was given the picture the model expects. */
  async function check(outcome: 'same' | Picture['kind']): Promise<void> {
    vi.setSystemTime(new Date(Date.UTC(2026, 4, 1, ++hour)));
    const before = model.baseline();
    const status = { same: 'pass', passed: before ? 'changed' : 'new', error: before ? 'changed' : 'new', regression: 'regression', project: '' }[outcome];
    const results: RunResult[] = [result('/', status), result('/x', outcome === 'error' ? 'error' : 'pass')];
    const images = outcome === 'same' ? [] : [
      ...(before ? [image('/', 'baseline', before.byte), image('/', 'diff', 0)] : []),
      image('/', 'current', ++byte),
    ];
    executeInSandbox.mockResolvedValue(sandboxAnswer(results, images));
    const { run } = await runMonitor(env, store, (await store.getMonitor('m'))!, now(), async () => new Response('ok'));
    const given: Array<{ r2Key: string }> = executeInSandbox.mock.lastCall![0].baselineRestore?.baselines ?? [];
    log.push(`${outcome}${outcome === 'same' ? '' : ` #${byte}`}`);
    const say = `${kind}, seed ${seed}: ${log.join(', ')}`;
    expect(given.map((b) => bucket.images.get(b.r2Key)![0]), say).toEqual(before ? [before.byte] : []);
    if (outcome === 'same') return;
    expect(run.status, say).toBe(outcome);
    model.pictures.push({ byte, runId: run.runId!, at: hour, kind: outcome, comparedWith: before, accepted: false, dropped: false });
  }

  async function projectRun(): Promise<void> {
    const runId = `project-${++byte}`;
    executeInSandbox.mockResolvedValue(sandboxAnswer([result('/', 'new')], [image('/', 'current', byte)]));
    await store.createRun(makeRun(runId, { projectId: 'p', createdAt: now().toISOString() }), 'ann');
    await executeRun(env, runId, store);
    model.pictures.push({ byte, runId, at: hour, kind: 'project', accepted: false, dropped: false });
    log.push(`project run #${byte}`);
  }

  for (let step = 0; step < STEPS; step++) {
    vi.setSystemTime(new Date(Date.UTC(2026, 4, 1, ++hour)));
    const dice = random();
    const reviewer = bobIsThere && inProject && random() < 0.5 ? 'bob' : 'ann';
    const any = pick(model.pictures);
    if (dice < 0.4) {
      await check(model.baseline() ? pick<Picture['kind']>(['passed', 'passed', 'error', 'regression'])! : pick<Picture['kind']>(['passed', 'error'])!);
    } else if (dice < 0.5 && inProject) {
      await projectRun();
    } else if (dice < 0.65 && any && !any.accepted) {
      const { approved } = await approveRun(store, (await store.getRun(any.runId))!, reviewer);
      any.accepted = approved;
      log.push(`${reviewer} ${approved ? 'accepts' : 'may not accept'} #${any.byte}`);
    } else if (dice < 0.8) {
      const accepted = pick(model.pictures.filter((p) => p.accepted)) ?? any;
      if (accepted) {
        await rejectRun(store, (await store.getRun(accepted.runId))!, reviewer);
        model.takeBack(accepted);
        log.push(`${reviewer} rejects #${accepted.byte}`);
      }
    } else if (dice < 0.88 && any) {
      for (const key of [...bucket.images.keys()]) if (key.includes(any.runId)) bucket.images.delete(key);
      await store.deleteRun(any.runId, 'ann');
      model.pictures = model.pictures.filter((p) => p !== any);
      log.push(`run #${any.byte} is deleted`);
    } else if (dice < 0.96) {
      const before = Math.floor(random() * (hour + 2));
      await store.pruneMonitorRuns('ann', new Date(Date.UTC(2026, 4, 1, before)).toISOString());
      model.prune(before);
      await deleteLeftoverMonitorRuns(env, store, new Date(Date.UTC(2028, 0, 1)));
      log.push(`history before hour ${before} goes`);
    } else if (bobIsThere) {
      expect(await store.eraseAccount('bob')).toMatchObject({ erased: true });
      bobIsThere = false;
      log.push('bob is erased');
    }
    await check('same');
  }
}

describe.each([['d1', 40], ['memory', 400]] as const)('the baseline of a monitor in any history (%s)', (kind, sequences) => {
  it(`is what the model says in ${sequences} random ones`, { timeout: 120_000 }, async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (let seed = 1; seed <= sequences; seed++) await play(kind, seed);
  });
});
