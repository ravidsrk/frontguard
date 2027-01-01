/**
 * Finds areas and lines that got another color.
 *
 * pixelmatch does not count a color step below its tolerance, so a white page that became
 * light gray, or a blue button that became indigo, has no difference at all for it. That
 * tolerance is meant for smoothed edges. A flat area has none: every renderer draws it the
 * same, so a step there is a change.
 *
 * Only a photo moves flat areas without an edit, when an image service encodes it again. Such
 * areas are small steps with a ragged border, so they are listed and do not fail a page.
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
/**
 * What no encoder does to a flat area. In 7 pictures, each encoded by five encoders of AVIF,
 * WebP and JPEG at two qualities, no step was over 12. An area whose border is sharp had at most
 * 823 pixels in one color, or 1083 in several.
 */
const SURE_STEP = 16;
const SURE_BORDER = 0.05;
const SURE_AREA = { oneColor: 1000, moreColors: 2000 };
/** How far a line has to differ from both sides. Beside an edge, encoders draw fainter ones. */
const SURE_CONTRAST = 8;
/** The shortest line. The straight parts of letters are shorter, and move by parts of a pixel. */
const MIN_LINE = 64;

/**
 * Turns every pixel of a recolored area or line red in `diff`, like any other difference.
 *
 * @param unsure - Also areas that a photo can have when it was encoded again
 * @returns How many pixels it turned red.
 */
export function markRecolored(png1: Picture, png2: Picture, diff: Picture, unsure = false): number {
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
  const mark = (pixels: ArrayLike<number>): void => {
    for (let n = 0; n < pixels.length; n++) {
      const i = pixels[n]!;
      if (!moved[i]) continue;
      moved[i] = 0;
      turnRed(data, i * 4);
      marked++;
    }
  };

  // Areas: flat pixels that touch.
  const seen = new Uint8Array(moved.length);
  const queue = new Int32Array(moved.length);
  for (let start = 0; start < moved.length; start++) {
    if (moved[start] !== 2 || seen[start]) continue;
    queue[0] = start;
    let size = 1;
    seen[start] = 1;
    let step = 0;
    let oneColor = true;
    let border = 0;
    let fading = 0;
    for (let next = 0; next < size; next++) {
      const i = queue[next]!;
      const x = i % width;
      const far = distance(a, i * 4, b, i * 4);
      if (far > step) step = far;
      oneColor &&= isSame(a, start, i) && isSame(b, start, i);
      for (let side = 0; side < 4; side++) {
        const to = side === 0 ? (x > 0 ? i - 1 : -1) : side === 1 ? (x < width - 1 ? i + 1 : -1) : side === 2 ? i - width : i + width;
        if (to < 0 || to >= moved.length) continue;
        if (moved[to] !== 2) {
          border++;
          // Next to it, on the same surface, the color moved by less.
          if (!moved[to] && !isRed(data, to * 4)) fading++;
        }
        if (moved[to] !== 2 || seen[to]) continue;
        seen[to] = 1;
        queue[size++] = to;
      }
    }
    const isSure =
      step >= SURE_STEP ||
      (fading <= border * SURE_BORDER && size >= (oneColor ? SURE_AREA.oneColor : SURE_AREA.moreColors));
    if (size >= MIN_AREA && (isSure || unsure)) mark(queue.subarray(0, size));
  }

  // Lines, such as the border of a card: one color along the whole length, before and after.
  const markLines = (length: number, count: number, along: number, across: number): void => {
    for (let row = 0; row < count; row++) {
      for (let from = 0; from <= length - MIN_LINE; ) {
        const first = row * across + from * along;
        let end = from + 1;
        if (!moved[first]) {
          from = end;
          continue;
        }
        while (end < length && isSame(a, first, first + (end - from) * along) && isSame(b, first, first + (end - from) * along)) end++;
        const size = end - from;
        const middle = first + (size >> 1) * along;
        const inA = size >= MIN_LINE && lineAt(a, middle, across);
        const inB = size >= MIN_LINE && lineAt(b, middle, across);
        const isSure =
          inA && inB && (distance(a, middle * 4, b, middle * 4) >= SURE_STEP || Math.min(inA.contrast, inB.contrast) >= SURE_CONTRAST);
        if (inA && inB && !(inA.isSmoothing && inB.isSmoothing) && (isSure || unsure)) {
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

/**
 * Turns what may be another color red in `diff`: thin strokes, and areas that a photo can have
 * when it was encoded again. Neither is sure enough to fail a page. Use it to list one that
 * would pass without a word.
 *
 * @returns How many pixels it turned red.
 */
export function markUnsureRecolored(png1: Picture, png2: Picture, diff: Picture): number {
  return markRecolored(png1, png2, diff, true) + markThinRecolored(png1, png2, diff);
}

/** For {@link markThinRecolored}: how far the color has to move, and in how many pixels that touch. */
const MIN_THIN_STEP = 16;
const MIN_THIN_AREA = 12;
/** How far apart the letters of a word can be, in pixels. */
const WORD_GAP = 4;
/** How far a pixel may be from the color that the same shape has in the new color. */
const SHAPE_TOLERANCE = 10;

/**
 * Turns thin strokes with another color red in `diff`: icons, outlines, small dots. They are
 * too thin to be flat, and an edge that is smoothed in another way moves as many pixels. What
 * tells them apart is the shape: with a new color, every pixel stays the same part of the way
 * from the background to the color of the stroke.
 */
export function markThinRecolored(png1: Picture, png2: Picture, diff: Picture): number {
  const { width, height, data } = diff;
  const a = png1.data;
  const b = png2.data;
  const moved = new Uint8Array(width * height);
  for (let i = 0, at = 0; i < moved.length; i++, at += 4) {
    if (a[at] === b[at] && a[at + 1] === b[at + 1] && a[at + 2] === b[at + 2]) continue;
    if (distance(a, at, b, at) >= MIN_THIN_STEP && !isRed(data, at)) moved[i] = 1;
  }

  // Letters are apart, and too few pixels of one move that far. A word has enough of them.
  let marked = 0;
  for (const reach of [1, WORD_GAP]) {
    const seen = new Uint8Array(moved.length);
    for (let start = 0; start < moved.length; start++) {
      if (!moved[start] || seen[start]) continue;
      seen[start] = 1;
      const group = [start];
      /** Pixels around the group that kept their color, by color. */
      const around = new Map<number, { at: number; count: number }>();
      for (let next = 0; next < group.length; next++) {
        const i = group[next]!;
        const x = i % width;
        for (let dy = -reach; dy <= reach; dy++) {
          for (let dx = -reach; dx <= reach; dx++) {
            const to = i + dy * width + dx;
            if (x + dx < 0 || x + dx >= width || to < 0 || to >= moved.length || seen[to]) continue;
            if (moved[to]) {
              seen[to] = 1;
              group.push(to);
            } else if (isSameInBoth(a, b, to)) {
              const color = (a[to * 4]! << 16) | (a[to * 4 + 1]! << 8) | a[to * 4 + 2]!;
              const found = around.get(color);
              if (found) found.count++;
              else around.set(color, { at: to * 4, count: 1 });
            }
          }
        }
      }
      if (group.length < MIN_THIN_AREA || around.size === 0) continue;
      const background = [...around.values()].reduce((most, one) => (one.count > most.count ? one : most)).at;
      if (!isSameShape(a, b, group, background)) continue;
      for (const i of group) {
        moved[i] = 0;
        turnRed(data, i * 4);
      }
      marked += group.length;
    }
  }
  return marked;
}

const isSameInBoth = (a: Uint8Array, b: Uint8Array, i: number): boolean => distance(a, i * 4, b, i * 4) === 0;

/** The least a channel has to stand out from the background to say how much of a pixel the stroke covers. */
const MIN_CHANNEL_SPAN = 32;

/**
 * True when the pixels of `group` differ as if one color on top of the background was replaced.
 *
 * Each channel is judged by itself. On many Linux computers a letter covers the red, green and blue
 * part of a pixel by different shares, which gives it colored edges.
 */
function isSameShape(a: Uint8Array, b: Uint8Array, group: readonly number[], background: number): boolean {
  const channels = [0, 1, 2].map((c) => {
    // The middle of the stroke has the color itself.
    let core = group[0]! * 4;
    let newCore = core;
    const ground = a[background + c]!;
    for (const i of group) {
      if (Math.abs(a[i * 4 + c]! - ground) > Math.abs(a[core + c]! - ground)) core = i * 4;
      if (Math.abs(b[i * 4 + c]! - ground) > Math.abs(b[newCore + c]! - ground)) newCore = i * 4;
    }
    const span = a[core + c]! - ground;
    const isClear = Math.abs(span) >= MIN_CHANNEL_SPAN;
    return { ground, span, isClear, newSpan: b[(isClear ? core : newCore) + c]! - ground };
  });
  const clear = [0, 1, 2].filter((c) => channels[c]!.isClear);
  if (clear.length === 0) return false;
  const covered = (i: number, c: number): number => (a[i * 4 + c]! - channels[c]!.ground) / channels[c]!.span;
  const wrong = group.filter((i) => {
    const shares = clear.map((c) => covered(i, c));
    return channels.some(({ ground, isClear, newSpan }, c) => {
      // A channel in which the old color was that of the background says nothing. Its share is near those of the others.
      const [least, most] = isClear ? [covered(i, c), covered(i, c)] : [Math.min(...shares), Math.max(...shares)];
      const ends = [ground + least * newSpan, ground + most * newSpan];
      const is = b[i * 4 + c]!;
      return is < Math.min(...ends) - SHAPE_TOLERANCE || is > Math.max(...ends) + SHAPE_TOLERANCE;
    });
  });
  return wrong.length <= group.length / 20;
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

function turnRed(data: Uint8Array, at: number): void {
  data[at] = 255;
  data[at + 1] = 0;
  data[at + 2] = 0;
  data[at + 3] = 255;
}

const isRed = (data: Uint8Array, at: number): boolean =>
  data[at] === 255 && data[at + 1] === 0 && data[at + 2] === 0;

/** How far the channel that differs most is apart. */
function distance(a: Uint8Array, at: number, b: Uint8Array, bt: number): number {
  // Without Math.max, because this runs for every pixel and its neighbors.
  const red = Math.abs(a[at]! - b[bt]!);
  const green = Math.abs(a[at + 1]! - b[bt + 1]!);
  const blue = Math.abs(a[at + 2]! - b[bt + 2]!);
  const most = red > green ? red : green;
  return most > blue ? most : blue;
}

const isSame = (data: Uint8Array, i: number, j: number): boolean => distance(data, i * 4, data, j * 4) === 0;

/** True when the pixels around `i` have nearly its color. */
function isFlat(data: Uint8Array, i: number, width: number, height: number): boolean {
  const x = i % width;
  const at = i * 4;
  const row = width * 4;
  const left = x > 0 ? -4 : 0;
  const right = x < width - 1 ? 4 : 0;
  const top = i >= width ? -row : 0;
  const bottom = i < width * (height - 1) ? row : 0;
  const red = data[at]!;
  const green = data[at + 1]!;
  const blue = data[at + 2]!;
  for (let down = top; down <= bottom; down += row) {
    for (let to = at + down + left; to <= at + down + right; to += 4) {
      const r = data[to]! - red;
      const g = data[to + 1]! - green;
      const b = data[to + 2]! - blue;
      if (r > FLAT || r < -FLAT || g > FLAT || g < -FLAT || b > FLAT || b < -FLAT) return false;
    }
  }
  return true;
}

/** The color at `i` beside the colors on both sides of it. */
function lineAt(data: Uint8Array, i: number, across: number): { isSmoothing: boolean; contrast: number } {
  const side = (step: number): number => {
    let j = i;
    for (let n = 0; n < 3 && j + step >= 0 && (j + step) * 4 < data.length; n++) {
      j += step;
      if (distance(data, i * 4, data, j * 4) > FLAT) break;
    }
    return j * 4;
  };
  const [one, other] = [side(-across), side(across)];
  return {
    /** It is between them, as on the edge of a letter. */
    isSmoothing: [0, 1, 2].every((c) => {
      const color = data[i * 4 + c]!;
      return color >= Math.min(data[one + c]!, data[other + c]!) - FLAT && color <= Math.max(data[one + c]!, data[other + c]!) + FLAT;
    }),
    contrast: Math.min(distance(data, i * 4, data, one), distance(data, i * 4, data, other)),
  };
}
