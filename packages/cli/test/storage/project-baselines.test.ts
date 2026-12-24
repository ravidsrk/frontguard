import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configSchema } from '../../src/core/config.js';
import type { FrontguardConfig, Reporter, Route, ScreenshotResult } from '../../src/core/types.js';

const mocks = vi.hoisted(() => ({ pixels: 'x' }));
vi.mock('../../src/render/playwright.js', () => ({
  failedCaptures: () => [],
  renderPages: async (routes: Route[], config: FrontguardConfig): Promise<ScreenshotResult[]> =>
    routes.flatMap((route) =>
      config.viewports.map((viewport) => ({
        route, viewport, browser: 'chromium' as const, buffer: Buffer.from(mocks.pixels),
        domSnapshot: '', consoleErrors: [], timestamp: 0, duration: 1,
      })),
    ),
}));

import { runPipeline, updateBaselines } from '../../src/core/pipeline.js';
import { SetupError } from '../../src/core/pipeline-errors.js';
import { runPruneBaselines } from '../../src/cli/prune-baselines.js';
import { GitOrphanStorage } from '../../src/storage/git-orphan.js';
import { ProjectFolder } from '../../src/storage/project-folder.js';
import { undoLastBaselines } from '../../src/storage/undo-baselines.js';
import { logger } from '../../src/utils/logger.js';

const reporter = (): Reporter => ({
  onStageStart: vi.fn(), onStageProgress: vi.fn(), onStageComplete: vi.fn(), onComplete: vi.fn(), onError: vi.fn(),
});

describe('two apps in one repository', () => {
  let top: string;
  const start = process.cwd();
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: top, encoding: 'utf8' }).trim();
  const images = (): string[] =>
    git('ls-tree', '-r', '--name-only', 'frontguard-baselines').split('\n').filter((file) => file.endsWith('.png'));
  const config = (over: Partial<FrontguardConfig> = {}): FrontguardConfig =>
    configSchema.parse({
      baseUrl: 'http://127.0.0.1:1', routes: ['/'], viewports: [375], smartRender: false, explicitBaseUrl: true, ...over,
    }) as FrontguardConfig;
  const update = async (folder: string, pixels: string, over: Partial<FrontguardConfig> = {}): Promise<void> => {
    process.chdir(join(top, folder));
    mocks.pixels = pixels;
    await updateBaselines(config(over), reporter());
  };
  const saved = async (project?: string, route = '/'): Promise<string | undefined> => {
    const storage = new GitOrphanStorage(top, project ? { project } : {});
    await storage.init();
    return (await storage.readBaseline(route, 375, 'chromium'))?.toString();
  };

  beforeEach(() => {
    vi.stubEnv('CI', '');
    vi.stubEnv('GITHUB_ACTIONS', '');
    top = realpathSync(mkdtempSync(join(tmpdir(), 'fg-two-apps-')));
    git('init', '-q', '-b', 'main');
    git('-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'App');
    for (const folder of ['apps/shop', 'apps/admin']) mkdirSync(join(top, folder), { recursive: true });
  });
  afterEach(() => {
    process.chdir(start);
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(top, { recursive: true, force: true });
  });

  it('does not let one replace the baselines of the other, and says to set `project`', async () => {
    await update('apps/shop', 'shop');
    const tip = git('rev-parse', 'frontguard-baselines');

    const refused = update('apps/admin', 'admin');
    await expect(refused).rejects.toBeInstanceOf(SetupError);
    await expect(refused).rejects.toThrow(
      'The baseline of / was saved from apps/shop, and this is apps/admin. If these are two apps, set project: "admin" in the config of this one.',
    );
    expect(git('rev-parse', 'frontguard-baselines')).toBe(tip);

    // With --config from the top of the repository, the folder of the config counts.
    await update('.', 'shop 2', { configDir: join(top, 'apps/shop') });
    await expect(update('.', 'admin', { configDir: join(top, 'apps/admin') })).rejects.toBeInstanceOf(SetupError);
    expect(await saved()).toBe('shop 2');
  });

  it('keeps the baselines of a `project` apart, in every command', async () => {
    await update('apps/shop', 'shop');
    await update('apps/admin', 'admin', { project: 'admin', routes: ['/', '/old'] });
    expect(images()).toEqual([
      'baselines/_root/375/chromium.png',
      'projects/admin/baselines/_root/375/chromium.png',
      'projects/admin/baselines/old/375/chromium.png',
    ]);
    expect(await saved()).toBe('shop');
    expect(await saved('admin')).toBe('admin');

    const result = await runPipeline(config({ project: 'admin' }), reporter());
    expect(result.diffs[0]).toMatchObject({ status: 'pass', comparisonMethod: 'byte-identical' });

    // Undo takes back the last save of this app, whoever saved after it.
    await update('apps/admin', 'admin 2', { project: 'admin' });
    await update('apps/shop', 'shop 2');
    expect(await undoLastBaselines(top, undefined, 'admin')).toMatchObject({
      files: expect.arrayContaining(['projects/admin/baselines/_root/375/chromium.png']),
    });
    expect([await saved(), await saved('admin')]).toEqual(['shop 2', 'admin']);
    await undoLastBaselines(top);
    expect([await saved(), await saved('admin')]).toEqual(['shop', 'admin']);
    await undoLastBaselines(top, undefined, 'admin');
    expect([await saved(), await saved('admin')]).toEqual(['shop', undefined]);
    expect(await undoLastBaselines(top, undefined, 'admin')).toBeNull();
    expect(await saved()).toBe('shop');
  });

  it('prunes only its own', async () => {
    const prune = async (folder: string, over: object): Promise<string> => {
      const cwd = join(top, folder);
      const text: string[] = [];
      execFileSync('node', ['-e', `require("fs").writeFileSync("frontguard.config.json", ${JSON.stringify(JSON.stringify({ baseUrl: 'http://localhost', viewports: [375], routes: ['/'], ...over }))})`], { cwd });
      expect(await runPruneBaselines({ cwd, apply: true, env: {}, stdout: (line) => text.push(line) })).toBe(0);
      return text.join('\n');
    };
    await update('apps/shop', 'shop', { routes: ['/', '/cart', '/gone'] });
    await update('apps/admin', 'admin', { project: 'admin', routes: ['/', '/old'] });
    // A page that only the admin app has can share the space at the top.
    await update('apps/admin', 'users', { routes: ['/users'] });

    expect(await prune('apps/admin', { project: 'admin' })).toContain('/old 375 chromium');
    const out = await prune('apps/shop', { routes: ['/', '/cart'] });
    expect(out).toContain('/gone 375 chromium');
    expect(out).toContain('Kept, because another folder saved them:\n  /users (apps/admin)');
    expect(images()).toEqual([
      'baselines/_root/375/chromium.png',
      'baselines/cart/375/chromium.png',
      'baselines/users/375/chromium.png',
      'projects/admin/baselines/_root/375/chromium.png',
    ]);
  });

  it('goes on with the baselines of a folder that was renamed', async () => {
    await update('apps/shop', 'shop');
    process.chdir(top);
    renameSync(join(top, 'apps/shop'), join(top, 'apps/store'));
    await update('apps/store', 'store');
    expect(await saved()).toBe('store');
  });

  const commit = (message: string): void => {
    git('add', '-A');
    git('-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', message);
  };
  const put = (file: string, text = 'export default {};\n'): void => {
    mkdirSync(join(top, file, '..'), { recursive: true });
    writeFileSync(join(top, file), text);
  };

  it('protects an app that a sparse checkout leaves out', async () => {
    put('apps/shop/frontguard.config.js');
    put('apps/admin/frontguard.config.js');
    commit('Two apps');
    await update('apps/shop', 'shop', { routes: ['/', '/cart'] });
    process.chdir(top);
    git('sparse-checkout', 'set', 'apps/admin');
    expect(existsSync(join(top, 'apps/shop'))).toBe(false);

    await expect(update('apps/admin', 'admin')).rejects.toThrow('was saved from apps/shop');
    expect(await saved()).toBe('shop');
    const folder = ProjectFolder.of({ configDir: join(top, 'apps/admin') })!;
    expect(folder.isElsewhere('apps/shop')).toBe(true);
  });

  it('protects an app that was added to main after this branch began', async () => {
    put('apps/admin/frontguard.config.js');
    commit('Admin');
    git('checkout', '-q', '-b', 'work');
    git('checkout', '-q', 'main');
    put('apps/shop/frontguard.config.js');
    commit('Shop');
    await update('apps/shop', 'shop');
    process.chdir(top);
    git('checkout', '-q', 'work');
    rmSync(join(top, 'apps/shop'), { recursive: true, force: true });
    await expect(update('apps/admin', 'admin')).rejects.toThrow('was saved from apps/shop');
  });

  it.each([
    ['a folder', 'apps/shop', false],
    ['a folder, not committed yet', 'apps/shop', true],
    ['the top of the repository', '.', false],
    ['the top of the repository, not committed yet', '.', true],
  ])('goes on with the baselines of an app that was moved from %s', async (_name, from, uncommitted) => {
    put(join(from, 'frontguard.config.js'));
    put(join(from, 'README.md'), 'Stays here');
    commit('App');
    await update(from, 'old place');
    process.chdir(top);
    git('checkout', '-q', '-b', 'move');
    mkdirSync(join(top, 'apps/web'), { recursive: true });
    git('mv', join(from, 'frontguard.config.js'), 'apps/web/frontguard.config.js');
    if (!uncommitted) commit('Move the app');
    // What git ignores stays behind.
    mkdirSync(join(top, from, 'node_modules'), { recursive: true });

    await update('apps/web', 'new place');
    expect(await saved()).toBe('new place');

    // Main has the app in its old place, also after this branch saved from the new one.
    process.chdir(top);
    if (uncommitted) commit('Move the app');
    git('checkout', '-q', 'main');
    await update(from, 'main');
    expect(await saved()).toBe('main');

    // An older branch still works after the move was merged.
    process.chdir(top);
    git('checkout', '-q', '-b', 'older');
    git('checkout', '-q', 'main');
    git('merge', '-q', 'move');
    await update('apps/web', 'merged');
    process.chdir(top);
    git('checkout', '-q', 'older');
    await update(from, 'older');
    expect(await saved()).toBe('older');
  });

  it('protects a second app in the place that the first one left', async () => {
    put('frontguard.config.js');
    commit('App');
    mkdirSync(join(top, 'apps/web'));
    git('mv', 'frontguard.config.js', 'apps/web/frontguard.config.js');
    commit('Move the app');
    put('frontguard.config.js');
    commit('A new app at the top');
    await update('.', 'top');
    await expect(update('apps/web', 'web')).rejects.toThrow('was saved from the top folder of the repository');
  });

  it('says how to go on when it cannot tell that an app was moved', async () => {
    await update('.', 'top');
    await expect(update('apps/shop', 'shop')).rejects.toThrow('The same works if you moved the app here: it then starts with new baselines.');
  });

  it('adopts a manifest that does not say where it came from', async () => {
    await update('apps/shop', 'shop');
    const storage = new GitOrphanStorage(top, { mode: 'update' });
    await storage.init();
    const { folder, ...old } = (await storage.readManifest())!.routes['/']!;
    expect(folder).toBe('apps/shop');
    await storage.writeManifest({ ...(await storage.readManifest())!, routes: { '/': old } });

    await update('apps/admin', 'admin');
    expect((await storage.readManifest())!.routes['/']!.folder).toBe('apps/admin');
  });

  it('warns when a run compares with the baselines of the other app', async () => {
    await update('apps/shop', 'shop');
    process.chdir(join(top, 'apps/admin'));
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    await runPipeline(config(), reporter());
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('set project: "admin"'));
  });
});

it.each(['Shop', 'a/b', '..', '.a', 'a..b', '', 'a '])('refuses "%s" as a project name', (project) => {
  expect(configSchema.safeParse({ baseUrl: 'http://localhost', project }).success).toBe(false);
  expect(configSchema.safeParse({ baseUrl: 'http://localhost', project: 'shop-2.web' }).success).toBe(true);
});
