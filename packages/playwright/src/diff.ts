import { PNG } from 'pngjs';
import pixelmatch from 'pixelmatch';
import { compareDiffToThreshold } from '../../cli/src/diff/threshold.js';
import { assertSafePngBounds, readPngSafe } from '../../cli/src/diff/png-safe.js';
import {
  extractDiffClusters as extractClusters,
  type ClusterExtractionOptions,
} from '../../cli/src/diff/regions.js';
import { looksUnchanged, lumaSSIM, markHiddenEdits } from '../../cli/src/diff/ssim.js';
import { windowMaxOfGrayEdges } from '../../cli/src/diff/colored-edges.js';
import { markRecolored, markUnsureRecolored, redWindowMax } from '../../cli/src/diff/recolor.js';
import type { CompareResult, PlaywrightDiffCluster } from './types.js';

export type { ClusterExtractionOptions };

/**
 * Group a binary diff mask into regions, with the CLI's own code. A number as
 * the last argument is the merge margin in pixels.
 */
export function extractDiffClusters(
  diffMask: Uint8Array,
  width: number,
  height: number,
  optionsOrMergeRadius?: number | ClusterExtractionOptions,
): PlaywrightDiffCluster[] {
  const options =
    typeof optionsOrMergeRadius === 'number' ? { mergeMargin: optionsOrMergeRadius } : optionsOrMergeRadius;
  return extractClusters(diffMask, width, height, options).map(({ id, bbox, rawDiffPixels }) => ({
    id,
    bbox,
    rawDiffPixels,
  }));
}

/** Refuses a picture that is too large to compare, before it becomes a baseline. */
export function assertComparable(screenshot: Buffer): void {
  try {
    assertSafePngBounds(screenshot);
  } catch (error) {
    throw new Error(`${(error as Error).message}. Compare a part of the page with selector, or only the window with fullPage: false.`, { cause: error });
  }
}

/**
 * Compare two PNG buffers and return diff results reconciled with `@frontguard/cli`:
 * - Byte-identical fast path (unless `FRONTGUARD_DISABLE_BYTE_COMPARE=1`)
 * - `compareDiffToThreshold` float-epsilon parity
 * - Areas and lines with another color count, also below pixelmatch's color tolerance
 * - 16×16 localized window guard (`windowMax > 64`)
 * - A second look under twice the limit, which passes only when every changed spot looks the same
 * - CLI-parity dilated/capped/non-cubic diff clustering
 */
export function compareImages(
  baselineBuffer: Buffer,
  currentBuffer: Buffer,
  threshold: number,
): CompareResult {
  // Fast path: byte-identical PNG buffers skip decode, pixelmatch, and SSIM
  if (
    process.env.FRONTGUARD_DISABLE_BYTE_COMPARE !== '1' &&
    Buffer.compare(baselineBuffer, currentBuffer) === 0
  ) {
    return {
      passed: true,
      diffPercentage: 0,
      windowMax: 0,
      diffBuffer: null,
      ssim: 1,
      clusters: [],
    };
  }

  // Refuses images whose header claims a size that would use up the memory.
  assertComparable(currentBuffer);
  const baseline = readPngSafe(baselineBuffer);
  const current = readPngSafe(currentBuffer);

  // Handle size mismatch — resize canvas to max dimensions
  const width = Math.max(baseline.width, current.width);
  const height = Math.max(baseline.height, current.height);

  const baselinePng = padPng(baseline, width, height);
  const currentPng = padPng(current, width, height);
  const baselineData = baselinePng.data as unknown as Buffer;
  const currentData = currentPng.data as unknown as Buffer;

  const diff = new PNG({ width, height });
  const totalPixels = width * height;

  // Color distance 0.1 is per pixel. The caller's `threshold` is a fraction of
  // the image. windowSize is a second call so the fraction keeps the total count.
  const colorOptions = { threshold: 0.1, includeAA: false } as const;
  let mismatchCount = pixelmatch(
    baselineData,
    currentData,
    diff.data,
    width,
    height,
    colorOptions,
  );
  /** Pixels of areas and lines with another color, which pixelmatch did not count. */
  const recolored = markRecolored(baselinePng, currentPng, diff);
  let hiddenEdit = false;
  /** Only smoothed edges, thin strokes or small color steps differ. Reported, but never a failure. */
  let onlyListed = false;
  if (mismatchCount === 0) {
    mismatchCount = markHiddenEdits(baselinePng, currentPng, diff);
    hiddenEdit = mismatchCount > 0;
    if (!hiddenEdit && recolored === 0) {
      mismatchCount =
        markHiddenEdits(baselinePng, currentPng, diff, false) || markUnsureRecolored(baselinePng, currentPng, diff);
      onlyListed = mismatchCount > 0;
    }
  }
  let windowMax =
    mismatchCount === 0
      ? 0
      : pixelmatch(baselineData, currentData, null, width, height, {
          ...colorOptions,
          windowSize: 16,
        });
  if (recolored > 0) {
    mismatchCount += recolored;
    windowMax = Math.max(windowMax, redWindowMax(diff));
  }

  const diffPercentage = totalPixels > 0 ? mismatchCount / totalPixels : 0;
  const diffPct100 = diffPercentage * 100;
  let passed = onlyListed || (compareDiffToThreshold(diffPct100, threshold) <= 0 && windowMax <= 64);

  let diffBuffer: Buffer | null = null;
  let clusters: PlaywrightDiffCluster[] = [];
  let ssim = 1;
  let ssimOverride = onlyListed && compareDiffToThreshold(diffPct100, threshold) > 0;

  if (mismatchCount > 0) {
    diffBuffer = PNG.sync.write(diff);
    const diffMask = new Uint8Array(totalPixels);
    for (let i = 0; i < totalPixels; i++) {
      const idx = i * 4;
      if (
        diff.data[idx] === 255 &&
        diff.data[idx + 1] === 0 &&
        diff.data[idx + 2] === 0
      ) {
        diffMask[i] = 1;
      }
    }
    clusters = extractDiffClusters(diffMask, width, height, { minPixels: Math.min(4, mismatchCount) });

    ssim = computeSSIM(baselineData, currentData, width, height);

    // The CLI's second look: under twice the limit, and no changed spot that people can see
    const isBorderline =
      !passed &&
      !hiddenEdit &&
      recolored === 0 &&
      compareDiffToThreshold(diffPct100, threshold * 2) < 0 &&
      baseline.width === current.width &&
      baseline.height === current.height;

    // Every spot, also the specks and the ones past the limit of `clusters`.
    const allLookTheSame = (): boolean =>
      looksUnchanged(
        baselinePng,
        currentPng,
        extractDiffClusters(diffMask, width, height, { minPixels: 1, maxClusters: Infinity }).map((c) => c.bbox),
      ) && markHiddenEdits(baselinePng, currentPng, diff) === 0;

    const isSmall = (): boolean => windowMax <= 64 || (windowMaxOfGrayEdges(baselinePng, currentPng, diffMask, colorOptions) ?? Infinity) <= 64;

    if (isBorderline && ssim > 0.98 && isSmall() && allLookTheSame()) {
      passed = true;
      ssimOverride = compareDiffToThreshold(diffPct100, threshold) > 0;
    }
  }

  return {
    passed,
    diffPercentage,
    windowMax,
    diffBuffer,
    ssim,
    ...(ssimOverride ? { ssimOverride } : {}),
    clusters,
  };
}

/**
 * Pad an image to the given dimensions with transparent pixels.
 */
function padPng(png: PNG, targetWidth: number, targetHeight: number): PNG {
  if (png.width === targetWidth && png.height === targetHeight) {
    return png;
  }

  const padded = new PNG({ width: targetWidth, height: targetHeight, fill: true });
  for (let y = 0; y < png.height; y++) {
    const srcOffset = y * png.width * 4;
    const dstOffset = y * targetWidth * 4;
    png.data.copy(padded.data, dstOffset, srcOffset, srcOffset + png.width * 4);
  }
  return padded;
}

/**
 * Compute Structural Similarity Index (SSIM) between two RGBA images using
 * ITU-R BT.709 luminance (matching `@frontguard/cli`).
 * Returns a value between 0 and 1, where 1 = identical.
 */
export function computeSSIM(
  img1: Buffer | Uint8Array,
  img2: Buffer | Uint8Array,
  width: number,
  height: number,
): number {
  return lumaSSIM(img1, img2, width, height) ?? simpleSSIM(img1, img2);
}

/**
 * Simple SSIM fallback for tiny images.
 */
function simpleSSIM(img1: Buffer | Uint8Array, img2: Buffer | Uint8Array): number {
  const n = Math.min(img1.length, img2.length);
  if (n === 0) return 1;

  let diffSum = 0;
  for (let i = 0; i < n; i++) {
    diffSum += Math.abs(img1[i] - img2[i]);
  }

  const avgDiff = diffSum / n;
  return Math.max(0, 1 - avgDiff / 255);
}
