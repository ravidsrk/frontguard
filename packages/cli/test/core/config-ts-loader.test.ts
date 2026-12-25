import { describe, it, expect, afterEach, vi } from 'vitest';
import { logger } from '../../src/utils/logger.js';
import { detectPreviewUrl } from '../../src/utils/preview-url.js';
import { loadConfig } from '../../src/core/config.js';
import { createTempDir, writeFiles } from '../fixtures/helpers.js';

describe('loadConfig: TypeScript config files', () => {
  let cleanup: (() => void) | undefined;

  afterEach(() => {
    cleanup?.();
  });

  it('loads a discovered frontguard.config.ts default export', async () => {
    const { dir, cleanup: c } = createTempDir();
    cleanup = c;
    writeFiles(dir, {
      'frontguard.config.ts': `export default {
  baseUrl: 'http://localhost:3000',
};`,
    });

    const originalCwd = process.cwd();
    process.chdir(dir);
    try {
      const config = await loadConfig();
      expect(config.baseUrl).toBe('http://localhost:3000');
    } finally {
      process.chdir(originalCwd);
    }
  });

  it('loads a .ts config via an explicit --config path', async () => {
    const { dir, cleanup: c } = createTempDir();
    cleanup = c;
    writeFiles(dir, {
      'custom.config.ts': `export default {
  baseUrl: 'http://localhost:4000',
};`,
    });

    const originalCwd = process.cwd();
    process.chdir(dir);
    try {
      const config = await loadConfig('custom.config.ts');
      expect(config.baseUrl).toBe('http://localhost:4000');
    } finally {
      process.chdir(originalCwd);
    }
  });
});

describe('loadConfig: what the config says', () => {
  let cleanup: (() => void) | undefined;
  afterEach(() => {
    cleanup?.();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const load = async (config: object) => {
    const { dir, cleanup: c } = createTempDir();
    cleanup = c;
    writeFiles(dir, { 'frontguard.config.json': JSON.stringify(config) });
    return loadConfig(`${dir}/frontguard.config.json`);
  };

  it('names a setting that does not exist, with the likely one', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    await load({
      $schema: './schema.json',
      baseUrl: 'http://localhost:3000',
      projectId: 'acme/web',
      previewMatch: '*web*',
      threshold: 0.1,
      treshold: 0.2,
      smartRendr: false,
      colour: 'red',
      routes: ['/', { path: '/shop', label: 'Shop', viewports: [375] }],
    });
    expect(warn.mock.calls.map(([line]) => line)).toEqual([
      'Unknown setting "treshold" in the Frontguard config is ignored. Did you mean "threshold"?',
      'Unknown setting "smartRendr" in the Frontguard config is ignored. Did you mean "smartRender"?',
      'Unknown setting "colour" in the Frontguard config is ignored.',
      'Unknown setting "viewports" of /shop in the Frontguard config is ignored. Did you mean "viewport"?',
    ]);
    // `doctor` loads the config several times.
    await load({ baseUrl: 'http://localhost:3000', treshold: 0.2 });
    expect(warn).toHaveBeenCalledTimes(4);
    // And the published `doctor` is a bundle of its own, with a second copy of this module.
    vi.resetModules();
    const again = await import('../../src/core/config.js');
    const { logger: itsLogger } = await import('../../src/utils/logger.js');
    const itsWarn = vi.spyOn(itsLogger, 'warn').mockImplementation(() => {});
    const { dir, cleanup: remove } = createTempDir();
    writeFiles(dir, { 'frontguard.config.json': JSON.stringify({ baseUrl: 'http://localhost:3000', treshold: 0.2, colur: 1 }) });
    await again.loadConfig(`${dir}/frontguard.config.json`);
    remove();
    expect(itsWarn.mock.calls.map(([line]) => /"(\w+)"/.exec(String(line))![1])).toEqual(['colur']);
  });

  it('names one inside of another setting', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const known = {
      baseUrl: 'http://localhost:3000',
      auth: { storageState: 'login.json' },
      plugins: [{ name: 'own', anything: 1 }],
      judge: { figmaPages: { '/anything': 'Frame' } },
    };
    await load(known);
    expect(warn).not.toHaveBeenCalled();
    await load({
      ...known,
      ai: { provider: 'openai', modle: 'x' },
      discover: { exlude: ['/admin/*'] },
      waitForStability: { attempts: 2 },
      modes: { dark: { colorSchema: 'dark' } },
      ignore: [{ selector: '.clock', reson: 'time' }],
      storybook: { url: 'http://localhost:6006', excludes: ['x'] },
      routes: [{ path: '/shop', actions: [{ type: 'click', selector: '#a', delai: 1 }], modes: { night: { local: 'de' } } }],
    });
    const lines = warn.mock.calls.map(([line]) => /"(\w+)" of (\S+) in the .*?ignored\.(?: Did you mean "(\w+)")?/.exec(String(line))!.slice(1).filter(Boolean).join(' '));
    expect(lines.sort()).toEqual([
      'attempts waitForStability', 'colorSchema modes.dark colorScheme', 'delai /shop.actions', 'excludes storybook exclude',
      'exlude discover exclude', 'local /shop.modes.night locale', 'modle ai model', 'reson ignore',
    ]);
  });

  it('reaches the host from the --docker container', async () => {
    const config = { baseUrl: 'http://localhost:3000', storybook: { url: 'http://127.0.0.1:6006' } };
    expect((await load(config)).baseUrl).toBe('http://localhost:3000');
    vi.stubEnv('FRONTGUARD_IN_DOCKER', '1');
    expect(await load(config)).toMatchObject({
      baseUrl: 'http://host.docker.internal:3000',
      storybook: { url: 'http://host.docker.internal:6006' },
    });
    vi.stubEnv('FRONTGUARD_URL', 'http://localhost:4000/');
    expect(detectPreviewUrl()).toBe('http://host.docker.internal:4000');
  });
});
