import { describe, expect, it } from 'vitest';
import { PNG } from 'pngjs';
import { findShift } from '../../src/report/shift.js';

/** A page made of rows: each number is a shade, so a row can be told from the next. */
function pageOf(rows: number[], width = 20): Buffer {
  const png = new PNG({ width, height: rows.length });
  rows.forEach((value, y) => {
    for (let x = 0; x < width; x++) {
      png.data.set([value % 256, value >> 8, x % 7, 255], (y * width + x) * 4);
    }
  });
  return PNG.sync.write(png);
}

const page = Array.from({ length: 100 }, (_, i) => i + 1);

describe('findShift', () => {
  it('finds room that was added, and room that was taken away', () => {
    const taller = pageOf([...page.slice(0, 40), ...Array<number>(24).fill(900), ...page.slice(40)]);
    expect(findShift(pageOf(page), taller)).toEqual({ at: 40, by: 24 });
    expect(findShift(taller, pageOf(page))).toEqual({ at: 40, by: -24 });
  });

  it('still finds it when part of what moved also changed', () => {
    const changed = page.slice(40).map((value, i) => (i < 15 ? value + 500 : value));
    expect(findShift(pageOf(page), pageOf([...page.slice(0, 40), ...Array<number>(8).fill(900), ...changed]))).toEqual({ at: 40, by: 8 });
  });

  it('says nothing when the page is the same, changed in place, or cannot be compared', () => {
    const same = pageOf(page);
    expect(findShift(same, pageOf(page))).toBeNull();
    expect(findShift(same, pageOf(page.map((value) => (value > 50 && value < 70 ? value + 500 : value))))).toBeNull();
    expect(findShift(same, pageOf(page, 30))).toBeNull();
    expect(findShift(same, Buffer.from('not a picture'))).toBeNull();
    expect(findShift(undefined, same)).toBeNull();
  });

  it('is not fooled by empty space, which looks the same everywhere', () => {
    const blank = Array<number>(100).fill(0);
    expect(findShift(pageOf([...blank, 1, 2, 3]), pageOf([...blank.slice(0, 80), 1, 2, 3, ...blank]))).toBeNull();
  });
});
