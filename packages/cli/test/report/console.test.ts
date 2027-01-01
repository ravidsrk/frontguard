/**
 * Unit tests for the ConsoleReporter.
 *
 * We spy on console.log / console.error to capture output and verify
 * the reporter emits the correct icons, labels, and counts for every
 * result category.
 */

import chalk from 'chalk';
import { JSONReporter } from '../../src/report/json.js';
import { ConsoleReporter } from '../../src/report/console.js';
import type { DiffResult, FrontguardConfig, RunResult, RunTiming, AIAnalysis } from '../../src/core/types.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeConfig(overrides?: Partial<FrontguardConfig>): FrontguardConfig {
  return {
    version: 1,
    baseUrl: 'http://localhost:3000',
    viewports: [1440],
    browsers: ['chromium'],
    threshold: 0.1,
    ignore: [],
    smartRender: true,
    workers: 4,
    pageTimeout: 30_000,
    maxHeight: 5_000,
    outputDir: '/tmp/fg-test',
    ...overrides,
  };
}

function makeTiming(overrides?: Partial<RunTiming>): RunTiming {
  return { discovery: 100, render: 500, compare: 200, ai: 0, total: 800, ...overrides };
}

function makeDiff(overrides?: Partial<DiffResult>): DiffResult {
  return {
    route: { path: '/home', label: 'Home' },
    viewport: 1440,
    browser: 'chromium',
    status: 'pass',
    diffPercentage: 0,
    ...overrides,
  };
}

function makeRunResult(diffs: DiffResult[], overrides?: Partial<RunResult>): RunResult {
  const passed = diffs.filter((d) => d.status === 'pass').length;
  const regressions = diffs.filter((d) => d.status === 'regression').length;
  const warnings = diffs.filter((d) => d.status === 'changed').length;
  const newPages = diffs.filter((d) => d.status === 'new').length;
  const errors = diffs.filter((d) => d.status === 'error').length;

  return {
    summary: { total: diffs.length, passed, regressions, warnings, newPages, errors },
    diffs,
    timing: makeTiming(),
    config: makeConfig(),
    ...overrides,
  };
}

/** Collect all console.log output (strip ANSI) into a single string. */
function collectOutput(spy: ReturnType<typeof vi.spyOn>): string {
  return spy.mock.calls
    .map((args) => args.map(String).join(' '))
    .join('\n')
    // Strip ANSI escape codes for easier matching
    .replace(/\u001b\[[0-9;]*m/g, '');
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

const system = process.platform;

describe('ConsoleReporter', () => {
  let logSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    // The closing hint differs in CI and on a Mac, and these tests run there too.
    vi.stubEnv('CI', '');
    vi.stubEnv('GITHUB_ACTIONS', '');
    Object.defineProperty(process, 'platform', { value: 'linux' });
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    logSpy.mockRestore();
    errorSpy.mockRestore();
    vi.unstubAllEnvs();
    Object.defineProperty(process, 'platform', { value: system });
  });

  // -----------------------------------------------------------------------
  // Instantiation
  // -----------------------------------------------------------------------

  it('can be instantiated without crashing', () => {
    const reporter = new ConsoleReporter();
    expect(reporter).toBeInstanceOf(ConsoleReporter);
  });

  // -----------------------------------------------------------------------
  // Empty state
  // -----------------------------------------------------------------------

  it('prints "No routes were tested" when diffs array is empty', () => {
    const reporter = new ConsoleReporter();
    const result = makeRunResult([]);

    reporter.onComplete(result);

    const output = collectOutput(logSpy);
    expect(output).toContain('No routes were tested');
  });

  it('says which mode and browser a page was in, everywhere it names one', () => {
    const page = (status: DiffResult['status'], overrides: Partial<DiffResult>): DiffResult =>
      makeDiff({ route: { path: '/' }, status, ...overrides });
    new ConsoleReporter().onComplete(makeRunResult(
      [
        page('regression', { mode: 'dark', diffPercentage: 20 }),
        page('changed', { browser: 'webkit', diffPercentage: 2 }),
        page('error', { browser: 'webkit', mode: 'dark', error: 'Timeout' }),
      ],
      { perf: [{ route: '/', viewport: 390, browser: 'chromium', mode: 'dark', metrics: {}, violations: [{ metric: 'lcp', actual: 3200, budget: 2500, unit: 'ms' }] }] },
    ));
    const output = collectOutput(logSpy);
    expect(output).toContain('/ @ 1440px (chromium, dark)');
    expect(output).toContain('/ @ 1440px (webkit)');
    expect(output).toContain('/ @ 1440px (webkit, dark)');
    expect(output).toContain('/ @ 390px (chromium, dark)');
  });

  // -----------------------------------------------------------------------
  // All-passing results
  // -----------------------------------------------------------------------

  it('prints celebratory message when all diffs pass', () => {
    const reporter = new ConsoleReporter();
    const result = makeRunResult([
      makeDiff({ route: { path: '/' }, status: 'pass' }),
      makeDiff({ route: { path: '/about' }, status: 'pass' }),
    ]);

    reporter.onComplete(result);

    const output = collectOutput(logSpy);
    expect(output).toContain('All pages match baselines');
  });

  it('shows pass icon (✓) in route table for passing diffs', () => {
    const reporter = new ConsoleReporter();
    const result = makeRunResult([
      makeDiff({ route: { path: '/' }, status: 'pass' }),
    ]);

    reporter.onComplete(result);

    const output = collectOutput(logSpy);
    expect(output).toContain('✓');
  });

  it('does not report new pages as matching or saved baselines', () => {
    const reporter = new ConsoleReporter();
    const result = makeRunResult([makeDiff({ route: { path: '/new' }, status: 'new' })]);

    reporter.onComplete(result);

    const output = collectOutput(logSpy);
    expect(output).not.toContain('All pages match baselines');
    expect(output).toContain('NEW PAGES (1) — no baseline to compare with yet');
    expect(output).toContain('/new @ 1440px');
    expect(output).toContain('npx -p @frontguard/cli frontguard review --confirm-baselines');
  });

  it('reports explicit baseline updates as accepted and committed', () => {
    const reporter = new ConsoleReporter();
    const result = makeRunResult(
      [makeDiff({ route: { path: '/new' }, status: 'new' })],
      { baselineUpdate: true },
    );

    reporter.onComplete(result);

    const output = collectOutput(logSpy);
    expect(output).toContain('BASELINES UPDATED');
    expect(output).toContain('accepted and committed locally');
    expect(output).toContain('git push origin frontguard-baselines');
    expect(output).not.toContain('NEW PAGES');
    expect(output).not.toContain('frontguard review');
  });

  it('does not call baselines updated when none changed', () => {
    const result = makeRunResult(
      [makeDiff({ route: { path: '/a' }, status: 'new' })],
      { baselineUpdate: true, savedBaselines: { saved: 0, replaced: 0, unchanged: 1 } },
    );

    new ConsoleReporter().onComplete(result);

    const output = collectOutput(logSpy);
    expect(output).toContain('BASELINES UNCHANGED');
    expect(output).toContain('If you have not shared them with CI yet:');
  });

  it('reports a refused baseline write without calling it accepted', () => {
    const reporter = new ConsoleReporter();
    const result = makeRunResult(
      [makeDiff({ route: { path: '/new' }, status: 'new' })],
      { baselineRefusal: 'Accessibility check failed: 1 violation(s). Baselines were not written.' },
    );

    reporter.onComplete(result);

    const output = collectOutput(logSpy);
    expect(output).toContain('BASELINES NOT WRITTEN');
    expect(output).toContain('Baselines were not written.');
    expect(output).not.toContain('BASELINES UPDATED');
    expect(output).not.toContain('accepted and committed locally');
    expect(output).not.toContain('Next:');
  });

  // -----------------------------------------------------------------------
  // What to do next
  // -----------------------------------------------------------------------

  it('ends a failing run with the command that accepts a change', () => {
    const regression = makeRunResult([makeDiff({ status: 'regression', diffPercentage: 40 })]);
    new ConsoleReporter().onComplete(regression);
    expect(collectOutput(logSpy).trim().split('\n').slice(-3)).toEqual([
      '  Next: open the report to compare each one.',
      '  If a change is right, save it as the baseline:',
      '    npx -p @frontguard/cli frontguard review --confirm-baselines',
    ]);
  });

  it('does not speak of changes when every page is new', () => {
    new ConsoleReporter().onComplete(makeRunResult([makeDiff({ status: 'new', diffPercentage: 0 })]));
    expect(collectOutput(logSpy).trim().split('\n').slice(-3, -1)).toEqual([
      '  Next: open the report to look at each one.',
      '  If they look right, save them as baselines:',
    ]);
  });

  it('ends a failing run in CI with the page that says how to approve there', () => {
    const lastLines = (): string[] => collectOutput(logSpy).trim().split('\n').slice(-3);
    const regression = makeRunResult([makeDiff({ status: 'regression', diffPercentage: 40 })]);
    vi.stubEnv('CI', 'true');
    new ConsoleReporter().onComplete(regression);
    expect(lastLines()).toEqual([
      '  Next: download the report to compare each one.',
      '  If a change is right, here is how to save it as the baseline in CI:',
      '    https://frontguard.dev/docs/ci-cd/index#approve-a-change',
    ]);

    vi.stubEnv('GITHUB_ACTIONS', 'true');
    new ConsoleReporter().onComplete(regression);
    expect(lastLines()[2]).toBe('    https://frontguard.dev/docs/guides/github-actions#approve-from-github');
  });

  it('does not suggest a command that this machine would refuse', () => {
    const fingerprintCheck = { fields: ['os', 'browser.version'], lines: [], missing: false, strictFailure: false };
    new ConsoleReporter().onComplete(makeRunResult([makeDiff({ status: 'regression', diffPercentage: 40 })], { fingerprintCheck }));
    const output = collectOutput(logSpy);
    expect(output).toContain('The baselines were made on another operating system. Text looks different there, so pages can fail without a real change.');
    expect(output).toContain('Next: open the report');
    expect(output).toContain('https://frontguard.dev/docs/ci-cd/index#approve-a-change');
    expect(output).not.toContain('--confirm-baselines');
  });

  it('says how to share saved baselines, and on a Mac that CI may draw text differently', () => {
    const saved = makeRunResult([makeDiff({ status: 'new' })], { baselineUpdate: true });
    new ConsoleReporter().onComplete(saved);
    expect(collectOutput(logSpy).trim().split('\n').at(-1)).toBe('    git push origin frontguard-baselines');

    Object.defineProperty(process, 'platform', { value: 'darwin' });
    new ConsoleReporter().onComplete(saved);
    expect(collectOutput(logSpy).trim().split('\n').slice(-3)).toEqual([
      '    git push origin frontguard-baselines',
      '  CI usually runs Linux, where text looks a little different. To make the baselines there instead:',
      '    https://frontguard.dev/docs/ci-cd/index#approve-a-change',
    ]);
  });

  it('suggests nothing when the run passes', () => {
    new ConsoleReporter().onComplete(makeRunResult([
      makeDiff({ status: 'pass' }),
      makeDiff({ route: { path: '/minor' }, status: 'changed', diffPercentage: 0.02 }),
    ]));
    expect(collectOutput(logSpy)).not.toContain('Next:');
  });

  it('says why a shot could not be compared', () => {
    new ConsoleReporter().onComplete(makeRunResult([
      makeDiff({ route: { path: '/slow' }, status: 'error', error: 'Timeout 30000ms exceeded' }),
    ]));
    const output = collectOutput(logSpy);
    expect(output).toContain('ERRORS (1)');
    expect(output).toContain('/slow @ 1440px');
    expect(output).toContain('Timeout 30000ms exceeded');
  });

  it('gives one reason for every shot once, with its commands on lines of their own', () => {
    const error = 'This repository has no baselines yet.\nMake them:\ngit push origin frontguard-baselines';
    const down = [390, 1440].map((viewport) => makeDiff({ route: { path: '/slow' }, viewport, status: 'error', error }));
    new ConsoleReporter().onComplete(makeRunResult(down));
    expect(collectOutput(logSpy)).toContain([
      '  ✘ ERRORS (2) — these shots could not be compared',
      '',
      '    This repository has no baselines yet.',
      '    Make them:',
      '    git push origin frontguard-baselines',
      '',
    ].join('\n'));
    expect(collectOutput(logSpy)).not.toContain('/slow @');

    // Another shot was compared, so it has to say which one was not.
    logSpy.mockClear();
    new ConsoleReporter().onComplete(makeRunResult([...down, makeDiff()]));
    expect(collectOutput(logSpy)).toContain('/slow @ 390px');
  });

  // -----------------------------------------------------------------------
  // Regressions
  // -----------------------------------------------------------------------

  it('shows regression icon (✘) and REGRESSIONS header for regressions', () => {
    const reporter = new ConsoleReporter();
    const result = makeRunResult([
      makeDiff({ route: { path: '/broken' }, status: 'regression', diffPercentage: 15.5 }),
    ]);

    reporter.onComplete(result);

    const output = collectOutput(logSpy);
    expect(output).toContain('✘');
    expect(output).toContain('REGRESSIONS');
    expect(output).toContain('/broken');
    expect(output).toContain('15.50%');
  });

  it('does NOT show celebratory message when regressions exist', () => {
    const reporter = new ConsoleReporter();
    const result = makeRunResult([
      makeDiff({ route: { path: '/' }, status: 'regression', diffPercentage: 5 }),
    ]);

    reporter.onComplete(result);

    const output = collectOutput(logSpy);
    expect(output).not.toContain('All pages match baselines');
  });

  it('prints AI analysis details for regressions when present', () => {
    const aiAnalysis: AIAnalysis = {
      classification: 'regression',
      explanation: 'Button color changed from blue to red',
      severity: 'critical',
      confidence: 0.95,
      suggestedFix: 'Revert CSS change',
    };

    const reporter = new ConsoleReporter();
    const result = makeRunResult([
      makeDiff({
        route: { path: '/dashboard' },
        status: 'regression',
        diffPercentage: 12,
        aiAnalysis,
      }),
    ]);

    reporter.onComplete(result);

    const output = collectOutput(logSpy);
    expect(output).toContain('Button color changed from blue to red');
    expect(output).toContain('critical');
    expect(output).toContain('Revert CSS change');
    expect(output).toContain('95%'); // confidence displayed as 95%
  });

  // -----------------------------------------------------------------------
  // Warnings
  // -----------------------------------------------------------------------

  it('shows WARNINGS header for changed (warning) diffs', () => {
    const reporter = new ConsoleReporter();
    const result = makeRunResult([
      makeDiff({ route: { path: '/settings' }, status: 'changed', diffPercentage: 2.5 }),
    ]);

    reporter.onComplete(result);

    const output = collectOutput(logSpy);
    expect(output).toContain('WARNINGS');
    expect(output).toContain('/settings');
  });

  // -----------------------------------------------------------------------
  // Mixed results — correct counts
  // -----------------------------------------------------------------------

  it('shows correct counts for mixed results', () => {
    const reporter = new ConsoleReporter();
    const result = makeRunResult([
      makeDiff({ route: { path: '/' }, status: 'pass' }),
      makeDiff({ route: { path: '/about' }, status: 'pass' }),
      makeDiff({ route: { path: '/broken' }, status: 'regression', diffPercentage: 10 }),
      makeDiff({ route: { path: '/minor' }, status: 'changed', diffPercentage: 1 }),
      makeDiff({ route: { path: '/new-page' }, status: 'new' }),
    ]);

    reporter.onComplete(result);

    const output = collectOutput(logSpy);
    // Summary line: "1 regression · 1 warning · 2 passed · 1 new"
    expect(output).toContain('1 regression');
    expect(output).toContain('1 warning');
    expect(output).toContain('2 passed');
    expect(output).toContain('1 new');
  });

  it('pluralises counts correctly (regressions, warnings, errors)', () => {
    const reporter = new ConsoleReporter();
    const result = makeRunResult([
      makeDiff({ route: { path: '/a' }, status: 'regression', diffPercentage: 5 }),
      makeDiff({ route: { path: '/b' }, status: 'regression', diffPercentage: 8 }),
      makeDiff({ route: { path: '/c' }, status: 'error', error: 'timeout' }),
      makeDiff({ route: { path: '/d' }, status: 'error', error: 'crash' }),
    ]);

    reporter.onComplete(result);

    const output = collectOutput(logSpy);
    expect(output).toContain('2 regressions');
    expect(output).toContain('2 errors');
  });

  // -----------------------------------------------------------------------
  // Error handling
  // -----------------------------------------------------------------------

  it('onError prints error message to stderr when no spinner', () => {
    const reporter = new ConsoleReporter();
    reporter.onError(new Error('Something broke'));

    const output = errorSpy.mock.calls.map((args) => args.map(String).join(' ')).join('\n')
      .replace(/\u001b\[[0-9;]*m/g, '');
    expect(output).toContain('Something broke');
  });

  // -----------------------------------------------------------------------
  // Stage lifecycle (smoke tests)
  // -----------------------------------------------------------------------

  it('onStageStart / onStageComplete do not throw', () => {
    const reporter = new ConsoleReporter();
    expect(() => reporter.onStageStart('render', 'Chromium 1440px')).not.toThrow();
    expect(() => reporter.onStageComplete('render', 'done')).not.toThrow();
  });

  it('onStageProgress does not throw', () => {
    const reporter = new ConsoleReporter();
    reporter.onStageStart('render');
    expect(() => reporter.onStageProgress('render', 3, 10, '/about')).not.toThrow();
    reporter.onStageComplete('render');
  });

  // -----------------------------------------------------------------------
  // Timing & report path
  // -----------------------------------------------------------------------

  it('shows timing breakdown and report path in summary', () => {
    const reporter = new ConsoleReporter();
    const result = makeRunResult(
      [makeDiff({ route: { path: '/' }, status: 'pass' })],
      { timing: makeTiming({ render: 2500, total: 4000 }) },
    );

    reporter.onComplete(result);

    const output = collectOutput(logSpy);
    expect(output).toContain('report.html');
    expect(output).toContain('4.0s');
  });

  // -----------------------------------------------------------------------
  // Multiple viewports in route table
  // -----------------------------------------------------------------------

  it('keeps the columns of the table for names in any script', () => {
    const paths = ['/products', '/製品/東京都渋谷区のおすすめ商品', '/المنتجات', '/हिन्दी', '/' + '会'.repeat(80)];
    const reporter = new ConsoleReporter();
    reporter.onComplete(makeRunResult(paths.map((path) => makeDiff({ route: { path, label: path, discoveredVia: 'config' }, status: 'regression' }))));
    const isWide = (sign: string): boolean => /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(sign);
    const rows = collectOutput(logSpy).replace(/\u001b\[[0-9;]*m/g, '').split('\n').filter((line) => /^ {2}\/.*✘\s*$/.test(line));
    expect(rows).toHaveLength(paths.length);
    const columns = rows.map((row) => [...new Intl.Segmenter().segment(row.slice(0, row.indexOf('✘')))].reduce((sum, { segment }) => sum + (isWide(segment) ? 2 : 1), 0));
    expect(new Set(columns).size, String(columns)).toBe(1);
    expect(rows.at(-1)).toMatch(/会…会/);
    expect(columns[0]).toBeLessThan(120);
  });

  // R-1141, R-1144
  it.each([ConsoleReporter, JSONReporter])('says once a minute how far it is when there is no terminal: %o', (Reporter) => {
    vi.useFakeTimers();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const reporter = new Reporter();
      reporter.onStageStart('compare');
      for (let done = 1; done <= 100; done++) {
        vi.advanceTimersByTime(2000);
        reporter.onStageProgress('compare', done, 100);
      }
      expect(errors.mock.calls.flat()).toEqual(['  Comparing: 30 of 100', '  Comparing: 60 of 100', '  Comparing: 90 of 100']);
      reporter.onStageComplete('compare', 'done');
    } finally {
      errors.mockRestore();
      vi.useRealTimers();
    }
  });

  // R-1129: NO_COLOR is read after this file is loaded.
  it.each([[3, '\u001b[32m✓'], [0, ' ✓']])('decides about colors when it prints (%i)', (level, mark) => {
    const before = chalk.level;
    chalk.level = level as 0 | 3;
    try {
      new ConsoleReporter().onComplete(makeRunResult([makeDiff({ status: 'pass' })]));
      expect(logSpy.mock.calls.join('\n')).toContain(mark);
    } finally {
      chalk.level = before;
    }
  });

  // R-1120
  it('fits the table into a narrow terminal', () => {
    const real = { columns: process.stdout.columns, isTTY: process.stdout.isTTY };
    Object.assign(process.stdout, { columns: 40, isTTY: true });
    try {
      const reporter = new ConsoleReporter();
      reporter.onComplete(makeRunResult([375, 768, 1440].map((viewport) => makeDiff({ route: { path: '/a-long-name/of-a-page/checkout', label: '', discoveredVia: 'config' }, viewport }))));
      const lines = collectOutput(logSpy).replace(/\u001b\[[0-9;]*m/g, '').split('\n');
      const at = lines.findIndex((line) => /^ {2}Route .*1440px/.test(line));
      expect(lines[at + 2]).toMatch(/^ {2}\/a-.*…/);
      for (const line of lines.slice(at, at + 3)) expect(line.trimEnd().length, line).toBeLessThanOrEqual(40);
    } finally {
      Object.assign(process.stdout, real);
    }
  });

  it('shows multiple viewport columns in route table', () => {
    const reporter = new ConsoleReporter();
    const result = makeRunResult([
      makeDiff({ route: { path: '/' }, viewport: 375, status: 'pass' }),
      makeDiff({ route: { path: '/' }, viewport: 1440, status: 'regression', diffPercentage: 5 }),
    ]);

    reporter.onComplete(result);

    const output = collectOutput(logSpy);
    expect(output).toContain('375px');
    expect(output).toContain('1440px');
  });

  it('shows each browser status in the route matrix without masking failures', () => {
    const reporter = new ConsoleReporter();
    const result = makeRunResult([
      makeDiff({ route: { path: '/dashboard' }, browser: 'chromium', status: 'pass' }),
      makeDiff({
        route: { path: '/dashboard' },
        browser: 'firefox',
        status: 'regression',
        diffPercentage: 8,
      }),
      makeDiff({
        route: { path: '/dashboard' },
        browser: 'webkit',
        status: 'error',
        error: 'capture failed',
      }),
    ]);

    reporter.onComplete(result);

    const rows = collectOutput(logSpy).split('\n').filter((line) => line.includes('/dashboard'));
    expect(rows.find((line) => line.includes('chromium'))).toContain('✓');
    expect(rows.find((line) => line.includes('firefox'))).toContain('✘');
    expect(rows.find((line) => line.includes('webkit'))).toContain('✘');
  });

  it('leaves the browser column out when every shot used the same browser', () => {
    new ConsoleReporter().onComplete(makeRunResult([makeDiff({ route: { path: '/' } })]));
    const output = collectOutput(logSpy);
    expect(output).not.toContain('Browser');
    expect(output).not.toContain('chromium');
  });

  it('does not give a verdict on a page that no model looked at', () => {
    const reporter = new ConsoleReporter();
    reporter.onComplete(makeRunResult([], {
      judgements: [{
        route: { path: '/tall' }, viewport: 375, browser: 'chromium', pass: false, confidence: 0,
        issues: [], withDesignReference: false, skipped: 'budget',
      }],
    }));
    const line = collectOutput(logSpy).split('\n').find((text) => text.includes('/tall'));
    expect(line).toContain('SKIPPED');
    expect(line).toContain('ai.maxCalls');
    expect(line).not.toMatch(/FAIL|confidence/);
    // R-1111: the judge writes no report.
    expect(collectOutput(logSpy)).not.toContain('Report:');
  });

  it('renders judgements summary when result.judgements is non-empty and diffs is empty', () => {
    const reporter = new ConsoleReporter();
    const result = makeRunResult([], {
      summary: { total: 2, passed: 1, regressions: 1, warnings: 0, newPages: 0, errors: 0 },
      judgements: [
        {
          route: { path: '/', label: 'Home' },
          viewport: 1440,
          browser: 'chromium',
          pass: true,
          confidence: 0.92,
          issues: [],
          withDesignReference: false,
        },
        {
          route: { path: '/pricing', label: 'Pricing' },
          viewport: 375,
          browser: 'chromium',
          pass: false,
          confidence: 0.88,
          issues: [
            {
              category: 'overflow',
              severity: 'critical',
              description: 'CTA button overflows viewport',
              suggestion: 'Add max-width: 100%',
            },
          ],
          withDesignReference: true,
        },
      ],
    });

    reporter.onComplete(result);

    const output = collectOutput(logSpy);
    expect(output).not.toContain('No routes were tested');
    expect(output).toContain('JUDGE VERDICTS');
    expect(output).toContain('/pricing');
    expect(output).toContain('CTA button overflows viewport');
  });

  it('names the changed element, and explains a failure under the limit', () => {
    const area = (id: number, targetSelector?: string) => ({
      id, bbox: { x: id, y: 2, width: 30, height: 40 }, rawDiffPixels: 900, area: 1200, density: 0.75,
      centroid: { x: 16, y: 22 }, ...(targetSelector ? { targetSelector } : {}),
    });
    new ConsoleReporter().onComplete(makeRunResult([
      makeDiff({
        route: { path: '/checkout' },
        status: 'regression',
        diffPercentage: 0.31,
        windowMax: 220,
        clusters: [area(1, 'button.pay'), area(2), area(3), area(4), area(5)],
      }),
    ]));
    const output = collectOutput(logSpy);
    expect(output).toContain('0.31% of pixels changed (limit 10%)');
    expect(output).toContain('Within the limit, but packed into one spot: 220 of 256 pixels in 16×16 (limit 64)');
    expect(output).toContain('button.pay 30×40px at (1, 2)');
    expect(output).toContain('and 2 more areas');
  });

  it('explains a page over the limit that passes', () => {
    new ConsoleReporter().onComplete(makeRunResult([
      makeDiff({ status: 'changed', diffPercentage: 29.91, ssimOverride: true }),
    ]));
    const output = collectOutput(logSpy);
    expect(output).toContain('29.91% of pixels changed (limit 10%)');
    expect(output).toContain('Over the limit, but the shapes are the same and no color changed clearly, so it does not fail the run');
  });

  it('prints cluster metrics and unsettled frame warning for regressions and warnings', () => {
    const reporter = new ConsoleReporter();
    const result = makeRunResult([
      makeDiff({
        route: { path: '/checkout' },
        viewport: 1440,
        status: 'regression',
        diffPercentage: 4.5,
        ssim: 0.912,
        clusters: [
          {
            id: 1,
            bbox: { x: 24, y: 48, width: 120, height: 40 },
            rawDiffPixels: 960,
            area: 4800,
            density: 0.2,
            centroid: { x: 84, y: 68 },
            chromaSSIM: 0.543,
            cwSSIM: 0.721,
          },
        ],
        stability: {
          settled: false,
          attempts: 4,
          unstableRatio: 0.0215,
          motionClusters: [
            {
              id: 1,
              bbox: { x: 100, y: 200, width: 300, height: 80 },
              rawDiffPixels: 400,
              area: 24000,
              density: 0.016,
              centroid: { x: 250, y: 240 },
            },
          ],
        },
      }),
    ]);

    reporter.onComplete(result);

    const output = collectOutput(logSpy);
    expect(output).toContain('4.50% of pixels changed (limit 10%)');
    expect(output).toContain('120×40px at (24, 48)');
    expect(output).toContain('Similarity: SSIM 91.2% · Chroma SSIM 54.3% · CW-SSIM 72.1%');
    expect(output).toContain('⚠ Unsettled frame: 2.15% motion variance after 4 attempts — primary motion at (100, 200) 300×80px');
  });
});
