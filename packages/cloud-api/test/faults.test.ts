/**
 * Every call of a run and of a monitor check to the database, the image storage and the sandbox fails in turn, once
 * or for good, while a page is broken. However it ends, nobody may be told that the page is fine, and the broken
 * picture may not become the baseline (R-353).
 */
import { afterEach, beforeEach, describe as describeBase, expect, it, vi } from 'vitest';
import type { D1Database, D1PreparedStatement } from '../src/db/d1-store.js';
import { approveRun, rejectDifference, rejectRun } from '../src/approve-run.js';
import { hashKey } from '../src/auth/keys.js';
import { getStore } from '../src/db/factory.js';
import type { Store } from '../src/db/store.js';
import { app } from '../src/index.js';
import { runVerdict } from '../src/outcome.js';
import { consumeRunQueue } from '../src/queue.js';
import { failStaleRuns } from '../src/run-pipeline.js';
import { runScheduledChecks } from '../src/scheduler.js';
import { deleteRunImages } from '../src/storage/purge-team-blobs.js';
import { getScreenshotStore } from '../src/storage/screenshots.js';
import { image, makeMonitor, makeRun, result, sandboxAnswer, setupApp } from './helpers/d1-app.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

/** Fails the call with this number, and with `forGood` every later one like it. */
const fault = vi.hoisted(() => ({ at: 0, calls: 0, forGood: false, same: '', log: [] as string[] }));
const mayFail = vi.hoisted(() => (what: string) => {
  fault.calls++;
  fault.log.push(what);
  if (fault.calls === fault.at) fault.same = what;
  if (fault.calls === fault.at || (fault.forGood && fault.same === what)) throw new Error(`${what} failed`);
});

/** What the site looks like: one byte for each page. */
const site = vi.hoisted(() => new Map<string, number>());

/** A sandbox whose CLI compares that byte with the baseline it finds, like the real one. */
vi.mock('@daytona/sdk', () => {
  const createSandbox = () => {
    const files = new Map<string, Buffer>();
    const run = () => {
      const { routes, viewports } = JSON.parse(files.get('/h/frontguard.config.json')!.toString()) as { routes: { path: string }[]; viewports: number[] };
      const diffs = routes.flatMap(({ path }, i) =>
        viewports.map((viewport) => {
          const name = path.slice(1) || '_root';
          const before = files.get(`/h/baselines/${name}/${viewport}/chromium.png`)?.[0];
          const now = site.get(path)!;
          const save = (type: string, byte: number) => files.set(`/h/output/images/${i}_${name}_${viewport}_chromium_0_${type}.png`, Buffer.from([byte]));
          if (before !== now) save('current', now);
          if (before !== undefined && before !== now) [save('baseline', before), save('diff', 99)];
          const status = before === undefined ? 'new' : before === now ? 'pass' : 'regression';
          return { route: path, viewport, browser: 'chromium', status, diffPercentage: status === 'regression' ? 50 : 0 };
        }),
      );
      files.set('/h/output/report.html', Buffer.from('<p>report</p>'));
      return JSON.stringify({ diffs });
    };
    return {
      getUserHomeDir: async () => (mayFail('sandbox home'), '/h'),
      fs: {
        uploadFile: async (bytes: Uint8Array, path: string) => (mayFail(`sandbox upload ${path}`), void files.set(path, Buffer.from(bytes))),
        downloadFile: async (path: string) => {
          mayFail(`sandbox download ${path}`);
          if (!files.has(path)) throw new Error('not found');
          return files.get(path)!;
        },
        listFiles: async (path: string) => (mayFail(`sandbox list ${path}`), [...files.keys()].filter((f) => f.startsWith(path)).map((f) => ({ name: f.slice(path.length + 1) }))),
      },
      process: {
        executeCommand: async (command: string) => (mayFail(`sandbox command ${command.slice(0, 40)}`), { exitCode: 0, result: command.startsWith('frontguard run') ? run() : '' }),
      },
    };
  };
  return {
    Daytona: class {
      v0 = { create: async () => (mayFail('sandbox create'), createSandbox()), delete: async () => mayFail('sandbox delete') };
    },
  };
});

/** The database, with statements that can fail. */
function faultyD1(db: D1Database): D1Database {
  const originals = new WeakMap<object, D1PreparedStatement>();
  const wrap = (stmt: D1PreparedStatement, what: string): D1PreparedStatement => {
    const faulty = {
      bind: (...values: unknown[]) => wrap(stmt.bind(...values), what),
      first: async () => (mayFail(what), stmt.first()),
      all: async () => (mayFail(what), stmt.all()),
      run: async () => (mayFail(what), stmt.run()),
    } as D1PreparedStatement;
    originals.set(faulty, stmt);
    return faulty;
  };
  return {
    ...db,
    prepare: (sql: string) => wrap(db.prepare(sql), `D1 ${sql.replace(/\s+/g, ' ')}`),
    batch: async (statements: D1PreparedStatement[]) => (mayFail(`D1 batch of ${statements.length}`), db.batch(statements.map((s) => originals.get(s)!))),
  } as D1Database;
}

const describe = nodeSqliteAvailable ? describeBase : describeBase.skip;
let ctx: Awaited<ReturnType<typeof setupApp>>;
let sent: string[];

async function boot() {
  Object.assign(fault, { at: 0, calls: 0, forGood: false, same: '', log: [] });
  site.clear();
  site.set('/', 1).set('/x', 1);
  ctx = await setupApp();
  const { bucket } = ctx;
  const env = ctx.env as { DB: D1Database; SCREENSHOTS: unknown };
  env.DB = faultyD1(ctx.db);
  env.SCREENSHOTS = new Proxy(bucket, {
    get: (target, method: 'get') =>
      typeof target[method] === 'function'
        ? async (...args: [string]) => (mayFail(`R2 ${method} ${String(args[0])}`), target[method](...args))
        : target[method],
  });
  sent = [];
}

beforeEach(() => {
  for (const method of ['error', 'warn'] as const) vi.spyOn(console, method).mockImplementation(() => {});
  // The pauses between two tries.
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((work: () => void) => queueMicrotask(work)) as never);
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (String(url).includes('/dns-query')) return Response.json({ Status: 0, Answer: String(url).includes('type=28') ? [] : [{ type: 1, data: '93.184.216.34' }] });
    if (!String(url).startsWith('https://hooks.slack.com/')) throw new Error(`No request to ${url} was expected`);
    sent.push(String(init?.body));
    return new Response('ok');
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Fails each call in turn. `scene` gets the faults going with the function it is given. */
async function forEachFault(scene: (withFault: <T>(work: () => Promise<T>) => Promise<T>, forGood: boolean) => Promise<void>) {
  for (const forGood of [false, true]) {
    let what: string | undefined = '';
    for (let at = 1; what !== undefined; at++) {
      await boot();
      const withFault = async <T>(work: () => Promise<T>): Promise<T> => {
        Object.assign(fault, { at, forGood, calls: 0, same: '', log: [] });
        try {
          return await work();
        } finally {
          what = fault.log[at - 1];
          Object.assign(fault, { at: 0, forGood: false, same: '' });
        }
      };
      try {
        await scene(withFault, forGood);
      } catch (err) {
        throw new Error(`When this fails ${forGood ? 'for good' : 'once'}: ${what}\n${(err as Error).message}`, { cause: err });
      }
    }
  }
}

describe('while one call fails', () => {
  /** A run as the queue does it: with a second and a third try, and given up on in the end. */
  async function run(id: string, owner = 'ann') {
    await ctx.store.createRun(makeRun(id, { projectId: 'p', routes: [{ path: '/' }, { path: '/x' }], createdAt: new Date().toISOString() }), owner);
    return async () => {
      let again = true;
      for (let tries = 0; again && tries < 3; tries++) {
        again = false;
        await consumeRunQueue({ messages: [{ body: { runId: id }, ack() {}, retry: () => void (again = true) }] }, ctx.env);
      }
    };
  }
  const outcome = async (id: string) => {
    await failStaleRuns(ctx.env, new Date(Date.now() + 2 * 3_600_000));
    return runVerdict((await ctx.store.getRun(id))!);
  };
  const statusOf = async (id: string, route: string) => (await ctx.store.getRun(id))!.results?.find((r) => r.route === route)?.status;

  it('a run never says that a broken page is fine, and the next run finds it', { timeout: 120_000 }, async () => {
    await forEachFault(async (withFault) => {
      await (await run('good'))();
      expect(await approveRun(ctx.store, (await ctx.store.getRun('good'))!, 'ann')).toMatchObject({ approved: true });
      site.set('/x', 2);
      const broken = await run('broken');
      await withFault(broken);
      const { conclusion, firstRun } = await outcome('broken');
      expect([conclusion, firstRun]).toEqual(['failure', false]);
      await (await run('next'))();
      expect(await outcome('next')).toMatchObject({ conclusion: 'failure', regressions: 1, errors: 0 });
    });
  });

  it('a first run has a stored picture of every page that it calls new', { timeout: 120_000 }, async () => {
    await forEachFault(async (withFault) => {
      const first = await run('first');
      await withFault(first);
      await outcome('first');
      const stored = new Set((await ctx.store.listScreenshots('first')).filter((s) => ctx.bucket.images.has(s.r2Key)).map((s) => s.route));
      for (const route of ['/', '/x']) if ((await statusOf('first', route)) === 'new') expect([...stored]).toContain(route);
    });
  });

  // R-403 to R-406: whatever takes the baseline of a page away, and wherever that stops, the page waits for a yes then.
  it.each([
    ['a no to one page', (store) => store.getRun('second').then(async (second) => rejectDifference(store, second!, (await store.listScreenshots('second')).find((shot) => shot.route === '/x' && shot.type === 'current')!, 'ann'))],
    ['a no to the whole run', async (store) => rejectRun(store, (await store.getRun('good'))!, 'ann')],
    ['deleting the run', async (store) => (await deleteRunImages(store, getScreenshotStore(ctx.env.SCREENSHOTS as never), 'ann', 'good'), store.deleteRun('good', 'ann'))],
    ['erasing the account', (store) => store.eraseAccount('ann', getScreenshotStore(ctx.env.SCREENSHOTS as never))],
  ] as [string, (store: Store) => Promise<unknown>][])('%s never makes a page new again', { timeout: 240_000 }, async (what, act) => {
    await forEachFault(async (withFault) => {
      await ctx.store.updateMemberRole('t', 'bob', 'owner');
      await (await run('good'))();
      await approveRun(ctx.store, (await ctx.store.getRun('good'))!, 'ann');
      if (what === 'a no to one page') {
        site.set('/x', 3);
        await (await run('second'))();
        await approveRun(ctx.store, (await ctx.store.getRun('second'))!, 'ann');
      }
      await withFault(() => act(getStore(ctx.env)).catch(() => undefined));
      site.set('/x', 2);
      const owner = (await ctx.store.getUser('ann')) ? 'ann' : 'bob';
      await (await run('next', owner))();
      expect(['regression', 'error']).toContain(await statusOf('next', '/x'));
      expect(await outcome('next')).toMatchObject({ conclusion: 'failure', firstRun: false });
      // A yes is all it takes.
      expect(await approveRun(ctx.store, (await ctx.store.getRun('next'))!, owner, { saveNotCompared: true })).toMatchObject({ approved: true });
      await (await run('last', owner))();
      expect(await outcome('last')).toMatchObject({ conclusion: 'success' });
    });
  });

  it('a monitor never says that a broken page is fine, and it alerts', { timeout: 120_000 }, async () => {
    const at = (hour: number) => new Date(Date.UTC(2026, 4, 1, hour));
    const tick = (hour: number) => runScheduledChecks(ctx.env, at(hour));
    await forEachFault(async (withFault) => {
      await ctx.store.createMonitor(makeMonitor({ routes: ['/', '/x'], alerts: { slack: 'https://hooks.slack.com/services/T/B/x' } }));
      await tick(1);
      expect(await ctx.store.getMonitor('m')).toMatchObject({ lastStatus: 'passed' });
      site.set('/x', 2);
      await withFault(() => tick(3).catch(() => undefined));
      const during = (await ctx.store.listMonitorRuns('m')).filter((check) => check.createdAt === at(3).toISOString());
      expect(during.map((check) => check.status)).not.toContain('passed');
      await tick(5);
      const [last] = await ctx.store.listMonitorRuns('m');
      expect(last).toMatchObject({ status: 'regression', regressionsCount: 1, createdAt: at(5).toISOString() });
      expect(sent.join()).toContain('/x');
    });
  });

  // R-537: the monitor was turned off first, and one failed call later nobody ever heard of it.
  it.each(['demoted', 'removed', 'erased', 'without a plan'])('a monitor whose owner is %s stops with a word', { timeout: 240_000 }, async (how) => {
    const at = (hour: number) => new Date(Date.UTC(2026, 4, 1, hour));
    const tick = (hour: number) => runScheduledChecks(ctx.env, at(hour)).catch(() => undefined);
    vi.useFakeTimers({ toFake: ['Date'] });
    await forEachFault(async (withFault, forGood) => {
      vi.setSystemTime(at(1));
      const { store } = ctx;
      await store.updateMemberRole('t', 'bob', 'member');
      await store.createApiKey({ keyHash: await hashKey('fg_ann'), userId: 'ann', name: 'k', createdAt: at(0).toISOString() });
      await store.createMonitor(makeMonitor({ userId: 'bob', projectId: 'p', alerts: { slack: 'https://hooks.slack.com/services/T/B/x' } }));
      await tick(1);
      const remove = () => app.request('/v1/teams/t/members/bob', { method: 'DELETE', headers: { Authorization: 'Bearer fg_ann' } }, { ...ctx.env, ENVIRONMENT: 'production' } as never);
      if (how === 'demoted') await store.updateMemberRole('t', 'bob', 'viewer');
      if (how === 'without a plan') await store.updateUserPlan('bob', 'free');
      if (how === 'erased') await store.updateTeam('t', { plan: 'free' });
      vi.setSystemTime(at(3));
      await withFault(async () => {
        if (how === 'removed') await remove();
        if (how === 'erased') await getStore(ctx.env).eraseAccount('bob').catch(() => undefined);
        await tick(3);
      });
      // The person tries once more when it did not work.
      if (how === 'removed') await remove();
      if (how === 'erased') await store.eraseAccount('bob');
      for (let hour = 5; hour < 9; hour++) {
        vi.setSystemTime(at(hour));
        await tick(hour);
      }
      const stop = /monitor disabled|is not available on the/;
      // Twice only when it could not be noted that Slack had taken it.
      expect(sent.filter((text) => stop.test(text)).length).toBeGreaterThanOrEqual(1);
      expect(sent.length).toBeLessThanOrEqual(forGood ? 2 : 1);
      const checks = (await store.listMonitorRuns('m')).map(({ status, error }) => (stop.test(error ?? '') ? 'stopped' : status));
      expect(checks.filter((check) => check === 'stopped')).toEqual(['stopped']);
      expect((await store.getMonitor('m'))!.enabled).toBe(how === 'without a plan');
    });
  });
});

