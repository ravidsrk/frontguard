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
      CONTEXT: 'deploy-preview', DEPLOY_PRIME_URL: 'https://p.netlify.app', SITE_NAME: 'shop', REVIEW_ID: '7', COMMIT_REF: SHA,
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
    expect(failPlugin).toHaveBeenCalledWith('1 visual regression, 1 screenshot not compared.');
    expect(status).toEqual({
      url: `https://api.github.com/repos/acme/web/statuses/${SHA}`,
      body: {
        state: 'failure',
        context: 'frontguard/netlify/shop',
        description: '1 visual regression, 1 screenshot not compared.',
        target_url: 'https://api.example.com/dashboard/runs/run_1',
      },
    });
  });

  // R-1339
  it('says the result in the deploy log, also without a token and failBuild', async () => {
    const said = vi.spyOn(console, 'log').mockImplementation(() => {});
    delete process.env.GITHUB_TOKEN;
    await deploy();
    run.results = [{ status: 'pass' }];
    await deploy();
    expect(said.mock.calls.flat().filter((line) => line.includes('Result:'))).toEqual([
      '[frontguard] Result: 1 visual regression, 1 screenshot not compared. See https://api.example.com/dashboard/runs/run_1',
      '[frontguard] Result: No visual regressions. See https://api.example.com/dashboard/runs/run_1',
    ]);
  });

  it('does not replace the failure of another site of the same repository (R-354)', async () => {
    await deploy({ failBuild: true });
    process.env.SITE_NAME = 'docs';
    run.results = [{ status: 'pass' }];
    await deploy({ failBuild: true });
    const last = new Map(github.filter((c) => c.url.includes('/statuses/')).map((c) => [c.body.context, c.body.state]));
    expect([...last]).toEqual([['frontguard/netlify/shop', 'failure'], ['frontguard/netlify/docs', 'success']]);
  });

  it('sets the commit status under a name of your choice', async () => {
    const { status } = await deploy({ failBuild: true, statusContext: ' visual/shop ' });
    expect(status?.body.context).toBe('visual/shop');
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

  it.each([
    ['cannot be reached', () => Promise.reject(new Error('connect ECONNREFUSED')), 'connect ECONNREFUSED'],
    ['refuses the key', async () => Response.json({ error: 'Invalid API key' }, { status: 401 }), 'Invalid API key'],
    ['has no quota left', async () => Response.json({ error: 'Monthly run limit reached' }, { status: 402 }), 'Monthly run limit reached'],
  ])('sets the status to error when the API %s', async (_what, answer, reason) => {
    const answered = globalThis.fetch;
    vi.stubGlobal('fetch', (/** @type {string} */ url, /** @type {any} */ init) => (url.includes('/v1/run') ? answer() : answered(url, init)));
    const { failPlugin, status } = await deploy({ failBuild: true });
    expect(github.filter((c) => c.url.includes('/statuses/')).map((c) => c.body.state)).toEqual(['error']);
    expect(status?.body.description).toMatch(new RegExp(`^No visual check result\\. Fix this, then retry the deploy: .*${reason}`));
    expect(failPlugin).toHaveBeenCalled();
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
    expect((await deploy({ failBuild: true })).status?.body.description).toBe(
      'Nothing was compared, because the run failed. Retry the deploy. Reason: The page did not load',
    );
    expect(github.findLast((c) => c.url.includes('/comments'))?.body.body).toContain(
      '**Status:** Nothing was compared, because the run failed. The problem is with the Frontguard service or the preview, not with how the pages look. Retry the deploy to run it again.',
    );
    // With baselines the Cloud API calls it a failure. It is told in the same words.
    run.outcome = { conclusion: 'failure', firstRun: false, title: 'Nothing was compared, because the run failed', regressions: 0, errors: 0 };
    const { failPlugin, status } = await deploy({ failBuild: true });
    expect(status?.body).toMatchObject({ state: 'error', description: expect.stringMatching(/^Nothing was compared.*did not load$/) });
    expect(failPlugin).toHaveBeenCalled();
  });

  it('names a page that did not load, and why, instead of calling it a first run', async () => {
    const reason = 'page.goto: net::ERR_CONNECTION_REFUSED';
    run = {
      id: 'run_1', status: 'failed', error: 'Run finished without a baseline comparison',
      results: [{ status: 'new', route: '/' }, { status: 'error', route: '/pricing', error: `${reason}\nCall log` }, { status: 'error', route: '/pricing', error: reason }],
    };
    const text = `2 screenshots could not be compared: /pricing (${reason})`;
    const { failPlugin, status } = await deploy({ failBuild: true });
    expect(status?.body).toMatchObject({ state: 'failure', description: text });
    expect(failPlugin).toHaveBeenCalledWith(text);
    const comment = github.find((c) => c.url.includes('/comments'))?.body.body;
    expect(comment).toContain('- /pricing: page.goto: net::ERR\\_CONNECTION\\_REFUSED');
    expect(comment).toContain('❌');
    expect(comment).not.toContain('first run');
  });

  it('says what the Cloud API says about a run', async () => {
    run = {
      id: 'run_1', status: 'failed', error: 'a new kind of error', results: [{ status: 'new', route: '/' }],
      outcome: { conclusion: 'neutral', firstRun: true, title: 'First run' },
    };
    expect((await deploy({ failBuild: true })).status?.body.description).toMatch(/^First run/);
    run = { ...run, status: 'completed', outcome: { conclusion: 'failure', firstRun: false, title: '3 new problems' } };
    expect((await deploy({ failBuild: true })).status?.body.description).toBe('3 new problems.');
  });

  it.each([[2, ['pending', 'failure']], [Infinity, []]])('sets the commit status again when GitHub refuses it %s times', async (times, states) => {
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(/** @type {any} */ ((/** @type {() => void} */ work) => queueMicrotask(work)));
    const answer = globalThis.fetch;
    let tries = 0;
    vi.stubGlobal('fetch', async (/** @type {string} */ url, /** @type {any} */ init) => {
      if (url.includes('/statuses/') && tries++ < times) return new Response('{}', { status: tries === 1 ? 502 : 403 });
      return answer(url, init);
    });
    const { failPlugin } = await deploy({ failBuild: true });
    expect(github.filter((c) => c.url.includes('/statuses/')).map((c) => c.body.state)).toEqual(states);
    expect(tries).toBe(times === 2 ? 4 : 6);
    expect(failPlugin).toHaveBeenCalled();
  });

  it('keeps the commit status below the limit of GitHub', async () => {
    run.results = [{ status: 'error', route: '/a', error: 'x'.repeat(500) }];
    const description = (await deploy({ failBuild: true })).status?.body.description;
    expect(description).toHaveLength(140);
    expect(description).toMatch(/…$/);
    // R-1085: also with an emoji where the text ends.
    for (const more of ['', 'x']) {
      run.results = [{ status: 'error', route: '/a', error: more + '🙂'.repeat(250) }];
      expect((await deploy({ failBuild: true })).status?.body.description).not.toMatch(/\p{Surrogate}/u);
    }
  });

  it.each([
    [{ GITHUB_TOKEN: '' }, 'No PR comment: GITHUB_TOKEN is not set.'],
    [{ REPOSITORY_URL: 'https://gitlab.com/acme/web' }, 'No PR comment: the repository is not on GitHub.'],
    [{ REVIEW_ID: '' }, 'No PR comment: the deploy belongs to no pull request.'],
    [{ GITHUB_TOKEN: '', REVIEW_ID: '' }, 'No PR comment: GITHUB_TOKEN is not set, and the deploy belongs to no pull request.'],
  ])('logs what is missing for the comment: %j', async (env, line) => {
    Object.assign(process.env, env);
    await deploy();
    expect(console.log).toHaveBeenCalledWith(`[frontguard] ${line}`);
  });

  it.each(['deploy-preview', 'production'])('sends nothing for a local build with the context %s', async (CONTEXT) => {
    // What netlify-cli 27 sets for `netlify build`.
    Object.assign(process.env, { CONTEXT, DEPLOY_ID: '0', DEPLOY_PRIME_URL: 'https://master--site-name.netlify.app', DEPLOY_URL: 'https://0--site-name.netlify.app' });
    const fetched = vi.fn();
    vi.stubGlobal('fetch', fetched);
    await onSuccess({ inputs: { productionToo: true }, utils: { build: {} }, constants: { IS_LOCAL: true } });
    expect(fetched).not.toHaveBeenCalled();
    expect(console.log).toHaveBeenCalledWith('[frontguard] Skipped: This is a local build, so there is no deploy to test');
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
      '[frontguard] Run error: Frontguard run request failed: 402 Limit reached. Set FRONTGUARD_TEAM_ID to the id of the Frontguard team that pays.',
    );
    // An API from before `reason` in this answer. Anybody can read the log of a public deploy.
    vi.stubGlobal('fetch', async () => Response.json({ error: 'Name the team that pays: Acme (?teamId=t1).' }, { status: 400 }));
    await deploy();
    expect(logged).toHaveBeenLastCalledWith(expect.stringContaining('400 It is not set which team pays. Set FRONTGUARD_TEAM_ID to the id'));
    expect(logged.mock.calls.join('\n')).not.toMatch(/Acme|t1/);
  });

  // R-1200: a required status never came, and the deploy summary was green.
  it.each([[true, 'error'], [false, undefined]])('says that the key is missing with failBuild = %s', async (failBuild, state) => {
    process.env.FRONTGUARD_API_KEY = '';
    const { failPlugin, status } = await deploy({ failBuild });
    expect(failPlugin).toHaveBeenCalledTimes(failBuild ? 1 : 0);
    expect(status?.body.state).toBe(state);
  });

  it('only comments without failBuild, with a link a person can open', async () => {
    const { failPlugin, status } = await deploy();
    expect(failPlugin).not.toHaveBeenCalled();
    expect(status).toBeUndefined();
    expect(github[0].body.body).toContain('(https://api.example.com/dashboard/runs/run_1)');
  });
});
