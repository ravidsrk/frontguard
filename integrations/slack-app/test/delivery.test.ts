/** Whose key a command uses, and how its result comes back (C-06, C-17, C-18, C-19, C-22). */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index.js';
import type { SlackAppEnv } from '../src/handler.js';
import { consumeRunPolls, type RunPollMessage } from '../src/queue.js';
import { signSlack, stubPublicDnsFetch } from './helpers.js';

const API = 'https://api.example.com';
const HOOK = 'https://hooks.slack.com/r/X';
let submitted: Array<{ url: string; auth: string }>;
let keys: string[];
let answer: (attempt: number) => Response | Promise<Response>;
let replies: Array<{ text: string; blocks?: unknown[] }>;
let run: () => Response;

beforeEach(() => {
  submitted = [];
  keys = [];
  answer = () => Response.json({ id: 'run_1', status: 'queued' }, { status: 202 });
  replies = [];
  run = () => Response.json({ id: 'run_1', status: 'running' });
  vi.stubGlobal('fetch', stubPublicDnsFetch(async (input, init) => {
    const url = String(input);
    if (url === HOOK) {
      replies.push(JSON.parse(String(init!.body)));
      return new Response('ok');
    }
    if (url.includes('/v1/runs/')) return run();
    submitted.push({ url, auth: (init!.headers as Record<string, string>).Authorization! });
    keys.push(new Headers(init!.headers).get('Idempotency-Key')!);
    return answer(submitted.length);
  }));
});
afterEach(() => vi.unstubAllGlobals());

async function command(env: SlackAppEnv, team = 'T1', url = 'https://example.com'): Promise<{ text: string; background: Promise<unknown>[] }> {
  const body = new URLSearchParams({
    command: '/frontguard', text: `status ${url}`, team_id: team, channel_id: 'C1', response_url: HOOK,
  }).toString();
  const ts = String(Math.floor(Date.now() / 1000));
  const background: Promise<unknown>[] = [];
  const res = await worker.fetch(
    new Request('https://slack.example.com/slack/commands', {
      method: 'POST',
      headers: { 'x-slack-request-timestamp': ts, 'x-slack-signature': await signSlack(body, ts, 's') },
      body,
    }),
    { SLACK_SIGNING_SECRET: 's', FRONTGUARD_API_URL: API, ...env },
    { waitUntil: (work: Promise<unknown>) => background.push(work), passThroughOnException() {} } as never,
  );
  return { text: ((await res.json()) as { text: string }).text, background };
}

const pinned = { FRONTGUARD_API_KEY: 'fg_one', FRONTGUARD_SINGLE_TENANT_SLACK_TEAM_ID: 'T1' };
const queued = { ...pinned, RUN_POLL_QUEUE: { send: async () => {} } };

describe('API key of a workspace', () => {
  it('never shares one key between workspaces', async () => {
    for (const [env, team] of [[{ FRONTGUARD_API_KEY: 'fg_one' }, 'T1'], [pinned, 'T2'], [pinned, '']] as const) {
      expect((await command(env, team)).text).toMatch(/missing a Frontguard API key/);
    }
    expect(submitted).toEqual([]);
  });

  it('takes it from the pin, the map or KV, with an optional team', async () => {
    const SLACK_TEAMS = {
      get: async (key: string) =>
        ({
          'team:T3': JSON.stringify({ teamId: 'T3', accessToken: 'xoxb' }),
          'team:T3:credentials': JSON.stringify({ apiKey: 'fg_three', teamId: 'team_3' }),
        })[key] ?? null,
      put: async () => {},
    };
    const FRONTGUARD_WORKSPACE_KEYS = JSON.stringify({ T1: 'fg_map', T2: { apiKey: 'fg_two', teamId: 'team 2' } });
    await command({ ...queued, FRONTGUARD_TEAM_ID: 'team_1' });
    await command({ ...queued, FRONTGUARD_WORKSPACE_KEYS });
    await command({ ...queued, FRONTGUARD_WORKSPACE_KEYS }, 'T2');
    await command({ ...queued, SLACK_TEAMS }, 'T3');
    expect(submitted).toEqual([
      { url: `${API}/v1/run?teamId=team_1`, auth: 'Bearer fg_one' },
      { url: `${API}/v1/run`, auth: 'Bearer fg_map' },
      { url: `${API}/v1/run?teamId=team%202`, auth: 'Bearer fg_two' },
      { url: `${API}/v1/run?teamId=team_3`, auth: 'Bearer fg_three' },
    ]);
  });

  it('does not run with a broken record', async () => {
    for (const FRONTGUARD_WORKSPACE_KEYS of ['{oops', '{"T1":{"apiKey":""}}']) {
      const { text } = await command({ ...queued, FRONTGUARD_WORKSPACE_KEYS });
      expect(text).toBe(':warning: The stored Frontguard API key of this workspace cannot be read. Ask an admin to save it again.');
    }
    expect(submitted).toEqual([]);
  });
});

it('tests an address with a token, and writes it nowhere', async () => {
  const url = 'https://example.com/pricing?plan=pro&token=abc123';
  const kept: unknown[] = [];
  let asked = '';
  answer = () => Response.json({ id: 'run_1', status: 'queued' }, { status: 202 });
  const send = fetch;
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
    if (String(input).endsWith('/v1/run')) asked = JSON.parse(String(init.body)).url;
    return send(input, init);
  });
  run = () => Response.json({ id: 'run_1', status: 'completed', results: [{ status: 'regression' }] });
  const { text, background } = await command({ ...pinned, SLACK_TEAMS: { get: async (key: string) => (key === 'team:T1' ? JSON.stringify({ teamId: 'T1', accessToken: 'xoxb' }) : null), put: async (...args: unknown[]) => void kept.push(args) } }, 'T1', url);
  await Promise.all(background);
  await command({ ...pinned, RUN_POLL_QUEUE: { send: async (m) => void kept.push(m) } }, 'T1', url).then((c) => Promise.all(c.background));
  expect(asked).toBe(url);
  expect(kept).toHaveLength(2);
  expect(replies).toHaveLength(1);
  expect(replies[0]!.text).toContain('https://example.com/pricing?plan=pro');
  expect(JSON.stringify([text, replies, kept])).not.toContain('abc123');
});

describe('without a queue', () => {
  it('promises only what a Worker can do, and names the page of the run', async () => {
    run = () => Response.json({ id: 'run_1', status: 'completed', results: [], reportUrl: '/v1/reports/run_1' });
    const { text, background } = await command(pinned);
    expect(text).toMatch(/within 20 seconds.*Otherwise see https:\/\/api\.example\.com\/dashboard\/runs\/run_1$/);
    await Promise.all(background);
    // The API's report link needs an API key. A person gets the dashboard.
    expect(JSON.stringify(replies[0])).toContain(`"url":"${API}/dashboard/runs/run_1"`);
  });
});

describe('with a queue', () => {
  async function consume(message: Partial<RunPollMessage> = {}) {
    const calls: string[] = [];
    const body: RunPollMessage = {
      runId: 'run_1', url: 'https://example.com', responseUrl: HOOK, channelId: 'C1', teamId: 'T1', since: Date.now(), ...message,
    };
    await worker.queue(
      { messages: [{ body, ack: () => calls.push('ack'), retry: (o) => calls.push(`retry ${o?.delaySeconds}`) }] },
      { FRONTGUARD_API_URL: API, ...pinned },
    );
    return calls;
  }

  it('sends the run to the consumer of this Worker, which answers when it is finished', async () => {
    const sent: unknown[] = [];
    const { text, background } = await command({ ...pinned, RUN_POLL_QUEUE: { send: async (m) => void sent.push(m) } });
    await Promise.all(background);
    expect(text).toContain("I'll post the result here when it's done");
    const message = sent[0] as RunPollMessage;

    expect(await consume(message)).toEqual(['retry 15']);
    run = () => new Response('busy', { status: 503 });
    expect(await consume(message)).toEqual(['retry 15']);
    expect(replies).toEqual([]);

    run = () => Response.json({ id: 'run_1', status: 'completed', results: [{ status: 'regression' }] });
    expect(await consume(message)).toEqual(['ack']);
    expect(replies.map((r) => r.text)).toEqual(['Frontguard — 1 visual regression on https://example.com']);
  });

  it('waits for the run itself when the queue takes no message', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    run = () => Response.json({ id: 'run_1', status: 'completed', results: [] });
    const { background } = await command({ ...pinned, RUN_POLL_QUEUE: { send: async () => { throw new Error('queue down'); } } });
    await Promise.all(background);
    expect(replies).toHaveLength(1);
  });

  it('confirms a result that was delivered, so that it is not sent again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const SLACK_TEAMS = {
      get: async (key: string) => (key === 'run:run_1' ? JSON.stringify({ url: 'https://example.com', responseUrl: HOOK }) : null),
      put: async () => {},
      delete: async () => { throw new Error('KV down'); },
    };
    const res = await worker.fetch(
      new Request('https://slack.example.com/slack/runs/run_1/complete', {
        method: 'POST',
        headers: { authorization: 'Bearer cb' },
        body: JSON.stringify({ status: 'completed', results: [] }),
      }),
      { ...pinned, SLACK_TEAMS, FRONTGUARD_CALLBACK_SECRET: 'cb', FRONTGUARD_API_URL: API },
      {} as never,
    );
    expect([res.status, replies.length]).toEqual([200, 1]);
  });

  it('answers with a link while Slack still accepts an answer', async () => {
    expect(await consume({ since: Date.now() - 25 * 60_000 })).toEqual(['ack']);
    expect(replies[0]!.text).toMatch(/still running.*\/dashboard\/runs\/run_1/);
  });

  it('reports a run it may not read, once', async () => {
    run = () => new Response('no', { status: 404 });
    expect(await consume()).toEqual(['ack']);
    expect(replies[0]!.text).toContain('HTTP 404');
  });
});

it('asks again in a while when the credentials cannot be read, without holding up other runs', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  run = () => Response.json({ id: 'run_1', status: 'completed', results: [] });
  const get = async (key: string) => {
    if (key.startsWith('team:T9')) throw new Error('KV down');
    return null;
  };
  const poll = (teamId: string) => ({
    body: { runId: 'run_1', url: 'https://example.com', responseUrl: HOOK, channelId: 'C1', teamId, since: Date.now() },
    ack: vi.fn(),
    retry: vi.fn(),
  });
  const [broken, good] = [poll('T9'), poll('T1')];
  await consumeRunPolls({ messages: [broken, good] }, { ...pinned, FRONTGUARD_API_URL: API, SLACK_TEAMS: { get, put: async () => {} } });
  expect(broken.retry).toHaveBeenCalledWith({ delaySeconds: 15 });
  expect(good.ack).toHaveBeenCalledOnce();
  vi.restoreAllMocks();
});

it('asks for the scope that the app_mention event needs, everywhere', async () => {
  const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  expect(read('manifest.yml')).toMatch(/- app_mentions:read/);
  expect(read('wrangler.toml')).toMatch(/^SLACK_SCOPES = ".*app_mentions:read/m);
  const res = await worker.fetch(new Request('https://slack.example.com/slack/oauth/callback'), {
    SLACK_CLIENT_ID: 'id', SLACK_CLIENT_SECRET: 'x', SLACK_REDIRECT_URI: 'https://slack.example.com/slack/oauth/callback',
  });
  expect(new URL(res.headers.get('location')!).searchParams.get('scope')).toContain('app_mentions:read');
});

// R-1277
describe('an address that cannot be looked up in time', () => {
  const withDns = (dns: (attempt: number) => Response | Promise<Response>) => {
    const inner = globalThis.fetch;
    let attempt = 0;
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => (String(input).includes('dns-query') ? dns(++attempt) : inner(input, init)));
  };
  const found = () => Response.json({ Status: 0, Answer: [{ type: 1, data: '93.184.216.34' }] });
  beforeEach(() => {
    run = () => Response.json({ id: 'run_1', status: 'completed', results: [{ status: 'passed' }] });
  });
  const late = async (): Promise<Response> => {
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    return found();
  };

  it.each([
    ['the look-up takes long', (attempt: number) => (attempt <= 2 ? late() : found())],
    ['the service for it is down for a moment', (attempt: number) => (attempt <= 2 ? new Response('', { status: 503 }) : found())],
  ])('is checked all the same when %s', async (_name, dns) => {
    withDns(dns);
    const { text, background } = await command(pinned);
    expect(text).toContain('takes a moment to start');
    await Promise.all(background);
    expect(submitted).toHaveLength(1);
  });

  // R-1297: Cloudflare stops what runs in the background after 30 s.
  it('leaves less time for the result', async () => {
    vi.useFakeTimers();
    try {
      withDns((attempt) => (attempt <= 2 ? new Response('', { status: 503 }) : found()));
      run = () => Response.json({ id: 'run_1', status: 'running' });
      const { background } = await command(pinned);
      const began = Date.now();
      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.all(background);
      expect(Date.now() - began).toBeLessThanOrEqual(10_000);
      expect(replies).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('is never sent on when it turns out to be private', async () => {
    withDns((attempt) => (attempt <= 2 ? new Response('', { status: 503 }) : Response.json({ Status: 0, Answer: [{ type: 1, data: '10.0.0.1' }] })));
    const { background } = await command(pinned);
    await Promise.all(background);
    expect(submitted).toEqual([]);
    expect(replies.map((r) => r.text)).toEqual([expect.stringContaining('private')]);
  });

  it('is refused at once when it does not exist', async () => {
    withDns(() => Response.json({ Status: 3 }));
    const { text, background } = await command(pinned);
    expect(text).toContain('could not resolve host');
    expect(background).toEqual([]);
  });
});

describe('a Cloud API that does not answer in time', () => {
  const timeout = () => Promise.reject(new DOMException('The operation timed out', 'TimeoutError'));

  it('is asked again with the same key, and the result still arrives', async () => {
    answer = (attempt) => (attempt === 1 ? timeout() : Response.json({ id: 'run_1' }, { status: 202 }));
    run = () => Response.json({ id: 'run_1', status: 'completed', results: [{ status: 'passed' }] });
    const { text, background } = await command(pinned);
    expect(text).toContain('takes a moment to start');
    await Promise.all(background);
    expect(submitted).toHaveLength(2);
    expect(keys[0]).toMatch(/^slack-.+/);
    expect(keys[1]).toBe(keys[0]);
    expect(replies).toHaveLength(1);
    expect(replies[0]!.text).toContain('https://example.com');
  });

  it('is reported when it fails again', async () => {
    answer = () => new Response('down', { status: 503 });
    const { background } = await command(queued);
    await Promise.all(background);
    expect(replies.map((r) => r.text)).toEqual([expect.stringContaining('HTTP 503')]);
  });

  it('is not asked again when it refused the run', async () => {
    answer = () => Response.json({ error: 'Monthly run limit reached' }, { status: 402 });
    const { text, background } = await command(queued);
    expect(text).toContain('Monthly run limit reached');
    expect(background).toEqual([]);
    expect(submitted).toHaveLength(1);
  });

  it('is quoted with its reason only, on one line, never as raw JSON or HTML', async () => {
    answer = () => Response.json({ error: 'Monthly run limit reached\n(50 on the Free plan).', limit: 50, upgradeUrl: 'https://x.example' }, { status: 402 });
    expect((await command(queued)).text).toBe(
      ':warning: Could not submit the run: The Cloud API answered HTTP 402: Monthly run limit reached (50 on the Free plan).',
    );
    for (const body of ['<html>nginx</html>', '{"error":{"code":1}}', 'null']) {
      answer = () => new Response(body, { status: 403 });
      expect((await command(queued)).text).toBe(':warning: Could not submit the run: The Cloud API answered HTTP 403');
    }
  });

  it('says whom to ask when no team pays, without the names of teams or the words of the API', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    answer = () => Response.json({ error: 'Limit reached. To use the Pro plan of Acme, add ?teamId=t1.', reason: 'Limit reached.', teams: [{ id: 't1', name: 'Acme', plan: 'pro' }] }, { status: 402 });
    expect((await command(queued)).text).toBe(
      ':warning: Could not submit the run: The Cloud API answered HTTP 402: Limit reached. Ask whoever set up Frontguard here to set the Frontguard team that pays.',
    );
    expect(logged).toHaveBeenCalledWith(expect.stringMatching(/teamId.*t1/));
    logged.mockRestore();
  });

  it('uses another key for every command', async () => {
    await command(queued);
    await command(queued);
    expect(new Set(keys).size).toBe(2);
  });
});
