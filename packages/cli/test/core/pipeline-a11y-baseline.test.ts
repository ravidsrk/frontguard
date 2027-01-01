import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FrontguardConfig, Reporter, RunResult, ScreenshotResult } from '../../src/core/types.js';
import { comparisonExitCode } from '../../src/cli/exit-code.js';

const mocks = vi.hoisted(() => ({
  renderPages: vi.fn(),
  compareScreenshot: vi.fn(),
  storageConstructor: vi.fn(),
  init: vi.fn(),
  writeBaseline: vi.fn(),
  readManifest: vi.fn(),
  writeManifest: vi.fn(),
  readBaseline: vi.fn(),
  violations: [] as Array<{
    id: string;
    impact: string;
    description: string;
    help: string;
    helpUrl: string;
    nodes: [];
  }>,
  contextOptions: null as unknown,
  pageCalls: [] as string[],
  failUrls: [] as string[],
}));

vi.mock('../../src/render/playwright.js', () => ({ renderPages: mocks.renderPages }));
vi.mock('../../src/diff/pixel.js', async () => {
  const actual = await vi.importActual<typeof import('../../src/diff/pixel.js')>(
    '../../src/diff/pixel.js',
  );
  return { ...actual, compareScreenshot: mocks.compareScreenshot };
});
vi.mock('../../src/storage/git-orphan.js', () => ({
  GitOrphanStorage: class {
    constructor(...args: unknown[]) {
      mocks.storageConstructor(...args);
    }
    init = mocks.init;
    writeBaseline = mocks.writeBaseline;
    readManifest = mocks.readManifest;
    writeManifest = mocks.writeManifest;
    readBaseline = mocks.readBaseline;
  },
}));
vi.mock('../../src/utils/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  setLogLevel: vi.fn(),
}));
vi.mock('@axe-core/playwright', () => ({
  default: class {
    async analyze() {
      mocks.pageCalls.push('analyze');
      return { violations: mocks.violations, passes: [], incomplete: [] };
    }
  },
}));
vi.mock('playwright', () => ({
  chromium: {
    launch: async () => ({
      newContext: async (options: unknown) => {
        mocks.contextOptions = options;
        return {
          newPage: async () => ({
            goto: async (url: string, opts: { timeout: number }) => {
              mocks.pageCalls.push(`goto:${opts.timeout}`);
              if (mocks.failUrls.includes(url)) throw new Error('navigation \u001b[2mfailed\u001b[22m');
            },
            waitForSelector: async (selector: string, opts: { timeout: number }) => {
              mocks.pageCalls.push(`wait:${selector}:${opts.timeout}`);
            },
            click: async (selector: string, opts: { timeout: number }) => {
              mocks.pageCalls.push(`click:${selector}:${opts.timeout}`);
            },
            hover: async () => {},
            fill: async () => {},
            press: async () => {},
            keyboard: { press: async () => {} },
            waitForTimeout: async () => {},
          }),
          close: async () => {},
        };
      },
      close: async () => {},
    }),
  },
}));

import { logger } from '../../src/utils/logger.js';
import { runPipeline, updateBaselines } from '../../src/core/pipeline.js';
import { createAccessibilityPlugin } from '../../src/plugins/accessibility.js';
import { resultExitCode, verdict } from '../../src/report/verdict.js';

function screenshot(): ScreenshotResult {
  return {
    route: { path: '/' },
    viewport: 1440,
    browser: 'chromium',
    buffer: Buffer.from('valid-png'),
    domSnapshot: '<html></html>',
    consoleErrors: [],
    timestamp: Date.now(),
    duration: 10,
  };
}

function seriousViolation() {
  return {
    id: 'color-contrast',
    impact: 'serious',
    description: 'Insufficient contrast',
    help: 'Increase contrast',
    helpUrl: 'https://example.test/contrast',
    nodes: [] as [],
  };
}

function config(plugin?: { impact?: 'minor' | 'moderate' | 'serious' | 'critical'; failOnViolation?: boolean }): FrontguardConfig {
  return {
    version: 1,
    baseUrl: 'http://localhost:3000',
    routes: [{ path: '/' }],
    viewports: [1440],
    browsers: ['chromium'],
    threshold: 0.1,
    workers: 1,
    pageTimeout: 30_000,
    maxHeight: 5_000,
    ignore: [],
    smartRender: false,
    outputDir: '/tmp/frontguard-a11y-baseline-test',
    ...(plugin ? { plugins: [createAccessibilityPlugin(plugin)] } : {}),
  };
}

function reporter(): Reporter & { completed: ReturnType<typeof vi.fn> } {
  const completed = vi.fn<(result: RunResult) => void>();
  return {
    completed,
    onStageStart: vi.fn(),
    onStageProgress: vi.fn(),
    onStageComplete: vi.fn(),
    onComplete: completed,
    onError: vi.fn(),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.violations = [];
  mocks.contextOptions = null;
  mocks.pageCalls = [];
  mocks.failUrls = [];
  mocks.renderPages.mockResolvedValue([screenshot()]);
  mocks.init.mockResolvedValue(undefined);
  mocks.writeBaseline.mockResolvedValue(undefined);
  mocks.readManifest.mockResolvedValue(null);
  mocks.writeManifest.mockResolvedValue(undefined);
  mocks.readBaseline.mockResolvedValue(Buffer.from('baseline'));
  mocks.compareScreenshot.mockReturnValue({
    route: { path: '/' },
    viewport: 1440,
    browser: 'chromium',
    status: 'regression',
    diffPercentage: 4,
  });
});

describe('updateBaselines accessibility block', () => {
  it('refuses a pixel-clean write when a serious violation is at the cutoff', async () => {
    mocks.violations = [seriousViolation()];
    const output = reporter();

    await expect(
      updateBaselines(config({ impact: 'serious', failOnViolation: true }), output),
    ).rejects.toThrow(
      'Accessibility check failed: 1 violation(s) at or above the configured impact threshold: color-contrast. Baselines were not written.',
    );

    expect(mocks.init).toHaveBeenCalledExactlyOnceWith({ create: false });
    expect(mocks.writeBaseline).not.toHaveBeenCalled();
    expect(output.completed).toHaveBeenCalledOnce();
    const reported = output.completed.mock.calls[0][0] as RunResult;
    expect(reported.diffs[0]?.status).toBe('new');
    expect(reported.summary.regressions).toBe(0);
    expect(reported.baselineUpdate).toBeUndefined();
    expect(reported.baselineRefusal).toBe(
      'Accessibility check failed: 1 violation(s) at or above the configured impact threshold: color-contrast. Baselines were not written.',
    );
    expect(reported.accessibility?.[0]?.violations[0]?.id).toBe('color-contrast');
  });

  it('audits with the same auth, color scheme, height, wait, and actions as capture', async () => {
    mocks.renderPages.mockResolvedValue([
      {
        ...screenshot(),
        route: {
          path: '/account',
          colorScheme: 'dark' as const,
          waitForSelector: '#ready',
          actions: [{ type: 'click' as const, selector: '#open' }],
        },
      },
    ]);
    const cfg = config({ failOnViolation: true });
    cfg.auth = { storageState: 'state.json' };
    cfg.colorScheme = 'light';
    cfg.viewportHeight = 800;
    cfg.pageTimeout = 12_000;

    const result = await updateBaselines(cfg, reporter());

    expect(result.baselineUpdate).toBe(true);
    expect(mocks.contextOptions).toEqual({
      viewport: { width: 1440, height: 800 },
      storageState: 'state.json',
      colorScheme: 'dark',
    });
    expect(mocks.pageCalls).toEqual([
      'goto:12000',
      'wait:#ready:12000',
      'click:#open:12000',
      'analyze',
    ]);
  });

  it('writes when the violation is below the impact cutoff', async () => {
    mocks.violations = [seriousViolation()];

    const result = await updateBaselines(
      config({ impact: 'critical', failOnViolation: true }),
      reporter(),
    );

    expect(mocks.writeBaseline).toHaveBeenCalledOnce();
    expect(result.diffs[0]?.status).toBe('new');
    expect(result.summary.regressions).toBe(0);
  });

  it('writes a warning-only audit and keeps the pixel status', async () => {
    mocks.violations = [seriousViolation()];
    const output = reporter();

    const result = await updateBaselines(config({ impact: 'serious', failOnViolation: false }), output);

    expect(mocks.writeBaseline).toHaveBeenCalledOnce();
    expect(result.diffs[0]?.status).toBe('new');
    expect(result.accessibility?.[0]?.violations[0]?.id).toBe('color-contrast');
    expect(output.completed).toHaveBeenCalledWith(result);
  });

  it('refuses a write when an audit does not complete', async () => {
    mocks.renderPages.mockResolvedValue([
      screenshot(),
      { ...screenshot(), route: { path: '/account' } },
    ]);
    mocks.failUrls = ['http://localhost:3000/account'];
    const output = reporter();

    await expect(updateBaselines(config({ failOnViolation: true }), output)).rejects.toThrow(
      'Accessibility check failed: 1 audit(s) did not complete. Baselines were not written.',
    );

    expect(mocks.init).toHaveBeenCalledExactlyOnceWith({ create: false });
    expect(mocks.writeBaseline).not.toHaveBeenCalled();
    const reported = output.completed.mock.calls[0][0] as RunResult;
    expect(reported.baselineUpdate).toBeUndefined();
    expect(reported.baselineRefusal).toMatch(/audit\(s\) did not complete/);
    expect(reported.diffs.every((diff) => diff.status === 'new')).toBe(true);
  });

  it('writes when an audit errors and failOnViolation is off', async () => {
    mocks.failUrls = ['http://localhost:3000/'];

    const result = await updateBaselines(config({ failOnViolation: false }), reporter());

    expect(mocks.writeBaseline).toHaveBeenCalledOnce();
    expect(result.baselineUpdate).toBe(true);
    expect(result.diffs[0]?.status).toBe('new');
  });

  it('writes when the audit is clean', async () => {
    const result = await updateBaselines(config({ failOnViolation: true }), reporter());

    expect(mocks.writeBaseline).toHaveBeenCalledOnce();
    expect(result.diffs[0]?.status).toBe('new');
    expect(result.summary.regressions).toBe(0);
  });
});

describe('pixelmatch regression with an accessibility plugin', () => {
  it('compares and reports first, then fails for the violations', async () => {
    mocks.violations = [seriousViolation(), { ...seriousViolation(), id: 'image-alt' }, { ...seriousViolation(), id: 'region', impact: 'minor' }];
    const output = reporter();
    const afterRender = vi.fn();
    const cfg = config({ impact: 'serious', failOnViolation: true });
    cfg.plugins!.push({ name: 'later', afterRender });

    const result = await runPipeline(cfg, output);

    expect(output.completed).toHaveBeenCalledExactlyOnceWith(result);
    expect(afterRender).toHaveBeenCalledOnce();
    expect(result.diffs[0]?.status).toBe('regression');
    expect(result.accessibility?.[0]?.violations).toHaveLength(2);
    expect(result.accessibilityFailure).toBe(
      'Accessibility check failed: 2 violation(s) at or above the configured impact threshold: color-contrast, image-alt.',
    );
    expect(resultExitCode(result)).toBe(2);
    expect(verdict(result)).toBe('1 shot regressed and the accessibility check failed');
  });

  it('keeps the results of each capture mode apart', async () => {
    const shot = (mode: string): ScreenshotResult => ({ ...screenshot(), mode });
    mocks.renderPages.mockResolvedValue([shot('light'), shot('dark')]);
    mocks.violations = [seriousViolation()];
    const result = await runPipeline(config({}), reporter());
    expect(result.accessibility?.map((audit) => audit.mode)).toEqual(['light', 'dark']);

    // An audit of one mode says nothing about the other, also when `review --from` reads it back.
    const review = async (accessibility: unknown): Promise<void> => {
      const plugin = createAccessibilityPlugin({ failOnViolation: true });
      const metadata = new Map<string, unknown>([
        ['accessibility:require-complete', true],
        ['accessibility:offline', true],
        ['accessibility:offline-results', accessibility],
      ]);
      await plugin.afterRender!([shot('light'), shot('dark')], { config: config(), logger, metadata });
    };
    const clean = result.accessibility!.map((audit) => ({ ...audit, violations: [] }));
    await expect(review(clean)).resolves.toBeUndefined();
    await expect(review(clean.slice(0, 1))).rejects.toThrow('1 audit(s) missing');
  });

  it('keeps a pixel regression when the audit is clean', async () => {
    const result = await runPipeline(config({ impact: 'serious', failOnViolation: true }), reporter());

    expect(result.diffs[0]?.status).toBe('regression');
    expect(result.summary.regressions).toBe(1);
    expect(comparisonExitCode(result.summary)).toBe(1);
  });

  it('keeps a pixel regression when the audit errors', async () => {
    mocks.failUrls = ['http://localhost:3000/'];

    const result = await runPipeline(config({ failOnViolation: true }), reporter());

    expect(result.diffs[0]?.status).toBe('regression');
    expect(result.summary.regressions).toBe(1);
    expect(comparisonExitCode(result.summary)).toBe(1);
    expect(result.baselineUpdate).toBeUndefined();
  });

  it('says which audits did not finish', async () => {
    mocks.failUrls = ['http://localhost:3000/'];

    const result = await runPipeline(config({ failOnViolation: true }), reporter());

    expect(result.accessibilityIncomplete).toEqual([
      { route: '/', viewport: 1440, error: expect.stringContaining('navigation failed') },
    ]);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/1 of 1 audit\(s\) did not finish.*\/ @ 1440px/));
  });

  it('lists a violation beside a pixel regression without changing that status', async () => {
    mocks.violations = [seriousViolation()];

    const result = await runPipeline(config({ impact: 'serious', failOnViolation: false }), reporter());

    expect(result.diffs[0]?.status).toBe('regression');
    expect(result.summary.regressions).toBe(1);
    expect(result.accessibility?.[0]?.violations[0]?.id).toBe('color-contrast');
    expect(comparisonExitCode(result.summary)).toBe(1);
  });
});
