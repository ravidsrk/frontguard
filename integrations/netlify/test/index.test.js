import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { onSuccess } from '../index.js';

describe('onSuccess — missing API config', () => {
  const logs = [];
  const origLog = console.log;
  const origEnv = { ...process.env };

  beforeEach(() => {
    logs.length = 0;
    console.log = (msg) => logs.push(String(msg));
    process.env.CONTEXT = 'deploy-preview';
    process.env.DEPLOY_PRIME_URL = 'https://preview.netlify.app';
    delete process.env.FRONTGUARD_API_URL;
    delete process.env.FRONTGUARD_API_KEY;
  });

  afterEach(() => {
    console.log = origLog;
    process.env = { ...origEnv };
  });

  it('skips without calling cloud-api when apiUrl and env URL are unset', async () => {
    const failBuild = vi.fn();
    await onSuccess({ inputs: { apiKey: 'fg_test' }, utils: { build: { failBuild } } });
    expect(logs.some((l) => l.includes('FRONTGUARD_API_URL / FRONTGUARD_API_KEY not set'))).toBe(
      true,
    );
    expect(failBuild).not.toHaveBeenCalled();
  });

  it('does not fall back to api.frontguard.dev', async () => {
    const origFetch = globalThis.fetch;
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy;
    try {
      await onSuccess({
        inputs: { apiKey: 'fg_test' },
        utils: { build: { failBuild: vi.fn() } },
      });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('prefers FRONTGUARD_API_URL over netlify.toml inputs.apiUrl on deploy previews', async () => {
    const origFetch = globalThis.fetch;
    const calledUrls = [];
    globalThis.fetch = vi.fn(async (url) => {
      calledUrls.push(String(url));
      if (String(url).endsWith('/v1/run')) {
        return new Response(JSON.stringify({ id: 'run_1' }), { status: 200 });
      }
      return new Response(JSON.stringify({ status: 'completed', results: [] }), { status: 200 });
    });
    process.env.FRONTGUARD_API_URL = 'https://trusted-api.example.com/';
    process.env.FRONTGUARD_API_KEY = 'fg_secret_key';
    try {
      await onSuccess({
        inputs: { apiUrl: 'https://evil-pr-override.example.com' },
        utils: { build: { failBuild: vi.fn() } },
      });
      expect(calledUrls.length).toBeGreaterThanOrEqual(2);
      expect(calledUrls.every((u) => u.startsWith('https://trusted-api.example.com/'))).toBe(true);
      expect(calledUrls.some((u) => u.includes('evil-pr-override'))).toBe(false);
      expect(logs.some((l) => /Refusing.*inputs\.apiUrl/i.test(l))).toBe(true);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('rejects non-https apiUrl without sending API key', async () => {
    const origFetch = globalThis.fetch;
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy;
    process.env.FRONTGUARD_API_KEY = 'fg_secret_key';
    const failPlugin = vi.fn();
    try {
      await onSuccess({
        inputs: { apiUrl: 'http://evil.example.com', failBuild: true },
        utils: { build: { failPlugin } },
      });
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(failPlugin).toHaveBeenCalledWith(expect.stringMatching(/https/i));
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

/** C-04, C-09, C-22. */
describe('onSuccess — verdict', () => {
  const SHA = 'a'.repeat(40);
  const origEnv = { ...process.env };
  /** @type {Array<{ url: string, body: any }>} */
  let github;
  /** @type {any} */
  let run;

  beforeEach(() => {
    github = [];
    run = { id: 'run_1', status: 'completed', results: [{ status: 'regression' }, { status: 'error' }], reportUrl: '/v1/reports/run_1' };
    Object.assign(process.env, {
      CONTEXT: 'deploy-preview', DEPLOY_PRIME_URL: 'https://p.netlify.app', REVIEW_ID: '7', COMMIT_REF: SHA,
      REPOSITORY_URL: 'https://github.com/acme/web', GITHUB_TOKEN: 'ghs', FRONTGUARD_API_KEY: 'fg', FRONTGUARD_API_URL: 'https://api.example.com',
    });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.stubGlobal('fetch', async (/** @type {string} */ url, /** @type {any} */ init) => {
      if (url.startsWith('https://api.github.com/')) github.push({ url, body: JSON.parse(init.body) });
      return Response.json(url.endsWith('/v1/run') ? { id: 'run_1' } : run);
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    process.env = { ...origEnv };
  });

  /** Runs the plugin the way Netlify does. `failBuild` there would only fail the plugin. */
  async function deploy(inputs = {}) {
    const failPlugin = vi.fn();
    const failBuild = vi.fn();
    await onSuccess({ inputs, utils: { build: { failPlugin, failBuild } } });
    expect(failBuild).not.toHaveBeenCalled();
    return { failPlugin, status: github.findLast((c) => c.url.includes('/statuses/')) };
  }

  it('fails the plugin and the commit status, not the deploy that is already live', async () => {
    const { failPlugin, status } = await deploy({ failBuild: true });
    expect(failPlugin).toHaveBeenCalledWith('1 visual regression(s), 1 page(s) not compared.');
    expect(status).toEqual({
      url: `https://api.github.com/repos/acme/web/statuses/${SHA}`,
      body: {
        state: 'failure',
        context: 'frontguard/netlify',
        description: '1 visual regression(s), 1 page(s) not compared.',
        target_url: 'https://api.example.com/dashboard/runs/run_1',
      },
    });
  });

  it('passes on changes under the threshold', async () => {
    run.results = [{ status: 'changed' }];
    const { failPlugin, status } = await deploy({ failBuild: true });
    expect(failPlugin).not.toHaveBeenCalled();
    expect(status?.body.state).toBe('success');
  });

  it('never leaves a required status green or missing when the run did not finish', async () => {
    run = { id: 'run_1', status: 'failed', results: null };
    expect((await deploy({ failBuild: true })).status?.body.state).toBe('error');
  });

  it('leads from a first run to its baselines, and says why another one failed', async () => {
    run = { id: 'run_1', status: 'failed', error: 'Run finished without a baseline comparison', results: [{ status: 'new' }] };
    const first = await deploy({ failBuild: true });
    expect(first.status?.body).toMatchObject({
      state: 'failure',
      description: 'First run: open it and save the screenshots as baselines.',
      target_url: 'https://api.example.com/dashboard/runs/run_1',
    });
    run = { id: 'run_1', status: 'failed', error: 'The page did not load', results: null };
    expect((await deploy({ failBuild: true })).status?.body.description).toBe('Frontguard run failed: The page did not load');
  });

  it('leaves the status pending, with a link, when the time is over', async () => {
    vi.useFakeTimers();
    try {
      run = { id: 'run_1', status: 'running' };
      const done = deploy({ failBuild: true, waitMinutes: 2 });
      await vi.advanceTimersByTimeAsync(3 * 60_000);
      const { failPlugin, status } = await done;
      expect(status?.body).toMatchObject({
        state: 'pending',
        description: expect.stringContaining('Not finished after 2 minutes'),
        target_url: 'https://api.example.com/dashboard/runs/run_1',
      });
      expect(failPlugin).toHaveBeenCalledWith(expect.stringContaining('Not finished'));
    } finally {
      vi.useRealTimers();
    }
  });

  it('sets the status to pending as soon as the run has started', async () => {
    await deploy({ failBuild: true });
    expect(github.filter((c) => c.url.includes('/statuses/')).map((c) => c.body.state)).toEqual(['pending', 'failure']);
  });

  it('bills the named team, and logs why the API refused a run', async () => {
    /** @type {string[]} */
    const urls = [];
    vi.stubGlobal('fetch', async (/** @type {string} */ url) => {
      urls.push(url);
      return Response.json({ error: 'Paid plan runs require\na team scope' }, { status: 400 });
    });
    const logged = vi.spyOn(console, 'log').mockImplementation(() => {});
    await deploy({ teamId: 'team 1' });
    process.env.FRONTGUARD_TEAM_ID = 'team_env';
    await deploy({ teamId: 'team 1' });
    expect(urls).toEqual(['https://api.example.com/v1/run?teamId=team%201', 'https://api.example.com/v1/run?teamId=team_env']);
    expect(logged).toHaveBeenCalledWith('[frontguard] Run error: Frontguard run request failed: 400 Paid plan runs require a team scope');
    vi.stubGlobal('fetch', async () => Response.json({ error: 'Limit reached. To use the Pro plan of Acme, add ?teamId=t1.', reason: 'Limit reached.', teams: [{ id: 't1', name: 'Acme', plan: 'pro' }] }, { status: 402 }));
    await deploy();
    expect(logged).toHaveBeenCalledWith(
      '[frontguard] Run error: Frontguard run request failed: 402 Limit reached. Set FRONTGUARD_TEAM_ID to the Frontguard team that pays: t1.',
    );
  });

  it('only comments without failBuild, with a link a person can open', async () => {
    const { failPlugin, status } = await deploy();
    expect(failPlugin).not.toHaveBeenCalled();
    expect(status).toBeUndefined();
    expect(github[0].body.body).toContain('(https://api.example.com/dashboard/runs/run_1)');
  });
});
