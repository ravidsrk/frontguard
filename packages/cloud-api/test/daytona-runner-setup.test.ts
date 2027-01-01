/** Sandbox setup: failing commands, browser versions, baselines and ignored regions (C-16, C-21, C-27, C-28, C-47, C-48). */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Exec = { exitCode: number; result: string };
const h = vi.hoisted(() => ({
  hasSnapshot: false,
  /** How many sandboxes from the image do not start. */
  failedStarts: 0,
  created: [] as Array<Record<string, unknown>>,
  commands: [] as Array<{ command: string; cwd?: string }>,
  uploads: new Map<string, Buffer>(),
  images: [] as string[],
  unreadable: 'no image',
  onDownload: () => {},
  /** The time limit in seconds of each download of an image. */
  limits: [] as unknown[],
  deleted: 0,
  exec: (_command: string): { exitCode: number; result: string } | Promise<never> => ({ exitCode: 0, result: '' }),
}));

vi.mock('@daytona/sdk', () => ({
  Daytona: class {
    v0 = {
      create: async (options: Record<string, unknown>) => {
        h.created.push(options);
        if (options.snapshot && !h.hasSnapshot) throw new Error('snapshot not found');
        if (options.image && h.failedStarts-- > 0) throw new Error('no capacity');
        return {
          getUserHomeDir: async () => '/home/daytona',
          fs: {
            uploadFile: async (bytes: Buffer, path: string) => void h.uploads.set(path, Buffer.from(bytes)),
            downloadFile: async (path: string, limit?: number) => {
              if (path.includes('/images/')) {
                h.limits.push(limit);
                if (path.includes(h.unreadable)) throw new Error('connection lost');
                h.onDownload();
                return Buffer.from(path);
              }
              throw new Error('not found');
            },
            listFiles: async () => h.images.map((name) => ({ name })),
          },
          process: {
            executeCommand: async (command: string, cwd?: string) => {
              h.commands.push({ command, cwd });
              return h.exec(command);
            },
          },
        };
      },
      delete: async () => void h.deleted++,
    };
  },
}));

import { executeInSandbox, FRONTGUARD_CLI_VERSION, FRONTGUARD_SNAPSHOT, routesWithMasks } from '../src/daytona-runner.js';
import { InMemoryStore } from '../src/db/store.js';
import { processRun } from '../src/processor.js';
import { persistScreenshots } from '../src/storage/persist-screenshots.js';
import { MemoryScreenshotStore } from '../src/storage/screenshots.js';
import type { Run } from '../src/types.js';

const row = (route: string, viewport = 1440) => ({
  route,
  viewport,
  browser: 'chromium',
  status: 'pass',
  diffPercentage: 0,
  comparisonMethod: 'pixelmatch',
});
const report = (...rows: unknown[]): Exec => ({ exitCode: 0, result: JSON.stringify({ diffs: rows }) });
const request = {
  url: 'https://shop.example.com',
  routes: [{ path: '/' }],
  viewports: [1440],
  browsers: ['chromium'],
  threshold: 0.01,
  daytonaApiKey: 'dt_key',
};
const baselineRestore = {
  bucket: { get: async () => ({ arrayBuffer: async () => new Uint8Array([1]).buffer as ArrayBuffer }) },
  baselines: [{ route: '/', viewport: 1440, browser: 'chromium', r2Key: 'k' }],
};
/** Answers `frontguard run` with a report, and every other command with success unless it matches. */
const answer = (failing?: RegExp) => (command: string): Exec => {
  if (failing?.test(command)) return { exitCode: 1, result: 'npm error 404 no such version' };
  return command.startsWith('frontguard run') ? report(row('/')) : { exitCode: 0, result: '' };
};

beforeEach(() => {
  h.hasSnapshot = false;
  h.failedStarts = 0;
  h.created.length = h.commands.length = h.images.length = h.deleted = 0;
  h.uploads.clear();
  h.unreadable = 'no image';
  h.onDownload = () => {};
  h.exec = answer();
});

describe('sandbox setup', () => {
  it.each([[1, true], [2, false]])('starts a sandbox again once: after %i failed starts it runs: %s', async (failures, runs) => {
    h.failedStarts = failures;
    const running = executeInSandbox(request);
    if (runs) await expect(running).resolves.toMatchObject({ results: [{ route: '/' }] });
    else await expect(running).rejects.toThrow('no capacity');
    expect(h.created.filter((options) => options.image)).toHaveLength(2);
  });

  it.each([
    ['the CLI', /npm install -g/, 'Installing the Frontguard CLI failed (exit code 1): npm error 404'],
    ['the browsers', /playwright install/, 'Installing the browsers failed (exit code 1)'],
  ])('stops with the output when installing %s fails, and deletes the sandbox', async (_what, failing, message) => {
    h.exec = answer(failing);
    await expect(executeInSandbox(request)).rejects.toThrow(message);
    expect(h.commands.some((c) => c.command.startsWith('frontguard run'))).toBe(false);
    expect(h.deleted).toBe(1);
  });

  it('stops when the baselines cannot be committed instead of comparing with nothing', async () => {
    h.exec = answer(/ commit /);
    await expect(executeInSandbox({ ...request, baselineRestore })).rejects.toThrow('Preparing the baselines failed');
  });

  it('commits only the baseline images', async () => {
    await executeInSandbox({ ...request, baselineRestore });
    const adds = h.commands.map((c) => c.command).filter((c) => / add /.test(c));
    expect(adds).toEqual([expect.stringMatching(/ add baselines$/)]);
  });

  it('makes the home folder a git repository, also when there is no baseline yet', async () => {
    await executeInSandbox(request);
    const commands = h.commands.map((c) => c.command);
    const init = commands.findIndex((c) => / init -q$/.test(c));
    expect(init).toBeGreaterThanOrEqual(0);
    expect(init).toBeLessThan(commands.findIndex((c) => c.startsWith('frontguard run')));
    expect(commands.some((c) => c.includes('--orphan'))).toBe(false);
  });

  it('reports a CLI that exits without results', async () => {
    h.exec = (command) =>
      command.startsWith('frontguard run') ? { exitCode: 2, result: 'Invalid config' } : { exitCode: 0, result: '' };
    await expect(executeInSandbox(request)).rejects.toThrow('frontguard run failed (exit code 2): Invalid config');
  });

  it('passes on which pages the CLI did not check, and why', async () => {
    const left = { notChecked: ['/old', '/x'], notCheckedReasons: { '/old': 'the app answered HTTP 404' } };
    h.exec = (command) =>
      command.startsWith('frontguard run') ? { exitCode: 0, result: JSON.stringify({ diffs: [row('/')], ...left }) } : { exitCode: 0, result: '' };
    expect(await executeInSandbox(request)).toMatchObject(left);
    h.exec = answer();
    expect(await executeInSandbox(request)).not.toHaveProperty('notChecked');
  });

  it('keeps the results when the exit code only says that something changed', async () => {
    h.exec = (command) =>
      command.startsWith('frontguard run') ? { ...report(row('/')), exitCode: 1 } : { exitCode: 0, result: '' };
    expect((await executeInSandbox(request)).results).toHaveLength(1);
  });

  it("installs the requested browsers with the CLI's own Playwright, after the CLI", async () => {
    await executeInSandbox({ ...request, browsers: ['chromium', 'webkit'] });
    const commands = h.commands.map((c) => c.command);
    expect(commands[0]).toBe(`npm install -g @frontguard/cli@${FRONTGUARD_CLI_VERSION}`);
    expect(commands[1]).toBe(
      `npm exec --yes --package=@frontguard/cli@${FRONTGUARD_CLI_VERSION} -- playwright install --with-deps chromium webkit`,
    );
  });

  it('uses a snapshot that belongs to the CLI version, and then installs nothing', async () => {
    h.hasSnapshot = true;
    await executeInSandbox(request);
    expect(h.created[0]).toMatchObject({ snapshot: FRONTGUARD_SNAPSHOT });
    expect(FRONTGUARD_SNAPSHOT).toContain(FRONTGUARD_CLI_VERSION.replaceAll('.', '-'));
    expect(h.commands.map((c) => c.command)).toEqual([expect.stringMatching(/^git .*init -q$/), expect.stringMatching(/^frontguard run/)]);
  });

  it('counts the sandbox time of a run that failed', async () => {
    vi.useFakeTimers();
    try {
      h.exec = (command) => {
        if (!command.startsWith('frontguard run')) return { exitCode: 0, result: '' };
        vi.advanceTimersByTime(300_000);
        return Promise.reject(new Error('timed out'));
      };
      const run = { ...request, id: 'r', status: 'queued', ai: null, results: null, reportUrl: null, createdAt: '' } as unknown as Run;
      await processRun(run, { DAYTONA_API_KEY: 'dt_key' });
      expect(run).toMatchObject({ status: 'failed', error: 'timed out', duration: 300_000 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('names the page of every image, also when two names look the same', async () => {
    h.exec = (command) =>
      command.startsWith('frontguard run') ? report(row('/a/b'), row('/a-b')) : { exitCode: 0, result: '' };
    h.images = ['0_a_b_1440_chromium_0_current.png', '1_a_b_1440_chromium_0_current.png', 'a_b_1440_chromium_0_diff.png'];
    const { screenshots } = await executeInSandbox(request);
    expect(screenshots.map((s) => s.route)).toEqual(['/a/b', '/a-b', undefined]);
  });

  // R-622: 300 images of 4 MB each do not fit into the 128 MB of a Worker.
  it('has one image in memory at a time, and does not count the time in which they are stored', async () => {
    vi.useFakeTimers();
    try {
      const paths = Array.from({ length: 30 }, (_, i) => `/p${i}`);
      h.exec = (command) => (command.startsWith('frontguard run') ? report(...paths.map((path) => row(path))) : { exitCode: 0, result: '' });
      h.images = paths.map((path, i) => `${i}_${path.slice(1)}_1440_chromium_0_current.png`);
      h.unreadable = '7_p7_';
      let [inMemory, most] = [0, 0];
      h.onDownload = () => {
        vi.advanceTimersByTime(10);
        most = Math.max(most, ++inMemory);
      };
      const store = new InMemoryStore();
      const blobs = new MemoryScreenshotStore();
      const put = blobs.put.bind(blobs);
      blobs.put = async (key, bytes) => {
        vi.advanceTimersByTime(1000);
        await put(key, bytes);
        inMemory--;
      };
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const run = { ...request, routes: paths.map((path) => ({ path })), id: 'r', status: 'queued', ai: null, results: null, reportUrl: null, createdAt: '' } as unknown as Run;
      const running = processRun(run, { DAYTONA_API_KEY: 'dt_key' }, async (shots) => void (await persistScreenshots(store, blobs, 'ann', 'r', shots, { routes: paths })));
      // The two pauses before the image that cannot be read is given up.
      await vi.advanceTimersByTimeAsync(1200);
      await running;
      expect(most).toBe(1);
      const shots = await store.listScreenshots('r');
      expect(shots.map((shot) => shot.route)).toEqual(paths.filter((path) => path !== '/p7'));
      expect(Buffer.from((await blobs.get(shots[0]!.r2Key))!).toString()).toContain('/images/0_p0_');
      expect(run).toMatchObject({ status: 'completed', duration: 29 * 10 + 1200 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('waits half a minute for an image, and does not wait for hundreds of them when the sandbox stalls', async () => {
    vi.useFakeTimers();
    try {
      const paths = Array.from({ length: 100 }, (_, i) => `/p${i}`);
      h.exec = (command) => (command.startsWith('frontguard run') ? report(...paths.map((path) => row(path))) : { exitCode: 0, result: '' });
      h.images = paths.map((path, i) => `${i}_${path.slice(1)}_1440_chromium_0_current.png`);
      [h.limits, h.unreadable] = [[], 'no image'];
      h.onDownload = () => {
        vi.setSystemTime(Date.now() + 30_000);
        throw new Error('timeout of 30000ms exceeded');
      };
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const failures: unknown[] = [];
      const running = executeInSandbox({
        ...request,
        daytonaApiKey: 'dt_key',
        routes: paths.map((path) => ({ path })),
        onImages: async (images) => {
          for (const { bytes } of images) await (bytes as () => Promise<Uint8Array>)().catch((err: Error) => failures.push(err.message));
        },
      } as never);
      await vi.advanceTimersByTimeAsync(60_000);
      await running;
      expect(new Set(h.limits)).toEqual(new Set([30]));
      expect(h.limits.length).toBeLessThanOrEqual(15);
      expect(failures).toHaveLength(100);
      expect(failures.at(-1)).toBe('The sandbox took too long to send the images');
    } finally {
      h.onDownload = () => {};
      vi.useRealTimers();
    }
  });

  it('finds the page of a result whose name the CLI printed without its secret', async () => {
    const token = (id: string) => `eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkw${id}.dozjgNryP4J3jVmNHl0w5N`;
    const paths = ['/', `/reset/${token('a')}`, `/reset/${token('b')}`, '/plain'];
    const printed = '/reset/[REDACTED]';
    h.exec = (command) =>
      command.startsWith('frontguard run') ? report(row('/'), row(printed), row(printed), row('/plain'), row('/other')) : { exitCode: 0, result: '' };
    const { results } = await executeInSandbox({ ...request, routes: paths.map((path) => ({ path })) });
    expect(results.map((r) => r.route)).toEqual([...paths, '/other']);
  });
});

describe('ignored regions', () => {
  const mask = { route: '/', viewport: 375, x: 1, y: 2, width: 3, height: 4 };

  it('passes a region to its page and width only', () => {
    expect(
      routesWithMasks({ routes: [{ path: '/' }, { path: '/about' }], viewports: [375, 1440], masks: [mask] }),
    ).toEqual([
      { path: '/', viewport: [375], ignore: [{ rect: { x: 1, y: 2, width: 3, height: 4 } }] },
      { path: '/', viewport: [1440] },
      { path: '/about' },
    ]);
    expect(routesWithMasks({ routes: [{ path: '/' }], viewports: [1440], masks: [mask] })).toEqual([{ path: '/' }]);
  });

  it('paints the region over the stored baseline too', async () => {
    await executeInSandbox({ ...request, viewports: [1440], baselineRestore, masks: [{ ...mask, viewport: 1440 }] });
    const script = h.uploads.get('/home/daytona/mask-baselines.cjs')!;
    expect(h.commands.map((c) => c.command)).toContain('node mask-baselines.cjs "$(npm root -g)"');

    // Run the uploaded script on a real PNG.
    const { PNG } = createRequire(import.meta.url)('pngjs') as typeof import('pngjs');
    const dir = mkdtempSync(join(tmpdir(), 'fg-mask-'));
    try {
      const file = 'baselines/_root/1440/chromium.png';
      mkdirSync(join(dir, dirname(file)), { recursive: true });
      const png = new PNG({ width: 6, height: 5 });
      png.data.fill(255);
      writeFileSync(join(dir, file), PNG.sync.write(png));
      writeFileSync(join(dir, 'masks.json'), h.uploads.get('/home/daytona/masks.json')!);
      writeFileSync(join(dir, 'mask-baselines.cjs'), script);
      // The CLI and its pngjs, as `npm root -g` would hold them.
      const globalRoot = join(dir, 'global');
      mkdirSync(join(globalRoot, '@frontguard/cli/node_modules/pngjs'), { recursive: true });
      const real = createRequire(import.meta.url).resolve('pngjs');
      writeFileSync(join(globalRoot, '@frontguard/cli/package.json'), '{}');
      writeFileSync(
        join(globalRoot, '@frontguard/cli/node_modules/pngjs/index.js'),
        `module.exports = require(${JSON.stringify(real)});`,
      );
      execFileSync(process.execPath, ['mask-baselines.cjs', globalRoot], { cwd: dir });

      const masked = PNG.sync.read(readFileSync(join(dir, file)));
      const at = (x: number, y: number) => masked.data[(y * masked.width + x) * 4];
      expect([at(1, 2), at(3, 4)]).toEqual([128, 128]);
      expect([at(0, 2), at(4, 2), at(1, 1)]).toEqual([255, 255, 255]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
