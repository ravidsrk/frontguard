import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DiffResult, RunResult } from '../../src/core/types.js';
import { ConsoleReporter } from '../../src/report/console.js';
import { HTMLReporter } from '../../src/report/html.js';
import { JSONReporter } from '../../src/report/json.js';
import { renderComment } from '../../src/report/pr-comment.js';
import { notCheckedNote, verdict } from '../../src/report/verdict.js';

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

it('keeps the marks of light and dark under their sizes for a long page name', async () => {
  const result = run();
  const [first] = result.diffs;
  const path = '/account/settings/notifications';
  result.diffs = [390, 1280].flatMap((viewport) => (['light', 'dark'] as const).map((mode) => ({ ...first!, route: { ...first!.route, path }, viewport, mode })));
  const lines = (await printed(result)).replace(/\u001b\[\d+m/g, '').split('\n');
  const rows = lines.filter((line) => line.includes(`${path} (`));
  expect(rows).toHaveLength(2);
  expect(new Set(rows.map((row) => row.search(/[✓✔]/))).size).toBe(1);
  const header = lines.find((line) => line.includes('390px'))!;
  expect(Math.abs(rows[0]!.search(/[✓✔]/) - header.indexOf('390px') - 2)).toBeLessThanOrEqual(2);
});

describe('a very long address', () => {
  const path = `/blog/${'a-very-long-title-'.repeat(5)}the-end`;
  const wide = { ...process.stdout };
  afterEach(() => Object.assign(process.stdout, { isTTY: wide.isTTY, columns: wide.columns }));

  it.each([[true, 80, 80], [true, 40, 53], [false, undefined, 120]])('keeps the marks in the row (terminal: %s, %s columns)', async (isTTY, columns, limit) => {
    Object.assign(process.stdout, { isTTY, columns });
    const result = run(undefined, 'error');
    const [first] = result.diffs;
    result.summary.errors = 2;
    result.diffs = [375, 1440].map((viewport) => ({ ...first!, viewport, mode: 'dark', error: `No answer at ${viewport}px`, route: { ...first!.route, path } }));
    const lines = (await printed(result)).replace(/\u001b\[\d+m/g, '').split('\n');
    const header = lines.findIndex((line) => /Route .*375px/.test(line));
    for (const line of lines.slice(header, header + 3)) expect(line.trimEnd().length).toBeLessThanOrEqual(limit);
    expect(lines[header + 2]).toMatch(/^ {2}\/blog\S*…\S*end \(dark\) .*✘.*✘/);
    // The list of the errors has all of it.
    expect(lines.slice(header + 3).join('\n')).toContain(path);
  });
});

it('says of several pages that each has the reason, when the reason is about one page', () => {
  const result = run(['/a', '/b', '/c']);
  result.notCheckedReasons = { '/a': 'its baseline was saved on branch x', '/b': 'its baseline was saved on branch x', '/c': 'its baseline was saved on branch y' };
  expect(notCheckedNote(result).split('\n')).toEqual([
    '2 pages not checked, each because its baseline was saved on branch x: /a, /b.',
    '1 page not checked, because its baseline was saved on branch y: /c.',
  ]);
  expect(renderComment(result)).toContain('2 pages not checked, each because its baseline');
});

it('says what a save did to the baselines', async () => {
  const saved = { ...run(undefined, 'new'), baselineUpdate: true, savedBaselines: { saved: 1, replaced: 2, unchanged: 3 } };
  saved.summary = { ...saved.summary, total: 6, newPages: 6 };
  expect(await printed(saved)).toMatch(/1 saved.*2 replaced.*3 unchanged/);
  expect(verdict(saved)).toBe('6 baselines saved, 3 of them unchanged');
});

describe('a run that left pages out', () => {
  it('does not say that everything matches', async () => {
    const result = run(['/', '/shop']);
    expect(verdict(result)).toBe('Nothing failed, 2 pages not checked');
    expect(notCheckedNote(result)).toBe('2 pages not checked, because your changes do not seem to reach them: /, /shop. --all-routes checks every page.');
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
    expect(renderComment(result)).toContain('<summary>1 page not checked');
    const html = new HTMLReporter().generateReport(result);
    expect(html).toContain('<strong>1 page not checked</strong>, because ');
    expect(html).toContain('<li><code>/</code></li>');
  });

  it('names no more than 20 in the terminal', () => {
    expect(notCheckedNote(run(Array.from({ length: 25 }, (_, i) => `/p${i}`)))).toMatch(/\/p19 and 5 more\./);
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

  it('says why, when your changes are not the reason', async () => {
    const result = { ...run(['/shop', '/gone', '/old']), notCheckedReasons: { '/gone': 'the app answered HTTP 404', '/old': 'the app answered HTTP 404' } };
    expect(notCheckedNote(result).split('\n')).toEqual([
      '1 page not checked, because your changes do not seem to reach it: /shop. --all-routes checks every page.',
      '2 pages not checked, because the app answered HTTP 404: /gone, /old.',
    ]);
    expect(renderComment(result)).toContain('<summary>2 pages not checked, because the app answered HTTP 404</summary>');
    const html = new HTMLReporter().generateReport(result);
    expect(html).toContain('<strong>2 pages not checked</strong>, because the app answered HTTP 404.</summary>');
    expect(await printed(result)).toContain('3 pages not checked');
  });

  it('changes nothing for a run of every page', async () => {
    expect(verdict(run())).toBe('Everything matches');
    expect(await printed(run())).toContain('All pages match baselines');
  });
});

it('counts the links that the crawl had no room for', async () => {
  const result = { ...run(['/old', '21 more linked pages']), notCheckedReasons: { '/old': 'the app answered HTTP 404', '21 more linked pages': 'the crawl stops after 100 addresses' } } as RunResult;
  expect(verdict(result)).toBe('Nothing failed, 22 pages not checked');
  expect(notCheckedNote(result)).toContain('21 pages not checked, because the crawl stops after 100 addresses');
  expect(await printed(result)).toContain('22 pages not checked');
});
