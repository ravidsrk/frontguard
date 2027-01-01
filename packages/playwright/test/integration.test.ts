import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions } from '@playwright/test';
import { PNG } from 'pngjs';
import { visualTest } from '../src/visual-test.js';

/**
 * Real-browser integration tests (Part A3 gap). These launch an actual
 * headless Chromium, load static HTML, and exercise visualTest end to end.
 *
 * Local runs may explicitly set FRONTGUARD_SKIP_BROWSER_TESTS=1. CI always
 * attempts the launch so a missing or broken browser cannot produce a green run.
 */

const workDir = join(tmpdir(), `fg-integration-${process.pid}`);
const baselineDir = join(workDir, 'baselines');
const isCI = process.env.GITHUB_ACTIONS !== undefined;
const hasBrowserBinary = (() => {
  try {
    const execPath = chromium.executablePath();
    if (!fs.existsSync(execPath)) return false;
    const headlessDir = execPath.replace(/\/chromium-(\d+)\/.*$/, '/chromium_headless_shell-$1');
    return (
      fs.existsSync(join(headlessDir, 'INSTALLATION_COMPLETE')) ||
      fs.existsSync(join(headlessDir, 'chrome-linux/headless_shell')) ||
      fs.existsSync(join(headlessDir, 'chrome-headless-shell-linux64/chrome-headless-shell')) ||
      fs.existsSync(join(headlessDir, 'chrome-headless-shell-linux-arm64/chrome-headless-shell'))
    );
  } catch {
    return false;
  }
})();
const skipBrowserTests =
  (process.env.FRONTGUARD_SKIP_BROWSER_TESTS === '1' || !hasBrowserBinary) && !isCI;

let browser: Browser;

/** Write a tiny static HTML page to disk and return a file:// URL for it. */
function writeHtml(file: string, boxColor: string): string {
  const html = `<!doctype html><html><head><style>
    body { margin: 0; }
    .box { width: 200px; height: 200px; background: ${boxColor}; }
  </style></head><body>
    <div class="box"></div>
  </body></html>`;
  const abs = join(workDir, file);
  fs.writeFileSync(abs, html, 'utf8');
  return pathToFileURL(abs).href;
}

describe.skipIf(skipBrowserTests)('visualTest real-browser integration', () => {
  beforeAll(async () => {
    fs.mkdirSync(workDir, { recursive: true });
    browser = await chromium.launch();
  });

  afterAll(async () => {
    if (browser) await browser.close();
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  it('flags a regression when the page changes', async () => {
    const redUrl = writeHtml('red.html', 'red');
    const blueUrl = writeHtml('blue.html', 'blue');

    const page = await browser.newPage({ viewport: { width: 300, height: 300 } });
    try {
      // Baseline: red box.
      await page.goto(redUrl);
      const first = await visualTest(page, 'integration-regression', { baselineDir, update: true });
      expect(first.isNewBaseline).toBe(true);
      expect(first.passed).toBe(true);

      // Changed: blue box -> should be flagged as a regression.
      await page.goto(blueUrl);
      const second = await visualTest(page, 'integration-regression', { baselineDir });
      expect(second.isNewBaseline).toBe(false);
      expect(second.passed).toBe(false);
      expect(second.diffPercentage).toBeGreaterThan(0);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('loads lazy pictures that are far down the page', async () => {
    fs.writeFileSync(
      join(workDir, 'teal.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="#008080"/></svg>',
    );
    const file = join(workDir, 'lazy.html');
    fs.writeFileSync(file, '<body style="margin:0"><div style="height:6000px"></div><img loading="lazy" src="teal.svg"></body>');
    const page = await browser.newPage({ viewport: { width: 300, height: 300 } });
    try {
      await page.goto(pathToFileURL(file).href);
      const { baselinePath } = await visualTest(page, 'integration-lazy', { baselineDir, update: true });
      const png = PNG.sync.read(fs.readFileSync(baselinePath));
      const at = (6050 * png.width + 50) * 4;
      expect([...png.data.subarray(at, at + 3)]).toEqual([0, 128, 128]);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('waits for a lazy frame that draws after it loaded', async () => {
    const page = await browser.newPage({ viewport: { width: 300, height: 300 } });
    const html = (body: string) => ({ contentType: 'text/html', body: `<body style="margin:0">${body}` });
    await page.route('http://app.test/**', async (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname === '/') {
        await route.fulfill(html('<div style="height:6000px"></div><iframe loading="lazy" src="/widget" style="border:0;display:block"></iframe>'));
      } else if (pathname === '/widget') {
        await route.fulfill(html(`<script>onload = async () => {
          await fetch('/data');
          document.body.style.background = '#008080';
        }</script>`));
      } else {
        await new Promise((done) => setTimeout(done, 300));
        await route.fulfill({ body: '{}' });
      }
    });
    try {
      await page.goto('http://app.test/');
      const { baselinePath } = await visualTest(page, 'integration-lazy-frame', { baselineDir, update: true });
      const png = PNG.sync.read(fs.readFileSync(baselinePath));
      const at = (6050 * png.width + 50) * 4;
      expect([...png.data.subarray(at, at + 3)]).toEqual([0, 128, 128]);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('passes when the page is unchanged', async () => {
    const url = writeHtml('stable.html', 'green');
    const page = await browser.newPage({ viewport: { width: 300, height: 300 } });
    try {
      await page.goto(url);
      const first = await visualTest(page, 'integration-stable', { baselineDir, update: true });
      expect(first.isNewBaseline).toBe(true);
      expect(first.passed).toBe(true);

      await page.goto(url);
      const second = await visualTest(page, 'integration-stable', { baselineDir });
      expect(second.isNewBaseline).toBe(false);
      expect(second.passed).toBe(true);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('freezeTime actually freezes Date.now in the loaded page', async () => {
    const fixed = 1_700_000_000_000;
    const url = writeHtml('freeze.html', 'orange');
    const page = await browser.newPage({ viewport: { width: 300, height: 300 } });
    try {
      // Navigate BEFORE visualTest, as documented real usage does.
      await page.goto(url);

      // This triggers the freezeTime path inside visualTest on the live page.
      const result = await visualTest(page, 'integration-freeze', {
        baselineDir,
        freezeTime: fixed,
        update: true,
      });
      expect(result.passed).toBe(true);

      const t1 = await page.evaluate(() => Date.now());
      await page.waitForTimeout(50);
      const t2 = await page.evaluate(() => Date.now());

      expect(t1).toBe(fixed);
      expect(t2).toBe(fixed);
      // new Date() should also reflect the frozen time.
      const fromCtor = await page.evaluate(() => new Date().getTime());
      expect(fromCtor).toBe(fixed);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('keeps Date() and instanceof Date working while the clock is frozen', async () => {
    const page = await browser.newPage();
    try {
      await page.goto(writeHtml('freeze-date.html', 'teal'));
      await visualTest(page, 'integration-freeze-date', { baselineDir, freezeTime: true, update: true });
      expect(await page.evaluate(() => [typeof Date(), new Date() instanceof Date, Date.now()])).toEqual([
        'string',
        true,
        1704067200000,
      ]);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('gives the page its clock and random numbers back with restoreAfter', async () => {
    const page = await browser.newPage();
    try {
      await page.goto(writeHtml('restore.html', 'purple'));
      const random = await page.evaluateHandle(() => Math.random);
      await visualTest(page, 'integration-restore', {
        baselineDir,
        freezeTime: true,
        seedRandom: true,
        restoreAfter: true,
        update: true,
      });
      const before = await page.evaluate(() => Date.now());
      await page.waitForTimeout(60);
      const after = await page.evaluate(() => Date.now());
      expect(Math.abs(Date.now() - after)).toBeLessThan(10_000);
      expect(after).toBeGreaterThan(before);
      expect(await random.evaluate((real) => real === Math.random)).toBe(true);
    } finally {
      await page.close();
    }
  }, 60_000);

  // R-976
  it('masks what is in an element too, and puts its styles back', async () => {
    const file = join(workDir, 'inside.html');
    fs.writeFileSync(file, '<!doctype html><style>.on{visibility:visible;transition:all 9s}</style><body style="margin:0;background:#fff"><section><div class="on" style="height:50px;background:red"></div></section></body>');
    const page = await browser.newPage({ viewport: { width: 60, height: 60 } });
    try {
      await page.goto(pathToFileURL(file).href);
      const { baselinePath } = await visualTest(page, 'mask-inside', { baselineDir, update: true, mask: ['section'] });
      expect(PNG.sync.read(fs.readFileSync(baselinePath)).data.every((value) => value === 255)).toBe(true);
      expect(await page.locator('.on').getAttribute('style')).toBe('height:50px;background:red');
      expect(await page.locator('section').getAttribute('style')).toBeNull();
    } finally {
      await page.close();
    }
  }, 60_000);

  // R-1002, R-1007
  // R-1022: an important rule in a layer of the page, or in the style of the element, is stronger than a stylesheet of ours.
  it.each([
    ['mask', { mask: ['.card'] }, '', ''],
    ['redactSensitive', { redactSensitive: ['.card'] }, '', ''],
    ['mask, important in a layer', { mask: ['.card'] }, '*,*::before{transition:all 5s!important}', ''],
    ['redactSensitive, important in a layer', { redactSensitive: ['.card'] }, '*,*::before{transition:all 5s!important}', ''],
    ['mask, important inline', { mask: ['.card'] }, '', 'transition:all 5s!important'],
    ['both, important inline', { mask: ['.card'], redactSensitive: ['.card'] }, '', 'transition:all 5s!important'],
  ])('leaves nothing half faded for the next picture after %s', async (name, options, layer, inline) => {
    const page = await browser.newPage({ viewport: { width: 400, height: 200 } });
    try {
      await page.setContent(`<style>@layer one{${layer}} *,*::before{transition:all 5s} .card{background:#06c;color:#fff;font-size:30px} .card::before{content:"!!"}</style>
        <div class="card"${inline && ` style="${inline}"`}>Price <b${inline && ` style="${inline}"`}>12</b>${'<u>'.repeat(12)}deep${'</u>'.repeat(12)}<i id="host"></i></div>
        <script>host.attachShadow({ mode: 'open' }).innerHTML = '<style>*{transition:all 5s}</style><u>shadow</u>'</script>`);
      const before = await page.screenshot();
      const hidden = await visualTest(page, `faded-${name}`, { baselineDir, ...options });
      expect((await page.screenshot()).equals(before)).toBe(true);
      // Nor is it still there in the picture that hides it.
      const { data, width } = PNG.sync.read(fs.readFileSync(hidden.baselinePath));
      const colors = new Set<string>();
      for (let i = 0; i < width * 30 * 4; i += 4) colors.add(data.subarray(i, i + 3).join());
      expect(colors.size).toBeLessThanOrEqual(2);
      expect(await page.content()).not.toMatch(/data-frontguard/);
      expect(await page.locator('.card').getAttribute('style')).toBe(inline || null);
    } finally {
      await page.close();
    }
  });

  // R-1023
  it('hides a placeholder that has a transition of its own', async () => {
    const page = await browser.newPage({ viewport: { width: 300, height: 60 } });
    try {
      await page.setContent('<style>body{margin:0} input{width:280px;height:40px;border:0;background:#fff} input::placeholder{transition:all 5s;color:#000}</style><input type="password" placeholder="4242 4242">');
      const before = await page.screenshot();
      const hidden = await visualTest(page, 'faded-placeholder', { baselineDir, redactSensitive: true });
      const { data } = PNG.sync.read(fs.readFileSync(hidden.baselinePath));
      expect(data.every((value) => value === 255)).toBe(true);
      expect((await page.screenshot()).equals(before)).toBe(true);
    } finally {
      await page.close();
    }
  });

  it('covers a masked region at page coordinates on a scrolled page', async () => {
    const file = join(workDir, 'tall.html');
    fs.writeFileSync(file, '<!doctype html><body style="margin:0;background:#fff"><div style="height:2000px"></div></body>');
    const page = await browser.newPage({ viewport: { width: 300, height: 300 } });
    try {
      await page.goto(pathToFileURL(file).href);
      await page.evaluate(() => window.scrollTo(0, 500));
      const shot = async (name: string, options: object) => {
        const { baselinePath } = await visualTest(page, name, {
          baselineDir,
          update: true,
          maskRegions: [{ x: 10, y: 100, width: 400, height: 40 }],
          ...options,
        });
        const png = PNG.sync.read(fs.readFileSync(baselinePath));
        const rows = Array.from({ length: png.height }, (_, y) => y).filter(
          (y) => png.data[(y * png.width + 20) * 4] === 128,
        );
        return { width: png.width, height: png.height, first: rows[0], last: rows.at(-1) };
      };
      expect(await shot('mask-page', {})).toEqual({ width: 300, height: 2000, first: 100, last: 139 });
      // A shot of the visible part counts from its own top edge.
      expect(await shot('mask-view', { fullPage: false })).toEqual({ width: 300, height: 300, first: 100, last: 139 });
      expect(await page.locator('[data-frontguard-mask-region]').count()).toBe(0);
    } finally {
      await page.close();
    }
  }, 60_000);

  it("leaves requests that are not blocked to the test's own mocks", async () => {
    const page = await browser.newPage();
    try {
      await page.route('**/api', (route) =>
        route.fulfill({ body: 'mocked', headers: { 'access-control-allow-origin': '*' } }),
      );
      await page.goto(writeHtml('mocks.html', 'navy'));
      // The request has to happen while the capture has its route in place.
      await page.evaluate(() => {
        const get = () =>
          void fetch('http://frontguard.invalid/api').then(
            async (r) => ((window as { got?: string }).got = await r.text()),
            () => ((window as { got?: string }).got = 'failed'),
          );
        new MutationObserver((_changes, observer) => {
          observer.disconnect();
          get();
        }).observe(document.documentElement, { childList: true, subtree: true });
      });
      await visualTest(page, 'integration-mocks', {
        baselineDir,
        blockUrls: ['ads.example.com'],
        maskRegions: [{ x: 0, y: 0, width: 5, height: 5 }],
        update: true,
      });
      await expect.poll(() => page.evaluate(() => (window as { got?: string }).got)).toBe('mocked');
    } finally {
      await page.close();
    }
  }, 60_000);

  it('offsets component domBoxes by selector origin so component captures attribute accurately', async () => {
    const mkComponentHtml = (btnColor: string) => `<!doctype html><html><head><style>
      body { margin: 0; }
      .spacer { height: 180px; width: 100%; background: #eee; }
      .card { margin-left: 160px; width: 160px; height: 120px; position: relative; background: #fff; }
      .cta { position: absolute; left: 20px; top: 30px; width: 80px; height: 40px; background: ${btnColor}; }
    </style></head><body>
      <div class="spacer"></div>
      <div class="card" data-testid="pricing-card">
        <button class="cta" data-testid="inner-cta">Buy</button>
      </div>
    </body></html>`;

    const beforePath = join(workDir, 'comp-before.html');
    const afterPath = join(workDir, 'comp-after.html');
    fs.writeFileSync(beforePath, mkComponentHtml('#2563eb'), 'utf8');
    fs.writeFileSync(afterPath, mkComponentHtml('#dc2626'), 'utf8');

    const page = await browser.newPage({ viewport: { width: 500, height: 400 } });
    try {
      await page.goto(pathToFileURL(beforePath).href);
      await visualTest(page, 'component-attribution', {
        baselineDir,
        selector: '[data-testid="pricing-card"]',
        update: true,
      });

      await page.goto(pathToFileURL(afterPath).href);
      const res = await visualTest(page, 'component-attribution', {
        baselineDir,
        selector: '[data-testid="pricing-card"]',
        threshold: 0.001,
      });

      expect(res.passed).toBe(false);
      expect(res.clusters?.length).toBeGreaterThan(0);
      expect(res.clusters?.[0]?.targetSelector).toBe('[data-testid="inner-cta"]');
    } finally {
      await page.close();
    }
  }, 60_000);

  // R-1363
  it('names the button and not the page around it when its width is a part of a pixel', async () => {
    const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
    const html = (width: number, color: string) =>
      `<body style="margin:0"><main><section><p>Cart</p><button class="pay" style="border:0;width:${width}px;height:40px;background:${color}"></button></section></main>`;
    try {
      for (const width of [102, 101.4, 101.7, 98.55]) {
        const options = { baselineDir, selector: 'main', threshold: 0.001 };
        await page.setContent(html(width, '#2563eb'));
        await visualTest(page, `pay-${width}`, { ...options, update: true });
        await page.setContent(html(width, '#dc2626'));
        const result = await visualTest(page, `pay-${width}`, options);
        expect(result.clusters?.map((cluster) => cluster.targetSelector), `${width}px`).toEqual(['button.pay']);
      }
    } finally {
      await page.close();
    }
  }, 60_000);

  // R-1391, R-1392
  it.each([['an element', { selector: 'nav' }, {}], ['the window', { fullPage: false }, {}], ['the window of a phone', { fullPage: false }, { deviceScaleFactor: 2, viewport: { width: 400, height: 300 } }]])(
    'sees a change of %s on a page that grows to the left, and not under a mask', async (name, options, device) => {
      const context = await browser.newContext({ viewport: { width: 800, height: 300 }, ...device });
      const page = await context.newPage();
      const html = (color: string) => `<html dir="rtl"><body style="margin:0"><nav style="display:flex"><a style="width:150px;height:60px;background:${color}"></a><b id="next" style="width:100px;height:60px;background:green"></b></nav><table style="width:1000px"><tr><td>wide`;
      const check = async (color: string, more: object) => {
        await page.setContent(html(color));
        return visualTest(page, `grows-left-${name}`, { baselineDir, threshold: 0.0001, ...options, ...more });
      };
      try {
        await check('orange', { update: true });
        expect((await check('orange', {})).passed).toBe(true);
        const changed = await check('red', {});
        expect(changed.passed).toBe(false);
        expect(changed.clusters?.map((cluster) => cluster.targetSelector)).toEqual(['a']);
        // As wide as the window, which the element is too. The phone has half the width and twice the pixels.
        expect(PNG.sync.read(fs.readFileSync(changed.baselinePath)).width).toBe(800);
      } finally {
        await context.close();
      }
    }, 60_000);

  it('masks a region of a page that grows to the left where it is in the picture', async () => {
    const page = await browser.newPage({ viewport: { width: 800, height: 300 } });
    const html = (color: string) => `<html dir="rtl"><body style="margin:0"><a style="display:block;width:150px;height:60px;background:${color}"></a><table style="width:1000px"><tr><td>wide`;
    const options = { baselineDir, threshold: 0.0001, maskRegions: [{ x: 850, y: 0, width: 150, height: 60 }] };
    try {
      await page.setContent(html('orange'));
      await visualTest(page, 'mask-grows-left', { ...options, update: true });
      await page.setContent(html('red'));
      expect((await visualTest(page, 'mask-grows-left', options)).passed).toBe(true);
    } finally {
      await page.close();
    }
  }, 60_000);

  // R-1406: a phone shows a part of a larger window when something is wider than its screen.
  describe.each([390, 410, 500, 1000])('on a phone with a page %d px wide', (wide) => {
    const PHONE = { deviceScaleFactor: 2, viewport: { width: 390, height: 664 }, isMobile: true };
    const html = (dir: string, color: string) => `<html dir="${dir}"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0"><div style="height:900px;background:linear-gradient(#fff,#aaf)"></div>
      <nav style="display:flex"><a style="width:150px;height:60px;background:${color}"></a></nav><div style="width:${wide}px;height:20px"></div><div style="height:1900px"></div>`;

    it.each(['ltr', 'rtl'])('sees a change of an element and of the window, and not under a mask (%s)', async (dir) => {
      const context = await browser.newContext(PHONE);
      const page = await context.newPage();
      const first = dir === 'ltr' ? 0 : 240;
      const cases: Array<[string, object, number[], boolean]> = [
        ['element', { selector: 'a' }, [300, 120], false],
        ['window', { fullPage: false }, [780, 1328], false],
        ['mask', { fullPage: false, maskRegions: [{ x: first, y: 0, width: 150, height: 60 }] }, [780, 1328], true],
      ];
      try {
        for (const [name, options, size, passes] of cases) {
          const check = async (color: string, update: boolean) => {
            await page.setContent(html(dir, color));
            await page.evaluate(() => document.querySelector('nav')!.scrollIntoView());
            return visualTest(page, `phone-${wide}-${dir}-${name}`, { baselineDir, threshold: 0.0001, waitForStable: { intervalMs: 0 }, ...options, update });
          };
          expect((await check('orange', true)).settled, name).toBe(true);
          const result = await check('red', false);
          expect(result.passed, name).toBe(passes);
          if (!passes) expect(result.clusters?.map((cluster) => cluster.targetSelector), name).toEqual(['a']);
          const { width, height } = PNG.sync.read(fs.readFileSync(result.baselinePath));
          expect([width, height], name).toEqual(size);
        }
      } finally {
        await context.close();
      }
    }, 60_000);
  });

  // R-1413: for a picture of the whole page Chromium moves what stays on the screen.
  describe.each([
    ['a phone', 420, 'ltr', { ...devices['Pixel 5'] }],
    ['a phone', 1200, 'ltr', { ...devices['Galaxy S9+'] }],
    ['a phone that shows it smaller', 600, 'ltr', { ...devices['Pixel 5'], zoomedOut: true }],
    ['a phone', 600, 'rtl', { ...devices['Pixel 5'] }],
    ['a window', 1200, 'rtl', { viewport: { width: 800, height: 600 }, deviceScaleFactor: 2 }],
  ])('on %s with a page %d px wide (%s)', (_what, wide, dir, { zoomedOut, ...device }: BrowserContextOptions & { zoomedOut?: boolean }) => {
    const html = (color: string) => `<html dir="${dir}"><meta name="viewport" content="width=device-width${zoomedOut ? '' : ',initial-scale=1'}"><style>body{margin:0}.c{background:${color}}</style>
      <div style="height:900px">text</div><div style="width:${wide}px;height:20px;background:#eee"></div><p id="far">far</p><div style="height:1500px">more</div>
      <nav class="c" style="position:fixed;bottom:0;inset-inline-start:0;width:180px;height:56px"></nav>
      <div style="position:fixed;inset:0;display:none" id="over"><div id="box" class="c" style="width:160px;height:100px"></div></div>
      <dialog class="c" style="width:150px;height:100px;border:0;padding:0"><i id="pay" style="display:block;width:40px;height:40px"></i></dialog>`;

    it.each(['nav', '#box', 'dialog'])('sees a change of %s', async (selector) => {
      const check = async (scrolled: boolean, color: string, update: boolean) => {
        const context = await browser.newContext(device);
        try {
          const page = await context.newPage();
          await page.setContent(html(color));
          if (scrolled) await page.evaluate(() => document.querySelector('#far')!.scrollIntoView());
          await page.evaluate((shown) => {
            if (shown === 'dialog') document.querySelector('dialog')!.showModal();
            if (shown === '#box') document.querySelector<HTMLElement>('#over')!.style.display = 'block';
          }, selector);
          return await visualTest(page, `pinned-${wide}-${dir}-${scrolled}-${selector}`, { baselineDir, selector, threshold: 0.0001, waitForStable: { intervalMs: 0 }, update });
        } finally {
          await context.close();
        }
      };
      for (const scrolled of [false, true]) {
        const saved = await check(scrolled, 'rgb(0, 128, 0)', true);
        expect(saved.settled).toBe(true);
        const { data, width, height } = PNG.sync.read(fs.readFileSync(saved.baselinePath));
        let green = 0;
        for (let i = 0; i < data.length; i += 4) if (data[i] === 0 && data[i + 1] === 128) green++;
        expect(green / (width * height)).toBeGreaterThan(0.9);
        expect((await check(scrolled, 'rgb(0, 128, 0)', false)).passed).toBe(true);
        expect((await check(scrolled, 'rgb(200, 0, 0)', false)).passed).toBe(false);
      }
    }, 60_000);
  });

  it('has the bars of a page that grows to the left in a picture of its window, and names them', async () => {
    const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
    try {
      const page = await context.newPage();
      const check = async (color: string, update: boolean) => {
        await page.setContent(`<html dir="rtl"><body style="margin:0"><div style="width:1200px;height:2000px"></div><nav style="position:fixed;bottom:0;right:10px;width:100px;height:50px;background:${color}"></nav>`);
        return visualTest(page, 'bar-to-the-left', { baselineDir, fullPage: false, threshold: 0.0001, update });
      };
      await check('green', true);
      const { clusters } = await check('red', false);
      expect(clusters).toMatchObject([{ bbox: { x: 690, y: 550, width: 100, height: 50 }, targetSelector: 'nav' }]);
    } finally {
      await context.close();
    }
  }, 60_000);

  // R-1419: Playwright waits for web fonts only after the element was measured.
  it.each(['', 'position:fixed;bottom:0;left:0;'])('waits for web fonts before it measures an element (%s)', async (place) => {
    const font = fs.readFileSync(new URL('../../cli/src/report/assets/archivo.woff2', import.meta.url));
    const context = await browser.newContext(devices['Pixel 5']);
    try {
      await context.route('http://font.test/**', async (route) => {
        if (!route.request().url().endsWith('/font')) {
          return route.fulfill({ contentType: 'text/html', body: '<meta name="viewport" content="width=device-width,initial-scale=1"><style>@font-face{font-family:Y;src:url(/font);font-display:swap}</style><div style="width:600px;height:20px"></div><div id="app"></div><div style="height:2000px">' });
        }
        await new Promise((done) => setTimeout(done, 500));
        return route.fulfill({ contentType: 'font/woff2', body: font });
      });
      const check = async (wait: boolean) => {
        const page = await context.newPage();
        await page.goto('http://font.test/');
        await page.evaluate((style) => {
          document.querySelector('#app')!.innerHTML = `<h1 style="font-family:Y;width:300px">Your order has been shipped today and arrives</h1><div id="d" style="${style}font:700 30px Y;width:240px;border:1px solid">Your order has been shipped today</div>`;
        }, place);
        if (wait) await page.waitForTimeout(1_000);
        const result = await visualTest(page, `font-${place}`, { baselineDir, selector: '#d', threshold: 0.0001, update: wait });
        await page.close();
        return result;
      };
      await check(true);
      expect((await check(false)).diffPercentage).toBe(0);
    } finally {
      await context.close();
    }
  }, 60_000);

  // R-1421
  it.each([true, false])('covers a region over an open dialog (fullPage: %s)', async (fullPage) => {
    const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
    try {
      for (const clock of ['12:00', '12:01']) {
        await page.setContent(`<dialog style="width:200px;height:100px">${clock}</dialog>`);
        await page.evaluate(() => document.querySelector('dialog')!.showModal());
        const result = await visualTest(page, `clock-${fullPage}`, { baselineDir, fullPage, threshold: 0, maskRegions: [{ x: 90, y: 90, width: 220, height: 120 }], update: clock === '12:00' });
        expect(result).toMatchObject({ passed: true, diffPercentage: 0 });
      }
      expect(await page.locator('[data-frontguard-mask-region]').count()).toBe(0);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('says when a dialog lies partly beside the screen (R-1422)', async () => {
    const context = await browser.newContext(devices['Pixel 5']);
    const told = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const page = await context.newPage();
      await page.setContent('<html dir="rtl"><meta name="viewport" content="width=device-width,initial-scale=1"><div style="width:700px;height:20px"></div><dialog style="width:240px;height:100px">Hello</dialog>');
      await page.evaluate(() => document.querySelector('dialog')!.showModal());
      await visualTest(page, 'beside', { baselineDir, selector: 'dialog', update: true });
      expect(told.mock.calls.flat()).toEqual([expect.stringContaining('lies partly beside the screen')]);
    } finally {
      told.mockRestore();
      await context.close();
    }
  }, 60_000);

  it('says when such an element is larger than the screen', async () => {
    const context = await browser.newContext(devices['Pixel 5']);
    const told = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const page = await context.newPage();
      await page.setContent('<meta name="viewport" content="width=device-width,initial-scale=1"><div style="width:700px;height:20px"></div><aside style="position:fixed;inset:0;background:green"></aside>');
      await visualTest(page, 'overlay', { baselineDir, selector: 'aside', update: true });
      expect(told.mock.calls.flat()).toEqual([expect.stringContaining('only the part that shows is checked')]);
    } finally {
      told.mockRestore();
      await context.close();
    }
  }, 60_000);

  // R-1407
  it('says how much is not checked of a page that scrolls inside a part of it', async () => {
    const page = await browser.newPage({ viewport: { width: 800, height: 500 } });
    const told = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await page.setContent('<body style="margin:0"><div style="height:100vh;overflow:auto"><main style="height:900px">top</main></div>');
      await visualTest(page, 'app-shell', { baselineDir, update: true });
      expect(told.mock.calls.flat()).toEqual([expect.stringContaining('its last 400 pixels are not checked')]);
      await visualTest(page, 'app-shell-part', { baselineDir, update: true, selector: 'main' });
      expect(told).toHaveBeenCalledTimes(1);
    } finally {
      told.mockRestore();
      await page.close();
    }
  });

  // R-1386, R-1387
  it.each([
    ['a phone', { deviceScaleFactor: 3, viewport: { width: 390, height: 664 }, isMobile: true }, '', {}],
    ['a phone with a broken scale', { deviceScaleFactor: 2.625, viewport: { width: 412, height: 839 }, isMobile: true }, '', {}],
    ['a sharp screen and a part of the page', { deviceScaleFactor: 2 }, '', { selector: 'main' }],
    ['a page that grows to the left', {}, 'rtl', {}],
    ['a window in the middle of the page', {}, '', { fullPage: false }],
    // R-1409
    ['a phone that shows a wide page smaller', { deviceScaleFactor: 2, viewport: { width: 400, height: 700 }, isMobile: true }, 'ltr', { fullPage: false }],
    ['an element on such a phone', { deviceScaleFactor: 2, viewport: { width: 400, height: 700 }, isMobile: true }, 'ltr', { selector: 'main' }],
    ['a phone that shows a wide page to the left smaller', { deviceScaleFactor: 2, viewport: { width: 400, height: 700 }, isMobile: true }, 'rtl', { fullPage: false }],
  ])('names the button that changed on %s', async (name, device, dir, options) => {
    const context = await browser.newContext(device);
    const page = await context.newPage();
    const html = (color: string) => `<html dir="${dir}"><meta name="viewport" content="width=device-width"><body style="margin:0">
      <main><div style="height:60px"></div><div style="display:flex"><button id="before" style="width:150px;height:40px;border:0"></button><button id="pay" style="width:150px;height:40px;border:0;background:${color}"></button></div>
      <p id="news" style="height:1500px;margin:0"></p></main>${dir ? '<div style="width:2000px;height:20px"></div>' : ''}`;
    try {
      for (const [color, update] of [['#2563eb', true], ['#dc2626', false]] as const) {
        await page.setContent(html(color));
        if (name.startsWith('a window')) await page.evaluate(() => window.scrollTo(0, 50));
        const result = await visualTest(page, `names-${name}`, { baselineDir, threshold: 0.0001, ...options, update });
        if (!update) expect(result.clusters?.map((cluster) => cluster.targetSelector)).toEqual(['#pay']);
      }
    } finally {
      await context.close();
    }
  }, 60_000);

  // R-1289, R-1293
  it('leaves what a mask hides out of the text, and stops at a mask that the browser cannot read', async () => {
    const options = { baselineDir, mask: ['.live'], textSnapshot: { markdown: '#notes' } };
    const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
    try {
      await page.setContent('<p id="notes">a<b class="live">1</b></p>');
      await visualTest(page, 'masked-text', { ...options, update: true });
      await page.setContent('<p id="notes">a<b class="live">2</b></p>');
      expect(await visualTest(page, 'masked-text', options)).toMatchObject({ passed: true, textSnapshots: [{ status: 'match' }] });
      await expect(visualTest(page, 'masked-text', { ...options, mask: ['.live', 'bad[['] })).rejects.toThrow('mask has a selector that the browser cannot read: bad[[');
      expect(await page.locator('.live').evaluate((el) => getComputedStyle(el).visibility)).toBe('visible');
    } finally {
      await page.close();
    }
  });

  it('has no text for an element that is not on the page, and says when a saved one is gone', async () => {
    const options = { baselineDir, textSnapshot: { markdown: '#notes' } };
    const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
    const told = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await page.setContent('<p>no notes</p>');
      const began = Date.now();
      for (const update of [true, false]) {
        const result = await visualTest(page, 'without-notes', { ...options, update });
        expect(result.passed).toBe(true);
        expect(result.textSnapshots).toBeUndefined();
      }
      expect(Date.now() - began).toBeLessThan(15_000);
      expect(told.mock.calls.filter(([line]) => String(line).includes('#notes'))).toHaveLength(1);
      expect(told.mock.calls.flat().join('\n')).toMatch(/No text of #notes is saved for "without-notes"/);

      await page.setContent('<p id="notes" style="opacity:0">first</p>');
      await visualTest(page, 'with-notes', { ...options, update: true });
      await page.setContent('<p style="opacity:0">first</p>');
      const { textSnapshots } = await visualTest(page, 'with-notes', options);
      expect(textSnapshots).toEqual([expect.objectContaining({ kind: 'markdown', status: 'mismatch', excerpt: 'was first now nothing, because the page has no #notes' })]);
      await visualTest(page, 'with-notes', { ...options, update: true });
      await page.setContent('<p id="notes" style="opacity:0">first</p>');
      expect((await visualTest(page, 'with-notes', options)).textSnapshots![0]!.excerpt).toBe('was nothing now first');
      await expect(visualTest(page, 'wrong', { ...options, update: true, textSnapshot: { markdown: 'p[[' } })).rejects.toThrow('The text of p[[ could not be read');
    } finally {
      told.mockRestore();
      await page.close();
    }
  }, 60_000);

  it('hardens redactSensitive: handles Shadow DOM, isolates invalid selectors, and scrubs text/ARIA snapshots', async () => {
    const secretHtml = `<!doctype html><html><body>
      <div id="app">
        <input name="cardNumber" value="4111-1111-1111-4242" />
        <input name="cvv" value="987" />
        <span data-frontguard-redact id="token-box">SUPER_SECRET_TOKEN_XYZ</span>
        <div id="shadow-host"></div>
      </div>
      <script>
        const host = document.getElementById('shadow-host');
        const sr = host.attachShadow({ mode: 'open' });
        sr.innerHTML = '<input type="password" value="SHADOW_SECRET_PASS" /><span data-sensitive>SHADOW_PII</span>';
      </script>
    </body></html>`;
    const file = join(workDir, 'redact.html');
    fs.writeFileSync(file, secretHtml, 'utf8');

    const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
    try {
      await page.goto(pathToFileURL(file).href);
      // A selector that hides nothing would show the secret without a word.
      await expect(visualTest(page, 'redact-wrong', { baselineDir, update: true, redactSensitive: ['p[['] }))
        .rejects.toThrow('redactSensitive has a selector that the browser cannot read: p[[');
      expect(fs.readdirSync(baselineDir, { recursive: true }).filter((name) => String(name).includes('redact-wrong'))).toEqual([]);
      const res = await visualTest(page, 'redact-hardened', {
        baselineDir,
        update: true,
        redactSensitive: ['[data-custom-secret]'],
        captureAriaSnapshot: true,
        textSnapshot: { json: '#app' },
      });

      expect(res.passed).toBe(true);
      expect(res.ariaSnapshot).toBeDefined();
      expect(res.ariaSnapshot).not.toContain('SUPER_SECRET_TOKEN_XYZ');
      expect(res.ariaSnapshot).not.toContain('4111-1111-1111-4242');
      expect(res.ariaSnapshot).not.toContain('SHADOW_SECRET_PASS');
      expect(res.ariaSnapshot).not.toContain('SHADOW_PII');

      const jsonSnap = res.textSnapshots?.find((t) => t.kind === 'json');
      expect(jsonSnap).toBeDefined();
      const savedJson = fs.readFileSync(jsonSnap!.path, 'utf8');
      expect(savedJson).not.toContain('SUPER_SECRET_TOKEN_XYZ');
      expect(savedJson).toContain('[REDACTED]');

      // Verify DOM values and text were cleanly restored after capture
      const restored = await page.evaluate(() => {
        const card = (document.querySelector('input[name="cardNumber"]') as HTMLInputElement).value;
        const token = document.getElementById('token-box')?.textContent;
        const shadowHost = document.getElementById('shadow-host')!;
        const shadowPass = (shadowHost.shadowRoot!.querySelector('input[type="password"]') as HTMLInputElement).value;
        return { card, token, shadowPass };
      });
      expect(restored).toEqual({
        card: '4111-1111-1111-4242',
        token: 'SUPER_SECRET_TOKEN_XYZ',
        shadowPass: 'SHADOW_SECRET_PASS',
      });
    } finally {
      await page.close();
    }
  }, 60_000);

  // R-1056
  it('says [REDACTED] for a placeholder that the mask had to empty', async () => {
    const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
    try {
      await page.setContent('<style>@layer a{input::placeholder{transition:all 3s!important}}</style><input data-sensitive placeholder="Jane Doe">');
      const res = await visualTest(page, 'redact-placeholder', { baselineDir, update: true, redactSensitive: true, captureAriaSnapshot: true });
      expect(res.ariaSnapshot).toContain('textbox "[REDACTED]"');
      expect(await page.locator('input').getAttribute('placeholder')).toBe('Jane Doe');
    } finally {
      await page.close();
    }
  }, 60_000);

  it('keeps everything in a redacted container out of the saved text, and gives the page back as it was', async () => {
    const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
    try {
      await page.setContent(`<div data-sensitive><label>Name <input value="Jane Doe"></label><img alt="Jane Doe"><button aria-label="Pay 54,000 EUR">Pay</button>
        <a href="tel:+4915150001111">Call</a></div><svg><text data-sensitive y="20">4111 1111</text></svg>`);
      const before = await page.locator('body').innerHTML();
      const res = await visualTest(page, 'redact-container', { baselineDir, update: true, redactSensitive: true, captureAriaSnapshot: true });
      expect(res.ariaSnapshot).toContain('[REDACTED]');
      for (const secret of ['Jane Doe', '54,000', '4915150001111', '4111']) expect(res.ariaSnapshot).not.toContain(secret);
      expect(await page.locator('body').innerHTML()).toBe(before);
      expect(await page.locator('input').inputValue()).toBe('Jane Doe');
    } finally {
      await page.close();
    }
  }, 60_000);
});
