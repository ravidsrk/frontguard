/** What the screenshot of a page with `actions` shows (R-914, R-915, R-916). */
import { createServer, type Server } from 'node:http';
import { statusProblem } from '../../src/core/pipeline-pages.js';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { chromium, type Browser } from 'playwright';
import { PNG } from 'pngjs';
import type { RouteAction } from '../../src/core/types.js';
import { executeTask } from '../../src/render/playwright.js';
import { logger } from '../../src/utils/logger.js';

const PAGES: Record<string, string> = {
  '/': `<button id="load" onclick="fetch('/data').then((r) => r.text()).then((t) => (out.textContent = t))">Load</button>
    <button id="hang" onclick="fetch('/never')">Hang</button><button id="menu" onclick="out.textContent = 'menu'">Menu</button>
    <button id="sign-in" onclick="fetch('/data').then(() => (location.href = '/account'))">Sign in</button>
    <button id="picture" onclick="out.innerHTML = '<img src=/slow.svg>'">Picture</button>
    <button id="ground" onclick="out.style.cssText = 'height:100px;background:url(/slow.svg)'">Ground</button>
    <button id="chat" onclick="out.innerHTML = '<iframe src=/chat></iframe>'">Chat</button>
    <button id="frame" onclick="out.innerHTML = '<iframe src=/framed></iframe>'">Frame</button>
    <a id="broken" href="/broken">Broken</a><a id="refused" href="http://127.0.0.1:9/">Refused</a><p id="out"></p>`,
  '/account': '<style>@keyframes spin { to { rotate: 360deg } } h1 { animation: spin 1s linear infinite }</style><h1>Account</h1>',
  '/chat': '<script>fetch("/never")</script>',
  '/closed': `<button id="sign-in" onclick="location.href = '/account'">Sign in</button>`,
  '/framed': '<body style="margin:0"><img src="/slow.svg">',
  '/broken': '<h1>Boom</h1>',
};

describe('a page with actions', () => {
  let browser: Browser;
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    browser = await chromium.launch();
    server = createServer((req, res) => {
      if (req.url === '/never') return;
      if (req.url === '/slow.svg') return void setTimeout(() => res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'no-store' }).end('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="#ff0000"/></svg>'), 900);
      if (req.url === '/data') return void setTimeout(() => res.end('loaded data'), 900);
      res.writeHead({ '/broken': 500, '/closed': 401 }[req.url!] ?? 200, { 'content-type': 'text/html' }).end(PAGES[req.url!] ?? '');
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
    server?.closeAllConnections();
    server?.close();
  });
  afterEach(() => vi.restoreAllMocks());

  const capture = (actions: RouteAction[], { status, path = '/', pageTimeout = 20_000 }: { status?: number; path?: string; pageTimeout?: number } = {}) =>
    executeTask(
      { route: { path, discoveredVia: 'config', actions, ...(status ? { status } : {}) }, viewport: 300, browser: 'chromium' },
      {
        version: 1, baseUrl, viewports: [300], browsers: ['chromium'], threshold: 0.1, ignore: [],
        workers: 1, pageTimeout, maxHeight: 0, outputDir: './report',
      },
      new Map([['chromium', browser]]),
    );
  const click = (id: string): RouteAction => ({ type: 'click', selector: `#${id}` });

  it('waits for the data that a click loads', async () => {
    expect((await capture([click('load')])).domSnapshot).toContain('loaded data');
  }, 60_000);

  // R-929
  it.each(['picture', 'ground', 'frame'])('waits for the %s that a click loads', async (id) => {
    const { data } = PNG.sync.read((await capture([click(id)])).buffer);
    let red = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] === 255 && data[i + 1] === 0) red++;
    expect(red).toBeGreaterThan(5000);
  }, 60_000);

  // R-935: the element is there before its picture.
  it('waits for a picture after a last step that waits', async () => {
    const { data } = PNG.sync.read((await capture([click('picture'), { type: 'waitForSelector', selector: '#out img', state: 'attached' }])).buffer);
    let red = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] === 255 && data[i + 1] === 0) red++;
    expect(red).toBeGreaterThan(5000);
  }, 60_000);

  it('does not wait for the data of a frame', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    await capture([click('chat')]);
    expect(warn).not.toHaveBeenCalled();
  }, 60_000);

  // R-934
  it('counts the page that a login ends on, not the one that asked for it', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const shot = await capture([click('sign-in')], { path: '/closed' });
    expect(shot.domSnapshot).toContain('<h1>Account</h1>');
    expect(shot.httpStatus).toBeUndefined();
    expect((await capture([{ type: 'wait', ms: 1 }], { path: '/closed' })).httpStatus).toBe(401);
  }, 60_000);

  it('waits for the page that a click opens, and stops its animations too', async () => {
    const shot = await capture([click('sign-in')]);
    expect(shot.domSnapshot).toContain('<h1>Account</h1>');
    const again = await capture([click('sign-in')]);
    expect(again.buffer.equals(shot.buffer)).toBe(true);
  }, 60_000);

  it('names an address that never answers, and goes on', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    await capture([click('menu'), click('hang')], { pageTimeout: 2000 });
    expect(warn.mock.calls.map(String).join()).toContain(`still loads ${baseUrl}/never after its actions`);
  }, 60_000);

  it('leaves the waiting to a last step that waits', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    await capture([click('hang'), click('menu'), { type: 'waitForSelector', selector: '#out:not(:empty)' }]);
    expect(warn).not.toHaveBeenCalled();
  }, 60_000);

  it('does not take an error page for the page', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const broken = await capture([click('broken')]);
    expect(broken).toMatchObject({ httpStatus: 500, openedByActions: true });
    // R-960: the page itself is fine, so nothing about pruning it.
    expect(statusProblem(broken)).toBe('The actions of the route led to a page that answered HTTP 500. Check the actions. If you want to see that page, set status: 500 on the route.');
    // R-931
    const warn = vi.spyOn(logger, 'warn').mockClear();
    expect((await capture([click('broken')], { status: 500 })).httpStatus).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
    expect((await capture([click('menu')], { status: 500 })).httpStatus).toBe(200);
    expect(warn).toHaveBeenCalledExactlyOnceWith('Route / returned HTTP 200');
    await expect(capture([click('refused')])).rejects.toThrow(/The actions led to a page that could not be opened: http:\/\/127\.0\.0\.1:9\/: net::ERR_/);
  }, 60_000);
});
