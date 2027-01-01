/**
 * The life of a check over the real handlers: every event in every state, and every short
 * series of events, spread over two workers and a KV that may be slow. GitHub, the Cloud API
 * and KV are small fakes that note each step no check may take.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KVNamespace } from '../src/env.js';

vi.mock('../src/github-api.js', async (original) => ({ ...(await original<object>()), createAppJwt: async () => 'jwt' }));

const HEAD = 'a'.repeat(40);
const NEXT = 'b'.repeat(40);
const MINUTE = 60_000;

interface Check { sha: string; status: string; conclusion?: string; output?: { title: string; summary: string }; hasResult?: boolean }
interface CloudRun { id: string; key: string; url: string; body: { checkRunId: number; installationId: number; github: object }; finished?: boolean }
type Isolate = 'a' | 'b';
type KvMode = 'no KV' | 'KV' | 'slow KV';

/** Two workers with memories of their own. Loaded once, and emptied before each test. */
const isolates = {} as Record<Isolate, { app: typeof import('../src/handler.js'); sweep: typeof import('../src/run.js') }>;
for (const name of ['a', 'b'] as const) {
  vi.resetModules();
  isolates[name] = { app: await import('../src/handler.js'), sweep: await import('../src/run.js') };
}

let checks: Check[];
let runs: CloudRun[];
let wrong: string[];
let files: Record<string, string>;
/** The open pull requests, and the newest commit of all of them. */
let open: Set<number>;
let head: string;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const NOT_RUN = 'Visual check did not run';

/** Where a worker stops: it hears nothing more from the given call on, and that one may or may not have had its effect. */
interface Stop { at: number; hasEffect: boolean; calls: string[]; onStop: () => void }
const stopping = new AsyncLocalStorage<Stop>();
async function call<T>(name: string, work: () => T | Promise<T>): Promise<T> {
  const stop = stopping.getStore();
  if (!stop) return work();
  const nth = stop.calls.push(name);
  if (nth < stop.at) return work();
  if (nth === stop.at && stop.hasEffect) await work();
  stop.onStop();
  return new Promise<never>(() => {});
}

/** Does something until the call with this number. Answers with the names of the calls. */
async function cutAt(at: number, hasEffect: boolean, work: () => Promise<unknown>): Promise<string[]> {
  const calls: string[] = [];
  await new Promise<void>((resolve, reject) => {
    stopping.run({ at, hasEffect, calls, onStop: resolve }, () => void work().then(() => resolve(), reject));
  });
  return calls;
}

beforeEach(() => {
  for (const method of ['error', 'warn'] as const) vi.spyOn(console, method).mockImplementation(() => {});
  vi.stubGlobal('fetch', (input: string, init: RequestInit = {}) => {
    const url = new URL(String(input));
    return call(`${init.method ?? 'GET'} ${url.pathname}`, () => answer(url, init));
  });
  const answer = async (url: URL, init: RequestInit) => {
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    if (url.hostname === 'cloudflare-dns.com') {
      return json({ Answer: url.searchParams.get('type') === 'AAAA' ? [] : [{ type: 1, data: '93.184.216.34' }] });
    }
    if (url.pathname === '/v1/run') {
      const key = new Headers(init.headers).get('Idempotency-Key')!;
      const known = runs.find((run) => run.key === key);
      if (known && known.url !== body.url) return json({ error: 'This Idempotency-Key was used for another url' }, 409);
      if (!known) runs.push({ id: `run_${runs.length + 1}`, key, url: body.url, body });
      return json({ id: (known ?? runs.at(-1)!).id }, 202);
    }
    if (url.pathname.endsWith('/access_tokens')) return json({ token: 't' }, 201);
    if (/\/commits\/\w+\/check-runs$/.test(url.pathname)) {
      return json({ check_runs: checks.flatMap((check, i) => (url.pathname.includes(check.sha) ? [{ id: i + 1, ...check }] : [])) });
    }
    if (url.pathname.endsWith('/check-runs')) return json({ id: checks.push({ sha: body.head_sha, ...body }) }, 201);
    const id = Number(/\/check-runs\/(\d+)$/.exec(url.pathname)?.[1]);
    if (id) {
      const check = checks[id - 1]!;
      if (body) {
        const title = body.output?.title;
        if (check.status === 'completed' && body.status && body.status !== 'completed') wrong.push(`check ${id} was opened again`);
        if (check.hasResult && title === NOT_RUN) wrong.push(`check ${id} lost its result`);
        Object.assign(check, body);
        if (body.conclusion && title !== NOT_RUN) check.hasResult = true;
      }
      return json({ id, ...check });
    }
    const number = Number(/\/pulls\/(\d+)$/.exec(url.pathname)?.[1]);
    if (number) return json({ state: open.has(number) ? 'open' : 'closed', head: { sha: head }, base: { ref: 'main' } });
    const commit = /\/commits\/(\w+)\/pulls$/.exec(url.pathname)?.[1];
    if (commit) return json([...open].map((number) => ({ number, state: 'open', head: { sha: head, repo: { full_name: 'acme/web' } } })));
    const file = files[`${url.searchParams.get('ref')}:${url.pathname.split('/contents/')[1]}`];
    return file ? json({ sha: 'x', encoding: 'base64', content: Buffer.from(file).toString('base64') }) : json({}, 404);
  };
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A KV in which another worker sees a change only after `settle`, if it is slow. */
function kvFor(mode: KvMode) {
  const shared = new Map<string, string>();
  const own = { a: new Map<string, string | null>(), b: new Map<string, string | null>() };
  let written: [string, string | null][] = [];
  const settle = () => {
    for (const [key, value] of written) if (value === null) shared.delete(key); else shared.set(key, value);
    written = [];
    own.a.clear();
    own.b.clear();
  };
  const view = (isolate: Isolate): KVNamespace => {
    const write = async (key: string, value: string | null) => {
      written.push([key, value]);
      own[isolate].set(key, value);
      if (mode === 'KV') settle();
    };
    const read = (key: string) => (own[isolate].has(key) ? own[isolate].get(key)! : shared.get(key) ?? null);
    return {
      get: (key) => call(`get ${key}`, () => read(key)),
      put: (key, value) => call(`put ${key}`, () => write(key, value)),
      delete: (key) => call(`delete ${key}`, () => write(key, null)),
      list: ({ prefix }) => call(`list ${prefix}`, () => ({
        keys: [...new Set([...shared.keys(), ...own[isolate].keys()])]
          .filter((key) => key.startsWith(prefix) && read(key) !== null).map((name) => ({ name })),
        list_complete: true,
      })),
    };
  };
  return { settle, view };
}

/** One pull request (7), another one for the same commit (8), and everything that can happen to them. */
function world(mode: KvMode) {
  [checks, runs, wrong, files] = [[], [], [], {}];
  isolates.a.app.clearPreviewUrlCache();
  isolates.b.app.clearPreviewUrlCache();
  const kv = kvFor(mode);
  const start = Date.now();
  let now = start;
  head = HEAD;
  let base = 'main';
  open = new Set();
  const deployed = new Set<string>();
  let timedOut = false;
  const repository = { id: 55, name: 'web', owner: { login: 'acme' }, full_name: 'acme/web' };
  const installation = { id: 123 };
  const env = (isolate: Isolate) => ({
    GITHUB_WEBHOOK_SECRET: 's', GITHUB_APP_ID: '1', GITHUB_APP_PRIVATE_KEY: 'x', FRONTGUARD_API_URL: 'https://api.frontguard.dev',
    FRONTGUARD_CALLBACK_SECRET: 'cb', FRONTGUARD_INSTALLATION_KEYS: '{"123":"fg_key"}', KV: mode === 'no KV' ? undefined : kv.view(isolate),
  });
  const send = async (isolate: Isolate, event: string, payload: object) => {
    const body = JSON.stringify({ repository, installation, ...payload });
    const signature = 'sha256=' + createHmac('sha256', 's').update(body).digest('hex');
    const res = await isolates[isolate].app.createGitHubApp().request(
      '/webhook', { method: 'POST', body, headers: { 'x-github-event': event, 'x-hub-signature-256': signature } }, env(isolate),
    );
    if (res.status >= 500) wrong.push(`${event} was answered with ${res.status}`);
    return (await res.json()) as Record<string, unknown>;
  };
  const pull = (isolate: Isolate, action: string, number = 7, more: object = {}) => {
    if (action === 'closed') open.delete(number);
    else if (action !== 'edited') open.add(number);
    const repo = { full_name: 'acme/web' };
    return send(isolate, 'pull_request', {
      action, number, pull_request: { head: { sha: head, ref: 'feature', repo }, base: { ref: base, repo }, html_url: 'x' }, ...more,
    });
  };
  const deploy = (isolate: Isolate, host: string) => {
    deployed.add(head);
    return send(isolate, 'deployment_status', {
      deployment: { sha: head, environment: `Preview – ${host}` },
      deployment_status: { state: 'success', environment_url: `https://${host}-git-${head[0]}.vercel.app` },
    });
  };
  const complete = async (isolate: Isolate) => {
    for (const run of runs.filter(({ finished }) => !finished)) {
      const res = await isolates[isolate].app.createGitHubApp().request(`/runs/${run.body.checkRunId}/complete`, {
        method: 'POST', headers: { Authorization: 'Bearer cb' },
        body: JSON.stringify({ ...run.body.github, installationId: 123, runId: run.id, conclusion: 'success', total: 1 }),
      }, env(isolate));
      // The Cloud API sends a result again until it is taken.
      run.finished = res.status === 200;
    }
  };
  const sweep = (isolate: Isolate) => isolates[isolate].sweep.sweepPending(env(isolate), now);

  const events = {
    opened: (i: Isolate) => pull(i, 'opened'),
    ready: (i: Isolate) => pull(i, 'ready_for_review'),
    'other PR': (i: Isolate) => pull(i, 'opened', 8),
    'other PR closed': (i: Isolate) => pull(i, 'closed', 8),
    pushed: (i: Isolate) => {
      const before = head;
      head = NEXT;
      open.delete(8);
      return pull(i, 'synchronize', 7, { before });
    },
    closed: (i: Isolate) => pull(i, 'closed'),
    'new base': (i: Isolate) => {
      base = 'next';
      return pull(i, 'edited', 7, { changes: { base: { ref: { from: 'main' } } } });
    },
    're-run': (i: Isolate) => send(i, 'check_run', {
      action: 'rerequested', check_run: { head_sha: head, pull_requests: [{ number: 7, head: { ref: 'feature' }, base: { ref: base } }] },
    }),
    web: (i: Isolate) => deploy(i, 'web'),
    docs: (i: Isolate) => deploy(i, 'docs'),
    result: complete,
    sweep,
    'half an hour': (i: Isolate) => {
      now += 31 * MINUTE;
      timedOut = true;
      return sweep(i);
    },
    'KV settles': async () => kv.settle(),
  };

  /** Lets everything that is under way come to its end. */
  const finish = async () => {
    for (let round = 0; round < 3; round++) {
      kv.settle();
      await sweep('a');
      kv.settle();
      if (mode !== 'no KV') await sweep('b');
      await complete('a');
      now += 31 * MINUTE;
    }
  };
  /** What must hold in the end, whatever happened. */
  const verify = () => {
    const problems = [...wrong];
    checks.forEach((check, i) => {
      if (check.status !== 'completed') problems.push(`check ${i + 1} is still ${check.status}`);
      const own = runs.filter((run) => run.body.checkRunId === i + 1);
      if (own.length > 1) problems.push(`check ${i + 1} has ${own.length} runs`);
      if (own.length === 1 && !check.hasResult) problems.push(`check ${i + 1} does not show its result`);
      if (own.length === 0 && check.hasResult) problems.push(`check ${i + 1} shows a result of no run`);
    });
    if (runs.some((run) => !run.finished)) problems.push('a result was refused');
    checks.forEach(({ sha, conclusion }, i) => {
      // GitHub merges with it, whatever the ones before it said.
      if (conclusion === 'neutral' && checks.slice(0, i).some((other) => other.sha === sha && other.hasResult)) problems.push(`check ${i + 1} hides a result`);
    });
    // Somebody waits for the newest check of the newest commit.
    if (open.size > 0 && deployed.has(head) && !timedOut) {
      const newest = checks.filter(({ sha }) => sha === head).at(-1);
      if (newest && !newest.hasResult) problems.push('the newest check was not tested');
    }
    return problems;
  };
  return { events, finish, verify };
}
type Event = keyof ReturnType<typeof world>['events'];

const MODES: KvMode[] = ['no KV', 'KV', 'slow KV'];
const statuses = () => checks.map((check) => (check.status !== 'completed' ? check.status : check.hasResult ? 'result' : 'ended')).join(' ');

describe.each(MODES)('each event in each state (%s)', (mode) => {
  const states: Record<string, Event[]> = {
    'no check': [],
    waiting: ['opened'],
    running: ['opened', 'web'],
    finished: ['opened', 'web', 'result'],
  };
  // What the checks are afterwards, in the order in which they were made.
  it.each<[Event, string, string, string, string]>([
    // event         no check       waiting               running                    finished
    ['ready',        'queued',      'ended queued',       'in_progress in_progress', 'result in_progress'],
    ['re-run',       'queued',      'ended queued',       'in_progress in_progress', 'result in_progress'],
    ['other PR',     'queued',      'ended queued',       'in_progress in_progress', 'result in_progress'],
    ['pushed',       'queued',      'ended queued',       'in_progress queued',      'result queued'],
    ['closed',       '',            'ended',              'in_progress',             'result'],
    ['new base',     '',            'ended queued',       'in_progress',             'result'],
    ['web',          '',            'in_progress',        'in_progress',             'result'],
    ['docs',         '',            'in_progress',        'in_progress',             'result'],
    ['result',       '',            'queued',             'result',                  'result'],
    ['sweep',        '',            'queued',             'in_progress',             'result'],
    ['half an hour', '',            'ended',              'in_progress',             'result'],
  ])('%s', async (event, ...expected) => {
    for (const [i, [state, before]] of Object.entries(states).entries()) {
      const { events, finish, verify } = world(mode);
      for (const name of before) await events[name]('a');
      await events[event]('a');
      expect(statuses(), `${event} while ${state}`).toBe(expected[i]);
      await finish();
      expect(verify(), `${event} while ${state}`).toEqual([]);
    }
  });
});

it('says why a check ended without a result, and what one that runs is testing', async () => {
  const reasonAfter = async (...names: Event[]) => {
    const { events } = world('KV');
    for (const name of names) await events[name]('a');
    return checks[0]!.output!.summary;
  };
  expect(await reasonAfter('opened', 'closed')).toMatch(/pull request was closed/);
  expect(await reasonAfter('opened', 'pushed')).toMatch(/newer commit/);
  expect(await reasonAfter('opened', 'ready')).toMatch(/newer check of this commit/);
  expect(await reasonAfter('opened', 'web')).toContain('`web-git-a.vercel.app`');
  expect(await reasonAfter('web', 'opened')).toContain('`web-git-a.vercel.app`');
  expect(checks[0]!.output!.title).toBe('Testing the preview');
});

it('keeps the check of a commit waiting while one of its pull requests is open', async () => {
  const { events } = world('KV');
  await events.opened('a');
  await events['other PR']('a');
  await events['other PR closed']('a');
  expect(statuses()).toBe('ended queued');
  await events.web('a');
  expect(runs[0]!.body.github).toMatchObject({ prNumber: 7, repositoryId: 55 });
  const again = world('KV');
  for (const name of ['opened', 'other PR', 'other PR closed', 'closed'] as const) await again.events[name]('b');
  expect(statuses()).toBe('ended ended');
});

it('keeps the check of a pull request that was opened again at the same moment', async () => {
  const { events } = world('KV');
  await events.opened('a');
  // GitHub may deliver the two in any order.
  await events.closed('a');
  await events.ready('a');
  open.delete(7);
  const late = events.closed('b');
  open.add(7);
  await late;
  expect(statuses()).toBe('ended queued');
});

it('reads the settings of the new base', async () => {
  const { events } = world('KV');
  files['next:.github/frontguard.yml'] = 'routes: [/new]';
  await events.opened('a');
  await events['new base']('a');
  await events.web('a');
  expect(runs).toMatchObject([{ body: { checkRunId: 2, routes: [{ path: '/new' }] } }]);
});

it.each(['at the same moment', 'one after the other'])('names the preview that was tested when two workers saw two %s', async (when) => {
  const { events } = world('KV');
  await events.opened('b');
  const first = events.web('a');
  if (when === 'one after the other') await first;
  await Promise.all([first, events.docs('b')]);
  expect(statuses()).toBe('in_progress');
  await events.result('b');
  expect(runs).toHaveLength(1);
  expect(checks[0]!.output!.summary).toContain(`This check tested \`${new URL(runs[0]!.url).hostname}\``);
});

it('does not end a check that another worker has started', async () => {
  const { events } = world('KV');
  await events.opened('a');
  await events.web('b');
  await events.closed('a');
  expect(statuses()).toBe('in_progress');
});

it.each(MODES)('comes to a good end after any three events (%s)', async (mode) => {
  const names = Object.keys(world(mode).events) as Event[];
  // Another "opened" and a re-run take the same way as "ready".
  const usable = names.filter((name) => !['opened', 're-run'].includes(name) && (mode === 'slow KV' || name !== 'KV settles'));
  // Without KV a worker knows nothing of another one.
  const workers = {
    'no KV': [['a', 'a', 'a']], KV: [['a', 'b', 'a'], ['b', 'a', 'a']], 'slow KV': [['a', 'b', 'a'], ['b', 'a', 'a'], ['b', 'b', 'a'], ['a', 'a', 'a']],
  }[mode] as Isolate[][];
  const bad: string[] = [];
  for (const one of usable) for (const two of usable) for (const three of usable) {
    for (const on of workers) {
      const { events, finish, verify } = world(mode);
      const series: Event[] = ['opened', one, two, three];
      for (const [i, name] of series.entries()) await events[name](i === 0 ? 'a' : on[i - 1]!);
      await finish();
      const problems = verify();
      if (problems.length > 0) bad.push(`${series.map((name, i) => `${name}@${i === 0 ? 'a' : on[i - 1]}`).join(', ')}: ${problems.join('; ')}`);
    }
  }
  expect(bad.slice(0, 15), `${bad.length} series`).toEqual([]);
}, 240_000);

it.each(['KV', 'slow KV'] as const)('comes to a good end when two events arrive at once (%s)', async (mode) => {
  const names = (Object.keys(world(mode).events) as Event[]).filter((name) => name !== 'KV settles');
  const bad: string[] = [];
  for (const before of [['opened'], ['opened', 'web']] as Event[][]) for (const one of names) for (const two of names) for (const on of ['a', 'b'] as const) {
    const { events, finish, verify } = world(mode);
    for (const name of before) await events[name]('a');
    await Promise.all([events[one]('a'), events[two](on)]);
    await finish();
    const problems = verify();
    if (problems.length > 0) bad.push(`${before.join(', ')}, ${one}@a with ${two}@${on}: ${problems.join('; ')}`);
  }
  expect(bad.slice(0, 15), `${bad.length} series`).toEqual([]);
}, 120_000);

describe('when a worker stops in the middle of its work', () => {
  /** One event that is cut off at every call that it makes, before and after the call has had its effect. */
  async function cutOff(mode: KvMode, before: Event[], event: Event, after: Event[] = []): Promise<{ bad: string[]; calls: number }> {
    const bad: string[] = [];
    let most = 0;
    for (const hasEffect of [false, true]) for (let at = 1; ; at++) {
      const { events, finish, verify } = world(mode);
      for (const name of before) await events[name]('a');
      const calls = await cutAt(at, hasEffect, () => events[event]('a'));
      if (calls.length < at) break;
      most = at;
      isolates.a.app.clearPreviewUrlCache();
      for (const name of after) await events[name]('b');
      vi.setSystemTime(Date.now() + 6 * MINUTE);
      await finish();
      const isKept = event !== 'web' || calls.slice(0, hasEffect ? at : at - 1).some((name) => name.startsWith('put preview:'));
      // A preview that KV does not have yet is lost, and the check says that none was reported.
      const problems = verify().filter((problem) => isKept || problem !== 'the newest check was not tested');
      // Without the first note of it nobody knows of the event.
      if (checks.length === 0 && open.has(7) && !(at === 1 && !hasEffect)) problems.push('there is no check');
      const asked = [...before, event].filter((name) => ['opened', 'pushed', 're-run'].includes(name)).length;
      if (after.length === 0 && checks.length > asked) problems.push(`${checks.length} checks`);
      if (problems.length > 0) bad.push(`${hasEffect ? 'after' : 'before'} ${at} ${calls[at - 1]}: ${problems.join('; ')}`);
    }
    return { bad, calls: most };
  }
  beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'] }));
  afterEach(() => void vi.useRealTimers());

  it.each<[Event[], Event, Event[]?]>([
    [[], 'opened'],
    [['web'], 'opened'],
    [['web'], 'opened', ['re-run']],
    [[], 'opened', ['re-run', 'web']],
    [['web'], 'opened', ['closed']],
    [['web'], 'opened', ['pushed']],
    [['opened'], 'web'],
    [['opened'], 'web', ['re-run']],
    [['opened'], 'closed'],
    [['opened'], 'pushed'],
    [['opened'], 'half an hour'],
    [['opened'], 're-run'],
  ])('the schedule brings the check to an end: %j, then %s, then %j', async (before, event, after) => {
    for (const mode of ['KV', 'slow KV'] as const) {
      const { bad, calls } = await cutOff(mode, before, event, after);
      expect(calls).toBeGreaterThan(5);
      expect(bad, mode).toEqual([]);
    }
  });

  it('goes on where the schedule itself was stopped', async () => {
    const bad: string[] = [];
    for (let at = 1; at < 60; at++) for (const hasEffect of [false, true]) {
      const { events, finish, verify } = world('KV');
      await events.web('a');
      const cut = async (event: Event, n: number, effect: boolean) => {
        await cutAt(n, effect, () => events[event]('a'));
        isolates.a.app.clearPreviewUrlCache();
        vi.setSystemTime(Date.now() + 6 * MINUTE);
      };
      await cut('opened', 5, true);
      await cut('half an hour', at, hasEffect);
      await finish();
      const problems = [...verify(), ...(checks.length === 1 && runs.length === 1 ? [] : [`${checks.length} checks, ${runs.length} runs`])];
      if (problems.length > 0) bad.push(`${at} ${hasEffect}: ${problems.join('; ')}`);
    }
    expect(bad).toEqual([]);
  });
});
