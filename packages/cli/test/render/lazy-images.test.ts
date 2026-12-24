/** Pictures with loading="lazy" that are far down the page. */
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { chromium, type Browser } from 'playwright';
import { PNG } from 'pngjs';
import type { FrontguardConfig } from '../../src/core/types.js';
import { executeTask } from '../../src/render/playwright.js';
import { loadLazyPictures } from '../../src/render/page-scripts.js';
import { logger } from '../../src/utils/logger.js';

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="#008080"/></svg>';
const at = (top: number, tag: string): string => `<div style="position:absolute;left:0;top:${top}px">${tag}</div>`;

describe('lazy pictures', () => {
  let browser: Browser;
  let server: Server;
  let baseUrl: string;
  let page = '';
  let asked: string[] = [];
  let answer: (path: string, res: ServerResponse) => void;

  beforeAll(async () => {
    browser = await chromium.launch();
    server = createServer((req, res) => {
      if (req.url === '/') return void res.setHeader('content-type', 'text/html').end(page);
      asked.push(req.url!);
      answer(req.url!, res);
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

  const capture = async (body: string, extra: Partial<FrontguardConfig> = {}): Promise<PNG> => {
    page = `<!doctype html><body style="margin:0"><style>img,iframe{border:0;display:block}</style>${body}<div style="height:8000px"></div></body>`;
    asked = [];
    const shot = await executeTask(
      { route: { path: '/', discoveredVia: 'config' }, viewport: 300, browser: 'chromium' },
      {
        version: 1, baseUrl, viewports: [300], browsers: ['chromium'], threshold: 0.1, ignore: [],
        workers: 1, pageTimeout: 20_000, maxHeight: 0, outputDir: './report', ...extra,
      },
      new Map([['chromium', browser]]),
    );
    return PNG.sync.read(shot.buffer);
  };
  const colorAt = (png: PNG, y: number): number[] => [...png.data.subarray((y * png.width + 50) * 4, (y * png.width + 50) * 4 + 3)];
  const slowSvg = (_path: string, res: ServerResponse): void =>
    void setTimeout(() => res.setHeader('content-type', 'image/svg+xml').end(SVG), 150);

  it('are in the shot, with frames and the ones in a web component', async () => {
    answer = (path, res) =>
      path === '/frame'
        ? void res.setHeader('content-type', 'text/html').end('<body style="background:#008080">')
        : slowSvg(path, res);
    const png = await capture(
      at(5000, '<img loading="lazy" src="/a.svg" width="100" height="100">') +
        at(6000, '<iframe loading="lazy" src="/frame" width="100" height="100"></iframe>') +
        at(7000, '<x-card></x-card>') +
        `<script>customElements.define('x-card', class extends HTMLElement { constructor() {
          super(); this.attachShadow({mode:'open'}).innerHTML = '<img loading="lazy" src="/b.svg" width="100" height="100">' } })</script>`,
    );
    for (const y of [5050, 6050, 7050]) expect(colorAt(png, y), String(y)).toEqual([0, 128, 128]);
  }, 60_000);

  it('are left alone below maxHeight and in a hidden part', async () => {
    answer = slowSvg;
    await capture(
      at(4500, '<img loading="lazy" src="/in.svg" width="100" height="100">') +
        at(6500, '<img loading="lazy" src="/below.svg" width="100" height="100">') +
        at(4500, '<div style="display:none"><img loading="lazy" src="/hidden.svg"></div>'),
      { maxHeight: 6000 },
    );
    expect(asked).toEqual(['/in.svg']);
  }, 60_000);

  it('do not hold up the run when one hangs or is missing', async () => {
    answer = (path, res) => (path === '/hangs.svg' ? undefined : void res.writeHead(404).end());
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    await capture(
      at(5000, '<img loading="lazy" src="/hangs.svg">') + at(6000, '<img loading="lazy" src="/missing.svg">'),
      { pageTimeout: 1500 },
    );
    expect(warn).toHaveBeenCalledWith('/ @ 300px: 1 picture further down the page did not load in time');
  }, 60_000);

  it('do not wait for a frame that is meant to be empty, or for the clock of the page', async () => {
    answer = () => {};
    page = at(5000, '<iframe loading="lazy" src="about:blank" data-src="/later"></iframe>');
    const tab = await browser.newPage();
    await tab.goto(baseUrl);
    const start = Date.now();
    expect(await loadLazyPictures(tab)).toBe(0);
    expect(Date.now() - start).toBeLessThan(2000);

    page = at(5000, '<img loading="lazy" src="/hangs.svg">');
    await tab.clock.install();
    await tab.goto(baseUrl);
    await tab.clock.pauseAt(Date.now() + 60_000);
    expect(await loadLazyPictures(tab, { timeout: 500 })).toBe(1);
    await tab.close();
  }, 60_000);

  it('load without a scroll event', async () => {
    answer = slowSvg;
    page = `<!doctype html><script>window.scrolls=0;addEventListener('scroll',()=>scrolls++,true)</script><div style="height:6000px"></div><img loading="lazy" src="/a.svg">`;
    const tab = await browser.newPage();
    await tab.goto(baseUrl);
    expect(await loadLazyPictures(tab, { timeout: 5000 })).toBe(0);
    expect(await tab.evaluate(() => [
      (window as unknown as { scrolls: number }).scrolls,
      document.querySelector('img')!.naturalWidth,
      document.querySelector('img')!.loading,
    ])).toEqual([0, 100, 'lazy']);
    await tab.close();
  }, 60_000);

  const WIDGET = `<body style="margin:0"><script>onload = async () => {
    for (const path of ['/one', '/two']) await fetch(path);
    setTimeout(() => { document.body.style.background = '#008080'; }, 50);
  }</script>`;
  const slowWidget = (path: string, res: ServerResponse): void =>
    path === '/widget'
      ? void res.setHeader('content-type', 'text/html').end(WIDGET)
      : void setTimeout(() => res.end('{}'), 300);

  it('wait for a frame that fetches its content after it loaded', async () => {
    answer = slowWidget;
    const png = await capture(at(5000, '<iframe loading="lazy" src="/widget" width="100" height="100"></iframe>'));
    expect(colorAt(png, 5050)).toEqual([0, 128, 128]);
  }, 60_000);

  it('do so when a test stopped the clock of the page, and not longer than the time limit', async () => {
    answer = (path, res) => (path === '/two' ? undefined : slowWidget(path, res));
    page = at(5000, '<iframe loading="lazy" src="/widget"></iframe>');
    asked = [];
    const tab = await browser.newPage();
    await tab.clock.install();
    await tab.goto(baseUrl);
    await tab.clock.pauseAt(Date.now() + 60_000);
    const start = Date.now();
    expect(await loadLazyPictures(tab, { timeout: 1500 })).toBe(0);
    expect(asked).toEqual(['/widget', '/one', '/two']);
    expect(Date.now() - start).toBeGreaterThan(1400);
    expect(Date.now() - start).toBeLessThan(3000);
    await tab.close();
  }, 60_000);

  it('do not wait long for a frame that keeps a request open or keeps asking', async () => {
    answer = (path, res) =>
      path === '/open' ? void res.write('x')
        : path === '/ask' ? void res.end('{}')
        : void res.setHeader('content-type', 'text/html').end(
            path === '/chat' ? `<script>fetch('/open')</script>` : `<script>setInterval(() => fetch('/ask'), 100)</script>`,
          );
    for (const src of ['/chat', '/ticker']) {
      page = at(5000, `<iframe loading="lazy" src="${src}"></iframe>`);
      const tab = await browser.newPage();
      await tab.goto(baseUrl);
      const start = Date.now();
      expect(await loadLazyPictures(tab)).toBe(0);
      expect(Date.now() - start, src).toBeLessThan(4500);
      await tab.close();
    }
  }, 60_000);

  it('do not make a page without any wait', async () => {
    page = '<img src="/a.svg"><script>setInterval(() => fetch("/poll"), 20)</script>';
    answer = slowSvg;
    const tab = await browser.newPage();
    await tab.goto(baseUrl);
    const start = Date.now();
    expect(await loadLazyPictures(tab)).toBe(0);
    expect(Date.now() - start).toBeLessThan(90);
    await tab.close();
  }, 60_000);
});
