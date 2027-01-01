/**
 * Structural Similarity Index (SSIM) computation for Frontguard.
 *
 * Includes:
 * - Full-image grayscale SSIM (Wang et al., 2004)
 * - ITU-R BT.709 YCbCr Chroma-Aware SSIM (full-image and region-scoped)
 * - Complex Wavelet / Quadrature Gabor Phase SSIM (CW-SSIM, Sampat et al., 2009)
 *   across 4 orientations (0, π/4, π/2, 3π/4) for shift-invariant structural comparison.
 *
 * No external dependencies beyond pngjs.
 *
 * @module diff/ssim
 */

import type { PNG } from 'pngjs';
import { readPngSafe } from './png-safe.js';
import type { BoundingBox } from './regions.js';

// ---------------------------------------------------------------------------
// Public Types
// ---------------------------------------------------------------------------

/** Region-scoped perceptual similarity metrics for a diff cluster. */
export interface RegionSimilarityMetrics {
  /** ITU-R BT.709 YCbCr chroma-aware SSIM (0–1) within the bounding box. */
  chromaSSIM: number;
  /** Complex Wavelet / Quadrature Gabor Phase SSIM (0–1) within the bounding box. */
  cwSSIM: number;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Compute Structural Similarity Index (SSIM) between two PNG images.
 *
 * @param img1 - Raw PNG buffer of the first image
 * @param img2 - Raw PNG buffer of the second image
 * @returns A value between 0 (completely different) and 1 (identical)
 */
export function computeSSIM(img1: Buffer, img2: Buffer): number {
  const png1 = readPngSafe(img1);
  const png2 = readPngSafe(img2);

  if (png1.width !== png2.width || png1.height !== png2.height) {
    return 0; // Different dimensions = completely different
  }

  return lumaSSIM(png1.data, png2.data, png1.width, png1.height) ?? 0;
}

/**
 * Average SSIM over the 8×8 blocks of two decoded RGBA images of the same size,
 * on ITU-R BT.709 luminance. Reads the pixels in place: a long page has tens of
 * millions of them, so nothing is allocated per block or per image.
 *
 * @returns A value up to 1 (identical), or undefined when no block fits
 */
export function lumaSSIM(
  data1: Uint8Array,
  data2: Uint8Array,
  width: number,
  height: number,
): number | undefined {
  const size = 8;
  const n = size * size;
  const C1 = (0.01 * 255) ** 2;
  const C2 = (0.03 * 255) ** 2;
  const block1 = new Float64Array(n);
  const block2 = new Float64Array(n);
  let ssimSum = 0;
  let count = 0;

  for (let y = 0; y <= height - size; y += size) {
    for (let x = 0; x <= width - size; x += size) {
      let sum1 = 0;
      let sum2 = 0;
      let k = 0;
      for (let dy = 0; dy < size; dy++) {
        let i = ((y + dy) * width + x) * 4;
        for (let dx = 0; dx < size; dx++, i += 4, k++) {
          sum1 += block1[k] = 0.2126 * data1[i] + 0.7152 * data1[i + 1] + 0.0722 * data1[i + 2];
          sum2 += block2[k] = 0.2126 * data2[i] + 0.7152 * data2[i + 1] + 0.0722 * data2[i + 2];
        }
      }
      const mean1 = sum1 / n;
      const mean2 = sum2 / n;
      let var1 = 0;
      let var2 = 0;
      let cov = 0;
      for (k = 0; k < n; k++) {
        const d1 = block1[k] - mean1;
        const d2 = block2[k] - mean2;
        var1 += d1 * d1;
        var2 += d2 * d2;
        cov += d1 * d2;
      }
      const numerator = (2 * mean1 * mean2 + C1) * ((2 * cov) / n + C2);
      const denominator = (mean1 ** 2 + mean2 ** 2 + C1) * (var1 / n + var2 / n + C2);
      ssimSum += numerator / denominator;
      count++;
    }
  }
  return count > 0 ? ssimSum / count : undefined;
}

/**
 * Compute full-image chroma-aware YCbCr SSIM between two PNG buffers.
 *
 * Catches isoluminant color changes (e.g. red vs green with identical
 * ITU-R BT.709 luminance) where grayscale SSIM returns > 0.99.
 *
 * @param img1 - Raw PNG buffer of the first image
 * @param img2 - Raw PNG buffer of the second image
 * @returns A value between 0 (completely different) and 1 (identical)
 */
export function computeChromaSSIM(img1: Buffer, img2: Buffer): number {
  const png1 = readPngSafe(img1);
  const png2 = readPngSafe(img2);

  if (png1.width !== png2.width || png1.height !== png2.height) {
    return 0;
  }
  if (png1.width < 8 || png1.height < 8) {
    return 0;
  }

  return computeChromaSSIMInRect(png1, png2, {
    x: 0,
    y: 0,
    width: png1.width,
    height: png1.height,
  });
}

/**
 * Compute region-scoped Chroma-Aware YCbCr SSIM and Complex Wavelet SSIM (CW-SSIM)
 * strictly within `bbox` (padded to at least 8×8 when possible).
 *
 * @param png1 - Decoded baseline PNG
 * @param png2 - Decoded current PNG
 * @param bbox - Bounding box of the diff cluster
 * @returns `{ chromaSSIM, cwSSIM }` in `[0, 1]`
 */
export function computeRegionSimilarity(
  png1: PNG,
  png2: PNG,
  bbox: BoundingBox,
): RegionSimilarityMetrics {
  if (
    png1.width !== png2.width ||
    png1.height !== png2.height ||
    png1.width === 0 ||
    png1.height === 0
  ) {
    return { chromaSSIM: 0, cwSSIM: 0 };
  }

  const padded = padBoxToMinSize(bbox, png1.width, png1.height, 8);
  const chromaSSIM = computeChromaSSIMInRect(png1, png2, padded);
  const cwSSIM = computeCWSSIMInRect(png1, png2, padded);

  return { chromaSSIM, cwSSIM };
}

/** Side of the squares that {@link looksUnchanged} judges one at a time. */
const TILE = 16;

/**
 * True when nobody could see a difference in any of `boxes`: the same shapes, moved by
 * less than a pixel or smoothed differently.
 *
 * Every box is judged in small squares, and the worst one decides. An average hides a
 * changed letter behind the text around it. The limits come from text drawn by Chromium
 * in 6 styles: moved by up to 0.3 px it mostly scores above 0.95, and the nearest edit
 * ("Il" to "ll" in 12 px) scores 0.94.
 */
export function looksUnchanged(png1: PNG, png2: PNG, boxes: readonly BoundingBox[]): boolean {
  return boxes.every((box) => {
    // Too large to be noise, and slow to judge.
    if (box.width * box.height > 65536) return false;
    for (let y = box.y; y < box.y + box.height; y += TILE) {
      for (let x = box.x; x < box.x + box.width; x += TILE) {
        const tile = {
          x,
          y,
          width: Math.min(TILE, png1.width - x),
          height: Math.min(TILE, png1.height - y),
        };
        const { chromaSSIM, cwSSIM } = computeRegionSimilarity(png1, png2, tile);
        // Where one side is empty there is no shape to compare. Only faint dots may pass then.
        const sameShape = cwSSIM < 0.01 ? chromaSSIM >= 0.85 : cwSSIM >= 0.95 && chromaSSIM >= 0.8;
        if (!sameShape || meanShift(png1, png2, tile) > 4) return false;
      }
    }
    return true;
  });
}

/**
 * Find edits that pixelmatch took for smoothed edges, such as "3" that became "8" in small
 * text. It draws those pixels yellow and does not count them. Where the shape around them
 * did change, this turns them red in `diff`, like any other difference.
 *
 * With `judge` off, every one of them turns red.
 *
 * @returns How many pixels it turned red.
 */
export function markHiddenEdits(png1: PNG, png2: PNG, diff: PNG, judge = true): number {
  const { width, height, data } = diff;
  const judged = new Uint8Array(width * height);
  let marked = 0;
  for (let i = 0; i < judged.length; i++) {
    if (judged[i] || !isYellow(data, i)) continue;
    const box = { x: Math.max(0, (i % width) - TILE / 2), y: Math.floor(i / width), width: TILE, height: TILE };
    const changed = !judge || !looksUnchanged(png1, png2, [box]);
    for (let y = box.y; y < Math.min(height, box.y + TILE); y++) {
      for (let at = y * width + box.x; at < Math.min(y * width + box.x + TILE, (y + 1) * width); at++) {
        judged[at] = 1;
        if (!changed || !isYellow(data, at)) continue;
        data[at * 4 + 1] = 0;
        marked++;
      }
    }
  }
  return marked;
}

const isYellow = (data: Uint8Array, pixel: number): boolean =>
  data[pixel * 4] === 255 && data[pixel * 4 + 1] === 255 && data[pixel * 4 + 2] === 0;

/** How far the average color of `box` moved, in the channel that moved most (0 to 255). */
function meanShift(png1: PNG, png2: PNG, box: BoundingBox): number {
  const sums = [0, 0, 0];
  for (let y = box.y; y < box.y + box.height; y++) {
    for (let x = box.x; x < box.x + box.width; x++) {
      const i = (y * png1.width + x) << 2;
      for (let c = 0; c < 3; c++) sums[c] += png1.data[i + c]! - png2.data[i + c]!;
    }
  }
  return Math.max(...sums.map(Math.abs)) / (box.width * box.height);
}

// ---------------------------------------------------------------------------
// Grayscale & YCbCr helpers
// ---------------------------------------------------------------------------

/**
 * Convert an RGBA PNG to a grayscale luminance array using ITU-R BT.709
 * luma coefficients.
 */
export function toGrayscale(png: PNG): Float64Array {
  const gray = new Float64Array(png.width * png.height);
  for (let i = 0; i < gray.length; i++) {
    const idx = i * 4;
    // ITU-R BT.709 luma coefficients
    gray[i] =
      0.2126 * png.data[idx] +
      0.7152 * png.data[idx + 1] +
      0.0722 * png.data[idx + 2];
  }
  return gray;
}

interface YCbCrPatch {
  width: number;
  height: number;
  Y: Float64Array;
  Cb: Float64Array;
  Cr: Float64Array;
}

/**
 * Extract an ITU-R BT.709 YCbCr patch from an RGBA PNG within `rect`.
 */
function extractYCbCrPatch(png: PNG, rect: BoundingBox): YCbCrPatch {
  const { x: rx, y: ry, width: rw, height: rh } = rect;
  const total = rw * rh;
  const Y = new Float64Array(total);
  const Cb = new Float64Array(total);
  const Cr = new Float64Array(total);

  let k = 0;
  for (let dy = 0; dy < rh; dy++) {
    const srcRow = (ry + dy) * png.width;
    for (let dx = 0; dx < rw; dx++) {
      const idx = (srcRow + (rx + dx)) << 2;
      const r = png.data[idx];
      const g = png.data[idx + 1];
      const b = png.data[idx + 2];

      const yVal = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      // ITU-R BT.709 chrominance components shifted to [0, 255]
      const cbVal = 128 + (-0.114572 * r - 0.385428 * g + 0.5 * b);
      const crVal = 128 + (0.5 * r - 0.454153 * g - 0.045847 * b);

      Y[k] = yVal;
      Cb[k] = cbVal;
      Cr[k] = crVal;
      k++;
    }
  }

  return { width: rw, height: rh, Y, Cb, Cr };
}

/**
 * Pad a bounding box symmetrically so its width and height are at least `minSize`,
 * clamped to `[0, imgWidth]` and `[0, imgHeight]`.
 */
function padBoxToMinSize(
  bbox: BoundingBox,
  imgWidth: number,
  imgHeight: number,
  minSize: number,
): BoundingBox {
  const targetW = Math.min(imgWidth, Math.max(minSize, Math.floor(bbox.width)));
  const targetH = Math.min(imgHeight, Math.max(minSize, Math.floor(bbox.height)));

  const cx = bbox.x + bbox.width / 2;
  const cy = bbox.y + bbox.height / 2;

  let x0 = Math.round(cx - targetW / 2);
  let y0 = Math.round(cy - targetH / 2);

  if (x0 < 0) x0 = 0;
  if (y0 < 0) y0 = 0;
  if (x0 + targetW > imgWidth) x0 = Math.max(0, imgWidth - targetW);
  if (y0 + targetH > imgHeight) y0 = Math.max(0, imgHeight - targetH);

  return {
    x: x0,
    y: y0,
    width: Math.max(1, Math.min(imgWidth - x0, targetW)),
    height: Math.max(1, Math.min(imgHeight - y0, targetH)),
  };
}

/**
 * Compute single-channel SSIM on two extracted blocks along with their means.
 */
function computeBlockChannelSSIM(
  b1: number[],
  b2: number[],
  C1: number,
  C2: number,
): { ssim: number; mean1: number; mean2: number } {
  const m1 = mean(b1);
  const m2 = mean(b2);
  const v1 = variance(b1, m1);
  const v2 = variance(b2, m2);
  const cov = covariance(b1, b2, m1, m2);

  const numerator = (2 * m1 * m2 + C1) * (2 * cov + C2);
  const denominator = (m1 ** 2 + m2 ** 2 + C1) * (v1 + v2 + C2);
  return {
    ssim: denominator !== 0 ? numerator / denominator : 0,
    mean1: m1,
    mean2: m2,
  };
}

/**
 * Compute ITU-R BT.709 YCbCr weighted SSIM (`0.8 * ssimY + 0.1 * ssimCb + 0.1 * ssimCr`)
 * within `rect`, augmented with chrominance Euclidean shift attenuation so isoluminant
 * hue inversions (e.g. red vs green of identical luminance Y) drop sharply.
 */
function computeChromaSSIMInRect(
  png1: PNG,
  png2: PNG,
  rect: BoundingBox,
): number {
  const p1 = extractYCbCrPatch(png1, rect);
  const p2 = extractYCbCrPatch(png2, rect);

  const windowSize = Math.min(8, p1.width, p1.height);
  if (windowSize < 1) return 0;

  const K1 = 0.01;
  const K2 = 0.03;
  const L = 255;
  const C1 = (K1 * L) ** 2;
  const C2 = (K2 * L) ** 2;
  const chromaSigmaSq2 = 2 * 36 * 36;

  // Generate block start coordinates that cover the entire rect
  const xs = buildWindowStarts(p1.width, windowSize);
  const ys = buildWindowStarts(p1.height, windowSize);

  let sum = 0;
  let count = 0;

  for (const y of ys) {
    for (const x of xs) {
      const y1 = extractBlock(p1.Y, p1.width, x, y, windowSize);
      const y2 = extractBlock(p2.Y, p2.width, x, y, windowSize);
      const cb1 = extractBlock(p1.Cb, p1.width, x, y, windowSize);
      const cb2 = extractBlock(p2.Cb, p2.width, x, y, windowSize);
      const cr1 = extractBlock(p1.Cr, p1.width, x, y, windowSize);
      const cr2 = extractBlock(p2.Cr, p2.width, x, y, windowSize);

      const resY = computeBlockChannelSSIM(y1, y2, C1, C2);
      const resCb = computeBlockChannelSSIM(cb1, cb2, C1, C2);
      const resCr = computeBlockChannelSSIM(cr1, cr2, C1, C2);

      const weighted = 0.8 * resY.ssim + 0.1 * resCb.ssim + 0.1 * resCr.ssim;

      // Chrominance shift attenuation catches isoluminant hue swaps where Y is identical
      // and Cb/Cr DC offset (128) would otherwise keep raw channel SSIM artificially high.
      const dCb = resCb.mean1 - resCb.mean2;
      const dCr = resCr.mean1 - resCr.mean2;
      const deltaChromaSq = dCb * dCb + dCr * dCr;
      const chromaAttenuation = Math.exp(-deltaChromaSq / chromaSigmaSq2);

      const blockScore = Math.max(0, Math.min(1, weighted * chromaAttenuation));
      sum += blockScore;
      count++;
    }
  }

  return count > 0 ? sum / count : 0;
}

function buildWindowStarts(dim: number, windowSize: number): number[] {
  if (dim <= windowSize) return [0];
  const starts: number[] = [];
  for (let pos = 0; pos <= dim - windowSize; pos += windowSize) {
    starts.push(pos);
  }
  const last = dim - windowSize;
  if (starts[starts.length - 1] !== last) {
    starts.push(last);
  }
  return starts;
}

// ---------------------------------------------------------------------------
// Complex Wavelet / Quadrature Gabor Phase SSIM (CW-SSIM)
// ---------------------------------------------------------------------------

/**
 * A 2D kernel as products of rows and columns, which takes a third of the time:
 * env·cos(f·u) = cosX·cosY − sinX·sinY and env·sin(f·u) = sinX·cosY + cosX·sinY.
 */
interface GaborKernel2D {
  radius: number;
  cosX: Float64Array;
  sinX: Float64Array;
  cosY: Float64Array;
  sinY: Float64Array;
  /** What is subtracted from each value of the even filter, so that a flat area gives nothing. */
  dcOffset: number;
  envSum: number;
}

const GABOR_ORIENTATIONS = [0, Math.PI / 4, Math.PI / 2, (3 * Math.PI) / 4];
const GABOR_WAVELENGTHS = [4, 8];

let cachedGaborBank: GaborKernel2D[] | null = null;

/**
 * Build (and cache) the bank of 2D quadrature Gabor wavelet kernels across
 * 4 orientations (0, π/4, π/2, 3π/4) and wavelengths (4px, 8px).
 * Each real kernel is zero-mean (DC-balanced) so constant patches produce zero response.
 */
function getGaborBank(): GaborKernel2D[] {
  if (cachedGaborBank) return cachedGaborBank;

  const bank: GaborKernel2D[] = [];
  const radius = 4;
  const size = 2 * radius + 1;
  const sigma = 2.5;
  const twoSigmaSq = 2 * sigma * sigma;

  for (const wavelength of GABOR_WAVELENGTHS) {
    const freq = (2 * Math.PI) / wavelength;
    for (const theta of GABOR_ORIENTATIONS) {
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);

      const along = (wave: (angle: number) => number, by: number): Float64Array =>
        Float64Array.from({ length: size }, (_, k) => Math.exp(-((k - radius) ** 2) / twoSigmaSq) * wave(freq * (k - radius) * by));
      const [cosX, sinX] = [along(Math.cos, cosT), along(Math.sin, cosT)];
      const [cosY, sinY] = [along(Math.cos, sinT), along(Math.sin, sinT)];
      const envelope = sum(along(() => 1, 0));
      const dcOffset = (sum(cosX) * sum(cosY) - sum(sinX) * sum(sinY)) / (size * size);
      bank.push({ radius, cosX, sinX, cosY, sinY, dcOffset, envSum: envelope * envelope });
    }
  }

  cachedGaborBank = bank;
  return bank;
}

/**
 * Compute Complex Wavelet SSIM (CW-SSIM, Sampat et al., 2009) within `rect`.
 *
 * Uses quadrature Gabor filter responses across 4 orientations (0, π/4, π/2, 3π/4).
 * Because a small rigid spatial translation shifts all local wavelet coefficients by a
 * coherent phase Δφ, taking the magnitude of the complex inner product `|∑ c1 * conj(c2)|`
 * cancels the constant phase shift while penalizing unstructured noise and structural changes.
 */
function computeCWSSIMInRect(
  png1: PNG,
  png2: PNG,
  rect: BoundingBox,
): number {
  const { x: rx, y: ry, width: rw, height: rh } = rect;
  const total = rw * rh;
  if (total === 0) return 0;

  const lum1 = new Float64Array(total);
  const lum2 = new Float64Array(total);

  let idx = 0;
  for (let dy = 0; dy < rh; dy++) {
    const row = (ry + dy) * png1.width;
    for (let dx = 0; dx < rw; dx++) {
      const pIdx = (row + (rx + dx)) << 2;
      lum1[idx] =
        0.2126 * png1.data[pIdx] +
        0.7152 * png1.data[pIdx + 1] +
        0.0722 * png1.data[pIdx + 2];
      lum2[idx] =
        0.2126 * png2.data[pIdx] +
        0.7152 * png2.data[pIdx + 1] +
        0.0722 * png2.data[pIdx + 2];
      idx++;
    }
  }

  const bank = getGaborBank();
  const windowSize = Math.min(8, rw, rh);
  const xs = buildWindowStarts(rw, windowSize);
  const ys = buildWindowStarts(rh, windowSize);
  const K = 1e-4;

  let weightedCwSum = 0;
  let totalWeight = 0;

  const re1 = new Float64Array(total);
  const im1 = new Float64Array(total);
  const re2 = new Float64Array(total);
  const im2 = new Float64Array(total);

  for (const kernel of bank) {
    convolveGabor(lum1, rw, rh, kernel, re1, im1);
    convolveGabor(lum2, rw, rh, kernel, re2, im2);

    for (const wy of ys) {
      for (const wx of xs) {
        let crossRe = 0;
        let crossIm = 0;
        let energy1 = 0;
        let energy2 = 0;

        for (let dy = 0; dy < windowSize; dy++) {
          const rowOff = (wy + dy) * rw + wx;
          for (let dx = 0; dx < windowSize; dx++) {
            const p = rowOff + dx;
            const r1 = re1[p];
            const i1 = im1[p];
            const r2 = re2[p];
            const i2 = im2[p];

            // c1 * conj(c2) = (r1 + j*i1)*(r2 - j*i2) = (r1*r2 + i1*i2) + j*(i1*r2 - r1*i2)
            crossRe += r1 * r2 + i1 * i2;
            crossIm += i1 * r2 - r1 * i2;
            energy1 += r1 * r1 + i1 * i1;
            energy2 += r2 * r2 + i2 * i2;
          }
        }

        const totalEnergy = energy1 + energy2;
        if (totalEnergy > 1e-3) {
          const crossMag = Math.sqrt(crossRe * crossRe + crossIm * crossIm);
          const cwScore = (2 * crossMag + K) / (totalEnergy + K);
          weightedCwSum += cwScore * totalEnergy;
          totalWeight += totalEnergy;
        }
      }
    }
  }

  if (totalWeight <= 1e-3) {
    // Both patches are flat (no wavelet edge energy); fall back to luminance SSIM
    const C1 = (0.01 * 255) ** 2;
    const C2 = (0.03 * 255) ** 2;
    const b1 = Array.from(lum1);
    const b2 = Array.from(lum2);
    return Math.max(0, Math.min(1, computeBlockChannelSSIM(b1, b2, C1, C2).ssim));
  }

  return Math.max(0, Math.min(1, weightedCwSum / totalWeight));
}

/**
 * Convolve a 2D patch with a complex Gabor kernel using clamped replicate borders.
 */
function convolveGabor(
  src: Float64Array,
  width: number,
  height: number,
  kernel: GaborKernel2D,
  outRe: Float64Array,
  outIm: Float64Array,
): void {
  const { radius, cosX, sinX, cosY, sinY, dcOffset, envSum } = kernel;
  // The picture with its borders repeated around it, so that the loop below looks up nothing.
  const side = 2 * radius + 1;
  const wide = width + 2 * radius;
  const padded = new Float64Array(wide * (height + 2 * radius));
  for (let y = -radius, to = 0; y < height + radius; y++) {
    const row = Math.max(0, Math.min(height - 1, y)) * width;
    for (let x = -radius; x < width + radius; x++) padded[to++] = src[row + Math.max(0, Math.min(width - 1, x))];
  }
  // Every row of it, first.
  const tall = height + 2 * radius;
  const [cosRow, sinRow, sumRow] = [new Float64Array(width * tall), new Float64Array(width * tall), new Float64Array(width * tall)];
  for (let y = 0, to = 0; y < tall; y++) {
    for (let x = 0; x < width; x++, to++) {
      let [c, s, all] = [0, 0, 0];
      for (let k = 0, at = y * wide + x; k < side; k++, at++) {
        const val = padded[at];
        c += val * cosX[k];
        s += val * sinX[k];
        all += val;
      }
      cosRow[to] = c;
      sinRow[to] = s;
      sumRow[to] = all;
    }
  }
  for (let to = 0; to < width * height; to++) {
    let [re, im, all] = [0, 0, 0];
    for (let k = 0, at = to; k < side; k++, at += width) {
      re += cosRow[at] * cosY[k] - sinRow[at] * sinY[k];
      im += sinRow[at] * cosY[k] + cosRow[at] * sinY[k];
      all += sumRow[at];
    }
    outRe[to] = (re - dcOffset * all) / envSum;
    outIm[to] = im / envSum;
  }
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Extract a square block of pixels from a grayscale image.
 */
function extractBlock(
  data: Float64Array,
  width: number,
  x: number,
  y: number,
  size: number,
): number[] {
  const block: number[] = [];
  for (let dy = 0; dy < size; dy++) {
    for (let dx = 0; dx < size; dx++) {
      block.push(data[(y + dy) * width + (x + dx)]);
    }
  }
  return block;
}

/** Arithmetic mean of an array. */
const sum = (values: Float64Array): number => values.reduce((all, value) => all + value, 0);

function mean(arr: number[]): number {
  return arr.reduce((s, v) => s + v, 0) / arr.length;
}

/** Population variance of an array given its mean. */
function variance(arr: number[], m: number): number {
  return arr.reduce((s, v) => s + (v - m) ** 2, 0) / arr.length;
}

/** Population covariance of two arrays given their means. */
function covariance(
  a: number[],
  b: number[],
  ma: number,
  mb: number,
): number {
  return a.reduce((s, v, i) => s + (v - ma) * (b[i] - mb), 0) / a.length;
}
