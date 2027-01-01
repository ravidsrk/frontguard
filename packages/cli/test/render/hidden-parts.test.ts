/** R-1298: parts that fade in when a visitor scrolls to them were blank in the picture, and so was every change in them. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { PNG } from 'pngjs';
import { hideShownParts, showHiddenParts } from '../../src/render/hidden-parts.js';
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
  await showHiddenParts(page);
  expect(await page.evaluate(() => [...document.querySelectorAll('.reveal')].map((el) => getComputedStyle(el).opacity))).toEqual(['1', '1']);
  await hideShownParts(page);
  expect(await look()).toBe(before);
  await page.close();
}, 60_000);

// R-1324 to R-1332
const RED = '<style>.card{height:200px;background:#ff0000}</style>';
it.each([
  ['a card with a hover style', '<style>.card:hover,a:hover,.card:focus{opacity:.8} a.card{display:block} .card:hover{opacity:1}</style>', '<a class="reveal card" href="#">Open</a>'],
  ['content over a layer', '', '<div style="position:relative"><div style="position:absolute;inset:0;background:#00f"></div><div class="reveal card" style="position:relative">Text</div></div>'],
  ['content over a picture', '', `<div style="position:relative"><img style="position:absolute;width:300px;height:200px" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E"><div class="reveal card" style="position:relative">Text</div></div>`],
  ['a card with a position of its own', '', '<div style="position:relative;height:200px"><div class="reveal card" style="position:absolute;inset:0;transform:none">Text</div></div>'],
  // R-1342 to R-1345
  ['a part with autoAlpha of GSAP', '', '<div class="card" style="opacity:0;visibility:hidden;transform:translate(0,50px)">Text</div>'],
  ['a part in such a part', '', '<div style="opacity:0;visibility:hidden"><div class="card" style="opacity:0;visibility:hidden">Text</div></div>'],
  ['a part of Elementor', '<style>.elementor-invisible{visibility:hidden}</style>', '<div class="elementor-invisible card">Text</div>'],
  ['a flip of AOS', '<style>[data-aos^=flip]{backface-visibility:hidden;transform:perspective(2500px) rotateY(-100deg)}</style>', '<div data-aos="flip-left" class="card">Text</div>'],
  ['a wipe', '', '<div class="card" style="clip-path:inset(0 100% 0 0)">Text</div>'],
  ['a part that a style hides with !important', '<style>.card{opacity:0!important}</style>', '<div class="reveal card">Text</div>'],
])('shows %s', async (_name, style, part) => {
  const { colorAt, warnings } = await capture(`${RED}${style}<section></section>${part}<section></section>`);
  expect(colorAt(850)).toEqual([255, 0, 0]);
  expect(warnings).toEqual([]);
}, 60_000);

it('shows parts in a frame, and single letters', async () => {
  const frame = `<body style="margin:0"><div style="height:200px;background:#ff0000;opacity:0">Text</div>`;
  const { colorAt } = await capture(`<section></section><iframe srcdoc='${frame}' style="border:0;display:block;width:300px;height:200px"></iframe><p style="margin:0;height:200px">${'<i style="display:inline-block;opacity:0;width:8px;height:100px;background:#ff0000"></i>'.repeat(20)}</p>`);
  expect(colorAt(850)).toEqual([255, 0, 0]);
  expect(colorAt(950)).toEqual([255, 0, 0]);
}, 60_000);

const text = (count: number) => '<p style="margin:0;height:40px">Some words in a row</p>'.repeat(count);
it.each([
  ['a menu in the header that reaches past the first screen', '', `<div style="position:absolute;top:60px;pointer-events:none"><div class="no" style="opacity:0;height:900px;width:300px;background:#ff0">Menu</div></div>${text(40)}`],
  ['such a menu over an empty part of the page', '', `<div style="position:absolute;top:60px"><div class="no" style="opacity:0;height:760px;width:300px">Menu</div></div><section></section>${text(9)}`],
  ['a closed dialog', '', `<div style="position:fixed;inset:0;visibility:hidden"><div class="no" style="opacity:0;height:300px;margin-top:500px">Delete?</div></div>${text(40)}`],
  ['a label of Material UI', '', `<section></section><div style="position:relative;height:56px"><label style="position:absolute;top:-9px;left:14px;line-height:23px">Name</label><fieldset style="position:absolute;inset:-5px 0 0;margin:0"><legend style="visibility:hidden;height:11px;padding:0"><span class="no" style="opacity:0;visibility:visible;display:inline-block">Name</span></legend></fieldset></div>`],
  ['a longer quote in the same cell', '<style>.stack{display:grid;align-items:start}.stack>*{grid-area:1/1;margin:0}</style>', `<section></section><div class="stack"><p>Short</p><p class="no" style="opacity:0">${'Much longer than the other one. '.repeat(9)}</p></div>`],
  ['another slide with a picture', "<style>.stack{display:grid}.stack>*{grid-area:1/1;height:200px;background:url('data:image/svg+xml,%3Csvg/%3E')}</style>", '<section></section><div class="stack"><div></div><div class="no" style="opacity:0"></div></div>'],
  ['the tick of a checkbox', '<style>.chk{opacity:0} .peer:checked ~ .chk{opacity:1}</style>', '<section></section><div><div class="peer">Box</div><i class="chk no">on</i></div>'],
  ['the tick of a checkbox of Tailwind', '<style>.grid{display:grid} svg{opacity:0;width:20px;height:20px} .group:has(:checked) svg{opacity:1}</style>', '<section></section><div class="group grid"><input type="checkbox"><svg class="no"></svg></div>'],
  ['the tick of an option', '', '<section></section><ul><li role="option" aria-selected="false">Small <b class="no" style="opacity:0;display:inline-block">on</b></li></ul>'],
  ['the closed part of an accordion', '<style>.body{opacity:0} [aria-expanded=true] + .body{opacity:1}</style>', '<section></section><div aria-expanded="false">Question</div><div class="body no">Answer</div>'],
  ['a tip over the text', '', `<section></section><div style="position:relative">${text(3)}<div class="no" style="opacity:0;position:absolute;inset:0;background:#000">Tip</div></div>`],
])('does not show %s', async (_name, style, part) => {
  const page = await open(style + part);
  // As after an action further down.
  for (const top of [0, 600]) {
    await page.evaluate((y) => scrollTo({ top: y, behavior: 'instant' }), top);
    await showHiddenParts(page);
    expect(await page.locator('.no').evaluate((el) => getComputedStyle(el).opacity), String(top)).toBe('0');
  }
  await page.close();
}, 60_000);

it('does not show what comes up under the pointer or with the focus', async () => {
  const style = `<style>.row{height:40px;background:#fff} .row > *{opacity:0;height:28px;width:60px;display:inline-block} .row:hover b{opacity:1}
    @media (hover:hover){.row{&:hover i{opacity:1}}} .u{&:is(:where(.row):hover *){opacity:100%}} .row:focus-within s{opacity:1} @layer a{.row:active em{opacity:1}}</style>`;
  const page = await open(`${style}<section></section><div class="row"><b>a</b><i>a</i><span class="u">a</span><s>a</s><em>a</em></div><input style="opacity:0;width:50px;height:50px">`);
  await showHiddenParts(page);
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
  await page.close();
}, 60_000);

it('knows that also from a stylesheet of another site, and from one that is imported', async () => {
  const css = createServer((req, res) => {
    res.setHeader('content-type', 'text/css');
    res.end(req.url === '/a.css' ? "@import '/b.css';" : '.row:hover b{opacity:1}');
  });
  await new Promise<void>((done) => css.listen(0, '127.0.0.1', done));
  const page = await open('<section></section>');
  await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  for (const url of [`http://127.0.0.1:${(css.address() as AddressInfo).port}/b.css`, `http://127.0.0.1:${(css.address() as AddressInfo).port}/a.css`]) {
    await page.setContent(`<link rel="stylesheet" href="${url}"><section style="height:900px"></section><div class="row"><b style="opacity:0;display:block">Delete</b></div>`);
    await showHiddenParts(page);
    expect(await page.evaluate(() => document.getAnimations().length), url).toBe(0);
  }
  await page.close();
  css.close();
}, 60_000);

it('is quick also with thousands of parts', async () => {
  const page = await open(`<section></section>${'<div style="opacity:0;height:30px">Text</div>'.repeat(4_000)}`);
  const began = Date.now();
  await showHiddenParts(page);
  expect(Date.now() - began).toBeLessThan(5_000);
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(4_000);
  await page.close();
}, 60_000);
