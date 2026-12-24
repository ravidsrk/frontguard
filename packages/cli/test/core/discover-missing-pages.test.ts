import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { discoverAllRoutes } from '../../src/core/pipeline-discover.js';
import type { FrontguardConfig } from '../../src/core/types.js';
import { logger } from '../../src/utils/logger.js';
import { createTempDir, writeFiles } from '../fixtures/helpers.js';

/** A file can be one that the app does not serve. Its "not found" page must not become a baseline. */
describe('a page from the files of the project that the app does not have', () => {
  let server: Server;
  let cleanup: () => void;
  const previous = process.cwd();
  let baseUrl: string;
  let answers: Record<string, number>;

  beforeEach(async () => {
    const tmp = createTempDir();
    cleanup = tmp.cleanup;
    writeFiles(tmp.dir, {
      'next.config.js': '',
      'app/page.tsx': '',
      'app/about/page.tsx': '',
      'app/broken/page.tsx': '',
      'app/gone/page.tsx': '',
    });
    process.chdir(tmp.dir);
    answers = { '/': 200, '/about': 200, '/broken': 500 };
    server = createServer((req, res) => res.writeHead(answers[req.url!] ?? 404).end());
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(() => {
    process.chdir(previous);
    cleanup();
    server.close();
    vi.restoreAllMocks();
  });

  const discover = async (settings: object = {}): Promise<string[]> =>
    (await discoverAllRoutes({ baseUrl, ...settings } as FrontguardConfig)).map(({ path }) => path).sort();

  it('is left out, and named', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    expect(await discover()).toEqual(['/', '/about', '/broken']);
    expect(warn.mock.calls.flat().join('\n')).toMatch(/Left out 1 page that the app answers with 404: \/gone\. .*routes/);
  });

  it('stays when somebody lists it, or when a login can be the reason', async () => {
    expect(await discover({ routes: ['/gone'] })).toEqual(['/gone']);
    expect(await discover({ auth: { storageState: 'state.json' } })).toContain('/gone');
  });

  it('stops the run when the app has none of them', async () => {
    answers = {};
    await expect(discover()).rejects.toThrow(/answers 404 for every page.*\nCheck baseUrl/);
  });

  it('leaves an app that does not answer to the capture', async () => {
    server.close();
    expect(await discover()).toEqual(['/', '/about', '/broken', '/gone']);
  });
});
