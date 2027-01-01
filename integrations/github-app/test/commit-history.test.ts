/**
 * GitHub looks at the newest check of a commit only, and merges with `neutral`. So no check without a comparison may take the
 * place of one that compared the pages, or that blocked. Also what a merge queue hears about its pull requests.
 */
import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearPreviewUrlCache, createGitHubApp, type KVNamespace } from '../src/handler.js';
import { sweepPending } from '../src/run.js';

vi.mock('../src/github-api.js', async (original) => ({ ...(await original<object>()), createAppJwt: async () => 'jwt' }));

const SHA = 'a'.repeat(40);
const MINUTE = 60_000;
interface Check { head_sha: string; status: string; conclusion?: string; output?: { title: string; summary: string } }
let checks: Check[];
let runs: Array<{ url: string; checkRunId: number }>;
/** Answers of GitHub by the end of their path. */
let github: Record<string, unknown>;
let isListDown: boolean;
let entries: Map<string, string>;
let hasKv: boolean;
let hasKey: boolean;
let hasTemplate: boolean;
/** Waits before GitHub takes the change of a check. */
let beforeChange: ((id: number) => Promise<void> | void) | undefined;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((work: () => void) => queueMicrotask(work)) as never);
  for (const method of ['error', 'warn'] as const) vi.spyOn(console, method).mockImplementation(() => {});
  [hasTemplate, beforeChange] = [false, undefined];
  clearPreviewUrlCache();
  [checks, runs, github, isListDown, entries, hasKv, hasKey] = [[], [], {}, false, new Map(), true, true];
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    if (url.hostname === 'cloudflare-dns.com') return json({ Answer: url.searchParams.get('type') === 'AAAA' ? [] : [{ type: 1, data: '93.184.216.34' }] });
    if (url.pathname === '/v1/run') return json({ id: `run_${runs.push({ url: body.url, checkRunId: body.checkRunId })}` }, 202);
    if (url.pathname.endsWith('/access_tokens')) return json({ token: 't' }, 201);
    const listed = /\/commits\/(\w+)\/check-runs$/.exec(url.pathname)?.[1];
    if (listed) return isListDown ? json({}, 502) : json({ check_runs: checks.flatMap((check, i) => (check.head_sha === listed ? [{ id: i + 1, ...check }] : [])).reverse() });
    if (url.pathname.endsWith('/check-runs')) return json({ id: checks.push(body) }, 201);
    const id = Number(/\/check-runs\/(\d+)$/.exec(url.pathname)?.[1]);
    if (id) await beforeChange?.(id);
    if (id) return json({ id, ...Object.assign(checks[id - 1]!, body) });
    const known = Object.keys(github).find((path) => url.pathname.endsWith(path));
    return known ? json(github[known]) : json({}, 404);
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const KV: KVNamespace = {
  get: async (key) => entries.get(key) ?? null,
  put: async (key, value) => void entries.set(key, value),
  delete: async (key) => void entries.delete(key),
  list: async ({ prefix }) => ({ keys: [...entries.keys()].filter((key) => key.startsWith(prefix)).map((name) => ({ name })), list_complete: true }),
};
const env = () => ({
  GITHUB_WEBHOOK_SECRET: 's', GITHUB_APP_ID: '1', GITHUB_APP_PRIVATE_KEY: 'x', FRONTGUARD_API_URL: 'https://api.frontguard.dev',
  FRONTGUARD_CALLBACK_SECRET: 'cb', ...(hasKey ? { FRONTGUARD_INSTALLATION_KEYS: '{"3":"fg_key"}' } : {}), ...(hasKv ? { KV } : {}),
  ...(hasTemplate ? { FRONTGUARD_PREVIEW_URL_TEMPLATE: 'https://pr-{pr}.example.com' } : {}),
});
async function send(event: string, payload: object): Promise<{ status: number; body: Record<string, unknown> }> {
  const body = JSON.stringify({ repository: { name: 'web', owner: { login: 'acme' }, full_name: 'acme/web' }, installation: { id: 3 }, ...payload });
  const signature = 'sha256=' + createHmac('sha256', 's').update(body).digest('hex');
  const res = await createGitHubApp().request('/webhook', { method: 'POST', body, headers: { 'x-github-event': event, 'x-hub-signature-256': signature } }, env());
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}
const pull = (action: string) => {
  const repo = { full_name: 'acme/web' };
  return send('pull_request', { action, number: 7, pull_request: { head: { sha: SHA, ref: 'feature', repo }, base: { ref: 'main', repo }, html_url: 'x' } });
};
const rerun = () => send('check_run', { action: 'rerequested', check_run: { head_sha: SHA, pull_requests: [{ number: 7, head: { ref: 'feature' }, base: { ref: 'main' } }] } });
const deploy = () => send('deployment_status', { deployment: { sha: SHA, environment: 'Preview' }, deployment_status: { state: 'success', environment_url: 'https://web-1.vercel.app' } });
const finish = async (checkRunId: number, result: object) =>
  (await createGitHubApp().request(`/runs/${checkRunId}/complete`, {
    method: 'POST', headers: { Authorization: 'Bearer cb' }, body: JSON.stringify({ owner: 'acme', repo: 'web', commitSha: SHA, installationId: 3, ...result }),
  }, env())).status;
/** Every preview and every isolate is forgotten. The schedule goes on for 35 minutes. */
const forget = () => {
  clearPreviewUrlCache();
  for (const key of entries.keys()) if (/^(preview|tested):/.test(key)) entries.delete(key);
};
const wait = async () => {
  for (let i = 0; i < 7; i++) {
    vi.setSystemTime(Date.now() + 5 * MINUTE);
    await sweepPending(env());
  }
};
const DEPLOYMENTS = {
  '/deployments': [{ id: 9, sha: SHA, environment: 'Preview', created_at: '2026-12-01T00:00:00Z' }],
  // A deployment of a newer commit has made it inactive.
  '/deployments/9/statuses': [{ state: 'inactive' }, { state: 'success', environment_url: 'https://web-1.vercel.app' }, { state: 'pending' }],
};
const STATUSES = { [`/commits/${SHA}/statuses`]: [{ state: 'success', context: 'Vercel', target_url: 'https://web-1.vercel.app', created_at: '2026-12-01T00:00:00Z' }] };

const EVENTS = {
  're-run': rerun,
  'closed and reopened': async () => {
    await pull('closed');
    await pull('reopened');
  },
  'ready for review': () => pull('ready_for_review'),
  'closed while it waits': async () => {
    await pull('ready_for_review');
    await pull('closed');
  },
  're-run without an API key': () => {
    hasKey = false;
    github = DEPLOYMENTS;
    return rerun();
  },
};
const EARLIER = ['none', 'neutral', 'success', 'failure', 'action_required', 'failure, then neutral', 'still running'] as const;

describe.each([['KV', true], ['no KV', false]])('a check after others of the same commit (%s)', (_name, withKv) => {
  /** The conclusion of the newest check. `preview` is whether GitHub still knows the deployment. */
  const after = async (event: keyof typeof EVENTS, earlier: (typeof EARLIER)[number], preview: 'gone' | 'deployment' | 'status') => {
    hasKv = withKv;
    if (earlier === 'still running') checks.push({ head_sha: SHA, status: 'in_progress' });
    else if (earlier !== 'none') checks.push(...earlier.split(', then ').map((conclusion) => ({ head_sha: SHA, status: 'completed', conclusion })));
    await deploy();
    vi.setSystemTime(Date.now() + 8 * 24 * 60 * MINUTE);
    forget();
    if (preview !== 'gone') github = preview === 'status' ? STATUSES : DEPLOYMENTS;
    await EVENTS[event]();
    await wait();
    const newest = checks.at(-1)!;
    return newest.status === 'completed' ? newest.conclusion : newest.status;
  };

  // event × earlier result, when the preview is gone
  it.each<[keyof typeof EVENTS, ...string[]]>([
    // event                       none       neutral    success            failure            action_required    old neutral        still running
    ['re-run',                     'neutral', 'neutral', 'action_required', 'action_required', 'action_required', 'action_required', 'action_required'],
    ['closed and reopened',        'neutral', 'neutral', 'action_required', 'action_required', 'action_required', 'action_required', 'action_required'],
    ['ready for review',           'neutral', 'neutral', 'action_required', 'action_required', 'action_required', 'action_required', 'action_required'],
    ['closed while it waits',      'neutral', 'neutral', 'action_required', 'action_required', 'action_required', 'action_required', 'action_required'],
    ['re-run without an API key',  'neutral', 'neutral', 'action_required', 'action_required', 'action_required', 'action_required', 'action_required'],
  ])('%s, without a preview', async (event, ...expected) => {
    for (const [i, earlier] of EARLIER.entries()) {
      forget();
      entries.clear();
      [checks, runs, github, hasKey] = [[], [], {}, true];
      expect(await after(event, earlier, 'gone'), earlier).toBe(expected[i]);
      if (expected[i] === 'action_required') expect(checks.at(-1)!.output!.summary, earlier).toMatch(/re-run this check, or push a new commit/);
    }
  });

  it.each(['re-run', 'closed and reopened', 'ready for review'] as const)('%s, while GitHub knows the preview', async (event) => {
    for (const preview of ['deployment', 'status'] as const) for (const earlier of EARLIER) {
      forget();
      entries.clear();
      [checks, runs, github] = [[], [], {}];
      expect(await after(event, earlier, preview), `${earlier}, ${preview}`).toBe('in_progress');
      expect(runs).toMatchObject([{ url: 'https://web-1.vercel.app', checkRunId: checks.length }]);
    }
  });
});

// R-1374, R-1378
it.each(['replaces several checks at once', 'opens several checks without an API key'])('stays neutral when one push to several pull requests %s', async (what) => {
  const withoutKey = what.includes('without');
  if (withoutKey) hasKey = false;
  const methods = { ...KV } as Required<KVNamespace>;
  let seed = 0;
  /** Each request of a worker takes a while of its own. */
  const lag = async () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    for (let turns = (seed >> 8) % 12; turns > 0; turns--) await new Promise((next) => setImmediate(next));
  };
  for (const name of ['get', 'put', 'delete', 'list'] as const) {
    vi.spyOn(KV, name).mockImplementation((async (...args: [never, never]) => {
      await lag();
      return methods[name](...args);
    }) as never);
  }
  const repo = { full_name: 'acme/web' };
  const ends: unknown[] = [];
  for (let round = 1; round <= 12; round++) {
    seed = round;
    [checks.length, runs.length] = [0, 0];
    entries.clear();
    await Promise.all([7, 8, 9].map((number) => send('pull_request', { action: 'synchronize', number, pull_request: { head: { sha: SHA, ref: 'feature', repo }, base: { ref: `b${number}`, repo }, html_url: 'x' } })));
    await wait();
    ends.push(checks.at(-1)?.conclusion);
    if (withoutKey) expect(checks.at(-1)?.output?.summary).not.toContain('under way');
  }
  expect(ends).toEqual(Array(12).fill('neutral'));
});

// R-1394
it('looks at the newest check again later, when GitHub does not answer as the earlier one ends', async () => {
  [hasKey, hasTemplate] = [false, true];
  let letGo!: () => void;
  const held = new Promise<void>((resolve) => { letGo = resolve; });
  beforeChange = (id) => (id === 1 ? held : undefined);
  const earlier = pull('opened');
  await vi.waitFor(() => expect(checks).toHaveLength(1));
  const repo = { full_name: 'acme/web' };
  await send('pull_request', { action: 'opened', number: 8, pull_request: { head: { sha: SHA, ref: 'other', repo }, base: { ref: 'main', repo }, html_url: 'x' } });
  expect(checks.map(({ conclusion }) => conclusion)).toEqual([undefined, 'action_required']);
  [beforeChange, isListDown] = [undefined, true];
  letGo();
  await earlier;
  expect(checks.map(({ conclusion }) => conclusion)).toEqual(['neutral', 'action_required']);
  isListDown = false;
  await wait();
  expect(checks.map(({ conclusion }) => conclusion)).toEqual(['neutral', 'neutral']);
});

it.each(['no API key', 'a repair'])('may be neutral when only a check that waited was there before: %s', async (why) => {
  await pull('opened');
  if (why === 'no API key') hasKey = false;
  else {
    const file = (text: string) => ({ sha: 'x', encoding: 'base64', content: Buffer.from(text).toString('base64') });
    let asked = 0;
    Object.defineProperty(github, '/contents/.github/frontguard.yml', { enumerable: true, get: () => file(asked++ === 0 ? 'routes: [' : 'routes: [/]') });
    github['/v1/run/validate'] = { valid: true };
    github['/compare/main...' + SHA] = {};
  }
  Object.assign(github, DEPLOYMENTS);
  await pull('ready_for_review');
  expect(checks).toMatchObject([{ conclusion: 'neutral' }, { conclusion: 'neutral' }]);
});

it('finds a preview whose event came to another worker', async () => {
  hasKv = false;
  await pull('opened');
  expect(checks[0]!.status).toBe('queued');
  github = DEPLOYMENTS;
  await wait();
  expect(runs).toMatchObject([{ checkRunId: 1 }]);
});

it('tests the newest deployment, and none to production', async () => {
  const deployment = (id: number, environment: string, day: number) => ({ id, sha: SHA, environment, created_at: `2026-12-0${day}T00:00:00Z` });
  const online = (host: string) => [{ state: 'success', environment_url: `https://${host}.vercel.app` }];
  github = {
    '/deployments': [deployment(4, 'Production – web', 4), deployment(3, 'Preview', 3), deployment(2, 'Preview', 2)],
    '/deployments/4/statuses': online('live'), '/deployments/3/statuses': online('new'), '/deployments/2/statuses': online('old'),
  };
  await pull('opened');
  expect(runs).toMatchObject([{ url: 'https://new.vercel.app' }]);
});

it('stays open until GitHub says what the earlier checks were', async () => {
  checks.push({ head_sha: SHA, status: 'completed', conclusion: 'failure' });
  await rerun();
  isListDown = true;
  await wait();
  expect(checks[1]!.status).toBe('queued');
  isListDown = false;
  await sweepPending(env());
  expect(checks[1]).toMatchObject({ status: 'completed', conclusion: 'action_required' });
});

describe('a run that compared nothing', () => {
  const RUN = { conclusion: 'neutral', title: 'First run, nothing to compare with yet', total: 1 };
  it.each([['none', 'neutral'], ['neutral', 'neutral'], ['action_required', 'neutral'], ['success', 'neutral'], ['failure', 'action_required']])('after %s ends as %s', async (earlier, expected) => {
    if (earlier !== 'none') checks.push({ head_sha: SHA, status: 'completed', conclusion: earlier });
    await pull('opened');
    await deploy();
    expect(await finish(checks.length, RUN)).toBe(200);
    expect(checks.at(-1)).toMatchObject({ conclusion: expected, output: { title: RUN.title } });
    if (expected === 'action_required') expect(checks.at(-1)!.output!.summary).toMatch(/save their screenshots as baselines. Then re-run/);
  });

  const FAILURE = { conclusion: 'failure', title: '1 screenshot could not be compared', errors: 1, total: 1 };
  /** Two runs of one commit, because somebody marks the pull request as ready while the first is under way. */
  const startTwo = async () => {
    await pull('opened');
    await deploy();
    await pull('ready_for_review');
    expect(checks).toMatchObject([{ status: 'in_progress' }, { status: 'in_progress' }]);
  };
  it.each(['first', 'last'])('does not hide the failure of an older one that ends %s', async (when) => {
    await startTwo();
    for (const id of when === 'last' ? [2, 1] : [1, 2]) expect(await finish(id, id === 1 ? FAILURE : { ...RUN, summary: 'Open the run.' })).toBe(200);
    expect(checks).toMatchObject([{ conclusion: 'failure' }, { conclusion: 'action_required', output: { title: RUN.title } }]);
    expect(checks[1]!.output!.summary).toMatch(/^Open the run\..*An earlier check of this commit failed.*Then re-run/s);
    expect(checks[1]!.output!.summary.match(/An earlier check/g)).toHaveLength(1);
    // The Cloud API can send a result twice.
    await finish(1, FAILURE);
    expect(checks[1]!.output!.summary.match(/An earlier check/g)).toHaveLength(1);
  });

  it('does not hide it when both end at the same moment', async () => {
    await startTwo();
    // The older one ends between the look of the newer one at it and the update.
    const answer = globalThis.fetch;
    let isCut = false;
    vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
      if (!isCut && init.method === 'PATCH' && String(input).endsWith('/check-runs/2')) {
        isCut = true;
        expect(await finish(1, FAILURE)).toBe(200);
      }
      return answer(input, init);
    });
    expect(await finish(2, RUN)).toBe(200);
    expect(checks).toMatchObject([{ conclusion: 'failure' }, { conclusion: 'action_required' }]);
  });

  it.each([['neutral', 'neutral'], ['success', 'neutral']])('stays neutral when the older one ends later as %s', async (conclusion, expected) => {
    await startTwo();
    await finish(2, RUN);
    await finish(1, { ...RUN, conclusion });
    expect(checks[1]!.conclusion).toBe(expected);
  });

  it('is sent again while GitHub does not list the checks', async () => {
    await pull('opened');
    await deploy();
    isListDown = true;
    expect(await finish(1, RUN)).toBe(502);
    expect(checks[0]!.status).toBe('in_progress');
  });
});

describe('a merge queue', () => {
  const [BASE, FIRST, SECOND] = ['b', 'c', 'd'].map((letter) => letter.repeat(40)) as [string, string, string];
  const branch = (number: number, on: string) => `gh-readonly-queue/release/2.x/pr-${number}-${on}`;
  const head = (number: number) => String(number).repeat(40);
  /** #1 is on the base branch, and #2 on #1. */
  const queue = (first?: Partial<Check>, second?: Partial<Check>) => {
    github = {
      '/git/matching-refs/heads/gh-readonly-queue/release/2.x/': [
        { ref: `refs/heads/${branch(1, BASE)}`, object: { sha: FIRST } },
        { ref: `refs/heads/${branch(2, FIRST)}`, object: { sha: SECOND } },
      ],
      [`/compare/${BASE}...release%2F2.x`]: { status: 'ahead' },
      '/pulls/1': { state: 'open', head: { sha: head(1) }, base: { ref: 'release/2.x' } },
      '/pulls/2': { state: 'open', head: { sha: head(2) }, base: { ref: 'release/2.x' } },
    };
    for (const [i, check] of [first, second].entries()) if (check) checks.push({ head_sha: head(i + 1), status: 'completed', output: { title: `Title of ${i + 1}`, summary: '' }, ...check });
  };
  const ask = (number: number, on: string, sha: string) => send('merge_group', { action: 'checks_requested', merge_group: { head_sha: sha, head_ref: `refs/heads/${branch(number, on)}` } });
  const [passed, failed] = [{ conclusion: 'success' }, { conclusion: 'failure' }];

  it.each<[Partial<Check> | undefined, Partial<Check> | undefined, string]>([
    [passed, passed, 'success'],
    [passed, { conclusion: 'neutral' }, 'neutral'],
    [passed, failed, 'failure'],
    // The last one alone can let the whole group in.
    [failed, passed, 'failure'],
    [{ conclusion: 'action_required' }, passed, 'action_required'],
    [{ conclusion: 'cancelled' }, { conclusion: 'neutral' }, 'action_required'],
    [undefined, passed, 'action_required'],
    [passed, { status: 'in_progress' }, 'action_required'],
  ])('has %j and %j: %s', async (first, second, expected) => {
    queue(first, second);
    expect((await ask(2, FIRST, SECOND)).status).toBe(200);
    expect(checks.at(-1)).toMatchObject({ head_sha: SECOND, name: 'Frontguard Visual Regression', status: 'completed', conclusion: expected });
    expect(checks.at(-1)!.output!.summary).toMatch(/#1 \(`1111111`\).*#2 \(`2222222`\)/s);
    expect(runs).toEqual([]);
  });

  it('looks at the first pull request alone when it is alone', async () => {
    queue(passed, failed);
    await ask(1, BASE, FIRST);
    expect(checks.at(-1)).toMatchObject({ head_sha: FIRST, conclusion: 'success' });
    expect(checks.at(-1)!.output!.summary).not.toContain('#2');
  });

  it('takes the newest check, and no neutral one that hides a failure', async () => {
    queue(failed);
    checks.push({ head_sha: head(1), status: 'completed', conclusion: 'neutral' });
    await ask(1, BASE, FIRST);
    expect(checks.at(-1)!.conclusion).toBe('failure');
    checks.push({ head_sha: head(1), status: 'completed', conclusion: 'success' });
    await ask(1, BASE, FIRST);
    expect(checks.at(-1)!.conclusion).toBe('success');
  });

  it.each([
    ['the place before it is not known', () => (github['/git/matching-refs/heads/gh-readonly-queue/release/2.x/'] = []), 2],
    ['GitHub does not list the checks', () => (isListDown = true), 1],
    ['a pull request cannot be read', () => delete github['/pulls/1'], 1],
  ])('blocks when %s', async (_why, change, number) => {
    queue(passed, passed);
    github[`/compare/${FIRST}...release%2F2.x`] = { status: 'diverged' };
    change();
    await ask(number, number === 1 ? BASE : FIRST, SECOND);
    expect(checks.at(-1)).toMatchObject({ head_sha: SECOND, conclusion: 'action_required' });
    expect(checks.at(-1)!.output!.summary).toMatch(/could not be read.*Add the pull request to the merge queue again/s);
  });

  it('is asked again with "Re-run", and hears nothing of a group that is gone', async () => {
    queue(passed);
    await send('check_run', { action: 'rerequested', check_run: { head_sha: FIRST, pull_requests: [], check_suite: { head_branch: branch(1, BASE) } } });
    await send('check_suite', { action: 'rerequested', check_suite: { head_sha: FIRST, pull_requests: [], head_branch: branch(1, BASE) } });
    expect(checks.slice(1)).toMatchObject([{ head_sha: FIRST, conclusion: 'success' }, { head_sha: FIRST, conclusion: 'success' }]);
    expect((await send('merge_group', { action: 'destroyed', merge_group: { head_sha: FIRST, head_ref: `refs/heads/${branch(1, BASE)}` } })).body).toMatchObject({ handled: true, triggered: false });
    expect(checks).toHaveLength(3);
  });
});
