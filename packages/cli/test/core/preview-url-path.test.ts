import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { atAddress, withPreviewUrl } from '../../src/core/pipeline-plugins.js';
import type { FrontguardConfig } from '../../src/core/types.js';

let server: Server;
let preview: string;
beforeEach(async () => {
  server = createServer((_req, res) => res.end('ok'));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  preview = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(() => {
  server.close();
  vi.unstubAllEnvs();
});

it.each([
  ['http://localhost:3000', '', ''],
  ['http://localhost:3000/shop/', '', '/shop/'],
  ['http://localhost:3000/shop/', '/other', '/other'],
  ['http://localhost:3000/#/pricing', '', '/#/pricing'],
  ['http://localhost:3000/shop/?plan=pro#top', '', '/shop/?plan=pro'],
  ['http://localhost:3000/about.html', '', '/about.html'],
  ['http://localhost:3000/#/pricing', '/#/other', '/#/other'],
  ['http://localhost:3000/shop', '/?x-vercel-protection-bypass=s', '/shop?x-vercel-protection-bypass=s'],
  ['http://localhost:3000/shop/?plan=pro', '/?x-vercel-protection-bypass=s', '/shop/?plan=pro&x-vercel-protection-bypass=s'],
])('opens the app of %s in the preview deployment "%s" at "%s"', async (baseUrl, previewPath, path) => {
  vi.stubEnv('FRONTGUARD_URL', preview + previewPath);
  const config = await withPreviewUrl({ baseUrl } as FrontguardConfig);
  expect(config.baseUrl).toBe(preview + path);
});

it('keeps the address of stories, which a preview of the app does not have', async () => {
  vi.stubEnv('DEPLOY_URL', preview);
  const config = { baseUrl: 'http://localhost:61000', ladle: { dir: 'build' } } as FrontguardConfig;
  expect((await withPreviewUrl(config)).baseUrl).toBe('http://localhost:61000');
  expect((await withPreviewUrl({ baseUrl: 'http://localhost:3000' } as FrontguardConfig)).baseUrl).toBe(preview);
  vi.stubEnv('FRONTGUARD_URL', preview);
  expect((await withPreviewUrl(config)).baseUrl).toBe(preview);
});

// R-834: the search refuses an address of another host.
it.each([
  ['http://localhost:3000/', '/'], ['http://localhost:3000/list?a=1#top', '/list?a=1'], ['http://localhost:3000/#/home', '/#/home'],
  ['/list', '/list'], ['http://other.test/', 'http://other.test/'],
])('takes discover.startUrl %s along to another address of the app', (startUrl, expected) => {
  const config = { baseUrl: 'http://localhost:3000', discover: { startUrl, maxDepth: 1 } } as FrontguardConfig;
  expect(atAddress(config, 'https://pr-1.test')).toMatchObject({ baseUrl: 'https://pr-1.test', discover: { startUrl: expected, maxDepth: 1 } });
  expect(config.discover?.startUrl).toBe(startUrl);
});

// R-855
it.each([
  ['http://localhost:3000/en/', 'https://x.test/pr-1/en/', '/'], ['http://localhost:3000/en/list', 'https://x.test/pr-1/en/', '/list'], ['http://localhost:3000/list', 'https://x.test/pr-1/', '/list'],
])('takes the part of discover.startUrl %s below its folder along to %s', (startUrl, address, expected) => {
  const config = { baseUrl: startUrl.includes('/en') ? 'http://localhost:3000/en/' : 'http://localhost:3000', discover: { startUrl, maxDepth: 1 } } as FrontguardConfig;
  expect(atAddress(config, address).discover?.startUrl).toBe(expected);
});
