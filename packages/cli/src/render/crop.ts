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
import { assertSafePngBounds } from '../diff/png-safe.js';
import { logger } from '../utils/logger.js';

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
