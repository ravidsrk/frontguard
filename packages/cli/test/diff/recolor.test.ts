import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { PNG } from 'pngjs';
import { compareScreenshot } from '../../src/diff/pixel.js';
import { compareConsecutiveFrames } from '../../src/render/stability.js';
import { compareImages } from '../../../playwright/src/diff.js';
import type { DiffResult } from '../../src/core/types.js';

type Rect = [x: number, y: number, width: number, height: number, color: [number, number, number]];

/** A white picture of 200 by 200 with colored rectangles. */
function picture(...rects: Rect[]): Buffer {
  const png = new PNG({ width: 200, height: 200 });
  png.data.fill(255);
  for (const [left, top, width, height, color] of rects) {
    for (let y = top; y < top + height; y++) {
      for (let x = left; x < left + width; x++) png.data.set(color, (y * 200 + x) * 4);
    }
  }
  return PNG.sync.write(png);
}

const compare = (before: Buffer, after: Buffer, threshold = 0.1): DiffResult =>
  compareScreenshot(
    {
      route: { path: '/' }, viewport: 200, browser: 'chromium', buffer: after,
      domSnapshot: '', consoleErrors: [], timestamp: 0, duration: 0,
    },
    before,
    threshold,
  );

describe('a color that pixelmatch tolerates', () => {
  const colors: [string, [number, number, number], [number, number, number]][] = [
    ['white to light gray', [255, 255, 255], [250, 250, 250]],
    ['white to light red', [255, 255, 255], [255, 241, 242]],
    ['blue to indigo', [37, 99, 235], [79, 70, 229]],
    ['blue to dark blue', [37, 99, 235], [29, 78, 216]],
    ['dark gray to black', [17, 24, 39], [10, 10, 20]],
  ];

  it.each(colors)('fails a recolored button: %s', (_name, before, after) => {
    const [a, b] = [picture([40, 40, 60, 24, before]), picture([40, 40, 60, 24, after])];
    const result = compare(a, b);
    expect(result.status).toBe('regression');
    expect(result.diffPercentage).toBeCloseTo((58 * 22 * 100) / 40_000, 0);
    expect(result.looksSame).toBeUndefined();
    expect(result.clusters).toHaveLength(1);
    const { bbox } = result.clusters![0]!;
    expect(Math.abs(bbox.x - 40)).toBeLessThanOrEqual(1);
    expect(Math.abs(bbox.width - 60)).toBeLessThanOrEqual(2);
    expect(compareImages(a, b, 0.1).passed).toBe(false);
  });

  it('counts next to a difference that pixelmatch does see', () => {
    const dot: Rect = [5, 5, 3, 3, [0, 0, 0]];
    const result = compare(picture([40, 40, 60, 24, [37, 99, 235]]), picture(dot, [40, 40, 60, 24, [29, 78, 216]]));
    expect(result.status).toBe('regression');
    expect(result.clusters).toHaveLength(2);
  });

  it('lists a border, and fails it over the limit', () => {
    const border = (color: [number, number, number]): Buffer =>
      picture([20, 20, 150, 1, color], [20, 120, 150, 1, color], [20, 20, 1, 101, color], [169, 20, 1, 101, color]);
    const [a, b] = [border([229, 231, 235]), border([209, 213, 219])];
    expect(compare(a, b, 0.1).status).toBe('changed');
    expect(compare(a, b, 0.001).status).toBe('regression');
    expect(compareImages(a, b, 0.001).passed).toBe(false);
  });

  it.each([1, 2, 3])('ignores a step of %i, which another machine may draw', (step) => {
    const color = 255 - step;
    const [a, b] = [picture(), picture([0, 0, 200, 200, [color, color, color]])];
    expect(compare(a, b, 0).status).toBe('pass');
    expect(compareImages(a, b, 0).passed).toBe(true);
  });

  it('ignores a speck', () => {
    expect(compare(picture(), picture([40, 40, 4, 4, [245, 245, 245]]), 0).status).toBe('pass');
  });

  it('waits for a color that still fades', () => {
    expect(compareConsecutiveFrames(picture(), picture([0, 0, 200, 100, [247, 247, 247]])).settled).toBe(false);
  });
});

describe('a page drawn by a browser', () => {
  let browser: Browser;
  let page: Page;
  beforeAll(async () => {
    browser = await chromium.launch();
    page = await browser.newPage({ viewport: { width: 900, height: 600 } });
  });
  afterAll(() => browser?.close());

  const draw = async (css = ''): Promise<Buffer> => {
    await page.setContent(`<style>body{margin:0;font:16px/1.5 sans-serif;color:#1f2937;background:#fff}
      .card{width:380px;margin:20px;padding:20px;border:1px solid #e5e7eb;border-radius:12px;box-shadow:0 10px 25px rgba(0,0,0,.15)}
      .hero{height:120px;background:linear-gradient(135deg,#667eea,#764ba2)}h1{font-size:64px;font-weight:200}
      ${css}</style><h1>Hilt 147</h1><div class="card"><p>Some text on a card, which is long enough to wrap.</p>
      <div class="hero"></div></div>`);
    return page.screenshot({ fullPage: true });
  };

  it('finds no color change in text that moved by a part of a pixel', async () => {
    const before = await draw();
    for (const x of [0.1, 0.2, 0.3]) {
      const after = await draw(`h1,p{position:relative;left:${x}px}`);
      const [a, b] = [PNG.sync.read(before), PNG.sync.read(after)];
      const { markRecolored } = await import('../../src/diff/recolor.js');
      expect(markRecolored(a, b, new PNG({ width: a.width, height: a.height }))).toBe(0);
    }
  });

  it.each([
    ['page background', 'body{background:#fafafa}'],
    ['gradient', '.hero{background:linear-gradient(135deg,#6f86ee,#7f53ab)}'],
    ['shadow', '.card{box-shadow:0 10px 25px rgba(0,0,0,.25)}'],
  ])('fails another %s', async (_name, css) => {
    expect(compare(await draw(), await draw(css)).status).toBe('regression');
  });

  const icon = (color: string, width = 2): string =>
    `<svg width="24" height="24" fill="none" stroke="${color}" stroke-width="${width}"><circle cx="12" cy="12" r="9"/><path d="M8 12l3 3 5-6"/></svg>`;
  const html = async (body: string): Promise<Buffer> => {
    await page.setContent(`<body style="font:16px sans-serif">${body}`);
    return page.screenshot();
  };
  const colors: [string, string, string][] = [
    ['blue', '#2563eb', '#4f46e5'],
    ['red', '#dc2626', '#e11d48'],
    ['amber', '#f59e0b', '#eab308'],
    ['gray', '#374151', '#52525b'],
  ];
  const thin: [string, (color: string) => string][] = [
    ['icon', (color) => icon(color)],
    ['icon on a dark page', (color) => `<div style="background:#0f172a">${icon(color)}</div>`],
    ['dot', (color) => `<span style="display:inline-block;width:6px;height:6px;border-radius:50%;background:${color}"></span> Online`],
    ['outline button', (color) => `<button style="border:1px solid ${color};border-radius:6px;background:#fff;width:70px;height:32px">Save</button>`],
    ['link', (color) => `<a style="color:${color}">Forgot your password?</a>`],
  ];
  it.each(thin.flatMap(([name, draws]) => colors.map(([color, before, after]) => [name, color, draws(before), draws(after)])))(
    'lists a new color and never fails it: %s, %s',
    async (_name, _color, before, after) => {
      const [a, b] = [await html(before!), await html(after!)];
      for (const threshold of [0.1, 0]) {
        const result = compare(a, b, threshold);
        expect(result.status).toBe('changed');
        expect(result.clusters!.length).toBeGreaterThan(0);
        const inPlugin = compareImages(a, b, threshold);
        expect(inPlugin.passed).toBe(true);
        expect(inPlugin.clusters.length).toBeGreaterThan(0);
      }
    },
  );

  it('does not take an icon that was moved or made thicker by a hair for a new color', async () => {
    const { markThinRecolored } = await import('../../src/diff/recolor.js');
    const move = (y: number): string => `<div style="position:relative;top:10px;transform:translate(0,${y}px)">${icon('#2563eb')}</div>`;
    for (const [before, after] of [[move(0), move(0.3)], [icon('#2563eb'), icon('#2563eb', 2.2)]]) {
      const [a, b] = [PNG.sync.read(await html(before!)), PNG.sync.read(await html(after!))];
      expect(a.data.equals(b.data)).toBe(false);
      expect(markThinRecolored(a, b, new PNG({ width: a.width, height: a.height }))).toBe(0);
    }
  });
});
