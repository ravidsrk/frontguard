import { describe, it, expect, vi } from 'vitest';
import { HTMLReporter } from '../../src/report/html.js';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createTempDir, createTestPng } from '../fixtures/helpers.js';
import type { RunResult, DiffResult, FrontguardConfig } from '../../src/core/types.js';

// ---------------------------------------------------------------------------
// Test helpers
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
    outputDir: '/tmp/frontguard-test-report',
    ...overrides,
  };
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
    summary: {
      total: diffs.length,
      passed,
      regressions,
      warnings,
      newPages,
      errors,
    },
    diffs,
    timing: { discovery: 100, render: 500, compare: 200, ai: 0, total: 800 },
    config: makeConfig(),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('HTMLReporter', () => {
  it('names the address without its login', () => {
    const html = new HTMLReporter().generateReport(makeRunResult([makeDiff()], { config: makeConfig({ baseUrl: 'http://me:p%40w%3A1@localhost:5402' }) }));
    expect(html).toMatch(/class="verdict-note">[^<]* localhost:5402</);
    expect(html).not.toContain('p%40w');
  });

  it('generateReport produces valid HTML structure', () => {
    const reporter = new HTMLReporter();
    const result = makeRunResult([makeDiff()]);
    const html = reporter.generateReport(result);

    expect(html).toContain('<html');
    expect(html).toContain('</html>');
    expect(html).toContain('<!DOCTYPE html>');
    expect(html).toContain('<head>');
    expect(html).toContain('</head>');
    expect(html).toContain('<body data-run="compare"');
    expect(html).toContain('</body>');
  });

  it('report contains route names from results', () => {
    const reporter = new HTMLReporter();
    const result = makeRunResult([
      makeDiff({ route: { path: '/about' } }),
      makeDiff({ route: { path: '/pricing' } }),
    ]);
    const html = reporter.generateReport(result);

    expect(html).toContain('/about');
    expect(html).toContain('/pricing');
  });

  it('report contains status indicators', () => {
    const reporter = new HTMLReporter();
    const result = makeRunResult([
      makeDiff({ status: 'pass' }),
      makeDiff({ route: { path: '/broken' }, status: 'regression', diffPercentage: 5.5 }),
    ]);
    const html = reporter.generateReport(result);

    // Check for status icon spans
    expect(html).toContain('icon-pass');
    expect(html).toContain('icon-regression');
    expect(html).toContain('✓');
    expect(html).toContain('✘');
  });

  it('empty results produce valid HTML without crash', () => {
    const reporter = new HTMLReporter();
    const result = makeRunResult([]);
    const html = reporter.generateReport(result);

    expect(html).toContain('<html');
    expect(html).toContain('</html>');
    // Should still have the header and structure
    expect(html).toContain('Frontguard');
  });

  it('error state renders error banner', () => {
    const reporter = new HTMLReporter();
    // Trigger the error capture
    reporter.onError(new Error('Network timeout'));
    reporter.onError(new Error('DNS resolution failed'));

    const result = makeRunResult([makeDiff()]);
    const html = reporter.generateReport(result);

    expect(html).toContain('error-banner');
    expect(html).toContain('Network timeout');
    expect(html).toContain('DNS resolution failed');
    expect(html).toContain('2 pipeline errors');
  });

  it('no error banner when no errors occurred', () => {
    const reporter = new HTMLReporter();
    const result = makeRunResult([makeDiff()]);
    const html = reporter.generateReport(result);

    expect(html).not.toContain('error-banner');
    expect(html).not.toContain('pipeline error');
  });

  it('lists shots as links, grouped by status with the most urgent group first', () => {
    const reporter = new HTMLReporter();
    const html = reporter.generateReport(makeRunResult([
      makeDiff({ route: { path: '/ok' } }),
      makeDiff({ route: { path: '/new' }, status: 'new' }),
      makeDiff({ route: { path: '/broken' }, status: 'regression', diffPercentage: 40, viewport: 1280 }),
      makeDiff({ route: { path: '/broken' }, status: 'regression', diffPercentage: 30, viewport: 390 }),
    ]));

    const titles = [...html.matchAll(/<summary><span class="icon[^>]*>.<\/span> ([^<]+)<\/summary>/g)].map((m) => m[1]);
    expect(titles).toEqual(['Regressions (2)', 'New pages (1)', 'Passed (1)']);

    // Real links, so the list works from the keyboard and without the script. Narrow sizes come first.
    const links = [...html.matchAll(/<a class="shot-link" href="#([^"]+)"/g)].map((m) => m[1]!);
    expect(links).toEqual([
      '2_broken_390_chromium_1',
      '2_broken_1280_chromium_0',
      '1_new_1440_chromium_0',
      '0_ok_1440_chromium_0',
    ]);
    for (const id of links) expect(html).toContain(`<article class="shot" id="${id}"`);
  });

  it.each([
    [{ status: 'pass' as const }, 'Everything matches'],
    [{ status: 'changed' as const, diffPercentage: 0.01 }, 'Nothing failed'],
    [{ status: 'regression' as const, diffPercentage: 40 }, '1 shot regressed'],
    [{ status: 'new' as const }, '1 new shot without a baseline'],
    [{ status: 'error' as const, error: 'timeout' }, '1 shot could not be compared'],
  ])('says the outcome in the heading and the tab title: %o', (diff, text) => {
    const html = new HTMLReporter().generateReport(makeRunResult([makeDiff(diff)]));
    expect(html).toContain(`<h1 class="verdict">${text}</h1>`);
    expect(html).toContain(`<title>${text} · Frontguard</title>`);
  });

  it('explains why a shot failed, including one under the limit', () => {
    const finding = (diff: Partial<DiffResult>): string => {
      const html = new HTMLReporter().generateReport(makeRunResult([makeDiff({ status: 'regression', ...diff })]));
      return html.match(/<p class="finding">([\s\S]*?)<\/p>/)![1]!.replace(/<[^>]+>/g, '');
    };
    const cluster = {
      id: 1, bbox: { x: 4, y: 4, width: 8, height: 8 }, rawDiffPixels: 64, area: 64, density: 1,
      centroid: { x: 8, y: 8 }, targetSelector: 'button.pay',
    };
    expect(finding({ diffPercentage: 12, clusters: [cluster] }))
      .toContain('12.00% of pixels changed, in 1 area: button.pay. The limit is 10%.');
    expect(finding({ diffPercentage: 0.3, windowMax: 220 }))
      .toContain('That is within the 10% limit, but it is packed into one spot, so it counts.');
    expect(finding({ diffPercentage: 0.7, route: { path: '/home', threshold: 0.005 } }))
      .toContain('The limit is 0.5%.');
    expect(finding({ diffPercentage: 0.004, windowMax: 70 })).toContain('less than 0.01% of pixels changed');
  });

  it('marks each changed area on every screenshot, named and without tinting it', () => {
    const png = createTestPng(200, 100, 255, 255, 255);
    const html = new HTMLReporter().generateReport(makeRunResult([
      makeDiff({
        status: 'regression',
        diffPercentage: 12,
        baselineImage: png,
        currentImage: png,
        diffImage: png,
        clusters: [{
          id: 1, bbox: { x: 50, y: 40, width: 100, height: 20 }, rawDiffPixels: 2000, area: 2000,
          density: 1, centroid: { x: 100, y: 50 }, targetSelector: 'button.pay[title="<b>"]',
        }],
      }),
    ]));
    const areas = [...html.matchAll(/<div class="area is-current"[^>]*data-selector="([^"]*)"[^>]*style="([^"]+)"/g)];
    expect(areas).toHaveLength(3);
    expect(areas[0]![2]).toBe('left:25.000%;top:40.000%;width:50.000%;height:20.000%');
    expect(areas[0]![1]).toBe('button.pay[title=&quot;&lt;b&gt;&quot;]');
    expect(html).not.toMatch(/\.area \{[^}]*background/);
  });

  it('says in a sentence that there is no remote, and puts only the command in code', () => {
    const home = process.cwd();
    const { dir, cleanup } = createTempDir();
    const saved = () => new HTMLReporter().generateReport(makeRunResult([makeDiff({ status: 'new' })], { baselineUpdate: true }));
    try {
      execFileSync('git', ['init', '-q', dir]);
      process.chdir(dir);
      expect(saved()).toMatch(/This repository has no remote yet, so first add one with the name origin\.\s+To use them in CI, run <code>git push origin frontguard-baselines<\/code>/);
      execFileSync('git', ['remote', 'add', 'gitlab', '/nowhere']);
      expect(saved()).toContain('on this machine only. To use them in CI, run <code>git push gitlab frontguard-baselines</code>');
      // R-1145: the action pushes them after the report is written.
      vi.stubEnv('FRONTGUARD_PUSHES_BASELINES', '1');
      expect(saved()).toContain('also pushes them to origin');
      expect(saved()).not.toContain('on this machine only');
      vi.unstubAllEnvs();
    } finally {
      process.chdir(home);
      cleanup();
    }
  });

  it('says when baselines were saved, refused, or came from another setup', () => {
    const shot = makeDiff({ status: 'new', currentImage: createTestPng(4, 4) });
    const saved = new HTMLReporter().generateReport(makeRunResult([shot], { baselineUpdate: true }));
    expect(saved).toContain('1 baseline saved');
    expect(saved).toContain('git push origin frontguard-baselines');
    expect(saved).toContain('<body data-run="update"');

    const refused = new HTMLReporter().generateReport(makeRunResult([shot], { baselineRefusal: 'Pass --confirm-baselines.' }));
    expect(refused).toContain('<h1 class="verdict">Baselines were not saved</h1>');
    expect(refused).toContain('Pass --confirm-baselines.');

    const from = (fields: string[], lines: string[]): string => new HTMLReporter().generateReport(makeRunResult([makeDiff()], {
      fingerprintCheck: { fields, lines, missing: false, strictFailure: false },
    }));
    const moved = from(['os'], ['os: baseline darwin, current linux']);
    expect(moved).toContain('<strong>The baselines were made on another operating system.</strong> Text looks different there');
    expect(moved).toContain('os: baseline darwin, current linux');
    expect(from(['deviceScaleFactor'], ['deviceScaleFactor: baseline 1, current 2'])).toContain('<strong>The baselines came from a different setup.</strong>');
  });

  it('is one file: styles and script are inline and nothing loads from the network', () => {
    const html = new HTMLReporter().generateReport(makeRunResult([makeDiff()]));
    expect(html).toMatch(/<style>@font-face[\s\S]*--film: light-dark\(#15181b/);
    expect(html).toMatch(/<script>[\s\S]*frontguard-review:/);
    expect(html).not.toMatch(/<(?:script|img|link|iframe)[^>]+(?:src|href)="(?:https?:)?\/\//);
    expect(html).not.toMatch(/@import|url\((?!data:)/);
  });

  it('report includes empty filter state element', () => {
    const reporter = new HTMLReporter();
    const result = makeRunResult([makeDiff()]);
    const html = reporter.generateReport(result);

    expect(html).toContain('empty-filter-state');
    expect(html).toContain('No pages match');
  });

  it('report renders image data URIs when buffers provided', () => {
    const png = createTestPng(10, 10, 255, 0, 0);
    const reporter = new HTMLReporter();
    const result = makeRunResult([
      makeDiff({
        baselineImage: png,
        currentImage: png,
        diffImage: png,
      }),
    ]);
    const html = reporter.generateReport(result);

    expect(html).toContain('data:image/png;base64,');
  });

  it.each([
    ['routes that sanitize alike', '/products/a', '/products:a'],
    [
      'routes with the same long filename prefix',
      `/${'a'.repeat(70)}-first`,
      `/${'a'.repeat(70)}-second`,
    ],
  ])('writes distinct image files for %s', (_description, firstRoute, secondRoute) => {
    const firstImage = createTestPng(2, 2, 255, 0, 0);
    const secondImage = createTestPng(2, 2, 0, 0, 255);
    const { dir, cleanup } = createTempDir();

    try {
      const reporter = new HTMLReporter();
      const result = makeRunResult(
        [
          makeDiff({ route: { path: firstRoute }, currentImage: firstImage }),
          makeDiff({ route: { path: secondRoute }, currentImage: secondImage }),
        ],
        { config: makeConfig({ outputDir: dir }) },
      );

      reporter.writeReport(result, dir);

      const imageFiles = readdirSync(join(dir, 'images')).filter((name) => name.endsWith('.png'));
      const imageContents = imageFiles.map((name) => readFileSync(join(dir, 'images', name)).toString('base64'));
      expect(imageFiles).toHaveLength(2);
      expect(new Set(imageContents)).toEqual(
        new Set([firstImage.toString('base64'), secondImage.toString('base64')]),
      );
    } finally {
      cleanup();
    }
  });

  it('removes the images of an earlier run, and nothing else', async () => {
    const { dir, cleanup } = createTempDir();
    try {
      const png = createTestPng(2, 2);
      const write = (...paths: string[]) => new HTMLReporter().writeReport(
        makeRunResult(paths.map((path) => makeDiff({ route: { path }, currentImage: png, baselineImage: png }))),
        dir,
      );
      await write('/', '/old');
      writeFileSync(join(dir, 'images', 'logo.png'), png);
      await write('/');
      expect(readdirSync(join(dir, 'images')).sort()).toEqual([
        expect.stringMatching(/^0__root_.*_baseline\.png$/),
        expect.stringMatching(/^0__root_.*_current\.png$/),
        'logo.png',
      ]);
    } finally {
      cleanup();
    }
  });

  it('writes review.json with the current image path and fingerprint', async () => {
    const png = createTestPng(2, 2, 9, 8, 7);
    const { dir, cleanup } = createTempDir();

    try {
      const reporter = new HTMLReporter();
      await reporter.writeReport(
        makeRunResult(
          [
            makeDiff({
              route: { path: '/pricing' },
              viewport: 800,
              browser: 'chromium',
              status: 'regression',
              currentImage: png,
            }),
          ],
          { config: makeConfig({ outputDir: dir }) },
        ),
        dir,
      );

      const sidecar = JSON.parse(readFileSync(join(dir, 'review.json'), 'utf8')) as {
        shots: Array<{ current?: string; fingerprint?: { os?: string; captureRunner?: string } }>;
      };
      expect(sidecar.shots).toHaveLength(1);
      expect(sidecar.shots[0]?.current).toBe('images/0_pricing_800_chromium_0_current.png');
      expect(sidecar.shots[0]?.fingerprint?.os).toBe(process.platform);
      expect(sidecar.shots[0]?.fingerprint?.captureRunner).toBe('routes');
      expect(readFileSync(join(dir, sidecar.shots[0]?.current ?? '')).equals(png)).toBe(true);
    } finally {
      cleanup();
    }
  });

  it('propagates report write failures', async () => {
    const reporter = new HTMLReporter();
    vi.spyOn(reporter, 'writeReport').mockImplementation(() => {
      throw new Error('disk full');
    });

    await expect(reporter.onComplete(makeRunResult([makeDiff()]))).rejects.toThrow('disk full');
  });

  it('report includes AI analysis when present', () => {
    const reporter = new HTMLReporter();
    const result = makeRunResult([
      makeDiff({
        status: 'regression',
        diffPercentage: 3.2,
        aiAnalysis: {
          classification: 'regression',
          explanation: 'Button color changed from blue to red',
          severity: 'critical',
          confidence: 0.95,
          suggestedFix: 'Revert CSS change in button.css',
        },
      }),
    ]);
    const html = reporter.generateReport(result);

    expect(html).toContain('AI analysis');
    expect(html).toContain('This is advice. Pixels decide the result.');
    expect(html).toContain('Button color changed from blue to red');
    expect(html).toContain('Revert CSS change in button.css');
    expect(html).toContain('95%');
  });

  it('report escapes HTML in route paths', () => {
    const reporter = new HTMLReporter();
    const result = makeRunResult([
      makeDiff({ route: { path: '/page?q=<script>alert(1)</script>' } }),
    ]);
    const html = reporter.generateReport(result);

    // Should be escaped
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script>alert(1)</script>');
  });

  it('report includes timing footer', () => {
    const reporter = new HTMLReporter();
    const result = makeRunResult([makeDiff()]);
    const html = reporter.generateReport(result);

    expect(html).toContain('Completed in');
    expect(html).toContain('Discovery');
    expect(html).toContain('Render');
  });

  it('gives no verdict for a page that no model looked at', () => {
    const html = new HTMLReporter().generateReport(makeRunResult([], {
      judgements: [{ route: { path: '/late' }, viewport: 375, browser: 'chromium', pass: false, confidence: 0, issues: [], skipped: 'budget' }],
    }));
    expect(html).toContain('Not judged. The limit of model calls');
    expect(html).not.toContain('% confident');
  });

  it('report renders judgements section when judgements are present', () => {
    const reporter = new HTMLReporter();
    const result = makeRunResult([], {
      judgements: [
        {
          route: { path: '/pricing', label: 'Pricing' },
          viewport: 375,
          browser: 'chromium',
          pass: false,
          confidence: 0.9,
          issues: [
            {
              category: 'overflow',
              severity: 'critical',
              description: 'Card overflows horizontally',
            },
          ],
          withDesignReference: true,
          mode: 'dark',
          cropped: { shownHeight: 6000, pageHeight: 9200 },
        },
      ],
    });
    const html = reporter.generateReport(result);

    expect(html).toContain('at 375 px, chromium, dark');
    expect(html).toContain('The model saw the top 6,000 px of 9,200 px.');
    expect(html).toContain('id="judgements-section"');
    expect(html).toContain('Judge verdicts');
    expect(html).toContain('/pricing');
    expect(html).toContain('Card overflows horizontally');
  });

  it('says which mode a slow page was in', () => {
    const violations = [{ metric: 'lcp', actual: 3200, budget: 2500, unit: 'ms' }];
    const regressions = [{ metric: 'ttfb', previous: 400, current: 540, deltaPct: 0.35, unit: 'ms' }];
    const html = new HTMLReporter().generateReport(makeRunResult([], {
      perf: [
        { route: '/', viewport: 1440, browser: 'chromium', metrics: {}, violations, regressions },
        { route: '/', viewport: 1440, browser: 'chromium', mode: 'dark', metrics: {}, violations, regressions },
      ],
    }));
    const sizes = [...html.split('id="perf-section"')[1].matchAll(/<td[^>]*>(1440 px[^<]*)<\/td>/g)].map((m) => m[1]);
    expect(sizes).toEqual(['1440 px', '1440 px, dark', '1440 px', '1440 px, dark']);
  });

  it('adds search once the list is long, and shortcuts once there is something to review', () => {
    const passing = (count: number) => Array.from({ length: count }, (_, i) => makeDiff({ route: { path: `/page-${i}` } }));
    const short = new HTMLReporter().generateReport(makeRunResult(passing(8)));
    expect(short).not.toContain('id="route-search"');
    expect(short).not.toContain('data-action="keys"');

    const long = new HTMLReporter().generateReport(makeRunResult([
      ...passing(8),
      makeDiff({ route: { path: '/checkout' }, status: 'regression', diffPercentage: 40, currentImage: createTestPng(4, 4) }),
    ]));
    expect(long).toContain('id="route-search"');
    expect(long).toContain('aria-label="Search routes"');
    expect(long).toContain('data-route="/checkout"');
    expect(long).toContain('data-action="keys"');
  });

  it('renders 4-mode interactive comparison switcher with swipe and onion sliders when baseline and current images exist', () => {
    const png = createTestPng(12, 12, 200, 100, 50);
    const reporter = new HTMLReporter();
    const result = makeRunResult([
      makeDiff({
        status: 'regression',
        diffPercentage: 4.2,
        baselineImage: png,
        currentImage: png,
        diffImage: png,
      }),
    ]);
    const html = reporter.generateReport(result);

    expect(html).toContain('view-mode-toolbar');
    expect(html).toContain('data-view-mode="side-by-side"');
    expect(html).toContain('data-view-mode="swipe"');
    expect(html).toContain('data-view-mode="onion"');
    expect(html).toContain('data-view-mode="diff"');
    expect(html).toContain('swipe-slider');
    expect(html).toContain('onion-slider');
  });

  it('renders diff clusters inspector panel, Chroma SSIM / CW-SSIM metrics, and unsettled frame stability banner', () => {
    const png = createTestPng(16, 16, 255, 0, 0);
    const reporter = new HTMLReporter();
    const result = makeRunResult([
      makeDiff({
        status: 'regression',
        diffPercentage: 3.75,
        ssim: 0.942,
        baselineImage: png,
        currentImage: png,
        diffImage: png,
        redactedCount: 2,
        stability: {
          settled: false,
          attempts: 4,
          unstableRatio: 0.0145,
          motionClusters: [
            {
              id: 1,
              bbox: { x: 10, y: 20, width: 120, height: 48 },
              rawDiffPixels: 84,
              area: 5760,
              density: 0.0145,
              centroid: { x: 70, y: 44 },
            },
          ],
        },
        clusters: [
          {
            id: 1,
            bbox: { x: 40, y: 80, width: 64, height: 32 },
            rawDiffPixels: 512,
            area: 2048,
            density: 0.25,
            centroid: { x: 72, y: 96 },
            chromaSSIM: 0.612,
            cwSSIM: 0.784,
          },
        ],
      }),
    ]);
    const html = reporter.generateReport(result);

    expect(html).toContain('1 changed area');
    expect(html).toContain('<dt>Whole page SSIM</dt><dd>94.2%</dd>');
    expect(html).toContain('<dt>Hidden inputs</dt><dd>2 redacted</dd>');
    expect(html).toContain('stability-banner');
    expect(html).toContain('1.45% unstable pixels');
    expect(html).toContain('(10, 20, 120×48)');
    expect(html).toContain('clusters-panel');
    expect(html).toContain('Chroma SSIM');
    expect(html).toContain('CW-SSIM');
    expect(html).toContain('61.2%');
    expect(html).toContain('78.4%');
    expect(html).toContain('<dt>Position</dt><dd>40, 80</dd>');
    expect(html).toContain('<dt>Size</dt><dd>64×32 px</dd>');
    expect(html).toContain('toggle-bboxes-btn');
    expect(html).toContain('data-area="1"');
  });
});
