import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test as playwrightTest, type TestInfo } from '@playwright/test';
import { PNG } from 'pngjs';
import { loadLazyInPage } from '../../cli/src/render/page-scripts.js';
import { visualTest, expectVisual } from '../src/index.js';
import {
  DEFAULT_FREEZE_TIMESTAMP,
  DEFAULT_SENSITIVE_SELECTORS,
  matchesBlockedUrl,
} from '../src/visual-test.js';

// File permissions do not stop root, so one path is refused here instead.
const unreadable = vi.hoisted(() => ({ path: '' }));
vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>();
  const readFileSync = ((file: string, ...rest: []) => {
    if (unreadable.path !== '' && file === unreadable.path) {
      throw Object.assign(new Error(`EACCES: permission denied, open '${file}'`), { code: 'EACCES' });
    }
    return real.readFileSync(file, ...rest);
  }) as typeof real.readFileSync;
  return { ...real, readFileSync };
});

const TEST_BASELINE_DIR = '__test_visual_baselines__';

/** Create a solid-color PNG buffer */
function createPNG(
  width: number,
  height: number,
  color: [number, number, number, number] = [255, 0, 0, 255]
): Buffer {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      png.data[idx] = color[0];
      png.data[idx + 1] = color[1];
      png.data[idx + 2] = color[2];
      png.data[idx + 3] = color[3];
    }
  }
  return PNG.sync.write(png);
}

/** What ran in the page, without the call that loads lazy pictures before every full-page shot. */
const callsForMasks = (page: { evaluate: ReturnType<typeof vi.fn> }) =>
  page.evaluate.mock.calls.filter(([script]) => script !== loadLazyInPage && !/data-frontguard-held|(show|hideShown)(Hidden)?PartsInPage|document\.styleSheets\]/.test(String(script)));

/** Create a mock Playwright Page object */
function createMockPage(
  screenshotBuffer: Buffer,
  viewport = { width: 1280, height: 720 },
  browserName = 'chromium'
) {
  return {
    screenshot: vi.fn().mockResolvedValue(screenshotBuffer),
    viewportSize: vi.fn().mockReturnValue(viewport),
    context: vi.fn().mockReturnValue({
      browser: vi.fn().mockReturnValue({
        browserType: vi.fn().mockReturnValue({ name: vi.fn().mockReturnValue(browserName) }),
      }),
    }),
    addInitScript: vi.fn().mockResolvedValue(undefined),
    reload: vi.fn().mockResolvedValue(undefined),
    clock: { setFixedTime: vi.fn().mockResolvedValue(undefined) },
    evaluate: vi.fn().mockResolvedValue(undefined),
  } as any;
}

/** Recursively remove directory */
function rmDir(dir: string) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // ignore
  }
}

function createTestInfo(testId: string, projectName = 'desktop'): TestInfo {
  return {
    file: '/repo/tests/checkout.spec.ts',
    project: {
      name: projectName,
      testDir: '/repo/tests',
      use: { browserName: 'chromium' },
    },
    testId,
    title: 'renders checkout',
    titlePath: ['checkout.spec.ts', 'checkout', 'renders checkout'],
  } as TestInfo;
}

describe('visualTest', () => {
  const origCI = process.env.CI;

  beforeEach(() => {
    rmDir(TEST_BASELINE_DIR);
    // Clear env vars so local baseline creation tests stay deterministic even in CI
    delete process.env.FRONTGUARD_UPDATE;
    delete process.env.CI;
  });

  afterEach(() => {
    rmDir(TEST_BASELINE_DIR);
    if (origCI === undefined) delete process.env.CI;
    else process.env.CI = origCI;
    delete process.env.FRONTGUARD_UPDATE;
    vi.restoreAllMocks();
  });

  it('saves no baseline that is too large to compare later', async () => {
    const tall = Buffer.from(createPNG(10, 10));
    tall.writeUInt32BE(60_199, 20);
    await expect(visualTest(createMockPage(tall), 'tall', { baselineDir: TEST_BASELINE_DIR })).rejects.toThrow('fullPage: false');
    expect(fs.existsSync(TEST_BASELINE_DIR) ? fs.readdirSync(TEST_BASELINE_DIR, { recursive: true }).filter((f) => String(f).endsWith('.png')) : []).toEqual([]);
  });

  it('first run creates a new baseline', async () => {
    const img = createPNG(100, 100, [128, 128, 128, 255]);
    const page = createMockPage(img);

    const result = await visualTest(page, 'test-page', {
      baselineDir: TEST_BASELINE_DIR,
    });

    expect(result.passed).toBe(true);
    expect(result.isNewBaseline).toBe(true);
    expect(result.diffPercentage).toBe(0);

    // Baseline and current files should exist
    expect(fs.existsSync(result.baselinePath)).toBe(true);
    expect(fs.existsSync(result.currentPath)).toBe(true);
  });

  it('second run with same image passes', async () => {
    const img = createPNG(100, 100, [128, 128, 128, 255]);
    const page = createMockPage(img);

    // First run — creates baseline
    await visualTest(page, 'same-test', { baselineDir: TEST_BASELINE_DIR });

    // Second run — should pass
    const result = await visualTest(page, 'same-test', {
      baselineDir: TEST_BASELINE_DIR,
    });

    expect(result.passed).toBe(true);
    expect(result.isNewBaseline).toBe(false);
    expect(result.diffPercentage).toBe(0);
    expect(result.ssim).toBeCloseTo(1, 1);
  });

  it('second run with different image fails', async () => {
    const img1 = createPNG(100, 100, [255, 0, 0, 255]);
    const img2 = createPNG(100, 100, [0, 0, 255, 255]);

    const page1 = createMockPage(img1);
    const page2 = createMockPage(img2);

    // First run — creates baseline with red
    await visualTest(page1, 'diff-test', { baselineDir: TEST_BASELINE_DIR });

    // Second run — compare with blue
    const result = await visualTest(page2, 'diff-test', {
      baselineDir: TEST_BASELINE_DIR,
    });

    expect(result.passed).toBe(false);
    expect(result.isNewBaseline).toBe(false);
    expect(result.diffPercentage).toBeGreaterThan(0.5);
    expect(result.diffPath).toBeDefined();
    expect(fs.existsSync(result.diffPath!)).toBe(true);
  });

  it('reports a missing AI key on the result and warns once', async () => {
    const saved = { ...process.env };
    for (const k of ['FRONTGUARD_OPENAI_KEY', 'OPENAI_API_KEY']) delete process.env[k];
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { resetAIWarnings } = await import('../src/ai.js');
      resetAIWarnings();
      await visualTest(createMockPage(createPNG(50, 50, [255, 0, 0, 255])), 'ai-error', { baselineDir: TEST_BASELINE_DIR });
      const page = createMockPage(createPNG(50, 50, [0, 0, 255, 255]));
      const first = await visualTest(page, 'ai-error', { baselineDir: TEST_BASELINE_DIR, ai: true });
      const second = await visualTest(page, 'ai-error', { baselineDir: TEST_BASELINE_DIR, ai: true });

      expect(first.passed).toBe(false);
      expect(first.ai).toBeUndefined();
      expect(first.aiError).toMatchObject({ provider: 'openai', kind: 'config' });
      expect(second.aiError?.kind).toBe('config');
      // The two others say why the check failed.
      const warned = warn.mock.calls.map(([text]) => String(text));
      expect(warned.filter((text) => !text.includes('Visual regression detected'))).toHaveLength(1);
      expect(warned).toHaveLength(3);
    } finally {
      process.env = saved;
    }
  });

  it('does not call the model when pixels pass', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const img = createPNG(50, 50, [10, 10, 10, 255]);
    await visualTest(createMockPage(img), 'ai-pass', { baselineDir: TEST_BASELINE_DIR });
    const result = await visualTest(createMockPage(img), 'ai-pass', { baselineDir: TEST_BASELINE_DIR, ai: true });
    expect(result.passed).toBe(true);
    expect(result.aiError).toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('update mode overwrites baseline', async () => {
    const img1 = createPNG(100, 100, [255, 0, 0, 255]);
    const img2 = createPNG(100, 100, [0, 0, 255, 255]);

    const page1 = createMockPage(img1);
    const page2 = createMockPage(img2);

    // First run — creates red baseline
    await visualTest(page1, 'update-test', { baselineDir: TEST_BASELINE_DIR });

    // Second run with update=true — overwrites with blue
    const result = await visualTest(page2, 'update-test', {
      baselineDir: TEST_BASELINE_DIR,
      update: true,
    });

    expect(result.passed).toBe(true);
    expect(result.isNewBaseline).toBe(true);

    // Baseline should now be the blue image
    const baseline = fs.readFileSync(result.baselinePath);
    const png = PNG.sync.read(baseline);
    expect(png.data[0]).toBe(0); // R=0 (blue)
    expect(png.data[2]).toBe(255); // B=255
  });

  it('FRONTGUARD_UPDATE env var triggers update', async () => {
    const img1 = createPNG(100, 100, [255, 0, 0, 255]);
    const img2 = createPNG(100, 100, [0, 255, 0, 255]);

    const page1 = createMockPage(img1);
    const page2 = createMockPage(img2);

    // Create baseline
    await visualTest(page1, 'env-update', { baselineDir: TEST_BASELINE_DIR });

    // Set env var
    process.env.FRONTGUARD_UPDATE = '1';

    const result = await visualTest(page2, 'env-update', {
      baselineDir: TEST_BASELINE_DIR,
    });

    expect(result.passed).toBe(true);
    expect(result.isNewBaseline).toBe(true);
  });

  it(
    'does not overwrite or pass when an existing baseline cannot be read',
    async () => {
      const baselineImage = createPNG(100, 100, [255, 0, 0, 255]);
      const currentImage = createPNG(100, 100, [0, 0, 255, 255]);
      const first = await visualTest(createMockPage(baselineImage), 'read-error', {
        baselineDir: TEST_BASELINE_DIR,
      });
      unreadable.path = first.baselinePath;

      let operationError: unknown;
      let result: Awaited<ReturnType<typeof visualTest>> | undefined;
      try {
        result = await visualTest(createMockPage(currentImage), 'read-error', {
          baselineDir: TEST_BASELINE_DIR,
        });
      } catch (error) {
        operationError = error;
      } finally {
        unreadable.path = '';
      }

      expect(operationError).toMatchObject({ code: 'EACCES' });
      expect(result).toBeUndefined();
      expect(fs.readFileSync(first.baselinePath)).toEqual(baselineImage);
    }
  );

  it('uses page.clock.setFixedTime when freezeTime is set (works on loaded page)', async () => {
    const img = createPNG(50, 50, [128, 128, 128, 255]);
    const page = createMockPage(img);

    await visualTest(page, 'freeze-test', {
      baselineDir: TEST_BASELINE_DIR,
      freezeTime: 1700000000000,
    });

    // Prefer the clock API which actually freezes time on an already-loaded
    // page; the old init-script approach was a no-op for the page under test.
    expect(page.clock.setFixedTime).toHaveBeenCalledTimes(1);
    expect(page.clock.setFixedTime).toHaveBeenCalledWith(1700000000000);
    expect(page.addInitScript).not.toHaveBeenCalled();
  });

  it('falls back to addInitScript + reload when page.clock is unavailable', async () => {
    const img = createPNG(50, 50, [128, 128, 128, 255]);
    const page = createMockPage(img);
    // Simulate an older Playwright without the clock API.
    delete page.clock;

    await visualTest(page, 'freeze-fallback', {
      baselineDir: TEST_BASELINE_DIR,
      freezeTime: 1700000000000,
    });

    expect(page.addInitScript).toHaveBeenCalledTimes(1);
    const scriptArg = page.addInitScript.mock.calls[0][0];
    expect(scriptArg).toContain('1700000000000');
    // Reload makes the injected script take effect on the current page.
    expect(page.reload).toHaveBeenCalledTimes(1);
  });

  it('calls evaluate for mask selectors and cleans up in finally', async () => {
    const img = createPNG(50, 50, [128, 128, 128, 255]);
    const page = createMockPage(img);

    await visualTest(page, 'mask-test', {
      baselineDir: TEST_BASELINE_DIR,
      mask: ['.ad-banner', '#timestamp'],
    });

    const calls = callsForMasks(page);
    expect(calls).toHaveLength(2);
    const evalArgs = calls[0];
    expect(evalArgs[1]).toEqual(['.ad-banner', '#timestamp']);
  });

  it('calls evaluate for mask regions and cleans up in finally', async () => {
    const img = createPNG(50, 50, [128, 128, 128, 255]);
    const page = createMockPage(img);

    await visualTest(page, 'region-test', {
      baselineDir: TEST_BASELINE_DIR,
      maskRegions: [{ x: 10, y: 10, width: 50, height: 50 }],
    });

    // Cover, lift over open dialogs, clean up.
    expect(callsForMasks(page)).toHaveLength(3);
  });

  it('respects custom threshold', async () => {
    const img1 = createPNG(10, 10, [128, 128, 128, 255]);
    // Create image with ~10% diff
    const png2 = new PNG({ width: 10, height: 10 });
    for (let y = 0; y < 10; y++) {
      for (let x = 0; x < 10; x++) {
        const idx = (y * 10 + x) * 4;
        // First row is different
        const c = y === 0 ? [255, 0, 0, 255] : [128, 128, 128, 255];
        png2.data[idx] = c[0];
        png2.data[idx + 1] = c[1];
        png2.data[idx + 2] = c[2];
        png2.data[idx + 3] = c[3];
      }
    }
    const img2 = PNG.sync.write(png2);

    const page1 = createMockPage(img1);
    const page2 = createMockPage(img2);

    // Create baseline
    await visualTest(page1, 'threshold-test', { baselineDir: TEST_BASELINE_DIR });

    // With default threshold (1%) should fail
    const result1 = await visualTest(page2, 'threshold-test', {
      baselineDir: TEST_BASELINE_DIR,
      threshold: 0.01,
    });
    expect(result1.passed).toBe(false);

    // With high threshold (50%) should pass
    const result2 = await visualTest(page2, 'threshold-test', {
      baselineDir: TEST_BASELINE_DIR,
      threshold: 0.5,
    });
    expect(result2.passed).toBe(true);
  });

  it('includes viewport in baseline key', async () => {
    const img = createPNG(50, 50, [128, 128, 128, 255]);
    const page = createMockPage(img, { width: 1920, height: 1080 });

    const result = await visualTest(page, 'viewport-test', {
      baselineDir: TEST_BASELINE_DIR,
    });

    expect(result.baselinePath).toContain('1920x1080');
  });

  it('scopes readable baseline paths by every available Playwright identity', async () => {
    const img = createPNG(50, 50, [128, 128, 128, 255]);
    const testInfo = vi.spyOn(playwrightTest, 'info');

    testInfo.mockReturnValue(createTestInfo('test-a'));
    const base = await visualTest(createMockPage(img), 'checkout', {
      baselineDir: TEST_BASELINE_DIR,
    });

    testInfo.mockReturnValue(createTestInfo('test-b'));
    const otherTest = await visualTest(createMockPage(img), 'checkout', {
      baselineDir: TEST_BASELINE_DIR,
    });

    testInfo.mockReturnValue(createTestInfo('test-a', 'mobile'));
    const otherProject = await visualTest(createMockPage(img), 'checkout', {
      baselineDir: TEST_BASELINE_DIR,
    });

    testInfo.mockReturnValue(createTestInfo('test-a'));
    const otherBrowser = await visualTest(
      createMockPage(img, { width: 1280, height: 720 }, 'firefox'),
      'checkout',
      { baselineDir: TEST_BASELINE_DIR }
    );

    const otherCaller = await visualTest(createMockPage(img), 'checkout/summary', {
      baselineDir: TEST_BASELINE_DIR,
    });
    const otherViewport = await visualTest(createMockPage(img, { width: 390, height: 844 }), 'checkout', {
      baselineDir: TEST_BASELINE_DIR,
    });

    const paths = [
      base.baselinePath,
      otherTest.baselinePath,
      otherProject.baselinePath,
      otherBrowser.baselinePath,
      otherCaller.baselinePath,
      otherViewport.baselinePath,
    ];
    expect(new Set(paths).size).toBe(paths.length);

    const readablePath = path.basename(base.baselinePath);
    expect(readablePath).toContain('renders-checkout');
    expect(readablePath).toContain('desktop');
    expect(readablePath).toContain('chromium');
    expect(readablePath).toContain(process.platform);
    expect(readablePath).toContain('checkout');
    expect(readablePath).toContain('1280x720');
  });

  it('expectVisual resolves when visualTest passes and throws on regression', async () => {
    const img1 = createPNG(20, 20, [128, 128, 128, 255]);
    const img2 = createPNG(20, 20, [255, 0, 0, 255]);

    const res = await expectVisual(createMockPage(img1), 'expect-visual', {
      baselineDir: TEST_BASELINE_DIR,
    });
    expect(res.passed).toBe(true);

    await expect(
      expectVisual(createMockPage(img2), 'expect-visual', {
        baselineDir: TEST_BASELINE_DIR,
      })
    ).rejects.toThrow(/Visual regression detected for "expect-visual": .+% diff\./);

    // R-999 to R-1001: a baseline that is made on another system does not count in CI.
    const big = createPNG(200, 200, [255, 255, 255, 255]);
    const dot = createPNG(200, 200, [255, 255, 255, 255]);
    const spot = PNG.sync.read(dot);
    for (let y = 0; y < 12; y++) for (let x = 0; x < 12; x++) spot.data.fill(0, (y * 200 + x) * 4, (y * 200 + x) * 4 + 3);
    await visualTest(createMockPage(big), 'said', { baselineDir: TEST_BASELINE_DIR });
    const said = async (png: Buffer) => (await visualTest(createMockPage(png), 'said', { baselineDir: TEST_BASELINE_DIR })).message!.split('\n');
    expect(await said(PNG.sync.write(spot))).toEqual([
      expect.stringMatching(/^Visual regression detected for "said": 0\.\d+% diff, packed into one spot: \d+ of 256 pixels in a 16×16 square \(limit 64\)\.$/),
      'If the change is meant, run this test with FRONTGUARD_UPDATE=1 to keep it.',
      expect.stringMatching(/^Difference: .*\.png$/),
    ]);
    process.env.CI = 'true';
    const [what, keep] = await said(createPNG(200, 200, [0, 0, 0, 255]));
    expect(what).toBe('Visual regression detected for "said": 100.00% diff.');
    expect(keep).toMatch(/^If the change is meant, run this test once in CI with FRONTGUARD_UPDATE=1 and commit the baseline from that run\. This is (Linux|macOS|Windows),/);
  });

  // R-1006
  it('names an option that it does not have, once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const page = createMockPage(createPNG(20, 20, [1, 2, 3, 255]));
    for (let i = 0; i < 2; i++) await visualTest(page, 'typo', { baselineDir: TEST_BASELINE_DIR, treshold: 0.5, threshold: 0.1 } as never);
    expect(warn.mock.calls.flat().filter((text) => String(text).includes('has no option'))).toEqual([expect.stringMatching(/no option "treshold", so it does nothing\. It has: threshold, /)]);
    warn.mockRestore();
  });

  it('captures component-scoped screenshot when selector option is provided', async () => {
    const pageImg = createPNG(100, 100, [255, 0, 0, 255]);
    const componentImg = createPNG(40, 20, [0, 255, 0, 255]);
    const page = createMockPage(pageImg);
    const locatorScreenshot = vi.fn().mockResolvedValue(componentImg);
    page.locator = vi.fn().mockReturnValue({
      first: () => ({ screenshot: locatorScreenshot }),
    });

    const result = await visualTest(page, 'component-card', {
      baselineDir: TEST_BASELINE_DIR,
      selector: '[data-testid="pricing-card"]',
    });

    expect(result.passed).toBe(true);
    expect(page.locator).toHaveBeenCalledWith('[data-testid="pricing-card"]');
    expect(locatorScreenshot).toHaveBeenCalledWith({ type: 'png' });
    expect(page.screenshot).not.toHaveBeenCalled();
  });

  it('applies and cleans up sensitive-DOM redaction when redactSensitive is enabled', async () => {
    const img = createPNG(30, 30, [128, 128, 128, 255]);
    const page = createMockPage(img);

    await visualTest(page, 'redact-test', {
      baselineDir: TEST_BASELINE_DIR,
      redactSensitive: ['[data-secret-token]'],
    });

    // One looks for selectors that cannot be read, one redacts, one puts the redacted back, and one takes masks away.
    expect(callsForMasks(page)).toHaveLength(4);
    expect(callsForMasks(page)[0][0]).toContain('[data-secret-token]');
    const redacts = callsForMasks(page)[1][0] as string;
    expect(redacts).toContain(JSON.stringify('input[type="password"]'));
    expect(redacts).toContain('[data-secret-token]');
  });

  it('polls consecutive frames until settled when waitForStable is enabled', async () => {
    const frame1 = createPNG(24, 24, [255, 0, 0, 255]);
    const frame2 = createPNG(24, 24, [0, 128, 255, 255]);
    const frame3 = createPNG(24, 24, [0, 128, 255, 255]); // matches frame2 -> settled!
    const page = createMockPage(frame3);
    page.screenshot = vi
      .fn()
      .mockResolvedValueOnce(frame1)
      .mockResolvedValueOnce(frame2)
      .mockResolvedValueOnce(frame3);

    const result = await visualTest(page, 'stable-test', {
      baselineDir: TEST_BASELINE_DIR,
      waitForStable: { maxAttempts: 3, intervalMs: 10 },
    });

    expect(result.passed).toBe(true);
    expect(result.settled).toBe(true);
    expect(page.screenshot).toHaveBeenCalledTimes(3);
  });

  it('supports ISO date string in freezeTime', async () => {
    const img = createPNG(30, 30, [128, 128, 128, 255]);
    const page = createMockPage(img);
    const iso = '2026-06-15T12:30:00.000Z';
    const expectedTs = Date.parse(iso);

    await visualTest(page, 'freeze-iso', {
      baselineDir: TEST_BASELINE_DIR,
      freezeTime: iso,
    });

    expect(page.clock.setFixedTime).toHaveBeenCalledWith(expectedTs);
    expect(page.evaluate).toHaveBeenCalledWith(expect.any(Function), expectedTs);
  });

  it('injects deterministic Mulberry32 PRNG when seedRandom is set', async () => {
    const img = createPNG(30, 30, [128, 128, 128, 255]);
    const page1 = createMockPage(img);
    await visualTest(page1, 'seed-default', {
      baselineDir: TEST_BASELINE_DIR,
      seedRandom: true,
    });
    expect(page1.evaluate).toHaveBeenCalledWith(expect.any(Function), 42);

    const page2 = createMockPage(img);
    await visualTest(page2, 'seed-custom', {
      baselineDir: TEST_BASELINE_DIR,
      seedRandom: 1337,
    });
    expect(page2.evaluate).toHaveBeenCalledWith(expect.any(Function), 1337);

    const page3 = createMockPage(img);
    await visualTest(page3, 'seed-zero', { baselineDir: TEST_BASELINE_DIR, seedRandom: 0 });
    expect(page3.evaluate).toHaveBeenCalledWith(expect.any(Function), 0);
  });

  it('intercepts and aborts matched URLs when blockUrls is provided and cleans up in finally', async () => {
    const img = createPNG(30, 30, [128, 128, 128, 255]);
    const page = createMockPage(img);
    const abortSpy = vi.fn().mockResolvedValue(undefined);
    const continueSpy = vi.fn().mockResolvedValue(undefined);

    page.route = vi.fn(async (_pattern: string, handler: (route: any) => Promise<void>) => {
      await handler({
        request: () => ({ url: () => 'https://www.google-analytics.com/collect' }),
        abort: abortSpy,
        continue: continueSpy,
      });
      await handler({
        request: () => ({ url: () => 'https://ads.example.com/banner.js' }),
        abort: abortSpy,
        continue: continueSpy,
      });
      await handler({
        request: () => ({ url: () => 'https://app.example.com/main.css' }),
        abort: abortSpy,
        continue: continueSpy,
      });
    });
    page.unroute = vi.fn().mockResolvedValue(undefined);

    const result = await visualTest(page, 'block-urls-test', {
      baselineDir: TEST_BASELINE_DIR,
      blockUrls: ['*google-analytics.com*', 'https://ads.example.com/*'],
    });

    expect(result.blockedRequestsCount).toBe(2);
    expect(abortSpy).toHaveBeenCalledTimes(2);
    expect(continueSpy).toHaveBeenCalledTimes(1);
    expect(page.unroute).toHaveBeenCalledTimes(1);
  });

  it('captures ariaSnapshot when captureAriaSnapshot is true', async () => {
    const img = createPNG(30, 30, [128, 128, 128, 255]);
    const page = createMockPage(img);
    page.locator = vi.fn().mockReturnValue({
      ariaSnapshot: vi.fn().mockResolvedValue('- main:\n  - button "Checkout"'),
    });

    const result = await visualTest(page, 'aria-snapshot-test', {
      baselineDir: TEST_BASELINE_DIR,
      captureAriaSnapshot: true,
    });

    expect(page.locator).toHaveBeenCalledWith('body');
    expect(result.ariaSnapshot).toBe('- main:\n  - button "Checkout"');
    expect(result.passed).toBe(true);
    expect(result.textSnapshots).toEqual([
      expect.objectContaining({ kind: 'aria', status: 'new' }),
    ]);
    expect(fs.readFileSync(result.textSnapshots![0]!.path, 'utf8')).toBe('- main:\n  - button "Checkout"');
  });

  it('keeps a pixel failure when the ARIA text matches', async () => {
    const baseline = createPNG(40, 40, [10, 10, 10, 255]);
    const current = createPNG(40, 40, [240, 10, 10, 255]);
    const aria = { ariaSnapshot: vi.fn().mockResolvedValue('- main:\n  - button "Pay"') };
    const first = createMockPage(baseline);
    first.locator = vi.fn().mockReturnValue(aria);
    await visualTest(first, 'pixel-fail-text-match', {
      baselineDir: TEST_BASELINE_DIR,
      captureAriaSnapshot: true,
    });

    const second = createMockPage(current);
    second.locator = vi.fn().mockReturnValue(aria);
    const result = await visualTest(second, 'pixel-fail-text-match', {
      baselineDir: TEST_BASELINE_DIR,
      captureAriaSnapshot: true,
    });

    expect(result.passed).toBe(false);
    expect(result.textSnapshots?.[0]?.status).toBe('match');
  });

  it('keeps a pixel pass when JSON text mismatches', async () => {
    const img = createPNG(40, 40, [10, 120, 10, 255]);
    const first = createMockPage(img);
    first.locator = vi.fn().mockReturnValue({
      textContent: vi.fn().mockResolvedValue('{"price":1}\n'),
      first: () => ({ textContent: vi.fn().mockResolvedValue('{"price":1}\n') }),
    });
    await visualTest(first, 'pixel-pass-text-mismatch', {
      baselineDir: TEST_BASELINE_DIR,
      textSnapshot: { json: '#data' },
    });

    const second = createMockPage(img);
    second.locator = vi.fn().mockReturnValue({
      textContent: vi.fn().mockResolvedValue('{"price":2}'),
      first: () => ({ textContent: vi.fn().mockResolvedValue('{"price":2}') }),
    });
    const result = await expectVisual(second, 'pixel-pass-text-mismatch', {
      baselineDir: TEST_BASELINE_DIR,
      textSnapshot: { json: '#data' },
    });

    expect(result.passed).toBe(true);
    expect(result.textSnapshots).toEqual([
      expect.objectContaining({
        kind: 'json',
        status: 'mismatch',
        excerpt: 'was {"price":1} now {"price":2}',
      }),
    ]);
  });

  it('reports a text error without failing a pixel pass', async () => {
    const img = createPNG(40, 40, [10, 120, 10, 255]);
    await visualTest(createMockPage(img), 'text-error-pass', { baselineDir: TEST_BASELINE_DIR });
    const page = createMockPage(img);
    page.locator = vi.fn().mockReturnValue({
      textContent: vi.fn().mockRejectedValue(new Error('selector missing')),
      first: () => ({ textContent: vi.fn().mockRejectedValue(new Error('selector missing')) }),
    });

    const result = await expectVisual(page, 'text-error-pass', {
      baselineDir: TEST_BASELINE_DIR,
      textSnapshot: { json: '#missing' },
    });

    expect(result.passed).toBe(true);
    expect(result.textSnapshots).toEqual([
      expect.objectContaining({ kind: 'json', status: 'error' }),
    ]);
  });

  it('throws before writing a baseline when text capture fails on update', async () => {
    const img = createPNG(40, 40, [10, 120, 10, 255]);
    const page = createMockPage(img);
    page.locator = vi.fn().mockReturnValue({
      textContent: vi.fn().mockRejectedValue(new Error('selector missing')),
      first: () => ({ textContent: vi.fn().mockRejectedValue(new Error('selector missing')) }),
    });

    await expect(
      visualTest(page, 'text-error-update', {
        baselineDir: TEST_BASELINE_DIR,
        update: true,
        textSnapshot: { json: '#missing' },
      }),
    ).rejects.toThrow('selector missing');

    const files = fs.existsSync(TEST_BASELINE_DIR) ? fs.readdirSync(TEST_BASELINE_DIR) : [];
    expect(files.filter((file) => file.endsWith('.png') || file.endsWith('.json'))).toEqual([]);
  });

  it('attributes spatial diff clusters to the highest-overlap specific DOM selector', async () => {
    const baseImg = createPNG(100, 100, [128, 128, 128, 255]);
    const modPng = PNG.sync.read(baseImg);
    // Mutate a 10x10 region at (20, 30)
    for (let y = 30; y < 40; y++) {
      for (let x = 20; x < 30; x++) {
        const idx = (y * 100 + x) * 4;
        modPng.data[idx] = 255;
        modPng.data[idx + 1] = 0;
        modPng.data[idx + 2] = 0;
      }
    }
    const currentImg = PNG.sync.write(modPng);

    // First run saves baseline
    await visualTest(createMockPage(baseImg), 'cluster-dom-test', {
      baselineDir: TEST_BASELINE_DIR,
    });

    // Second run detects diff cluster and attributes it via page.evaluate
    const page2 = createMockPage(currentImg);
    page2.evaluate = vi.fn().mockResolvedValue([
      { selector: 'main.page', x: 0, y: 0, width: 100, height: 100 },
      { selector: 'section.pricing', x: 10, y: 10, width: 80, height: 80 },
      { selector: '[data-testid="buy-button"]', x: 18, y: 28, width: 14, height: 14 },
      { selector: 'footer.site-footer', x: 0, y: 85, width: 100, height: 15 },
    ]);

    const result = await visualTest(page2, 'cluster-dom-test', {
      baselineDir: TEST_BASELINE_DIR,
      threshold: 0.001,
    });

    expect(result.passed).toBe(false);
    expect(result.clusters).toBeDefined();
    expect(result.clusters).toHaveLength(1);
    expect(result.clusters![0]).toEqual({
      id: 1,
      bbox: { x: 20, y: 30, width: 10, height: 10 },
      rawDiffPixels: 100,
      targetSelector: '[data-testid="buy-button"]',
    });
  });

  it('says why a check failed, also when a test only looks at `passed`', async () => {
    const img = createPNG(40, 40, [100, 150, 200, 255]);
    const other = process.platform === 'darwin' ? 'win32' : 'darwin';
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const real = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { ...real, value: other });
    try {
      await visualTest(createMockPage(img), 'per-system', { baselineDir: TEST_BASELINE_DIR, update: true });
    } finally {
      Object.defineProperty(process, 'platform', real);
    }
    expect(warn).not.toHaveBeenCalled();

    process.env.CI = 'true';
    const res = await visualTest(createMockPage(img), 'per-system', { baselineDir: TEST_BASELINE_DIR });
    // R-1012: the advice comes before the long path, on a line of its own.
    expect(res.message).toMatch(/^Missing visual baseline for "per-system" in CI\.\nRun the tests once in CI .*\nEach operating .*\nIt belongs at .*\.png$/);
    // R-1031: Playwright's report does not break lines.
    for (const line of res.message!.split('\n').slice(0, -1)) expect(line.length).toBeLessThanOrEqual(100);
    expect(res.message).toContain(`, and there is only one for ${other === 'darwin' ? 'macOS' : 'Windows'}`);
    expect(warn).toHaveBeenCalledWith(`[frontguard] ${res.message}`);

    // Baselines from a Mac would not help a Linux runner, so it says where to make them.
    const none = await visualTest(createMockPage(img), 'nowhere', { baselineDir: TEST_BASELINE_DIR });
    expect(none.message).not.toContain('there is only one for');
    expect(none.message).toMatch(/Run the tests once in CI with FRONTGUARD_UPDATE=1 and commit the baselines/);

    warn.mockClear();
    await expect(
      expectVisual(createMockPage(img), 'per-system', { baselineDir: TEST_BASELINE_DIR }),
    ).rejects.toThrow('Each operating system has its own.');
    expect(warn).not.toHaveBeenCalled();

    await visualTest(createMockPage(img), 'changes', { baselineDir: TEST_BASELINE_DIR, update: true });
    const changed = await visualTest(createMockPage(createPNG(40, 40, [0, 0, 0, 255])), 'changes', { baselineDir: TEST_BASELINE_DIR });
    expect(changed.message).toMatch(/^Visual regression detected for "changes": 100\.00% diff/);
    expect(warn).toHaveBeenCalledWith(`[frontguard] ${changed.message}`);
  });

  // R-1233
  it('does not take a changed page for the baseline when there is one from version 0.2.2', async () => {
    delete process.env.CI;
    const page = createMockPage(createPNG(40, 40, [100, 150, 200, 255]));
    const { width, height } = page.viewportSize()!;
    fs.mkdirSync(TEST_BASELINE_DIR, { recursive: true });
    fs.writeFileSync(path.join(TEST_BASELINE_DIR, `my_home-${width}x${height}.png`), createPNG(40, 40, [0, 0, 0, 255]));
    const res = await visualTest(page, 'my home', { baselineDir: TEST_BASELINE_DIR });
    expect(res).toMatchObject({ passed: false, missingBaseline: true, message: expect.stringContaining('from version 0.2.2') });
    expect(fs.existsSync(res.baselinePath)).toBe(false);
    expect((await visualTest(page, 'my home', { baselineDir: TEST_BASELINE_DIR, update: true })).isNewBaseline).toBe(true);
    expect((await visualTest(page, 'my home', { baselineDir: TEST_BASELINE_DIR })).passed).toBe(true);
  });

  it('fails closed in CI when baseline is missing unless update: true or FRONTGUARD_UPDATE=1', async () => {
    process.env.CI = 'true';
    const img = createPNG(40, 40, [100, 150, 200, 255]);

    const res = await visualTest(createMockPage(img), 'ci-missing', {
      baselineDir: TEST_BASELINE_DIR,
    });
    expect(res.passed).toBe(false);
    expect(res.isNewBaseline).toBe(false);
    expect(res.missingBaseline).toBe(true);
    expect(fs.existsSync(res.baselinePath)).toBe(false);
    expect(fs.existsSync(res.currentPath)).toBe(true);

    await expect(
      expectVisual(createMockPage(img), 'ci-missing', { baselineDir: TEST_BASELINE_DIR }),
    ).rejects.toThrow(/Missing visual baseline for "ci-missing" in CI/);

    // Explicit update: true creates baseline even in CI
    const updated = await visualTest(createMockPage(img), 'ci-missing', {
      baselineDir: TEST_BASELINE_DIR,
      update: true,
    });
    expect(updated.passed).toBe(true);
    expect(updated.isNewBaseline).toBe(true);
    expect(fs.existsSync(updated.baselinePath)).toBe(true);

    // FRONTGUARD_UPDATE=1 also allows creating a missing baseline in CI
    process.env.FRONTGUARD_UPDATE = '1';
    const envUpdated = await visualTest(createMockPage(img), 'ci-missing-env', {
      baselineDir: TEST_BASELINE_DIR,
    });
    expect(envUpdated.passed).toBe(true);
    expect(envUpdated.isNewBaseline).toBe(true);
  });

  it('aligns freezeTime: true with CLI default (2024-01-01T00:00:00.000Z)', async () => {
    const img = createPNG(30, 30, [128, 128, 128, 255]);
    const page = createMockPage(img);

    await visualTest(page, 'freeze-true-default', {
      baselineDir: TEST_BASELINE_DIR,
      freezeTime: true,
    });

    expect(DEFAULT_FREEZE_TIMESTAMP).toBe(Date.parse('2024-01-01T00:00:00.000Z'));
    expect(page.clock.setFixedTime).toHaveBeenCalledWith(DEFAULT_FREEZE_TIMESTAMP);
  });

  it('escapes ? and regex metacharacters cleanly in blockUrls without ReDoS', () => {
    expect(matchesBlockedUrl('https://api.example.com/v1?key=abc', ['https://api.example.com/v1?key=*'])).toBe(true);
    // If `?` were treated as regex optional, `v1key=abc` would falsely match `v1?key=*`.
    expect(matchesBlockedUrl('https://api.example.com/v1key=abc', ['https://api.example.com/v1?key=*'])).toBe(false);
    expect(matchesBlockedUrl('https://a.example.com/foo+bar(1)$[x]', ['foo+bar(1)$[x]'])).toBe(true);
    // Pathological wildcard pattern must finish immediately (no ReDoS)
    const start = performance.now();
    expect(matchesBlockedUrl('a'.repeat(5000), ['a*a*a*a*a*a*a*a*a*a*a*a*b'])).toBe(false);
    expect(performance.now() - start).toBeLessThan(100);
  });

  it('swallows cleanup page.evaluate failures in finally so real errors are never masked', async () => {
    const page = createMockPage(createPNG(20, 20));
    page.evaluate = vi
      .fn()
      .mockResolvedValueOnce(false) // stylesheets of another site
      .mockResolvedValueOnce(undefined) // hidden parts
      .mockResolvedValueOnce(0) // lazy pictures
      .mockResolvedValueOnce(undefined) // mask apply succeeds
      .mockRejectedValue(new Error('Target page, context or browser has been closed')); // finally cleanup fails
    page.screenshot = vi.fn().mockRejectedValueOnce(new Error('real screenshot failure'));

    await expect(
      visualTest(page, 'cleanup-error', {
        baselineDir: TEST_BASELINE_DIR,
        mask: ['.dynamic'],
      }),
    ).rejects.toThrow('real screenshot failure');
  });

  it('covers card/cvv/cvc selectors by default in redactSensitive', () => {
    expect(DEFAULT_SENSITIVE_SELECTORS).toContain('input[name*="card" i]');
    expect(DEFAULT_SENSITIVE_SELECTORS).toContain('input[name*="cvv" i]');
    expect(DEFAULT_SENSITIVE_SELECTORS).toContain('input[name*="cvc" i]');
  });
});
