import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser } from 'playwright';
import { PNG } from 'pngjs';
import { runInNewContext } from 'node:vm';
import type { FrontguardConfig, Route } from '../../src/core/types.js';
import { compareScreenshot, createNewPageResult } from '../../src/diff/pixel.js';
import { executeTask } from '../../src/render/playwright.js';
import { freezeDateScript, freezeTimeBeforeLoad, hideIgnored } from '../../src/render/page-scripts.js';

const PAGE = `<!doctype html><body style="margin:0;background:#fff"><div style="height:2000px"></div><p id="out"></p>
<script>document.getElementById('out').textContent = [Date().slice(0, 15), new Date() instanceof Date, Date.now()].join('|')</script></body>`;

describe('scripts that run in the page', () => {
  let browser: Browser;
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    browser = await chromium.launch();
    server = createServer((_req, res) => res.setHeader('content-type', 'text/html').end(PAGE));
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    server?.close();
  });

  const capture = (route: Partial<Route>, extra: Partial<FrontguardConfig>) =>
    executeTask(
      { route: { path: '/', discoveredVia: 'config', ...route }, viewport: 300, browser: 'chromium' },
      {
        version: 1, baseUrl, viewports: [300], browsers: ['chromium'], threshold: 0.1, ignore: [],
        workers: 1, pageTimeout: 20_000, maxHeight: 0, outputDir: './report', ...extra,
      },
      new Map([['chromium', browser]]),
    );

  it('keeps Date() and instanceof Date working with freezeTime', async () => {
    const shot = await capture({}, { freezeTime: '2026-01-15T12:00:00Z' });
    expect(shot.domSnapshot).toContain(`Thu Jan 15 2026|true|${Date.parse('2026-01-15T12:00:00Z')}`);
  }, 60_000);

  it('says when a page is taller than its screenshot', async () => {
    const [cut, whole] = [await capture({}, { maxHeight: 500 }), await capture({}, { maxHeight: 5_000 })];
    expect(PNG.sync.read(cut.buffer).height).toBe(500);
    const pageHeight = PNG.sync.read(whole.buffer).height;
    expect(cut.truncatedHeight).toBe(pageHeight);
    expect(whole).not.toHaveProperty('truncatedHeight');

    // An equal picture says nothing about the part that is missing from it.
    expect(compareScreenshot(cut, cut.buffer, 0.1)).toMatchObject({ status: 'pass', truncatedHeight: pageHeight });
    expect(createNewPageResult(cut)).toMatchObject({ truncatedHeight: pageHeight });
  }, 60_000);

  // R-1092
  it('says when a page scrolls inside an element', async () => {
    const inner = (style: string) => createServer((_req, res) => res.setHeader('content-type', 'text/html').end(
      `<!doctype html><body style="margin:0"><nav style="position:fixed;width:50px;height:100vh;overflow:auto"><div style="height:9000px"></div></nav><main style="${style}"><div style="height:2000px"></div></main></body>`));
    for (const [style, hidden] of [['height:100vh;overflow-y:auto', 2000 - 720], ['height:200px;overflow-y:auto', undefined], ['', undefined]] as const) {
      const app = inner(style);
      await new Promise<void>((done) => app.listen(0, '127.0.0.1', done));
      const shot = await capture({}, { baseUrl: `http://127.0.0.1:${(app.address() as AddressInfo).port}` });
      app.close();
      expect(shot.hiddenBelow).toBe(hidden);
      if (hidden) expect(compareScreenshot(shot, shot.buffer, 0.1)).toMatchObject({ status: 'pass', hiddenBelow: hidden });
    }
  }, 60_000);

  // R-1106
  it.each([
    ['body, whose overflow is for the window', '<style>html,body{height:100%;margin:0} body{overflow-x:hidden}</style><div style="height:2000px"></div>', undefined],
    ['body that scrolls in html', '<style>html,body{height:100%;margin:0;overflow-x:hidden}</style><div style="height:2000px"></div>', 2000 - 720],
    // R-1137
    ['a web component', '<style>body{margin:0}</style><div id="host" style="display:block;height:100vh;position:relative"><div style="height:2000px"></div></div><script>document.getElementById("host").attachShadow({mode:"open"}).innerHTML = `<main style="position:absolute;inset:0;overflow-y:auto"><slot></slot></main>`</script>', 2000 - 720],
    ['a frame', '<style>body{margin:0}</style><iframe style="border:0;display:block;width:100%;height:100vh" srcdoc="<body style=\'margin:0\'><div style=\'height:2000px\'></div>"></iframe>', 2000 - 720],
    ['a small frame', '<iframe style="width:200px;height:100px" srcdoc="<div style=\'height:2000px\'></div>"></iframe>', undefined],
    // R-1147
    ...[['folded', 'height:0;overflow:hidden'], ['not visible', 'position:fixed;inset:0;opacity:0'], ['a closed sheet', 'position:fixed;left:0;right:0;bottom:0;height:90vh;transform:translateY(100%)']].map(([name, style]) =>
      [`a frame that is ${name}`, `<div style="${style}"><iframe style="border:0;width:100%;height:700px" srcdoc="<div style='height:2000px'></div>"></iframe></div>`, undefined] as const),
    ['a frame that does not scroll', `<iframe scrolling="no" style="border:0;width:100%;height:700px" srcdoc="<div style='height:2000px'></div>"></iframe>`, undefined],
    // R-1138
    ...['position:fixed;bottom:0;transform:translateY(100%)', 'position:fixed;top:100%'].map((closed) =>
      [`a closed sheet: ${closed}`, `<h1>Hi</h1><div style="${closed};left:0;right:0;height:80vh;overflow:auto"><div style="height:3000px"></div></div>`, undefined] as const),
    ...['max-height:0;overflow:hidden', 'height:0;overflow:clip'].map((closed) =>
      [`a part that is folded: ${closed}`, `<h1>Hi</h1><div style="${closed}"><div style="height:80vh;overflow:auto"><div style="height:3000px"></div></div></div>`, undefined] as const),
    ['a part below the window, which the picture shows', '<div style="height:900px"></div><div style="height:80vh;overflow:auto"><div style="height:3000px"></div></div>', 3000 - 576],
    ...['transform:translateX(-100%)', 'visibility:hidden', 'opacity:0'].map((closed) =>
      [`a menu closed with ${closed}`, `<nav style="position:fixed;inset:0;overflow-y:auto;${closed}"><div style="height:2000px"></div></nav>`, undefined] as const),
  ])('looks for what scrolls inside: %s', async (_name, html, hidden) => {
    const app = createServer((_req, res) => res.setHeader('content-type', 'text/html').end(`<!doctype html><body>${html}</body>`));
    await new Promise<void>((done) => app.listen(0, '127.0.0.1', done));
    const shot = await capture({}, { baseUrl: `http://127.0.0.1:${(app.address() as AddressInfo).port}` });
    app.close();
    expect(shot.hiddenBelow).toBe(hidden);
  }, 60_000);

  it('covers an ignored rectangle at page coordinates after a scroll', async () => {
    const shot = await capture(
      // Hovering the text at the bottom scrolls the page.
      { actions: [{ type: 'hover', selector: '#out' }] },
      { ignore: [{ rect: { x: 10, y: 100, width: 900, height: 40 } }] },
    );
    const png = PNG.sync.read(shot.buffer);
    const grey = Array.from({ length: png.height }, (_, y) => y).filter(
      (y) => png.data[(y * png.width + 20) * 4] === 128,
    );
    expect([grey[0], grey.at(-1), grey.length]).toEqual([100, 139, 40]);
    // The box is wider than the page and must not make the shot wider.
    expect(png.width).toBe(300);
  }, 60_000);

  // R-1421: an open dialog or popover is drawn above every z-index.
  // R-1428: the page's own look of popovers must not change the cover.
  it.each(['dialog', 'div popover'])('covers an ignored rectangle over an open <%s>', async (tag) => {
    const app = createServer((_, res) =>
      res.end(`<!doctype html><style>#top::backdrop{background:none}#top{max-width:none!important;opacity:1!important}[popover]{max-width:40px;opacity:0;border-radius:9px}[popover]::backdrop{background:#00f8}</style><body style="margin:0;height:400px"><${tag} id="top" style="margin:0;inset:0;width:200px;height:200px;border:0;padding:0;background:red"></${tag.split(' ')[0]}><script>document.querySelector('#top').${tag === 'dialog' ? 'showModal' : 'showPopover'}()</script>`),
    );
    await new Promise<void>((done) => app.listen(0, '127.0.0.1', done));
    const shot = await capture({}, { baseUrl: `http://127.0.0.1:${(app.address() as AddressInfo).port}`, ignore: [{ rect: { x: 20, y: 30, width: 100, height: 50 } }] });
    app.close();
    const png = PNG.sync.read(shot.buffer);
    const red = (x: number, y: number) => png.data[(y * png.width + x) * 4];
    expect([[19, 29], [20, 30], [119, 79], [120, 80]].map(([x, y]) => red(x!, y!))).toEqual([255, 128, 128, 255]);
  }, 60_000);

  it('freezes Date without a Playwright clock', async () => {
    const scripts: string[] = [];
    await freezeTimeBeforeLoad({ addInitScript: async (s: string) => void scripts.push(s) }, 5000);
    expect(scripts).toEqual([freezeDateScript(5000)]);
    const result = runInNewContext(
      `${scripts[0]};[Date.now(), new Date().getTime(), new Date(7).getTime(), typeof Date(), new Date() instanceof Date, new Date().constructor === Date, Date.UTC(1970, 0, 1)]`,
    ) as unknown[];
    expect([...result]).toEqual([5000, 5000, 7, 'string', true, true, 0]);
  });

  it('uses the script when the clock refuses', async () => {
    const scripts: string[] = [];
    await freezeTimeBeforeLoad(
      {
        clock: { setFixedTime: async () => Promise.reject(new Error('no')) },
        addInitScript: async (s: string) => void scripts.push(s),
      },
      5000,
    );
    expect(scripts).toHaveLength(1);
  });
});

// R-976
it('hides what is in an ignored element, also with a visibility of its own', async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 100, height: 100 } });
  await page.setContent(`<style>body{margin:0}div{height:20px;background:red}.on{visibility:visible!important;transition:all 9s}</style>
    <section><div class="on"></div><div style="visibility:visible"></div><div id="host"></div></section>`);
  await page.evaluate(() => { document.querySelector('#host')!.attachShadow({ mode: 'open' }).innerHTML = '<p style="visibility:visible;margin:0;height:20px;background:blue"></p>'; });
  await hideIgnored(page, [{ selector: 'section' }]);
  const { data } = PNG.sync.read(await page.screenshot());
  await browser.close();
  expect(data.every((value) => value === 255)).toBe(true);
}, 60_000);
