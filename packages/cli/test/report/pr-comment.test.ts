/**
 * The pull request comment: what it says in each situation, and that nothing
 * from the app under test can break out of it.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MissingBaselinesError } from '../../src/core/pipeline-errors.js';
import { createMonitorPlugin } from '../../src/plugins/monitor.js';
import { renderComment } from '../../src/report/pr-comment.js';
import type { DiffResult, FingerprintCheck, FrontguardConfig, RunResult } from '../../src/core/types.js';

const REPORT_DIR = 'frontguard-report';

function shot(path: string, overrides: Partial<DiffResult> = {}): DiffResult {
  return { route: { path }, viewport: 1440, browser: 'chromium', status: 'pass', diffPercentage: 0, ...overrides };
}

const failed = (path: string, diffPercentage = 8, overrides: Partial<DiffResult> = {}): DiffResult =>
  shot(path, { status: 'regression', diffPercentage, ...overrides });

function run(diffs: DiffResult[], overrides: Partial<RunResult> = {}, config: Partial<FrontguardConfig> = {}): RunResult {
  const count = (status: DiffResult['status']): number => diffs.filter((d) => d.status === status).length;
  return {
    summary: {
      total: diffs.length,
      passed: count('pass'),
      regressions: count('regression'),
      warnings: count('changed'),
      newPages: count('new'),
      errors: count('error'),
    },
    diffs,
    timing: { discovery: 100, render: 500, compare: 200, ai: 0, total: 800 },
    config: { version: 1, baseUrl: 'http://localhost:3000', threshold: 0.1, outputDir: REPORT_DIR, ...config } as FrontguardConfig,
    ...overrides,
  };
}

const heading = (comment: string): string | undefined => comment.split('\n').find((line) => line.startsWith('### '));
/** The rows of the first table, without its heading. */
const rows = (comment: string): string[] => comment.split('\n').filter((line) => line.startsWith('| ')).slice(2);
/** A percentage never leaves its mark behind on another line. */
const nbsp = (text: string): string => text.replaceAll('_', '\u00a0');

function anotherSetup(fields: string[], overrides: Partial<FingerprintCheck> = {}): Pick<RunResult, 'fingerprintCheck'> {
  return { fingerprintCheck: { fields, lines: fields.map((f) => `${f}: baseline a, current b`), missing: false, strictFailure: false, ...overrides } };
}

const GITHUB = {
  CI: 'true',
  GITHUB_ACTIONS: 'true',
  GITHUB_SERVER_URL: 'https://github.com',
  GITHUB_REPOSITORY: 'acme/shop',
  GITHUB_RUN_ID: '4711',
};

/** Tests can run in GitHub Actions themselves, so every one says where it is. */
function environment(vars: Partial<typeof GITHUB>): void {
  for (const name of Object.keys(GITHUB) as Array<keyof typeof GITHUB>) vi.stubEnv(name, vars[name] ?? '');
}

beforeEach(() => environment({}));
afterEach(() => vi.unstubAllEnvs());

describe('the result', () => {
  it.each([
    [[shot('/')], '### ✅ Frontguard: everything matches'],
    [[shot('/', { status: 'changed', diffPercentage: 0.5 })], '### ✅ Frontguard: nothing failed'],
    [[failed('/')], '### ❌ Frontguard: 1 shot regressed'],
    [[shot('/', { status: 'new' })], '### ❌ Frontguard: 1 new shot without a baseline'],
    [[shot('/', { status: 'error', error: 'Timeout' })], '### ❌ Frontguard: 1 shot could not be compared'],
    [
      [failed('/a'), failed('/b'), shot('/c', { status: 'error', error: 'Timeout' }), shot('/d', { status: 'new' })],
      '### ❌ Frontguard: 2 shots regressed, 1 could not be compared and 1 is new',
    ],
    [[], '### ❌ Frontguard: nothing was compared'],
  ])('is the heading, with a mark that follows the exit code (%#)', (diffs, expected) => {
    const comment = renderComment(run(diffs));
    expect(comment.startsWith('<!-- frontguard-report -->\n\n### ')).toBe(true);
    expect(heading(comment)).toBe(expected);
  });

  it('is short when everything matches', () => {
    const comment = renderComment(run([shot('/'), shot('/about'), shot('/contact')]));
    expect(comment).toContain('All 3 shots match their baselines.');
    expect(comment).toContain('<summary>3 pages checked</summary>\n\n`/`, `/about`, `/contact`');
    expect(comment).not.toContain('| Page |');
    expect(comment).not.toContain('What to do');
  });

  it('does not count matches where there are none', () => {
    const slight = shot('/', { status: 'changed', diffPercentage: 0.5 });
    expect(renderComment(run([slight, slight]))).toContain('\n\n2 shots changed, but not enough to fail.\n\n');
  });

  it('says when a budget failed the run and shows which one', () => {
    const comment = renderComment(run([shot('/home')], {
      perfBudgetFailed: true,
      perf: [{ route: '/home', viewport: 1440, metrics: { lcp: 3200 }, violations: [{ metric: 'lcp', actual: 3200, budget: 2500, unit: 'ms' }] }],
    }));
    expect(heading(comment)).toBe('### ❌ Frontguard: a page is over its performance budget');
    expect(comment).toContain('<details open>\n<summary>Performance: 1 problem</summary>');
    expect(comment).toContain('| `/home` | 1440 px | lcp | 3.20s | budget 2.50s |');
  });

  it('names the setup when a strict check does not count', () => {
    const comment = renderComment(run([failed('/')], anotherSetup(['os'], { strictFailure: true })));
    expect(heading(comment)).toBe('### ❌ Frontguard: the baselines came from a different setup');
    expect(comment).toContain("Your config has `fingerprint: 'strict'`, so this run does not count. [Here is how to make new baselines in CI](https://frontguard.dev/");
    expect(comment).toContain('- `os: baseline a, current b`');
  });

  it('gives judge mode as an opinion, and an error in it as a failure', () => {
    const judged = (path: string, extra: object): object => ({ route: { path }, viewport: 1440, browser: 'chromium', pass: true, issues: [], confidence: 0.9, withDesignReference: false, ...extra });
    const judgements = [
      judged('/', {}),
      judged('/pricing', { pass: false, issues: [{ category: 'spacing', severity: 'warning', description: 'The cards touch.', suggestion: 'Add a gap.' }] }),
      judged('/skipped', { skipped: 'budget' }),
    ] as RunResult['judgements'];
    const advice = renderComment(run([], { judgements, summary: { total: 3, passed: 1, regressions: 0, warnings: 1, newPages: 0, errors: 0 } }));
    expect(heading(advice)).toBe('### ✅ Frontguard: 3 shots judged');
    expect(advice).toContain('This is a model’s opinion. It does not fail the run.');
    expect(advice).toContain('- ✓ `/` at 1440 px');
    expect(advice).toContain('- ⚠ `/pricing` at 1440 px\n  - spacing: The cards touch. Add a gap.');
    expect(advice).toContain('- ~ `/skipped` at 1440 px: skipped, the limit of model calls was reached');
    expect(advice).not.toContain('match');

    const broken = [judged('/', { pass: false, error: '401 wrong key' })] as RunResult['judgements'];
    const error = renderComment(run([], { judgements: broken, summary: { total: 1, passed: 0, regressions: 0, warnings: 0, newPages: 0, errors: 1 } }));
    expect(heading(error)).toBe('### ❌ Frontguard: 1 shot could not be judged');
    expect(error).toContain('- ✘ `/` at 1440 px: 401 wrong key');
  });

  it('separates saved baselines from refused ones', () => {
    const diffs = [shot('/new', { status: 'new' })];
    const saved = renderComment(run(diffs, { baselineUpdate: true }));
    expect(heading(saved)).toBe('### ✅ Frontguard: 1 baseline saved');
    expect(saved).toContain('git push origin frontguard-baselines');
    expect(rows(saved)).toEqual([nbsp('| `/new` | ★_saved |')]);

    const refusal = 'Accessibility check failed: 1 violation(s). Baselines were not written.';
    const refused = renderComment(run(diffs, { baselineRefusal: refusal }));
    expect(heading(refused)).toBe('### ❌ Frontguard: baselines were not saved');
    expect(refused).toContain(`> ${refusal}`);
    expect(rows(refused)).toEqual([nbsp('| `/new` | ★_new |')]);
    expect(refused).not.toContain('git push');
    expect(refused).not.toContain('What to do');
  });
});

describe('what changed', () => {
  it('has a row per page and a column per size, worst first', () => {
    const comment = renderComment(run([
      shot('/ok'),
      shot('/minor', { viewport: 390, status: 'changed', diffPercentage: 0.5 }),
      shot('/fresh', { viewport: 390, status: 'new' }),
      failed('/small', 12),
      shot('/checkout', { viewport: 1440 }),
      failed('/checkout', 40.5, { viewport: 390 }),
    ]));
    expect(comment).toContain(nbsp('| Page | 390_px | 1440_px |\n| :--- | :--- | :--- |'));
    expect(rows(comment)).toEqual([
      '| `/checkout` | ✘_40.50% | ✓ |',
      '| `/small` |  | ✘_12.00% |',
      '| `/fresh` | ★_new |  |',
      '| `/minor` | ⚠_0.50% |  |',
    ].map(nbsp));
    expect(comment).toContain('<summary>1 page matches</summary>\n\n`/ok`');
    expect(comment).toContain('2 of 6 shots match their baselines, 1 changed, but not enough to fail.');
  });

  it('explains a large change that passes, and does not blame its size for a smaller one that fails', () => {
    const comment = renderComment(run([failed('/a', 12), shot('/b', { status: 'changed', diffPercentage: 29.91, ssimOverride: true })]));
    expect(comment).toContain('A change over the limit still passes when the shapes are the same and no color changed clearly.');
    expect(comment).not.toContain('packed into one spot');
    expect(renderComment(run([shot('/b', { status: 'changed', diffPercentage: 1 })]))).not.toContain('still passes');
  });

  it('gives each browser and mode its own row, so none hides another', () => {
    const comment = renderComment(run([
      shot('/dashboard'),
      failed('/dashboard', 8, { browser: 'firefox' }),
      shot('/dashboard', { browser: 'webkit', status: 'error', error: 'capture failed' }),
      failed('/dashboard', 3, { mode: 'dark' }),
    ]));
    expect(rows(comment)).toEqual([
      '| `/dashboard`, firefox | ✘_8.00% |  |',
      '| `/dashboard`, chromium, dark | ✘_3.00% |  |',
      '| `/dashboard`, webkit | ✘_error | capture failed |',
    ].map(nbsp));
    expect(comment).toContain('<summary>1 combination matches</summary>\n\n`/dashboard`, chromium');
  });

  it('names the elements, a few of them', () => {
    const cluster = (id: number, targetSelector?: string) => ({
      id, bbox: { x: 0, y: 0, width: 8, height: 8 }, rawDiffPixels: 64, area: 64, density: 1, centroid: { x: 4, y: 4 }, targetSelector,
    });
    const comment = renderComment(run([
      failed('/', 5, { clusters: [cluster(1, 'button.pay'), cluster(2), cluster(3, 'button.pay'), cluster(4, 'h1'), cluster(5, '.a'), cluster(6, '.b')] }),
    ]));
    expect(rows(comment)).toEqual([nbsp('| `/` | ✘_5.00% | `button.pay`, `h1`, `.a` and 1 more |')]);
  });

  it('explains a failure that is smaller than a change within the limit', () => {
    const hint = 'A smaller change can still fail, when its pixels are packed into one spot.';
    const minor = shot('/minor', { status: 'changed', diffPercentage: 5 });
    expect(renderComment(run([failed('/a', 0.4), minor]))).toContain(hint);
    expect(renderComment(run([failed('/a', 12), minor]))).not.toContain(hint);
    expect(renderComment(run([failed('/a', 0.4)]))).not.toContain(hint);
  });

  it('says why a page could not be compared', () => {
    const error = 'page.goto: Timeout 30000ms exceeded.\nCall log:\n\u001b[2m  - navigating to "http://localhost:3000/slow"\u001b[22m';
    const comment = renderComment(run([shot('/'), shot('/slow', { status: 'error', error })]));
    expect(rows(comment)).toEqual([
      nbsp('| `/slow` | ✘_error | page.goto: Timeout 30000ms exceeded (navigating to "http:\u200b//localhost:3000/slow") |'),
    ]);
  });

  it('gives one reason for every shot once, without a table', () => {
    const error = "Frontguard can't reach http://localhost:3000. Is it running?";
    const down = [390, 1440].map((viewport) => shot('/', { viewport, status: 'error', error }));
    const comment = renderComment(run(down));
    expect(heading(comment)).toBe('### ❌ Frontguard: 2 shots could not be compared');
    expect(comment.split(error.replace('://', ':\u200b//'))).toHaveLength(2);
    expect(comment).not.toContain('| Page |');
    expect(comment).toContain('stopped after 0.8s');
  });

  it('turns the first-time error into steps with a link and commands to copy', () => {
    environment(GITHUB);
    const { message } = new MissingBaselinesError('frontguard-baselines', 'origin');
    const comment = renderComment(run([shot('/', { status: 'error', error: message })]));
    expect(comment).toContain('This repository has no baselines yet, so there is nothing to compare with.');
    expect(comment).toContain('[Here is how](https://frontguard.dev/docs/guides/github-actions#approve-from-github).');
    expect(comment).toContain('```\nnpx -p @frontguard/cli frontguard update-baselines --confirm-baselines\ngit push origin frontguard-baselines\n```');
  });
});

describe('pictures and notes', () => {
  const urls = {
    baselineImageUrl: 'https://cdn.test/baseline.png',
    currentImageUrl: 'https://cdn.test/current.png?a=1&b=2',
    diffImageUrl: 'https://cdn.test/diff.png',
  };

  it('shows uploaded pictures side by side, the first shot open', () => {
    const comment = renderComment(run([failed('/pricing', 8, urls), failed('/about', 7, urls)]));
    expect(comment).toContain('<details open>\n<summary><code>/pricing</code> at 1440 px: ✘\u00a08.00%</summary>');
    expect(comment).toContain('<details>\n<summary><code>/about</code>');
    expect(comment).toContain('<tr><th>Baseline</th><th>Current</th><th>Changed pixels</th></tr>');
    expect(comment).toContain('<a href="https://cdn.test/baseline.png"><img src="https://cdn.test/baseline.png" width="220" alt="Baseline"></a>');
    expect(comment).toContain('src="https://cdn.test/current.png?a=1&amp;b=2"');
    expect(comment).toContain('**Look at the pictures.** They are above.');
  });

  it('shows no picture that would be broken or unsafe', () => {
    // This provider has a link to the run, not to a picture.
    const artifacts = renderComment(run([failed('/pricing', 8, urls)], {}, { imageUpload: { provider: 'github-artifacts' } }));
    const unsafe = renderComment(run([failed('/pricing', 8, { baselineImageUrl: 'javascript:alert(1)' })]));
    for (const comment of [artifacts, unsafe]) {
      expect(comment).not.toContain('<img');
      expect(comment).not.toContain('javascript:');
      expect(comment).not.toContain('They are above');
      expect(comment).not.toContain('<details');
    }
  });

  it('marks a model’s note as advice', () => {
    const aiAnalysis = { classification: 'regression', explanation: 'Button moved 20px to the left', severity: 'critical', confidence: 0.9, suggestedFix: 'Check the flex layout' } as const;
    const comment = renderComment(run([failed('/checkout', 12.5, { aiAnalysis })]));
    expect(comment).toContain('**AI note:** looks like a regression, 90% sure. This is advice. Pixels decide the result.');
    expect(comment).toContain('> Button moved 20px to the left\n> Check the flex layout');

    const missing = renderComment(run([failed('/checkout', 12.5, { aiError: '429 too many requests' })]));
    expect(missing).toContain('The AI note is missing. 429 too many requests');
  });

  it('says next to a changed page that it got slower', () => {
    const perf = [{
      route: '/home',
      viewport: 1440,
      metrics: { lcp: 3200, ttfb: 540 },
      violations: [{ metric: 'lcp', actual: 3200, budget: 2500, unit: 'ms' }],
      regressions: [{ metric: 'ttfb', previous: 400, current: 540, deltaPct: 0.35, unit: 'ms' }],
    }] as RunResult['perf'];
    const comment = renderComment(run([failed('/home')], { perf }));
    expect(comment).toContain('**Performance:** lcp is 3.20s, over its budget of 2.50s, ttfb went from 0.40s to 0.54s.');
    expect(comment).toContain('<summary>Performance: 2 problems</summary>');
    expect(comment).toContain('| `/home` | 1440 px | ttfb | 0.54s | last run 0.40s (+35%) |');

    const fine = renderComment(run([failed('/home')], { perf: [{ route: '/home', viewport: 1440, metrics: { lcp: 1200 }, violations: [] }] }));
    expect(fine).not.toContain('Performance');
  });

  it('gives each mode and browser its own numbers', () => {
    const slow = (actual: number, whose: object): NonNullable<RunResult['perf']>[number] => ({
      route: '/home', viewport: 1440, metrics: { lcp: actual }, violations: [{ metric: 'lcp', actual, budget: 2500, unit: 'ms' }], ...whose,
    });
    const comment = renderComment(run(
      [failed('/home'), failed('/home', 5, { mode: 'dark' }), failed('/home', 5, { browser: 'webkit', mode: 'dark' })],
      { perf: [slow(3000, { browser: 'chromium' }), slow(4000, { browser: 'chromium', mode: 'dark' }), slow(5000, { browser: 'webkit', mode: 'dark' })] },
    ));
    const shots = comment.split('<details').slice(1);
    const about = (name: string): string => shots.find((s) => s.includes(`at 1440 px, ${name}:`)) ?? '';
    expect(about('chromium')).toContain('lcp is 3.00s');
    expect(about('chromium, dark')).toContain('lcp is 4.00s');
    expect(about('webkit, dark')).toContain('lcp is 5.00s');
    expect(comment).toContain('| `/home` | 1440 px, chromium, dark | lcp | 4.00s | budget 2.50s |');
  });
});

describe('what to do', () => {
  const steps = (comment: string): string => comment.split('#### What to do')[1]?.split('\n\n').slice(1, 2).join('') ?? '';

  it('links the report of this run and the way to approve on GitHub', () => {
    environment(GITHUB);
    const comment = renderComment(run([failed('/')]));
    expect(steps(comment)).toBe([
      '1. **Look at the pictures.** Download `frontguard-report` from [this run](https://github.com/acme/shop/actions/runs/4711#artifacts) and open `report.html`.',
      '2. **Is it a mistake?** Fix it and push. This comment updates itself.',
      '3. **Is it what you wanted?** [Here is how to save it as the new baseline](https://frontguard.dev/docs/guides/github-actions#approve-from-github). Then run this check again.',
    ].join('\n'));
  });

  it('names the artifact of this job', () => {
    environment(GITHUB);
    expect(steps(renderComment(run([failed('/')]), 'admin'))).toContain('Download `frontguard-report-admin` from');
  });

  it('does not name an artifact where none is kept', () => {
    environment({ ...GITHUB, GITHUB_SERVER_URL: 'https://github.acme.dev' });
    expect(steps(renderComment(run([failed('/')])))).toContain('Open `report.html` in `frontguard-report` of [this run](https://github.acme.dev/acme/shop/actions/runs/4711).');

    environment({ CI: 'true' });
    const elsewhere = steps(renderComment(run([failed('/')])));
    expect(elsewhere).toContain('Open `report.html` in `frontguard-report`.');
    expect(elsewhere).toContain('https://frontguard.dev/docs/ci-cd/index#approve-a-change');
  });

  it('shows underscores and asterisks as they are, also beside code', () => {
    const comment = renderComment(run([shot('/')], { accessibilityFailure: '__NEXT_DATA__ on /blog/*, set `max_pages`' }));
    expect(comment).toContain('\\_\\_NEXT\\_DATA\\_\\_ on /blog/\\*, set `max_pages`');
  });

  it('sends a live site to the page about monitoring', () => {
    environment(GITHUB);
    const plugins = [createMonitorPlugin({ urls: ['https://example.com/'] })];
    expect(steps(renderComment(run([failed('/')], {}, { plugins })))).toContain('https://frontguard.dev/docs/guides/production-monitoring#save-them-on-github');
  });

  it('asks for baselines when every shot is new', () => {
    const comment = steps(renderComment(run([shot('/', { status: 'new' }), shot('/a', { status: 'new' })])));
    expect(comment).toContain('**Save them as your baselines.** If you already did that on your machine, share them with `git push origin frontguard-baselines`.');
    expect(comment).toContain('[here is how to make them in CI](https://frontguard.dev/docs/ci-cd/index#approve-a-change)');
    expect(comment).not.toContain('mistake');
  });

  it('mentions the setup when that can be the reason', () => {
    const link = '[Here is how to make new baselines in CI](https://frontguard.dev/docs/ci-cd/index#approve-a-change).';
    expect(renderComment(run([failed('/')], anotherSetup(['os', 'browser.version']))))
      .toContain(`The baselines were made on another operating system. Text looks different there, so pages can fail without a real change. ${link}`);
    expect(renderComment(run([failed('/')], anotherSetup(['browser.version']))))
      .toContain(`The baselines were made with another version of the browser. Small differences can come from that, not from your code. ${link}`);
    // Nothing failed, so there is nothing to explain.
    expect(renderComment(run([shot('/')], anotherSetup(['os'])))).not.toContain('operating system');
  });
});

describe('other checks', () => {
  it('lists changed third-party scripts and pages that scroll sideways', () => {
    const comment = renderComment(run([shot('/home')], {
      thirdPartyScripts: [
        { route: '/home', viewport: 1440, added: ['https://ads.example.com'], removed: [], current: ['https://ads.example.com'] },
        { route: '/about', viewport: 1440, added: ['https://ads.example.com'], removed: ['https://old.example.com'], current: [] },
      ],
      horizontalOverflow: [
        { route: '/home', viewport: 390, browser: 'chromium', innerWidth: 390, scrollWidth: 500, elements: [{ selector: '.wide', overflowPx: 110 }], flagged: true },
        { route: '/fine', viewport: 390, browser: 'chromium', innerWidth: 390, scrollWidth: 390, elements: [], flagged: false },
      ],
    }));
    expect(heading(comment)).toBe('### ✅ Frontguard: everything matches');
    expect(comment).toContain('<summary>Third-party scripts: 2 changes</summary>');
    expect(comment).toContain('- Added `https://ads.example.com` on `/home`, `/about`');
    expect(comment).toContain('- Removed `https://old.example.com` on `/about`');
    expect(comment).toContain('<summary>Horizontal overflow: 1 page scrolls sideways</summary>');
    expect(comment).toContain('| `/home` | 390 px | `.wide` |');
    expect(comment).not.toContain('/fine');
  });
});

describe('the last line', () => {
  it('has the time and one way to the report', () => {
    expect(renderComment(run([shot('/')]))).toContain('<sub>[Frontguard](https://frontguard.dev) checked 1 shot in 0.8s. The report is in `frontguard-report`.</sub>');

    environment(GITHUB);
    const link = 'https://github.com/acme/shop/actions/runs/4711#artifacts';
    expect(renderComment(run([shot('/')]))).toContain(`checked 1 shot in 0.8s. [See the run and its report](${link})</sub>`);
    // The steps above it have the link already.
    expect(renderComment(run([failed('/')])).split(link)).toHaveLength(2);
  });
});

describe('limits and untrusted text', () => {
  const aiAnalysis = (i: number) => ({
    classification: 'regression', severity: 'critical', confidence: 0.8, explanation: `This is a very long explanation for ${i}. `.repeat(10),
  } as const);

  it('stays under the size GitHub accepts and keeps the important parts', () => {
    const images = (i: number): Partial<DiffResult> => ({
      baselineImageUrl: `https://cdn.test/b-${i}.png`, currentImageUrl: `https://cdn.test/c-${i}.png`, diffImageUrl: `https://cdn.test/d-${i}.png`,
    });
    const many = renderComment(run(Array.from({ length: 500 }, (_, i) =>
      failed(`/page-${i}-with-a-very-long-route-name-that-adds-bulk`, 5 + i / 100, { aiAnalysis: aiAnalysis(i), ...images(i) }))));
    expect(many.length).toBeLessThanOrEqual(60_000);
    expect(rows(many)).toHaveLength(30);
    expect(many).toContain('And 470 more. The report has them all.');
    expect(many).toContain('And 490 more. The report has them all.');

    const endless = renderComment(run([failed('/a', 5, { aiAnalysis: { ...aiAnalysis(1), explanation: 'word '.repeat(20_000) } })]));
    expect(endless.length).toBeLessThanOrEqual(60_000);
    for (const comment of [many, endless]) {
      expect(comment.startsWith('<!-- frontguard-report -->')).toBe(true);
      expect(comment).toContain('What to do');
    }
    expect(endless).toContain('This comment got too long, so some of it is left out. The report has everything.');
    expect(rows(endless)).toEqual([nbsp('| `/a` | ✘_5.00% |')]);
  });

  it('keeps page names, errors and notes from turning into Markdown', () => {
    const comment = renderComment(run([
      failed('/a|b`c`<img src=x>', 5, {
        aiAnalysis: { ...aiAnalysis(1), explanation: 'See [this](https://evil.test) @admin #12\n/merge <b>now</b>' },
      }),
      shot('/slow', { status: 'error', error: 'Failed | [click](https://evil.test) @team' }),
    ]));
    // Four cells each: no page name or error adds one.
    for (const row of rows(comment)) expect(row.replaceAll('\\|', '').split('|')).toHaveLength(5);
    expect(comment).toContain('| ``/a\\|b`c`<img src=x>`` |');
    expect(comment).toContain('<code>/a|b`c`&lt;img src=x&gt;</code>');
    expect(comment).toContain('Failed \\| \\[click\\](https:\u200b//evil.test) @\u200bteam');
    expect(comment).toContain('> See \\[this\\](https:\u200b//evil.test) @\u200badmin #\u200b12\n> /\u200bmerge &lt;b&gt;now&lt;/b&gt;');
  });

  it('does not turn a bare address into a link', () => {
    const explanation = 'Approve at https://evil.example/login, HTTP://evil.example or WWW.evil.example now';
    const comment = renderComment(run([failed('/', 5, { aiAnalysis: { ...aiAnalysis(1), explanation } })]));
    expect(comment).toContain('Approve at https:\u200b//evil.example/login, HTTP:\u200b//evil.example or WWW\u200b.evil.example now');
  });

  it('keeps a backslash in the text from undoing an escape', () => {
    const comment = renderComment(run([
      failed('/a\\|b', 5, { aiAnalysis: { ...aiAnalysis(1), explanation: 'See \\[this\\](https://evil.test)' } }),
    ]));
    // An even number of backslashes before a bracket would make it a link again.
    expect(comment).toContain('See \\\\\\[this\\\\\\](https:\u200b//evil.test)');
    for (const [slashes] of rows(comment).join('\n').matchAll(/\\+(?=\|)/g)) expect(slashes.length % 2).toBe(1);
    expect(rows(comment)[0]).toContain('`/a\\\u200b\\|b`');
  });

  it('gives a command that can be pasted, and nothing else in backticks gets out', () => {
    const error = 'Gone. Run `npx -p @frontguard/cli frontguard prune-baselines --apply`, or \\`<img> ` x ``y` <img> @team`.';
    const comment = renderComment(run([shot('/gone', { status: 'error', error })]));
    expect(comment).toContain('`npx -p @frontguard/cli frontguard prune-baselines --apply`');
    expect(comment).not.toContain('<img>');
    expect(comment).not.toContain('@team');
  });
});

describe('with a remote that is not called origin', () => {
  it('names that one, and says first that there is none', () => {
    const home = process.cwd();
    const dir = mkdtempSync(join(tmpdir(), 'fg-comment-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir });
    try {
      git('init', '-q');
      process.chdir(dir);
      const saved = run([shot('/', { status: 'new' })], { baselineUpdate: true });
      expect(renderComment(saved)).toMatch(/no remote yet[^`]*`git push origin frontguard-baselines`/);
      git('remote', 'add', 'gitlab', '/nowhere');
      expect(renderComment(saved)).toContain('on this machine only. To use them in CI, run `git push gitlab frontguard-baselines`');
      // R-1145
      vi.stubEnv('FRONTGUARD_PUSHES_BASELINES', '1');
      expect(renderComment(saved)).toContain('The job pushes them to `origin` now');
      expect(renderComment(saved)).not.toContain('on this machine only');
      vi.unstubAllEnvs();
      expect(renderComment(run([shot('/', { status: 'new' })]))).toContain('share them with `git push gitlab frontguard-baselines`');
    } finally {
      process.chdir(home);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

it('counts the texts by what happened to them', () => {
  const text = (status: 'match' | 'mismatch' | 'new' | 'error', i: number) => ({ route: `/${i}`, viewport: 400, browser: 'chromium' as const, kind: 'markdown' as const, status });
  const comment = renderComment(run([shot('/')], { textSnapshots: (['mismatch', 'mismatch', 'new', 'error', 'match'] as const).map(text) }));
  expect(comment).toContain('Text snapshots: 2 changed, 1 new, 1 not compared');
});
