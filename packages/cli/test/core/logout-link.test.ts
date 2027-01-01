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
/** Another app. It gives the page, or where it leads to. */
let other: ((path: string, isIn: boolean) => string | { to: string } | { status: number } | { late: string }) | undefined;
/** The saved language outlasts the login. */
let hasLanguage = false;

beforeEach(async () => {
  [isLive, logout, isInline, isPublic, changes, current, more, deleted] = [true, '/logout', false, false, false, 'good', '', []];
  [other, hasLanguage] = [undefined, false];
  server = createServer((req, res) => {
    const to = (location: string): void => void res.writeHead(302, { location }).end();
    if (req.url === '/login') return void res.setHeader('content-type', 'text/html').end('<h1>Sign in</h1>');
    if (other) {
      if (req.url === '/favicon.ico') return void res.writeHead(404).end();
      hasLanguage = Boolean(req.headers.cookie?.includes('lang=de'));
      const page = other(req.url!, isLive && Boolean(req.headers.cookie?.includes('sid=good')));
      if (typeof page !== 'string' && 'late' in page) return void setTimeout(() => res.end(page.late), 3300);
      if (typeof page !== 'string') return 'to' in page ? to(page.to) : void res.writeHead(page.status, { 'content-type': 'text/html' }).end('<h1>Too many requests</h1>');
      return void res.setHeader('content-type', 'text/html').end(page);
    }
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
  writeFiles(app.dir, { 'auth.json': JSON.stringify({ cookies: [['sid', 'good'], ['lang', 'de']].map(([name, value]) => ({ name, value, domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' })), origins: [] }) });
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
  await expect(save('crawl')).rejects.toThrow('One of the links that were opened can end it (/, /team, /logout-now): put that one in discover.exclude');
  isLive = true;
  setUp('crawl', settings({ discover: { startUrl: '/', exclude: ['/logout-now'] } }));
  await save('crawl');
});

it('says so when the app takes a login only once', async () => {
  changes = true;
  setUp('crawl', settings());
  await expect(save('crawl')).rejects.toThrow('If no link does, the app takes a login only once or for a short time: use one that stays valid');
});

const links = (...to: string[]): string => to.map((link) => `<p><a href="${link}">${link}</a></p>`).join('');
const seen = new Set<string>();

// R-1189
it.each<[string, () => NonNullable<typeof other>, string]>([
  ['a welcome page with a button', () => (path, isIn) => {
    if (path === '/welcome') return `<h1>Welcome</h1><button>Continue</button>${links('/terms')}`;
    if (path === '/terms') return '<h1>Terms</h1>';
    if (path === '/session/end') isLive = false;
    return isLive && isIn ? `<h1>Orders ${path}</h1>${links('/', '/orders', '/blog-offers', '/session/end')}` : { to: '/welcome' };
  }, 'From /session/end on, the app led there. So that link, or /blog-offers before it, ended it'],
  ['another link in the header of public pages', () => (path, isIn) => {
    if (path === '/bye') isLive = false;
    return `<h1>Shop ${path}</h1>${links(isIn && isLive ? '/account' : '/anmelden', '/', '/bye')}`;
  }, '/bye'],
  ['pages behind five public ones', () => (path, isIn) => {
    if (!path.startsWith('/app')) return `<h1>${path}</h1>${links('/', '/a', '/b', '/c', '/d', '/app')}`;
    if (path === '/app/bye') isLive = false;
    return isLive && isIn ? `<h1>App ${path}</h1>${links('/app', '/app/orders', '/app/bye')}` : { to: '/enter' };
  }, 'From /app/bye on, the app led there'],
  // R-1208
  ['a link in the header of a shop in the saved language', () => (path, isIn) => {
    if (path === '/bye') isLive = false;
    return `<h1>${path}</h1>${hasLanguage ? '<p>Willkommen</p><p>Warenkorb</p><p>Versand</p>' : '<p>Welcome</p><p>Cart</p><p>Shipping</p>'}${links(isIn && isLive ? '/account' : '/login', '/', '/bye')}`;
  }, '/bye'],
  // R-1222
  ['a login form in the saved language', () => (path, isIn) => {
    if (path === '/bye') isLive = false;
    const word = hasLanguage ? 'Passwort' : 'Password';
    return isIn && isLive ? `<h1>Orders ${path}</h1>${links('/', '/a', '/bye')}` : `<h1>${word}</h1><input type="password" name="${word}" placeholder="${word}">`;
  }, '/bye'],
  ['a login page in the folder of the saved language', () => (path, isIn) => {
    if (path === '/bye') isLive = false;
    if (path.endsWith('/enter')) return `<h1>${hasLanguage ? 'Willkommen' : 'Welcome'}</h1>`;
    return isIn && isLive ? `<h1>Orders ${path}</h1>${links('/', '/a', '/bye')}` : { to: hasLanguage ? '/de/enter' : '/en/enter' };
  }, 'From /bye on, the app led there'],
  ['a page of its own for a login that has ended', () => (path, isIn) => {
    if (path === '/bye') isLive = false;
    if (['/enter', '/ended'].includes(path)) return `<h1>${path}</h1>`;
    return isIn && isLive ? `<h1>Orders ${path}</h1>${links('/', '/a', '/bye')}` : { to: hasLanguage ? '/ended' : '/enter' };
  }, 'would show /ended'],
  // R-1223
  ['a text in an app that keeps its menu', () => (path, isIn) => {
    if (path === '/bye') isLive = false;
    return `${links('/', '/a', '/bye')}${isIn && isLive ? '<h1>Your orders</h1>' : '<h1>Please sign in</h1><button>Sign in with Example</button>'}`;
  }, '/bye'],
  // R-1226
  ['a page that asks for news only with a login', () => (path, isIn) => {
    if (path === '/news') return { late: '' };
    if (path === '/bye') isLive = false;
    return isIn && isLive ? `<h1>Orders ${path}</h1>${links('/', '/a', '/bye')}<script>fetch('/news')</script>` : '<h1>Welcome</h1><input type="password">';
  }, '/bye'],
  // R-1238
  ['a login page without a field or a known word', () => (path, isIn) => {
    if (path === '/bye') isLive = false;
    return isIn && isLive ? `<h1>Orders ${path}</h1>${links('/', '/a', '/bye')}` : '<h1>Welcome</h1><button>Continue with Example</button>';
  }, '/bye'],
  ['the only link that goes', () => (path, isIn) => {
    if (path === '/bye') isLive = false;
    return `${links('/', '/a', '/bye')}${isIn && isLive ? links('/mine') : '<button>Log ind</button>'}<h1>${path}</h1>`;
  }, '/bye'],
  // R-1248
  ['a page that visitors cannot open, in an app that remembers its menu', () => (path, isIn) => {
    if (path === '/bye') isLive = false;
    if (path === '/enter') return '<h1>Welcome</h1>';
    if (path === '/') return `${links('/', '/orders', '/bye')}${hasLanguage ? links('/mine') : ''}<h1>Shop</h1>`;
    return path === '/bye' || (isIn && isLive) ? `<h1>Yours ${path}</h1>${links('/')}` : { to: '/enter' };
  }, 'would show /enter'],
  // R-1267
  ['the address, when the login page greets who was there last', () => (path, isIn) => {
    if (path === '/bye') isLive = false;
    if (path === '/enter') return hasLanguage ? `<h1>Welcome back, Ann</h1>${links('/enter/other')}` : '<h1>Sign in to Acme</h1>';
    return isIn && isLive ? `${links('/', '/orders', '/bye')}<h1>${path}</h1>` : { to: '/enter' };
  }, 'would show /enter'],
  // R-1268
  ['a page that visitors cannot open among many that they can', () => (path, isIn) => {
    if (path === '/bye') isLive = false;
    if (path === '/enter') return '<h1>Welcome</h1>';
    if (path === '/bye' || path === '/orders') return path === '/orders' && isIn && isLive ? `<h1>Yours</h1>${links('/')}` : { to: '/enter' };
    return `${links('/', '/a', '/b', '/c', '/d', ...(hasLanguage ? ['/orders', '/bye'] : []), ...'efghij'.split('').map((name) => `/${name}`))}<h1>Shop ${path}</h1>`;
  }, 'would show /enter'],
])('sees by %s that the login has ended', async (_, make, message) => {
  other = make();
  setUp('crawl', settings());
  await expect(save('crawl')).rejects.toThrow(message);
}, 60_000);

// R-1207: the page without a login was read after three seconds, when it still said that it loads.
it('waits for an app that is slow', async () => {
  other = (path, isIn) => (path === '/me' ? { late: isIn ? 'Hello Ann' : '' } : `<div id="r">Loading</div><script>fetch('/me').then((r) => r.text()).then((name) => { r.innerHTML = name ? '<h1>' + name + '</h1><a href="/">Home</a>' : '<h1>Sign in</h1><input type="password">'; })</script>`);
  setUp('crawl', settings({ pageTimeout: 10_000 }));
  await save('crawl');
}, 60_000);

// R-1191: opening pages changes these start pages, but the login works.
it.each<[string, () => NonNullable<typeof other>]>([
  ['shows the last pages', () => (path) => {
    if (path !== '/') seen.add(path);
    return `<h1>${path}</h1>${path === '/' ? links('/settings', ...seen) : links('/settings/sso')}`;
  }],
  ['has a list of what is not read yet', () => (path, isIn) => {
    if (!isIn) return { to: '/login' };
    if (path !== '/') seen.add(path);
    return path === '/' ? `<h1>Inbox</h1>${links(...['/n/1', '/n/2'].filter((page) => !seen.has(page)))}` : `<h1>${path}</h1>`;
  }],
  ['has other news each time, for everybody', () => () => `<h1>News ${'abcdefghij'[seen.add(String(seen.size)).size % 10]}</h1>${links('/x')}`],
  // R-1209
  ['is public, and other pages show new products', () => (path) => `<h1>${path}</h1>${path > '/e' ? links(`/new-${seen.add(String(seen.size)).size}`) : ''}${links('/', '/a', '/b', '/c', '/d', '/f')}`],
  // R-1224
  ['has other products each time', () => (path, isIn) => `${links('/', '/about', isIn ? '/account' : '/login')}<h1>${path}</h1>${path === '/' ? links(...['a', 'b', 'c', 'd', 'e', 'f'].sort(() => Math.random() - 0.5).slice(0, 3).map((name) => `/product/${name}`)) : ''}`],
  ['shows one of two versions to a new visitor', () => (path, isIn) => `${links('/', '/a', isIn ? '/account' : '/login')}<h1>${path}</h1>${seen.add(String(seen.size)).size % 2 ? '<p>Fast</p>' : '<p>Cheap</p>'}`],
  // R-1237
  ['has read an article on how to log in', () => (path, isIn) => {
    if (isIn) seen.add(path);
    return isIn ? `${links('/', '/issue/1', '/account')}<h1>${path}</h1>${seen.has('/issue/1') ? '<p>Recently viewed: Fix login on Safari</p>' : ''}` : { to: '/login' };
  }],
  ['has news on how to log in, for all', () => (path, isIn) => {
    seen.add(path);
    return `${links('/', '/news')}<h1>${path}</h1>${isIn ? '<button>Ann</button>' : '<button>Log in</button>'}${seen.has('/news') ? '<p>New: log in with a passkey</p>' : ''}`;
  }],
  // R-1269
  ['empties a cart, so that the checkout is closed', () => (path, isIn) => {
    if (path === '/cart/empty') seen.add(path);
    if (path === '/cart/empty' || (path === '/checkout' && !(isIn && !seen.size))) return { to: '/cart' };
    return `${links('/', '/me', '/cart', '/checkout')}<h1>${path}</h1>${path === '/me' ? `<button>${isIn ? 'Log out' : 'Log in'}</button>` : ''}${path === '/cart' && isIn && !seen.size ? links('/cart/empty') : ''}`;
  }],
  // R-1247
  ['has no unread topic any more', () => (path, isIn) => {
    if (isIn) seen.add(path);
    const isUnread = isIn && !seen.has('/topic/1');
    return `${links('/', '/about')}${isIn ? '<button>Ann</button>' : '<button>Sign in</button>'}<h1>${path}</h1>${isUnread ? links('/topic/1') : '<p>No unread topics</p>'}`;
  }],
  ['is another page after a link', () => (path, isIn) => {
    if (isIn && path === '/skip') seen.add(path);
    return path === '/' && isIn && !seen.has('/skip') ? { to: '/welcome' } : `${links('/', '/skip', isIn ? '/account' : '/login')}<h1>${path}</h1>`;
  }],
  ['refuses many requests', () => () => ([7, 8, 9].includes(seen.add(String(seen.size)).size) ? { status: 429 } : `<h1>Start</h1>${links('/a', '/b')}`)],
])('goes on when the start page %s', async (_, make) => {
  seen.clear();
  other = make();
  setUp('crawl', settings());
  await save('crawl');
}, 60_000);

// R-1205: the login page became the baseline, without a word, when its address does not say what it is.
it.each<[string, (path: string) => string | { to: string }]>([
  ['at another address', (path) => (path === '/session/new' ? '<h1>Enter</h1><input type="password">' : { to: '/session/new' })],
  ['at the same address', () => '<h1>Enter</h1><input type="password">'],
  // R-1240: the saved state holds a cookie consent too.
  ['without a cookie banner', () => `<h1>Enter</h1><input type="password">${hasLanguage ? '' : '<p>We use cookies</p><button>Accept</button>'}`],
])('says that the saved login makes no difference, with a login page %s', async (_, make) => {
  other = make;
  const said = 'The first pages show nothing that needs the login in auth.json. If it holds more than settings, such as a theme, it has expired';
  setUp('crawl', settings());
  await save('crawl');
  expect(app.printed.join('\n')).toContain(said);
  // Somebody has said yes to these pictures.
  app.printed = [];
  expect((await run('crawl')).otherPages).toBeUndefined();
  // With good baselines, it is the reason of the regressions.
  other = (path, isIn) => (isIn ? `<h1>Orders</h1><p>All of them</p>${links('/', '/a')}` : make(path));
  await save('crawl');
  expect(app.printed.join('\n')).not.toContain(said);
  isLive = false;
  expect((await run('crawl')).otherPages).toEqual([expect.stringContaining(said)]);
}, 60_000);

// R-1269
it('blames the page and not the login when another team cannot open it', async () => {
  let team = 'a';
  other = (path, isIn) => {
    if (path === '/switch/b' && isIn) team = 'b';
    if (path.startsWith('/switch')) return { to: isIn ? '/' : '/login' };
    if (path.startsWith('/project')) return !isIn ? { to: '/login' } : path.endsWith(team) ? `<h1>Project</h1>${links('/')}` : { status: 403 };
    return `${links('/', ...(isIn ? [`/project/${team}`, '/switch/b'] : ['/login']))}${isIn ? '<button>Log out</button>' : ''}<h1>${path}</h1>`;
  };
  setUp('crawl', settings());
  await expect(save('crawl')).rejects.toThrow('1 capture failed');
  expect(app.printed.join('\n')).toContain('/project/a returned HTTP 403');
}, 60_000);

// R-1177: older apps act on a link.
it('does not follow links that delete, says so, and checks one that has a baseline', async () => {
  more = '<a href="/delete/7">x</a> <a href="/items/8/delete">x</a> <a href="/?action=delete&id=9">x</a>';
  setUp('crawl', { baseUrl: own, auth: { storageState: 'auth.json' } });
  setLogLevel('info');
  await save('crawl');
  setLogLevel('warn');
  expect(deleted).toEqual([]);
  expect(app.printed.join('\n')).toContain('Links that could delete something are not followed: /delete/7, /items/8/delete');
  await save('--routes', '/items/8/delete');
  const result = await run('crawl');
  expect(result.diffs.map(({ route }) => route.path).sort()).toEqual(['/', '/items/8/delete', '/team']);
});

it('opens a page of docs about deleting, but not with a login', () => {
  expect(['/docs/api/delete', '/delete/7', '/items/3f2a9c1b77de/remove', '/cart?remove_item=abc', '/blog/how-to-delete', '/deleted/7', '/delete-item/1', '/deleteItem/2', '/items/7/delete.html', '/#/delete/7', '/remove-user-7', '/help/delete-account', '/removals/7', '/items/clx8f3k2p0000abcdwxyz/delete', '/items/item7/delete', '/items/7-lamp/delete', '/items/V1StGXR8_Z5jdHi6B-myT/delete', '/orders/A1024/delete', '/v1.2/delete/7.html', '/DESTROY/7', '/docs/v1.2/api/delete', '/docs/1.2/delete', '/how%20to/delete', '/products/trash-can-50', '/products/remove-stain-spray-12', '/blog/2024/remove-background-from-photo', '/blog/2024/05/delete-old-files', '/trash', '/items/2024/delete', '/trash/7', '/items/7/remove-item', '/delete-item-from-cart/7', '/items/7/deleteComment', '/trash-message/7', '/invoices/2024/8/delete-invoice', '/orders/2024/delete-order', '/orders/2024/1055/remove-order', '/users/7/remove-team-member-role', '/trashItem/7', '/items/lamp/trash', '/mail/trash', '/trash-cans/50', '/orders/2001/delete-order', '/items/7/trash-item', '/projects/7/remove-member-from-team', '/projects/7/delete-api-access-key', '/orders/2024/delete-all-old-orders', '/delete.php', '/notifications/delete-all-read-messages', '/posts/delete-blog-post-12', '/news/remove-news-item-3', '/remove-cart-item-12', '/delete-api-key-7', '/blog/remove-old-photos-2024', '/blog/delete-old-files', '/admin/posts/delete-all-drafts', '/admin/blog/delete-old-drafts', '/articles/2024/delete-old-articles', '/deleteuser.php?id=7', '/user_delete.php?id=8', '/item-delete/7', '/trash/empty', '/deleted.php', '/blog/how-to-delete', '/how-to-remove-rust-stains.php', '/stain-remover.php', '/remover.php', '/blog/how-to-remove-stains.asp', '/trash?page=2', '/blog/remove-windows-11-ads', '/deleteUser.php', '/trash?id=7', '/destroyers.php', '/posts/remove-wallpaper-in-5-steps', '/del.php?id=3', '/list?do=del&id=4', '/delivery.php', '/del-mar/7', '/delete_all_users.php', '/remove-item-from-cart.php', '/order_item_delete.php', '/do_delete_user.php', '/user_delete_confirm.php', '/newsletter_unsubscribe.php', '/user_del.php', '/recently_deleted_items.php', '/paseo-del-prado.php', '/spot-remover-set.php', '/del/7', '/users/del?id=3', '/del/mar', '/blog/remove-old-paint.php', '/blog/ten-ways-to-remove-rust.php', '/help/why-remove-cookies.jsp', '/articles/remove-windows-ads.aspx', '/blog/delete_blog_post.php', '/blog/order-item-delete.php', '/blog/remove-old-paint.php?id=7', '/admin/blog/remove-old-paint.php', '/stain-remove-kit.php', '/index.php?route=account/address/delete&address_id=3', '/login?next=/items/delete'].map((name) => [deletesSomething(name, false), deletesSomething(name, true)])).toEqual([
    [false, true], [true, true], [true, true], [true, true], [false, false], [false, false],
    // R-1186
    [true, true], [true, true], [true, true], [true, true], [true, true], [false, true], [false, false],
    // R-1204
    ...Array(7).fill([true, true]), ...Array(3).fill([false, true]),
    // R-1210: things to buy, articles and the usual page of what is in the trash.
    [false, false], [true, true], [false, false], [false, false], [false, false], ...Array(5).fill([true, true]),
    // R-1214: orders were taken for articles and things.
    ...Array(6).fill([true, true]), [false, true], [false, false], [false, false],
    // R-1225
    ...Array(6).fill([true, true]), [false, true],
    // R-1231
    ...Array(4).fill([true, true]), [false, false], [false, false],
    // R-1239
    [false, true], [false, true], [false, true], ...Array(3).fill([true, true]), [false, true], [false, false], [false, false],
    // R-1245
    ...Array(6).fill([false, false]), [true, true], [true, true],
    // R-1249: with a login, a post that only an admin can have is not opened.
    [false, false], [false, true], [true, true], [true, true], [false, false], [false, false],
    // R-1260
    ...Array(7).fill([true, true]), ...Array(3).fill([false, false]),
    // R-1272
    [true, true], [true, true], [false, false],
    // R-1279
    [false, false], [false, false], [false, false], [false, true], ...Array(5).fill([true, true]),
    // R-1291
    [true, true], [false, false],
  ]);
});
