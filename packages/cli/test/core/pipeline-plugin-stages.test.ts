import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FrontguardConfig, Reporter, Route, ScreenshotResult } from '../../src/core/types.js';
import type { FrontguardPlugin } from '../../src/core/plugins.js';

const mocks = vi.hoisted(() => ({
  renderPages: vi.fn(),
  discoverRoutes: vi.fn(),
  waitForUrl: vi.fn(async () => true),
  writeBaselines: vi.fn(async () => undefined),
}));

vi.mock('../../src/render/playwright.js', () => ({ renderPages: mocks.renderPages, failedCaptures: vi.fn(() => []) }));
vi.mock('../../src/discovery/crawler.js', async (original) => ({
  ...(await original<typeof import('../../src/discovery/crawler.js')>()), discoverRoutes: mocks.discoverRoutes }));
vi.mock('../../src/storage/git-orphan.js', () => ({
  GitOrphanStorage: class {
    init = async (): Promise<void> => undefined;
    readManifest = async (): Promise<null> => null;
    readBaseline = async (): Promise<null> => null;
    writeBaselines = mocks.writeBaselines;
  },
}));
vi.mock('../../src/graph/filter.js', () => ({
  smartFilter: vi.fn(async (routes: unknown[]) => ({ filtered: routes, reason: 'all' })),
}));
vi.mock('../../src/utils/preview-url.js', async (original) => ({
  ...(await original<typeof import('../../src/utils/preview-url.js')>()),
  waitForUrl: mocks.waitForUrl,
}));

import { runPipeline, updateBaselines } from '../../src/core/pipeline.js';

const reporter = (): Reporter => ({
  onStageStart: vi.fn(),
  onStageProgress: vi.fn(),
  onStageComplete: vi.fn(),
  onComplete: vi.fn(),
  onError: vi.fn(),
});

const config = (over: Partial<FrontguardConfig> = {}): FrontguardConfig => ({
  version: 1,
  baseUrl: 'http://localhost:3000',
  routes: [{ path: '/' }],
  viewports: [375],
  browsers: ['chromium'],
  threshold: 0.001,
  workers: 1,
  pageTimeout: 30_000,
  maxHeight: 5_000,
  ignore: [],
  smartRender: false,
  outputDir: '/tmp/frontguard-plugin-stages-test',
  ...over,
});

const captured = (): { routes: string[]; config: FrontguardConfig } => {
  const [routes, used] = mocks.renderPages.mock.calls.at(-1)! as [Route[], FrontguardConfig];
  return { routes: routes.map((route) => route.path), config: used };
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.renderPages.mockImplementation(async (routes: Route[], used: FrontguardConfig) =>
    routes.map(
      (route): ScreenshotResult => ({
        route,
        viewport: used.viewports[0]!,
        browser: 'chromium',
        buffer: Buffer.from('png'),
        domSnapshot: '',
        consoleErrors: [],
        timestamp: 0,
        duration: 1,
      }),
    ),
  );
});
afterEach(() => vi.unstubAllEnvs());

describe.each([
  ['a run', runPipeline],
  ['a baseline update', updateBaselines],
])('%s', (_name, start) => {
  it('calls every plugin hook that decides what is captured', async () => {
    const calls: string[] = [];
    const plugin: FrontguardPlugin = {
      name: 'custom',
      setup: () => void calls.push('setup'),
      beforeDiscover: (cfg) => (calls.push('beforeDiscover'), { ...cfg, viewports: [500] }),
      afterDiscover: (routes) => (calls.push('afterDiscover'), [...routes, { path: '/about', discoveredVia: 'config' }]),
      beforeRender: ({ routes, config: cfg }) => (
        calls.push('beforeRender'), { routes, config: { ...cfg, auth: { storageState: 'signed-in.json' } } }
      ),
      afterRender: () => void calls.push('afterRender'),
      afterRun: () => void calls.push('afterRun'),
      teardown: () => void calls.push('teardown'),
    };

    await start(config({ plugins: [plugin] }), reporter());

    expect(captured()).toMatchObject({
      routes: ['/', '/about'],
      config: { viewports: [500], auth: { storageState: 'signed-in.json' } },
    });
    expect(calls).toEqual([
      'setup', 'beforeDiscover', 'afterDiscover', 'beforeRender', 'afterRender', 'afterRun', 'teardown',
    ]);
  });

  it('stops when two found pages would share one baseline file', async () => {
    const found = (paths: string[]): FrontguardPlugin => ({
      name: 'found',
      afterDiscover: () => paths.map((path) => ({ path, discoveredVia: 'crawl' })),
    });
    await expect(start(config({ plugins: [found(['/v1.2', '/v1_2'])] }), reporter())).rejects.toThrow(
      '/v1.2 and /v1_2 would share one baseline file (baselines/v1_2/375/chromium.png)',
    );
    expect(mocks.renderPages).not.toHaveBeenCalled();
    await expect(start(config({ plugins: [found(['/v1.2', '/v1-3'])] }), reporter())).resolves.toBeDefined();
  });

  it('uses the address of the preview deployment', async () => {
    vi.stubEnv('FRONTGUARD_URL', 'http://preview.example');
    await start(config(), reporter());
    expect(captured().config.baseUrl).toBe('http://preview.example');

    await start(config({ explicitBaseUrl: true }), reporter());
    expect(captured().config.baseUrl).toBe('http://localhost:3000');
  });
});

it('a baseline update tells plugins about an error, and still fails with it', async () => {
  const onError = vi.fn(() => true);
  mocks.renderPages.mockRejectedValue(new Error('browser crashed'));
  await expect(updateBaselines(config({ plugins: [{ name: 'custom', onError }] }), reporter())).rejects.toThrow('browser crashed');
  expect(onError).toHaveBeenCalledOnce();
});

it('tells plugins about a run that captured nothing', async () => {
  mocks.renderPages.mockRejectedValue(new Error('browser crashed'));
  const afterRun = vi.fn();
  const result = await runPipeline(config({ plugins: [{ name: 'alerts', afterRun }] }), reporter());
  expect(result.diffs).toEqual([]);
  expect(afterRun).toHaveBeenCalledExactlyOnceWith(result, expect.anything());
});

it('a baseline update saves nothing when the pages cannot be found', async () => {
  mocks.discoverRoutes.mockRejectedValue(new Error('Cannot reach base URL "http://localhost:3000/": Server returned 500.'));
  const update = updateBaselines(config({ routes: undefined, discover: { startUrl: '/' } }), reporter());
  await expect(update).rejects.toThrow('Cannot update baselines: the pages could not be found. Cannot reach base URL');
  expect(mocks.renderPages).not.toHaveBeenCalled();
  expect(mocks.writeBaselines).not.toHaveBeenCalled();
});

it.each(['darwin', 'win32', 'linux'] as const)('saves /Shop beside /shop only where they are two files: %s', async (platform) => {
  const actual = process.platform;
  Object.defineProperty(process, 'platform', { value: platform });
  try {
    const both = config({ routes: ['/shop', '/Shop'] });
    if (platform === 'linux') await expect(updateBaselines(both, reporter())).resolves.toBeDefined();
    else {
      await expect(updateBaselines(both, reporter())).rejects.toThrow(
        /^\/shop and \/Shop would share one baseline file \(baselines\/Shop\/375\/chromium\.png\)[^]*\nLeave one of them out of routes\.$/,
      );
      expect(mocks.writeBaselines).not.toHaveBeenCalled();
    }
    // Reading them takes no files: a run on a Mac can use what CI on Linux saved.
    await expect(runPipeline(both, reporter())).resolves.toBeDefined();
  } finally {
    Object.defineProperty(process, 'platform', { value: actual });
  }
});
