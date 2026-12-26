import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import type { DiffResult, FrontguardConfig, Reporter } from '../../src/core/types.js';
import type { FrontguardPlugin } from '../../src/core/plugins.js';
import type { ScreenshotResult } from '../../src/core/types.js';
import { compareImages } from '../../../playwright/src/diff.js';

const mocks = vi.hoisted(() => ({ renderPages: vi.fn(), readBaseline: vi.fn(), fetch: vi.fn() }));

vi.mock('../../src/render/playwright.js', () => ({ renderPages: mocks.renderPages }));
vi.mock('../../src/storage/git-orphan.js', () => ({
  GitOrphanStorage: class {
    init = async (): Promise<void> => {};
    readBaseline = mocks.readBaseline;
  },
}));

import { runPipeline } from '../../src/core/pipeline.js';
import { resultExitCode } from '../../src/report/verdict.js';
import { applyAlertThreshold, createMonitorPlugin } from '../../src/plugins/monitor.js';
import { verifyFix } from '../../src/sandbox/verify-fix.js';
import type { Sandbox } from '../../src/sandbox/types.js';

/** A page that looks the same is always listed and never fails, whoever looks at the numbers after the comparison. */
describe('a page that looks the same, through a whole run', () => {
  let browser: Browser;
  let page: Page;
  let shots: Record<'before' | 'moved' | 'smoothed' | 'edited', Buffer>;

  beforeAll(async () => {
    browser = await chromium.launch();
    page = await browser.newPage({ viewport: { width: 600, height: 300 } });
    const draw = async (left: string, text: string, cx = 100): Promise<Buffer> => {
      await page.setContent(
        `<body style="margin:0;background:#fff;font:16px sans-serif">
         <p style="position:absolute;left:${left};top:20px">${text}</p>
         <svg style="position:absolute;top:100px" width="200" height="200"><circle cx="${cx}" cy="100" r="40" fill="#d33"/></svg>`,
      );
      return page.screenshot();
    };
    shots = {
      before: await draw('20px', 'Hello world'),
      moved: await draw('20.25px', 'Hello world'),
      smoothed: await draw('20px', 'Hello world', 100.2),
      edited: await draw('20px', 'Hello there'),
    };
  });
  afterAll(() => browser?.close());

  const shot = (buffer: Buffer): ScreenshotResult => ({
    route: { path: '/' }, viewport: 600, browser: 'chromium', buffer,
    domSnapshot: '', consoleErrors: [], timestamp: 0, duration: 0,
  });
  const reporter: Reporter = {
    onStageStart: vi.fn(), onStageProgress: vi.fn(), onStageComplete: vi.fn(), onComplete: vi.fn(), onError: vi.fn(),
  };
  const config = (threshold: number, plugins: FrontguardPlugin[] = []): FrontguardConfig => ({
    version: 1, baseUrl: 'http://localhost:3000', routes: [{ path: '/' }], viewports: [600], browsers: ['chromium'],
    threshold, workers: 1, pageTimeout: 1000, maxHeight: 5000, ignore: [], smartRender: false,
    outputDir: '/tmp/frontguard-looks-same', ssimFallback: true, ssimThreshold: 0.98, plugins,
  });
  const run = async (after: Buffer, threshold: number, plugins?: FrontguardPlugin[]) => {
    mocks.renderPages.mockResolvedValue([shot(after)]);
    const result = await runPipeline(config(threshold, plugins), reporter);
    return { result, diff: result.diffs[0] as DiffResult };
  };
  const percent = async (after: Buffer): Promise<number> => (await run(after, 0.1)).diff.diffPercentage;

  beforeEach(() => {
    mocks.readBaseline.mockResolvedValue(shots.before);
    mocks.fetch.mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', mocks.fetch);
    mocks.fetch.mockClear();
  });

  it('lists text that moved by a fraction of a pixel, and does not fail for it just over the limit', async () => {
    const limit = (await percent(shots.moved)) / 100 / 1.5;
    expect(limit).toBeGreaterThan(0);
    const { result, diff } = await run(shots.moved, limit);
    expect(diff).toMatchObject({ status: 'changed', ssimOverride: true });
    expect(result.summary).toMatchObject({ regressions: 0, warnings: 1 });
    expect(resultExitCode(result)).toBe(0);
  });

  it('lists a page where only smoothing differs, and does not fail for it at a limit of 0', async () => {
    const { result, diff } = await run(shots.smoothed, 0);
    expect(diff.diffPercentage).toBeGreaterThan(0);
    expect(diff).toMatchObject({ status: 'changed', ssimOverride: true });
    expect(resultExitCode(result)).toBe(0);
    expect(compareImages(shots.before, shots.smoothed, 0)).toMatchObject({ passed: true, ssimOverride: true });
    expect(compareImages(shots.before, shots.smoothed, 0).diffPercentage).toBeGreaterThan(0);
  });

  it('still fails when a word changed', async () => {
    const { result, diff } = await run(shots.edited, (await percent(shots.edited)) / 100 / 1.5);
    expect(diff.status).toBe('regression');
    expect(resultExitCode(result)).toBe(1);
  });

  // R-1003: else the memory of every picture is kept to the end, and Ctrl-C is heard only then.
  it('lets Node do other work between two comparisons', async () => {
    const pages = 12;
    mocks.renderPages.mockResolvedValue(Array.from({ length: pages }, (_, i) => ({ ...shot(shots.edited), route: { path: `/${i}` } })));
    mocks.readBaseline.mockResolvedValue(shots.before);
    let turns = 0;
    let isComparing = false;
    const count = (): void => {
      if (!isComparing) return;
      turns++;
      setImmediate(count);
    };
    await runPipeline({ ...config(0), routes: Array.from({ length: pages }, (_, i) => ({ path: `/${i}` })) }, {
      ...reporter,
      onStageStart: (stage) => {
        isComparing = stage === 'compare';
        count();
      },
    });
    expect(turns).toBeGreaterThanOrEqual(pages / 5);
  });

  it('raises no alert in a monitor', async () => {
    const limit = (await percent(shots.moved)) / 100 / 1.5;
    const monitor = (): FrontguardPlugin[] => [
      createMonitorPlugin({ urls: ['http://localhost:3000/'], alertThreshold: limit, alerts: { webhook: 'https://hooks.test/' } }),
      { name: 'alert-threshold', afterCompare: (diffs) => applyAlertThreshold(diffs, limit) },
    ];
    // Also when the run itself has a wider limit than the alerts.
    for (const threshold of [limit, 0.1]) {
      const { diff } = await run(shots.moved, threshold, monitor());
      expect(diff.status).toBe('changed');
    }
    expect(mocks.fetch).not.toHaveBeenCalled();
    await run(shots.edited, limit, monitor());
    expect(mocks.fetch).toHaveBeenCalledOnce();
  });

  it('counts a fix that brings the old look back as verified', async () => {
    const verified = async (after: Buffer): Promise<boolean> => {
      const sandboxImpl = {
        create: async () => {}, applyPatch: async () => {}, destroy: async () => {}, screenshot: async () => after,
      } as unknown as Sandbox;
      const fix = { fixType: 'css', category: 'other', patch: 'p{color:red}', confidence: 1, explanation: '' } as const;
      const diff = { ...shot(after), status: 'regression', diffPercentage: 9, baselineImage: shots.before } as unknown as DiffResult;
      return (await verifyFix(diff, fix, config(0.1), { baseUrl: 'http://localhost:3000', sandboxImpl })).verified;
    };
    expect(await verified(shots.moved)).toBe(true);
    expect(await verified(shots.smoothed)).toBe(true);
    expect(await verified(shots.edited)).toBe(false);
  });
});
