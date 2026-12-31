/** Requests to an address with a name and password in it, such as a protected preview. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { fetchFrom, proxyHint, signedIn } from '../../src/utils/local-https.js';
import { waitForUrl } from '../../src/utils/preview-url.js';

const login = `Basic ${Buffer.from('me:p@ss').toString('base64')}`;
const servers: Server[] = [];
const seen: { host: string; path: string; login?: string }[] = [];
const base: string[] = [];

beforeAll(async () => {
  for (const host of ['first', 'second']) {
    const server = createServer((req, res) => {
      seen.push({ host, path: req.url!, login: req.headers.authorization });
      if (req.url === '/moved') return void res.writeHead(302, { location: '/page' }).end();
      if (req.url === '/away') return void res.writeHead(302, { location: `${base[1]}/page` }).end();
      if (req.url === '/loop') return void res.writeHead(302, { location: '/loop' }).end();
      res.writeHead(host === 'second' || req.headers.authorization === login ? 200 : 401).end('ok');
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    servers.push(server);
    base.push(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  }
});
afterAll(() => servers.forEach((server) => server.close()));

it('signs in, also after a redirect, but never at another host', async () => {
  const address = base[0]!.replace('://', '://me:p%40ss@');
  const moved = await fetchFrom(`${address}/moved`);
  expect([moved.status, moved.url]).toEqual([200, `${base[0]}/page`]);
  seen.length = 0;
  expect((await fetchFrom(`${address}/away`)).status).toBe(200);
  expect(seen).toEqual([{ host: 'first', path: '/away', login }, { host: 'second', path: '/page', login: undefined }]);
  expect(await waitForUrl(`${address}/page`, { maxAttempts: 1 })).toBe(true);
  await expect(fetchFrom(`${address}/loop`)).rejects.toThrow('redirects too many times');
});

it('takes a login with a bare % as it is', () => {
  const { url, headers } = signedIn('http://me:50%off@localhost/x');
  expect(url).toBe('http://localhost/x');
  expect(Buffer.from(headers.authorization!.slice(6), 'base64').toString()).toBe('me:50%off');
});

// R-1113
it('names the proxy when a server did not answer that only the browser can reach', () => {
  const env = { HTTP_PROXY: 'http://proxy:3128' };
  expect(proxyHint('http://staging.test/', env)).toContain('NODE_USE_ENV_PROXY=1');
  for (const [address, set] of [['http://localhost:3000', env], ['https://staging.test', env], ['http://staging.test', {}], ['http://staging.test', { ...env, NODE_USE_ENV_PROXY: '1' }]] as const) {
    expect(proxyHint(address, set)).toBe('');
  }
});
