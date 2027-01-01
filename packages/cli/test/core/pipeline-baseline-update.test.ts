import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import type {
  FrontguardConfig,
  Reporter,
  RunResult,
  ScreenshotResult,
} from '../../src/core/types.js';

const mocks = vi.hoisted(() => ({
  renderPages: vi.fn(),
  storageConstructor: vi.fn(),
  init: vi.fn(),
  writeBaseline: vi.fn(),
  readManifest: vi.fn(),
  writeManifest: vi.fn(),
}));

vi.mock('../../src/render/playwright.js', () => ({
  renderPages: mocks.renderPages,
}));

vi.mock('../../src/storage/git-orphan.js', () => ({
  GitOrphanStorage: class {
    constructor(...args: unknown[]) {
      mocks.storageConstructor(...args);
    }
    init = mocks.init;
    writeBaseline = mocks.writeBaseline;
    readManifest = mocks.readManifest;
    writeManifest = mocks.writeManifest;
  },
}));

vi.mock('../../src/utils/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  setLogLevel: vi.fn(),
}));

import { updateBaselines } from '../../src/core/pipeline.js';

function config(): FrontguardConfig {
  return {
    version: 1,
    baseUrl: 'http://localhost:3000',
    routes: [{ path: '/' }],
    viewports: [1440],
    browsers: ['chromium'],
    threshold: 0.001,
    workers: 1,
    pageTimeout: 30_000,
    maxHeight: 5_000,
    ignore: [],
    smartRender: false,
    outputDir: '/tmp/frontguard-baseline-update-test',
  };
}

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
  mocks.renderPages.mockResolvedValue([screenshot()]);
  mocks.init.mockResolvedValue(undefined);
  mocks.writeBaseline.mockResolvedValue(undefined);
  mocks.readManifest.mockResolvedValue(null);
  mocks.writeManifest.mockResolvedValue(undefined);
});

describe('updateBaselines', () => {
  it('takes no screenshots when they could not be saved', async () => {
    const reason = new Error('Your baselines have diverged');
    mocks.init.mockRejectedValueOnce(reason);

    await expect(updateBaselines(config(), reporter())).rejects.toBe(reason);
    expect(mocks.renderPages).not.toHaveBeenCalled();
  });

  it('fails without creating storage when rendering captures nothing', async () => {
    mocks.renderPages.mockResolvedValue([]);
    const output = reporter();

    await expect(updateBaselines(config(), output)).rejects.toThrow(
      'Cannot update baselines: no screenshots were captured',
    );
    expect(mocks.init).toHaveBeenCalledExactlyOnceWith({ create: false });
    expect(output.completed).not.toHaveBeenCalled();
  });

  it('says in its result which mode each shot shows', async () => {
    const [shot] = [screenshot()];
    mocks.renderPages.mockResolvedValue([
      { ...shot, mode: 'dark' },
      { ...shot, route: { path: '/', mode: 'sale' } },
      { ...shot, mode: 'default' },
    ]);
    const { diffs } = await updateBaselines(config(), reporter());
    expect(diffs.map((diff) => diff.mode)).toEqual(['dark', 'sale', undefined]);
  });

  it('returns and reports a machine-readable result for updated baselines', async () => {
    const output = reporter();

    const result = await updateBaselines(config(), output);

    expect(result).toMatchObject({
      baselineUpdate: true,
      summary: {
        total: 1,
        newPages: 1,
        regressions: 0,
        errors: 0,
      },
      diffs: [
        {
          route: { path: '/' },
          viewport: 1440,
          browser: 'chromium',
          status: 'new',
        },
      ],
    });
    expect(output.completed).toHaveBeenCalledOnce();
    expect(output.completed).toHaveBeenCalledWith(result);
    expect(mocks.storageConstructor).toHaveBeenCalledWith(process.cwd(), { mode: 'update' });
    const version = readFileSync(new URL('../../../../VERSION', import.meta.url), 'utf8').trim();
    expect(mocks.writeManifest).toHaveBeenCalledWith(
      expect.objectContaining({
        schemaVersion: 2,
        createdBy: `frontguard@${version}`,
        routes: {
          '/': expect.objectContaining({
            sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
            snapshots: {
              '1440/chromium': expect.objectContaining({
                sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
                fingerprint: expect.objectContaining({
                  frontguard: version,
                  playwright: expect.any(String),
                  os: process.platform,
                  arch: process.arch,
                  deviceScaleFactor: 1,
                  screenshot: { fullPage: true, type: 'png' },
                  captureRunner: 'routes',
                  pixelmatch: expect.objectContaining({
                    version: expect.stringMatching(/^8\./),
                    options: { threshold: 0.1, includeAA: false },
                  }),
                  browser: expect.objectContaining({
                    name: 'chromium',
                    version: expect.stringMatching(/\S/),
                    channel: expect.stringMatching(/\S/),
                  }),
                }),
                colorScheme: 'light',
              }),
            },
          }),
        },
      }),
    );
  });

  it('records a route color scheme over the global scheme', async () => {
    mocks.renderPages.mockResolvedValue([
      { ...screenshot(), route: { path: '/', colorScheme: 'dark' } },
    ]);

    await updateBaselines({ ...config(), colorScheme: 'light' }, reporter());

    expect(mocks.writeManifest).toHaveBeenCalledWith(
      expect.objectContaining({
        routes: {
          '/': expect.objectContaining({
            snapshots: {
              '1440/chromium': expect.objectContaining({ colorScheme: 'dark' }),
            },
          }),
        },
      }),
    );
  });

  it('fails the update when a baseline cannot be persisted', async () => {
    mocks.writeBaseline.mockRejectedValue(new Error('disk full'));
    const output = reporter();

    await expect(updateBaselines(config(), output)).rejects.toThrow(
      'Failed to write 1 of 1 baseline',
    );
    expect(output.completed).not.toHaveBeenCalled();
  });
});
