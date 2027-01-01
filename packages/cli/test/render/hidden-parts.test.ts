/** R-1298: parts that fade in when a visitor scrolls to them were blank in the picture, and so was every change in them. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { PNG } from 'pngjs';
import { showHiddenParts } from '../../src/render/hidden-parts.js';
import { executeTask } from '../../src/render/playwright.js';
import type { FrontguardConfig } from '../../src/core/types.js';
import { logger } from '../../src/utils/logger.js';

let browser: Browser;
let server: Server;
let html = '';
beforeAll(async () => {
  browser = await chromium.launch();
  server = createServer((_req, res) => void res.setHeader('content-type', 'text/html').end(html));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
}, 60_000);
afterAll(async () => {
  await browser?.close();
  server?.close();
});
afterEach(() => vi.restoreAllMocks());

const STYLE = `<style>html{scroll-behavior:smooth} body{margin:0} section{height:700px;background:#008080}
  .reveal{opacity:0;transform:translateY(30px);transition:.4s .1s} .in{opacity:1;transform:none}</style>`;
const watch = (onEntry: string) =>
  `<script>const seen = new IntersectionObserver((list) => list.forEach((e) => { ${onEntry} }), { threshold: 0.2 });
  document.querySelectorAll('.reveal').forEach((el) => seen.observe(el)); let scrolls = 0; addEventListener('scroll', () => scrolls++);</script>`;
const ONCE = watch("if (e.isIntersecting) e.target.classList.add('in')");
const sections = (count: number) => '<section></section>' + '<section class="reveal"></section>'.repeat(count);

/** Takes the picture as a run does. */
async function capture(body: string, extra: Partial<FrontguardConfig> = {}) {
  html = `<!doctype html>${STYLE}${body}`;
  const warned = vi.spyOn(logger, 'warn').mockImplementation(() => {});
  const shot = await executeTask(
    { route: { path: '/', discoveredVia: 'config' }, viewport: 300, browser: 'chromium' },
    {
      version: 1, baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, viewports: [300], browsers: ['chromium'],
      threshold: 0.1, ignore: [], workers: 1, pageTimeout: 20_000, maxHeight: 0, outputDir: './report', ...extra,
    },
    new Map([['chromium', browser]]),
  );
  const png = PNG.sync.read(shot.buffer);
  const colorAt = (y: number) => [...png.data.subarray((y * png.width + 50) * 4, (y * png.width + 50) * 4 + 3)];
  return { height: png.height, colorAt, warnings: warned.mock.calls.map(([text]) => String(text)) };
}
async function open(body: string): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 300, height: 720 } });
  await page.setContent(`<!doctype html>${STYLE}${body}`);
  return page;
}

it('are in the picture, all of them and in full', async () => {
  const { height, colorAt, warnings } = await capture(sections(4) + ONCE);
  expect(height).toBe(3500);
  for (const y of [350, 1050, 1750, 2450, 3150]) expect(colorAt(y), String(y)).toEqual([0, 128, 128]);
  expect(warnings).toEqual([]);
}, 60_000);

it('are in the picture when a script fades them in', async () => {
  const fade = "if (e.isIntersecting && !e.target.began) { const el = e.target, began = el.began = performance.now(); el.style.transition = 'none'; el.style.transform = 'none'; (function step() { const t = Math.min(1, (performance.now() - began) / 600); el.style.opacity = t; if (t < 1) requestAnimationFrame(step); })(); }";
  const { colorAt } = await capture(sections(2) + watch(fade));
  for (const y of [1050, 1750]) expect(colorAt(y), String(y)).toEqual([0, 128, 128]);
}, 60_000);

it('are named when they hide again', async () => {
  const { warnings } = await capture(sections(3) + watch("e.target.classList.toggle('in', e.isIntersecting)"));
  expect(warnings).toEqual(['/ @ 300px: 3 parts of the page can only be seen while on the screen, so they are not checked']);
}, 60_000);

it('leaves the page where it was, and scrolls no page without them', async () => {
  const withParts = await open(sections(2) + ONCE);
  await withParts.evaluate(() => scrollTo({ top: 200, behavior: 'instant' }));
  expect(await showHiddenParts(withParts)).toBe(0);
  expect(await withParts.evaluate(() => [scrollY, document.querySelectorAll('.in').length])).toEqual([200, 2]);
  const overlay = '<section style="position:relative"><div style="position:absolute;inset:0;opacity:0">menu</div></section>';
  const without = await open(`<section></section>${overlay}${overlay}${ONCE}`);
  expect(await showHiddenParts(without)).toBe(0);
  expect(await without.evaluate('scrolls')).toBe(0);
  await Promise.all([withParts.close(), without.close()]);
}, 60_000);

it('does not wait for a part that never stands still', async () => {
  const page = await open(`${sections(1)}<script>setInterval(() => { document.querySelector('.reveal').style.opacity = Math.abs(Math.sin(Date.now() / 300)) }, 20)</script>`);
  await page.evaluate(() => { const el = document.querySelector<HTMLElement>('.reveal')!; el.style.transition = 'none'; });
  await page.waitForFunction(() => Number(getComputedStyle(document.querySelector('.reveal')!).opacity) < 0.01);
  const began = Date.now();
  await showHiddenParts(page);
  expect(Date.now() - began).toBeLessThan(5_000);
  await page.close();
}, 60_000);

it('goes no further than the picture', async () => {
  const page = await open(sections(4) + ONCE);
  await showHiddenParts(page, 1_500);
  expect(await page.evaluate(() => document.querySelectorAll('.in').length)).toBe(2);
  await page.close();
}, 60_000);
