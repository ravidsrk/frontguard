/**
 * Finds areas and lines that got another color.
 *
 * pixelmatch does not count a color step below its tolerance, so a white page that became
 * light gray, or a blue button that became indigo, has no difference at all for it. That
 * tolerance is meant for smoothed edges. A flat area has none: every renderer draws it the
 * same, so a step there is a change.
 *
 * @module diff/recolor
 */

/** A decoded picture, four bytes per pixel. */
interface Picture {
  width: number;
  height: number;
  data: Uint8Array;
}

/**
 * How far one color channel has to move, of 255. The same page in two versions of Chromium
 * differs by at most 1 in flat areas. #ffffff to #fafafa, a usual pair in a design, is 5.
 */
const MIN_STEP = 4;
/** How much neighbors may differ in an area that counts as flat. A soft gradient still does. */
const FLAT = 2;
/** The smallest area, in pixels whose neighbors are flat too. A dot of 6 by 6 pixels has 16. */
const MIN_AREA = 16;
/** The shortest line. The straight parts of letters are shorter, and move by parts of a pixel. */
const MIN_LINE = 64;

/**
 * Turns every pixel of a recolored area or line red in `diff`, like any other difference.
 *
 * @returns How many pixels it turned red.
 */
export function markRecolored(png1: Picture, png2: Picture, diff: Picture): number {
  const { width, height, data } = diff;
  const a = png1.data;
  const b = png2.data;
  /** 1 for a pixel that moved, 2 when it is in a flat area. */
  const moved = new Uint8Array(width * height);
  let any = false;
  for (let i = 0, at = 0; i < moved.length; i++, at += 4) {
    if (a[at] === b[at] && a[at + 1] === b[at + 1] && a[at + 2] === b[at + 2]) continue;
    if (distance(a, at, b, at) < MIN_STEP || isRed(data, at)) continue;
    any = true;
    moved[i] = isFlat(a, i, width, height) && isFlat(b, i, width, height) ? 2 : 1;
  }
  if (!any) return 0;

  let marked = 0;
  const mark = (pixels: readonly number[]): void => {
    for (const i of pixels) {
      if (!moved[i]) continue;
      moved[i] = 0;
      data.set([255, 0, 0, 255], i * 4);
      marked++;
    }
  };

  // Areas: flat pixels that touch.
  const seen = new Uint8Array(moved.length);
  for (let start = 0; start < moved.length; start++) {
    if (moved[start] !== 2 || seen[start]) continue;
    const area = [start];
    seen[start] = 1;
    for (let next = 0; next < area.length; next++) {
      const i = area[next]!;
      const x = i % width;
      for (const to of [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width]) {
        if (moved[to] !== 2 || seen[to]) continue;
        seen[to] = 1;
        area.push(to);
      }
    }
    if (area.length >= MIN_AREA) mark(area);
  }

  // Lines, such as the border of a card: one color along the whole length, before and after.
  const markLines = (length: number, count: number, along: number, across: number): void => {
    for (let row = 0; row < count; row++) {
      for (let from = 0; from <= length - MIN_LINE; ) {
        const first = row * across + from * along;
        let end = from + 1;
        if (moved[first]) {
          while (end < length && isSame(a, first, first + (end - from) * along) && isSame(b, first, first + (end - from) * along)) end++;
        }
        const size = end - from;
        const middle = first + (size >> 1) * along;
        if (size >= MIN_LINE && !(isSmoothing(a, middle, across) && isSmoothing(b, middle, across))) {
          mark(Array.from({ length: size }, (_, i) => first + i * along));
        }
        from = end;
      }
    }
  };
  markLines(width, height, 1, width);
  markLines(height, width, width, 1);
  return marked;
}

/** The most red pixels in any square of 16 by 16, which is what pixelmatch's `windowSize` counts. */
export function redWindowMax(diff: Picture): number {
  const { width, height, data } = diff;
  const size = 16;
  const columns = new Uint16Array(width);
  let most = 0;
  for (let y = 0; y < height; y++) {
    let sum = 0;
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      if (isRed(data, at)) columns[x]!++;
      if (y >= size && isRed(data, at - size * width * 4)) columns[x]!--;
      sum += columns[x]!;
      if (x >= size) sum -= columns[x - size]!;
      if (sum > most) most = sum;
    }
  }
  return most;
}

const isRed = (data: Uint8Array, at: number): boolean =>
  data[at] === 255 && data[at + 1] === 0 && data[at + 2] === 0;

/** How far the channel that differs most is apart. */
function distance(a: Uint8Array, at: number, b: Uint8Array, bt: number): number {
  return Math.max(
    Math.abs(a[at]! - b[bt]!),
    Math.abs(a[at + 1]! - b[bt + 1]!),
    Math.abs(a[at + 2]! - b[bt + 2]!),
  );
}

const isSame = (data: Uint8Array, i: number, j: number): boolean => distance(data, i * 4, data, j * 4) === 0;

/** True when the pixels around `i` have nearly its color. */
function isFlat(data: Uint8Array, i: number, width: number, height: number): boolean {
  const x = i % width;
  const y = (i - x) / width;
  for (let dy = y > 0 ? -1 : 0; dy <= (y < height - 1 ? 1 : 0); dy++) {
    for (let dx = x > 0 ? -1 : 0; dx <= (x < width - 1 ? 1 : 0); dx++) {
      if (distance(data, i * 4, data, (i + dy * width + dx) * 4) > FLAT) return false;
    }
  }
  return true;
}

/** True when the color at `i` is between the colors on both sides of it, as on the edge of a letter. */
function isSmoothing(data: Uint8Array, i: number, across: number): boolean {
  const side = (step: number): number => {
    let j = i;
    for (let n = 0; n < 3 && j + step >= 0 && (j + step) * 4 < data.length; n++) {
      j += step;
      if (distance(data, i * 4, data, j * 4) > FLAT) break;
    }
    return j * 4;
  };
  const [one, other] = [side(-across), side(across)];
  return [0, 1, 2].every((c) => {
    const color = data[i * 4 + c]!;
    return color >= Math.min(data[one + c]!, data[other + c]!) - FLAT && color <= Math.max(data[one + c]!, data[other + c]!) + FLAT;
  });
}
