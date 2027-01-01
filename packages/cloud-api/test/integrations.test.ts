/**
 * The Slack app, the Netlify plugin, the Vercel integration and the GitHub App, each against the real Worker and not
 * against a copy of its answers. Only the sandbox, Slack, GitHub and the DNS are fakes. Each goes through the same
 * story: a first run, a save in the dashboard, a page that is fine, a page that is broken, and one that is down.
 */
import { createHmac, generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe as describeBase, expect, it, vi } from 'vitest';
import { createGitHubApp } from '../../../integrations/github-app/src/handler.js';
import { onSuccess } from '../../../integrations/netlify/index.js';
import slack from '../../../integrations/slack-app/src/index.js';
import { signSlack } from '../../../integrations/slack-app/test/helpers.js';
import vercel from '../../../integrations/vercel/src/handler.js';
import { issueApiKey } from '../src/auth/keys.js';
import { app } from '../src/index.js';
import { consumeRunQueue } from '../src/queue.js';
import { apiRateLimiter } from '../src/rate-limit.js';
import type { RunQueueMessage } from '../src/db/factory.js';
import type { RunResult } from '../src/types.js';
import { image, result, sandboxAnswer, SESSION_SECRET, setupApp } from './helpers/d1-app.js';
import { press } from './helpers/forms.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const executeInSandbox = vi.hoisted(() => vi.fn());
vi.mock('../src/daytona-runner.js', async (original) => ({ ...(await original<object>()), executeInSandbox }));
const describe = nodeSqliteAvailable ? describeBase : describeBase.skip;

const API = 'https://api.frontguard.test';
const APP = 'https://app.frontguard.test';
const HOOK = 'https://hooks.slack.com/r/X';
const SHA = 'a'.repeat(40);
const github = createGitHubApp();
const PEM = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
/** What the page of a preview looks like. 0: it does not load. */
let looks: number;
let ctx: Awaited<ReturnType<typeof setupApp>>;
let env: typeof ctx.env;
let key: string;
let queue: RunQueueMessage[];
let messages: { text: string }[];
let statuses: { state: string; description: string; target_url?: string }[];
let comments: string[];
let checks: { status: string; conclusion?: string; output?: { title: string; summary: string } }[];

const githubEnv = {
  GITHUB_WEBHOOK_SECRET: 's', GITHUB_APP_ID: '1', GITHUB_APP_PRIVATE_KEY: PEM, FRONTGUARD_API_URL: API, FRONTGUARD_CALLBACK_SECRET: 'callback',
  FRONTGUARD_PREVIEW_URL_TEMPLATE: 'https://pr-{prNumber}.preview.example.com',
};
const kv = new Map<string, string>();
const KV = { get: async (name: string) => kv.get(name) ?? null, put: async (name: string, value: string) => void kv.set(name, value), delete: async (name: string) => void kv.delete(name) };

beforeEach(async () => {
  apiRateLimiter.reset();
  kv.clear();
  ctx = await setupApp();
  env = { ...ctx.env, ENVIRONMENT: 'production', GITHUB_APP_URL: APP, FRONTGUARD_CALLBACK_SECRET: 'callback', RUN_QUEUE: { send: async (message: RunQueueMessage) => void queue.push(message) } } as typeof env;
  key = (await issueApiKey(ctx.store, 'ann', 'ci'))!.apiKey;
  [looks, queue, messages, statuses, comments, checks] = [1, [], [], [], [], []];
  for (const method of ['log', 'warn', 'error'] as const) vi.spyOn(console, method).mockImplementation(() => {});
  executeInSandbox.mockImplementation(async ({ routes, baselineRestore }) => {
    const results: RunResult[] = [];
    const images: ReturnType<typeof image>[] = [];
    for (const { path } of routes) {
      const base = baselineRestore?.baselines.find((baseline: { route: string }) => baseline.route === path);
      const was = base && ctx.bucket.images.get(base.r2Key)![0];
      results.push(looks ? result(path, was === undefined ? 'new' : was === looks ? 'pass' : 'regression') : { ...result(path, 'error'), error: 'HTTP 503' });
      if (looks && was !== looks) images.push(image(path, 'current', looks));
      if (looks && was !== undefined && was !== looks) images.push(image(path, 'baseline', was), image(path, 'diff', 0));
    }
    return sandboxAnswer(results, images);
  });
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    if (url.pathname.endsWith('/dns-query')) return Response.json({ Status: 0, Answer: /28|AAAA/.test(url.searchParams.get('type')!) ? [] : [{ type: 1, data: '93.184.216.34' }] });
    if (url.origin === API) {
      const res = await app.request(url.pathname + url.search, init, env);
      // The queue delivers a message again now and then.
      for (const message of queue.splice(0)) for (let i = 0; i < 2; i++) await consumeRunQueue({ messages: [{ body: message, ack() {}, retry() {} }] }, env);
      return res;
    }
    if (url.origin === APP) return github.request(url.pathname, init, { ...githubEnv, KV });
    if (String(url) === HOOK) return messages.push(body), new Response('ok');
    if (url.hostname !== 'api.github.com') throw new Error(`No request to ${url} was expected`);
    if (url.pathname.includes('/statuses/')) return statuses.push(body), Response.json({}, { status: 201 });
    if (url.pathname.endsWith('/issues/7/comments')) return comments.push(body.body), Response.json({}, { status: 201 });
    if (url.pathname.endsWith('/access_tokens')) return Response.json({ token: 't' }, { status: 201 });
    if (/\/commits\/\w+\/check-runs$/.test(url.pathname)) return Response.json({ check_runs: checks.map((check, i) => ({ id: i + 1, ...check })) });
    if (url.pathname.endsWith('/check-runs')) return Response.json({ id: checks.push(body) }, { status: 201 });
    const check = /\/check-runs\/(\d+)$/.exec(url.pathname);
    if (check) return Response.json({ id: Number(check[1]), ...Object.assign(checks[Number(check[1]) - 1]!, body) });
    if (url.pathname.includes('/compare/')) return Response.json({ merge_base_commit: { sha: 'start' } });
    return Response.json({}, { status: 404 });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** Saves what the dashboard offers for the newest run. */
async function save(): Promise<void> {
  const { id } = (await ctx.store.listRuns('ann', { teamIds: ['t'] })).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]!;
  expect((await press(ctx.visit, 'ann', `/dashboard/runs/${id}`, 'Save as baselines')).status).toBe(302);
  expect((await ctx.store.getRun(id))!.baselinesApproved).toBe(true);
}
let ticks = 0;
/** One step of the story. Every run gets a moment of its own. */
async function step(look: number, work: () => Promise<string>): Promise<string> {
  looks = look;
  vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 4, 1) + ++ticks * 60_000 });
  try {
    return await work();
  } finally {
    vi.useRealTimers();
  }
}
async function story(work: () => Promise<string>, says: Record<'first' | 'same' | 'broken' | 'down', RegExp>): Promise<void> {
  expect(await step(1, work)).toMatch(says.first);
  await save();
  expect(await step(1, work)).toMatch(says.same);
  expect(await step(2, work)).toMatch(says.broken);
  expect(await step(0, work)).toMatch(says.down);
  // Nobody answered, so it is still broken.
  expect(await step(2, work)).toMatch(says.broken);
}

describe('against the real Cloud API', () => {
  it('Slack tells the result, and leads to a page where it can be saved', async () => {
    await story(async () => {
      messages = [];
      const body = new URLSearchParams({ command: '/frontguard', text: 'status https://shop.example.com', team_id: 'T1', channel_id: 'C1', response_url: HOOK }).toString();
      const now = String(Math.floor(Date.now() / 1000));
      const background: Promise<unknown>[] = [];
      await slack.fetch(
        new Request('https://slack.frontguard.test/slack/commands', { method: 'POST', body, headers: { 'x-slack-request-timestamp': now, 'x-slack-signature': await signSlack(body, now, 's') } }),
        { SLACK_SIGNING_SECRET: 's', FRONTGUARD_API_URL: API, FRONTGUARD_API_KEY: key, FRONTGUARD_SINGLE_TENANT_SLACK_TEAM_ID: 'T1', FRONTGUARD_TEAM_ID: 't' } as never,
        { waitUntil: (work: Promise<unknown>) => background.push(work), passThroughOnException() {} } as never,
      );
      await Promise.all(background);
      expect(JSON.stringify(messages)).toContain(`${API}/dashboard/runs/`);
      return messages.map((message) => JSON.stringify(message)).join();
    }, { first: /^(?=.*first run)(?!.*:x:)/is, same: /no visual (changes|regressions)/i, broken: /1 (visual )?regression/i, down: /HTTP 503/ });
  });

  it('Netlify sets the commit status', async () => {
    for (const [name, value] of Object.entries({
      CONTEXT: 'deploy-preview', DEPLOY_PRIME_URL: 'https://p.netlify.app', SITE_NAME: 'shop', REVIEW_ID: '7', COMMIT_REF: SHA, HEAD: 'feature',
      REPOSITORY_URL: 'https://github.com/acme/web', GITHUB_TOKEN: 'ghs', FRONTGUARD_API_KEY: key, FRONTGUARD_API_URL: API, FRONTGUARD_TEAM_ID: 't', FRONTGUARD_PROJECT_ID: 'p',
    })) vi.stubEnv(name, value);
    await story(async () => {
      statuses = [];
      await onSuccess({ inputs: { projectId: 'p', failBuild: true }, utils: { build: { failPlugin() {} } }, constants: {} } as never);
      const last = statuses.at(-1)!;
      expect(comments.at(-1)).toContain(last.target_url);
      expect(last.target_url).toMatch(`${API}/dashboard/runs/`);
      return `${last.state}: ${last.description}`;
    }, { first: /^failure: First run/, same: /^success: No visual regressions/, broken: /^failure: 1 .*regression/, down: /^failure: .*(HTTP 503|could not be compared)/ });
  });

  it('GitHub gets the check of a pull request', async () => {
    await story(async () => {
      const payload = JSON.stringify({
        action: 'opened', number: 7, installation: { id: 123 }, repository: { name: 'web', owner: { login: 'acme' }, full_name: 'acme/web' },
        pull_request: { head: { sha: SHA, ref: 'feature', repo: { full_name: 'acme/web', fork: false } }, base: { ref: 'main', repo: { full_name: 'acme/web' } }, html_url: 'https://github.com/acme/web/pull/7' },
      });
      const res = await github.request(
        '/webhook',
        { method: 'POST', body: payload, headers: { 'x-github-event': 'pull_request', 'x-hub-signature-256': `sha256=${createHmac('sha256', 's').update(payload).digest('hex')}` } },
        { ...githubEnv, KV, FRONTGUARD_INSTALLATION_KEYS: JSON.stringify({ 123: { apiKey: key, teamId: 't' } }) },
      );
      expect(res.status).toBe(200);
      const last = checks.at(-1)!;
      return `${last.status} ${last.conclusion}: ${last.output!.title}`;
    }, { first: /^completed neutral: /, same: /^completed success: /, broken: /^completed failure: 1 .*regression/, down: /^completed failure: .*could not be compared/ });
  });

  it('Vercel starts one run for a deployment, also when the event comes twice', async () => {
    let deployment = 0;
    const send = async (id: number) => {
      const body = JSON.stringify({
        id: `evt_${id}_${Math.random()}`, type: 'deployment.succeeded', createdAt: Date.now(),
        payload: { target: null, team: { id: 'team_1' }, project: { id: 'prj_1' }, deployment: { id: `dpl_${id}`, url: 'shop-git-feature.vercel.app', meta: { githubCommitOrg: 'acme', githubCommitRepo: 'web', githubCommitSha: SHA, githubCommitRef: 'feature' } } },
      });
      const res = await vercel.request(
        '/api/webhook',
        { method: 'POST', body, headers: { 'x-vercel-signature': createHmac('sha1', 's').update(body).digest('hex') } },
        { VERCEL_CLIENT_SECRET: 's', FRONTGUARD_API_URL: API, FRONTGUARD_INSTALLATION_KEYS: JSON.stringify({ team_1: { apiKey: key, teamId: 't', projectId: 'p' } }) },
      );
      return (await res.json()) as { triggered: boolean; runId: string };
    };
    await story(async () => {
      const first = await send(++deployment);
      expect(first.triggered, JSON.stringify(first)).toBe(true);
      expect((await send(deployment)).runId).toBe(first.runId);
      const run = (await ctx.store.getRun(first.runId))!;
      return `${run.status} ${run.results?.[0]?.status}`;
    }, { first: / new$/, same: /^completed pass$/, broken: /^completed regression$/, down: / error$/ });
    expect(await ctx.store.listProjectRuns('p')).toHaveLength(5);
  });

  it('a key that was revoked starts nothing any more, and says so', async () => {
    const [{ keyHash }] = await ctx.store.listApiKeys('ann') as [{ keyHash: string }];
    await ctx.store.deleteApiKey(keyHash, 'ann');
    const body = JSON.stringify({ type: 'deployment.succeeded', createdAt: Date.now(), payload: { team: { id: 'team_1' }, deployment: { id: 'dpl_1', url: 'x.vercel.app', meta: {} } } });
    const res = await vercel.request('/api/webhook', { method: 'POST', body, headers: { 'x-vercel-signature': createHmac('sha1', 's').update(body).digest('hex') } },
      { VERCEL_CLIENT_SECRET: 's', FRONTGUARD_API_URL: API, FRONTGUARD_INSTALLATION_KEYS: JSON.stringify({ team_1: key }) });
    expect(await res.json()).toMatchObject({ triggered: false });
    expect(await ctx.store.listRuns('ann', { teamIds: ['t'] })).toEqual([]);
  });
});

// R-1294: the runtime refuses to start a Worker whose entry also exports, say, a text, and a dry run does not say so.
it.each(['integrations/github-app', 'integrations/slack-app', 'integrations/vercel', 'packages/cloud-api'])('the entry of %s exports only what a Worker may export', async (folder) => {
  const root = new URL(`../../../${folder}/`, import.meta.url);
  const main = /^main = "(.+)"/m.exec(readFileSync(new URL('wrangler.toml', root), 'utf8'))![1]!;
  const worker = (await import(new URL(main, root).href)) as Record<string, unknown>;
  expect(worker.default).toHaveProperty('fetch', expect.any(Function));
  expect(Object.entries(worker).filter(([, value]) => typeof value !== 'function' && typeof value !== 'object').map(([name]) => name)).toEqual([]);
});
