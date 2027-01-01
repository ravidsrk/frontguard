import { afterEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { buildConfig } from '../../src/cli/index.js';
import { discoverAllRoutes } from '../../src/core/pipeline-discover.js';
import { comparedAddress } from '../../src/discovery/capture-runner.js';
import { createTempDir, writeFiles } from '../fixtures/helpers.js';

describe('--url', () => {
  let cleanup: (() => void) | undefined;
  afterEach(() => cleanup?.());

  const configFor = async (settings: object, flags: Record<string, unknown> = {}) => {
    const tmp = createTempDir();
    cleanup = tmp.cleanup;
    writeFiles(tmp.dir, {
      'frontguard.config.json': JSON.stringify({ baseUrl: 'https://app.example.com', viewports: [375], ...settings }),
    });
    return buildConfig({ config: join(tmp.dir, 'frontguard.config.json'), url: 'http://127.0.0.1:1', ...flags });
  };

  it.each(['storybook', 'ladle', 'histoire'] as const)('replaces the address of %s when that is what a run compares', async (runner) => {
    const config = await configFor({ [runner]: { url: 'https://stories.example.com', exclude: ['x'] } });
    expect(config[runner]).toMatchObject({ url: 'http://127.0.0.1:1', exclude: ['x'] });
    expect(comparedAddress(config)).toBe('http://127.0.0.1:1');
  });

  it('replaces the address of the app when the config lists its pages', async () => {
    const config = await configFor({ storybook: { url: 'https://stories.example.com' }, routes: ['/about'] });
    expect(config.storybook!.url).toBe('https://stories.example.com');
    expect(comparedAddress(config)).toBe('http://127.0.0.1:1');
  });

  // R-1243: it blamed a config.
  it.each([
    [{ url: 'shop.example' }, 'Invalid --url value "shop.example": expected a full address, such as https://example.com'],
    [{ browsers: 'chromium,ie' }, 'Invalid --browsers value "ie"'],
    [{ browsers: ',' }, 'Invalid --browsers value ""'],
    [{ routes: 'http://127.0.0.1:1/pricing' }, 'Invalid --routes value "http://127.0.0.1:1/pricing"'],
    [{ freezeTime: 'foo' }, 'Invalid --freeze-time value "foo": expected a date, such as 2025-01-01'],
    [{ routes: '/,pricing' }, 'Invalid --routes value "pricing": expected a path, such as /pricing'],
  ])('names the option that is wrong: %j', async (flags, message) => {
    await expect(configFor({}, flags)).rejects.toThrow(message);
  });

  // R-1262, R-1263
  it('hides what the config names and waits, when an option turns that on', async () => {
    const config = await configFor({ redactSensitive: ['h1'], waitForStability: false }, { redactSensitive: true, waitForStability: true });
    expect(config).toMatchObject({ redactSensitive: ['h1'], waitForStability: true });
    cleanup?.();
    expect(await configFor({}, { redactSensitive: true })).toMatchObject({ redactSensitive: true });
  });

  it('knows a story that --routes picks', async () => {
    const config = await configFor(
      { storybook: { url: 'https://stories.example.com' } },
      { routes: '/iframe.html?id=button--primary&viewMode=story' },
    );
    expect(config.storybook!.url).toBe('http://127.0.0.1:1');
  });

  it('gives no address to stories that are read from a folder', async () => {
    const config = await configFor({ ladle: { dir: 'build' } });
    expect(config.ladle!.url).toBeUndefined();
    expect(comparedAddress(config)).toBe('http://127.0.0.1:1');
  });

  it('leaves stories where they are when the address is only that of a preview of the app', async () => {
    const preview = { url: undefined, previewUrl: 'https://shop-git-new.example.com' };
    const stories = await configFor({ storybook: { url: 'https://stories.example.com' } }, preview);
    expect(comparedAddress(stories)).toBe('https://stories.example.com');
    expect(stories.baseUrl).toBe('https://app.example.com');
    cleanup?.();
    const app = await configFor({}, preview);
    expect(app).toMatchObject({ baseUrl: 'https://shop-git-new.example.com', explicitBaseUrl: true });
    cleanup?.();
    const shop = await configFor({ baseUrl: 'https://app.example.com/shop/' }, preview);
    expect(shop.baseUrl).toBe('https://shop-git-new.example.com/shop/');
    cleanup?.();
    const elsewhere = await configFor({ baseUrl: 'https://app.example.com/shop/' }, { url: 'https://other.example.com' });
    expect(elsewhere.baseUrl).toBe('https://other.example.com');
  });

  it('stops when there are no stories, instead of comparing the pages of whatever answers', async () => {
    const config = await configFor({ storybook: { url: 'https://stories.example.com', fetchTimeoutMs: 500 } });
    await expect(discoverAllRoutes(config)).rejects.toThrow(/list of Storybook stories from http:\/\/127\.0\.0\.1:1.*\n.*--url has to be/i);
    cleanup?.();
    // Without --url the pages of the app would pass in place of the stories.
    const own = await configFor({ storybook: { url: 'http://127.0.0.1:1', fetchTimeoutMs: 500 } }, { url: undefined });
    await expect(discoverAllRoutes(own)).rejects.toThrow(/Could not read .*127\.0\.0\.1:1.\nYour config compares stories. Start or build Storybook/);
    // R-1215: only a build has the list of stories.
    const histoire = await configFor({ histoire: { url: 'http://127.0.0.1:1' } }, { url: undefined });
    await expect(discoverAllRoutes(histoire)).rejects.toThrow('Build Histoire and serve that folder, or remove histoire');
    own.routes = ['/iframe.html?id=a--b'];
    await expect(discoverAllRoutes(own)).rejects.toThrow(/Could not read/);
  });
});
