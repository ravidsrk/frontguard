/** Background runs: queue, stale runs, refunds, metering and reporting (C-01, C-16, C-28, C-37, C-39). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker, { app } from '../src/index.js';
import { D1Store } from '../src/db/d1-store.js';
import { getMemoryStore, resetMemoryStore, type Bindings } from '../src/db/factory.js';
import { migrate } from '../src/db/migrate.js';
import { currentMonth, InMemoryStore } from '../src/db/store.js';
import { runVerdict } from '../src/outcome.js';
import * as processor from '../src/processor.js';
import { consumeRunQueue } from '../src/queue.js';
import { executeRun, failStaleRuns, STALE_RUN_ERROR, tellWaitingChecks } from '../src/run-pipeline.js';
import type { Run, RunJob } from '../src/types.js';
import { MemoryBucket } from './helpers/d1-app.js';
import { createNodeSqliteD1, nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const month = currentMonth();
const job: RunJob = { month, screenshots: 2, aiCalls: 2, allowAi: true, checkRunId: 77, installationId: 5 };
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
const storedRun = (patch: Partial<Run> = {}): Run => ({
  id: 'run-1',
  status: 'queued',
  url: 'https://example.com',
  routes: [{ path: '/' }],
  viewports: [1440],
  browsers: ['chromium'],
  threshold: 0.01,
  ai: null,
  createdAt: new Date().toISOString(),
  results: null,
  reportUrl: null,
  github: { owner: 'acme', repo: 'site', commitSha: 'abc' },
  ...patch,
});
const callbackEnv = { GITHUB_APP_URL: 'https://app.test', FRONTGUARD_CALLBACK_SECRET: 'cb' };

function submit(
  env: Bindings,
  waitUntil: (p: Promise<unknown>) => void = () => {},
  { url = 'https://example.com', ...headers }: Record<string, string> = {},
) {
  return app.fetch(
    new Request('http://localhost/v1/run', {
      method: 'POST',
      headers: { Authorization: 'Bearer test-api-key', 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ url }),
    }),
    env,
    { waitUntil, passThroughOnException() {} } as never,
  );
}

beforeEach(() => resetMemoryStore());
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('submitting a run', () => {
  it('queues the run when a queue is bound, and leaves the work to the consumer', async () => {
    const send = vi.fn(async (_message: { runId: string }) => {});
    const waitUntil = vi.fn();
    const res = await submit({ RUN_QUEUE: { send } }, waitUntil);
    const { id } = (await res.json()) as { id: string };
    expect(res.status).toBe(202);
    expect(send).toHaveBeenCalledWith({ runId: id });
    expect(waitUntil).not.toHaveBeenCalled();
    expect((await getMemoryStore().getRun(id))?.status).toBe('queued');

    const message = { body: { runId: id }, ack: vi.fn(), retry: vi.fn() };
    await worker.queue({ messages: [message] }, {});
    expect(message.ack).toHaveBeenCalledOnce();
    expect((await getMemoryStore().getRun(id))?.status).toBe('failed');
  });

  it.each(nodeSqliteAvailable ? ['memory', 'D1'] : ['memory'])('makes one run of a request that is sent again (%s store)', async (backend) => {
    const env: Bindings = { RUN_QUEUE: { send: vi.fn(async () => {}) } };
    if (backend === 'D1') await migrate((env.DB = createNodeSqliteD1().db));
    const store = backend === 'D1' ? new D1Store(env.DB!) : getMemoryStore();
    const send = async (key: string, url?: string) => {
      const res = await submit(env, undefined, { 'Idempotency-Key': key, ...(url ? { url } : {}) });
      return { status: res.status, id: ((await res.json()) as { id?: string }).id };
    };
    const answers = await Promise.all([send('a'), send('a'), send('a')]);
    answers.push(await send('a'));
    expect(answers.map((a) => a.status)).toEqual([202, 202, 202, 202]);
    expect(new Set(answers.map((a) => a.id)).size).toBe(1);
    expect(env.RUN_QUEUE!.send).toHaveBeenCalledTimes(1);
    const owner = (await store.getRunOwner(answers[0]!.id!))!;
    expect(await store.getUsage(owner, month)).toMatchObject({ runsCount: 1, screenshotsCount: 1 });

    expect((await send('b')).id).not.toBe(answers[0]!.id);
    expect((await send('a', 'https://example.org')).status).toBe(409);
    expect((await send('x'.repeat(201))).status).toBe(400);
  });

  it.each(nodeSqliteAvailable ? ['memory', 'D1'] : ['memory'])('queues a run that was stored although the answer of the database was lost (%s store)', async (backend) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const env: Bindings = { RUN_QUEUE: { send: vi.fn(async () => {}) } };
    if (backend === 'D1') await migrate((env.DB = createNodeSqliteD1().db));
    const store = backend === 'D1' ? new D1Store(env.DB!) : getMemoryStore();
    const Kind = backend === 'D1' ? D1Store : InMemoryStore;
    const createRun = Kind.prototype.createRun;
    vi.spyOn(Kind.prototype, 'createRun').mockImplementationOnce(async function (this: never, ...args) {
      await createRun.apply(this, args as never);
      throw new Error('the answer was lost');
    });
    const res = await submit(env, undefined, { 'Idempotency-Key': 'a' });
    expect(res.status).toBe(202);
    const { id } = (await res.json()) as { id: string };
    expect(env.RUN_QUEUE!.send).toHaveBeenCalledExactlyOnceWith({ runId: id });
    expect(await store.getUsage((await store.getRunOwner(id))!, month)).toMatchObject({ runsCount: 1, screenshotsCount: 1 });
    // Sent again, it is the same run.
    expect(((await (await submit(env, undefined, { 'Idempotency-Key': 'a' })).json()) as { id: string }).id).toBe(id);
  });

  it('gives a request that arrives twice the last run of the month, and no refusal', async () => {
    const env: Bindings = { RUN_QUEUE: { send: vi.fn(async () => {}) } };
    const store = getMemoryStore();
    const { id } = (await (await submit(env)).json()) as { id: string };
    const owner = (await store.getRunOwner(id))!;
    await store.incrementUsage(owner, month, 48, 0);
    const createRun = store.createRun.bind(store);
    vi.spyOn(store, 'createRun').mockImplementation(async (...args) => {
      await new Promise((done) => setTimeout(done, 50));
      return createRun(...args);
    });
    const answers = await Promise.all(['a', 'a'].map((key) => submit(env, undefined, { 'Idempotency-Key': key })));
    expect(answers.map(({ status }) => status)).toEqual([202, 202]);
    const ids = await Promise.all(answers.map(async (res) => ((await res.json()) as { id: string }).id));
    expect(ids[0]).toBe(ids[1]);
    expect(await store.getUsage(owner, month)).toMatchObject({ runsCount: 50 });
    // Another one is over the limit.
    expect((await submit(env, undefined, { 'Idempotency-Key': 'b' })).status).toBe(402);
  });

  it('does the work itself when the queue does not accept the run', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const pending: Promise<unknown>[] = [];
    const send = async () => Promise.reject(new Error('queue down'));
    const res = await submit({ RUN_QUEUE: { send } }, (p) => pending.push(p));
    const { id } = (await res.json()) as { id: string };
    await Promise.all(pending);
    expect((await getMemoryStore().getRun(id))?.status).toBe('failed');
  });

  it('gives a run up at once when it cannot be read and there is no queue to try it again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const store = getMemoryStore();
    vi.spyOn(store, 'getStoredRun').mockRejectedValueOnce(new Error('D1 down'));
    const pending: Promise<unknown>[] = [];
    const { id } = (await (await submit({}, (p) => pending.push(p))).json()) as { id: string };
    await Promise.all(pending);
    expect(await store.getRun(id)).toMatchObject({ status: 'failed', error: STALE_RUN_ERROR });
    expect(await store.getUsage((await store.getRunOwner(id))!, month)).toMatchObject({ runsCount: 0, screenshotsCount: 0 });
  });

  it('gives the quota back when the run cannot be saved', async () => {
    const store = getMemoryStore();
    vi.spyOn(store, 'createRun').mockRejectedValue(new Error('D1 down'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const adjusted = vi.spyOn(store, 'incrementUsage');
    expect((await submit({})).status).toBe(500);
    expect(adjusted).toHaveBeenLastCalledWith(expect.any(String), month, -1, -1);
  });
});

describe.each([
  ['memory', true],
  ['D1', nodeSqliteAvailable],
])('background work on %s', (kind, available) => {
  if (!available) return it.skip('needs node:sqlite', () => {});

  async function setup() {
    const env: Bindings & Record<string, unknown> = { ...callbackEnv };
    if (kind === 'D1') {
      const { db } = createNodeSqliteD1();
      await migrate(db);
      env.DB = db;
    }
    const store = env.DB ? new D1Store(env.DB) : getMemoryStore();
    await store.createUser({ id: 'u1', plan: 'free', createdAt: '2026-01-01T00:00:00Z' });
    await store.incrementUsage('u1', month, 1, 2);
    await store.incrementAiCalls('u1', month, 2);
    return { env, store };
  }
  const callbacks = () => {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        bodies.push({ url, ...(JSON.parse(String(init.body)) as object) });
        return new Response('{}');
      }),
    );
    return bodies;
  };

  it('saves that a run is running, does it once, and completes its check run', async () => {
    const { env, store } = await setup();
    const bodies = callbacks();
    await store.createRun(storedRun(), 'u1', job);
    const process = vi.spyOn(processor, 'processRun').mockImplementation(async (run) => {
      expect((await store.getRun('run-1'))?.status).toBe('running');
      run.status = 'completed';
      run.results = [];
      run.duration = 90_000;
    });

    await executeRun(env, 'run-1');
    await executeRun(env, 'run-1'); // the queue delivers at least once
    expect(process).toHaveBeenCalledOnce();
    expect((await store.getRun('run-1'))?.status).toBe('completed');
    expect((await store.getUsage('u1', month)).sandboxMinutesUsed).toBe(2);
    expect(bodies).toEqual([
      expect.objectContaining({ url: 'https://app.test/runs/77/complete', installationId: 5, conclusion: 'success' }),
    ]);
  });

  it('fails and refunds runs that never finished, once, and tells the check run', async () => {
    const { env, store } = await setup();
    const bodies = callbacks();
    await store.createRun(storedRun(), 'u1', job);
    await store.startRun('run-1', minutesAgo(21));
    await store.createRun(storedRun({ id: 'fresh' }), 'u1', job);
    await store.startRun('fresh', minutesAgo(10));
    await store.createRun(storedRun({ id: 'old-queued', createdAt: minutesAgo(61), github: undefined }), 'u1');

    expect(await failStaleRuns(env)).toBe(2);
    expect(await failStaleRuns(env)).toBe(0);
    expect(await store.getRun('run-1')).toMatchObject({ status: 'failed', error: STALE_RUN_ERROR });
    expect((await store.getRun('old-queued'))?.status).toBe('failed');
    expect((await store.getRun('fresh'))?.status).toBe('running');
    expect(await store.getUsage('u1', month)).toMatchObject({ runsCount: 0, screenshotsCount: 0, aiCallsUsed: 0 });
    expect(bodies).toEqual([expect.objectContaining({ runId: 'run-1', conclusion: 'neutral' })]);
    expect(await store.listBackgroundFailures()).toHaveLength(2);
  });

  it.each([['has a baseline', 1440, 'failure'], ['only has one of another size', 375, 'neutral']])('tells the check of a stale run %s', async (_what, viewport, conclusion) => {
    const { env, store } = await setup();
    const bodies = callbacks();
    await store.createRun(storedRun({ id: 'before', status: 'completed', baselinesApproved: true, createdAt: minutesAgo(90) }), 'u1');
    await store.addScreenshot({ id: 's', runId: 'before', route: '/', viewport, browser: 'chromium', type: 'current', r2Key: 'k', createdAt: minutesAgo(90) });
    await store.createRun(storedRun(), 'u1', job);
    await store.startRun('run-1', minutesAgo(21));
    await failStaleRuns(env);
    expect(bodies).toEqual([expect.objectContaining({ runId: 'run-1', conclusion })]);
    expect(runVerdict((await store.getRun('run-1'))!).conclusion).toBe(conclusion);
  });

  it('blocks when it cannot be known whether a stale run has a baseline', async () => {
    const { env, store } = await setup();
    const bodies = callbacks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await store.createRun(storedRun(), 'u1', job);
    await store.startRun('run-1', minutesAgo(21));
    vi.spyOn(env.DB ? D1Store.prototype : getMemoryStore(), 'listProjectBaselineScreenshots').mockRejectedValue(new Error('D1 down'));
    expect(await failStaleRuns(env)).toBe(1);
    expect(bodies).toEqual([expect.objectContaining({ conclusion: 'failure' })]);
  });

  it('goes on with a run when the database failed before the sandbox was started', async () => {
    const { env, store } = await setup();
    env.SCREENSHOTS = new MemoryBucket();
    callbacks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await store.createRun(storedRun(), 'u1', job);
    const process = vi.spyOn(processor, 'processRun').mockImplementation(async (run) => {
      Object.assign(run, { status: 'completed', results: [], duration: 60_000 });
    });
    const message = { body: { runId: 'run-1' }, ack: vi.fn(), retry: vi.fn() };
    const kindOfStore = env.DB ? D1Store.prototype : getMemoryStore();
    for (const read of ['getStoredRun', 'listProjectBaselineScreenshots', 'listMasksForTargets', 'startRun'] as const) {
      vi.spyOn(kindOfStore, read).mockRejectedValueOnce(new Error('D1 down'));
      await consumeRunQueue({ messages: [message] }, env);
      expect((await store.getRun('run-1'))?.status, read).toBe('queued');
    }
    expect([message.retry.mock.calls.length, message.ack.mock.calls.length, process.mock.calls.length]).toEqual([4, 0, 0]);
    // Two deliveries at the same time read the same, and one of them does the work.
    await Promise.all([1, 2].map(() => consumeRunQueue({ messages: [message] }, env)));
    expect(process).toHaveBeenCalledOnce();
    expect((await store.getRun('run-1'))?.status).toBe('completed');
    expect(await store.getUsage('u1', month)).toMatchObject({ runsCount: 1, screenshotsCount: 2, sandboxMinutesUsed: 1 });
  });

  it('does not let a run that was given up overwrite its status', async () => {
    const { env, store } = await setup();
    callbacks();
    await store.createRun(storedRun(), 'u1', job);
    vi.spyOn(processor, 'processRun').mockImplementation(async (run) => {
      await store.failUnfinishedRun('run-1', STALE_RUN_ERROR);
      run.status = 'completed';
    });
    await executeRun(env, 'run-1');
    expect(await store.getRun('run-1')).toMatchObject({ status: 'failed', error: STALE_RUN_ERROR });
  });

  // R-912
  it.each([['no sandbox could be started', undefined, 0], ['the sandbox failed after a minute', 60_000, 1]])('gives back the quota only when no sandbox was used: %s', async (_what, duration, runsCount) => {
    const { env, store } = await setup();
    const bodies = callbacks();
    await store.createRun(storedRun(), 'u1', job);
    vi.spyOn(processor, 'processRun').mockImplementation(async (run) => {
      Object.assign(run, { status: 'failed', error: '503 no sandbox is free', ...(duration ? { duration } : {}) });
    });
    await executeRun(env, 'run-1');
    await executeRun(env, 'run-1');
    expect(await store.getRun('run-1')).toMatchObject({ status: 'failed', error: '503 no sandbox is free' });
    expect(await store.getUsage('u1', month)).toMatchObject({ runsCount, screenshotsCount: runsCount * 2 });
    expect(bodies).toHaveLength(1);
  });

  it('refunds the pool of a paid team', async () => {
    const { env, store } = await setup();
    callbacks();
    await store.createTeam({ id: 't1', name: 'Acme', plan: 'pro', createdAt: '2026-01-01T00:00:00Z' }, 'u1');
    await store.incrementTeamUsage('t1', month, 1, 2);
    await store.createRun(storedRun(), 'u1', { ...job, teamId: 't1', aiCalls: 0 });
    await store.startRun('run-1', minutesAgo(30));
    await failStaleRuns(env);
    expect(await store.getTeamUsage('t1', month)).toMatchObject({ runsCount: 0, screenshotsCount: 0 });
    expect((await store.getUsage('u1', month)).runsCount).toBe(1);
  });

  it("passes the owner's ignored regions for the pages of the run", async () => {
    const { env, store } = await setup();
    callbacks();
    const mask = { userId: 'u1', x: 1, y: 2, width: 3, height: 4, createdAt: '2026-01-01T00:00:00Z' };
    await store.createMask({ ...mask, id: 'm1', route: '/', viewport: 1440 });
    await store.createMask({ ...mask, id: 'm2', route: '/', viewport: 375 });
    await store.createRun(storedRun(), 'u1', job);
    const process = vi.spyOn(processor, 'processRun').mockResolvedValue();
    await executeRun(env, 'run-1');
    expect(process.mock.calls[0]![4]).toMatchObject({
      masks: [{ route: '/', viewport: 1440, x: 1, y: 2, width: 3, height: 4 }],
    });
  });
});

describe.each(nodeSqliteAvailable ? ['memory', 'D1'] : ['memory'])('a GitHub check that could not be told its result (%s store)', (backend) => {
  async function finishedRun(answers: Array<() => Response>) {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const told: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      told.push(`${url} ${JSON.parse(String(init.body)).conclusion}`);
      return (answers.shift() ?? (() => new Response('{}')))();
    });
    const env = { ...callbackEnv } as Bindings;
    if (backend === 'D1') await migrate((env.DB = createNodeSqliteD1().db));
    const store = env.DB ? new D1Store(env.DB) : getMemoryStore();
    await store.createUser({ id: 'u1', plan: 'free', createdAt: '2026-01-01T00:00:00Z' });
    await store.createRun(storedRun(), 'u1', job);
    vi.spyOn(processor, 'processRun').mockImplementation(async (run) => {
      Object.assign(run, { status: 'completed', results: [], completedAt: new Date().toISOString() });
    });
    const execute = async () => {
      const work = executeRun(env, 'run-1');
      await vi.runAllTimersAsync();
      await work;
    };
    return { env, store, told, execute };
  }
  afterEach(() => void vi.useRealTimers());
  const refuse = (status: number) => () => new Response('no', { status });
  const never = () => { throw new DOMException('timed out', 'TimeoutError'); };
  const once = ['https://app.test/runs/77/complete success'];

  it('is told again at once', async () => {
    // 403 is the answer until the GitHub App has noted which run belongs to the check.
    const { env, told, execute } = await finishedRun([refuse(502), refuse(403)]);
    await execute();
    expect(told).toEqual([...once, ...once, ...once]);
    await tellWaitingChecks(env);
    expect(told).toHaveLength(3);
  });

  it.each([['timed out', [never]], ['was refused each time', [refuse(502), refuse(502), refuse(502)]]])('is told by the cron trigger when that %s', async (_why, answers) => {
    const { env, told, execute } = await finishedRun([...answers, refuse(502)]);
    await execute();
    told.length = 0;
    await tellWaitingChecks(env); // refused
    await tellWaitingChecks(env);
    await tellWaitingChecks(env);
    expect(told).toEqual([...once, ...once]);
  });

  it('is told by the cron trigger when the worker stopped before it could', async () => {
    const { env, store, told } = await finishedRun([]);
    await tellWaitingChecks(env); // not finished yet
    expect(told).toEqual([]);
    await store.updateRun('run-1', { status: 'completed', results: [] });
    const pending: Promise<unknown>[] = [];
    await worker.scheduled({ cron: '*/15 * * * *', scheduledTime: Date.now() }, env, { waitUntil: (p: Promise<unknown>) => void pending.push(p) });
    await Promise.all(pending);
    expect(told).toEqual(once);
  });

  it('is given up after a day', async () => {
    const { env, store, told, execute } = await finishedRun([never]);
    await execute();
    await tellWaitingChecks(env, new Date(Date.now() + 24 * 60 * 60_000));
    expect(told).toHaveLength(1);
    expect(await store.listChecksDue(10)).toEqual([]);
  });
});

describe('failures around a run', () => {
  it('asks the queue to try again only when the database cannot be reached', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await getMemoryStore().createRun(storedRun({ id: 'x' }), 'u1', job);
    vi.spyOn(getMemoryStore(), 'startRun').mockRejectedValueOnce(new Error('D1 down'));
    const message = { body: { runId: 'x' }, ack: vi.fn(), retry: vi.fn() };
    await consumeRunQueue({ messages: [message] }, {});
    expect(message.retry).toHaveBeenCalledOnce();
    expect(message.ack).not.toHaveBeenCalled();
  });

  it('logs a check run and telemetry that were not accepted', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', async () => new Response('nope', { status: 502 }));
    const store = getMemoryStore();
    await store.createUser({ id: 'u1', plan: 'free', createdAt: '2026-01-01T00:00:00Z' });
    await store.createRun(storedRun(), 'u1', job);
    await executeRun({ ...callbackEnv, OTEL_EXPORTER_OTLP_ENDPOINT: 'https://otel.test' } as Bindings, 'run-1');
    const lines = log.mock.calls.map((call) => String(call[0]));
    expect(lines).toContainEqual(expect.stringContaining('check run 77 was not completed'));
    expect(lines).toContainEqual(expect.stringContaining('telemetry for run run-1 was not sent'));
  });
});
