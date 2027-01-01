/** `redactSensitive` in Chromium: nothing of a secret is in a picture or a text, also when the page changes meanwhile. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { PNG } from 'pngjs';
import { coverPage, resolveRedactSelectors, scrubPage, uncoverPage } from '../../src/render/redaction.js';
import { extractDomElementBoxes } from '../../src/render/dom-elements.js';
import { addCss } from '../../src/render/page-scripts.js';

const SECRET = 'Jane54321';
const SVG = `<svg xmlns='http://www.w3.org/2000/svg' width='200' height='40'><text y='30' font-size='28'>${SECRET}</text></svg>`;
const PICTURE = `data:image/svg+xml,${encodeURIComponent(SVG)}`;
const selectors = resolveRedactSelectors(true);
const WAYS = [['the CLI', {}], ['the Playwright plugin', { hideMedia: true, emptyFields: true }]] as const;

describe.each(WAYS)('for %s', (_name, options) => {
  let browser: Browser;
  let page: Page;
  let other: Server;
  let frame = '';

  beforeAll(async () => {
    browser = await chromium.launch();
    // Another origin, whose page sets no background.
    other = createServer((_request, response) => response.setHeader('content-type', 'text/html').end(`<p style="font-size:40px">${SECRET}</p>`));
    await new Promise<void>((done) => other.listen(0, '127.0.0.1', done));
    frame = `http://127.0.0.1:${(other.address() as AddressInfo).port}/`;
  }, 30_000);
  beforeEach(async () => {
    page = await browser.newPage({ viewport: { width: 500, height: 300 } });
  });
  afterEach(() => page.close());
  afterAll(async () => {
    await browser.close();
    other.close();
  });

  /** The shapes in a picture, without which there is nothing to read: how many pixels differ from the one to their left. */
  const edges = async (): Promise<number> => {
    const { width, height, data } = PNG.sync.read(await page.locator('#x').screenshot());
    let count = 0;
    for (let y = 4; y < height - 4; y++) {
      for (let x = 5; x < width - 4; x++) {
        const at = (y * width + x) * 4;
        if (Math.abs(data[at]! - data[at - 4]!) > 60 || Math.abs(data[at + 1]! - data[at - 3]!) > 60) count += 1;
      }
    }
    return count;
  };
  const box = (inner: string, more = ''): string => `<style>body{margin:0} #x{width:300px;height:80px;overflow:hidden}</style><div id="x">${inner}</div>${more}`;

  it.each([
    ['text', `<p data-sensitive>${SECRET}</p>`],
    ['text with a color that the page insists on', `<style>#x #y b{color:red!important;-webkit-text-stroke:1px blue}</style><p id="y" data-sensitive><b>${SECRET}</b></p>`],
    ['text that cuts out a background', `<p data-sensitive style="background:red;-webkit-background-clip:text;background-clip:text;color:transparent;font-size:30px">${SECRET}</p>`],
    ['text before an element', `<style>#y::before{content:"${SECRET}";color:red;-webkit-text-fill-color:red;font-size:30px}</style><p id="y" data-sensitive></p>`],
    // R-1041
    ...['all 3s', 'all .3s', 'all 1s 2s', 'color 3s'].map((how) => [`a placeholder that a layer of the page lets fade: ${how}`, `<style>input{border:0}@layer a{input::placeholder{color:#000;font-size:30px;transition:${how}!important}}</style><input data-sensitive placeholder="${SECRET}">`]),
    ['a signature', `<img data-sensitive src="${PICTURE}">`],
    ['a picture in a container', `<div data-sensitive><img src="${PICTURE}"></div>`],
    ['a background', `<div data-sensitive style="height:60px;background:url(&quot;${PICTURE}&quot;)"></div>`],
    ['text in a drawing', `<svg width="200" height="40"><text data-sensitive y="30" font-size="28" fill="red">${SECRET}</text></svg>`],
    ['a drawing with a picture', `<svg data-sensitive width="200" height="40"><image href="${PICTURE}" width="200" height="40"/></svg>`],
    ['a frame of another origin', '<iframe data-sensitive width="280" height="70" style="border:0" src="FRAME"></iframe>'],
    ['a shadow root', `<div data-sensitive><template shadowrootmode="open"><b style="font-size:30px;color:red">${SECRET}</b></template></div>`],
  ])('hides %s in a picture', async (_what, html) => {
    await page.setContent(box(html.replace('FRAME', frame)), { waitUntil: 'load' });
    expect(await edges()).toBeGreaterThan(40);
    await coverPage(page, selectors, options);
    // A black box may have two sides in the picture, and no more.
    expect(await edges()).toBeLessThanOrEqual(2 * 72);
    const rows = PNG.sync.read(await page.locator('#x').screenshot());
    const lines = new Set(Array.from({ length: 24 }, (_, i) => rows.data.subarray((8 + i) * rows.width * 4, (9 + i) * rows.width * 4).toString('hex')));
    // Each row is the same, so there are no letters.
    expect(lines.size).toBeLessThanOrEqual(2);
  });

  it.each([
    ['its content', "x.innerHTML = '<p data-sensitive>' + secret + '</p>'"],
    ['a new shadow root', "x.innerHTML = ''; const host = document.createElement('div'); host.attachShadow({ mode: 'open' }).innerHTML = '<p data-sensitive>' + secret + '</p>'; x.append(host)"],
    ['only the class', "x.innerHTML = '<p class=\"later\">' + secret + '</p>'; x.firstChild.dataset.sensitive = ''"],
  ])('hides it when the page replaces %s all the time', async (_what, script) => {
    await page.setContent(box(`<p data-sensitive>${SECRET}</p>`, `<script>const x = document.getElementById('x'), secret = '${SECRET}'; setInterval(() => { ${script} }, 5)</script>`));
    await coverPage(page, selectors, options);
    for (let i = 0; i < 5; i++) {
      await page.waitForTimeout(20);
      expect(await edges()).toBe(0);
    }
    await scrubPage(page, selectors, options);
    for (let i = 0; i < 20; i++) expect(await page.locator('#x').ariaSnapshot()).not.toContain(SECRET);
  });

  const FORM = `<div data-sensitive id="x"><label>${SECRET} <input id="i" value="${SECRET}" placeholder="${SECRET}"></label><textarea>${SECRET}</textarea>
<img alt="${SECRET}" src="data:,"><button aria-label="${SECRET}" title="${SECRET}" style="color: red;">Pay</button><a href="tel:${SECRET}">${SECRET}</a>
<div><template shadowrootmode="open"><b>${SECRET}</b></template></div><select><optgroup label="${SECRET}"><option>${SECRET}</option></optgroup></select></div><p>Shown</p>`;

  it('writes over all texts, values, labels and addresses, and puts them back', async () => {
    await page.setContent(FORM);
    await page.locator('#i').fill(`${SECRET}typed`);
    const read = (): Promise<unknown> => page.evaluate(() => [document.body.innerHTML, document.querySelector('input')!.value, document.querySelector('textarea')!.value, document.querySelector('[data-sensitive] div')!.shadowRoot!.innerHTML]);
    const before = await read();
    await coverPage(page, selectors, options);
    await scrubPage(page, selectors, options);
    const snapshot = await page.locator('body').ariaSnapshot();
    expect(snapshot).toContain('Shown');
    expect(snapshot).toContain('/url: "[REDACTED]"');
    expect(snapshot).not.toContain(SECRET);
    expect(JSON.stringify(await read())).not.toContain(SECRET);
    if (!('emptyFields' in options)) return; // The CLI closes its page.
    await uncoverPage(page);
    expect(await read()).toEqual(before);
    // It no longer looks for new elements.
    await page.evaluate(() => { document.body.innerHTML = '<p data-sensitive>New</p>'; });
    expect(await page.locator('body').innerHTML()).toBe('<p data-sensitive="">New</p>');
    expect(await page.evaluate(() => document.adoptedStyleSheets.length)).toBe(0);
  });
});

// R-835, R-836: a test goes on with its page.
describe('the page of a test', () => {
  let browser: Browser;
  let page: Page;
  const options = { hideMedia: true, emptyFields: true };
  beforeAll(async () => { browser = await chromium.launch(); }, 30_000);
  beforeEach(async () => { page = await browser.newPage(); });
  afterEach(() => page.close());
  afterAll(() => browser.close());

  it.each(['radio', 'checkbox', 'hidden', 'submit', 'reset', 'button', 'image', 'text', 'number', 'range', 'date', 'color', 'email', 'search'])('is as before after a field of type %s was covered', async (type) => {
    await page.setContent(`<form data-sensitive><p>Pay</p><input type="${type}" value="77"><input type="${type}"></form><input type="${type}" name="card_id" value="5">`);
    const read = (): Promise<unknown> => page.evaluate(() => [document.body.innerHTML, [...document.querySelectorAll('input')].map((el) => [el.value, el.checked])]);
    const before = await read();
    await coverPage(page, selectors, options);
    await scrubPage(page, selectors, options);
    await page.waitForTimeout(150);
    expect(await page.locator('input').count()).toBe(3);
    expect(await page.locator('input[value="77"]').count()).toBe(0);
    await uncoverPage(page);
    expect(await read()).toEqual(before);
  });

  it('gets elements back that had to be taken out', async () => {
    await page.setContent(`<h1>Shop</h1><p data-sensitive id="x">${SECRET}</p><footer>End</footer>`);
    const before = await page.locator('body').innerHTML();
    await scrubPage(page, selectors, options);
    // The page and the redaction answer each other without an end.
    await page.evaluate(() => {
      const x = document.getElementById('x')!;
      const fight = new MutationObserver(() => { if (x.isConnected) x.textContent = 'Jane54321'; });
      fight.observe(x, { childList: true, characterData: true, subtree: true });
      x.textContent = 'Jane54321';
    });
    await page.waitForFunction(() => !document.getElementById('x'));
    await uncoverPage(page);
    expect(await page.locator('body').innerHTML()).toBe(before);
  });

  it('shows its own styles again under a strict policy', async () => {
    await page.route('http://shop.test/', (route) => route.fulfill({ contentType: 'text/html', headers: { 'content-security-policy': "style-src 'self'" }, body: '<p data-sensitive>Text</p>' }));
    await page.goto('http://shop.test/');
    const read = (): Promise<unknown> => page.locator('p').evaluate((el) => [el.style.cssText, getComputedStyle(el).color, el.getAttribute('style')]);
    await page.locator('p').evaluate((el) => { el.style.cssText = 'color: green; padding: 4px;'; });
    const before = await read();
    await coverPage(page, selectors, options);
    expect(await read()).not.toEqual(before);
    await uncoverPage(page);
    expect(await read()).toEqual(before);
  });

  // R-1387
  it('measures the boxes of a page that grows to the left from where its picture begins', async () => {
    const { width } = page.viewportSize()!;
    await page.setContent(`<html dir="rtl"><body style="margin:0"><div style="width:${width + 300}px;height:20px"></div><p id="right" style="width:100px;margin:0">a</p>`);
    expect((await extractDomElementBoxes(page)).find(({ id }) => id === 'right')?.bbox.x).toBe(width + 200);
  });

  it('has boxes whose words do not give a secret away', async () => {
    await page.setContent(`<main><p>Name</p><p class="own">${SECRET}</p></main>`);
    await coverPage(page, ['.own'], {});
    const boxes = await extractDomElementBoxes(page);
    expect(boxes.find(({ tagName }) => tagName === 'main')?.textPreview).toBe('Name[REDACTED]');
    expect(JSON.stringify(boxes)).not.toContain(SECRET);
  });
});

// R-1041
it('puts a placeholder back that it had to empty', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent('<style>@layer a{input::placeholder{transition:all 3s!important}}</style><input id="a" data-sensitive placeholder="Your card">');
    const placeholder = () => page.locator('#a').getAttribute('placeholder');
    await coverPage(page, selectors);
    // Still not empty, because a page can move a label for that.
    expect((await placeholder())!.trim()).toBe('');
    expect(await page.locator('#a:placeholder-shown').count()).toBe(1);
    await uncoverPage(page);
    expect(await placeholder()).toBe('Your card');
  } finally {
    await browser.close();
  }
}, 30_000);

// R-837
it('keeps its stylesheets when the page sets its own list', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent('<p>Text</p>');
    await addCss(page, 'p{color:rgb(1, 2, 3)!important}');
    await addCss(page, 'p{margin:7px!important}');
    const sizes = await page.evaluate(() => {
      const theme = new CSSStyleSheet();
      theme.replaceSync('p{padding:5px}');
      document.adoptedStyleSheets = [theme];
      document.adoptedStyleSheets = [...document.adoptedStyleSheets];
      const { color, margin, padding } = getComputedStyle(document.querySelector('p')!);
      return [color, margin, padding, document.adoptedStyleSheets.length];
    });
    expect(sizes).toEqual(['rgb(1, 2, 3)', '7px', '5px', 3]);
  } finally {
    await browser.close();
  }
}, 30_000);

it('adds a stylesheet to a page that allows none in the page itself', async () => {
  const browser = await chromium.launch();
  const server = createServer((_request, response) => response.setHeader('content-security-policy', "default-src 'self'; require-trusted-types-for 'script'").setHeader('content-type', 'text/html').end('<p>Text</p>'));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on('console', (message) => errors.push(message.text()));
    await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
    errors.length = 0; // There is no favicon.
    await addCss(page, 'p{color:rgb(1, 2, 3)!important}');
    expect(await page.locator('p').evaluate((el) => getComputedStyle(el).color)).toBe('rgb(1, 2, 3)');
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    server.close();
  }
}, 30_000);
