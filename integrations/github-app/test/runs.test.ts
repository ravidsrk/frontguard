/**
 * What happens to a Check Run in every case, with GitHub and the Cloud API
 * replaced by a small fake (C-04, C-06, C-07, C-08, C-43, C-44, C-45).
 */
import { createHmac, generateKeyPairSync } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker, { clearPreviewUrlCache, createGitHubApp, type KVNamespace } from '../src/handler.js';
import { readRepoConfig } from '../src/repo-config.js';
import { sweepPending } from '../src/run.js';
import { buildCheckRunPayload } from '../src/webhook.js';

const SHA = 'deadbeef0123456789abcdef0123456789abcdef';
const PREVIEW = 'https://deploy-preview-7--app.netlify.app';
const PEM = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;

const env = {
  GITHUB_WEBHOOK_SECRET: 's',
  GITHUB_APP_ID: '1',
  GITHUB_APP_PRIVATE_KEY: PEM,
  FRONTGUARD_API_URL: 'https://api.frontguard.dev',
  FRONTGUARD_CALLBACK_SECRET: 'cb',
  FRONTGUARD_INSTALLATION_KEYS: JSON.stringify({ 123: 'fg_key' }),
};
const withTemplate = { ...env, FRONTGUARD_PREVIEW_URL_TEMPLATE: 'https://pr-{prNumber}.preview.example.com' };

interface Check {
  status: string;
  conclusion?: string;
  output?: { title: string; summary: string };
  details_url?: string;
}
let checks: Check[];
let runs: Array<{ url: string; body: Record<string, unknown>; key: string | null; auth: string | null }>;
let files: Record<string, string>;
let repos: string[];
let bootstrapped: string[];
let answerRun: (body: Record<string, unknown>) => Response;
/** What the Cloud API says about settings that are only checked. */
let answerValidate: (body: Record<string, unknown>) => Response;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  clearPreviewUrlCache();
  [checks, runs, files, repos, bootstrapped] = [[], [], {}, [], []];
  answerRun = () => json({ id: `run_${runs.length}` }, 202);
  answerValidate = () => json({ valid: true });
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    if (url.hostname === 'cloudflare-dns.com') {
      return json(url.searchParams.get('type') === 'AAAA' ? { Answer: [] } : { Answer: [{ type: 1, data: '93.184.216.34' }] });
    }
    if (url.pathname === '/v1/run') {
      runs.push({ url: String(input), body, key: new Headers(init?.headers).get('Idempotency-Key'), auth: new Headers(init?.headers).get('Authorization') });
      return answerRun(body);
    }
    if (url.pathname === '/v1/run/validate') return answerValidate(body);
    if (url.pathname.includes('/compare/')) return json({ merge_base_commit: { sha: 'start' } });
    if (url.pathname.endsWith('/access_tokens')) return json({ token: 't' }, 201);
    if (url.pathname.includes('/commits/') && url.pathname.endsWith('/check-runs')) return json({ check_runs: checks.map((check, i) => ({ id: i + 1, ...check })) });
    if (url.pathname.endsWith('/check-runs')) return json({ id: checks.push(body) }, 201);
    const check = /\/check-runs\/(\d+)$/.exec(url.pathname);
    if (check) {
      return json({ id: Number(check[1]), ...Object.assign(checks[Number(check[1]) - 1]!, body) });
    }
    if (url.pathname === '/installation/repositories') {
      const page = Number(url.searchParams.get('page') ?? 1);
      return json({
        repositories: repos.slice((page - 1) * 100, page * 100).map((name) => ({
          name, owner: { login: 'acme' }, full_name: `acme/${name}`, default_branch: 'main',
        })),
      });
    }
    const contents = /\/contents\/(.+)$/.exec(url.pathname);
    if (contents && method === 'GET') {
      const at = (ref: string) => files[`${ref}:${contents[1]}`];
      // Without a file of its own, a commit has that of the base branch, and `null` stands for no file.
      const file = (at(url.searchParams.get('ref')!) ?? files[contents[1]!]) || undefined;
      return file === undefined ? json({}, 404) : json({ sha: 'x', encoding: 'base64', content: Buffer.from(file).toString('base64') });
    }
    if (url.pathname.endsWith('/pulls')) {
      if (method === 'GET') return json([]);
      bootstrapped.push(url.pathname.split('/')[3]!);
      return json({ number: 1, html_url: 'x' }, 201);
    }
    if (url.pathname.includes('/git/ref/')) return json({ object: { sha: 'base' } });
    if (method === 'PUT' || url.pathname.endsWith('/git/refs')) return json({}, 201);
    const name = url.pathname.split('/')[3]!;
    return json({ name, owner: { login: 'acme' }, full_name: `acme/${name}`, default_branch: 'main' });
  });
});
afterEach(() => vi.unstubAllGlobals());

const repository = { id: 55, name: 'web', owner: { login: 'acme' }, full_name: 'acme/web' };
const pullRequest = {
  action: 'opened',
  number: 7,
  pull_request: {
    head: { sha: SHA, ref: 'feature', repo: { full_name: 'acme/web', fork: false } },
    base: { ref: 'main', repo: { full_name: 'acme/web' } },
    html_url: 'https://github.com/acme/web/pull/7',
  },
  repository,
  installation: { id: 123 },
};
const deployed = {
  deployment: { sha: SHA, environment: 'Deploy Preview' },
  deployment_status: { state: 'success', environment_url: PREVIEW },
  repository,
  installation: { id: 123 },
};
const vercelStatus = {
  context: 'Vercel', state: 'success', target_url: 'https://app-1.vercel.app', sha: SHA, repository,
};

async function send(event: string, payload: unknown, bindings: object = env, ctx?: object) {
  const body = JSON.stringify(payload);
  const res = await createGitHubApp().request(
    '/webhook',
    {
      method: 'POST',
      body,
      headers: {
        'x-github-event': event,
        'x-hub-signature-256': 'sha256=' + createHmac('sha256', 's').update(body).digest('hex'),
      },
    },
    bindings,
    ctx as never,
  );
  return { status: res.status, body: await res.json() };
}

function memoryKv(): KVNamespace {
  const store = new Map<string, string>();
  return {
    get: async (key) => store.get(key) ?? null,
    put: async (key, value) => void store.set(key, value),
    delete: async (key) => void store.delete(key),
    list: async ({ prefix, cursor }) => {
      // One key per page, to exercise the paging.
      const keys = [...store.keys()].filter((key) => key.startsWith(prefix));
      const at = Number(cursor ?? 0);
      return { keys: keys.slice(at, at + 1).map((name) => ({ name })), list_complete: at + 1 >= keys.length, cursor: String(at + 1) };
    },
  };
}

describe('a check always ends', () => {
  it.each([
    ['no API key for the installation', { FRONTGUARD_INSTALLATION_KEYS: undefined }, /no Frontguard API key.*Add one.*re-run/s],
    ['no API configured', { FRONTGUARD_API_URL: undefined }, /FRONTGUARD_API_URL.*re-run/s],
  ])('neutral with the reason: %s', async (_name, change, reason) => {
    const { body } = await send('pull_request', pullRequest, { ...withTemplate, ...change });
    expect(body.triggered).toBe(false);
    expect(checks).toMatchObject([{ status: 'completed', conclusion: 'neutral', output: { title: 'Visual check did not run' } }]);
    expect(checks[0]!.output!.summary).toMatch(reason);
  });

  it.each([
    ['not JSON', '{oops'],
    ['without a key', '{"apiKey":""}'],
  ])('blocks when the stored API key is damaged: %s', async (_what, stored) => {
    const KV = memoryKv();
    await KV.put('installation:123:credentials', stored);
    const kv = { ...withTemplate, KV, FRONTGUARD_INSTALLATION_KEYS: undefined };
    const map = { ...withTemplate, FRONTGUARD_INSTALLATION_KEYS: stored === '{oops' ? stored : `{"123":${stored}}` };
    for (const bindings of [kv, map]) {
      expect((await send('pull_request', pullRequest, bindings)).body.triggered).toBe(false);
      expect(checks.at(-1)).toMatchObject({
        status: 'completed', conclusion: 'action_required',
        output: { summary: 'The stored API key of this installation cannot be read. Save it again, then re-run this check.' },
      });
    }
    expect(runs).toEqual([]);
  });

  it('blocks and says what to do when the cloud refuses the run, or cannot be reached', async () => {
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((work: () => void) => queueMicrotask(work)) as never);
    answerRun = () => json({ error: 'Monthly run limit reached' }, 402);
    expect((await send('pull_request', pullRequest, withTemplate)).status).toBe(502);
    expect(checks[0]).toMatchObject({
      status: 'completed', conclusion: 'action_required', details_url: 'https://api.frontguard.dev/dashboard',
      output: { title: 'Visual check did not run', summary: 'Monthly run limit reached. Ask whoever set up Frontguard here to raise the limit, or wait until it starts again, then re-run this check.' },
    });
    expect(runs).toHaveLength(1); // the same answer would come again
    answerRun = () => json({ error: 'Limit reached. To use the Pro plan of Acme, add ?teamId=t1.', reason: 'Limit reached.', teams: [{ id: 't1', name: 'Acme', plan: 'pro' }] }, 402);
    await send('pull_request', pullRequest, withTemplate);
    expect(checks[1]!.output!.summary).toBe('Limit reached. Ask whoever set up Frontguard here to set the Frontguard team that pays. Then re-run this check.');
    const others: [() => Response, RegExp][] = [
      [() => json({ error: 'Invalid API key' }, 401), /^Invalid API key\. .*API key of this installation.*re-run/],
      [() => json({ error: 'routes: too many' }, 400), /^routes: too many\. Correct.*re-run/],
      [() => json({}, 503), /did not answer.*503.*Re-run this check in a few minutes/],
      [() => { throw new Error('connection refused'); }, /did not answer.*connection refused.*Re-run this check in a few minutes/],
    ];
    for (const [answer, text] of others) {
      answerRun = answer;
      await send('pull_request', pullRequest, withTemplate);
      expect(checks.at(-1)).toMatchObject({ status: 'completed', conclusion: 'action_required' });
      expect(checks.at(-1)!.output!.summary).toMatch(text);
    }
    vi.restoreAllMocks();
  });

  it('asks a cloud that did not answer again, with the same key, before it gives up', async () => {
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((work: () => void) => queueMicrotask(work)) as never);
    answerRun = () => (runs.length < 3 ? json({}, 502) : json({ id: 'run_1' }, 202));
    expect((await send('pull_request', pullRequest, withTemplate)).body.triggered).toBe(true);
    expect(runs).toHaveLength(3);
    expect(new Set(runs.map((run) => run.key)).size).toBe(1);
    expect(checks).toMatchObject([{ status: 'in_progress' }]);
    vi.restoreAllMocks();
  });

  it('tests again after such a check, and a result that comes late replaces it', async () => {
    const bindings = { ...withTemplate, KV: memoryKv() };
    answerRun = () => json({ error: 'Invalid API key' }, 401);
    await send('pull_request', pullRequest, bindings);
    answerRun = () => json({ id: 'run_2' }, 202);
    const check_run = { head_sha: SHA, pull_requests: [{ number: 7, head: { ref: 'feature' }, base: { ref: 'main' } }] };
    await send('check_run', { action: 'rerequested', check_run, repository, installation: { id: 123 } }, bindings);
    expect(checks).toMatchObject([{ conclusion: 'action_required' }, { status: 'in_progress' }]);
    const late = await createGitHubApp().request('/runs/1/complete', {
      method: 'POST', headers: { authorization: 'Bearer cb' },
      body: JSON.stringify({ owner: 'acme', repo: 'web', commitSha: SHA, installationId: 123, runId: 'run_1', conclusion: 'success' }),
    }, bindings);
    expect(late.status).toBe(200);
    expect(checks[0]).toMatchObject({ conclusion: 'success' });
  });

  it('is queued while the preview is awaited, and in progress once the run starts', async () => {
    await send('pull_request', pullRequest);
    expect(checks).toMatchObject([{ status: 'queued', output: { title: 'Waiting for the preview deployment' } }]);
    await send('deployment_status', deployed);
    expect(checks).toMatchObject([{ status: 'in_progress' }]);
    expect(runs).toHaveLength(1);
  });

  it.each([['KV', memoryKv()], ['memory', undefined]])('ends after 30 minutes without a preview (%s)', async (_name, KV) => {
    const bindings = { ...env, KV };
    await send('pull_request', pullRequest, bindings);
    await sweepPending(bindings, Date.now() + 29 * 60_000);
    expect(checks[0]!.status).toBe('queued');
    if (KV) clearPreviewUrlCache(); // the schedule runs in another isolate
    await sweepPending(bindings, Date.now() + 31 * 60_000);
    expect(checks[0]).toMatchObject({ status: 'completed', conclusion: 'neutral' });
    expect(checks[0]!.output!.summary).toMatch(/30 minutes.*Re-run/s);
    // It is over: a late deployment is kept for a re-run, and starts nothing by itself.
    await send('deployment_status', deployed, bindings);
    expect(runs).toHaveLength(0);
  });

  it.each(['get', 'delete'] as const)('starts later when KV failed on %s as the preview came', async (method) => {
    const kv = memoryKv();
    const bindings = { ...env, KV: { ...kv } };
    await send('pull_request', pullRequest, bindings);
    clearPreviewUrlCache();
    bindings.KV[method] = async (key: string) => {
      if (key.startsWith('pending:')) throw new Error('KV down');
      return kv[method]!(key) as never;
    };
    expect((await send('deployment_status', deployed, bindings).catch(() => ({ status: 500 }))).status).toBe(500);
    expect(runs).toHaveLength(0);
    bindings.KV[method] = kv[method] as never;
    await sweepPending(bindings, Date.now() + 60_000);
    expect(runs).toHaveLength(1);
  });

  it('the schedule starts a run whose two webhooks missed each other', async () => {
    const bindings = { ...env, KV: memoryKv() };
    await send('pull_request', pullRequest, bindings);
    await bindings.KV.put(`preview:acme/web@${SHA}`, JSON.stringify({ url: PREVIEW, source: 'netlify-deployment' }));
    await worker.scheduled(undefined, bindings);
    expect(runs).toHaveLength(1);
  });
});

it('gives both workers the same key when they take the same pending pull request', async () => {
  const kv = memoryKv();
  // Neither worker sees the delete of the other one in time.
  const stale = { ...env, KV: { ...kv, delete: async () => {} } };
  await send('pull_request', pullRequest, stale);
  await send('deployment_status', deployed, stale);
  clearPreviewUrlCache(); // the memory of another worker
  await sweepPending(stale);
  expect(runs.map((r) => r.key)).toEqual(['github-check-1', 'github-check-1']);
});

it('uses another key for every check', async () => {
  await send('pull_request', pullRequest, withTemplate);
  await send('pull_request', pullRequest, withTemplate);
  expect(new Set(runs.map((r) => r.key)).size).toBe(2);
});

it('starts one run when status and deployment_status arrive together', async () => {
  for (const KV of [undefined, memoryKv()]) {
    clearPreviewUrlCache();
    runs = [];
    const bindings = { ...env, KV };
    await send('pull_request', pullRequest, bindings);
    await Promise.all([send('status', vercelStatus, bindings), send('deployment_status', deployed, bindings)]);
    expect(runs).toHaveLength(1);
  }
});

describe('two projects that each deploy a preview of the commit', () => {
  const vercel = (project: string) => ({
    deployment: { sha: SHA, environment: `Preview – ${project}` },
    deployment_status: { state: 'success', environment_url: `https://${project}-git-feature-acme.vercel.app` },
    repository,
  });
  const netlify = (site: string) => ({
    ...deployed, deployment_status: { state: 'success', environment_url: `https://deploy-preview-7--${site}.netlify.app` },
  });
  const rerun = {
    action: 'rerequested', repository, installation: { id: 123 },
    check_run: { head_sha: SHA, pull_requests: [{ number: 7, head: { ref: 'feature' }, base: { ref: 'main' } }] },
  };
  const complete = (bindings: object, id = 1) =>
    createGitHubApp().request(`/runs/${id}/complete`, {
      method: 'POST',
      headers: { Authorization: 'Bearer cb' },
      body: JSON.stringify({ owner: 'acme', repo: 'web', commitSha: SHA, installationId: 123, total: 1 }),
    }, bindings);
  const tested = () => runs.map(({ body }) => /(?:^|--)(web|docs)/.exec(new URL(String(body.url)).hostname)?.[1]);
  const summary = (i = 0) => checks[i]!.output!.summary;

  describe.each([
    ['the environment in the file of the repository', { file: 'previewMatch: "preview – web"' }],
    ['a pattern for the host in the file of the repository', { file: 'previewMatch: "web-git-*"' }],
    ['a pattern for the environment in the variable', { variable: '* web' }],
    ['the file before the variable', { file: 'previewMatch: "*web*"', variable: '*docs*' }],
  ])('with %s', (_how, { file, variable }: { file?: string; variable?: string }) => {
    it.each([['KV', true], ['memory', false]])('tests that one, whatever comes first, and also on a re-run (%s)', async (_name, durable) => {
      if (file) files['.github/frontguard.yml'] = file;
      const bindings = { ...env, FRONTGUARD_PREVIEW_MATCH: variable, KV: durable ? memoryKv() : undefined };
      const elsewhere = () => durable && clearPreviewUrlCache();
      await send('pull_request', pullRequest, bindings);
      elsewhere();
      await send('deployment_status', vercel('docs'), bindings);
      await sweepPending(bindings);
      expect(tested()).toEqual([]);
      elsewhere();
      await send('deployment_status', vercel('web'), bindings);
      expect(tested()).toEqual(['web']);
      expect((await complete(bindings)).status).toBe(200);
      await send('deployment_status', vercel('docs'), bindings);
      expect(summary()).not.toContain('previewMatch');
      elsewhere();
      await send('check_run', rerun, bindings);
      expect(tested()).toEqual(['web', 'web']);
    });
  });

  it('says so when only others were deployed', async () => {
    files['.github/frontguard.yml'] = 'previewMatch: "*shop*"';
    await send('pull_request', pullRequest);
    expect(summary()).toContain('`*shop*`');
    await send('deployment_status', vercel('web'));
    await sweepPending(env, Date.now() + 31 * 60_000);
    expect(checks[0]).toMatchObject({ status: 'completed', conclusion: 'neutral' });
    expect(summary()).toMatch(/matches `previewMatch` \(`\*shop\*`\).*`web-git-feature-acme\.vercel\.app`/s);
  });

  it('ends the check when the setting is not text', async () => {
    files['.github/frontguard.yml'] = 'previewMatch: [web]';
    await send('pull_request', pullRequest);
    expect(checks[0]).toMatchObject({ status: 'completed', conclusion: 'action_required' });
    expect(summary()).toContain('`previewMatch`');
  });

  describe.each([['Vercel', vercel], ['Netlify', netlify]])('without a setting (%s)', (_name, deploy) => {
    it.each([['before', memoryKv()], ['after', memoryKv()], ['before', undefined], ['after', undefined]])('tests the first one and names the setting, when the second came %s the result', async (when, KV) => {
      const bindings = { ...env, KV };
      await send('pull_request', pullRequest, bindings);
      await send('deployment_status', deploy('web'), bindings);
      if (when === 'after') await complete(bindings);
      if (KV) clearPreviewUrlCache();
      await send('deployment_status', deploy('docs'), bindings);
      await send('deployment_status', deploy('docs'), bindings);
      if (when === 'before') await complete(bindings);
      expect(tested()).toEqual(['web']);
      expect(checks[0]).toMatchObject({ status: 'completed', conclusion: 'success' });
      expect(summary()).toContain('Frontguard tested 1 screenshot.');
      expect(summary().match(/previewMatch/g)).toHaveLength(1);
      expect(summary()).toContain(new URL(deploy('docs').deployment_status.environment_url).hostname);
      if (KV) clearPreviewUrlCache();
      await send('check_run', rerun, bindings);
      expect(tested()).toEqual(['web', 'web']);
    });
  });

  it('does not take a status, a deployment and a second deployment of one project for two', async () => {
    await send('pull_request', pullRequest);
    await send('status', { ...vercelStatus, context: 'Vercel – web', target_url: 'https://web-1.vercel.app' });
    await send('deployment_status', vercel('web'));
    await send('deployment_status', { ...vercel('web'), deployment_status: { state: 'success', environment_url: 'https://web-2.vercel.app' } });
    await complete(env);
    expect(summary()).not.toContain('previewMatch');
  });
});

describe('an address from the template', () => {
  const branch = (ref: string) => ({ ...pullRequest, pull_request: { ...pullRequest.pull_request, head: { ...pullRequest.pull_request.head, ref } } });
  it('is short enough for a long branch', async () => {
    await send('pull_request', branch('dependabot/npm_and_yarn/apps/web/development-dependencies-3f2c1b9d77'), { ...env, FRONTGUARD_PREVIEW_URL_TEMPLATE: 'https://preview-{branch}.example.com' });
    expect(runs.map((r) => r.body.url)).toEqual(['https://preview-dependabot-npm-and-yarn-apps-web-development-dependenci.example.com']);
  });
  it.each([
    ['https://{branch}-preview.example.com', '///', /`https:\/\/-preview\.example\.com`/],
    ['https://10.0.0.{prNumber}', 'x', /`https:\/\/10\.0\.0\.7`/],
    [`https://${'a'.repeat(60)}-{commitSha}.example.com`, 'x', /63 characters/],
  ])('that is not valid ends the check at once: %s', async (template, ref, reason) => {
    const { body } = await send('pull_request', branch(ref), { ...env, FRONTGUARD_PREVIEW_URL_TEMPLATE: template });
    expect(body.triggered).toBe(false);
    expect(checks).toMatchObject([{ status: 'completed', conclusion: 'action_required' }]);
    expect(checks[0]!.output!.summary).toContain('FRONTGUARD_PREVIEW_URL_TEMPLATE');
    expect(checks[0]!.output!.summary).toMatch(reason);
  });
});

it('takes the address from target_url when environment_url is empty', async () => {
  await send('pull_request', pullRequest);
  await send('deployment_status', { ...deployed, deployment_status: { state: 'success', environment_url: '', target_url: PREVIEW } });
  expect(runs.map((r) => r.body.url)).toEqual([PREVIEW]);
});

it('takes a private key whose line breaks were pasted as \\n', async () => {
  await send('pull_request', pullRequest, { ...withTemplate, GITHUB_APP_PRIVATE_KEY: PEM.replace(/\n/g, '\\n') });
  expect(checks).toHaveLength(1);
});

describe('when KV or GitHub fails for a moment', () => {
  /** A KV whose method fails for the keys that `broken` matches. */
  function fragileKv() {
    const kv = memoryKv();
    const state: { method: 'get' | 'put' | 'delete'; broken: RegExp | null; KV: KVNamespace } = { method: 'get', broken: null, KV: { ...kv } };
    for (const method of ['get', 'put', 'delete'] as const) {
      state.KV[method] = (async (...args: [string, string]) => {
        if (state.method === method && state.broken?.test(args[0])) throw new Error('KV down');
        return kv[method]!(...args);
      }) as never;
    }
    return state;
  }
  beforeEach(() => {
    for (const method of ['error', 'warn'] as const) vi.spyOn(console, method).mockImplementation(() => {});
  });
  afterEach(() => void vi.restoreAllMocks());
  const keyInKv = { FRONTGUARD_INSTALLATION_KEYS: undefined };
  const credentials = ['installation:123:credentials', JSON.stringify({ apiKey: 'fg_key' })] as const;

  it('starts a waiting run later when its key could not be read', async () => {
    const kv = fragileKv();
    const bindings = { ...env, ...keyInKv, KV: kv.KV };
    await kv.KV.put(...credentials);
    await send('pull_request', pullRequest, bindings);
    kv.broken = /^installation:/;
    expect((await send('deployment_status', deployed, bindings).catch(() => ({ status: 500 }))).status).toBe(500);
    expect(runs).toHaveLength(0);
    kv.broken = null;
    clearPreviewUrlCache(); // the schedule runs in another isolate
    await sweepPending(bindings);
    expect(runs).toHaveLength(1);
    expect(checks).toMatchObject([{ status: 'in_progress' }]);
  });

  it('does not let one waiting pull request hold up the others', async () => {
    const kv = fragileKv();
    const bindings = { ...env, KV: kv.KV };
    const at = (sha: string) => ({ ...pullRequest, pull_request: { ...pullRequest.pull_request, head: { ...pullRequest.pull_request.head, sha } } });
    const other = SHA.replace('dead', 'cafe');
    await send('pull_request', pullRequest, bindings);
    await send('pull_request', at(other), bindings);
    for (const [method, broken] of [['get', 'preview'], ['get', 'pending'], ['delete', 'pending']] as const) {
      clearPreviewUrlCache();
      checks[1]!.status = 'queued';
      await rememberAgain(kv.KV, other);
      kv.method = method;
      kv.broken = new RegExp(`^${broken}:acme/web@${SHA}`);
      await sweepPending(bindings, Date.now() + 31 * 60_000);
      // A check ends before its entry goes, so that it cannot be forgotten in between.
      expect(checks.map((c) => c.status), `${method} ${broken}`).toEqual([method === 'delete' ? 'completed' : 'queued', 'completed']);
      kv.broken = null;
    }
  });
  /** Puts back what an earlier round of the test has taken. */
  async function rememberAgain(KV: KVNamespace, sha: string) {
    const first = JSON.parse((await KV.get(`pending:acme/web@${SHA}:1`))!);
    await KV.put(`pending:acme/web@${sha}:2`, JSON.stringify({ ...first, commitSha: sha, checkRunId: 2 }));
  }

  it.each(['the pending pull request cannot be kept', 'its key cannot be read'])('ends the check when %s', async (what) => {
    const kv = fragileKv();
    const wait = what.startsWith('the pending');
    [kv.method, kv.broken] = wait ? ['put', /^pending:/] : ['get', /^installation:/];
    const { status, body } = await send('pull_request', pullRequest, { ...(wait ? env : withTemplate), KV: kv.KV });
    expect([status, body.triggered]).toEqual([502, false]);
    expect(checks).toMatchObject([{ status: 'completed', conclusion: 'action_required' }]);
  });

  it('starts a run that waited even if its preview address cannot be kept', async () => {
    const kv = fragileKv();
    const bindings = { ...env, KV: kv.KV };
    await send('pull_request', pullRequest, bindings);
    [kv.method, kv.broken] = ['put', /^preview:/];
    expect((await send('deployment_status', deployed, bindings)).status).toBe(200);
    expect(runs).toHaveLength(1);
  });

  it('ends a check later when GitHub did not take that at first', async () => {
    const bindings = { ...withTemplate, KV: memoryKv() };
    answerRun = () => json({ error: 'Monthly run limit reached' }, 402);
    const answer = globalThis.fetch;
    let down = true;
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) =>
      down && init?.method === 'PATCH' ? Promise.resolve(json({}, 502)) : answer(url, init));
    await send('pull_request', pullRequest, bindings);
    await sweepPending(bindings);
    expect(checks[0]!.status).toBe('in_progress');
    down = false;
    clearPreviewUrlCache();
    await sweepPending(bindings);
    expect(checks[0]).toMatchObject({ status: 'completed', conclusion: 'action_required', output: { summary: expect.stringMatching(/^Monthly run limit reached\..*re-run/) } });
    checks[0]!.status = 'told once';
    await sweepPending(bindings);
    expect(checks[0]!.status).toBe('told once');
  });

  it('leaves a result alone that came before the check could be ended', async () => {
    const bindings = { ...withTemplate, KV: memoryKv() };
    const answer = globalThis.fetch;
    let down = true;
    answerRun = () => {
      throw new Error('timed out'); // but the cloud has started the run
    };
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) =>
      down && init?.method === 'PATCH' ? Promise.resolve(json({}, 502)) : answer(url, init));
    await send('pull_request', pullRequest, bindings);
    down = false;
    expect((await complete(bindings)).status).toBe(200);
    await sweepPending(bindings);
    expect(checks[0]).toMatchObject({ status: 'completed', conclusion: 'success' });
  });

  const complete = (bindings: object, body: object = {}) =>
    createGitHubApp().request('/runs/1/complete', {
      method: 'POST',
      headers: { authorization: 'Bearer cb' },
      body: JSON.stringify({ owner: 'acme', repo: 'web', commitSha: SHA, installationId: 123, runId: 'run_1', conclusion: 'success', ...body }),
    }, bindings);

  it('takes the result of a run that ended before the API had answered', async () => {
    const bindings = { ...withTemplate, KV: memoryKv() };
    let status = 0;
    const answer = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (new URL(url).pathname === '/v1/run') status = (await complete(bindings)).status;
      return answer(url, init);
    });
    await send('pull_request', pullRequest, bindings);
    expect(status).toBe(200);
  });

  it('starts no run whose result it could not take', async () => {
    const kv = fragileKv();
    [kv.method, kv.broken] = ['put', /^checkrun:/];
    expect((await send('pull_request', pullRequest, { ...withTemplate, KV: kv.KV })).status).toBe(502);
    expect(runs).toHaveLength(0);
    expect(checks[0]).toMatchObject({ status: 'completed', conclusion: 'action_required' });
  });

  it('takes a result that is sent twice, but not that of another run', async () => {
    const bindings = { ...withTemplate, KV: memoryKv() };
    await send('pull_request', pullRequest, bindings);
    expect((await complete(bindings)).status).toBe(200);
    clearPreviewUrlCache();
    expect((await complete(bindings)).status).toBe(200);
    expect((await complete(bindings, { runId: 'run_2' })).status).toBe(403);
  });
});

describe('when GitHub, KV or the Cloud API does not say what a run depends on', () => {
  const CONFIG = /\/contents\//;
  const CREATE = /\/check-runs$/;
  /** Requests that match get this answer, the first `times` of them. */
  function breakRequests(match: RegExp, answer: () => Response, times = Infinity) {
    const real = globalThis.fetch;
    const state = { tries: 0, down: true };
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      if (!state.down || !match.test(String(input).split('?')[0]!) || state.tries >= times) return real(input, init);
      state.tries++;
      return answer();
    });
    return state;
  }
  beforeEach(() => {
    for (const method of ['error', 'warn'] as const) vi.spyOn(console, method).mockImplementation(() => {});
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((work: () => void) => queueMicrotask(work)) as never);
  });
  afterEach(() => void vi.restoreAllMocks());
  const blocked = (summary: RegExp) => ({ status: 'completed', conclusion: 'action_required', output: { summary: expect.stringMatching(summary) } });
  const FILE = '.github/frontguard.yml';

  it.each<[string, () => Response]>([
    ['500', () => json({}, 500)],
    ['403', () => json({}, 403)],
    ['429', () => json({}, 429)],
    ['a timeout', () => { throw new Error('The operation was aborted due to timeout'); }],
    ['a folder', () => json([{ type: 'file', path: 'x' }])],
    ['a file that is too large to send', () => json({ sha: 'x', encoding: 'none', content: '', size: 2_000_000 })],
  ])('starts no run with the defaults when it cannot read the configuration: %s', async (_what, answer) => {
    files[FILE] = 'routes: [/, /pricing]';
    for (const bindings of [withTemplate, env]) {
      const github = breakRequests(CONFIG, answer);
      const { body } = await send('pull_request', pullRequest, bindings);
      github.down = false;
      expect(body.triggered).toBe(false);
      expect(github.tries).toBe(3);
      expect(checks.at(-1)).toMatchObject(blocked(/configuration of this repository could not be read.*[Rr]e-run this check/));
    }
    expect(runs).toEqual([]);
  });

  it('reads the configuration again before it gives up', async () => {
    files[FILE] = 'routes: [/, /pricing]';
    breakRequests(CONFIG, () => json({}, 502), 2);
    await send('pull_request', pullRequest, withTemplate);
    expect(runs[0]!.body.routes).toEqual([{ path: '/' }, { path: '/pricing' }]);
    expect(checks).toMatchObject([{ status: 'in_progress' }]);
  });

  it('blocks when it cannot read whether the pull request breaks the configuration', async () => {
    [files[FILE], files[`${SHA}:${FILE}`]] = ['threshold: 0.05', 'threshold: 0.9'];
    const github = breakRequests(/\/compare\//, () => json({}, 500));
    await send('pull_request', pullRequest, withTemplate);
    expect(github.tries).toBe(3);
    expect(checks[0]).toMatchObject(blocked(/whether this pull request changes the.*configuration.*[Rr]e-run this check/));
    expect(runs).toEqual([]);
  });

  it('takes a commit without a common start for one that changes the configuration', async () => {
    [files[FILE], files[`${SHA}:${FILE}`]] = ['threshold: 0.05', 'routes: ['];
    breakRequests(/\/compare\//, () => json({}, 404));
    await send('pull_request', pullRequest, withTemplate);
    expect(checks[0]).toMatchObject(blocked(/changes the Frontguard configuration to one that is not valid/));
  });

  it.each([
    ['of a valid file', 'threshold: 0.05'],
    ['of a broken file', 'routes: ['],
  ])('blocks when the Cloud API does not answer whether it accepts a change %s', async (_what, before) => {
    [files[FILE], files[`start:${FILE}`], files[`${SHA}:${FILE}`]] = [before, before, 'threshold: 5'];
    let asked = 0;
    answerValidate = () => (asked++, json({}, 503));
    await send('pull_request', pullRequest, withTemplate);
    expect(asked).toBe(3);
    expect(checks[0]).toMatchObject(blocked(/Cloud API did not answer.*Re-run this check/));
    expect(runs).toEqual([]);
  });

  it('ends the check of a repair whose API key cannot be read for a moment', async () => {
    [files[FILE], files[`start:${FILE}`], files[`${SHA}:${FILE}`]] = ['routes: [', 'routes: [', 'threshold: 0.5'];
    const KV = memoryKv();
    const get = KV.get;
    KV.get = async (key) => {
      if (key.startsWith('installation:')) throw new Error('KV down');
      return get(key);
    };
    await send('pull_request', pullRequest, { ...withTemplate, KV });
    expect(checks[0]).toMatchObject(blocked(/KV down.*Re-run this check/));
  });

  describe('which previews there are', () => {
    const kvThatFails = (times: number) => {
      const KV = memoryKv();
      const list = KV.list!;
      const state = { tries: 0, down: false, KV };
      KV.list = async (options) => {
        if (state.down && options.prefix.startsWith('preview:') && state.tries++ < times) throw new Error('KV down');
        return list(options);
      };
      return state;
    };

    it.each([[2, 'tests the preview, not the template, after a short failure'], [Infinity, 'does not test the template instead']])('%s: %s', async (times) => {
      const kv = kvThatFails(times);
      const bindings = { ...withTemplate, KV: kv.KV };
      await send('deployment_status', deployed, bindings);
      clearPreviewUrlCache();
      kv.down = true;
      await send('pull_request', pullRequest, bindings);
      expect(runs.map((run) => run.body.url)).toEqual(times === 2 ? [PREVIEW] : []);
      if (times !== 2) expect(checks[0]).toMatchObject(blocked(/previews of this commit could not be read.*Re-run this check/));
    });

    it('waits for the schedule when there is no template', async () => {
      const kv = kvThatFails(Infinity);
      const bindings = { ...env, KV: kv.KV };
      await send('deployment_status', deployed, bindings);
      clearPreviewUrlCache();
      kv.down = true;
      await send('pull_request', pullRequest, bindings);
      expect(checks[0]!.status).toBe('queued');
      await sweepPending(bindings, Date.now() + 60 * 60_000);
      expect(checks[0]!.status).toBe('queued');
      kv.down = false;
      await sweepPending(bindings);
      expect(runs.map((run) => run.body.url)).toEqual([PREVIEW]);
    });

    it('keeps a preview that KV did not take at first', async () => {
      const KV = memoryKv();
      const put = KV.put;
      let tries = 0;
      KV.put = async (key, value) => {
        if (key.startsWith('preview:') && tries++ < 2) throw new Error('KV down');
        return put(key, value);
      };
      await send('deployment_status', deployed, { ...env, KV });
      clearPreviewUrlCache();
      await send('pull_request', pullRequest, { ...env, KV });
      expect(runs.map((run) => run.body.url)).toEqual([PREVIEW]);
    });
  });

  describe('and GitHub does not create the check', () => {
    /** What GitHub says of pull request 7. */
    const pull = (state = 'open', sha = SHA) => {
      const real = globalThis.fetch;
      vi.stubGlobal('fetch', (input: string, init?: RequestInit) =>
        String(input).endsWith('/repos/acme/web/pulls/7') ? Promise.resolve(json({ state, head: { sha }, base: { ref: 'main' } })) : real(input, init));
    };

    it('asks again', async () => {
      const github = breakRequests(CREATE, () => json({}, 502), 2);
      expect((await send('pull_request', pullRequest, withTemplate)).body.triggered).toBe(true);
      expect(github.tries).toBe(2);
      expect(checks).toMatchObject([{ status: 'in_progress' }]);
    });

    it.each(['with KV', 'without KV'])('starts no run that nobody would hear of, and the schedule goes on with it: %s', async (kv) => {
      const bindings = { ...withTemplate, ...(kv === 'with KV' ? { KV: memoryKv() } : {}) };
      const github = breakRequests(CREATE, () => json({}, 403));
      const { status, body } = await send('pull_request', pullRequest, bindings);
      expect([status, body.triggered]).toEqual([502, false]);
      expect(body.error).toContain('GitHub did not create the check');
      expect(runs).toEqual([]);
      pull();
      await sweepPending(bindings);
      expect(runs).toEqual([]);
      if (kv === 'with KV') clearPreviewUrlCache();
      github.down = false;
      await sweepPending(bindings);
      await sweepPending(bindings);
      expect(checks).toMatchObject([{ status: 'in_progress' }]);
      expect(runs).toHaveLength(1);
    });

    it('also when the check only has to say why there is no run', async () => {
      files[FILE] = 'routes: [';
      const bindings = { ...withTemplate, KV: memoryKv() };
      const github = breakRequests(CREATE, () => json({}, 500));
      await send('pull_request', pullRequest, bindings);
      github.down = false;
      pull();
      await sweepPending(bindings);
      expect(checks).toMatchObject([blocked(/base branch, then re-run/)]);
    });

    it.each([
      ['closed', 'closed', SHA, 0],
      ['has a newer commit', 'open', SHA.replace('dead', 'cafe'), 0],
      ['stayed without a check for a day', 'open', SHA, 25 * 60 * 60_000],
    ])('and leaves a pull request alone that %s', async (_what, state, sha, later) => {
      const bindings = { ...withTemplate, KV: memoryKv() };
      const github = breakRequests(CREATE, () => json({}, 500));
      await send('pull_request', pullRequest, bindings);
      github.down = false;
      pull(state, sha);
      await sweepPending(bindings, Date.now() + later);
      pull();
      await sweepPending(bindings);
      expect(checks).toEqual([]);
      expect(runs).toEqual([]);
    });

    it('does not test it twice when somebody asked for the check in the meantime', async () => {
      const bindings = { ...withTemplate, KV: memoryKv() };
      const github = breakRequests(CREATE, () => json({}, 500));
      await send('pull_request', pullRequest, bindings);
      github.down = false;
      pull();
      await send('pull_request', { ...pullRequest, action: 'reopened' }, bindings);
      await sweepPending(bindings);
      expect(checks).toHaveLength(1);
      expect(runs).toHaveLength(1);
    });
  });
});

describe('repo configuration', () => {
  it('sends the settings of a YAML file to the cloud', async () => {
    files['.github/frontguard.yml'] = [
      'baseUrl: http://localhost:3000',
      'routes: # all of them',
      '  - /',
      '  - { path: /pricing, label: Pricing }',
      'viewports: [375]',
      'browsers: [chromium, webkit]',
      'threshold: 0.05',
      'ignore: [{ selector: .ad }]',
    ].join('\n');
    await send('pull_request', pullRequest, withTemplate);
    expect(runs[0]!.body).toMatchObject({
      url: 'https://pr-7.preview.example.com',
      routes: [{ path: '/' }, { path: '/pricing', name: 'Pricing' }],
      viewports: [375],
      browsers: ['chromium', 'webkit'],
      threshold: 0.05,
    });
    expect(await complete()).toContain('do not use these settings from `.github/frontguard.yml`: `ignore`');
  });

  it('compares with a Frontguard project when the file names one, or else with the repository', async () => {
    await send('pull_request', pullRequest, withTemplate);
    files['.github/frontguard.yml'] = 'projectId: 3f0c\n';
    await send('pull_request', pullRequest, withTemplate);
    expect(runs.map((r) => r.body.projectId)).toEqual(['acme/web', '3f0c']);
    expect(checks[1]!.output?.summary ?? '').not.toContain('projectId');
  });

  it('says in the check that a TypeScript file was not read', async () => {
    files['frontguard.config.ts'] = "export default { routes: ['/pricing'] }";
    const { body } = await send('pull_request', pullRequest, withTemplate);
    expect(body.triggered).toBe(true);
    expect(runs[0]!.body).not.toHaveProperty('routes');
    expect(await complete()).toMatch(/^All good\n\n`frontguard.config.ts` was not read/);
  });

  it('does not run with the wrong settings when the file is broken', async () => {
    for (const text of ['routes: [', '- /']) {
      files['.github/frontguard.yml'] = text;
      const { body } = await send('pull_request', pullRequest, withTemplate);
      expect(body.triggered).toBe(false);
      expect(checks.at(-1)).toMatchObject({ status: 'completed', conclusion: 'action_required' });
      expect(checks.at(-1)!.output!.summary).toMatch(/\.github\/frontguard\.yml.*base branch, then re-run this check\.$/s);
    }
    expect(runs).toHaveLength(0);
  });

  describe('that a pull request changes', () => {
    const FILE = '.github/frontguard.yml';
    const both = { ...withTemplate, KV: undefined };
    const base = (text: string) => void ([files[FILE], files[`start:${FILE}`]] = [text, text]);
    const inPullRequest = (text: string) => void (files[`${SHA}:${FILE}`] = text);
    /** Refuses a threshold over 1, and projects it does not know, as the Cloud API does. */
    const strict = () => {
      const why = ({ threshold, projectId }: Record<string, unknown>): [number, string] | undefined =>
        Number(threshold) > 1 ? [400, 'Invalid request: threshold'] : projectId === 'gone' ? [404, 'There is no project with the id "gone"'] : undefined;
      answerRun = (body) => (why(body) ? json({ error: why(body)![1] }, why(body)![0]) : json({ id: 'run_1' }, 202));
      answerValidate = (body) => json(why(body) ? { valid: false, status: why(body)![0], error: why(body)![1] } : { valid: true });
    };

    it.each([
      ['no YAML', 'routes: ['],
      ['a threshold that the API refuses', 'threshold: 5'],
      ['a project that does not exist', 'projectId: gone'],
    ])('does not block the repair of %s, and blocks every other pull request', async (_what, broken) => {
      strict();
      base(broken);
      await send('pull_request', pullRequest, both);
      expect(checks.at(-1)).toMatchObject({ status: 'completed', conclusion: 'action_required' });
      inPullRequest('threshold: 0.05');
      await send('pull_request', pullRequest, both);
      expect(checks.at(-1)).toMatchObject({ status: 'completed', conclusion: 'neutral' });
      expect(checks.at(-1)!.output!.summary).toMatch(/^This pull request repairs .* counts after the merge\.$/s);
      // Its own settings are never used.
      expect(runs.map((run) => run.body.threshold)).not.toContain(0.05);
      inPullRequest(`${broken}\n# still`);
      await send('pull_request', pullRequest, both);
      expect(checks.at(-1)).toMatchObject({ status: 'completed', conclusion: 'action_required' });
    });

    it.each([
      ['no YAML', 'routes: [', 'could not be parsed'],
      ['a threshold that the API refuses', 'threshold: 5', 'threshold'],
      ['a project that does not exist', 'projectId: gone', '"gone"'],
    ])('says before the merge that it breaks the file with %s', async (_what, broken, why) => {
      strict();
      for (const before of ['threshold: 0.05', '']) {
        base(before);
        inPullRequest(broken);
        await send('pull_request', pullRequest, both);
        expect(checks.at(-1)).toMatchObject({ status: 'completed', conclusion: 'action_required' });
        expect(checks.at(-1)!.output!.summary).toMatch(/^This pull request changes .* Correct it in this pull request\.$/s);
        expect(checks.at(-1)!.output!.summary).toContain(why);
      }
      expect(runs).toEqual([]);
    });

    it.each([
      ['no YAML', 'routes: [', 'threshold: 5', 'could not be parsed', 'threshold'],
      ['no YAML, for a project that does not exist', 'routes: [', 'projectId: gone', 'could not be parsed', '"gone"'],
      ['a threshold that the API refuses', 'threshold: 5', 'projectId: gone', 'threshold', '"gone"'],
      ['a threshold that the API refuses, by no YAML', 'threshold: 5', 'routes: [', undefined, 'could not be parsed'],
    ])('does not call it a repair when %s becomes something else that is not valid', async (_what, broken, next, before, why) => {
      strict();
      base(broken);
      inPullRequest(next);
      // With a preview at once, and before there is one.
      for (const at of [both, { ...env, KV: memoryKv() }]) {
        await send('pull_request', pullRequest, at);
        if (at !== both && broken !== 'routes: [' && next !== 'routes: [') await send('deployment_status', deployed, at);
        expect(checks.at(-1)).toMatchObject({ status: 'completed', conclusion: 'action_required' });
        const { summary } = checks.at(-1)!.output!;
        expect(summary).not.toContain('repairs');
        expect(summary).toMatch(/Correct it in this pull request\.$/);
        expect(summary).toContain(why);
        if (before) expect(summary).toContain(before);
      }
      expect(runs.filter((run) => run.body.projectId === 'gone')).toEqual([]);
    });

    it('does not promise that the new file is valid when nobody can say, and does not block it', async () => {
      base('routes: [');
      inPullRequest('threshold: 0.05');
      answerValidate = () => json({ error: 'Not found' }, 404);
      for (const at of [both, { ...both, FRONTGUARD_API_KEY: undefined }]) {
        await send('pull_request', pullRequest, at);
        expect(checks.at(-1)).toMatchObject({ status: 'completed', conclusion: 'neutral' });
        expect(checks.at(-1)!.output!.summary).toContain('the Cloud API did not say whether it accepts it');
      }
    });

    describe('for an API key whose account has a problem', () => {
      const QUESTION = {
        error: 'Paid plan runs require a team scope. Name the team that pays: Acme (?teamId=t1), Second (?teamId=t2).',
        reason: 'The Pro plan is paid per team, and it is not set which team pays.',
        teams: [{ id: 't1', name: 'Acme', plan: 'pro' }, { id: 't2', name: 'Second', plan: 'pro' }],
        about: 'account',
      };
      const NO_MEMBER = { error: 'Not a member of the requested team', reason: 'The API key has no access to the team that is set to pay.', about: 'account' };
      const refuse = (status: number, answer: object) => {
        answerRun = (body) => (Number(body.threshold) > 1 ? json({ error: 'Invalid request: threshold', about: 'settings' }, 400) : json(answer, status));
        answerValidate = (body) =>
          json(Number(body.threshold) > 1 ? { valid: false, status: 400, error: 'Invalid request: threshold', about: 'settings' } : { valid: false, status, ...answer });
      };
      // An API from before `about` sends the same text with the ids in it.
      const OLD = { error: QUESTION.error };

      it.each([
        ['several teams could pay', 400, QUESTION],
        ['an older API asks which team pays', 400, OLD],
        ['the owner of the key left the team', 403, NO_MEMBER],
      ])('does not blame the pull request, and names no team, when %s', async (_what, status, answer) => {
        const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
        refuse(status, answer);
        for (const [before, after, conclusion] of [
          ['threshold: 0.1', 'threshold: 0.2', 'action_required'],
          ['threshold: 0.1', 'threshold: 0.1', 'action_required'],
          ['routes: [', 'threshold: 0.2', 'neutral'],
          ['threshold: 5', 'threshold: 0.2', 'neutral'],
        ] as const) {
          base(before);
          inPullRequest(after);
          await send('pull_request', pullRequest, both);
          expect(checks.at(-1)).toMatchObject({ status: 'completed', conclusion });
          const { summary } = checks.at(-1)!.output!;
          expect(summary).not.toMatch(/Correct it in this pull request|repairs|did not (say|answer)/);
          expect(summary).toContain('sk whoever set up Frontguard here');
          if (conclusion === 'neutral') expect(summary).toContain('the account that runs Frontguard here also needs a correction');
        }
        expect(JSON.stringify(checks)).not.toMatch(/Acme|Second|teamId|\bt[12]\b/);
        expect(logged.mock.calls.join('\n')).toContain('refused a run of installation 123');
        logged.mockRestore();
      });

      it.each([
        [403, 'The API key may not run tests for the team of this project.'],
        [400, 'The project belongs to another team than the one that is set to pay.'],
      ])('names the project of the new file when it cannot be tested here, as the pull request can change that (%i)', async (status, reason) => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        refuse(status, { error: 'x', reason, about: 'account', setting: 'projectId' });
        for (const before of ['routes: [', 'threshold: 5']) {
          base(before);
          inPullRequest('projectId: p-of-others');
          await send('pull_request', pullRequest, both);
          expect(checks.at(-1)).toMatchObject({ status: 'completed', conclusion: 'action_required' });
          const { summary } = checks.at(-1)!.output!;
          expect(summary).toContain(`a \`projectId\` that cannot be tested here: ${reason}`);
          expect(summary).toMatch(/Correct it in this pull request, or ask whoever set up Frontguard here to make that project available\.$/);
        }
        // Without a project in the file it is nothing that the pull request can change.
        base('routes: [');
        inPullRequest('threshold: 0.2');
        await send('pull_request', pullRequest, both);
        expect(checks.at(-1)).toMatchObject({ conclusion: 'neutral' });
        // After the merge the file is what can be corrected, too.
        base('projectId: p-of-others');
        inPullRequest('projectId: p-of-others');
        await send('pull_request', pullRequest, both);
        expect(checks.at(-1)).toMatchObject({ conclusion: 'action_required' });
        expect(checks.at(-1)!.output!.summary).toBe(
          `${reason} Correct \`projectId\` in the Frontguard configuration of this repository, or ask whoever set up Frontguard here to make that project available, then re-run this check.`,
        );
        vi.restoreAllMocks();
      });

      it('still says what is wrong with the settings themselves', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        refuse(400, QUESTION);
        base('threshold: 0.1');
        inPullRequest('threshold: 5');
        await send('pull_request', pullRequest, both);
        expect(checks.at(-1)!.output!.summary).toMatch(/^This pull request changes .* Invalid request: threshold.* Correct it in this pull request\.$/s);
        vi.restoreAllMocks();
      });
    });

    it('checks it also when the preview comes later', async () => {
      strict();
      base('threshold: 0.05');
      inPullRequest('threshold: 5');
      const KV = memoryKv();
      await send('pull_request', pullRequest, { ...env, KV });
      expect(checks[0]!.status).toBe('queued');
      await send('deployment_status', deployed, { ...env, KV });
      expect(checks[0]).toMatchObject({ status: 'completed', conclusion: 'action_required' });
    });

    it('does not call a branch a repair that is only older than the broken file', async () => {
      base('routes: [');
      inPullRequest('threshold: 0.05');
      files[`start:${FILE}`] = 'threshold: 0.05';
      await send('pull_request', pullRequest, both);
      expect(checks[0]).toMatchObject({ status: 'completed', conclusion: 'action_required' });
      expect(checks[0]!.output!.summary).toContain('on the base branch');
    });

    it('tests with the settings of the base branch while both are valid, or when nobody can say', async () => {
      base('threshold: 0.05');
      inPullRequest('threshold: 0.9');
      await send('pull_request', pullRequest, both);
      // A Cloud API from before the question.
      answerValidate = () => json({ error: 'Not found' }, 404);
      await send('pull_request', pullRequest, both);
      expect(runs.map((run) => run.body.threshold)).toEqual([0.05, 0.05]);
    });
  });

  it('does not expand YAML aliases without a limit', () => {
    const lines = ['a0: &a0 [x, x, x, x, x, x, x, x, x, x]'];
    for (let i = 1; i < 10; i++) lines.push(`a${i}: &a${i} [${Array(10).fill(`*a${i - 1}`).join(', ')}]`);
    expect(() => readRepoConfig({ path: 'f.yml', format: 'data', content: lines.join('\n') })).toThrow(/alias/i);
  });

  /** The cloud reports the first run as finished. Returns the text of the check. */
  async function complete(): Promise<string> {
    const res = await createGitHubApp().request(
      '/runs/1/complete',
      {
        method: 'POST',
        headers: { authorization: 'Bearer cb' },
        body: JSON.stringify({ owner: 'acme', repo: 'web', commitSha: SHA, installationId: 123, conclusion: 'success', summary: 'All good' }),
      },
      env,
    );
    expect(res.status).toBe(200);
    return checks[0]!.output!.summary;
  }
});

it('bills the team that belongs to the credential', async () => {
  await send('pull_request', pullRequest, withTemplate);
  expect(runs[0]!.url).toBe('https://api.frontguard.dev/v1/run');
  const team = { ...withTemplate, FRONTGUARD_INSTALLATION_KEYS: JSON.stringify({ 123: { apiKey: 'fg_key', teamId: 'team 1' } }) };
  await send('pull_request', pullRequest, team);
  expect(runs[1]!.url).toBe('https://api.frontguard.dev/v1/run?teamId=team%201');
  const KV = memoryKv();
  await KV.put('installation:123:credentials', JSON.stringify({ apiKey: 'fg_kv', teamId: 'team_kv' }));
  await send('pull_request', pullRequest, { ...withTemplate, KV });
  expect(runs[2]!.url).toMatch(/\?teamId=team_kv$/);
});

it('never reports a run that compared nothing as clean', () => {
  const input = { commitSha: SHA, status: 'completed' as const, total: 10, errors: 9 };
  expect(buildCheckRunPayload(input)).toMatchObject({ conclusion: 'failure', output: { title: '9 screenshots could not be compared' } });
  for (const conclusion of ['neutral', 'failure'] as const) {
    expect(buildCheckRunPayload({ ...input, errors: 0, conclusion })).toMatchObject({ conclusion, output: { title: 'Nothing was compared, because the run failed' } });
  }
});

it('does not call a check clean that needs somebody to act', () => {
  const payload = buildCheckRunPayload({ commitSha: SHA, status: 'completed', conclusion: 'action_required' });
  expect(payload).toMatchObject({ conclusion: 'action_required', output: { title: 'Visual check did not run' } });
});

it.each([['KV', memoryKv()], ['memory', undefined]])('starts the run that waits although its repository was renamed (%s)', async (_name, KV) => {
  const bindings = { ...env, KV };
  await send('pull_request', pullRequest, bindings);
  expect(checks).toMatchObject([{ status: 'queued' }]);
  const at = (id: number) => ({ ...deployed, repository: { id, name: 'site', owner: { login: 'acme' }, full_name: 'acme/site' } });
  // Another repository that has the same commit, such as a fork.
  expect((await send('deployment_status', at(56), bindings)).body.triggered).toBeUndefined();
  if (KV) clearPreviewUrlCache();
  expect((await send('deployment_status', at(55), bindings)).body).toMatchObject({ triggered: true, checkRunId: 1 });
  expect(runs).toMatchObject([{ body: { url: PREVIEW, checkRunId: 1, github: { commitSha: SHA, prNumber: 7, repositoryId: 55 } } }]);
  expect(checks).toMatchObject([{ status: 'in_progress' }]);
  await send('deployment_status', at(55), bindings);
  expect(runs).toHaveLength(1);
});

// R-1276
it('moves the run that waits to the installation of the new owner', async () => {
  const bindings = { ...env, KV: memoryKv(), FRONTGUARD_INSTALLATION_KEYS: JSON.stringify({ 123: 'fg_key', 456: 'fg_new' }) };
  await send('pull_request', pullRequest, bindings);
  const moved = { ...deployed, repository: { id: 55, name: 'web', owner: { login: 'newco' }, full_name: 'newco/web' } };
  // Without an installation nobody knows whose key to use.
  await send('deployment_status', { ...moved, installation: undefined }, bindings);
  expect(runs).toHaveLength(0);
  expect((await send('deployment_status', { ...moved, installation: { id: 456 } }, bindings)).body).toMatchObject({ triggered: true });
  expect(runs).toMatchObject([{ auth: 'Bearer fg_new', body: { github: { owner: 'newco', repo: 'web' } } }]);
});

// R-1296
it('ends the check of a run that was under way when the repository got another owner', async () => {
  const bindings = { ...withTemplate, KV: memoryKv() };
  await send('pull_request', pullRequest, bindings);
  expect(checks).toMatchObject([{ status: 'in_progress' }]);
  const inner = globalThis.fetch;
  let isInstalled = false;
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const { pathname } = new URL(String(input));
    if (pathname === '/repos/acme/web/installation') return isInstalled ? json({ id: 456 }) : json({}, 404);
    if (pathname.endsWith('/access_tokens')) return json({ token: pathname.includes('/456/') ? 'new' : 'old' }, 201);
    if (pathname === '/repos/acme/web') return json({ name: 'web', owner: { login: 'newco' }, full_name: 'newco/web', default_branch: 'main' });
    const isNew = new Headers(init?.headers).get('authorization') === 'Bearer new';
    return pathname.startsWith('/repos/') && !(isNew && pathname.startsWith('/repos/newco/')) ? json({}, 404) : inner(input, init);
  });
  const end = () => createGitHubApp().request('/runs/1/complete', {
    method: 'POST', headers: { authorization: 'Bearer cb' },
    body: JSON.stringify({ owner: 'acme', repo: 'web', commitSha: SHA, installationId: 123, runId: 'run_1', conclusion: 'failure' }),
  }, bindings);
  expect((await end()).status).toBe(502);
  isInstalled = true;
  const done = await end();
  expect([done.status, await done.json()]).toEqual([200, { completed: true, checkRunId: 1, conclusion: 'failure' }]);
  expect(checks).toMatchObject([{ status: 'completed', conclusion: 'failure' }]);
});

describe('re-running a check', () => {
  const check = { head_sha: SHA, pull_requests: [{ number: 7, head: { ref: 'feature' }, base: { ref: 'main' } }] };
  const rerun = { action: 'rerequested', check_run: check, repository, installation: { id: 123 } };

  it('tests the same commit again, also from "Re-run all checks"', async () => {
    await send('deployment_status', deployed);
    await send('check_run', rerun);
    const { check_run, ...rest } = rerun;
    await send('check_suite', { ...rest, check_suite: check_run });
    expect(runs.map((run) => run.body)).toMatchObject([
      { url: PREVIEW, checkRunId: 1, github: { commitSha: SHA, prNumber: 7, repositoryId: 55 } },
      { url: PREVIEW, checkRunId: 2, github: { commitSha: SHA, prNumber: 7, repositoryId: 55 } },
    ]);
  });

  it('ignores other actions, and commits without a pull request here (forks)', async () => {
    await send('check_run', { ...rerun, action: 'completed' }, withTemplate);
    await send('check_run', { ...rerun, check_run: { ...check, pull_requests: [] } }, withTemplate);
    expect(checks).toHaveLength(0);
    expect(runs).toHaveLength(0);
  });
});

describe('bootstrap', () => {
  const account = { id: 123, account: { login: 'acme' } };

  it('looks only at the added repositories', async () => {
    repos = ['old', 'new'];
    await send('installation_repositories', {
      action: 'added', installation: account, repositories_added: [{ name: 'new', full_name: 'acme/new' }],
    });
    expect(bootstrapped).toEqual(['new']);
  });

  it('reads every page of a large installation, and answers GitHub before the work is done', async () => {
    repos = Array.from({ length: 130 }, (_, i) => `r${i}`);
    const work: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => work.push(p), passThroughOnException() {} };
    const { body } = await send('installation', { action: 'created', installation: account }, env, ctx);
    expect(body).toMatchObject({ bootstrapped: true, background: true });
    await Promise.all(work);
    expect(bootstrapped).toHaveLength(130);
  });

  it.each(['.github/frontguard.yaml', 'frontguard.config.json', 'frontguard.config.js', 'frontguard.config.mjs'])(
    'leaves a repository with %s alone',
    async (path) => {
      files[path] = '{}';
      repos = ['web'];
      const { body } = await send('installation', { action: 'created', installation: account });
      expect(body).toMatchObject({ opened: [], skipped: ['acme/web'] });
    },
  );
});
