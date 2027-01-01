/**
 * SEC-7 — cloud report HTML must escape all interpolated result fields.
 */
import { describe, it, expect } from 'vitest';
import { generateReportHtml } from '../src/report-html.js';
import type { Run } from '../src/types.js';

function makeRun(results: Run['results'], threshold = 0.01): Run {
  return {
    id: 'run-sec7',
    status: 'completed',
    url: 'https://example.com',
    routes: [{ path: '/' }],
    viewports: [1440],
    browsers: ['chromium'],
    threshold,
    ai: null,
    createdAt: '2026-01-01T00:00:00Z',
    completedAt: '2026-01-01T00:01:00Z',
    results,
    reportUrl: null,
  };
}

describe('generateReportHtml (SEC-7)', () => {
  it('escapes crafted status and classification containing script/HTML', () => {
    const payload = '<script>alert(1)</script>';
    const html = generateReportHtml(
      makeRun([
        {
          route: '/',
          viewport: 1440,
          status: payload,
          classification: payload,
          diffPercentage: 0,
          timestamp: payload,
        },
      ]),
    );

    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html.match(/&lt;script&gt;alert\(1\)&lt;\/script&gt;/g)?.length).toBe(2);
  });

  it('treats exact percentage equality as within threshold', () => {
    const html = generateReportHtml(
      makeRun([
        {
          route: '/',
          viewport: 1440,
          status: 'changed',
          diffPercentage: 29,
          timestamp: '2026-01-01T00:00:00Z',
        },
      ], 0.29),
    );

    expect(html).toContain('<span class="badge warn">Changed, passes</span>');
    expect(html).toContain('29.00%');
    expect(html).toContain('<h1><span style="display:inline-block">1 changed,</span> <span style="display:inline-block">but not enough to fail</span></h1>');
  });

  const result = (status: string, diffPercentage = 0) => ({ route: '/', viewport: 390, status, diffPercentage, timestamp: '' });
  it('says what was found: regressions under the limit in percent, errors and new pages', () => {
    const html = generateReportHtml(makeRun([result('regression', 3.86), result('error'), result('new'), result('pass')], 0.1));
    expect(/<h1>(.*?)<\/h1>/.exec(html)![1]!.replace(/<[^>]*>/g, '')).toBe('1 of 4 screenshots regressed, 1 not compared, 1 new');
    expect(html).toContain('<title>1 of 4 screenshots regressed, 1 not compared, 1 new ·');
    // What passes with a change is counted beside the regressions, as in the table.
    expect(generateReportHtml(makeRun([result('regression', 3.86), result('changed', 0.4), result('pass')], 0.1))).toContain(
      '<title>1 of 3 screenshots regressed, 1 with a small change that passes ·',
    );
    for (const badge of ['err">Regression', 'err">Not compared', 'new">New', 'ok">Match']) {
      expect(html).toContain(`<span class="badge ${badge}</span>`);
    }
    expect(html.match(/0\.00%/g)).toHaveLength(1); // only the page that matches
    expect(generateReportHtml(makeRun([result('pass')]))).toContain('<h1>Everything looks the same</h1>');
  });

  it('says why a page was not compared', () => {
    const html = generateReportHtml(makeRun([{ ...result('error'), error: 'page.goto: <Timeout>\nCall log: x' }]));
    expect(html).toContain('Not compared</span><br/><span class="mute reason">page.goto: &lt;Timeout&gt;</span>');
    expect(html).not.toContain('Call log');
  });

  it('writes times for people, and leads back to the run', () => {
    const html = generateReportHtml(makeRun([result('pass')]));
    expect(html).toContain('1 Jan 2026, 00:01 UTC');
    expect(html).not.toContain('2026-01-01T');
    expect(html).toContain('href="/dashboard/runs/run-sec7"');
  });
});
