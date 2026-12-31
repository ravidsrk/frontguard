/**
 * Shared PNG cropping helper.
 *
 * Both the main renderer and the fix-verification sandboxes must crop captured
 * screenshots identically (to `config.maxHeight`). Keeping a single
 * implementation here ensures the baseline and after-fix buffers share the same
 * dimensions, so the pixel diff is meaningful instead of failing on a size
 * mismatch.
 *
 * @module render/crop
 */

import { PNG } from 'pngjs';
import type { Page } from 'playwright';
import { assertSafePngBounds, MAX_PNG_DIMENSION, MAX_PNG_PIXELS } from '../diff/png-safe.js';
import { logger } from '../utils/logger.js';
import { inPage } from './page-scripts.js';

/**
 * Crop a PNG buffer to a maximum height, preserving width.
 * If the image is shorter than or equal to maxHeight it is returned unchanged.
 * If the buffer can't be parsed, the original is returned rather than throwing.
 */
export async function cropToMaxHeight(buffer: Buffer, maxHeight: number): Promise<Buffer> {
  try {
    assertSafePngBounds(buffer);
  } catch (err) {
    logger.warn(
      `Could not parse PNG for cropping: ${err instanceof Error ? err.message : String(err)}`,
    );
    return buffer;
  }
  // The header says how tall it is. Unpacking a picture that stays as it is takes longer than anything else here.
  if (pngHeight(buffer) <= maxHeight) return buffer;
  return new Promise<Buffer>((resolve, reject) => {
    const png = new PNG();
    png.parse(buffer, (err, parsed) => {
      if (err) {
        logger.warn(`Could not parse PNG for cropping: ${err.message}`);
        resolve(buffer);
        return;
      }

      const cropped = new PNG({ width: parsed.width, height: maxHeight });
      const bytesPerRow = parsed.width * 4;

      for (let y = 0; y < maxHeight; y++) {
        parsed.data.copy(
          cropped.data,
          y * bytesPerRow,
          y * bytesPerRow,
          (y + 1) * bytesPerRow,
        );
      }

      const chunks: Uint8Array[] = [];
      const stream = cropped.pack();
      stream.on('data', (chunk: Uint8Array) => chunks.push(chunk));
      stream.on('end', () => resolve(Buffer.concat(chunks) as Buffer));
      stream.on('error', reject);
    });
  });
}

/** The height in a PNG's header, or 0 when the buffer is not a PNG. */
export function pngHeight(buffer: Buffer): number {
  return buffer.length >= 24 && buffer.toString('latin1', 12, 16) === 'IHDR' ? buffer.readUInt32BE(20) : 0;
}

/** How many pixels a part of the page that fills most of the window, and scrolls for itself, has below what shows. */
export async function hiddenInside(page: Page): Promise<number> {
  return page.evaluate(inPage(() => {
    // What body says about overflow is for the window, unless html says something itself.
    const html = getComputedStyle(document.documentElement);
    const all = document.querySelectorAll(html.overflowX === 'visible' && html.overflowY === 'visible' ? 'body *' : 'body, body *');
    const hidden = [...all].map((el) => {
      if (el.scrollHeight - el.clientHeight <= 20 || !/auto|scroll/.test(getComputedStyle(el).overflowY) || el === document.scrollingElement) return 0;
      // A closed menu waits beside the page, or is there without being seen.
      const box = el.getBoundingClientRect();
      const width = Math.min(box.right, innerWidth) - Math.max(box.left, 0);
      const height = box.bottom + scrollY - Math.max(box.top + scrollY, 0);
      return width >= innerWidth / 2 && height >= innerHeight / 2 && el.checkVisibility({ visibilityProperty: true, opacityProperty: true })
        ? el.scrollHeight - el.clientHeight : 0;
    });
    return hidden.reduce((most, next) => Math.max(most, next), 0);
  })).then(Number, () => 0);
}

/**
 * The height of a page that is too large for one picture, and the part of it to take. Other pages are taken
 * whole and cropped after that, as always, so their baselines stay the same.
 */
export async function tallerThanAPng(page: Page, maxHeight: number | undefined): Promise<{ height: number; clip: { x: 0; y: 0; width: number; height: number } } | undefined> {
  if (!maxHeight || maxHeight <= 0) return undefined;
  const size = await page.evaluate(() => {
    const { documentElement: root, body } = document;
    return { width: Math.max(root.scrollWidth, body?.scrollWidth ?? 0), height: Math.max(root.scrollHeight, body?.scrollHeight ?? 0) };
  }).catch(() => undefined);
  if (!size?.height || (size.height <= MAX_PNG_DIMENSION && size.width * size.height <= MAX_PNG_PIXELS)) return undefined;
  const height = Math.min(maxHeight, Math.floor(MAX_PNG_PIXELS / size.width));
  return height < size.height ? { height: size.height, clip: { x: 0, y: 0, width: size.width, height } } : undefined;
}
