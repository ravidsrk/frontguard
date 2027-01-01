/**
 * Opens the built site in Chromium and reports what a person would run into:
 *
 *   npm run test:browser --workspace=apps/web
 *
 * - every page, on a phone and a desktop, in light and dark: accessibility rules (contrast too, which
 *   the component tests cannot see), errors in the console, files that do not load, sideways scrolling
 * - the paths people take: the menu, the theme, copying a command, deciding in the sample report
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { paths, withSite } from './site.mjs';

const axe = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const SIZES = { narrow: { width: 320, height: 568 }, phone: { width: 375, height: 812 }, desktop: { width: 1280, height: 800 } };
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
const WORKERS = 4;
const problems = [];

/** A page that writes its own faults to `faults`. */
async function open(browser, size, faults, options = {}) {
  const context = await browser.newContext({ viewport: SIZES[size], reducedMotion: 'reduce', ...options });
  const page = await context.newPage();
  page.on('console', (message) => message.type() === 'error' && faults.push(`console: ${message.text()}`));
  page.on('pageerror', (error) => faults.push(`error: ${error.message}`));
  page.on('requestfailed', (request) => {
    // Leaving a page stops what it was still loading.
    if (request.failure()?.errorText !== 'net::ERR_ABORTED') faults.push(`did not load: ${request.url()}`);
  });
  return page;
}

/** Opens a page and waits until its buttons do something, which takes longer than the page itself on a slow computer. */
async function openReady(page, address) {
  await page.goto(address);
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some((button) => Object.keys(button).some((key) => key.startsWith('__reactProps'))));
}

/** Every page with text of twice the size, set in the browser as a person does it: only then do media queries in em follow. */
async function checkLargeText(base) {
  const browser = await chromium.launch({ args: ['--blink-settings=defaultFontSize=32,defaultFixedFontSize=26'] });
  const queue = paths.flatMap((path) => [[320, 568], [390, 844], [1280, 800], [1920, 1080]].map((size) => [path, ...size]));
  const count = queue.length;
  await Promise.all(Array.from({ length: WORKERS }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [path, width, height] = next;
      const faults = [];
      const page = await open(browser, 'phone', faults, { viewport: { width, height } });
      await page.goto(base + path);
      await page.evaluate(() => document.fonts.ready.then(() => null));
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      if (wide > 0) faults.push(`${wide}px wider than the screen`);
      const outside = await page.getByRole('button', { name: 'Menu' }).evaluate((el) => el.getBoundingClientRect().right - innerWidth).catch(() => 1);
      if (width < 1920 && outside > 0) faults.push(`Menu ends ${outside}px outside`);
      const cut = await page.evaluate(() => [...document.querySelectorAll('h1, h2, h3')].filter((el) => el.checkVisibility() && el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent));
      const covers = await page.evaluate(() => [...document.querySelectorAll('main :is(dt, dd, p, li, a, button)')]
        .filter((el) => el.checkVisibility() && getComputedStyle(el).overflowX === 'visible' && el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1 && !el.closest('.fg-hero')).map((el) => el.textContent.slice(0, 60)));
      faults.push(...covers.map((text) => `"${text}" is wider than its place`));
      faults.push(...cut.map((text) => `cuts the heading "${text}"`));
      // R-1102: every tool beside ours, on a phone.
      if (path === '/comparisons' && width < 1280) {
        for (let tool = 1; tool < 6; tool += 1) {
          await page.getByRole('combobox', { name: 'Compare Frontguard with' }).selectOption(String(tool));
          faults.push(...(await page.evaluate(brokenWords, '.fg-matrix')).map((text) => `a line breaks inside ${text}`));
        }
      }
      problems.push(...faults.map((fault) => `${path} (${width}px, large text) ${fault}`));
      await page.context().close();
    }
  }));
  await browser.close();
  return count;
}

async function checkPages(browser, base) {
  const queue = [...paths, '/sample-report/'].flatMap((path) => Object.keys(SIZES).map((size) => [path, size]));
  const count = queue.length;
  await Promise.all(Array.from({ length: WORKERS }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [path, size] = next;
      const faults = [];
      const page = await open(browser, size, faults, { hasTouch: size === 'phone' });
      const response = await page.goto(base + path);
      if (response.status() !== 200) faults.push(`status ${response.status()}`);
      await page.evaluate(() => document.fonts.ready.then(() => null));
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      if (wide > 0) faults.push(`${wide}px wider than the screen`);
      // R-897: a link on a line of its own is as easy to tap as a button.
      if (size === 'phone' && path !== '/sample-report/') {
        faults.push(...await page.evaluate(() => [...document.querySelectorAll('main a')]
          .filter((a) => a.checkVisibility() && getComputedStyle(a, '::after').position !== 'absolute' && (getComputedStyle(a).display !== 'inline' || a.parentElement.textContent.trim() === a.textContent.trim()) && a.getBoundingClientRect().height < 43.5)
          .map((a) => `the link ${a.textContent.trim()} is ${Math.round(a.getBoundingClientRect().height)}px high`)));
      }
      faults.push(...(await page.evaluate(brokenWords)).map((text) => `a line breaks inside ${text}`));
      if (size === 'narrow') {
        problems.push(...faults.map((fault) => `${path} (${size}) ${fault}`));
        await page.context().close();
        continue;
      }
      if (size === 'desktop' && path.startsWith('/docs')) {
        // A table can scroll, but where scrollbars are hidden nobody sees that its last column is cut off.
        for (const width of [1000, 1199, 1200, 1259, 1260, 1280]) {
          await page.setViewportSize({ width, height: 800 });
          const cut = await page.evaluate(() => [...document.querySelectorAll('.fg-table')].filter((el) => el.scrollWidth > el.clientWidth).length);
          if (cut > 0) faults.push(`${cut} table(s) cut off at ${width}px`);
          const ways = await page.locator('.fg-docs-toc:visible, .fg-docs-bar [popovertarget="docs-toc"]:visible').count();
          if (ways !== 1) faults.push(`${ways} ways to the contents of the page at ${width}px`);
        }
      }
      await page.evaluate(axe);
      for (const colorScheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        const found = await page.evaluate(async (values) => {
          const { violations } = await window.axe.run(document, { runOnly: values });
          return violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`);
        }, TAGS);
        faults.push(...found.map((text) => `${colorScheme}, ${text}`));
      }
      problems.push(...faults.map((fault) => `${path} (${size}) ${fault}`));
      await page.context().close();
    }
  }));
  return count;
}

/** Runs in the page: names, flags and words that a line break cuts in two. */
function brokenWords(within) {
  const found = new Set();
  const walker = document.createTreeWalker(within ? document.querySelector(within) : document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent;
    if (!text.trim() || node.parentElement.closest('script, style, pre') || !node.parentElement.checkVisibility()) continue;
    const range = document.createRange();
    let before = null;
    for (let i = 0; i < text.length; i++) {
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      const box = range.getClientRects()[0];
      if (!box?.width) continue;
      const nextLine = before && box.top > before.top + 5 && box.left < before.left;
      if (nextLine && (/\w\w/.test(text.slice(i - 1, i + 1)) || text.slice(i - 2, i) === '--')) {
        found.add(text.slice(text.lastIndexOf(' ', i) + 1).split(' ')[0]);
      }
      before = box;
    }
  }
  return [...found];
}

const JOURNEYS = {
  // R-1317, R-1320, R-1321
  'the comparison has room in its columns, the top bar shows its focus, and a printed strip has no holes': async (browser, base, faults) => {
    for (const width of [320, 360, 390]) {
      const page = await open(browser, 'phone', faults, { viewport: { width, height: 740 } });
      await page.goto(`${base}/comparisons`);
      const room = await page.locator('.fg-matrix :is(th, td):visible').evaluateAll((cells) => Math.min(...cells.map((cell) => {
        const range = document.createRange();
        range.selectNodeContents(cell);
        return cell.getBoundingClientRect().right - range.getBoundingClientRect().right;
      })));
      assert.ok(room >= 3.5, `${room} px beside the text at ${width} px`);
      await page.context().close();
    }
    const page = await open(browser, 'desktop', faults);
    await page.goto(base);
    await page.keyboard.press('Tab');
    await page.locator('.fg-nav-links a').first().focus();
    const ring = await page.locator('.fg-nav-links a').first().evaluate((el) => {
      const { outlineOffset, outlineWidth } = getComputedStyle(el);
      return el.getBoundingClientRect().top - Number.parseFloat(outlineOffset) - Number.parseFloat(outlineWidth);
    });
    assert.ok(ring >= 0, `the ring begins at ${ring} px`);
    await page.setViewportSize({ width: 718, height: 1000 });
    await page.emulateMedia({ media: 'print' });
    const gaps = await page.locator('.fg-hero .fg-frame').evaluateAll((all) => all.slice(1).map((el, i) => el.getBoundingClientRect().left - all[i].getBoundingClientRect().right));
    assert.ok(Math.max(...gaps) < 40, `gaps of ${gaps} px in the printed strip`);
  },
  'two fingers zoom the comparison, and the strip stays one on a wide screen': async (browser, base, faults) => {
    const page = await open(browser, 'phone', faults, { hasTouch: true, isMobile: true });
    await page.goto(base);
    const view = page.locator('.fg-split').first();
    await view.scrollIntoViewIfNeeded();
    const box = await view.boundingBox();
    const cdp = await page.context().newCDPSession(page);
    const at = Math.round(Math.max(box.y, 100) + 120);
    for (let i = 0; i <= 12; i++) {
      const d = 20 + i * 9;
      await cdp.send('Input.dispatchTouchEvent', { type: i ? 'touchMove' : 'touchStart', touchPoints: [{ x: 195 - d, y: at - d / 2, id: 1 }, { x: 195 + d, y: at + d / 2, id: 2 }] });
      await page.waitForTimeout(16);
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForFunction(() => visualViewport.scale > 1.5, undefined, { timeout: 2000 }).catch(() => assert.fail('two fingers do not zoom'));

    const wide = await open(browser, 'desktop', faults, { viewport: { width: 2560, height: 1300 } });
    await wide.goto(base);
    const gap = await wide.locator('.fg-hero .fg-frame').evaluateAll((all) =>
      Math.max(...all.slice(1).map((el, i) => el.getBoundingClientRect().left - all[i].getBoundingClientRect().right)));
    assert.ok(gap < 80, `${gap} px between two pages of the strip`);
  },
  'a link inside the site takes the focus to the new page': async (browser, base, faults) => {
    const page = await open(browser, 'desktop', faults);
    await openReady(page, base);
    await page.getByRole('contentinfo').getByRole('link', { name: 'Terms' }).click();
    await page.waitForURL(/\/terms/);
    await page.waitForFunction(() => document.activeElement === document.querySelector('h1'));
  },
  'a search result takes the focus to its section': async (browser, base, faults) => {
    for (const device of ['desktop', 'phone']) {
      const page = await open(browser, device, faults);
      await openReady(page, `${base}/docs/quick-start`);
      const all = page.getByRole('button', { name: /^All \d+ articles/ });
      if (await all.isVisible()) await all.click();
      await page.getByLabel('Search the docs').fill('baseline');
      await page.keyboard.press('Enter');
      await page.waitForURL(/#/);
      await page.waitForFunction(() => document.activeElement?.id === location.hash.slice(1));
      const { top } = await page.evaluate(() => document.activeElement.getBoundingClientRect().toJSON());
      assert.ok(top >= 0 && top < 400, `the section is at ${top} px on the ${device}`);
      // Two pages can name a section alike, and then only the path changes.
      await openReady(page, `${base}/docs/ci-cd/index#exit-codes`);
      if (await all.isVisible()) await all.click();
      await page.getByLabel('Search the docs').fill('exit codes');
      const result = page.locator('a[href="/docs/cli/commands#exit-codes"]').first();
      await result.focus();
      await page.keyboard.press('Enter');
      await page.waitForURL(/commands#exit-codes/);
      await page.waitForFunction(() => document.activeElement?.id === 'exit-codes');
      await page.context().close();
    }
  },
  'a link to where the reader already is goes there again': async (browser, base, faults) => {
    for (const device of ['desktop', 'phone']) {
      const page = await open(browser, device, faults);
      const away = () => page.evaluate(() => { window.scrollTo({ top: 3000, behavior: 'instant' }); return new Promise((next) => setTimeout(next, 300)); });
      const arrives = () => page.waitForFunction(() => {
        const { top } = document.getElementById(location.hash.slice(1)).getBoundingClientRect();
        return top >= 0 && top < 400 && document.activeElement?.id === location.hash.slice(1);
      });
      await openReady(page, `${base}/docs/quick-start#catch-a-change`);
      await away();
      const all = page.getByRole('button', { name: /^All \d+ articles/ });
      if (await all.isVisible()) await all.click();
      await page.getByLabel('Search the docs').fill('catch a change');
      await page.locator('a[href="/docs/quick-start#catch-a-change"]').first().click();
      await arrives();
      await away();
      const contents = page.getByRole('button', { name: 'On this page' });
      if (await contents.isVisible()) await contents.click();
      await page.locator('a[href="#catch-a-change"]').last().click();
      await arrives();
      await openReady(page, `${base}/pricing`);
      await away();
      await page.getByRole('contentinfo').getByRole('link', { name: 'Pricing' }).click();
      await page.waitForFunction(() => scrollY === 0);
      // R-1408: the skip link leaves its `#` in the address, and the same link has to bring the keyboard along.
      await openReady(page, `${base}/pricing`);
      await page.keyboard.press('Tab');
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => location.hash === '#main-content');
      await page.getByRole('contentinfo').getByRole('link', { name: 'Pricing' }).focus();
      await page.keyboard.press('Enter');
      // The page may still be on its way to the footer, which leaves it a few pixels from the top.
      await page.waitForFunction(() => scrollY < 20 && !location.hash && document.activeElement?.tagName === 'H1');
      await openReady(page, `${base}/docs/quick-start`);
      await away();
      if (await contents.isVisible()) await contents.click();
      await page.locator('a[href="#catch-a-change"]').last().click();
      await page.waitForFunction(() => location.hash === '#catch-a-change');
      await page.goBack();
      await page.waitForFunction(() => !location.hash && scrollY > 2400 && document.activeElement?.tagName !== 'H1');
      await page.context().close();
    }
  },
  'another page does not scroll into place': async (browser, base, faults) => {
    const page = await open(browser, 'desktop', faults, { reducedMotion: 'no-preference' });
    await page.goto(base);
    await page.evaluate(() => {
      window.seen = [];
      const note = () => { window.seen.push([location.pathname, Math.round(scrollY)]); requestAnimationFrame(note); };
      requestAnimationFrame(note);
    });
    const places = (path) => page.evaluate((at) => {
      const seen = window.seen.splice(0).filter(([pathname]) => pathname === at).map(([, y]) => y);
      return new Set(seen).size;
    }, path);
    await page.getByRole('contentinfo').getByRole('link', { name: 'Terms' }).click();
    await page.waitForURL(/\/terms/);
    await page.waitForTimeout(700);
    assert.equal(await page.evaluate(() => scrollY), 0);
    // The place of the old page can be there for a moment.
    assert.ok(await places('/terms') <= 2, 'the page scrolls to its top');
    await page.goBack();
    await page.waitForTimeout(700);
    assert.ok(await page.evaluate(() => scrollY) > 500, 'Back leads to where one was');
    assert.ok(await places('/') <= 2, 'the page scrolls to where one was');

    // R-1282
    await page.getByRole('link', { name: 'What is different' }).click();
    await page.waitForURL(/#/);
    await page.waitForTimeout(700);
    const { pathname } = new URL(page.url());
    assert.ok(await page.evaluate(() => scrollY) > 500, 'a link to a section leads there');
    assert.ok(await places(pathname) <= 3, 'the page scrolls to its section');
  },
  'Back leads to where one was after a link within the page': async (browser, base, faults) => {
    const page = await open(browser, 'desktop', faults);
    await page.goto(`${base}/docs/cli/configuration`);
    await page.locator('.fg-docs-toc').getByRole('link', { name: 'Pages behind a login' }).click();
    await page.waitForURL(/#/);
    await page.waitForTimeout(300);
    await page.mouse.wheel(0, -1500);
    await page.waitForTimeout(300);
    const before = await page.evaluate(() => scrollY);
    await page.locator('.fg-docs-nav').getByRole('link', { name: 'Quick start' }).click();
    await page.waitForURL(/quick/);
    await page.waitForTimeout(300);
    await page.goBack();
    await page.waitForTimeout(500);
    assert.equal(await page.evaluate(() => scrollY), before);
  },
  'what is chosen shows in a contrast theme': async (browser, base, faults) => {
    const page = await open(browser, 'desktop', faults, { forcedColors: 'active' });
    await page.goto(base);
    const looks = await page.getByRole('tab').evaluateAll((tabs) => tabs.map((tab) => getComputedStyle(tab).backgroundColor));
    assert.equal(new Set(looks).size, 2);
    // R-1077: and so does the focus on it.
    await page.getByRole('tab', { selected: true }).focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    assert.ok(await page.getByRole('tab', { selected: true }).evaluate((el) => {
      const { outlineColor, backgroundColor } = getComputedStyle(el);
      return el.matches(':focus-visible') && outlineColor !== backgroundColor && outlineColor === getComputedStyle(el).color;
    }));
    // R-1080
    await page.goto(`${base}/brand`);
    const swatches = await page.locator('.fg-colors li > span:first-child').evaluateAll((all) => all.map((el) => getComputedStyle(el).backgroundColor));
    assert.ok(new Set(swatches).size > 3, 'the colors of /brand are empty');
    await page.goto(`${base}/docs/quick-start`);
    for (const link of await page.locator('.fg-drawer li a[aria-current]:visible').all()) {
      const [color, system] = await link.evaluate((el) => {
        const probe = document.body.appendChild(document.createElement('i'));
        probe.style.cssText = 'forced-color-adjust: none; color: HighlightText';
        return [getComputedStyle(el).color, getComputedStyle(probe).color];
      });
      assert.equal(color, system);
    }
  },
  'each frame of the strip is in view while it has the focus': async (browser, base, faults) => {
    for (const width of [320, 430, 768]) {
      const page = await open(browser, 'phone', faults, { viewport: { width, height: 844 } });
      await page.goto(base);
      const frames = page.locator('.fg-strip .fg-frame');
      await frames.first().focus();
      for (let i = 0; i < await frames.count(); i++) {
        const { left, right, size } = await page.locator('.fg-frame:focus').evaluate((el) => ({ ...el.getBoundingClientRect().toJSON(), size: el.getBoundingClientRect().width }));
        assert.ok(left >= 0 && (right <= width || size > width), `frame ${i + 1} at ${width}px goes from ${left} to ${right}`);
        await page.keyboard.press('Tab');
      }
      await page.context().close();
    }
  },
  'the footer is easy to tap on a wide tablet': async (browser, base, faults) => {
    const page = await open(browser, 'phone', faults, { viewport: { width: 1180, height: 820 }, hasTouch: true, isMobile: true });
    await page.goto(base);
    const heights = await page.locator('.fg-footer li a').evaluateAll((all) => all.map((el) => el.getBoundingClientRect().height));
    assert.ok(heights.length > 5 && Math.min(...heights) >= 43.5, `a link in the footer is ${Math.min(...heights)}px high`);
  },
  'the focus on the comparison shows on a white screenshot': async (browser, base, faults) => {
    for (const colorScheme of ['light', 'dark']) {
      const page = await open(browser, 'desktop', faults, { colorScheme });
      await page.goto(base);
      await page.locator('.fg-split input').focus();
      await page.keyboard.press('ArrowRight');
      const ring = await page.locator('.fg-split-seam i').evaluate((el) => getComputedStyle(el).outlineColor.match(/[\d.]+/g).slice(0, 3).map(Number));
      assert.ok(Math.max(...ring) < 90, `the ring is ${ring} in ${colorScheme}`);
      await page.context().close();
    }
  },
  'larger text spacing (WCAG 1.4.12) lets no number cover the text beside it': async (browser, base, faults) => {
    for (const width of [1024, 1280]) {
      const page = await open(browser, 'desktop', faults, { viewport: { width, height: 800 } });
      await page.goto(base);
      await page.addStyleTag({ content: '* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; }' });
      const cut = await page.locator('.fg-tested dt').evaluateAll((all) => all.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent));
      assert.deepEqual(cut, [], `wider than its column at ${width}px`);
      await page.context().close();
    }
  },
  'the handle of the comparison is in view while it has the focus': async (browser, base, faults) => {
    for (const [width, height] of [[390, 844], [427, 267], [320, 256]]) {
      const page = await open(browser, 'phone', faults, { viewport: { width, height } });
      await page.goto(base, { waitUntil: 'networkidle' });
      for (let i = 0; i < 40 && !(await page.locator('.fg-split input:focus').count()); i++) await page.keyboard.press('Tab');
      await page.waitForFunction(() => {
        const handle = document.querySelector('.fg-split:has(input:focus) i')?.getBoundingClientRect();
        // With the ring around it.
        return handle && handle.top >= 5 && handle.bottom <= innerHeight - 5;
      }, undefined, { timeout: 5000 }).catch(() => assert.fail(`the handle is not in view at ${width}x${height}`));
      await page.context().close();
    }
  },
  'a frame that is cut off can be tapped': async (browser, base, faults) => {
    const page = await open(browser, 'phone', faults, { hasTouch: true });
    await page.goto(base, { waitUntil: 'networkidle' });
    const frames = page.locator('.fg-strip .fg-frame');
    for (let i = 1; i < await frames.count(); i++) {
      // 24 px of the frame show at the right edge.
      const y = await frames.nth(i).evaluate((el) => {
        const strip = el.closest('.fg-strip');
        strip.scrollLeft += el.getBoundingClientRect().left - innerWidth + 24;
        const { left, top, height } = el.getBoundingClientRect();
        return Math.abs(left - innerWidth + 24) < 2 ? top + height / 2 : 0;
      });
      if (!y) continue;
      await page.touchscreen.tap(page.viewportSize().width - 12, y);
      await page.waitForFunction((n) => document.querySelectorAll('.fg-strip .fg-frame')[n].getAttribute('aria-pressed') === 'true', i, { timeout: 2000 });
    }
  },
  'a frame with the focus stays in view when the scripts arrive': async (browser, base, faults) => {
    const page = await open(browser, 'phone', faults, { viewport: { width: 430, height: 844 } });
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    await page.route(/\.js(\?|$)/, async (route) => { await held; await route.continue(); });
    await page.goto(base, { waitUntil: 'commit' });
    const first = page.locator('.fg-strip .fg-frame').first();
    await first.focus();
    release();
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(500);
    const box = await first.boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= 430, `the first frame goes from ${box.x} to ${box.x + box.width}`);
  },
  'a printed page has dark text and no buttons': async (browser, base, faults) => {
    const page = await open(browser, 'desktop', faults, { colorScheme: 'dark' });
    for (const path of ['', '/comparisons', '/docs/quick-start', '/docs/guides/github-actions']) {
      await page.goto(base + path);
      await page.emulateMedia({ media: 'print' });
      const pale = await page.evaluate(() => {
        const context = document.createElement('canvas').getContext('2d');
        return [...document.querySelectorAll('main *, footer *')].filter((el) => {
          if (!el.checkVisibility() || el.closest('.fg-split, .fg-ring, .fg-btn, svg, .fg-sr-only') || ![...el.childNodes].some((node) => node.nodeType === 3 && node.data.trim())) return false;
          context.fillStyle = '#fff';
          context.fillRect(0, 0, 1, 1);
          context.fillStyle = getComputedStyle(el).color;
          context.fillRect(0, 0, 1, 1);
          const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
          return 0.21 * r + 0.72 * g + 0.07 * b > 130;
        }).map((el) => `${el.className}: ${el.textContent.slice(0, 40)}`);
      });
      assert.deepEqual(pale, [], path);
      assert.equal(await page.locator('.fg-copy:visible, .fg-nav-toggle:visible').count(), 0);
      // The width of an A4 sheet: nothing is cut off at its edge, and no tool is left out.
      await page.setViewportSize({ width: 718, height: 1000 });
      const cut = await page.evaluate(() => [...document.querySelectorAll('pre, .fg-matrix')].filter((el) => el.scrollWidth > el.clientWidth + 1 || el.getBoundingClientRect().right > innerWidth + 1).map((el) => el.textContent.slice(0, 40)));
      assert.deepEqual(cut, [], path);
      if (path === '/comparisons') assert.equal(await page.locator('.fg-matrix thead th:visible').count(), await page.locator('.fg-matrix thead th').count());
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.emulateMedia({ media: 'screen' });
    }
  },
  'the menu reaches its last link in a low window': async (browser, base, faults) => {
    for (const viewport of [{ width: 568, height: 320 }, { width: 320, height: 256 }]) {
      const page = await open(browser, 'phone', faults, { viewport });
      await page.goto(base);
      await page.getByRole('button', { name: 'Menu' }).click();
      const last = page.locator('.fg-nav-menu a').last();
      await last.focus();
      const box = await last.boundingBox();
      assert.ok(box.y >= 0 && box.y + box.height <= viewport.height + 1, `the last link ends at ${box.y + box.height} of ${viewport.height}px`);
      await page.keyboard.press('Tab');
      await last.waitFor({ state: 'hidden' });
      assert.ok(await page.evaluate(() => document.activeElement?.closest('main')), 'Tab goes on from the menu into the page');
      await page.context().close();
    }
  },
  'nothing leaves a phone with larger text': async (_browser, base, faults) => {
    // The size is set in the browser, as a person does it: media queries do not follow a size set in the page.
    for (const [size, pixels] of [['100%', 16], ['130%', 21], ['150%', 24], ['200%', 32]]) {
      const browser = await chromium.launch({ args: [`--blink-settings=defaultFontSize=${pixels}`] });
      const page = await open(browser, 'phone', faults);
      for (const path of ['', '/docs/quick-start', '/docs/cli/configuration', '/pricing', '/comparisons', '/privacy']) {
        await page.goto(base + path);
        const moved = await page.evaluate(() => [...document.querySelectorAll('.fg-nowrap')].filter((el) => {
          if (!el.checkVisibility()) return false;
          const range = document.createRange();
          range.selectNodeContents(el);
          return range.getBoundingClientRect().left < el.getBoundingClientRect().left - 1;
        }).map((el) => el.textContent));
        assert.deepEqual(moved, [], `${path || '/'} at ${size}: printed over the word before`);
        const right = await page.getByRole('button', { name: 'Menu' }).evaluate((el) => el.getBoundingClientRect().right - innerWidth);
        assert.ok(right <= 0, `${path || '/'} at ${size}: Menu ends ${right} px outside`);
        const lost = await page.evaluate(() => [...document.querySelectorAll('.fg-term pre')].filter((pre) => {
          if (!pre.checkVisibility()) return false;
          pre.scrollLeft = pre.scrollWidth;
          return [...pre.querySelectorAll('.fg-term-row')].some((row) => row.lastElementChild?.getBoundingClientRect().right > pre.getBoundingClientRect().right + 1);
        }).length);
        assert.equal(lost, 0, `${path || '/'} at ${size}: the end of the output cannot be reached`);
        const sideways = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        assert.ok(sideways <= 0, `${path || '/'} at ${size} scrolls ${sideways} px sideways`);
      }
      await browser.close();
    }
  },
  'everything can be read without a script': async (browser, base) => {
    // Its own list of faults, because scripts that do not load are the point here.
    const page = await open(browser, 'phone', [], { javaScriptEnabled: false });
    await page.goto(base);
    assert.equal(await page.locator('[role=tabpanel]:visible').count(), 4);
    assert.equal(await page.locator('.fg-copy:visible, .fg-theme:visible').count(), 0);
    await page.goto(`${base}/comparisons`);
    assert.equal(await page.locator('.fg-matrix thead tr').first().locator('> :visible').count(), 7);
    for (const width of [320, 390, 640, 900, 1000]) {
      await page.setViewportSize({ width, height: 800 });
      const columns = await page.locator('.fg-matrix thead tr').first().locator('> *').evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().width));
      assert.ok(Math.min(...columns) >= 95, `the columns are ${columns.map(Math.round)} px wide at ${width} px`);
      const [sheet, head, group] = await Promise.all(['.fg-matrix-sheet table, table.fg-matrix', '.fg-matrix thead th', '.fg-matrix .fg-matrix-group'].map((name) => page.locator(name).first().boundingBox()));
      assert.ok(head.y - sheet.y < 2 && head.y + head.height <= group.y + 1, `the header covers the first heading at ${width} px`);
    }
  },
  'every tool fits next to ours on the smallest phone': async (browser, base, faults) => {
    const page = await open(browser, 'narrow', faults);
    await page.goto(`${base}/comparisons`);
    const pick = page.locator('.fg-matrix-pick select');
    for (const value of await pick.locator('option').evaluateAll((options) => options.map((option) => option.value))) {
      await pick.selectOption(value);
      const cut = await page.locator('.fg-matrix .fg-mark').evaluateAll((marks) =>
        marks.filter((mark) => mark.checkVisibility() && mark.scrollWidth > mark.clientWidth).map((mark) => mark.textContent));
      assert.deepEqual(cut, [], value);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320, value);
    }
  },
  'the lists of the docs are large enough for a finger on a wide tablet': async (browser, base, faults) => {
    const page = await open(browser, 'desktop', faults, { hasTouch: true, isMobile: true });
    await page.goto(`${base}/docs/quick-start`);
    const heights = await page.locator('.fg-drawer li a:visible').evaluateAll((links) => links.map((link) => link.getBoundingClientRect().height));
    assert.ok(heights.length > 20 && Math.min(...heights) >= 44, `${heights.length} links, lowest ${Math.min(...heights)}`);
  },
  'the terminal shows whole lines on the smallest phone': async (browser, base, faults) => {
    const page = await open(browser, 'narrow', faults);
    for (const path of ['/', '/docs/quick-start']) {
      await page.goto(base + path);
      // Until the typeface is there, another one is a little wider.
      await page.evaluate(() => document.fonts.ready.then(() => null));
      assert.deepEqual(await page.locator('.fg-term-row').evaluateAll((rows) =>
        rows.filter((row) => row.scrollWidth > row.clientWidth).map((row) => row.textContent)), [], path);
    }
  },
  'the menu on a phone opens, closes with Escape and leads to the docs': async (browser, base, faults) => {
    const page = await open(browser, 'phone', faults);
    await page.goto(base);
    const button = page.getByRole('button', { name: /menu/i });
    await button.click();
    const docs = page.getByRole('link', { name: 'Docs', exact: true }).first();
    await docs.waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    await docs.waitFor({ state: 'hidden' });
    await button.click();
    await docs.click();
    await page.waitForURL(/\/docs/);
    await page.getByRole('heading', { level: 1 }).waitFor();
  },
  'the theme can be chosen and is kept': async (browser, base, faults) => {
    const page = await open(browser, 'desktop', faults, { colorScheme: 'light' });
    await page.goto(base);
    const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    const light = await background();
    await page.getByRole('radio', { name: 'Dark' }).check();
    assert.notEqual(await background(), light);
    const dark = await background();
    await page.reload();
    assert.equal(await background(), dark);
  },
  'the first command can be copied': async (browser, base, faults) => {
    const page = await open(browser, 'desktop', faults, { permissions: ['clipboard-read', 'clipboard-write'] });
    await openReady(page, base);
    await page.getByRole('button', { name: /^Copy/ }).first().click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'npx -p @frontguard/cli frontguard init --ci');
    await openReady(page, `${base}/docs/quick-start`);
    await page.getByRole('button', { name: 'Copy article content' }).click();
    await page.getByText('Copied').first().waitFor();
    const article = await page.evaluate(() => navigator.clipboard.readText());
    assert.match(article, /^\$ npx -p @frontguard\/cli frontguard init --ci$/m);
    assert.match(article, /Route.*\n +─+\n/, 'the lines of a table in the terminal follow each other');
  },
  'a change in the sample report can be kept, which gives the command for it': async (browser, base, faults) => {
    const page = await open(browser, 'desktop', faults);
    await page.goto(`${base}/sample-report/`);
    for (const key of ['a', 'a', 'a', 'x']) await page.keyboard.press(key);
    await page.getByRole('heading', { name: 'That’s everything reviewed' }).waitFor();
    assert.match(await page.locator('#next-steps .cmd pre').first().textContent(), /frontguard review .*--confirm-baselines/);
  },
  'the text of the docs is in the page, but only docs pages load all of it': async (browser, base, faults) => {
    const lastArticle = 'It is not in any app store or marketplace yet.';
    const html = await (await fetch(`${base}/docs/distribution`)).text();
    assert.ok(html.includes(lastArticle), 'a page without JavaScript has the whole article');

    const page = await open(browser, 'desktop', faults);
    const scripts = [];
    page.on('response', (response) => response.url().endsWith('.js') && scripts.push(response.text().catch(() => '')));
    const withDocs = async () => (await Promise.all(scripts)).filter((text) => text.includes(lastArticle)).length;
    await page.goto(base, { waitUntil: 'networkidle' });
    assert.equal(await withDocs(), 0, 'the homepage loads the text of every article');
    await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Docs' }).click();
    await page.getByRole('searchbox', { name: 'Search the docs' }).fill('marketplace');
    // R-1101: the button that goes leaves the focus in the search.
    await page.getByRole('button', { name: 'Show all' }).press('Enter');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Search the docs');
    await page.getByRole('searchbox', { name: 'Search the docs' }).fill('marketplace');
    await page.getByRole('link', { name: 'Where to find Frontguard' }).first().click();
    await page.waitForURL(/\/docs\/distribution/);
    await page.locator('article').getByText(lastArticle).waitFor();
    assert.match(await page.title(), /^Where to find Frontguard/);
    assert.equal(await withDocs(), 1, 'the docs come in one file');
  },
  // R-1133
  'the homepage draws nothing on pictures that are not there': async (browser, base, faults) => {
    const page = await open(browser, 'desktop', faults);
    let go;
    const held = new Promise((done) => { go = done; });
    const pictures = (url) => /\.(webp|png)/.test(url.pathname);
    let run;
    const script = new Promise((done) => { run = done; });
    await page.route(pictures, async (route) => { await held; await route.continue(); });
    await page.route(/\.js$/, async (route) => { await script; await route.continue(); });
    await page.goto(base, { waitUntil: 'commit' });
    // R-1148: also before the script is there.
    await page.locator('.fg-split-seam').waitFor({ state: 'attached' });
    assert.equal(await page.locator('.fg-split-seam').isVisible(), false);
    run();
    await page.locator('.fg-split[data-pictures=waiting]').waitFor();
    for (const mark of ['.fg-split-seam', '.fg-split .fg-ring', '.fg-strip .fg-ring']) assert.equal(await page.locator(mark).first().isVisible(), false, mark);
    go();
    await page.locator('.fg-split .fg-ring').waitFor();
    await page.locator('.fg-strip .fg-ring').first().waitFor();
    await page.unroute(pictures);
    // One that fails does not take the others with it.
    await page.route(/frame-home-390/, (route) => route.abort('aborted'));
    await page.reload();
    await page.waitForFunction(() => document.querySelectorAll('.fg-frame-shot[data-pictures=failed]').length === 1);
    await page.locator('.fg-strip .fg-ring').first().waitFor();
    assert.equal(await page.locator('.fg-strip img:visible').count(), 7);
    // R-1157: a script that never comes takes no marks with it.
    await page.unroute(/frame-home-390/);
    const isScript = (url) => url.pathname.endsWith('.js');
    await page.route(isScript, (route) => route.abort('aborted'));
    await page.reload();
    assert.equal(await page.locator('.fg-split-seam').isVisible(), false);
    for (const mark of ['.fg-split-seam', '.fg-split .fg-ring', '.fg-strip .fg-ring']) await page.locator(mark).first().waitFor({ timeout: 12_000 });
    await page.unroute(isScript);
    await page.route(pictures, (route) => route.abort('aborted'));
    await page.reload();
    await page.getByText('The pictures did not load.').waitFor();
  },
  // R-1134
  'a table of commands fits a small phone with the text spacing that a person sets': async (browser, base, faults) => {
    const page = await open(browser, 'phone', faults, { viewport: { width: 320, height: 568 } });
    await page.goto(`${base}/docs/cli/commands`);
    await page.addStyleTag({ content: '* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; }' });
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('.fg-table')].filter((el) => el.scrollWidth > el.clientWidth).length), 0);
  },
  // R-1121
  'the printed brand page shows each color and its code': async (browser, base, faults) => {
    const page = await open(browser, 'desktop', faults);
    await page.goto(`${base}/brand`);
    await page.emulateMedia({ media: 'print' });
    const dark = await page.evaluate(() => [...document.querySelectorAll('.fg-colors li > span:first-child, .fg-lockups > .film')].filter((el) => getComputedStyle(el).printColorAdjust !== 'exact' || getComputedStyle(el).backgroundColor === 'rgba(0, 0, 0, 0)').length);
    assert.equal(dark, 0);
    assert.ok(await page.getByText('#e8862e').first().isVisible());
  },
  'an address that does not exist says so and leads back': async (browser, base, faults) => {
    const page = await open(browser, 'phone', faults);
    const response = await page.goto(`${base}/no-such-page`);
    assert.equal(response.status(), 404);
    // The browser reports the 404 itself.
    faults.splice(0);
    await page.locator('main a').first().click();
    await page.waitForURL((url) => url.pathname !== '/no-such-page');
  },
};

async function checkJourneys(browser, base) {
  await Promise.all(Object.entries(JOURNEYS).map(async ([name, journey]) => {
    const faults = [];
    await journey(browser, base, faults).catch((error) => faults.push(error.message));
    problems.push(...faults.map((fault) => `${name}: ${fault}`));
  }));
}

const browser = await chromium.launch();
try {
  const [count, large] = await withSite(4310, async (base) => {
    await checkJourneys(browser, base);
    const large = await checkLargeText(base);
    return [await checkPages(browser, base), large];
  });
  if (problems.length > 0) {
    console.error(problems.join('\n'));
    process.exitCode = 1;
  } else console.log(`${count} page views in light and dark, ${large} with large text, and ${Object.keys(JOURNEYS).length} journeys. Nothing wrong.`);
} finally {
  await browser.close();
}
