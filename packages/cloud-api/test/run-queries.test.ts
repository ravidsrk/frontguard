/** How many statements the largest run that somebody may ask for sends to D1, from the queue message to its alerts. */
import { afterEach, beforeEach, describe as describeBase, expect, it, vi } from 'vitest';
import { approveRun } from '../src/approve-run.js';
import worker from '../src/index.js';
import { countedD1, D1_LIMIT } from './helpers/counted-d1.js';
import { image, makeMonitor, makeRun, result, sandboxAnswer, setupApp } from './helpers/d1-app.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const executeInSandbox = vi.hoisted(() => vi.fn());
vi.mock('../src/daytona-runner.js', async (original) => ({ ...(await original<object>()), executeInSandbox }));

const describe = nodeSqliteAvailable ? describeBase : describeBase.skip;
const PATHS = Array.from({ length: 50 }, (_, i) => `/p${i}`);
const VIEWPORTS = [375, 1440];
const HOUR = 3_600_000;

let ctx: Awaited<ReturnType<typeof setupApp>>;
let d1: ReturnType<typeof countedD1>;
let isChanged: boolean;
let queue: unknown[];
let env: Parameters<typeof worker.queue>[1];
let alerts: number;

beforeEach(async () => {
  for (const method of ['log', 'warn', 'error'] as const) vi.spyOn(console, method).mockImplementation(() => {});
  alerts = 0;
  vi.stubGlobal('fetch', async (url: string) => {
    if (String(url).includes('/dns-query')) return Response.json({ Status: 0, Answer: String(url).includes('type=28') ? [] : [{ type: 1, data: '93.184.216.34' }] });
    alerts++;
    return new Response('ok');
  });
  ctx = await setupApp();
  d1 = countedD1(ctx.db, D1_LIMIT);
  queue = [];
  env = { ...ctx.env, DB: d1.DB, RUN_QUEUE: { send: async (message: unknown) => void queue.push(message) } } as never;
  isChanged = false;
  executeInSandbox.mockImplementation(async () => {
    const pages = PATHS.flatMap((path) => VIEWPORTS.map((viewport) => [path, viewport] as const));
    return sandboxAnswer(
      pages.map(([path, viewport]) => result(path, isChanged ? 'regression' : 'new', viewport)),
      pages.flatMap(([path, viewport]) => (isChanged ? (['baseline', 'current', 'diff'] as const) : (['current'] as const)).map((type) => image(path, type, type === 'current' ? 9 : 1, viewport))),
    );
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The number of statements that one invocation of the Worker sends. */
async function count(invocation: () => Promise<unknown>): Promise<number> {
  d1.count.statements = 0;
  await invocation();
  return d1.count.statements;
}
/** Takes the next message from the queue. */
const consume = (body = queue.shift()) => count(async () => {
  const ack = vi.fn();
  await worker.queue({ messages: [{ body, ack, retry() {} }] } as never, env);
  expect(ack).toHaveBeenCalled();
});

describe('the largest run', () => {
  it('stays far below the limit of D1 when it is the first, when it is saved, and when every page changed', async () => {
    const run = async (id: string) => {
      await ctx.store.createRun(makeRun(id, { projectId: 'p', routes: PATHS.map((path) => ({ path })), viewports: VIEWPORTS, createdAt: new Date().toISOString() }), 'ann');
      return consume({ runId: id });
    };
    const counts = [await run('first')];
    counts.push(await count(async () => approveRun(ctx.store, (await ctx.store.getRun('first'))!, 'ann')));
    isChanged = true;
    counts.push(await run('second'));
    expect(await ctx.store.getRun('second')).toMatchObject({ status: 'completed' });
    expect(await ctx.store.listScreenshots('second')).toHaveLength(300);
    expect(Math.max(...counts), counts.join()).toBeLessThan(D1_LIMIT / 5);
  });

  it('does so as the check of a monitor that alerts', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 4, 1) });
    await ctx.store.createMonitor(makeMonitor({ routes: PATHS, viewports: VIEWPORTS, alerts: { slack: 'https://hooks.slack.com/services/T/B/x' } }));
    const check = async () => {
      vi.setSystemTime(Date.now() + 2 * HOUR);
      const work: Promise<unknown>[] = [];
      await worker.scheduled({ cron: '', scheduledTime: Date.now() } as never, env, { waitUntil: (promise: Promise<unknown>) => void work.push(promise) } as never);
      await Promise.all(work);
      return consume();
    };
    const counts = [await check()];
    isChanged = true;
    counts.push(await check());
    expect(alerts).toBe(1);
    expect((await ctx.store.listMonitorRuns('m')).map(({ status }) => status)).toEqual(['regression', 'passed']);
    expect(Math.max(...counts), counts.join()).toBeLessThan(D1_LIMIT / 5);
  });
});
