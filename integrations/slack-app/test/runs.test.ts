import { buildVisualResultBlocks } from '../src/slack-api.js';
import { describe, it, expect } from 'vitest';
import {
  submitCloudRun,
  pollRunUntilTerminal,
  postSlackResponse,
  buildFollowUpResponse,
  summarizeRun,
  deliverRunResult,
  isAllowedRunUrl,
  assertSafeRunUrl,
  type CloudRunStatus,
} from '../src/runs.js';

interface Recorded {
  url: string;
  method?: string;
  headers: Record<string, string>;
  body?: string;
}

function recordingFetch(plan: Array<(req: Recorded) => Response | Promise<Response>>): {
  fetch: typeof fetch;
  calls: Recorded[];
} {
  const calls: Recorded[] = [];
  const fn = (async (input: string, init?: RequestInit) => {
    const rec: Recorded = {
      url: typeof input === 'string' ? input : String(input),
      method: init?.method,
      headers: (init?.headers as Record<string, string>) ?? {},
      body: typeof init?.body === 'string' ? init.body : undefined,
    };
    calls.push(rec);
    const handler = plan[calls.length - 1];
    if (!handler) throw new Error(`Unexpected fetch #${calls.length} to ${rec.url}`);
    return handler(rec);
  }) as unknown as typeof fetch;
  return { fetch: fn, calls };
}

describe('isAllowedRunUrl', () => {
  it('accepts https URLs only', () => {
    expect(isAllowedRunUrl('https://example.com')).toBe(true);
    expect(isAllowedRunUrl('http://example.com')).toBe(false);
  });
  it('rejects other schemes, whitespace, and control chars', () => {
    expect(isAllowedRunUrl('javascript:alert(1)')).toBe(false);
    expect(isAllowedRunUrl('file:///etc/passwd')).toBe(false);
    expect(isAllowedRunUrl('not-a-url')).toBe(false);
    expect(isAllowedRunUrl('https://example.com/ <!channel>')).toBe(false);
    expect(isAllowedRunUrl('https://example.com/\tfoo')).toBe(false);
  });
  it('blocks private/loopback/link-local hosts (SSRF)', () => {
    for (const url of [
      'http://169.254.169.254/latest/meta-data/',
      'https://169.254.169.254',
      'http://127.0.0.1',
      'https://10.0.0.5',
      'http://192.168.1.1',
      'https://172.16.0.1',
      'http://localhost:6379',
      'https://metadata.google.internal',
      'https://[::1]',
    ]) {
      expect(isAllowedRunUrl(url)).toBe(false);
    }
  });
});

describe('assertSafeRunUrl', () => {
  it('rejects hostnames that resolve to private addresses', async () => {
    await expect(
      assertSafeRunUrl('https://evil.example', {
        resolveHost: async () => ['10.0.0.1'],
      }),
    ).rejects.toThrow(/private, loopback, or link-local/);
  });

  it('allows hostnames that resolve to public addresses', async () => {
    await expect(
      assertSafeRunUrl('https://example.com', {
        resolveHost: async () => ['93.184.216.34'],
      }),
    ).resolves.toBeUndefined();
  });
});

describe('submitCloudRun', () => {
  it('POSTs /v1/run with the bearer token and url', async () => {
    const { fetch, calls } = recordingFetch([
      () =>
        new Response(JSON.stringify({ id: 'run_1', status: 'queued', statusUrl: '/v1/runs/run_1' }), {
          status: 202,
        }),
    ]);
    const out = await submitCloudRun(
      { apiBaseUrl: 'https://api.frontguard.dev', apiKey: 'fg_x', url: 'https://example.com' },
      fetch,
    );
    expect(out.id).toBe('run_1');
    expect(calls[0].url).toBe('https://api.frontguard.dev/v1/run');
    expect(calls[0].method).toBe('POST');
    expect((calls[0].headers as Record<string, string>).Authorization).toBe('Bearer fg_x');
    expect(JSON.parse(calls[0].body!)).toEqual({ url: 'https://example.com' });
  });

  it('strips a trailing slash on the base URL', async () => {
    const { fetch, calls } = recordingFetch([
      () => new Response(JSON.stringify({ id: 'r' }), { status: 202 }),
    ]);
    await submitCloudRun(
      { apiBaseUrl: 'https://api.frontguard.dev/', apiKey: 'x', url: 'https://example.com' },
      fetch,
    );
    expect(calls[0].url).toBe('https://api.frontguard.dev/v1/run');
  });

  it('throws on a non-2xx response with HTTP status in the message', async () => {
    const { fetch } = recordingFetch([
      () => new Response('bad', { status: 402 }),
    ]);
    await expect(
      submitCloudRun(
        { apiBaseUrl: 'https://api.frontguard.dev', apiKey: 'x', url: 'https://example.com' },
        fetch,
      ),
    ).rejects.toThrow(/HTTP 402/);
  });

  it.each([{ status: 'queued' }, null])('throws when the body has no run id: %j', async (body) => {
    const { fetch } = recordingFetch([
      () => new Response(JSON.stringify(body), { status: 202 }),
    ]);
    await expect(
      submitCloudRun(
        { apiBaseUrl: 'https://api.frontguard.dev', apiKey: 'x', url: 'https://example.com' },
        fetch,
      ),
    ).rejects.toThrow(/no run id/);
  });
});

describe('pollRunUntilTerminal', () => {
  it('returns immediately once the run completes', async () => {
    const { fetch, calls } = recordingFetch([
      () => new Response(JSON.stringify({ id: 'r', status: 'running' }), { status: 200 }),
      () => new Response(JSON.stringify({ id: 'r', status: 'completed' }), { status: 200 }),
    ]);
    let t = 0;
    const out = await pollRunUntilTerminal({
      apiBaseUrl: 'https://api.frontguard.dev',
      apiKey: 'x',
      runId: 'r',
      fetchImpl: fetch,
      sleep: async () => {
        t += 100;
      },
      now: () => t,
      intervalMs: 100,
      maxWaitMs: 10_000,
    });
    expect(out.status).toBe('completed');
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toBe('https://api.frontguard.dev/v1/runs/r');
    expect((calls[0].headers as Record<string, string>).Authorization).toBe('Bearer x');
  });

  it('returns the last seen state when the deadline elapses', async () => {
    const { fetch } = recordingFetch([
      () => new Response(JSON.stringify({ id: 'r', status: 'running' }), { status: 200 }),
      () => new Response(JSON.stringify({ id: 'r', status: 'running' }), { status: 200 }),
      () => new Response(JSON.stringify({ id: 'r', status: 'running' }), { status: 200 }),
    ]);
    let t = 0;
    const out = await pollRunUntilTerminal({
      apiBaseUrl: 'https://api.frontguard.dev',
      apiKey: 'x',
      runId: 'r',
      fetchImpl: fetch,
      sleep: async () => {
        t += 50;
      },
      now: () => t,
      intervalMs: 50,
      maxWaitMs: 120,
    });
    expect(out.status).toBe('running');
  });

  it('skips a failed poll without crashing', async () => {
    const { fetch, calls } = recordingFetch([
      () => new Response('err', { status: 500 }),
      () => new Response(JSON.stringify({ id: 'r', status: 'completed' }), { status: 200 }),
    ]);
    let t = 0;
    const out = await pollRunUntilTerminal({
      apiBaseUrl: 'https://api.frontguard.dev',
      apiKey: 'x',
      runId: 'r',
      fetchImpl: fetch,
      sleep: async () => {
        t += 10;
      },
      now: () => t,
      intervalMs: 10,
      maxWaitMs: 1_000,
    });
    expect(out.status).toBe('completed');
    expect(calls.length).toBeGreaterThanOrEqual(2);
  });

  it('goes on after a poll that got no answer or no JSON', async () => {
    const { fetch } = recordingFetch([
      () => {
        throw new TypeError('connection reset');
      },
      () => new Response('<html>busy</html>'),
      () => new Response(JSON.stringify({ id: 'r', status: 'completed' })),
    ]);
    const poll = { apiBaseUrl: 'https://api.frontguard.dev', apiKey: 'x', runId: 'r', sleep: async () => undefined, now: () => 0 };
    expect((await pollRunUntilTerminal({ ...poll, fetchImpl: fetch })).status).toBe('completed');
  });

  it('caps maxWaitMs to the Workers-safe ceiling (<= 25s) and fails fast on 4xx', async () => {
    let t = 0;
    const alwaysRunning = (async () =>
      new Response(JSON.stringify({ id: 'r', status: 'running' }), { status: 200 })) as unknown as typeof fetch;
    const out = await pollRunUntilTerminal({
      apiBaseUrl: 'https://api.frontguard.dev',
      apiKey: 'x',
      runId: 'r',
      fetchImpl: alwaysRunning,
      sleep: async (ms) => {
        t += ms;
      },
      now: () => t,
      intervalMs: 5_000,
      maxWaitMs: 25 * 60_000,
    });
    expect(out.status).toBe('running');
    expect(t).toBeLessThanOrEqual(25_000);

    let errCalls = 0;
    const errFetch = (async () => {
      errCalls += 1;
      return new Response('unauthorized', { status: 401 });
    }) as unknown as typeof fetch;
    await expect(
      pollRunUntilTerminal({
        apiBaseUrl: 'https://api.frontguard.dev',
        apiKey: 'x',
        runId: 'r',
        fetchImpl: errFetch,
        sleep: async () => undefined,
        now: () => 0,
        maxWaitMs: 10_000,
      }),
    ).rejects.toThrow(/HTTP 401/);
    expect(errCalls).toBe(1);
  });
});

describe('summarizeRun + buildFollowUpResponse', () => {
  // Real cloud-api wire shape: each result carries a `status` string
  // (`passed | regression | changed | warning | new_baseline | failed`), NOT a
  // boolean flag. Mirrors integrations/netlify/test/core.test.js FIXTURE_FAILING
  // and the canonical RunResult in packages/cloud-api/src/types.ts:30.
  const completed: CloudRunStatus = {
    id: 'r',
    status: 'completed',
    url: 'https://example.com',
    reportUrl: 'https://frontguard.dev/r/r',
    results: [
      { route: '/', viewport: 1440, status: 'passed', diffPercentage: 0, timestamp: 't' },
      { route: '/pricing', viewport: 1440, status: 'regression', diffPercentage: 3.4, timestamp: 't' },
      { route: '/about', viewport: 1440, status: 'changed', diffPercentage: 1.1, timestamp: 't' },
      { route: '/blog', viewport: 1440, status: 'warning', diffPercentage: 0.2, timestamp: 't' },
    ],
  };

  it('counts regressions and warnings from per-result status', () => {
    expect(summarizeRun(completed, 'https://asked.for/page')).toEqual({
      url: 'https://asked.for/page',
      title: '1 visual regression',
      total: 4,
      regressions: 1,
      warnings: 2, // changed (under the threshold) + warning
      reportUrl: 'https://frontguard.dev/r/r',
    });
  });

  it('builds an in-channel response for a completed run', () => {
    const body = buildFollowUpResponse(completed, 'https://fallback');
    expect(body.response_type).toBe('in_channel');
    expect(body.text).toContain('1 visual regression');
    expect(body.replace_original).toBe(false);
    expect(Array.isArray(body.blocks)).toBe(true);
  });

  // Regression test for [int-1]: the Slack app previously typed `results` as
  // `Array<{ regression?: boolean; warning?: boolean }>` and counted those
  // booleans, which never exist on the wire. The real cloud-api emits per-result
  // `status` strings, so every completed run reported "No visual regressions"
  // regardless of outcome. This fixture mirrors the dossier's Evidence repro:
  // a run with `status: 'regression'`/`'changed'` alongside `'passed'`.
  it('[int-1] reports a regression when results carry status regression', () => {
    const run: CloudRunStatus = {
      id: 'r',
      status: 'completed',
      url: 'https://example.com',
      results: [
        { route: '/', viewport: 1440, status: 'passed', diffPercentage: 0, timestamp: 't' },
        { route: '/pricing', viewport: 1440, status: 'regression', diffPercentage: 4.2, timestamp: 't' },
        { route: '/about', viewport: 1440, status: 'changed', diffPercentage: 1.0, timestamp: 't' },
      ],
    };
    const summary = summarizeRun(run, 'https://fallback');
    expect(summary.regressions).toBe(1);
    expect(summary.warnings).toBe(1); // changed: a diff under the threshold
    const body = buildFollowUpResponse(run, 'https://fallback');
    expect(body.text).toContain('visual regression');
    expect(body.text).not.toContain('No visual regressions');
  });

  it.each(['failed', 'error'])('never calls a run clean when a page has status %s', (status) => {
    const run: CloudRunStatus = {
      id: 'r',
      status: 'completed',
      url: 'https://example.com',
      results: [{ route: '/', viewport: 1440, status, diffPercentage: 0, timestamp: 't' }],
    };
    expect(summarizeRun(run, 'https://fallback')).toMatchObject({ regressions: 0, errors: 1 });
    const { text, blocks } = buildFollowUpResponse(run, 'https://fallback');
    expect(text).toContain('1 screenshot could not be compared');
    expect(JSON.stringify(blocks)).toContain('Not compared');
  });

  it('says that only a part of a page was checked (R-1418)', () => {
    const run = { id: 'r', status: 'completed', results: [{ route: '/', viewport: 1440, status: 'pass', truncatedHeight: 7278 }] } as unknown as Parameters<typeof summarizeRun>[0];
    expect(JSON.stringify(buildVisualResultBlocks(summarizeRun(run, 'https://p')))).toContain('Only a part of 1 page was checked');
    expect(JSON.stringify(buildVisualResultBlocks(summarizeRun({ ...run, results: [] }, 'https://p')))).not.toContain('Only a part');
  });

  it('[int-1] reports a clean run only for passed/new_baseline statuses', () => {
    const run: CloudRunStatus = {
      id: 'r',
      status: 'completed',
      url: 'https://example.com',
      results: [
        { route: '/', viewport: 1440, status: 'passed', diffPercentage: 0, timestamp: 't' },
        { route: '/x', viewport: 1440, status: 'new_baseline', diffPercentage: 0, timestamp: 't' },
      ],
    };
    const summary = summarizeRun(run, 'https://fallback');
    expect(summary.regressions).toBe(0);
    expect(summary.warnings).toBe(0);
    expect(buildFollowUpResponse(run, 'https://fallback').text).toContain('No visual regressions');
  });

  it('leads from a first run to its baselines instead of calling it a failure', () => {
    const { text, blocks } = buildFollowUpResponse(
      {
        id: 'r1', status: 'failed', url: 'https://example.com', error: 'Run finished without a baseline comparison',
        results: [{ route: '/', status: 'new' }, { route: '/x', status: 'new' }],
      },
      'https://example.com', 'https://api.example.com',
    );
    expect(text).toContain('First run');
    expect(text).toContain('https://api.example.com/dashboard/runs/r1');
    expect(text).not.toContain('failed');
    expect(JSON.stringify(blocks)).toContain('*New pages:*\\n2');
    expect(JSON.stringify(blocks)).toContain('save the screenshots as baselines');
  });

  it('names a page that did not load, and why, instead of calling it a first run', () => {
    const { text, blocks } = buildFollowUpResponse(
      {
        id: 'r1', status: 'failed', url: 'https://example.com', error: 'Run finished without a baseline comparison',
        results: [{ route: '/', status: 'error', error: 'page.goto: <Timeout>\nCall log: x' }, { route: '/x', status: 'new' }],
      },
      'https://example.com', 'https://api.example.com',
    );
    expect(text).toContain('1 screenshot could not be compared');
    expect(JSON.stringify(blocks)).toContain('• /: page.goto: &lt;Timeout&gt;"');
    expect(JSON.stringify(blocks)).not.toContain('save the screenshots as baselines');
  });

  it('says what the Cloud API says, about the page that was asked for', () => {
    const { text } = buildFollowUpResponse(
      {
        id: 'r1', status: 'failed', url: 'https://example.com', error: 'a new kind of error', results: [{ route: '/pricing', status: 'new' }],
        outcome: { conclusion: 'neutral', firstRun: true, title: 'First run of this page', summary: '', total: 1, regressions: 0, warnings: 0, errors: 0 },
      },
      'https://example.com/pricing', 'https://api.example.com',
    );
    expect(text).toContain('First run of this page on https://example.com/pricing');
  });

  it('keeps every text below the limits of Slack, however long the addresses are', () => {
    const { blocks } = buildFollowUpResponse(
      {
        id: 'r1', status: 'completed',
        results: Array.from({ length: 9 }, (_, i) => ({ route: `/p?${i}=${'&'.repeat(900)}`, status: 'error', error: '<'.repeat(900) })),
      },
      `https://example.com/${'a'.repeat(3000)}`, 'https://api.example.com',
    );
    for (const { text, fields = [] } of blocks as Array<{ text?: { text: string }; fields?: Array<{ text: string }> }>) {
      expect(text?.text.length ?? 0).toBeLessThanOrEqual(3000);
      for (const field of fields) expect(field.text.length).toBeLessThanOrEqual(2000);
    }
  });

  it('builds a failure message for a failed run', () => {
    const body = buildFollowUpResponse(
      { id: 'r', status: 'failed', error: 'sandbox crashed' },
      'https://example.com',
    );
    expect(body.text).toContain('failed');
    expect(body.text).toContain('sandbox crashed');
  });

  it('says that nothing was compared, whose problem that is and how to try again when a run failed as a whole', () => {
    const counts = { total: 0, regressions: 0, warnings: 0, errors: 0 };
    for (const conclusion of ['neutral', 'failure'] as const) {
      const outcome = { conclusion, firstRun: false, title: 'Nothing was compared, because the run failed', summary: '', ...counts };
      const body = buildFollowUpResponse({ id: 'r', status: 'failed', error: 'no <sandbox>.', outcome }, 'https://example.com', 'https://api.example.com');
      const text = 'The problem is with the Frontguard service or the site, not with how the pages look. Send the command again to retry.';
      expect(body.text).toBe(`Frontguard compared nothing on https://example.com, because the run failed: no &lt;sandbox&gt;. ${text}`);
      expect(JSON.stringify(body.blocks)).toContain(`no &lt;sandbox&gt;.\\n${text}`);
      expect(JSON.stringify(body.blocks)).not.toContain('No visual regressions');
    }
  });

  it('escapes <!channel>, <!here>, <!everyone>, and mrkdwn chars in follow-up messages', () => {
    const body = buildFollowUpResponse(
      {
        id: 'r',
        status: 'failed',
        error: '<!channel> <!here> <!everyone> *bold* _it_ ~strike~ `code` & <https://evil|click>',
      },
      'https://example.com/<!channel>',
    );
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain('<!channel>');
    expect(serialized).not.toContain('<!here>');
    expect(serialized).not.toContain('<!everyone>');
    expect(serialized).not.toContain('<https://evil|click>');
  });

  it('reports an honest in-progress ephemeral response when a run has not finished yet', () => {
    const body = buildFollowUpResponse({ id: 'r_slow', status: 'running' }, 'https://example.com');
    expect(body.response_type).toBe('ephemeral');
    expect(body.text).toContain('still running');
    expect(body.text).not.toContain('No visual regressions');
  });
});

describe('postSlackResponse', () => {
  it('POSTs JSON to the response_url', async () => {
    const { fetch, calls } = recordingFetch([() => new Response('ok', { status: 200 })]);
    const out = await postSlackResponse(
      'https://hooks.slack.com/x',
      { response_type: 'in_channel', text: 'hello' },
      fetch,
    );
    expect(out.ok).toBe(true);
    expect(calls[0].url).toBe('https://hooks.slack.com/x');
    expect(JSON.parse(calls[0].body!)).toMatchObject({ response_type: 'in_channel', text: 'hello' });
  });

  it('rejects non-slack.com and non-https response_urls without issuing fetch', async () => {
    let called = false;
    const fakeFetch = (async () => {
      called = true;
      return new Response('ok', { status: 200 });
    }) as unknown as typeof fetch;

    for (const bad of [
      'https://evil.example/hook',
      'http://hooks.slack.com/x',
      'https://slack.com.evil.example/x',
      'https://user:pass@hooks.slack.com/x',
      'https://169.254.169.254/latest',
    ]) {
      const out = await postSlackResponse(bad, { response_type: 'ephemeral', text: 'hi' }, fakeFetch);
      expect(out.ok, bad).toBe(false);
    }
    expect(called).toBe(false);
  });

  it('returns ok:false on a non-2xx (no throw)', async () => {
    const { fetch } = recordingFetch([() => new Response('nope', { status: 500 })]);
    const out = await postSlackResponse(
      'https://hooks.slack.com/x',
      { response_type: 'ephemeral', text: 'hi' },
      fetch,
    );
    expect(out.ok).toBe(false);
    expect(out.error).toContain('500');
  });

  it('catches network errors', async () => {
    const fakeFetch = (async () => {
      throw new Error('boom');
    }) as unknown as typeof fetch;
    const out = await postSlackResponse(
      'https://hooks.slack.com/x',
      { response_type: 'ephemeral', text: 'hi' },
      fakeFetch,
    );
    expect(out.ok).toBe(false);
    expect(out.error).toBe('boom');
  });
});

describe('deliverRunResult', () => {
  it('polls then posts the follow-up to the response_url', async () => {
    const { fetch, calls } = recordingFetch([
      () =>
        new Response(JSON.stringify({ id: 'r', status: 'completed', results: [] }), { status: 200 }),
      () => new Response('ok', { status: 200 }),
    ]);
    await deliverRunResult({
      apiBaseUrl: 'https://api.frontguard.dev',
      apiKey: 'x',
      runId: 'r',
      url: 'https://example.com',
      responseUrl: 'https://hooks.slack.com/y',
      fetchImpl: fetch,
      sleep: async () => undefined,
      now: () => 0,
      intervalMs: 1,
      maxWaitMs: 100,
    });
    expect(calls[0].url).toContain('/v1/runs/r');
    expect(calls[1].url).toBe('https://hooks.slack.com/y');
    const body = JSON.parse(calls[1].body!);
    expect(body.text).toContain('No visual regressions');
  });

  it.each([
    ['a refusal, which is final', () => new Response('no', { status: 403 }), ['errored', 'HTTP 403']],
    ['no answer, with the link to a run that goes on without us', () => Promise.reject(new Error('upstream down')), ['/dashboard/runs/r']],
  ])('reports %s back through the response_url', async (_what, poll, texts) => {
    const fakeFetch = (async (url: string) => {
      if (url.includes('/v1/runs/')) return poll();
      return new Response('ok', { status: 200 });
    }) as unknown as typeof fetch;
    let t = 0;

    const captured: Array<{ url: string; body?: string }> = [];
    const wrapped = (async (url: string, init?: RequestInit) => {
      captured.push({ url, body: init?.body as string });
      return fakeFetch(url, init);
    }) as unknown as typeof fetch;

    await deliverRunResult({
      apiBaseUrl: 'https://api.frontguard.dev',
      apiKey: 'x',
      runId: 'r',
      url: 'https://example.com',
      responseUrl: 'https://hooks.slack.com/y',
      fetchImpl: wrapped,
      sleep: async (ms) => void (t += ms),
      now: () => t,
      intervalMs: 1,
      maxWaitMs: 5,
    });

    const slackCall = captured.find((c) => c.url === 'https://hooks.slack.com/y');
    expect(slackCall).toBeTruthy();
    for (const text of texts) expect(slackCall!.body).toContain(text);
  });
});
