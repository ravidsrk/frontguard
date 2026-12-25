import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chromium, type Browser } from 'playwright';
import { PNG } from 'pngjs';
import { afterAll, beforeAll, describe, it, expect, vi } from 'vitest';
import { executeTask } from '../../src/render/playwright.js';
import { verifyFix, createSandbox } from '../../src/sandbox/verify-fix.js';
import { LocalSandbox } from '../../src/sandbox/local.js';
import { DaytonaSandbox } from '../../src/sandbox/daytona.js';
import type { Sandbox } from '../../src/sandbox/types.js';
import type { DiffResult, SuggestedFix, FrontguardConfig } from '../../src/core/types.js';
import { logger } from '../../src/utils/logger.js';
import { createTestPng } from '../fixtures/helpers.js';

const baseConfig = {
  version: 1,
  baseUrl: 'http://localhost:3000',
  viewports: [1440],
  browsers: ['chromium'],
  threshold: 0.1,
} as unknown as FrontguardConfig;

const fix: SuggestedFix = {
  fixType: 'css',
  category: 'overflow-fix',
  patch: '.card { overflow: hidden; }',
  confidence: 0.8,
  explanation: 'fix',
};

function makeDiff(baseline?: Buffer): DiffResult {
  return {
    route: { path: '/dashboard' },
    viewport: 1440,
    browser: 'chromium',
    status: 'regression',
    diffPercentage: 5,
    baselineImage: baseline,
  } as unknown as DiffResult;
}

/** A scriptable fake sandbox. */
class FakeSandbox implements Sandbox {
  created = false;
  destroyed = false;
  patches: string[] = [];
  lastParams?: import('../../src/sandbox/types.js').SandboxScreenshotParams;
  constructor(private readonly shot: Buffer, private readonly failOn?: 'create' | 'screenshot') {}
  async create() {
    if (this.failOn === 'create') throw new Error('boom-create');
    this.created = true;
  }
  async applyPatch(p: { content: string }) {
    this.patches.push(p.content);
  }
  async screenshot(params: import('../../src/sandbox/types.js').SandboxScreenshotParams) {
    this.lastParams = params;
    if (this.failOn === 'screenshot') throw new Error('boom-shot');
    return this.shot;
  }
  async destroy() {
    this.destroyed = true;
  }
}

describe('createSandbox', () => {
  it('returns LocalSandbox for local', () => {
    expect(createSandbox('local')).toBeInstanceOf(LocalSandbox);
  });
  it('returns DaytonaSandbox for daytona', () => {
    expect(createSandbox('daytona')).toBeInstanceOf(DaytonaSandbox);
  });
});

describe('verifyFix', () => {
  it('verifies a fix that restores the baseline (within threshold)', async () => {
    const baseline = createTestPng(20, 20, 0, 0, 0);
    const sandbox = new FakeSandbox(baseline); // after-fix == baseline → 0% diff
    const result = await verifyFix(makeDiff(baseline), fix, baseConfig, {
      baseUrl: 'http://localhost:3000',
      sandboxImpl: sandbox,
    });
    expect(result.fixApplied).toBe(true);
    expect(result.verified).toBe(true);
    expect(result.diffPercentage).toBe(0);
    expect(sandbox.patches).toContain(fix.patch);
    expect(sandbox.destroyed).toBe(true);
  });

  it('rejects a fix that does not help (over threshold)', async () => {
    const baseline = createTestPng(20, 20, 0, 0, 0);
    const broken = createTestPng(20, 20, 255, 255, 255);
    const sandbox = new FakeSandbox(broken);
    const result = await verifyFix(makeDiff(baseline), fix, baseConfig, {
      baseUrl: 'http://localhost:3000',
      sandboxImpl: sandbox,
    });
    expect(result.fixApplied).toBe(true);
    expect(result.verified).toBe(false);
  });

  it('returns error when no baseline image present', async () => {
    const result = await verifyFix(makeDiff(undefined), fix, baseConfig, {
      baseUrl: 'http://localhost:3000',
      sandboxImpl: new FakeSandbox(createTestPng(10, 10)),
    });
    expect(result.fixApplied).toBe(false);
    expect(result.verified).toBe(false);
    expect(result.error).toBeDefined();
  });

  it('cleans up the sandbox even when screenshot throws', async () => {
    const baseline = createTestPng(20, 20, 0, 0, 0);
    const sandbox = new FakeSandbox(baseline, 'screenshot');
    const result = await verifyFix(makeDiff(baseline), fix, baseConfig, {
      baseUrl: 'http://localhost:3000',
      sandboxImpl: sandbox,
    });
    expect(result.fixApplied).toBe(false);
    expect(result.error).toContain('boom-shot');
    expect(sandbox.destroyed).toBe(true); // guaranteed cleanup
  });

  it('cleans up the sandbox even when create throws', async () => {
    const baseline = createTestPng(20, 20, 0, 0, 0);
    const sandbox = new FakeSandbox(baseline, 'create');
    const result = await verifyFix(makeDiff(baseline), fix, baseConfig, {
      baseUrl: 'http://localhost:3000',
      sandboxImpl: sandbox,
    });
    expect(result.fixApplied).toBe(false);
    expect(sandbox.destroyed).toBe(true);
  });

  it('threads config.maxHeight into the sandbox screenshot params', async () => {
    const baseline = createTestPng(20, 20, 0, 0, 0);
    const sandbox = new FakeSandbox(baseline);
    const cfg = { ...baseConfig, maxHeight: 5000 } as unknown as FrontguardConfig;
    await verifyFix(makeDiff(baseline), fix, cfg, {
      baseUrl: 'http://localhost:3000',
      sandboxImpl: sandbox,
    });
    expect(sandbox.lastParams?.maxHeight).toBe(5000);
  });

  it('verifies an effective fix on a tall page (baseline cropped to maxHeight)', async () => {
    // The main renderer crops the baseline to maxHeight; the sandbox crops the
    // after-fix buffer identically, so dimensions match and the diff is real
    // instead of always 100%.
    const maxHeight = 100;
    const baselineCropped = createTestPng(20, maxHeight, 0, 0, 0);
    // Fake sandbox returns a buffer already cropped to the same dimensions.
    const sandbox = new FakeSandbox(baselineCropped);
    const cfg = { ...baseConfig, maxHeight } as unknown as FrontguardConfig;
    const result = await verifyFix(makeDiff(baselineCropped), fix, cfg, {
      baseUrl: 'http://localhost:3000',
      sandboxImpl: sandbox,
    });
    expect(sandbox.lastParams?.maxHeight).toBe(maxHeight);
    expect(result.verified).toBe(true);
    expect(result.diffPercentage).toBe(0);
  });

  it('tries a fix on this machine, and says why once, when Daytona cannot do it', async () => {
    const baseline = createTestPng(20, 20, 0, 0, 0);
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const start = vi.spyOn(DaytonaSandbox.prototype, 'create').mockRejectedValue(new Error('Daytona could not start the snapshot'));
    const check = (baseUrl: string) => {
      const localImpl = new FakeSandbox(baseline);
      return verifyFix(makeDiff(baseline), fix, baseConfig, { baseUrl, sandbox: 'daytona', localImpl });
    };
    try {
      expect(await check('http://localhost:3000')).toMatchObject({ verified: true });
      expect(await check('http://localhost:3000')).toMatchObject({ verified: true });
      expect(start).not.toHaveBeenCalled();
      expect(await check('https://preview.example.com')).toMatchObject({ verified: true });
      expect(warn.mock.calls.flat()).toEqual([
        'Fixes are tried in a browser on this machine. Daytona cannot open http://localhost:3000, because only this machine or its network can reach that address',
        'Fixes are tried in a browser on this machine. Daytona could not start the snapshot',
      ]);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('does not verify a page that the run would still fail, however small the spot is', async () => {
    const baseline = createTestPng(1440, 900, 255, 255, 255);
    const png = PNG.sync.read(baseline);
    for (let y = 100; y < 120; y++) {
      for (let x = 100; x < 130; x++) png.data.set([255, 0, 0, 255], (y * 1440 + x) * 4);
    }
    const result = await verifyFix(makeDiff(baseline), { ...fix, patch: '.nothing { color: red; }' }, baseConfig, {
      baseUrl: 'http://localhost:3000',
      sandboxImpl: new FakeSandbox(PNG.sync.write(png)),
    });
    expect(result.fixApplied).toBe(true);
    expect(result.diffPercentage).toBeCloseTo(0.046, 2);
    expect(result.verified).toBe(false);
  });

  it('does not call a page restored because its route allows large changes', async () => {
    const baseline = createTestPng(20, 20, 0, 0, 0);
    // 25% of the pixels differ, in one block. The run fails that whatever the limit is.
    const png = PNG.sync.read(baseline);
    for (let i = 0; i < png.data.length / 4 / 4; i++) png.data[i * 4] = 255;
    const diff = makeDiff(baseline);
    (diff.route as { threshold?: number }).threshold = 0.5;
    const result = await verifyFix(diff, fix, baseConfig, {
      baseUrl: 'http://localhost:3000',
      sandboxImpl: new FakeSandbox(PNG.sync.write(png)),
    });
    expect(result).toMatchObject({ fixApplied: true, diffPercentage: 25, verified: false });
  });
});

describe('verifyFix repeats the capture of the shot', () => {
  let browser: Browser;
  let server: Server;
  let baseUrl: string;
  let broken = false;

  beforeAll(async () => {
    browser = await chromium.launch();
    server = createServer((req, res) => {
      res.setHeader('content-type', 'text/html');
      const signedIn = req.headers.cookie?.includes('user=1');
      res.end(`<!doctype html><style>
        body { margin: 0; background: #fff }
        @media (prefers-color-scheme: dark) { body { background: #111 } }
        .card { width: 200px; height: 200px; background: #36c; ${broken ? 'margin-left: 100px;' : ''} }
      </style><div class="card">${signedIn ? '' : 'Sign in'}</div>
      <p id="time"></p><p id="noise"></p><button onclick="this.remove()">Close</button>
      <script>document.getElementById('time').textContent = Date.now(); document.getElementById('noise').textContent = performance.timeOrigin</script>`);
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    server?.close();
  });

  it('verifies a right fix in dark mode, signed in, with a frozen clock, ignore rules and actions', async () => {
    const config = {
      ...baseConfig,
      baseUrl,
      threshold: 0,
      freezeTime: true,
      ignore: [{ selector: '#noise' }],
      auth: {
        storageState: {
          cookies: [
            { name: 'user', value: '1', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' },
          ],
          origins: [],
        },
      },
    } as unknown as FrontguardConfig;
    const task = {
      route: { path: '/', actions: [{ type: 'click' as const, selector: 'button' }] },
      viewport: 400,
      browser: 'chromium' as const,
      mode: 'dark',
      modeConfig: { colorScheme: 'dark' as const },
    };
    const shot = await executeTask(task, config, new Map([['chromium', browser]]));
    broken = true;
    try {
      const diff = { ...makeDiff(shot.buffer), ...task } as DiffResult;
      const check = (patch: string) => verifyFix(diff, { ...fix, patch }, config, { baseUrl });
      expect(await check('.card { margin-left: 0; }')).toEqual({ fixApplied: true, diffPercentage: 0, verified: true });
      expect((await check('.card { margin-left: 50px; }')).verified).toBe(false);
    } finally {
      broken = false;
    }
  }, 60_000);

  it('says which settings a Daytona render leaves out', () => {
    const task = { route: { path: '/', colorScheme: 'dark' as const }, viewport: 400, browser: 'chromium' as const };
    const params = { url: baseUrl, viewport: 400, browser: 'chromium' as const };
    const config = { ...baseConfig, ignore: [{ selector: '.ad' }] };
    const sandbox = new DaytonaSandbox();
    expect(sandbox.difference({ ...params, capture: { task, config } })).toMatch(/without colorScheme, ignore/);
    expect(
      sandbox.difference({ ...params, capture: { task: { ...task, route: { path: '/' } }, config: baseConfig } }),
    ).toBeUndefined();
  });
});
