/** R-1298: parts that fade in when a visitor scrolls to them were blank in the picture, and so was every change in them. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { PNG } from 'pngjs';
import { describeHidden, hideShownParts, showHiddenParts } from '../../src/render/hidden-parts.js';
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

it('are in the picture also when they hide again off the screen', async () => {
  const { colorAt, warnings } = await capture(sections(3) + watch("e.target.classList.toggle('in', e.isIntersecting)"));
  for (const y of [1050, 1750, 2450]) expect(colorAt(y), String(y)).toEqual([0, 128, 128]);
  expect(warnings).toEqual([]);
}, 60_000);

// R-1313, R-1314, R-1316
it.each([
  ['inside another one', '<section class="reveal"><div class="reveal card"></div></section>', ''],
  ['grown from nothing', '<section><div class="card" style="opacity:0;transform:scale(0)"></div></section>', ''],
  ['moved with a property of its own', '<section><div class="card" style="opacity:0;scale:0;translate:0 40px"></div></section>', ''],
  ['hidden by WOW.js', '<section><div class="wow card" style="visibility:hidden"></div></section>', ''],
  ['in a web component', '<x-a></x-a>', "<script>const r = document.querySelector('x-a').attachShadow({ mode: 'open' }); r.innerHTML = '<section style=\"height:700px\"><div style=\"height:700px;background:#ff0000;opacity:0\"></div></section>'</script>"],
])('are in the picture %s', async (_name, part, script) => {
  const { colorAt, warnings } = await capture(`<style>.card{height:700px;background:#ff0000}</style><section></section>${part}${script}`);
  expect(colorAt(1050)).toEqual([255, 0, 0]);
  expect(warnings).toEqual([]);
}, 60_000);

// R-1307, R-1308, R-1312
it('leaves the page alone: no scroll, no new styles, and as before in the end', async () => {
  const page = await open(sections(2) + ONCE);
  const look = () => page.evaluate(() => [document.documentElement.outerHTML, ...[...document.querySelectorAll('.reveal')].map((el) => getComputedStyle(el).opacity)].join('|') + ` ${scrollY} ${scrolls}`);
  const before = await look();
  expect(await showHiddenParts(page)).toEqual([]);
  expect(await page.evaluate(() => [...document.querySelectorAll('.reveal')].map((el) => getComputedStyle(el).opacity))).toEqual(['1', '1']);
  await hideShownParts(page);
  expect(await look()).toBe(before);
  await page.close();
}, 60_000);

it('does not show what lies over something else, or shows under the pointer or with the focus', async () => {
  const style = `<style>.row{height:40px;background:#fff} .row > *{opacity:0;height:28px;width:60px;display:inline-block} .row:hover b{opacity:1}
    @media (hover:hover){.row{&:hover i{opacity:1}}} .u{&:is(:where(.row):hover *){opacity:100%}} .row:focus-within s{opacity:1} @layer a{.row s:active{opacity:1}}
    .stack{display:grid;height:300px} .stack > *{grid-area:1/1;height:300px;opacity:0} .stack > .on{opacity:1}</style>`;
  const page = await open(`${style}<section></section><div class="row"><b></b><i></i><span class="u"></span><s></s></div>
    <div class="stack"><p class="on"></p><p></p><p></p></div>
    <section style="position:relative"><div style="position:absolute;inset:0;opacity:0">menu</div><input style="opacity:0;width:50px;height:50px"></section>`);
  expect(await showHiddenParts(page)).toEqual([]);
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
  await page.close();
}, 60_000);

it('names a part that the page insists to hide', async () => {
  const { warnings } = await capture('<section></section><section class="late one" style="opacity:0!important"></section>');
  expect(warnings).toEqual(['/ @ 300px: section.late.one is see-through until a visitor scrolls there, so it is not checked. A style of the page with !important does that. Leave it out while you test']);
  expect(describeHidden(['a', 'b', 'c'])).toMatch(/^a, b and 1 more are see-through until a visitor scrolls there, so they are not checked/);
}, 60_000);
