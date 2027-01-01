import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdirSync, writeFileSync } from 'node:fs';
import {
  applyAlertThreshold,
  createMonitorPlugin,
  urlToSlug,
  sendWebhookAlert,
  readRecentHistory,
  formatHistoryTable,
  createPollingController,
  runPollingLoop,
  resolveMonitorRoutes,
  resolveMonitorUrls,
  type AlertPayload,
  type HistoryEntry,
} from '../../src/plugins/monitor.js';
import type { PluginContext } from '../../src/core/plugins.js';
import type { DiffResult, RunResult, RunTiming } from '../../src/core/types.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeContext(overrides: Partial<PluginContext> = {}): PluginContext {
  return {
    config: {
      version: 1,
      baseUrl: 'http://localhost:3000',
      viewports: [1440],
      browsers: ['chromium'],
      threshold: 0.1,
      ignore: [],
      smartRender: true,
      workers: 4,
      pageTimeout: 30000,
      maxHeight: 5000,
      outputDir: './frontguard-report',
    },
    logger: {
      debug: () => {},
      info: () => {},
      warn: () => {},
      error: () => {},
    },
    metadata: new Map(),
    ...overrides,
  };
}

function makeDiff(overrides: Partial<DiffResult> = {}): DiffResult {
  return {
    route: { path: 'https://example.com', label: 'https://example.com' },
    viewport: 1440,
    browser: 'chromium',
    status: 'pass',
    diffPercentage: 0,
    ...overrides,
  };
}

function makeRunResult(diffs: DiffResult[]): RunResult {
  const timing: RunTiming = { discovery: 0, render: 0, compare: 0, ai: 0, total: 0 };
  return {
    summary: {
      total: diffs.length,
      passed: diffs.filter((d) => d.status === 'pass').length,
      regressions: diffs.filter((d) => d.status === 'regression').length,
      warnings: 0,
      newPages: 0,
      errors: 0,
    },
    diffs,
    timing,
    config: makeContext().config,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('createMonitorPlugin', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'frontguard-monitor-test-'));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('returns a valid plugin with expected hooks', () => {
    const plugin = createMonitorPlugin({ urls: ['https://example.com'] });

    expect(plugin.name).toBe('frontguard-monitor');
    expect(plugin.setup).toBeTypeOf('function');
    expect(plugin.beforeDiscover).toBeTypeOf('function');
    expect(plugin.afterDiscover).toBeTypeOf('function');
    expect(plugin.afterCompare).toBeTypeOf('function');
    expect(plugin.afterRun).toBeTypeOf('function');
  });

  it('setup validates config — throws on empty URLs', () => {
    const plugin = createMonitorPlugin({ urls: [] });
    expect(() => plugin.setup!(makeContext())).toThrow('At least one URL');
  });

  it('setup validates config — throws on invalid URL', () => {
    const plugin = createMonitorPlugin({ urls: ['not-a-url'] });
    expect(() => plugin.setup!(makeContext())).toThrow('Invalid URL');
  });

  it.each([-0.01, 1.01, Number.NaN])('setup rejects an out-of-range threshold %s', (alertThreshold) => {
    const plugin = createMonitorPlugin({ urls: ['https://example.com'], alertThreshold });
    expect(() => plugin.setup!(makeContext())).toThrow(/ratio from 0 to 1/);
  });

  it('setup creates historyDir if specified', () => {
    const historyDir = join(tempDir, 'history');
    const plugin = createMonitorPlugin({ urls: ['https://example.com'], historyDir });
    plugin.setup!(makeContext());

    expect(existsSync(historyDir)).toBe(true);
  });

  it('beforeDiscover overrides routes with monitor URLs', () => {
    const plugin = createMonitorPlugin({
      urls: ['https://example.com', 'https://staging.example.com/pricing'],
    });
    plugin.setup!(makeContext());

    const config = makeContext().config;
    const result = plugin.beforeDiscover!(config);

    expect(result.routes).toEqual([
      'https://example.com',
      'https://staging.example.com/pricing',
    ]);
    expect(result.discover).toBeUndefined();
  });

  it('afterDiscover converts URLs to Route objects', () => {
    const urls = ['https://example.com', 'https://staging.example.com/pricing'];
    const plugin = createMonitorPlugin({ urls });
    plugin.setup!(makeContext());

    const routes = plugin.afterDiscover!([], makeContext().config);

    expect(routes).toHaveLength(2);
    expect(routes[0]).toEqual({
      path: 'https://example.com',
      label: 'https://example.com',
      discoveredVia: 'monitor',
    });
    expect(routes[1]).toEqual({
      path: 'https://staging.example.com/pricing',
      label: 'https://staging.example.com/pricing',
      discoveredVia: 'monitor',
    });
  });

  // R-1429
  it('checks without a history when its folder cannot be made', () => {
    const historyDir = join(tempDir, 'file');
    writeFileSync(historyDir, '');
    const told = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const plugin = createMonitorPlugin({ urls: ['https://example.com'], alertThreshold: 0.05, historyDir });
    const context = makeContext();
    plugin.setup!(context);
    plugin.afterCompare!([makeDiff({ diffPercentage: 10 })], context);
    expect(context.metadata.get('monitor:alerts')).toHaveLength(1);
    expect(told.mock.calls.flat()).toEqual([expect.stringContaining('was not saved. EEXIST')]);
    told.mockRestore();
  });

  // R-1420
  it('alerts about every page also when the history of one cannot be saved', () => {
    const historyDir = join(tempDir, 'history');
    const long = `https://example.com/about?session=${'a'.repeat(400)}`;
    const plugin = createMonitorPlugin({ urls: ['https://example.com', long], alertThreshold: 0.05, historyDir });
    plugin.setup!(makeContext());
    writeFileSync(join(historyDir, 'example-com'), 'a file in the way');
    const told = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const context = makeContext();
    const diff = makeDiff({ diffPercentage: 10 });
    plugin.afterCompare!([diff, { ...diff, route: { ...diff.route, path: long } }], context);
    expect(context.metadata.get('monitor:alerts')).toHaveLength(2);
    expect(told.mock.calls.flat()).toEqual([expect.stringContaining('The history of https://example.com was not saved.')]);
    told.mockRestore();
    expect(readRecentHistory(historyDir)).toMatchObject([{ url: expect.stringContaining('/about') }]);
  });

  it('afterCompare triggers alert when diff exceeds threshold', () => {
    const plugin = createMonitorPlugin({
      urls: ['https://example.com'],
      alertThreshold: 0.05,
      historyDir: join(tempDir, 'history'),
    });
    plugin.setup!(makeContext());

    const diffs: DiffResult[] = [
      makeDiff({ diffPercentage: 10 }), // 10% > 5% threshold
    ];

    const context = makeContext();
    plugin.afterCompare!(diffs, context);
    expect(diffs).toHaveLength(1);
    expect(context.metadata.get('monitor:alerts')).toEqual([
      expect.objectContaining({ diffPercentage: 10, threshold: 0.05 }),
    ]);

    // History entry should be saved
    const historyDir = join(tempDir, 'history', urlToSlug('https://example.com'));
    expect(existsSync(historyDir)).toBe(true);
    const files = readdirSync(historyDir).filter((f) => f.endsWith('.json'));
    expect(files.length).toBeGreaterThan(0);

    const entry = JSON.parse(readFileSync(join(historyDir, files[0]), 'utf-8'));
    expect(entry.status).toBe('alert');
    expect(entry.diffPercentage).toBe(10);
  });

  it('afterCompare does NOT trigger alert when diff is within threshold', () => {
    const plugin = createMonitorPlugin({
      urls: ['https://example.com'],
      alertThreshold: 0.05,
      historyDir: join(tempDir, 'history'),
    });
    plugin.setup!(makeContext());

    const diffs: DiffResult[] = [
      makeDiff({ diffPercentage: 2 }), // 2% < 5% threshold
    ];

    plugin.afterCompare!(diffs, makeContext());

    // History entry should be saved but as 'pass'
    const historyDir = join(tempDir, 'history', urlToSlug('https://example.com'));
    const files = readdirSync(historyDir).filter((f) => f.endsWith('.json'));
    const entry = JSON.parse(readFileSync(join(historyDir, files[0]), 'utf-8'));
    expect(entry.status).toBe('pass');
  });

  it('gives each shot the status that its alert threshold means, whatever the rules of a normal run say', () => {
    const diffs = [
      makeDiff({ status: 'regression', diffPercentage: 3.8, windowMax: 256 }),
      makeDiff({ status: 'changed', diffPercentage: 5 }),
      makeDiff({ status: 'changed', diffPercentage: 6 }),
      makeDiff({ status: 'changed', diffPercentage: 6, looksSame: true }),
      makeDiff({ status: 'pass', diffPercentage: 0 }),
      makeDiff({ status: 'new', diffPercentage: 0 }),
      makeDiff({ status: 'error', diffPercentage: 0, error: 'Nothing answers' }),
    ];
    applyAlertThreshold(diffs, 0.05);
    expect(diffs.map((diff) => diff.status)).toEqual(['changed', 'changed', 'regression', 'changed', 'pass', 'new', 'error']);
    // The note about a small spot explains a failure, and this is none.
    expect(diffs[0]).not.toHaveProperty('windowMax');
  });

  it('keeps the settings that the config gives a route', () => {
    const ignore = [{ selector: '#clock', reason: 'It ticks' }];
    const urls = resolveMonitorRoutes(
      ['/', { path: '/a', ignore, viewport: [600], modes: ['dark'], threshold: 0.2 }],
      'https://example.com',
    );
    const plugin = createMonitorPlugin({ urls });
    const context = makeContext();
    plugin.setup!(context);

    expect(context.metadata.get('monitor:urls')).toEqual(['https://example.com/', 'https://example.com/a']);
    expect(plugin.afterDiscover!([], context.config)).toEqual([
      { path: 'https://example.com/', label: 'https://example.com/', discoveredVia: 'monitor' },
      {
        path: 'https://example.com/a',
        label: 'https://example.com/a',
        discoveredVia: 'monitor',
        ignore,
        viewport: [600],
        modes: ['dark'],
        threshold: 0.2,
      },
    ]);
  });

  it('goes by the threshold of a route that has its own', () => {
    const route = { path: 'https://example.com', threshold: 0.2 };
    const diffs = [
      makeDiff({ route, diffPercentage: 10, status: 'regression' }),
      makeDiff({ route, diffPercentage: 30, status: 'regression' }),
    ];
    const context = makeContext();
    createMonitorPlugin({ urls: [route], alertThreshold: 0.05 }).afterCompare!(diffs, context);
    expect(context.metadata.get('monitor:alerts')).toEqual([
      { url: route.path, diffPercentage: 30, threshold: 0.2, status: 'warning', error: undefined },
    ]);
    applyAlertThreshold(diffs, 0.05);
    expect(diffs.map((diff) => diff.status)).toEqual(['changed', 'regression']);
  });

  it('does not count a page without a baseline as passed', async () => {
    const historyDir = join(tempDir, 'history');
    const plugin = createMonitorPlugin({ urls: ['https://example.com'], historyDir });
    const context = makeContext();
    plugin.setup!(context);
    const diffs = [makeDiff({ status: 'new', diffPercentage: 0 }), makeDiff({ status: 'pass', diffPercentage: 0 })];
    plugin.afterCompare!(diffs, context);
    await plugin.afterRun!(makeRunResult(diffs), context);

    expect(readRecentHistory(historyDir).map((entry) => entry.status).sort()).toEqual(['new', 'pass']);
    expect(JSON.parse(readFileSync(join(historyDir, 'last-run.json'), 'utf-8'))).toMatchObject({
      total: 2,
      passed: 1,
      alerted: 0,
      newPages: 1,
    });
  });

  it('treats exact percentage equality as within threshold', () => {
    const plugin = createMonitorPlugin({
      urls: ['https://example.com'],
      alertThreshold: 0.29,
      historyDir: join(tempDir, 'history'),
    });
    plugin.setup!(makeContext());

    plugin.afterCompare!([makeDiff({ diffPercentage: 29 })], makeContext());

    const historyDir = join(tempDir, 'history', urlToSlug('https://example.com'));
    const [file] = readdirSync(historyDir).filter((name) => name.endsWith('.json'));
    expect(JSON.parse(readFileSync(join(historyDir, file), 'utf-8')).status).toBe('pass');
  });

  it('does not overwrite history files when multiple viewports for the same URL complete in the same millisecond', () => {
    const plugin = createMonitorPlugin({
      urls: ['https://example.com'],
      alertThreshold: 0.05,
      historyDir: join(tempDir, 'history'),
    });
    plugin.setup!(makeContext());

    plugin.afterCompare!(
      [
        makeDiff({ viewport: 375, diffPercentage: 1 }),
        makeDiff({ viewport: 768, diffPercentage: 2 }),
        makeDiff({ viewport: 1440, diffPercentage: 3 }),
      ],
      makeContext(),
    );

    const historyDir = join(tempDir, 'history', urlToSlug('https://example.com'));
    const files = readdirSync(historyDir).filter((name) => name.endsWith('.json'));
    expect(files).toHaveLength(3);
  });

  it('records capture and tool errors as alerting errors even with a zero diff', async () => {
    const historyDir = join(tempDir, 'history');
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const plugin = createMonitorPlugin({
      urls: ['https://example.com'],
      alertThreshold: 0.05,
      alerts: { webhook: 'https://hooks.example.com/frontguard' },
      historyDir,
    });
    const context = makeContext();
    plugin.setup!(context);
    const diffs = [
      makeDiff({
        status: 'pass',
        diffPercentage: 0,
        error: 'Render error: browser failed to launch',
      }),
    ];

    plugin.afterCompare!(diffs, context);
    await plugin.afterRun!(makeRunResult(diffs), context);

    expect(diffs[0].status).toBe('error');
    expect(context.metadata.get('monitor:alerts')).toEqual([
      expect.objectContaining({
        status: 'error',
        diffPercentage: 0,
        error: 'Render error: browser failed to launch',
      }),
    ]);
    const historyFiles = readdirSync(join(historyDir, urlToSlug('https://example.com')));
    const history = JSON.parse(readFileSync(join(historyDir, urlToSlug('https://example.com'), historyFiles[0]), 'utf-8'));
    expect(history.status).toBe('error');

    const webhookPayload = JSON.parse(fetchMock.mock.calls[0][1].body as string) as AlertPayload;
    expect(webhookPayload.alerts[0].status).toBe('error');
    expect(webhookPayload.summary).toEqual({ total: 1, passed: 0, alerted: 1 });

    const summary = JSON.parse(readFileSync(join(historyDir, 'last-run.json'), 'utf-8'));
    expect(summary).toMatchObject({ total: 1, passed: 0, alerted: 1 });
    expect(summary.alerts[0].status).toBe('error');
  });

  it('alerts for every page when the run captured nothing', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);
    const plugin = createMonitorPlugin({
      urls: ['https://example.com', { path: 'https://example.com/pricing', threshold: 0.2 }],
      alerts: { webhook: 'https://hooks.example.com/frontguard' },
    });
    const context = makeContext();
    plugin.setup!(context);
    // The alerts of an earlier check in the same process are not news.
    plugin.afterCompare!([makeDiff({ diffPercentage: 90 })], context);
    await plugin.afterRun!(makeRunResult([]), context);

    const payload = JSON.parse(fetchMock.mock.calls[0][1].body as string) as AlertPayload;
    expect(payload.alerts).toEqual([
      { url: 'https://example.com', diffPercentage: 0, threshold: 0.05, status: 'error', error: 'No screenshot was captured' },
      { url: 'https://example.com/pricing', diffPercentage: 0, threshold: 0.2, status: 'error', error: 'No screenshot was captured' },
    ]);
    expect(payload.summary).toEqual({ total: 2, passed: 0, alerted: 2 });
  });

  it('afterRun saves run summary to historyDir', async () => {
    const historyDir = join(tempDir, 'history');
    const plugin = createMonitorPlugin({
      urls: ['https://example.com'],
      historyDir,
    });
    plugin.setup!(makeContext());

    // Run afterCompare first to populate alerts
    plugin.afterCompare!([makeDiff({ diffPercentage: 1 })], makeContext());

    // Then afterRun
    await plugin.afterRun!(makeRunResult([makeDiff()]), makeContext());

    const summaryPath = join(historyDir, 'last-run.json');
    expect(existsSync(summaryPath)).toBe(true);

    const summary = JSON.parse(readFileSync(summaryPath, 'utf-8'));
    expect(summary).toHaveProperty('timestamp');
    expect(summary).toHaveProperty('total');
    expect(summary).toHaveProperty('passed');
    expect(summary).toHaveProperty('alerted');
  });
});

describe('resolveMonitorUrls', () => {
  it('resolves config string and object routes against baseUrl', () => {
    expect(
      resolveMonitorUrls(
        ['/pricing', 'account', { path: 'settings', threshold: 0.01 }],
        'https://example.com/app/',
      ),
    ).toEqual([
      'https://example.com/app/pricing',
      'https://example.com/app/account',
      'https://example.com/app/settings',
    ]);
  });

  it('uses baseUrl when config has no routes', () => {
    expect(resolveMonitorUrls(undefined, 'https://example.com/app')).toEqual([
      'https://example.com/app',
    ]);
  });
});

describe('urlToSlug', () => {
  it('converts URLs to filesystem-safe slugs', () => {
    expect(urlToSlug('https://example.com')).toBe('example-com');
    expect(urlToSlug('https://staging.example.com/pricing')).toBe('staging-example-com-pricing');
    expect(urlToSlug('http://localhost:3000/')).toBe('localhost-3000');
    const names = ['/商品', '/価格', `/${'a'.repeat(300)}1`, `/${'a'.repeat(300)}2`].map((path) => urlToSlug(`https://shop.test${path}`));
    expect(new Set(names).size).toBe(4);
    expect(Math.max(...names.map((name) => name.length))).toBeLessThan(200);
  });
});

describe('AlertPayload structure', () => {
  it('has the correct shape', () => {
    const payload: AlertPayload = {
      tool: 'frontguard-monitor',
      timestamp: new Date().toISOString(),
      alerts: [
        {
          url: 'https://example.com',
          diffPercentage: 8.5,
          threshold: 0.05,
          status: 'regression',
        },
      ],
      summary: { total: 3, passed: 2, alerted: 1 },
    };

    expect(payload.tool).toBe('frontguard-monitor');
    expect(payload.alerts).toHaveLength(1);
    expect(payload.alerts[0].status).toBe('regression');
    expect(payload.summary.total).toBe(3);
    expect(payload.summary.passed).toBe(2);
    expect(payload.summary.alerted).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// History inspection (`monitor --history`)
// ---------------------------------------------------------------------------

describe('readRecentHistory / formatHistoryTable', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'frontguard-monitor-history-'));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  function writeEntry(slug: string, file: string, entry: HistoryEntry): void {
    const dir = join(tempDir, slug);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, file), JSON.stringify(entry, null, 2));
  }

  it('returns empty array when history dir does not exist', () => {
    expect(readRecentHistory(join(tempDir, 'nope'))).toEqual([]);
  });

  it('reads entries across slug dirs, newest-first, capped at limit', () => {
    writeEntry('example-com', '1.json', {
      url: 'https://example.com',
      timestamp: '2024-01-01T00:00:00.000Z',
      diffPercentage: 1,
      status: 'pass',
    });
    writeEntry('example-com', '2.json', {
      url: 'https://example.com',
      timestamp: '2024-01-03T00:00:00.000Z',
      diffPercentage: 9,
      status: 'alert',
    });
    writeEntry('staging-example-com', '3.json', {
      url: 'https://staging.example.com',
      timestamp: '2024-01-02T00:00:00.000Z',
      diffPercentage: 4,
      status: 'pass',
    });

    const records = readRecentHistory(tempDir);
    expect(records).toHaveLength(3);
    // newest first
    expect(records[0].timestamp).toBe('2024-01-03T00:00:00.000Z');
    expect(records[0].slug).toBe('example-com');
    expect(records[1].timestamp).toBe('2024-01-02T00:00:00.000Z');
    expect(records[2].timestamp).toBe('2024-01-01T00:00:00.000Z');

    const limited = readRecentHistory(tempDir, 2);
    expect(limited).toHaveLength(2);
    expect(limited[0].timestamp).toBe('2024-01-03T00:00:00.000Z');
  });

  it('skips malformed JSON entries gracefully', () => {
    const dir = join(tempDir, 'example-com');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'bad.json'), '{not valid json');
    writeEntry('example-com', 'good.json', {
      url: 'https://example.com',
      timestamp: '2024-01-01T00:00:00.000Z',
      diffPercentage: 2,
      status: 'pass',
    });

    const records = readRecentHistory(tempDir);
    expect(records).toHaveLength(1);
    expect(records[0].url).toBe('https://example.com');
  });

  it('formatHistoryTable shows a message when empty', () => {
    expect(formatHistoryTable([])).toBe('No monitoring history found.');
  });

  // R-1412
  it('formatHistoryTable tells a tiny change from none', () => {
    const entry = { url: 'https://example.com', timestamp: '2024-01-03T00:00:00.000Z', slug: 'example-com' };
    const table = formatHistoryTable([{ ...entry, diffPercentage: 0.004, status: 'alert' }, { ...entry, diffPercentage: 0, status: 'pass' }]);
    expect(table).toMatch(/alert +less than 0\.01%/);
    expect(table).toMatch(/pass +0\.00%/);
  });

  it('formatHistoryTable renders a readable table with header columns', () => {
    const table = formatHistoryTable([
      {
        url: 'https://example.com',
        timestamp: '2024-01-03T00:00:00.000Z',
        diffPercentage: 9.5,
        status: 'alert',
        slug: 'example-com',
      },
    ]);
    expect(table).toContain('TIMESTAMP');
    expect(table).toContain('STATUS');
    expect(table).toContain('DIFF %');
    expect(table).toContain('URL');
    expect(table).toContain('9.50%');
    expect(table).toContain('alert');
    expect(table).toContain('https://example.com');
  });
});

// ---------------------------------------------------------------------------
// Polling loop & graceful shutdown (`--interval` / `--watch`)
// ---------------------------------------------------------------------------

describe('runPollingLoop / createPollingController', () => {
  it('runs the requested number of iterations with maxIterations', async () => {
    const controller = createPollingController();
    let count = 0;
    const iterations = await runPollingLoop(controller, {
      intervalMs: 0,
      maxIterations: 3,
      sleep: async () => {},
      iterate: () => {
        count++;
      },
    });
    expect(iterations).toBe(3);
    expect(count).toBe(3);
  });

  it('stops cleanly when the controller is stopped (graceful shutdown)', async () => {
    const controller = createPollingController();
    let count = 0;
    const iterations = await runPollingLoop(controller, {
      intervalMs: 0,
      sleep: async () => {},
      iterate: () => {
        count++;
        if (count === 2) controller.stop(); // simulate SIGINT after 2 runs
      },
    });
    expect(controller.stopped).toBe(true);
    expect(iterations).toBe(2);
    expect(count).toBe(2);
  });

  it('does not start a new iteration when stopped before running', async () => {
    const controller = createPollingController();
    controller.stop();
    let count = 0;
    const iterations = await runPollingLoop(controller, {
      intervalMs: 0,
      sleep: async () => {},
      iterate: () => {
        count++;
      },
    });
    expect(iterations).toBe(0);
    expect(count).toBe(0);
  });

  it('forwards iteration errors to onError without breaking the loop', async () => {
    const controller = createPollingController();
    const errors: unknown[] = [];
    let count = 0;
    const iterations = await runPollingLoop(controller, {
      intervalMs: 0,
      maxIterations: 3,
      sleep: async () => {},
      onError: (err) => errors.push(err),
      iterate: () => {
        count++;
        throw new Error(`boom ${count}`);
      },
    });
    expect(iterations).toBe(3);
    expect(errors).toHaveLength(3);
    expect((errors[0] as Error).message).toBe('boom 1');
  });

  it('sleeps between iterations using the injected sleep', async () => {
    const controller = createPollingController();
    const sleeps: number[] = [];
    await runPollingLoop(controller, {
      intervalMs: 5000,
      maxIterations: 2,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      iterate: () => {},
    });
    // Only one sleep between the two iterations (none after the last).
    expect(sleeps).toEqual([5000]);
  });

  // R-917
  it('reports a webhook that redirects, and does not follow it without the alert', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 301 });
    vi.stubGlobal('fetch', fetchMock);
    try {
      await sendWebhookAlert('http://hooks.example.com/T0/secret', { tool: 'frontguard-monitor', timestamp: '2026-01-01T00:00:00.000Z', alerts: [], summary: { total: 1, passed: 0, alerted: 1 } });
      expect(fetchMock.mock.calls[0]![1].redirect).toBe('manual');
      expect(warn.mock.calls).toEqual([['[frontguard-monitor] hooks.example.com answered the webhook alert with a redirect (301), so it is not certain that the alert arrived. Look there. If the webhook has moved, use its new address']]);
      // R-943: "done, see the result there".
      fetchMock.mockResolvedValue({ ok: false, status: 303 });
      await sendWebhookAlert('http://hooks.example.com/T0/secret', { tool: 'frontguard-monitor', timestamp: '2026-01-01T00:00:00.000Z', alerts: [], summary: { total: 1, passed: 0, alerted: 1 } });
      expect(warn).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
      warn.mockRestore();
    }
  });

  // R-933
  it('sends the alert again to where a 307 or 308 leads', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 308, headers: { location: '/hook/' } }))
      .mockResolvedValueOnce(new Response('ok'));
    vi.stubGlobal('fetch', fetchMock);
    try {
      await sendWebhookAlert('https://hooks.example.com/hook', { tool: 'frontguard-monitor', timestamp: '2026-01-01T00:00:00.000Z', alerts: [], summary: { total: 1, passed: 0, alerted: 1 } });
      expect(fetchMock.mock.calls.map(([address, init]) => [String(address), init.method, init.body.length > 50])).toEqual([
        ['https://hooks.example.com/hook', 'POST', true], ['https://hooks.example.com/hook/', 'POST', true],
      ]);
      expect(warn).not.toHaveBeenCalled();
      fetchMock.mockReset().mockImplementation(async () => new Response(null, { status: 307, headers: { location: '/again' } }));
      await sendWebhookAlert('https://hooks.example.com/hook', { tool: 'frontguard-monitor', timestamp: '2026-01-01T00:00:00.000Z', alerts: [], summary: { total: 1, passed: 0, alerted: 1 } });
      expect(fetchMock).toHaveBeenCalledTimes(4);
      expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('with a redirect (307)'));
    } finally {
      vi.unstubAllGlobals();
      warn.mockRestore();
    }
  });

  // R-1072
  it('sends the login of a webhook address as a header, and never prints it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 307, headers: { location: '/new' } }))
      .mockRejectedValue(new TypeError('fetch failed'));
    vi.stubGlobal('fetch', fetchMock);
    try {
      await sendWebhookAlert('https://us%40er:p%3Aw@hooks.example.com/x?token=sek', { tool: 'frontguard-monitor', timestamp: '', alerts: [], summary: { total: 1, passed: 0, alerted: 1 } });
      expect(fetchMock.mock.calls.map(([url, init]) => [url, init.headers.Authorization])).toEqual(
        ['https://hooks.example.com/x?token=sek', 'https://hooks.example.com/new'].map((url) => [url, `Basic ${Buffer.from('us@er:p:w').toString('base64')}`]));
      expect(warn.mock.calls.flat().join()).toMatch(/hooks\.example\.com failed: fetch failed$/);
      expect(() => createMonitorPlugin({ urls: ['https://a.test'], alerts: { webhook: 'ftp://user:pw@a.test' } }).setup!(makeContext())).toThrow(/^(?!.*pw@)/);
    } finally {
      vi.unstubAllGlobals();
      warn.mockRestore();
    }
  });

  // R-1093
  it('takes a plain % in the password of a webhook as it is', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('ok'));
    vi.stubGlobal('fetch', fetchMock);
    try {
      await sendWebhookAlert('http://me:50%off@127.0.0.1:9/x', { tool: 'frontguard-monitor', timestamp: '', alerts: [], summary: { total: 1, passed: 0, alerted: 1 } });
      expect(fetchMock.mock.calls[0]![1].headers.Authorization).toBe(`Basic ${Buffer.from('me:50%off').toString('base64')}`);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('goes on with a warning when the webhook cannot be reached', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('fetch failed', { cause: new Error('ECONNREFUSED') }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      await sendWebhookAlert('https://hooks.example.com/services/T0/secret', {
        tool: 'frontguard-monitor',
        timestamp: '2026-01-01T00:00:00.000Z',
        alerts: [],
        summary: { total: 1, passed: 0, alerted: 1 },
      });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('hooks.example.com failed: fetch failed (ECONNREFUSED)'));
      expect(warn.mock.calls.flat().join()).not.toContain('secret');
      expect(fetchMock.mock.calls[0]![1].signal).toBeInstanceOf(AbortSignal);
    } finally {
      vi.unstubAllGlobals();
      warn.mockRestore();
    }
  });
});

describe('a monitored address with a secret in it', () => {
  it('is opened with it, and named without it in the history, the alert and the baseline', async () => {
    const historyDir = mkdtempSync(join(tmpdir(), 'frontguard-monitor-secret-'));
    try {
      const plugin = createMonitorPlugin({ urls: ['https://example.com/?plan=pro&token=abc123'], historyDir });
      const ctx = makeContext();
      await plugin.setup!(ctx);
      const [route] = (await plugin.afterDiscover!([], ctx.config))!;
      const name = 'https://example.com/?plan=pro';
      expect(route).toMatchObject({ path: name, label: name, address: 'https://example.com/?plan=pro&token=abc123' });
      await plugin.afterCompare!([makeDiff({ route: route!, status: 'regression', diffPercentage: 50 })], ctx);
      expect(ctx.metadata.get('monitor:alerts')).toMatchObject([{ url: name }]);
      const { token, ...metadata } = { token: 'abc123', ...Object.fromEntries(ctx.metadata) };
      expect(JSON.stringify(metadata)).not.toContain(token);
      expect(readdirSync(historyDir)).toEqual(['example-com-plan-pro']);
    } finally {
      rmSync(historyDir, { recursive: true, force: true });
    }
  });
});
