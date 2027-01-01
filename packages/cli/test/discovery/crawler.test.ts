/** Tests for src/discovery/crawler.ts: the address rules, and a crawl of a small site. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, it, expect, vi } from 'vitest';
import {
  canonicalize,
  discoverRoutes,
  isApiRoute as isApiRouteOf,
  isNonPageFile,
} from '../../src/discovery/crawler.js';
import { excludeOnly, isExcluded } from '../../src/discovery/left-out.js';
import type { FrontguardConfig } from '../../src/core/types.js';
import { logger, setStageShown } from '../../src/utils/logger.js';
import { chance } from '../fixtures/chance.js';

const isApiRoute = (url: string): boolean => isApiRouteOf(url, new URL('https://example.com'));

describe('Crawler URL Canonicalization', () => {
  it('strips query parameters', () => {
    expect(canonicalize('https://example.com/page?foo=bar')).toBe('https://example.com/page');
  });

  it('strips hash by default', () => {
    expect(canonicalize('https://example.com/page#section')).toBe('https://example.com/page');
  });

  it('keeps hash when keepHash is true', () => {
    expect(canonicalize('https://example.com/page#section', true)).toBe('https://example.com/page#section');
  });

  it('normalizes trailing slashes', () => {
    expect(canonicalize('https://example.com/about/')).toBe('https://example.com/about');
  });

  it('preserves root slash', () => {
    expect(canonicalize('https://example.com/')).toBe('https://example.com/');
  });

  it('handles invalid URLs gracefully', () => {
    expect(canonicalize('not-a-url')).toBe('not-a-url');
  });

  it('strips both query and hash', () => {
    expect(canonicalize('https://example.com/page?q=1#top')).toBe('https://example.com/page');
  });

  it('lowercases origin', () => {
    const result = canonicalize('HTTPS://EXAMPLE.COM/Page');
    expect(result).toBe('https://example.com/Page');
  });
});

describe('Crawler API Route Detection', () => {
  it('detects /api/ routes', () => {
    expect(isApiRoute('https://example.com/api/users')).toBe(true);
  });

  it('detects /graphql endpoint', () => {
    expect(isApiRoute('https://example.com/graphql')).toBe(true);
  });

  it('detects /_next/ routes', () => {
    expect(isApiRoute('https://example.com/_next/data/123.json')).toBe(true);
  });

  it('detects /__firebase/', () => {
    expect(isApiRoute('https://example.com/__/auth/handler')).toBe(true);
  });

  it('takes the general words only at the start of the path', () => {
    expect(isApiRoute('https://example.com/docs/api/auth')).toBe(false);
    expect(isApiRoute('https://example.com/docs/webhooks')).toBe(false);
    expect(isApiRoute('https://example.com/webhooks/stripe')).toBe(true);
    // An app under a folder starts there.
    expect(isApiRouteOf('https://example.com/shop/api/cart', new URL('https://example.com/shop/'))).toBe(true);
  });

  it('does not flag normal pages', () => {
    expect(isApiRoute('https://example.com/about')).toBe(false);
    expect(isApiRoute('https://example.com/pricing')).toBe(false);
  });

  it('detects robots.txt', () => {
    expect(isApiRoute('https://example.com/robots.txt')).toBe(true);
  });

  it('detects favicon.ico', () => {
    expect(isApiRoute('https://example.com/favicon.ico')).toBe(true);
  });
});

describe('Crawler Non-Page File Detection', () => {
  it('detects image files', () => {
    expect(isNonPageFile('https://example.com/logo.png')).toBe(true);
    expect(isNonPageFile('https://example.com/photo.jpg')).toBe(true);
    expect(isNonPageFile('https://example.com/icon.svg')).toBe(true);
  });

  it('detects script/style files', () => {
    expect(isNonPageFile('https://example.com/app.js')).toBe(true);
    expect(isNonPageFile('https://example.com/styles.css')).toBe(true);
  });

  it('detects document files', () => {
    expect(isNonPageFile('https://example.com/report.pdf')).toBe(true);
    expect(isNonPageFile('https://example.com/data.json')).toBe(true);
  });

  it('detects font files', () => {
    expect(isNonPageFile('https://example.com/font.woff2')).toBe(true);
  });

  it('allows normal page URLs', () => {
    expect(isNonPageFile('https://example.com/about')).toBe(false);
    expect(isNonPageFile('https://example.com/pricing.html')).toBe(false);
    expect(isNonPageFile('https://example.com/')).toBe(false);
  });

  it('handles invalid URLs', () => {
    expect(isNonPageFile('not-a-url')).toBe(false);
  });
});

describe('Crawler Exclude Patterns', () => {
  it('matches regex patterns', () => {
    expect(isExcluded('https://example.com/admin/settings', ['/admin/'])).toBe(true);
  });

  it('matches glob patterns without treating /* as zero-or-more slashes', () => {
    expect(isExcluded('https://example.com/admin/users', ['/admin/*'])).toBe(true);
    expect(isExcluded('https://example.com/admin', ['/admin/*'])).toBe(false);
  });

  it('does not exclude non-matching paths', () => {
    expect(isExcluded('https://example.com/about', ['/admin/*'])).toBe(false);
  });

  it('handles multiple patterns', () => {
    expect(isExcluded('https://example.com/internal/page', ['/admin/*', '/internal/*'])).toBe(true);
  });

  it('handles empty patterns array', () => {
    expect(isExcluded('https://example.com/anything', [])).toBe(false);
  });

  it('matches exact paths', () => {
    expect(isExcluded('https://example.com/secret', ['/secret'])).toBe(true);
  });
});

describe('the pattern that leaves out one page', () => {
  const NAMES = ['/product', '/products', '/products/lamp', '/en/product', '/a.b', '/a-b', '/axb', '/caf%C3%A9', '/über', '/a*b', '/a**b', '/aXb', '/c++', '/c', '/cc', '/(x)', '/x', '/$5', '/a|b',
    '/[id]', '/i', '/^top', '/a^b', "/it's", '/~me', '/a,b;c', '/:secret', '/{x}', '/', '/#/product', '/#/product/1', '/#!/product', '/app', '/app#/a.b', '/app#/a-b', '/app#/a*b', '/app?x=1', '/app?x=12', '/%5Cw', '/a%2Fb'];

  it('leaves out only that one, for any pages', () => {
    for (let seed = 1; seed <= 3000; seed++) {
      const { some, one } = chance(seed);
      const pages = [...new Set([...some(NAMES, 0.4), ...some(NAMES, 0.2).map((page) => page + one(['s', '/1', '.html', '-2', '%20x']))])].filter((page) => !page.startsWith('//'));
      if (pages.length === 0) continue;
      const page = one(pages);
      // As in the settings after somebody pasted it from a comment, where a backslash before a sign is lost.
      const pattern = excludeOnly(page, pages);
      if (!page.includes('*') && !/[\]^]/.test(page)) expect(pattern).not.toContain('\\');
      const left = pages.filter((name) => isExcluded(new URL(name, 'https://me:pw@app.example:8080').href, JSON.parse(JSON.stringify([pattern])) as string[]));
      expect(left, `seed ${seed}: ${pattern} of ${pages.join(' ')}`).toEqual(pages.filter((name) => new URL(name, 'http://x').href === new URL(page, 'http://x').href));
    }
  });

  it('is short for a usual page', () => {
    expect(excludeOnly('/product', ['/', '/products'])).toBe('^/product$');
    expect(excludeOnly('/v1.2/a', [])).toBe('^/v1[.]2/a$');
  });
});

describe('discoverRoutes', () => {
  let server: Server | undefined;
  afterEach(() => {
    server?.close();
    vi.restoreAllMocks();
  });

  it('leaves a linked page that does not exist out, and says so', async () => {
    const pages: Record<string, string> = {
      '/': '<a href="/docs/api/auth">API guide</a> <a href="/gone">Old page</a>',
      '/docs/api/auth': 'Guide',
    };
    server = createServer((req, res) => {
      const body = pages[req.url!];
      res.writeHead(body ? 200 : 404, { 'content-type': 'text/html' }).end(body ?? '<a href="/">Not found</a>');
    });
    await new Promise<void>((done) => server!.listen(0, '127.0.0.1', done));
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});

    const routes = await discoverRoutes({
      baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      discover: { startUrl: '/' },
    } as FrontguardConfig);

    expect(routes.map((route) => route.path)).toEqual(['/', '/docs/api/auth']);
    expect(warn).toHaveBeenCalledWith('Skipping /gone: it answered HTTP 404');
  }, 30_000);

  // R-1042
  it('sees the links of a web component and of an SVG', async () => {
    // R-1053: the page has a `URL` of its own.
    const script = `const URL = 1; const nav = document.querySelector('site-nav').attachShadow({ mode: 'open' });
      nav.innerHTML = '<a href="/pricing">Pricing</a><span></span>';
      nav.querySelector('span').attachShadow({ mode: 'open' }).innerHTML = '<a href="contact">Contact</a>';`;
    const start = `<site-nav></site-nav><a href="/about">About</a><svg><a href="chart"><text>Chart</text></a><a xlink:href="/old"></a><a></a></svg><a href="mailto:a@b.test">Mail</a><a href="http://[">Broken</a><script>${script}</script>`;
    server = createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(req.url === '/' ? start : '<p>Page</p>'));
    await new Promise<void>((done) => server!.listen(0, '127.0.0.1', done));
    const routes = await discoverRoutes({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, discover: { startUrl: '/' } } as FrontguardConfig);
    expect(routes.map((route) => route.path)).toEqual(['/', '/pricing', '/contact', '/about', '/chart', '/old']);
  }, 30_000);

  it('follows the pages of an app that keeps its routes behind the hash', async () => {
    const script = `const links = { '': ['#/pricing', '#/docs/', '#top', '#/admin'], '#/pricing': ['#/', '#/pricing?plan=pro', '#!/old'] };
      if (!location.hash) location.replace('#/');
      document.title = location.hash;
      document.body.innerHTML = (links[location.hash === '#/' ? '' : location.hash] ?? []).map((to) => '<a href="' + to + '">x</a>').join('');`;
    server = createServer((_, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(`<body><script>${script}</script>`));
    await new Promise<void>((done) => server!.listen(0, '127.0.0.1', done));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const crawl = async (address: string): Promise<string[]> =>
      (await discoverRoutes({ baseUrl: base + address, discover: { startUrl: '/', exclude: ['/#/admin*'] } } as FrontguardConfig)).map(({ path }) => path);

    // The start page keeps its name, whatever the app does to the address.
    expect(await crawl('/')).toEqual(['/', '/#/pricing', '/#/docs', '/#!/old']);
    expect(await crawl('/#/pricing')).toEqual(['/#/pricing', '/', '/#!/old', '/#/docs']);
    expect((await crawl('/?plan=pro'))[0]).toBe('/?plan=pro');
    expect((await crawl('/about.html'))[0]).toBe('/about.html');
  }, 30_000);

  describe('with addresses that end in a slash', () => {
    /** `reply` gives the body of a page, `>` and an address for a redirect, a number for an error, or nothing for a 404. */
    const crawl = async (reply: (path: string) => string | number | undefined, startUrl = '/', base = '') => {
      const asked: string[] = [];
      const failing = new Set<string>();
      const leftOut = new Map<string, string>();
      server = createServer((req, res) => {
        asked.push(req.url!);
        const body = reply(req.url!);
        if (typeof body === 'string' && body.startsWith('>')) return void res.writeHead(308, { location: body.slice(1) }).end();
        res.writeHead(typeof body === 'string' ? 200 : body ?? 404, { 'content-type': 'text/html' }).end(typeof body === 'string' ? body : 'Error');
      });
      await new Promise<void>((done) => server!.listen(0, '127.0.0.1', done));
      vi.spyOn(logger, 'warn').mockImplementation(() => {});
      const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}${base}`;
      const routes = await discoverRoutes({ baseUrl, discover: { startUrl } } as FrontguardConfig, { failing, leftOut });
      server.close();
      return { paths: routes.map(({ path }) => path), asked, failing: [...failing], leftOut: [...leftOut.keys()] };
    };
    const site: Record<string, string> = {
      '/': '<a href="/about/">x</a><a href="/docs/">x</a>',
      '/about/': 'About',
      '/docs/': '<a href="install/">x</a><a href="../about/">x</a>',
      '/docs/install/': 'Install',
    };
    const all = ['/', '/about/', '/docs/', '/docs/install/'];

    it('opens them as linked, for a server that answers no other', async () => {
      expect(await crawl((path) => site[path])).toMatchObject({ paths: all, leftOut: [] });
      expect((await crawl((path) => site[path], '/docs/')).paths).toEqual(['/docs/', '/docs/install/', '/about/']);
    }, 30_000);

    it('calls them as linked, whatever the address without the slash shows, and asks no other address', async () => {
      expect((await crawl((path) => site[path] ?? site[`${path}/`])).paths).toEqual(all);
      expect((await crawl((path) => site[path] ?? (site[`${path}/`] && `>${path}/`))).paths).toEqual(all);
      expect((await crawl((path) => (path === '/' ? site[path] : path.endsWith('/') ? `>${path.slice(0, -1)}` : site[`${path}/`] && path))).paths).toEqual(['/', '/about', '/docs']);
      expect((await crawl((path) => ({ '/shop/': 'Shop', '/shop': 'Shop' })[path], '/', '/shop/')).paths).toEqual(['/shop/']);
      // A dev server for several HTML files sends the start page for `/docs`.
      const dev = await crawl((path) => site[path] ?? site['/']);
      expect(dev).toMatchObject({ paths: all });
      expect(dev.asked).not.toContain('/docs');
    }, 30_000);

    it('takes a page that a redirect and a link lead to only once', async () => {
      for (const links of [['/admin', '/dash/'], ['/dash/', '/admin'], ['/dash', '/admin']]) {
        const start = links.map((to) => `<a href="${to}">x</a>`).join('');
        const { paths } = await crawl((path) => ({ '/': start, '/admin': '>/dash/', '/dash/': 'Dash', '/dash': 'Dash' })[path]);
        expect(paths, links.join()).toHaveLength(2);
      }
    }, 30_000);

    it('names a page that a script leaves after the one that it ends on', async () => {
      const paths = async (link: string): Promise<string[]> =>
        (await crawl((path) => (path === '/' ? `<a href="${link}">x</a>` : `<script>history.replaceState(0, '', '/login')</script>Login`))).paths;
      expect(await paths('/account/')).toEqual(['/', '/login']);
      expect(await paths('/account')).toEqual(['/', '/login']);
    }, 30_000);

    it('finds a page that is linked in both ways, whatever link comes first', async () => {
      for (const links of [['/about', '/about/'], ['/about/', '/about']]) {
        const start = links.map((to) => `<a href="${to}">x</a>`).join('');
        expect(await crawl((path) => (path === '/' ? start : path === '/about/' ? 'About' : undefined))).toMatchObject({ paths: ['/', '/about/'], leftOut: [] });
        expect(await crawl((path) => (path === '/' ? start : path === '/about' ? 'About' : undefined))).toMatchObject({ paths: ['/', '/about'], leftOut: [] });
        const gone = await crawl((path) => (path === '/' ? start : undefined));
        expect(gone.asked.filter((path) => path.startsWith('/about'))).toEqual(links);
        // The other link is on a page that is read after the first one had failed.
        expect(await crawl((path) => ({ '/': `<a href="${links[0]}">x</a><a href="/later">x</a>`, '/later': `<a href="${links[1]}">x</a>`, '/about/': 'About' })[path]))
          .toMatchObject({ paths: expect.arrayContaining(['/', '/about/', '/later']), leftOut: [] });
      }
    }, 30_000);

    it('names a page that fails as before', async () => {
      const failed = await crawl((path) => (path === '/' ? '<a href="/about/">x</a><a href="/gone/">x</a>' : path.startsWith('/about') ? 500 : undefined));
      expect(failed).toMatchObject({ paths: ['/', '/about/'], failing: ['/about/'], leftOut: ['/gone/'] });
    }, 30_000);
  });

  describe('with a path in baseUrl', () => {
    const crawl = async (base: string, startUrl = '/'): Promise<string[]> => {
      const pages: Record<string, string> = {
        '/': 'Another site <a href="/other">Other</a>',
        '/other': 'Other',
        '/shop/': '<a href="cart">Cart</a> <a href="/shop/about">About</a> <a href="/other">Other site</a> <a href="/shop/api/x">x</a>',
        '/shop/cart': 'Cart',
        '/shop/about': 'About',
      };
      server = createServer((req, res) => {
        const body = pages[req.url!];
        res.writeHead(body ? 200 : 404, { 'content-type': 'text/html' }).end(body);
      });
      await new Promise<void>((done) => server!.listen(0, '127.0.0.1', done));
      const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}${base}`;
      return (await discoverRoutes({ baseUrl, discover: { startUrl } } as FrontguardConfig)).map((route) => route.path);
    };

    it('starts there, and stays there', async () => {
      const printed = vi.spyOn(console, 'error').mockImplementation(() => {});
      expect(await crawl('/shop/')).toEqual(['/shop/', '/shop/cart', '/shop/about']);
      expect(printed.mock.calls.join('\n')).toContain('Left out 1 linked page outside /shop/, the path of baseUrl: /other');
    }, 30_000);

    it('says that the links lead back, as when nobody is signed in', async () => {
      const printed = vi.spyOn(console, 'error').mockImplementation(() => {});
      server = createServer((req, res) => (req.url === '/' ? res.writeHead(200, { 'content-type': 'text/html' }).end('<a href="/p1">1</a><a href="/p2">2</a>') : res.writeHead(302, { location: '/' }).end()));
      await new Promise<void>((done) => server!.listen(0, '127.0.0.1', done));
      const redirects = new Map<string, string>();
      await discoverRoutes({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, discover: { startUrl: '/' } } as FrontguardConfig, { leftOut: new Map(), failing: new Set(), redirects });
      expect(printed.mock.calls.join('\n')).toContain('2 pages that / links to lead back to it, so it is the only one. If they need a sign-in, set auth.storageState');
    }, 30_000);

    // R-862: a run shows its stages, and hides what is only progress meanwhile.
    it('says also while a stage is shown that there is only one page', async () => {
      const printed = vi.spyOn(console, 'error').mockImplementation(() => {});
      setStageShown(true);
      try {
        expect(await crawl('/shop/', '/shop/cart')).toEqual(['/shop/cart']);
      } finally {
        setStageShown(false);
      }
      expect(printed.mock.calls.join('\n')).toContain('/shop/cart links to no other page of your app, so it is the only one');
    }, 30_000);

    it('takes a start page with the path or without it', async () => {
      expect(await crawl('/shop/', '/cart')).toEqual(['/shop/cart']);
      server!.close();
      expect(await crawl('/shop/', '/shop/cart')).toEqual(['/shop/cart']);
    }, 30_000);
  });
});
