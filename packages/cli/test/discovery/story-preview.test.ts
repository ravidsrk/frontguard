/**
 * Hosted Ladle and Histoire previews keep the base directory, and a
 * browser can see the selected story before a capture would run.
 */
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { joinStoryUrl, pageUrl } from '../../src/discovery/story-url.js';
import { histoireSandboxPath } from '../../src/discovery/histoire.js';
import { ladlePreviewPath } from '../../src/discovery/ladle.js';

const LADLE_STORY = 'control--first';
const HISTOIRE_STORY = 'src-components-button-story-vue';
const HISTOIRE_VARIANT = 'primary';

function pageFor(url: URL): string | null {
  if (url.pathname === '/components/' && url.searchParams.get('story') === LADLE_STORY) {
    return '<!doctype html><html><body><h1 data-storyloaded>First</h1></body></html>';
  }
  if (
    url.pathname === '/components/__sandbox.html' &&
    url.searchParams.get('storyId') === HISTOIRE_STORY &&
    url.searchParams.get('variantId') === HISTOIRE_VARIANT
  ) {
    return '<!doctype html><html><body><h1 data-storyloaded>Primary</h1></body></html>';
  }
  return null;
}

describe('pageUrl', () => {
  it.each([
    // The route is below the path of baseUrl, with or without a last slash.
    ['https://example.com/shop/', '/cart', 'https://example.com/shop/cart'],
    ['https://example.com/shop', '/cart?a=1#b', 'https://example.com/shop/cart?a=1#b'],
    ['https://example.com/shop/', '/', 'https://example.com/shop/'],
    ['https://example.com/shop', '/', 'https://example.com/shop'],
    ['https://example.com/shop', '/?page=2', 'https://example.com/shop?page=2'],
    ['https://example.com/shop/index.html', '/cart', 'https://example.com/shop/cart'],
    // A route with the whole path stays as it is.
    ['https://example.com/shop/', '/shop/cart', 'https://example.com/shop/cart'],
    ['https://example.com/shop/', '/shop', 'https://example.com/shop'],
    // Only a whole part of the path counts.
    ['https://example.com/shop', '/shopping', 'https://example.com/shop/shopping'],
    // Without a path nothing changes.
    ['https://example.com', '/', 'https://example.com/'],
    ['https://example.com/index.html', '/cart', 'https://example.com/cart'],
  ])('opens on %s the route %s at %s', (base, path, url) => {
    expect(pageUrl(base, path, 'config')).toBe(url);
    expect(pageUrl(base, path, 'filesystem')).toBe(url);
  });

  it('keeps what the crawler read from the address', () => {
    expect(pageUrl('https://example.com/shop/', '/other', 'crawl')).toBe('https://example.com/other');
  });

  const base = 'https://example.com/components';

  it('keeps the directory of a hosted Storybook, Ladle or Histoire, and leaves other routes on new URL', () => {
    expect(pageUrl(base, '/?story=control--first&mode=preview', 'ladle')).toBe(
      `${base}/?story=control--first&mode=preview`,
    );
    expect(pageUrl(base, '/__sandbox.html?storyId=button&variantId=primary', 'histoire')).toBe(
      `${base}/__sandbox.html?storyId=button&variantId=primary`,
    );
    expect(pageUrl(`${base}?a=1#/x`, '/?story=a', 'ladle')).toBe(`${base}/?story=a`);
    expect(pageUrl(base, '/iframe.html?id=button--primary', 'storybook')).toBe(
      `${base}/iframe.html?id=button--primary`,
    );
  });
});

describe('hosted story preview URLs', () => {
  let server: Server;
  let base: string;
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    server = createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      const html = pageFor(url);
      response.statusCode = html ? 200 : 404;
      response.setHeader('content-type', 'text/html; charset=utf-8');
      response.end(html ?? 'missing');
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('preview server did not bind');
    base = `http://127.0.0.1:${address.port}/components`;
    browser = await chromium.launch();
    page = await browser.newPage();
  }, 30_000);

  afterAll(async () => {
    await page?.close();
    await browser?.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('keeps a Ladle base directory and shows that story', async () => {
    const preview = ladlePreviewPath(LADLE_STORY);
    const captured = joinStoryUrl(base, preview);
    expect(captured).toBe(`${base}/?story=${LADLE_STORY}&mode=preview`);
    expect(new URL(preview, base).href).toBe(`http://127.0.0.1:${new URL(base).port}/?story=${LADLE_STORY}&mode=preview`);

    const response = await page.goto(captured, { waitUntil: 'load' });
    expect(response?.status()).toBe(200);
    await page.waitForSelector('[data-storyloaded]', { state: 'visible' });
    expect(await page.locator('[data-storyloaded]').innerText()).toBe('First');
  });

  it('keeps a Histoire base directory and shows that variant', async () => {
    const preview = histoireSandboxPath(HISTOIRE_STORY, HISTOIRE_VARIANT);
    const captured = joinStoryUrl(base, preview);
    expect(captured).toBe(
      `${base}/__sandbox.html?storyId=${HISTOIRE_STORY}&variantId=${HISTOIRE_VARIANT}`,
    );
    expect(new URL(preview, base).href).not.toContain('/components/');

    const response = await page.goto(captured, { waitUntil: 'load' });
    expect(response?.status()).toBe(200);
    await page.waitForSelector('[data-storyloaded]', { state: 'visible' });
    expect(await page.locator('[data-storyloaded]').innerText()).toBe('Primary');
  });
});
