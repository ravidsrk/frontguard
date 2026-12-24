import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, mkdtempSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FrontguardConfig } from '../../src/core/types.js';
import { discoverRoutes } from '../../src/discovery/crawler.js';
import { fetchStorybookIndex } from '../../src/discovery/storybook.js';
import { renderPages } from '../../src/render/playwright.js';
import { certificateOptions, fetchFrom } from '../../src/utils/local-https.js';

describe('a dev server on https', () => {
  let dir: string;
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'fg-https-'));
    const [key, cert] = [join(dir, 'key.pem'), join(dir, 'cert.pem')];
    execFileSync(
      'openssl',
      ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost', '-keyout', key, '-out', cert],
      { stdio: 'ignore' },
    );
    server = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
      // The router fallback of many dev servers only answers a request that accepts a page.
      if (req.url === '/app/pricing' && !req.headers.accept) res.writeHead(404).end();
      else if (req.url === '/index.json') res.end('{"v":5,"entries":{"a--b":{"id":"a--b"}}}');
      else res.setHeader('content-type', 'text/html').end('<h1>Hello</h1><a href="/about">About</a>');
    });
    await new Promise<void>((done) => server.listen(0, done));
    baseUrl = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => {
    server.closeAllConnections();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const config = (): FrontguardConfig =>
    ({ baseUrl, viewports: [375], browsers: ['chromium'], workers: 1, pageTimeout: 10_000, smartRender: false, maxHeight: 1000 }) as unknown as FrontguardConfig;

  it('has pages and stories that can be found and captured', async () => {
    expect((await fetchStorybookIndex(baseUrl))?.entries).toHaveProperty('a--b');
    const routes = await discoverRoutes({ ...config(), discover: { startUrl: '/', maxDepth: 2, maxRoutes: 5, exclude: [] } });
    expect(routes.map((route) => route.path).sort()).toEqual(['/', '/about']);
    const [shot] = await renderPages([{ path: '/', label: 'Home', discoveredVia: 'config' }], config());
    expect(shot!.consoleErrors).toEqual([]);
    expect(shot!.buffer.length).toBeGreaterThan(0);
  }, 60_000);

  it('can have a name of its own on this machine', async () => {
    expect((await fetchStorybookIndex(baseUrl.replace('127.0.0.1', 'shop.localhost')))?.entries).toHaveProperty('a--b');
  });

  it('is asked for a page as `fetch` asks, so a page of its router is not taken for a missing one', async () => {
    expect((await fetchFrom(`${baseUrl}/app/pricing`)).status).toBe(200);
  });

  it('is the only one whose certificate is not checked', () => {
    expect(certificateOptions('https://localhost:3000/a')).toEqual({ ignoreHTTPSErrors: true });
    expect(certificateOptions('https://shop.localhost')).toEqual({ ignoreHTTPSErrors: true });
    expect(certificateOptions('https://notlocalhost')).toEqual({});
    expect(certificateOptions('https://localhost.example.com')).toEqual({});
    expect(certificateOptions('https://staging.example.com')).toEqual({});
  });
});
