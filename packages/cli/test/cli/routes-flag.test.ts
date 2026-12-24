import { afterEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { buildConfig } from '../../src/cli/index.js';
import { createTempDir, writeFiles } from '../fixtures/helpers.js';

describe('--routes', () => {
  let cleanup: (() => void) | undefined;
  afterEach(() => cleanup?.());

  const routesFor = async (flag: string, routes?: unknown[]): Promise<unknown> => {
    const tmp = createTempDir();
    cleanup = tmp.cleanup;
    writeFiles(tmp.dir, {
      'frontguard.config.json': JSON.stringify({ baseUrl: 'http://localhost:3000', viewports: [375], routes }),
    });
    return (await buildConfig({ config: join(tmp.dir, 'frontguard.config.json'), routes: flag })).routes;
  };

  it('keeps the settings that the config has for a page', async () => {
    const a = { path: '/a', threshold: 0.2, viewport: [800], waitForSelector: '#ready' };
    expect(await routesFor('/a, /new', ['/', a])).toEqual([a, '/new']);
  });

  it('takes every entry of a page that is listed more than once, and keeps the order of the flag', async () => {
    const small = { path: '/a', viewport: [375] };
    const large = { path: '/a', viewport: [1440], colorScheme: 'dark' };
    expect(await routesFor('/b,/a', [small, '/b', large])).toEqual(['/b', small, large]);
  });

  it('works without routes in the config', async () => {
    expect(await routesFor('/a,/b')).toEqual(['/a', '/b']);
  });
});
