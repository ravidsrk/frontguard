import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { PNG } from 'pngjs';
import { compareScreenshot } from '../../src/diff/pixel.js';
import { compareImages } from '../../../playwright/src/diff.js';
import type { DiffResult } from '../../src/core/types.js';

/**
 * R-1353: text as most Linux computers draw it, with colored edges. The browser here may draw gray ones, so the
 * text is drawn three times as large, and every third of a pixel becomes its red, green or blue part.
 */
describe('text with colored edges', () => {
  let browser: Browser;
  let page: Page;
  beforeAll(async () => {
    browser = await chromium.launch();
    page = await browser.newPage({ viewport: { width: 500, height: 120 }, deviceScaleFactor: 3 });
  });
  afterAll(() => browser?.close());

  const rgb = (color: string): number[] => [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));

  /** `left` counts in pixels of the finished picture. */
  const draw = async (text: string, { left = 0, color = '#111111', css = 'font-size:16px' } = {}): Promise<Buffer> => {
    await page.setContent(
      `<body style="margin:0;background:#fff;font:16px sans-serif"><p>Some text that stays the same.</p>
       <span style="position:absolute;left:${20 + left}px;top:50px;color:#000;${css}">${text}</span>`,
    );
    const large = PNG.sync.read(await page.screenshot());
    const small = new PNG({ width: large.width / 3, height: large.height / 3 });
    const ink = rgb(color);
    /** How much of a third of a pixel is covered, with the two beside it, as the smoothing of a screen does. */
    const covered = (x: number, y: number): number => {
      let sum = 0;
      for (let dy = 0; dy < 3; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const at = ((y * 3 + dy) * large.width + Math.min(large.width - 1, Math.max(0, x + dx))) * 4;
          sum += 255 - large.data[at + 1]!;
        }
      }
      return sum / 9 / 255;
    };
    for (let y = 0; y < small.height; y++) {
      for (let x = 0; x < small.width; x++) {
        const at = (y * small.width + x) * 4;
        for (let c = 0; c < 3; c++) small.data[at + c] = Math.round(255 + covered(x * 3 + c, y) * (ink[c]! - 255));
        small.data[at + 3] = 255;
      }
    }
    return PNG.sync.write(small);
  };
  const compare = (before: Buffer, after: Buffer, threshold: number): DiffResult =>
    compareScreenshot(
      { route: { path: '/' }, viewport: 500, browser: 'chromium', buffer: after, domSnapshot: '', consoleErrors: [], timestamp: 0, duration: 0 },
      before,
      threshold,
    );

  it('draws them', async () => {
    const { data } = PNG.sync.read(await draw('Hello world'));
    let colored = 0;
    for (let at = 0; at < data.length; at += 4) if (Math.abs(data[at]! - data[at + 2]!) > 30) colored++;
    expect(colored).toBeGreaterThan(100);
  });

  it.each([12, 14, 16])('do not fail when it moved by a third of a pixel, in %i px', async (size) => {
    const css = `font-size:${size}px`;
    const [before, after] = [await draw('Hello world', { css }), await draw('Hello world', { css, left: 0.2 })];
    const { diffPercentage } = compare(before, after, 0.1);
    expect(diffPercentage).toBeGreaterThan(0);
    for (const threshold of [0.1, diffPercentage / 100 / 1.5]) {
      const result = compare(before, after, threshold);
      expect(result).toMatchObject({ status: 'changed', looksSame: true });
      expect(result.windowMax).toBeUndefined();
      expect(compareImages(before, after, threshold).passed).toBe(true);
    }
  });

  it.each([
    ['link', '#2563eb', '#4f46e5'], ['error', '#dc2626', '#e11d48'], ['hint', '#374151', '#52525b'], ['price', '#f59e0b', '#eab308'], ['green', '#15803d', '#166534'],
  ])('is listed in a new color: %s', async (_name, color, next) => {
    for (const css of ['font-size:12px', 'font-size:16px']) {
      const [before, after] = [await draw('Terms of service', { color, css }), await draw('Terms of service', { color: next, css })];
      const result = compare(before, after, 0);
      expect(['changed', 'regression']).toContain(result.status);
      expect(result.clusters!.length).toBeGreaterThan(0);
      expect(compareImages(before, after, 0).clusters.length).toBeGreaterThan(0);
    }
  });

  it.each([['$19', '$79'], ['Buy', 'Bye'], ['Home', 'Homes'], ['Save', 'Safe'], ['Pay before 19 March', 'Pay before 79 March']])(
    'still fails when "%s" became "%s"',
    async (from, to) => {
      for (const css of ['font-size:14px', 'font-size:16px', 'font-size:24px;font-weight:700']) {
        const [before, after] = [await draw(from, { css }), await draw(to, { css, left: 0.1 })];
        const threshold = compare(before, after, 0.1).diffPercentage / 100 / 1.5;
        expect(compare(before, after, threshold).status).toBe('regression');
        expect(compareImages(before, after, threshold).passed).toBe(false);
      }
    },
  );

  it('still fails a strong new color', async () => {
    const [before, after] = [await draw('Payment failed', { color: '#111111' }), await draw('Payment failed', { color: '#dc2626' })];
    const threshold = compare(before, after, 0.1).diffPercentage / 100 / 1.5;
    expect(compare(before, after, threshold).status).toBe('regression');
    expect(compareImages(before, after, threshold).passed).toBe(false);
  });
});
