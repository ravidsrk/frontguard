/**
 * Letters with colored edges.
 *
 * On many Linux computers, GitHub's among them, a browser smooths letters by the red, green and blue
 * part of each pixel. Text that moves by a part of a pixel then changes the color of nearly every
 * edge, and pixelmatch counts two or three times as many pixels as with gray edges. So the limit for
 * the pixels in one spot is over at once, although the text looks the same.
 *
 * @module diff/colored-edges
 */

import pixelmatch from 'pixelmatch';
import { markThinRecolored } from './recolor.js';

interface Picture {
  width: number;
  height: number;
  data: Uint8Array;
}

/** How far red and blue have to move apart in a pixel to count as another tint. */
const MIN_TINT = 8;
/** Text that moved turns this share of its changed pixels more red, and as many more blue. */
const MIN_SHARE = 0.1;

/**
 * The most changed pixels in any square of 16 by 16, as it is when the edges of letters are gray.
 * Undefined when something else than the edges of letters differs.
 *
 * @param mask - 1 for every pixel that differs
 * @param options - Of the comparison. The caller has them, because the Playwright plugin cannot load the CLI's.
 */
export function windowMaxOfGrayEdges(a: Picture, b: Picture, mask: Uint8Array, options: Parameters<typeof pixelmatch>[5]): number | undefined {
  let changed = 0;
  let redder = 0;
  let bluer = 0;
  for (let i = 0, at = 0; i < mask.length; i++, at += 4) {
    if (!mask[i]) continue;
    changed++;
    const tint = b.data[at]! - a.data[at]! - (b.data[at + 2]! - a.data[at + 2]!);
    if (tint >= MIN_TINT) redder++;
    else if (tint <= -MIN_TINT) bluer++;
  }
  // Another color moves all pixels the same way.
  if (Math.min(redder, bluer) < changed * MIN_SHARE) return undefined;
  const { width, height } = a;
  if (markThinRecolored(a, b, { width, height, data: new Uint8Array(a.data.length) }) > 0) return undefined;
  return pixelmatch(grayOf(a), grayOf(b), null, width, height, { ...options, windowSize: 16 });
}

/** The brightness of every pixel, as a picture. */
function grayOf({ data }: Picture): Uint8Array {
  const gray = new Uint8Array(data.length);
  for (let at = 0; at < data.length; at += 4) {
    gray[at] = gray[at + 1] = gray[at + 2] = Math.round(0.2126 * data[at]! + 0.7152 * data[at + 1]! + 0.0722 * data[at + 2]!);
    gray[at + 3] = data[at + 3]!;
  }
  return gray;
}
