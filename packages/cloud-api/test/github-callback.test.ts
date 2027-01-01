import { describe, it, expect, vi } from 'vitest';
import { completeCheckRun } from '../src/github-callback.js';
import { NO_COMPARISON_ERROR, runVerdict } from '../src/outcome.js';
import type { Run } from '../src/types.js';

function makeRun(over: Partial<Run> = {}): Run {
  return {
    id: 'run-1',
    status: 'completed',
    url: 'https://example.com',
    routes: [{ path: '/' }],
    viewports: [1440],
    browsers: ['chromium'],
    threshold: 0.01,
    ai: null,
    createdAt: 'now',
    results: [],
    reportUrl: null,
    github: { owner: 'acme', repo: 'web', prNumber: 7, commitSha: 'abc123' },
    checkRunId: 42,
    installationId: 99,
    ...over,
  };
}

describe('runVerdict', () => {
  it('reports success when there are no regressions', () => {
    const out = runVerdict(makeRun({ results: [{ route: '/', viewport: 1440, status: 'passed', diffPercentage: 0, timestamp: 'now' }] }));
    expect(out.conclusion).toBe('success');
    expect(out.regressions).toBe(0);
    expect(out.total).toBe(1);
  });

  it('reports failure when a regression is present', () => {
    const out = runVerdict(makeRun({ results: [
      { route: '/', viewport: 1440, status: 'regression', diffPercentage: 12, timestamp: 'now' },
      { route: '/x', viewport: 1440, status: 'passed', diffPercentage: 0, timestamp: 'now' },
    ] }));
    expect(out.conclusion).toBe('failure');
    expect(out.regressions).toBe(1);
    expect(out.total).toBe(2);
  });

  it('blocks when the run itself failed and there is a baseline to compare with', () => {
    expect(runVerdict(makeRun({ status: 'failed', error: 'boom', hasBaseline: true })).conclusion).toBe('failure');
    expect(runVerdict(makeRun({ status: 'failed', error: 'boom' })).conclusion).toBe('neutral');
  });
});

describe('results that were not compared', () => {
  const pass = { route: '/', viewport: 1440, status: 'pass', diffPercentage: 0, timestamp: 'now' };
  const broken = { route: '/x', viewport: 1440, status: 'error', diffPercentage: 0, timestamp: 'now' };

  it('fails the check and says so instead of "no visual regressions"', () => {
    const run = makeRun({ results: [pass, ...Array.from({ length: 9 }, () => broken)] });
    const out = runVerdict(run);
    expect(out).toMatchObject({ conclusion: 'failure', regressions: 0, errors: 9, total: 10 });
    expect(out.summary).toBe('9 of 10 screenshots could not be compared.');
  });

  it('treats a change under the threshold as a warning, like the CLI', () => {
    const out = runVerdict(makeRun({ results: [pass, { ...pass, status: 'changed', diffPercentage: 0.2 }] }));
    expect(out).toMatchObject({ conclusion: 'success', regressions: 0, warnings: 1 });
  });
});

describe('completeCheckRun', () => {
  const env = {
    GITHUB_APP_URL: 'https://gh-app.example.com',
    FRONTGUARD_CALLBACK_SECRET: 'shhh',
    PUBLIC_BASE_URL: 'https://api.frontguard.dev',
  };

  it('says what to do after a first run, instead of that something went wrong', async () => {
    const post = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}'));
    const texts = async (error: string, hasBaseline?: true) => {
      await completeCheckRun(env, makeRun({ status: 'failed', error, hasBaseline }), post as unknown as typeof fetch);
      const { conclusion, title, summary } = JSON.parse(String(post.mock.lastCall![1].body));
      return { conclusion, title, summary };
    };
    expect(await texts(NO_COMPARISON_ERROR)).toEqual({
      conclusion: 'neutral',
      title: 'First run, nothing to compare with yet',
      summary: 'Open the run and save the screenshots as baselines. Later runs are compared with them.',
    });
    for (const hasBaseline of [undefined, true] as const) {
      const { conclusion, title, summary } = await texts('page.goto timed out', hasBaseline);
      expect([conclusion, title]).toEqual([hasBaseline ? 'failure' : 'neutral', 'Nothing was compared, because the run failed']);
      expect(summary).toContain('because the run failed: page.goto timed out.');
      expect(summary).toMatch(/On GitHub, choose \*\*Re-run\*\* on this check\.$/);
    }
  });

  it.each([
    ['a new page', { route: '/pricing', viewport: 1440, status: 'new', diffPercentage: 0, timestamp: 'now' }, '1 of 2 screenshots', 'The other screenshots are new.'],
    ['nothing else', undefined, '1 of 1 screenshot', ''],
  ])('fails and names the page and the reason when a page did not load beside %s', async (_name, other, found, then) => {
    const post = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}'));
    const broken = { route: '/', viewport: 1440, status: 'error', diffPercentage: 0, timestamp: 'now', error: 'page.goto: Timeout `30000ms` exceeded\nCall log: x' };
    const error = other ? NO_COMPARISON_ERROR : broken.error;
    await completeCheckRun(env, makeRun({ status: 'failed', error, results: [broken, ...(other ? [other] : [])] }), post as unknown as typeof fetch);
    const { conclusion, title, summary } = JSON.parse(String(post.mock.lastCall![1].body));
    expect([conclusion, title]).toEqual(['failure', '1 screenshot could not be compared']);
    expect(summary).toContain(`${found} could not be compared.`);
    expect(summary).toContain('- `/` at 1440px: `page.goto: Timeout 30000ms exceeded`');
    expect(summary).not.toContain('Call log');
    expect(summary).toContain(then);
    expect(summary.includes('Open the run')).toBe(Boolean(other));
  });

  it('posts to the completion endpoint with the bearer secret and outcome', async () => {
    let captured: { url: string; init: RequestInit } | null = null;
    const fakeFetch = (async (url: string, init: RequestInit) => {
      captured = { url, init };
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;

    const ok = await completeCheckRun(env, makeRun({ results: [{ route: '/', viewport: 1440, status: 'regression', diffPercentage: 9, timestamp: 'now' }] }), fakeFetch);
    expect(ok).toBe(true);
    expect(captured!.url).toBe('https://gh-app.example.com/runs/42/complete');
    expect((captured!.init.headers as Record<string, string>).authorization).toBe('Bearer shhh');
    const body = JSON.parse(captured!.init.body as string);
    expect(body.conclusion).toBe('failure');
    expect(body.owner).toBe('acme');
    expect(body.commitSha).toBe('abc123');
    expect(body.installationId).toBe(99);
    expect(body.detailsUrl).toMatch(/\/dashboard\/runs\/run-1$/);
  });

  it('no-ops when linkage is incomplete', async () => {
    let called = false;
    const fakeFetch = (async () => { called = true; return new Response('{}'); }) as unknown as typeof fetch;
    // No github linkage.
    expect(await completeCheckRun(env, makeRun({ github: undefined }), fakeFetch)).toBe(false);
    // No commit SHA.
    expect(await completeCheckRun(env, makeRun({ github: { owner: 'a', repo: 'b' } }), fakeFetch)).toBe(false);
    expect(called).toBe(false);
  });

  it('no-ops when callback secret/url are not configured', async () => {
    let called = false;
    const fakeFetch = (async () => { called = true; return new Response('{}'); }) as unknown as typeof fetch;
    expect(await completeCheckRun({}, makeRun(), fakeFetch)).toBe(false);
    expect(called).toBe(false);
  });
});

it('says why a check on GitHub stays open when the address of the App is not set', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const send = vi.fn();
  expect(await completeCheckRun({ FRONTGUARD_CALLBACK_SECRET: 's' } as never, makeRun(), send)).toBe(false);
  expect(send).not.toHaveBeenCalled();
  expect(error.mock.calls.join()).toContain('GITHUB_APP_URL');
  error.mockClear();
  await completeCheckRun({} as never, makeRun({ github: undefined }), send);
  expect(error, 'a run without a check has nothing to say').not.toHaveBeenCalled();
  error.mockRestore();
});
