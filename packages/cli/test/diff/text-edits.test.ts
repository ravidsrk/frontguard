import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page, type PageScreenshotOptions } from 'playwright';
import { compareScreenshot } from '../../src/diff/pixel.js';
import { compareImages } from '../../../playwright/src/diff.js';
import type { DiffResult, ScreenshotResult } from '../../src/core/types.js';

/**
 * Text drawn by a real browser. On a whole page a changed word is a fraction of a percent,
 * and the page's average similarity stays near 1.
 */
describe('text on a page', () => {
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    browser = await chromium.launch();
    page = await browser.newPage({ viewport: { width: 1000, height: 600 } });
  });
  afterAll(() => browser?.close());

  const draw = async (text: string, style: string, clip?: PageScreenshotOptions['clip']): Promise<Buffer> => {
    await page.setContent(
      `<body style="margin:0;font:16px sans-serif;background:#fff"><h1>Shop</h1>
       <p>Some text that stays the same on this page.</p>
       <div style="padding:20px"><span style="${style}">${text}</span></div></body>`,
    );
    return page.screenshot({ clip });
  };
  const compare = (before: Buffer, after: Buffer, threshold: number): DiffResult => {
    const shot: ScreenshotResult = {
      route: { path: '/' }, viewport: 1000, browser: 'chromium', buffer: after,
      domSnapshot: '', consoleErrors: [], timestamp: 0, duration: 0,
    };
    return compareScreenshot(shot, before, threshold);
  };

  const styles = {
    small: 'font-size:14px',
    heading: 'font-size:24px;font-weight:700',
    button: 'font-size:16px;color:#fff;background:#1d4ed8',
  };
  const edits: [string, string][] = [
    ['$19', '$79'], ['Buy', 'Bye'], ['Home', 'Homes'], ['Save', 'Safe'], ['0', 'O'],
    ['Pay before 19 March 2026', 'Pay before 79 March 2026'],
  ];
  const cases = edits.flatMap(([a, b]) => Object.entries(styles).map(([name, css]) => [a, b, name, css] as const));

  it.each(cases)('never passes "%s" that became "%s" (%s)', async (a, b, _name, css) => {
    const [before, after] = [await draw(a, css), await draw(b, css)];
    const within = compare(before, after, 0.1);
    expect(within.diffPercentage).toBeLessThan(1);
    expect(['changed', 'regression']).toContain(within.status);

    // Just over the limit is where the second look can turn a failure into a pass.
    const threshold = within.diffPercentage / 100 / 1.5;
    expect(compare(before, after, threshold).status).toBe('regression');
    expect(compareImages(before, after, threshold).passed).toBe(false);
  });

  it('lists every price in which a round digit became another round one', async () => {
    const passed: string[] = [];
    for (const css of ['12px Arial', '13px Arial', '14px Arial', '700 12px Georgia', '13px monospace', '700 12px monospace', '700 13px monospace']) {
      const shots = new Map<string, Buffer>();
      for (const digit of '0689') shots.set(digit, await draw(`$4${digit}.00 per month`, `font:${css};color:#222`, { x: 0, y: 80, width: 300, height: 120 }));
      for (const [a, before] of shots) {
        for (const [b, after] of shots) {
          if (a < b && compare(before, after, 0.1).status === 'pass') passed.push(`${a}-${b} ${css}`);
        }
      }
    }
    expect(passed).toEqual([]);
  }, 30_000);

  // pixelmatch takes each of these for smoothed edges and reports no difference at all.
  it.each([['3', '8', 'monospace'], ['10.5', '10,5', 'sans-serif'], ['a.', 'a', 'sans-serif']])(
    'sees "%s" that became "%s" in 14 px %s',
    async (a, b, font) => {
      const css = `font:14px ${font}`;
      const [before, after] = [await draw(a, css), await draw(b, css)];
      const result = compare(before, after, 0.1);
      expect(result.status).toBe('changed');
      expect(result.clusters?.length).toBeGreaterThan(0);
      expect(compareImages(before, after, 0).passed).toBe(false);
    },
  );

  it('finds the one edited word among many that only moved by a fraction of a pixel', async () => {
    const rows = (left: string, last: string): string =>
      Array.from({ length: 11 }, (_, i) => `<div style="position:absolute;top:${i * 40}px;left:${left}">Same words again</div>`).join('') +
      `<div style="position:absolute;top:450px;left:0">${last}</div>`;
    const css = 'position:absolute;left:300px;top:20px;width:300px';
    const [before, after] = [await draw(rows('0', 'Il'), css), await draw(rows('.25px', 'li'), css)];
    const threshold = compare(before, after, 0.1).diffPercentage / 100 / 1.5;
    expect(compare(before, after, threshold).ssimOverride).toBeUndefined();
    expect(compareImages(before, after, threshold).ssimOverride).toBeUndefined();
  });

  it('does not take a lighter color for the same text', async () => {
    const result = compare(await draw('Hello world', styles.small), await draw('Hello world', `${styles.small};opacity:.8`), 0.1);
    expect(result.status).toBe('changed');
  });

  it('does not fail text that moved by a fraction of a pixel, also just over the limit', async () => {
    const [before, after] = [
      await draw('Hello world', 'font-size:16px'),
      await draw('Hello world', 'font-size:16px;position:relative;left:0.25px'),
    ];
    const within = compare(before, after, 0.1);
    expect(within.diffPercentage).toBeGreaterThan(0);
    const threshold = within.diffPercentage / 100 / 1.5;
    expect(compare(before, after, threshold)).toMatchObject({ status: 'changed', ssimOverride: true });
    expect(compareImages(before, after, threshold)).toMatchObject({ passed: true, ssimOverride: true });
  });
});
