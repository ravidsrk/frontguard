import { afterEach, describe, it, expect, vi } from 'vitest';
import { articles } from '../../../../apps/web/src/lib/docs-content.js';
import { GitHubPRReporter } from '../../src/report/github-pr.js';
import { renderComment } from '../../src/report/pr-comment.js';
import { logger } from '../../src/utils/logger.js';
import type { FrontguardConfig, RunResult } from '../../src/core/types.js';

const result: RunResult = {
  summary: { total: 1, passed: 1, regressions: 0, warnings: 0, newPages: 0, errors: 0 },
  diffs: [{ route: { path: '/home' }, viewport: 1440, browser: 'chromium', status: 'pass', diffPercentage: 0 }],
  timing: { discovery: 100, render: 500, compare: 200, ai: 0, total: 800 },
  config: { version: 1, baseUrl: 'http://localhost:3000', outputDir: '/tmp/frontguard-test-report' } as FrontguardConfig,
};

describe('GitHubPRReporter', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('writes the comment that pr-comment.test.ts describes', () => {
    expect(new GitHubPRReporter().generateComment(result)).toBe(renderComment(result));
  });

  it('keeps the comments of two jobs on one pull request apart', async () => {
    vi.stubEnv('GITHUB_TOKEN', 'token');
    vi.stubEnv('FRONTGUARD_COMMENT_KEY', 'Shop / macOS');
    const user = { login: 'github-actions[bot]', type: 'Bot' };
    const comments = [
      { id: 1, body: renderComment(result), user },
      { id: 2, body: renderComment(result, 'docs'), user },
      { id: 3, body: renderComment(result, 'Shop / macOS'), user },
    ];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) =>
      new Response(init?.method ? '' : JSON.stringify(comments), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const post = async () => {
      const reporter = new GitHubPRReporter({ owner: 'test', repo: 'repo', prNumber: 1 });
      await reporter.postComment(reporter.generateComment(result));
      const [url, init] = fetchMock.mock.lastCall!;
      return { url, body: JSON.parse(String(init!.body)).body as string };
    };

    const keyed = await post();
    expect(keyed.url).toMatch(/\/comments\/3$/);
    expect(keyed.body).toContain('### ✅ Frontguard (Shop-macOS): everything matches');

    // Without a key nothing changes.
    vi.stubEnv('FRONTGUARD_COMMENT_KEY', '');
    const plain = await post();
    expect(plain.url).toMatch(/\/comments\/1$/);
    expect(plain.body).toMatch(/^<!-- frontguard-report -->\n\n### ✅ Frontguard: /);
  });

  // R-1074
  it('replaces the comment of an earlier run when a run cannot start, and writes no new one', async () => {
    vi.stubEnv('GITHUB_TOKEN', 'token');
    const user = { login: 'github-actions[bot]', type: 'Bot' };
    let comments = [{ id: 7, body: renderComment(result), user }];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => new Response(init?.method ? '' : JSON.stringify(comments), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const reporter = new GitHubPRReporter({ owner: 'test', repo: 'repo', prNumber: 1 });
    await reporter.onFailure('Invalid Frontguard config:\nviewports: <b>@someone</b> sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789');
    const [url, init] = fetchMock.mock.lastCall!;
    expect([url, init!.method]).toEqual([expect.stringMatching(/\/comments\/7$/), 'PATCH']);
    const { body } = JSON.parse(String(init!.body)) as { body: string };
    expect(body).toMatch(/^<!-- frontguard-report -->\n\n### ❌ Frontguard: the run stopped with an error\n/);
    expect(body).toContain('Invalid Frontguard config:\nviewports: &lt;b&gt;');
    expect(body).not.toContain('abcdefghijklmnop');
    comments = [];
    await reporter.onFailure('Invalid');
    expect(fetchMock.mock.calls.filter(([, options]) => options?.method)).toHaveLength(1);
  });

  it('uses the GitHub Enterprise API URL from the Actions environment', async () => {
    vi.stubEnv('GITHUB_TOKEN', 'token');
    vi.stubEnv('GITHUB_API_URL', 'https://github.example.com/api/v3');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('[]', { status: 200 }))
      .mockResolvedValueOnce(new Response('', { status: 201 }));
    vi.stubGlobal('fetch', fetchMock);
    const reporter = new GitHubPRReporter({ owner: 'test', repo: 'repo', prNumber: 1 });

    await reporter.postComment('report');

    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'https://github.example.com/api/v3/repos/test/repo/issues/1/comments?per_page=100&page=1',
    );
    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      'https://github.example.com/api/v3/repos/test/repo/issues/1/comments',
    );
  });

  /** What the log says when GitHub answers every request like this. */
  async function whenGitHubAnswers(status: number, body: string, statusText = ''): Promise<string> {
    vi.stubEnv('GITHUB_TOKEN', 'token');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status, statusText })));
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(logger, 'error').mockImplementation(() => {});
    await new GitHubPRReporter({ owner: 'test', repo: 'repo', prNumber: 1 }).onComplete(result);
    // The run itself did not fail, so this is a warning, and one is enough.
    expect(error).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledOnce();
    return String(warn.mock.calls[0]![0]);
  }

  it('says that a missing comment is normal for a fork, and never to run its code with write access', async () => {
    const message = await whenGitHubAnswers(403, '{"message":"Resource not accessible by integration"}');
    expect(message.split('\n    ')).toEqual([
      'No comment on the pull request. GitHub answered: Resource not accessible by integration (403).',
      'That is normal for a fork. Otherwise, the workflow needs pull-requests: write. More: https://frontguard.dev/docs/guides/github-actions#pull-requests-from-forks',
      'The result of this run stays the same.',
    ]);

    const guide = articles.find(({ id }) => id === 'guides/github-actions')!.html;
    const section = guide.split('<h2 id="pull-requests-from-forks">')[1]!.split('<h2')[0]!.replace(/<[^>]+>/g, '');
    expect(section).toContain('Do not use pull_request_target');
  });

  it.each([
    ['too many requests', 403, '{"message":"You have exceeded a secondary rate limit"}', '', 'You have exceeded a secondary rate limit (403).'],
    ['a proxy that answers with a web page', 502, '<html><h1>Oops</h1></html>', 'Bad Gateway', 'Bad Gateway (502).'],
  ])('gives the reason for %s, without a word about forks', async (_name, status, body, statusText, reason) => {
    const message = await whenGitHubAnswers(status, body, statusText);
    expect(message.split('\n    ')).toEqual([
      `No comment on the pull request. GitHub answered: ${reason}`,
      'The result of this run stays the same.',
    ]);
  });

  it('finds an existing Frontguard comment after the first page', async () => {
    vi.stubEnv('GITHUB_TOKEN', 'token');
    const firstPage = Array.from({ length: 100 }, (_, id) => ({ id, body: 'other' }));
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(firstPage), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            {
              id: 101,
              body: '<!-- frontguard-report -->',
              user: { login: 'github-actions[bot]', type: 'Bot' },
            },
          ]),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response('', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const reporter = new GitHubPRReporter({ owner: 'test', repo: 'repo', prNumber: 1 });

    await reporter.postComment('updated report');

    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      'https://api.github.com/repos/test/repo/issues/1/comments?per_page=100&page=2',
    );
    expect(fetchMock.mock.calls[2]?.[0]).toBe(
      'https://api.github.com/repos/test/repo/issues/comments/101',
    );
    expect(fetchMock.mock.calls[2]?.[1]).toMatchObject({ method: 'PATCH' });
  });

  it('aborts GitHub API requests after the configured timeout', async () => {
    vi.stubEnv('GITHUB_TOKEN', 'token');
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(init.signal?.reason ?? new Error('aborted')),
            { once: true },
          );
        }),
      ),
    );
    const reporter = new GitHubPRReporter({
      owner: 'test',
      repo: 'repo',
      prNumber: 1,
      requestTimeoutMs: 5,
    });

    await expect(reporter.postComment('report')).rejects.toThrow();
  });

  it('can be instantiated without options', () => {
    const reporter = new GitHubPRReporter();
    expect(reporter).toBeDefined();
  });

  it('can be instantiated with explicit options', () => {
    const reporter = new GitHubPRReporter({
      owner: 'myorg',
      repo: 'myrepo',
      prNumber: 42,
    });
    expect(reporter).toBeDefined();
  });
});
