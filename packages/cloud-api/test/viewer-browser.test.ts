// The page of one change in a real browser, with pictures of different sizes: where each picture, the seam and the regions
// are in every way to compare. DASHBOARD_SHOTS=<folder> also saves a picture of each.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { PNG } from 'pngjs';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { renderDiffViewer, renderScreenshotComparison } from '../src/dashboard/render.js';
import type { ScreenshotRecord } from '../src/db/store.js';
import { app } from '../src/index.js';
import { makeRun, result } from './helpers/d1-app.js';

vi.setConfig({ testTimeout: 30_000 });
const shots = process.env.DASHBOARD_SHOTS;

type Size = [width: number, height: number];
const BASELINE: Size = [400, 600];
const SIZES: Record<string, Size> = { shorter: [400, 250], taller: [400, 1500], narrower: [300, 600], wider: [600, 600], 'wider-and-shorter': [600, 250], same: [400, 600] };
const COLORS = { baseline: [40, 90, 200], current: [30, 140, 90], diff: [255, 120, 110] };
type Kind = keyof typeof COLORS;
const sizeOf = (name: string, kind: Kind): Size => {
  const current = SIZES[name]!;
  if (kind === 'baseline') return BASELINE;
  return kind === 'current' ? current : [Math.max(BASELINE[0], current[0]), Math.max(BASELINE[1], current[1])];
};
function picture(name: string, kind: Kind): Buffer {
  const [width, height] = sizeOf(name, kind);
  const png = new PNG({ width, height });
  for (let i = 0; i < width * height; i++) png.data.set([...COLORS[kind], 255], i * 4);
  return PNG.sync.write(png);
}

const MASK = { id: 'm', userId: 'ann', route: '/', viewport: 390, x: 100, y: 100, width: 80, height: 40, createdAt: 'now' };
const TALL_LIST = Array.from({ length: 2 }, (_, i) => result(`/${i}`, 'regression'));
/** `/viewer/taller` has all three pictures, and `/viewer/taller/baseline,current` only these. */
function html(path: string): string | undefined {
  const [, page, name = '', kinds = 'baseline,current,diff'] = path.split('/');
  const shot = (type: Kind, route = '/'): ScreenshotRecord => ({ id: `${name || 'same'}.${type}`, runId: 'r', route, viewport: 390, browser: 'chromium', type, r2Key: type, createdAt: 'now' });
  if (page === 'run') return renderScreenshotComparison('r', TALL_LIST.flatMap(({ route }) => (['baseline', 'current', 'diff'] as const).map((type) => ({ ...shot(type, route), id: `same.${type}`, viewport: 1440 }))), { run: makeRun('r', { status: 'completed', results: TALL_LIST }), sessioned: true });
  if (page !== 'viewer') return undefined;
  const has = (type: Kind) => (kinds.split(',').includes(type) ? shot(type) : undefined);
  return renderDiffViewer({ runId: 'r', about: shot('current'), baseline: has('baseline'), current: has('current'), diff: has('diff'), masks: [MASK] });
}

const server = createServer(async (request, response) => {
  const image = /screenshots\/r\/([a-z-]+)\.(baseline|current|diff)\/raw$/.exec(request.url!);
  if (image) return response.setHeader('Content-Type', 'image/png').end(picture(image[1]!, image[2] as Kind));
  const page = html(request.url!);
  if (page) return response.setHeader('Content-Type', 'text/html').end(page);
  const answer = await app.request(`http://localhost${request.url}`);
  response.writeHead(answer.status, Object.fromEntries(answer.headers)).end(Buffer.from(await answer.arrayBuffer()));
});
let origin = '';
let browser: Browser;
let largeText: Browser;
beforeAll(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  origin = `http://localhost:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch();
  largeText = await chromium.launch({ args: ['--blink-settings=defaultFontSize=32,defaultFixedFontSize=26'] });
});
afterAll(async () => {
  await browser?.close();
  await largeText?.close();
  server.close();
});

async function open(path: string, { width = 1280, height = width < 600 ? 844 : 900, scheme = 'light', large = false, touch = false, go = true }: { width?: number; height?: number; scheme?: 'light' | 'dark'; large?: boolean; touch?: boolean; go?: boolean } = {}): Promise<Page> {
  const context = await (large ? largeText : browser).newContext({ viewport: { width, height }, colorScheme: scheme, hasTouch: touch });
  const page = await context.newPage();
  if (go) await page.goto(origin + path, { waitUntil: 'load' });
  return page;
}
const boxOf = (page: Page, selector: string) => page.locator(selector).first().evaluate((el) => {
  const { x, y, width, height } = el.getBoundingClientRect();
  return { x, y: y + scrollY, width, height };
});
const near = (n: number) => expect.closeTo(n, 0);
const setSlider = (page: Page, value: number) => page.locator('#stage-slider').evaluate((el, v) => {
  (el as HTMLInputElement).value = String(v);
  el.dispatchEvent(new Event('input'));
}, value);

const cases = Object.keys(SIZES).flatMap((name) => [390, 1280].map((width) => ({ name, width })));

// R-810, R-811
it.each(cases)('shows a $name picture at the scale and place of the others, at $width px', async ({ name, width }) => {
  const page = await open(`/viewer/${name}`, { width });
  const [wide, high] = sizeOf(name, 'diff');
  const room = width - 2 * (width < 760 ? 16 : 24);
  const scale = Math.min(1, room / wide);
  for (const mode of ['Overlay', 'Heatmap', 'Swipe']) {
    await page.getByText(mode, { exact: true }).click();
    const stage = await boxOf(page, '#stage-inner');
    expect(stage, mode).toMatchObject({ width: near(wide * scale), height: near(high * scale) });
    for (const [selector, kind] of [['#swipe-base-img', 'baseline'], ['#base-img', 'current'], ['#diff-overlay img', 'diff']] as const) {
      const [w, h] = sizeOf(name, kind);
      expect(await boxOf(page, selector), `${mode} ${kind}`).toEqual({ x: near(stage.x), y: near(stage.y), width: near(w * scale), height: near(h * scale) });
    }
    expect(await boxOf(page, '.mask')).toEqual({ x: near(stage.x + 100 * scale), y: near(stage.y + 100 * scale), width: near(80 * scale), height: near(40 * scale) });
    expect((await boxOf(page, '.shots')).y, mode).toBeGreaterThanOrEqual(stage.y + stage.height);
    if (mode === 'Swipe') {
      for (const at of [20, 50, 85]) {
        await setSlider(page, at);
        const line = await boxOf(page, '#seam .seam');
        expect(line.x + line.width / 2 - stage.x).toBeCloseTo((stage.width * at) / 100, 0);
        // What is really there on both sides of the seam, near the top and in the last row of the shorter one.
        const png = PNG.sync.read(await page.locator('#stage-inner').screenshot());
        const color = (x: number, y: number) => [...png.data.subarray((Math.round(y) * png.width + Math.round(x)) * 4).subarray(0, 3)];
        const [seam, y] = [(stage.width * at) / 100, Math.min(...[BASELINE[1], SIZES[name]![1]].map((h) => h * scale)) - 6];
        const expected = (x: number, kind: Kind) => (x < sizeOf(name, kind)[0] * scale ? COLORS[kind] : [255, 255, 255]);
        if (y > 70 && y < 400) {
          expect(color(seam - 28, y), `left of ${at}%`).toEqual(expected(seam - 28, 'baseline'));
          expect(color(seam + 28, y), `right of ${at}%`).toEqual(expected(seam + 28, 'current'));
        }
      }
      await setSlider(page, 50);
    }
    if (shots) await page.screenshot({ path: join(shots, `size-${name}-${width}-${mode.toLowerCase()}.png`), fullPage: true });
  }
  // R-842: paper, which is as wide as the window here, has them side by side, on one sheet and at one scale.
  await page.emulateMedia({ media: 'print' });
  await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('.shots img')].every((img) => img.naturalWidth > 0));
  expect(await page.locator('.viewer-stage').isVisible()).toBe(false);
  const printed = await page.locator('.shots img').evaluateAll((all) => all.map((img) => { const { x, y, width: w, height: h } = img.getBoundingClientRect(); return { x, y: y + scrollY, width: w, height: h }; }));
  expect(printed).toHaveLength(3);
  const paper = printed[2]!.width / wide;
  // As large as a third of the width, a sheet and the picture itself allow.
  const column = (await boxOf(page, '.shots figure')).width;
  expect(paper).toBeCloseTo(Math.min(1, column / wide, (200 * 96) / 25.4 / high), 2);
  (['baseline', 'current', 'diff'] as const).forEach((kind, i) => {
    const [w, h] = sizeOf(name, kind);
    expect(printed[i], `print ${kind}`).toMatchObject({ y: near(printed[0]!.y), width: near(w * paper), height: near(h * paper) });
    expect(printed[i]!.x + printed[i]!.width).toBeLessThanOrEqual(printed[i + 1]?.x ?? width);
  });
  if (shots) await page.screenshot({ path: join(shots, `size-${name}-${width}-print.png`), fullPage: true });
  await page.context().close();
});

it.each([390, 1280])('draws a region where it is on the screenshot, at %i px', async (width) => {
  const page = await open('/viewer/wider-and-shorter', { width });
  await page.locator('#paint').click();
  await page.locator('#stage-inner').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  const stage = (await page.locator('#stage-inner').boundingBox())!;
  const scale = stage.width / 600;
  await page.mouse.move(stage.x + 200 * scale, stage.y + 60 * scale);
  await page.mouse.down();
  await page.mouse.move(stage.x + 500 * scale, stage.y + 160 * scale);
  await page.mouse.up();
  const values = await Promise.all(['x', 'y', 'width', 'height'].map(async (name) => Number(await page.locator(`#region-${name}`).inputValue())));
  for (const [i, value] of [200, 60, 300, 100].entries()) expect(Math.abs(values[i]! - value)).toBeLessThanOrEqual(2);
  const draft = (await page.locator('.mask.draft').boundingBox())!;
  expect([draft.x - stage.x, draft.y - stage.y, draft.width, draft.height].map((n) => Math.round(n / scale / 5) * 5)).toEqual([200, 60, 300, 100]);
  await page.context().close();
});

// R-813
it.each([[390, 844, false], [1280, 900, false], [390, 844, true], [320, 568, false], [640, 400, false]])('has the handle of the seam above the question, at %i by %i px, large text: %s', async (width, height, large) => {
  const page = await open('/viewer/taller/baseline,current', { width, height, large });
  await page.locator('#stage-inner').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  const handle = (await page.locator('.seam svg').boundingBox())!;
  const dock = (await page.locator('.dock').boundingBox())!;
  if (shots) await page.screenshot({ path: join(shots, `handle-${width}-${height}${large ? '-large-text' : ''}.png`) });
  expect(handle.y + handle.height).toBeLessThanOrEqual(Math.min(dock.y, height));
  expect(handle.y).toBeGreaterThan(0);
  await page.context().close();
});

// R-814
it('moves the seam with a finger that goes sideways, and scrolls with one that goes down', async () => {
  const page = await open('/viewer/taller/baseline,current', { width: 390, touch: true });
  const touch = await page.context().newCDPSession(page);
  const stage = (await page.locator('#stage-inner').boundingBox())!;
  const swipe = async (dx: number, dy: number) => {
    const [x, y] = [stage.x + 60, 600];
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let i = 1; i <= 10; i++) await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + (dx * i) / 10, y: y + (dy * i) / 10 }] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const at = () => page.locator('#stage-slider').inputValue();
  await swipe(8, -250);
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(100);
  expect(await at()).toBe('50');
  await page.evaluate(() => scrollTo(0, 0));
  await swipe(200, 6);
  expect(Number(await at())).toBeCloseTo((260 / stage.width) * 100, -1);
  await page.context().close();
});

// R-815
it.each([[390, 844], [1280, 900], [320, 568]])('has every button in its place before the pictures arrive, at %i by %i px', async (width, height) => {
  for (const name of ['shorter', 'taller']) {
    const page = await open('', { width, height, go: false });
    let arrive = () => {};
    const arrived = new Promise<void>((done) => (arrive = done));
    await page.route('**/raw', async (route) => (await arrived, route.continue()));
    await page.goto(`${origin}/viewer/${name}`, { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => document.fonts.ready);
    const boxes = () => page.locator('.viewer :is(button, .seg label, .slide input, .switch)').evaluateAll((all) => all.filter((el) => el.checkVisibility()).map((el) => { const { x, y } = el.getBoundingClientRect(); return [el.id || el.textContent, Math.round(x), Math.round(y)]; }));
    const before = await boxes();
    expect(await page.locator('#stage-note').innerText()).toBe('Loading');
    // R-1284: near the top of the empty box, because its middle can lie under the question bar.
    const gap = await page.locator('#stage-note').evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getBoundingClientRect().top - el.getBoundingClientRect().top;
    });
    expect(gap).toBeLessThan(80);
    if (shots) await page.screenshot({ path: join(shots, `loading-${width}.png`) });
    arrive();
    await expect.poll(() => page.locator('#stage-note').textContent()).toBe('');
    expect(await page.locator('#stage-inner').isVisible()).toBe(true);
    expect(await boxes()).toEqual(before);
    await page.context().close();
  }
});

// R-878
it('says it in short when no picture loads', async () => {
  const page = await open('', { width: 390, go: false });
  await page.route(/\/raw$/, (route) => route.fulfill({ status: 404 }));
  await page.goto(`${origin}/viewer/taller`);
  await expect.poll(() => page.locator('#stage-note').textContent()).toBe('The pictures could not be loaded. Reload the page to try again.');
  await page.context().close();
});

it.each([['baseline', 'The baseline picture could not be loaded.'], ['diff', 'The difference picture could not be loaded.'], ['(baseline|current)', 'The baseline and current pictures could not be loaded.']])('says which picture did not load: %s', async (kind, said) => {
  const page = await open('', { width: 390, go: false });
  await page.route(new RegExp(`${kind}/raw$`), (route) => route.fulfill({ status: 404 }));
  await page.goto(`${origin}/viewer/taller`);
  await expect.poll(() => page.locator('#stage-note').textContent()).toBe(`${said} Reload the page to try again.`);
  expect(await page.locator('.shots').getByText('Not loaded').count()).toBe(kind.includes('|') ? 2 : 1);
  // The others are shown at their size.
  expect(await page.locator('#stage-inner').evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThan(500);
  if (shots) await page.screenshot({ path: join(shots, `not-loaded-${kind.replace(/\W/g, '')}.png`), fullPage: true });
  await page.context().close();
});

// R-809
it('answers with the letters while a view, the slider or a box has the focus, and not while somebody writes a number', async () => {
  const page = await open('/viewer/same');
  const sent: string[] = [];
  await page.route('**/{accept,reject}', (route) => (sent.push(route.request().url().split('/').pop()!), route.fulfill({ status: 500, json: { error: 'no' } })));
  const isOpen = () => page.locator('#region-form').isVisible();
  for (const focus of [() => page.getByText('Heatmap').click(), () => page.locator('#stage-slider').focus(), () => page.locator('#keys-on').focus()]) {
    await focus();
    await page.keyboard.press('i');
    expect(await isOpen()).toBe(true);
    // In a field for a number, letters do nothing.
    for (const key of ['a', 'r', 'i']) await page.keyboard.press(key);
    expect([sent.length, await isOpen()]).toEqual([0, true]);
    await page.keyboard.press('Escape');
    await focus();
    for (const [key, answer] of [['r', 'reject'], ['a', 'accept']] as const) {
      await page.keyboard.press(key);
      await expect.poll(() => sent.splice(0)).toEqual([answer]);
      await page.getByText('Not saved: no').waitFor();
    }
  }
  // The arrows still move the slider and the choice of a view.
  await page.locator('#stage-slider').focus();
  await page.keyboard.press('ArrowRight');
  expect(await page.locator('#stage-slider').inputValue()).toBe('51');
  await page.context().close();
});

// R-817
it.each([390, 1280])('leaves room between the sentence above the changes and the first one, at %i px', async (width) => {
  const page = await open('/run', { width });
  const gap = await page.locator('main > p + .group').evaluate((group) => group.getBoundingClientRect().top - group.previousElementSibling!.getBoundingClientRect().bottom);
  expect(gap).toBeGreaterThanOrEqual(16);
  await page.context().close();
});

// R-818
it.each(['light', 'dark'] as const)('changes every solid button under the pointer and when it is pressed, and its text can be read, %s', async (scheme) => {
  const page = await open('/viewer/same', { scheme });
  await page.evaluate(() => {
    document.querySelector('main')!.innerHTML = '<button class="primary">Save</button> <button class="danger solid">Delete</button> <button class="danger">Delete</button> <details class="add"><summary>Add</summary>x</details><details class="add" open><summary>Add</summary>x</details>';
  });
  const look = async (selector: string) => {
    await page.waitForTimeout(250);
    return page.locator(selector).evaluate((el) => {
      const canvas = document.createElement('canvas').getContext('2d')!;
      const rgb = (color: string) => { canvas.clearRect(0, 0, 1, 1); canvas.fillStyle = getComputedStyle(document.body).backgroundColor; canvas.fillRect(0, 0, 1, 1); canvas.fillStyle = color; canvas.fillRect(0, 0, 1, 1); return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3); };
      const light = (color: string) => { const [r, g, b] = rgb(color).map((c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4)); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!; };
      const { color, backgroundColor } = getComputedStyle(el);
      const [a, b] = [light(color), light(backgroundColor)].sort((x, y) => y - x);
      return { ground: rgb(backgroundColor).join(), contrast: (a! + 0.05) / (b! + 0.05) };
    });
  };
  for (const selector of ['.primary', '.danger.solid', '.danger:not(.solid)', '.add:not([open]) > summary', '.add[open] > summary']) {
    await page.mouse.move(1200, 850);
    const looks = [await look(selector)];
    const box = (await page.locator(selector).boundingBox())!;
    await page.mouse.move(box.x + 5, box.y + 5);
    looks.push(await look(selector));
    await page.mouse.down();
    looks.push(await look(selector));
    await page.mouse.move(1200, 850);
    await page.mouse.up();
    expect(new Set(looks.map(({ ground }) => ground)).size, selector).toBe(3);
    for (const { contrast } of looks) expect(contrast, selector).toBeGreaterThanOrEqual(4.5);
  }
  await page.context().close();
});

// R-819
it('prints the seam and its labels in their colors', async () => {
  const page = await open('/viewer/same/baseline,current');
  await page.emulateMedia({ media: 'print' });
  for (const selector of ['.seam', '.seam span', '.seam svg']) expect(await page.locator(selector).first().evaluate((el) => getComputedStyle(el).printColorAdjust)).toBe('exact');
  await page.context().close();
});
