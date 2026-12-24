import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DiffResult, RunResult } from '../../src/core/types.js';
import { ConsoleReporter } from '../../src/report/console.js';
import { JSONReporter } from '../../src/report/json.js';
import { renderComment } from '../../src/report/pr-comment.js';
import { verdict, verdictNote } from '../../src/report/verdict.js';

afterEach(() => vi.restoreAllMocks());

const run = (notChecked?: string[], status: DiffResult['status'] = 'pass'): RunResult =>
  ({
    summary: { total: 1, passed: status === 'pass' ? 1 : 0, regressions: status === 'regression' ? 1 : 0, warnings: 0, newPages: 0, errors: 0 },
    diffs: [{ route: { path: '/about', label: 'About', discoveredVia: 'config' }, viewport: 375, browser: 'chromium', status, diffPercentage: status === 'pass' ? 0 : 9 }],
    timing: { total: 1000, discovery: 1, render: 1, compare: 1, ai: 0 },
    timestamp: '2026-01-01T00:00:00.000Z',
    config: { version: 1, baseUrl: 'http://localhost:3000', viewports: [375], browsers: ['chromium'], threshold: 0.1, outputDir: 'frontguard-report' },
    ...(notChecked && { notChecked }),
  }) as unknown as RunResult;

async function printed(result: RunResult): Promise<string> {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  await new ConsoleReporter().onComplete(result);
  return log.mock.calls.flat().join('\n');
}

describe('a run that left pages out', () => {
  it('does not say that everything matches', async () => {
    const result = run(['/', '/shop']);
    expect(verdict(result)).toBe('Nothing failed, 2 pages not checked');
    expect(verdictNote(result)).toContain('2 pages not checked, because your changes do not seem to reach them: /, /shop. --all-routes checks every page.');
    const text = await printed(result);
    expect(text).toContain('2 pages not checked');
    expect(text).toContain('/, /shop');
    expect(text).not.toContain('All pages match');
    const comment = renderComment(result);
    expect(comment).toContain('2 pages not checked');
    expect(comment).toContain('/shop');
    expect(comment).not.toContain('Everything matches');
  });

  it('names them beside a failure too', async () => {
    const result = run(['/'], 'regression');
    expect(await printed(result)).toContain('1 page not checked, because your changes do not seem to reach it: /.');
    expect(verdictNote(result)).toContain('1 page not checked');
  });

  it('names no more than 20', () => {
    expect(verdictNote(run(Array.from({ length: 25 }, (_, i) => `/p${i}`)))).toMatch(/\/p19 and 5 more\./);
  });

  it('has them in the JSON report, and nothing there when every page was checked', async () => {
    const written = async (result: RunResult): Promise<Record<string, unknown>> => {
      let text = '';
      await new JSONReporter((line) => { text = line; }).onComplete(result);
      return JSON.parse(text) as Record<string, unknown>;
    };
    expect((await written(run(['/']))).notChecked).toEqual(['/']);
    expect(await written(run())).not.toHaveProperty('notChecked');
  });

  it('changes nothing for a run of every page', async () => {
    expect(verdict(run())).toBe('Everything matches');
    expect(await printed(run())).toContain('All pages match baselines');
  });
});
