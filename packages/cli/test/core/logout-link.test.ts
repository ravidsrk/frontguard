/** R-1165: a link that logs out ends the saved login, and every picture after that shows the login page. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { runPruneBaselines } from '../../src/cli/prune-baselines.js';
import { deletesSomething } from '../../src/discovery/crawler.js';
import { isLeftOut } from '../../src/discovery/left-out.js';
import { setLogLevel } from '../../src/utils/logger.js';
import { app, run, save, setUp, start, statusOf } from '../fixtures/page-app.js';
import { writeFiles } from '../fixtures/helpers.js';

let server: Server;
let isLive = true;
let own = '';
/** Where the login ends. */
let logout = '/logout';
/** The login page at the address that was asked for, instead of one of its own. */
let isInline = false;
/** Everybody sees the pages, but only somebody with a login a link to its end. */
let isPublic = false;
/** Each request gets a new login, and the one before stops working. */
let changes = false;
let current = 'good';
let more = '';
let deleted: string[] = [];

beforeEach(async () => {
  [isLive, logout, isInline, isPublic, changes, current, more, deleted] = [true, '/logout', false, false, false, 'good', '', []];
  server = createServer((req, res) => {
    const to = (location: string): void => void res.writeHead(302, { location }).end();
    if (req.url === '/login') return void res.setHeader('content-type', 'text/html').end('<h1>Sign in</h1>');
    if (req.url === logout) {
      isLive = false;
      return to('/login');
    }
    if (/delete/.test(req.url!)) deleted.push(req.url!);
    const isIn = isLive && req.headers.cookie?.includes(`sid=${current}`);
    res.setHeader('content-type', 'text/html');
    if (!isIn && !isPublic) return isInline ? void res.end('<h1>Sign in</h1><form><input type="password"></form>') : to('/login');
    if (changes && !req.url!.includes('favicon')) res.setHeader('set-cookie', `sid=${(current = `n${Math.random()}`)}; Path=/`);
    res.end(`<h1>Page ${req.url}</h1><a href="/team">Team</a> <a href="/">Home</a> ${isIn ? `<a href="${logout}">x</a>` : ''}${more}`);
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
  expect(lines.join('\n')).toMatch(/opening them would end the login in auth\.storageState\. If they are gone, add --confirm-gone/);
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
  for (const page of ['/my-account/customer-logout/', '/?mylogout=', '/index.php?option=com_users&task=user.logout&x=1', '/index.php?title=Special:UserLogout&returnto=Main', '/LOGOUT', '/de/abmelden', '/fr/déconnexion', '/logout', '/logout/', '/auth/sign-out', '/users/sign_out', '/Account/LogOff', '/logout.php', '/index.php?action=logout', '/app/signout?next=/', '/#/logout']) {
    expect([page, left(page, auth), left(page)]).toEqual([page, true, false]);
  }
  for (const page of ['/', '/login', '/blog/logout-explained', '/signoffs', '/orders/7/sign-off', '/blog-off', '/blog-offers', '/catalog/output', '/checkout']) expect([page, left(page, auth)]).toEqual([page, false]);
});

// R-1175: nothing in the name of the link says what it does.
it.each([
  ['a redirect', () => {}],
  ['a form at the same address', () => void (isInline = true)],
])('stops when a link with any name has ended the login, seen by %s', async (_, how) => {
  how();
  logout = '/goodbye';
  setUp('crawl', settings());
  await expect(save('crawl')).rejects.toThrow('The saved login has ended during the search for pages');
  isLive = true;
  expect((await run('crawl')).exit).toBe(2);
});

it('names the link when it can, also where the pages are public', async () => {
  [isPublic, logout] = [true, '/logout-now'];
  setUp('crawl', settings());
  await expect(save('crawl')).rejects.toThrow('Most likely the link /logout-now ended it. Put it in discover.exclude');
  isLive = true;
  setUp('crawl', settings({ discover: { startUrl: '/', exclude: ['/logout-now'] } }));
  await save('crawl');
});

it('says so when the app takes a login only once', async () => {
  changes = true;
  setUp('crawl', settings());
  await expect(save('crawl')).rejects.toThrow('Or the app takes a login only once: then use one that stays valid');
});

// R-1177: older apps act on a link.
it('does not follow links that delete, says so, and checks one that has a baseline', async () => {
  more = '<a href="/delete/7">x</a> <a href="/items/8/delete">x</a> <a href="/?action=delete&id=9">x</a>';
  setUp('crawl', { baseUrl: own, auth: { storageState: 'auth.json' } });
  setLogLevel('info');
  await save('crawl');
  setLogLevel('warn');
  expect(deleted).toEqual([]);
  expect(app.printed.join('\n')).toContain('Not opened, because the link could delete something: /delete/7, /items/8/delete');
  await save('--routes', '/items/8/delete');
  const result = await run('crawl');
  expect(result.diffs.map(({ route }) => route.path).sort()).toEqual(['/', '/items/8/delete', '/team']);
});

it('opens a page of docs about deleting, but not with a login', () => {
  expect(['/docs/api/delete', '/delete/7', '/items/3f2a9c1b77de/remove', '/cart?remove_item=abc', '/blog/how-to-delete', '/deleted/7', '/delete-item/1', '/deleteItem/2', '/items/7/delete.html', '/#/delete/7', '/remove-user-7', '/help/delete-account', '/removals/7'].map((name) => [deletesSomething(name, false), deletesSomething(name, true)])).toEqual([
    [false, true], [true, true], [true, true], [true, true], [false, false], [false, false],
    // R-1186
    [true, true], [true, true], [true, true], [true, true], [true, true], [false, true], [false, false],
  ]);
});
