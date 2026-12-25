import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConsoleReporter } from '../../src/report/console.js';
import { GitHubPRReporter } from '../../src/report/github-pr.js';
import { HTMLReporter } from '../../src/report/html.js';
import { JSONReporter } from '../../src/report/json.js';
import type { DiffResult, FrontguardConfig, RunResult } from '../../src/core/types.js';

function config(): FrontguardConfig {
  return {
    version: 1,
    baseUrl: 'http://localhost:3000',
    viewports: [1440],
    browsers: ['chromium'],
    threshold: 0.1,
    ignore: [],
    smartRender: false,
    workers: 1,
    pageTimeout: 30_000,
    maxHeight: 5_000,
    outputDir: '/tmp/frontguard-text-report',
  };
}

function result(status: 'pass' | 'regression', text: 'match' | 'mismatch'): RunResult {
  const diff: DiffResult = {
    route: { path: '/' },
    viewport: 1440,
    browser: 'chromium',
    status,
    diffPercentage: status === 'regression' ? 4 : 0,
    comparisonMethod: 'pixelmatch',
  };
  return {
    summary: {
      total: 1,
      passed: status === 'pass' ? 1 : 0,
      regressions: status === 'regression' ? 1 : 0,
      warnings: 0,
      newPages: 0,
      errors: 0,
    },
    diffs: [diff],
    timing: { discovery: 0, render: 0, compare: 0, ai: 0, total: 0 },
    config: config(),
    textSnapshots: [{
      route: '/',
      viewport: 1440,
      browser: 'chromium',
      kind: 'aria',
      status: text,
      ...(text === 'mismatch' ? { excerpt: 'was Save now Cancel' } : {}),
    }],
  };
}

afterEach(() => vi.unstubAllEnvs());

describe('text snapshot reports', () => {
  it('prints a mismatch beside an unchanged pixel pass', () => {
    vi.stubEnv('CI', '');
    vi.stubEnv('GITHUB_ACTIONS', '');
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    new ConsoleReporter().onComplete(result('pass', 'mismatch'));
    const text = spy.mock.calls.map((call) => String(call[0])).join('\n');
    spy.mockRestore();

    expect(text).toContain('TEXT SNAPSHOTS — not a pixel result');
    expect(text).toContain('Accessibility tree changed: / @ 1440px [chromium]');
    expect(text).toContain('was Save now Cancel');
    expect(text).toContain('does not pass or fail the pixel comparison');
    expect(text).toContain('All pages match baselines');
    expect(text).toContain('To save the texts, run `npx -p @frontguard/cli frontguard update-baselines --confirm-baselines`');
    expect(text).not.toContain('frontguard review');
  });

  it('gives no command that would be refused while the accessibility check fails', () => {
    vi.stubEnv('CI', '');
    vi.stubEnv('GITHUB_ACTIONS', '');
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    new ConsoleReporter().onComplete({ ...result('pass', 'mismatch'), accessibilityFailure: 'Accessibility check failed: 1 violation(s).' });
    const text = spy.mock.calls.map((call) => String(call[0])).join('\n');
    spy.mockRestore();
    expect(text).toContain('Accessibility tree changed');
    expect(text).not.toContain('To save the texts');
  });

  it('says that review saves the text of a page that changed', () => {
    vi.stubEnv('CI', '');
    vi.stubEnv('GITHUB_ACTIONS', '');
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    new ConsoleReporter().onComplete(result('regression', 'mismatch'));
    const text = spy.mock.calls.map((call) => String(call[0])).join('\n');
    spy.mockRestore();
    expect(text).toContain('To save the texts, accept their pages with `npx -p @frontguard/cli frontguard review --confirm-baselines`.');
  });

  it('includes the mismatch in JSON without changing the pixel status', () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    new JSONReporter().onComplete(result('regression', 'mismatch'));
    const parsed = JSON.parse(String(spy.mock.calls[0][0])) as {
      diffs: Array<{ status: string; comparisonMethod: string }>;
      textSnapshots: Array<{ status: string }>;
    };
    spy.mockRestore();

    expect(parsed.diffs[0]?.status).toBe('regression');
    expect(parsed.diffs[0]?.comparisonMethod).toBe('pixelmatch');
    expect(parsed.textSnapshots[0]?.status).toBe('mismatch');
    expect(parsed.textSnapshots[0]).toMatchObject({ excerpt: 'was Save now Cancel' });
  });

  it('adds a GitHub section that does not change the pixel result', () => {
    const comment = new GitHubPRReporter().generateComment(result('pass', 'mismatch'));

    expect(comment).toContain('### ✅ Frontguard: everything matches');
    expect(comment).toContain('<summary>Text snapshots: 1 changed</summary>');
    expect(comment).toContain('They do not change the pixel result.');
    expect(comment).toContain('| Accessibility tree changed | `was Save now Cancel` |');
  });

  it('keeps Markdown in a text excerpt literal', () => {
    const row = result('pass', 'mismatch');
    row.textSnapshots![0]!.excerpt = 'was [Pay](https://example.com) now <b>`x`</b>';
    const comment = new GitHubPRReporter().generateComment(row);

    expect(comment).toContain('``was [Pay](https://example.com) now <b>`x`</b>``');
  });

  it('renders the HTML section separately from the pixel status', () => {
    const html = new HTMLReporter().generateReport(result('regression', 'mismatch'));

    expect(html).toContain('id="text-snapshots"');
    expect(html).toContain('axe-core remains the accessibility check');
    expect(html).toContain('Accessibility tree changed');
    expect(html).toContain('was Save now Cancel');
    expect(html).toContain('Regressions (1)');
  });
});
