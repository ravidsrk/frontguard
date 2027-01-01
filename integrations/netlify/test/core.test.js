import { describe, it, expect, vi } from 'vitest';
import {
  seeRun,
  decideRun,
  normalizeApiUrl,
  resolveWait,
  resolveApiUrl,
  parseGitHubRepo,
  triggerRun,
  pollRun,
  postPrComment,
  renderSummary,
  isFailingRun,
  summarizeResults,
} from '../lib/core.js';

// Sample cloud-api responses modelled on packages/cloud-api/src/types.ts.
// `Run.status` is one of `queued | running | completed | failed`.
// `RunResult.status` is one of `passed | regression | changed | warning |
// new_baseline | failed`. These fixtures are reused across the tests below.
const FIXTURE_PASSING = {
  id: 'run_pass',
  status: 'completed',
  results: [
    { route: '/', viewport: 1440, status: 'passed', diffPercentage: 0, timestamp: 't' },
    { route: '/pricing', viewport: 1440, status: 'passed', diffPercentage: 0, timestamp: 't' },
  ],
  reportUrl: 'https://api.frontguard.dev/v1/reports/run_pass',
};

const FIXTURE_FAILING = {
  id: 'run_fail',
  status: 'completed',
  results: [
    { route: '/', viewport: 1440, status: 'passed', diffPercentage: 0, timestamp: 't' },
    { route: '/pricing', viewport: 1440, status: 'regression', diffPercentage: 3.4, timestamp: 't' },
    { route: '/about', viewport: 1440, status: 'warning', diffPercentage: 0.2, timestamp: 't' },
  ],
  reportUrl: 'https://api.frontguard.dev/v1/reports/run_fail',
};

describe('decideRun', () => {
  it('runs on deploy-preview with DEPLOY_PRIME_URL', () => {
    const d = decideRun({ CONTEXT: 'deploy-preview', DEPLOY_PRIME_URL: 'https://p.netlify.app', REVIEW_ID: '42' });
    expect(d.run).toBe(true);
    expect(d.previewUrl).toBe('https://p.netlify.app');
    expect(d.reviewId).toBe('42');
  });

  it('runs on branch-deploy', () => {
    expect(decideRun({ CONTEXT: 'branch-deploy', DEPLOY_URL: 'https://b.netlify.app' }).run).toBe(true);
  });

  it('skips production by default', () => {
    const d = decideRun({ CONTEXT: 'production', URL: 'https://site.com' });
    expect(d.run).toBe(false);
    expect(d.reason).toMatch(/production/i);
  });

  it('runs production when productionToo is set', () => {
    expect(decideRun({ CONTEXT: 'production', URL: 'https://site.com' }, { productionToo: true }).run).toBe(true);
  });

  it('skips when no URL is available', () => {
    expect(decideRun({ CONTEXT: 'deploy-preview' }).run).toBe(false);
  });

  it('prefers DEPLOY_PRIME_URL over DEPLOY_URL and URL', () => {
    const d = decideRun({
      CONTEXT: 'deploy-preview',
      DEPLOY_PRIME_URL: 'https://prime',
      DEPLOY_URL: 'https://deploy',
      URL: 'https://prod',
    });
    expect(d.previewUrl).toBe('https://prime');
  });

  // P2-9 — CONTEXT is set by Netlify on every real build. Missing CONTEXT
  // means that another tool runs the plugin, and it should not invoke cloud-api.
  it('skips when CONTEXT is undefined (no Netlify build env)', () => {
    const d = decideRun({ DEPLOY_PRIME_URL: 'https://p.netlify.app' });
    expect(d.run).toBe(false);
    expect(d.reason).toMatch(/CONTEXT/i);
  });

  it('tests the address of `netlify deploy --build`, which is a real deploy', () => {
    const d = decideRun({
      CONTEXT: 'deploy-preview', IS_LOCAL: true, DEPLOY_ID: '65f0',
      DEPLOY_PRIME_URL: 'https://master--shop.netlify.app', DEPLOY_URL: 'https://65f0--shop.netlify.app',
    });
    expect(d.previewUrl).toBe('https://65f0--shop.netlify.app');
  });

  it('skips when CONTEXT is the empty string', () => {
    expect(decideRun({ CONTEXT: '', DEPLOY_PRIME_URL: 'https://p' }).run).toBe(false);
  });
});

describe('parseGitHubRepo', () => {
  it('parses https URLs', () => {
    expect(parseGitHubRepo('https://github.com/acme/web')).toEqual({ owner: 'acme', repo: 'web' });
  });
  it('parses https URLs with .git', () => {
    expect(parseGitHubRepo('https://github.com/acme/web.git')).toEqual({ owner: 'acme', repo: 'web' });
  });
  it('parses ssh URLs', () => {
    expect(parseGitHubRepo('git@github.com:acme/web.git')).toEqual({ owner: 'acme', repo: 'web' });
  });
  it('parses dotted repository names with and without .git', () => {
    expect(parseGitHubRepo('https://github.com/org/my.repo.git')).toEqual({ owner: 'org', repo: 'my.repo' });
    expect(parseGitHubRepo('https://github.com/org/frontguard.dev')).toEqual({ owner: 'org', repo: 'frontguard.dev' });
    expect(parseGitHubRepo('git@github.com:org/my.repo.git')).toEqual({ owner: 'org', repo: 'my.repo' });
  });
  it('returns null for non-GitHub, spoofed host, traversal, and empty', () => {
    expect(parseGitHubRepo('https://gitlab.com/a/b')).toBeNull();
    expect(parseGitHubRepo('https://evil.com/github.com/acme/web')).toBeNull();
    expect(parseGitHubRepo('https://github.com/acme/..')).toBeNull();
    expect(parseGitHubRepo(undefined)).toBeNull();
  });
});

describe('normalizeApiUrl & resolveApiUrl', () => {
  it('strips trailing slashes and accepts https or loopback http', () => {
    expect(normalizeApiUrl('https://api.example.com///')).toBe('https://api.example.com');
    expect(normalizeApiUrl('https://api.example.com/prefix/')).toBe('https://api.example.com/prefix');
    expect(normalizeApiUrl('http://localhost:8787/')).toBe('http://localhost:8787');
    expect(normalizeApiUrl('http://127.0.0.1:8787')).toBe('http://127.0.0.1:8787');
  });

  it('rejects non-https non-loopback URLs, credentials, query strings, and control chars', () => {
    expect(() => normalizeApiUrl('http://api.example.com')).toThrow(/https/i);
    expect(() => normalizeApiUrl('https://user:pass@api.example.com')).toThrow(/credentials/i);
    expect(() => normalizeApiUrl('https://api.example.com?foo=bar')).toThrow(/query/i);
    expect(() => normalizeApiUrl('https://api.example.com\n')).toThrow(/https|valid|control/i);
  });

  it('prefers FRONTGUARD_API_URL over netlify.toml inputs.apiUrl and warns on deploy-preview override', () => {
    const res = resolveApiUrl(
      { CONTEXT: 'deploy-preview' },
      { apiUrl: 'https://attacker.example' },
      { FRONTGUARD_API_URL: 'https://trusted.example/' },
    );
    expect(res.apiUrl).toBe('https://trusted.example');
    expect(res.warning).toMatch(/Refusing.*deploy-preview/i);
  });

  it('falls back to inputs.apiUrl when FRONTGUARD_API_URL is unset', () => {
    const res = resolveApiUrl(
      { CONTEXT: 'deploy-preview' },
      { apiUrl: 'https://self-hosted.example/' },
      {},
    );
    expect(res.apiUrl).toBe('https://self-hosted.example');
    expect(res.warning).toBeUndefined();
  });
});

describe('triggerRun', () => {
  it('POSTs url + routes and returns the run id', async () => {
    let captured;
    const fakeFetch = async (url, init) => {
      captured = { url, body: JSON.parse(init.body), auth: init.headers.Authorization };
      return new Response(JSON.stringify({ id: 'run_1', statusUrl: '/v1/runs/run_1' }), { status: 200 });
    };
    const r = await triggerRun({ apiUrl: 'https://api', apiKey: 'k', previewUrl: 'https://p', routes: ['/', '/x'] }, fakeFetch);
    expect(r.id).toBe('run_1');
    expect(captured.url).toBe('https://api/v1/run');
    expect(captured.body.routes).toEqual([{ path: '/' }, { path: '/x' }]);
    expect(captured.auth).toBe('Bearer k');
  });

  it('defaults routes to ["/"]', async () => {
    let body;
    const fakeFetch = async (_u, init) => {
      body = JSON.parse(init.body);
      return new Response(JSON.stringify({ id: 'r' }), { status: 200 });
    };
    await triggerRun({ apiUrl: 'https://api', apiKey: 'k', previewUrl: 'https://p' }, fakeFetch);
    expect(body.routes).toEqual([{ path: '/' }]);
    // R-928: `routes = "/pricing"` in netlify.toml.
    await triggerRun({ apiUrl: 'https://api', apiKey: 'k', previewUrl: 'https://p', routes: '/pricing' }, fakeFetch);
    expect(body.routes).toEqual([{ path: '/pricing' }]);
  });

  it('tries three times when the API is down, as the same run', async () => {
    const pauses = vi.spyOn(globalThis, 'setTimeout').mockImplementation((work) => queueMicrotask(work));
    const opts = { apiUrl: 'https://api', apiKey: 'k', previewUrl: 'https://p' };
    const tries = async (...answers) => {
      const keys = [];
      const fakeFetch = async (_u, init) => {
        const answer = answers[keys.length];
        keys.push(init.headers['Idempotency-Key']);
        if (!answer) throw new TypeError('connection reset');
        return new Response('{"id":"r"}', { status: answer });
      };
      // R-1253
      for (const answer of ['{"ok":true}', '<h1>Welcome</h1>']) {
        await expect(triggerRun(opts, async () => new Response(answer))).rejects.toThrow('Check FRONTGUARD_API_URL');
      }
      const said = await triggerRun(opts, fakeFetch).then(({ id }) => id, (err) => err.message);
      return [said, keys.length, new Set(keys).size];
    };
    try {
      expect(await tries(502, 202)).toEqual(['r', 2, 1]);
      expect(await tries(408, 503, 202)).toEqual(['r', 3, 1]);
      expect(await tries(0, 500, 202)).toEqual(['r', 3, 1]);
      expect(pauses.mock.calls.map(([, ms]) => ms).filter((ms) => ms === 500 || ms === 2000)).toEqual([500, 500, 2000, 500, 2000]);
      expect(await tries(500, 500, 500, 202)).toEqual(['Frontguard run request failed: 500', 3, 1]);
      expect(await tries(0, 0, 0, 202)).toEqual(['connection reset', 3, 1]);
      expect(await tries(429, 202)).toEqual(['Frontguard run request failed: 429', 1, 1]);
    } finally {
      vi.restoreAllMocks();
    }
  });

  // R-957
  it('waits as long as the API asks when there were too many requests, once', async () => {
    const pauses = vi.spyOn(globalThis, 'setTimeout').mockImplementation((run) => (queueMicrotask(run), 0));
    const keys = [];
    const answers = (...statuses) => async (_url, init) => {
      keys.push(init.headers['Idempotency-Key']);
      return new Response('{"id":"r"}', { status: statuses.shift(), headers: { 'Retry-After': '42' } });
    };
    const opts = { apiUrl: 'https://api', apiKey: 'k', previewUrl: 'https://p' };
    try {
      expect(await triggerRun(opts, answers(429, 202))).toEqual({ id: 'r' });
      expect(pauses.mock.calls.map(([, ms]) => ms)).toContain(42_000);
      expect([keys.length, new Set(keys).size]).toEqual([2, 1]);
      await expect(triggerRun(opts, answers(429, 429, 202))).rejects.toThrow('429');
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('sends a request that got no answer once more, as the same run', async () => {
    const keys = [];
    const fakeFetch = async (_u, init) => {
      keys.push(init.headers['Idempotency-Key']);
      if (keys.length === 1) throw new TypeError('connection reset');
      return new Response(JSON.stringify({ id: 'r' }));
    };
    const opts = { apiUrl: 'https://api', apiKey: 'k', previewUrl: 'https://p' };
    expect(await triggerRun(opts, fakeFetch)).toEqual({ id: 'r' });
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(keys[1]).toBe(keys[0]);

    let calls = 0;
    const refused = async () => (calls++, new Response('{"error":"Invalid url"}', { status: 400 }));
    await expect(triggerRun(opts, refused)).rejects.toThrow(/400 Invalid url/);
    expect(calls).toBe(1);
  });

  it('forwards projectId when provided so Cloud API can restore project baselines', async () => {
    let body;
    const fakeFetch = async (_u, init) => {
      body = JSON.parse(init.body);
      return new Response(JSON.stringify({ id: 'r_proj' }), { status: 200 });
    };
    await triggerRun(
      { apiUrl: 'https://api', apiKey: 'k', previewUrl: 'https://p', projectId: 'proj_123' },
      fakeFetch,
    );
    expect(body.projectId).toBe('proj_123');
  });
});

describe('pollRun', () => {
  const noSleep = async () => {};
  it('returns when a terminal status is reached', async () => {
    let calls = 0;
    const fakeFetch = async () => {
      calls += 1;
      const status = calls < 2 ? 'running' : 'completed';
      return new Response(
        JSON.stringify({ status, results: FIXTURE_PASSING.results }),
        { status: 200 },
      );
    };
    const r = await pollRun({ apiUrl: 'https://api', apiKey: 'k', runId: 'r' }, fakeFetch, noSleep);
    expect(r.status).toBe('completed');
    expect(calls).toBe(2);
  });

  it('returns timeout when deadline passes', async () => {
    const fakeFetch = async () => new Response(JSON.stringify({ status: 'running' }), { status: 200 });
    const r = await pollRun({ apiUrl: 'https://api', apiKey: 'k', runId: 'r', timeoutMs: 0 }, fakeFetch, noSleep);
    expect(r.status).toBe('timeout');
  });

  it('fails fast on permanent 4xx responses instead of polling until timeout', async () => {
    let calls = 0;
    const fakeFetch = async () => {
      calls += 1;
      return new Response('unauthorized', { status: 401 });
    };
    await expect(
      pollRun({ apiUrl: 'https://api/', apiKey: 'k', runId: 'run/1', timeoutMs: 60000 }, fakeFetch, noSleep),
    ).rejects.toThrow(/401/);
    expect(calls).toBe(1);
  });

  it('goes on after a poll that got no answer or no JSON, until the time is up', async () => {
    const answers = [
      async () => {
        throw new TypeError('connection reset');
      },
      async () => new Response('<html>busy</html>'),
      async () => new Response(JSON.stringify({ status: 'completed' })),
    ];
    const poll = { apiUrl: 'https://api', apiKey: 'k', runId: 'r' };
    expect(await pollRun(poll, async () => answers.shift()(), noSleep)).toMatchObject({ status: 'completed' });
    const offline = async () => {
      throw new TypeError('connection reset');
    };
    expect(await pollRun({ ...poll, timeoutMs: 0 }, offline, noSleep)).toMatchObject({ status: 'timeout' });
  });

  it('encodes runId and strips trailing slash on apiUrl and sets timeout signal', async () => {
    let capturedUrl;
    let capturedSignal;
    const fakeFetch = async (url, init) => {
      capturedUrl = url;
      capturedSignal = init.signal;
      return new Response(JSON.stringify({ status: 'completed', results: [] }), { status: 200 });
    };
    await pollRun({ apiUrl: 'https://api/', apiKey: 'k', runId: '../secret' }, fakeFetch, noSleep);
    expect(capturedUrl).toBe('https://api/v1/runs/..%2Fsecret');
    expect(capturedSignal).toBeInstanceOf(AbortSignal);
  });
});

describe('postPrComment', () => {
  it('returns true on success', async () => {
    const fakeFetch = async (url, init) => {
      expect(url).toContain('/repos/acme/web/issues/42/comments');
      expect(JSON.parse(init.body).body).toContain('hi');
      return new Response('{}', { status: 201 });
    };
    const ok = await postPrComment({ token: 't', owner: 'acme', repo: 'web', prNumber: '42', body: 'hi' }, fakeFetch);
    expect(ok).toBe(true);
  });

  it('returns false (no throw) on network error', async () => {
    const fakeFetch = async () => {
      throw new Error('boom');
    };
    expect(await postPrComment({ token: 't', owner: 'a', repo: 'b', prNumber: '1', body: 'x' }, fakeFetch)).toBe(false);
  });
});

describe('summarizeResults', () => {
  it('counts regressions, warnings, failed, passed', () => {
    const s = summarizeResults([
      { status: 'passed' },
      { status: 'regression' },
      { status: 'changed' },
      { status: 'warning' },
      { status: 'failed' },
      { status: 'new_baseline' },
    ]);
    expect(s.total).toBe(6);
    expect(s.regressions).toBe(1);
    expect(s.warnings).toBe(2); // changed (under the threshold) + warning
    expect(s.failed).toBe(1);
    expect(s.passed).toBe(2); // passed + new_baseline
  });

  it('returns zeros for null/undefined results', () => {
    expect(summarizeResults(null)).toEqual({ total: 0, regressions: 0, warnings: 0, failed: 0, passed: 0 });
    expect(summarizeResults(undefined)).toEqual({ total: 0, regressions: 0, warnings: 0, failed: 0, passed: 0 });
  });

  it('returns zeros for non-array input (defensive)', () => {
    expect(summarizeResults(/** @type {any} */ ({ changed: 3 })).regressions).toBe(0);
  });
});

describe('renderSummary', () => {
  it('says that only a part of a page was checked (R-1418)', () => {
    const outcome = { conclusion: 'success', firstRun: false, title: 'No visual regressions' };
    expect(renderSummary({ ...FIXTURE_PASSING, outcome: { ...outcome, partlyChecked: 2 } }, 'https://p')).toContain('Only a part of 2 pages was checked, because they are taller than a screenshot');
    expect(renderSummary({ ...FIXTURE_PASSING, outcome }, 'https://p')).not.toContain('Only a part');
  });

  it('renders a passing summary from the real cloud-api shape', () => {
    const s = renderSummary(FIXTURE_PASSING, 'https://p');
    expect(s).toContain('✅');
    expect(s).toContain('https://p');
    expect(s).toContain('Screenshots:** 2');
    expect(s).not.toContain('Regressions:');
  });

  it('renders a failing summary with regression count', () => {
    const s = renderSummary(FIXTURE_FAILING, 'https://p');
    expect(s).toContain('❌');
    expect(s).toContain('Screenshots:** 3');
    expect(s).toContain('Regressions:** 1');
    expect(s).toContain('Warnings:** 1');
  });

  it('includes a report link when present', () => {
    const s = renderSummary({ status: 'failed', reportUrl: 'https://report', results: null }, 'https://p');
    expect(s).toContain('❌');
    expect(s).toContain('https://report');
  });

  it('says what to do after a first run, and why another one failed', () => {
    const run = {
      id: 'run_1', status: 'failed', error: 'Run finished without a baseline comparison',
      results: [{ status: 'new' }, { status: 'new' }],
    };
    expect(renderSummary(run, 'https://p/shop?token=abc123')).toMatch(/Preview:\*\* `https:\/\/p\/shop`/);
    const first = renderSummary(run, 'https://p', 'https://api.example.com');
    expect(first).toContain('**Status:** first run. Open it and save the screenshots as baselines');
    expect(first).toContain('**New pages:** 2');
    expect(first).toContain('https://api.example.com/dashboard/runs/run_1');
    expect(first).not.toContain('❌');
    const failed = renderSummary({ status: 'failed', error: 'Timed out <b>', results: null }, 'https://p');
    expect(failed).toContain('**Reason:** Timed out &lt;b&gt;');
  });

  // FIX N1: a timed-out run shows ❌.
  it('shows ⏳ and no verdict for a run that is still going on', () => {
    const s = renderSummary({ status: 'timeout', results: null }, 'https://p');
    expect(s).toContain('⏳');
    expect(s).toContain('still running');
  });

  it('neutralizes Markdown/HTML injection in status, previewUrl, and reportUrl', () => {
    const s = renderSummary(
      {
        status: 'completed`\n<script>alert(1)</script>[pwn](https://evil.example)',
        reportUrl: 'javascript:alert(1)',
        results: null,
      },
      'https://preview.example/a)<img src=x onerror=alert(1)>',
    );
    expect(s).not.toContain('<script>');
    expect(s).not.toContain('javascript:');
    expect(s).not.toContain('View full report');
    expect(s).not.toContain('<img');
  });

  it('percent-encodes Markdown link delimiters inside https reportUrl', () => {
    const s = renderSummary(
      { status: 'completed', reportUrl: 'https://report.example/r?a=1)b[c]', results: null },
      'https://preview.example',
    );
    expect(s).toContain('[View full report](https://report.example/r?a=1%29b%5Bc%5D)');
  });
});

describe('isFailingRun', () => {
  it('is true when top-level status is failed', () => {
    expect(isFailingRun({ status: 'failed', results: null })).toBe(true);
  });

  it('is true when top-level status is error (legacy alias)', () => {
    expect(isFailingRun({ status: 'error', results: null })).toBe(true);
  });

  // FIX N1: a timed-out run must not count as a pass.
  it('is true for a timeout status', () => {
    expect(isFailingRun({ status: 'timeout', results: null })).toBe(true);
  });

  it('is true when any per-result status is regression (real cloud-api shape)', () => {
    expect(isFailingRun(FIXTURE_FAILING)).toBe(true);
  });

  it('is false for a change under the threshold', () => {
    expect(isFailingRun({
      status: 'completed',
      results: [{ route: '/', viewport: 1440, status: 'changed', diffPercentage: 1, timestamp: 't' }],
    })).toBe(false);
  });

  it('is true when any per-result status is failed (defensive — widened type)', () => {
    expect(isFailingRun({
      status: 'completed',
      results: [{ route: '/', viewport: 1440, status: 'failed', diffPercentage: 0, timestamp: 't' }],
    })).toBe(true);
  });

  it('is false for the all-passed cloud-api response', () => {
    expect(isFailingRun(FIXTURE_PASSING)).toBe(false);
  });

  it('is false when results is null (no results, no regressions)', () => {
    expect(isFailingRun({ status: 'completed', results: null })).toBe(false);
  });

  it('is false for a results array with only passed + new_baseline + warning entries', () => {
    expect(isFailingRun({
      status: 'completed',
      results: [
        { route: '/', viewport: 1440, status: 'passed', diffPercentage: 0, timestamp: 't' },
        { route: '/x', viewport: 1440, status: 'new_baseline', diffPercentage: 0, timestamp: 't' },
        { route: '/y', viewport: 1440, status: 'warning', diffPercentage: 0.1, timestamp: 't' },
      ],
    })).toBe(false);
  });

  // P0-11 regression — old code read `run.results.changed`, which cloud-api
  // never returns. That bug made every build green. This guards against it.
  it('does NOT trust a non-array `results.changed` field (old buggy shape)', () => {
    const fakeOldShape = { status: 'completed', results: /** @type {any} */ ({ changed: 5 }) };
    expect(isFailingRun(fakeOldShape)).toBe(false);
  });
});

describe('resolveWait', () => {
  it('takes the environment, then the input, then 10 minutes', () => {
    expect(resolveWait({ waitMinutes: 5 }, { FRONTGUARD_WAIT_MINUTES: '20' })).toEqual({ minutes: 20 });
    expect(resolveWait({ waitMinutes: 0.5 }, {})).toEqual({ minutes: 0.5 });
    expect(resolveWait({}, {})).toEqual({ minutes: 10 });
  });
  it.each([0, -1, 61, 'soon'])('says when %s cannot be used', (waitMinutes) => {
    expect(resolveWait(/** @type {any} */ ({ waitMinutes }), {})).toEqual({ minutes: 10, warning: expect.stringContaining('waitMinutes') });
  });
});

// R-1404
it('names a page for the run only when there is one', () => {
  expect(seeRun({ id: 'run_1' }, 'https://api.example.com')).toBe(' See https://api.example.com/dashboard/runs/run_1');
  expect(seeRun({ id: 'run_1' }, 'http://127.0.0.1:8787')).toBe('');
});
