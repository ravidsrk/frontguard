/** R-1165: a link that logs out ends the saved login, and every picture after that shows the login page. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { runPruneBaselines } from '../../src/cli/prune-baselines.js';
import { isLeftOut } from '../../src/discovery/left-out.js';
import { app, run, save, setUp, start, statusOf } from '../fixtures/page-app.js';
import { writeFiles } from '../fixtures/helpers.js';

let server: Server;
let isLive = true;
let own = '';

beforeEach(async () => {
  isLive = true;
  server = createServer((req, res) => {
    const to = (location: string): void => void res.writeHead(302, { location }).end();
    if (req.url === '/login') return void res.setHeader('content-type', 'text/html').end('<h1>Sign in</h1>');
    if (req.url === '/logout') {
      isLive = false;
      return to('/login');
    }
    if (!isLive || !req.headers.cookie?.includes('sid=good')) return to('/login');
    res.setHeader('content-type', 'text/html').end(`<h1>Private ${req.url}</h1><a href="/team">Team</a> <a href="/logout">Log out</a>`);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  own = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  start();
  writeFiles(app.dir, { 'auth.json': JSON.stringify({ cookies: [{ name: 'sid', value: 'good', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] }) });
});
afterEach(() => void server.close());

const settings = (extra: object = {}): object => ({ baseUrl: own, auth: { storageState: 'auth.json' }, ...extra });

it('is not opened, by the search for pages, for an old baseline or by a prune', async () => {
  setUp('crawl', settings());
  await save('crawl');
  let result = await run('crawl');
  expect(result.diffs.map(({ route }) => route.path).sort()).toEqual(['/', '/team']);
  expect(statusOf(result, '/team')).toBe('pass');
  expect(isLive).toBe(true);

  // An earlier version saved a picture of it.
  setUp('routes', settings({ routes: ['/', '/team', '/logout'] }));
  await save('routes');
  isLive = true;
  setUp('crawl', settings());
  result = await run('crawl');
  expect(result.notCheckedReasons).toEqual({ '/logout': 'opening it would end the login in auth.storageState' });
  const lines: string[] = [];
  expect(await runPruneBaselines({ cwd: app.dir, stdout: (text) => lines.push(text) })).toBe(0);
  expect(lines.join('\n')).toMatch(/\/logout 400 chromium \w+, because opening it would end the login/);
  expect(isLive).toBe(true);
});

it('is named as the reason when routes lists it', async () => {
  setUp('routes', settings({ routes: ['/logout', '/', '/team'], workers: 1 }));
  await save('routes');
  expect(app.printed.join('\n')).toContain('Opening /logout ended the login. Take it out of routes');
});

// R-1173: any address with these letters was blamed, and `/users/sign_out` was not.
it('is not a page such as /blog-offers', async () => {
  isLive = false;
  setUp('routes', settings({ routes: ['/', '/blog-offers'], workers: 1 }));
  await save('routes');
  const text = app.printed.join('\n');
  expect(text).toContain('Instead of /, /blog-offers the app showed /login. If the login has expired');
  expect(text).not.toContain('ended the login');
});

it('is a link such as these, and only with a saved login', () => {
  const left = (page: string, auth?: object): boolean => isLeftOut(page, { baseUrl: own, auth });
  const auth = { storageState: 'auth.json' };
  for (const page of ['/logout', '/logout/', '/auth/sign-out', '/users/sign_out', '/Account/LogOff', '/logout.php', '/index.php?action=logout', '/app/signout?next=/', '/#/logout']) {
    expect([page, left(page, auth), left(page)]).toEqual([page, true, false]);
  }
  for (const page of ['/', '/login', '/blog/logout-explained', '/signoffs', '/catalog/output', '/checkout']) expect([page, left(page, auth)]).toEqual([page, false]);
});
