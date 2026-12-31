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

/** What {@link hiddenInside} asks each frame. `isFrame` when the window itself is a part of the page that scrolls. */
function hiddenInFrame(isFrame: boolean): number {
  const { documentElement: root, scrollingElement } = document;
  // What body says about overflow is for the window, unless html says something itself.
  const html = getComputedStyle(root);
  const forWindow = html.overflowX === 'visible' && html.overflowY === 'visible' ? [root, document.body] : [root];
  /** How much of an element shows, or could be scrolled to in the window. */
  const shown = (el: Element): { width: number; height: number } => {
    let { left, right, top, bottom } = el.getBoundingClientRect();
    let { position } = getComputedStyle(el);
    for (let at = el; position !== 'fixed'; ) {
      const up = at.assignedSlot ?? at.parentElement ?? (at.getRootNode() as ShadowRoot).host;
      if (!up) break;
      at = up;
      const style = getComputedStyle(at);
      // It is placed by another element, further up.
      if (forWindow.includes(at as HTMLElement) || (position === 'absolute' && style.position === 'static')) continue;
      const box = at.getBoundingClientRect();
      if (style.overflowX !== 'visible') [left, right] = [Math.max(left, box.left), Math.min(right, box.right)];
      if (style.overflowY !== 'visible') [top, bottom] = [Math.max(top, box.top), Math.min(bottom, box.bottom)];
      ({ position } = style);
    }
    // The page can be scrolled, but not to what has a fixed place below the window.
    [top, bottom] = position === 'fixed' ? [Math.max(top, 0), Math.min(bottom, innerHeight)] : [Math.max(top + scrollY, 0), bottom + scrollY];
    return { width: Math.min(right, innerWidth) - Math.max(left, 0), height: bottom - top };
  };
  let most = isFrame && scrollingElement && !forWindow.some((el) => /hidden|clip/.test(getComputedStyle(el).overflowY))
    ? scrollingElement.scrollHeight - scrollingElement.clientHeight : 0;
  const look = (from: Document | ShadowRoot): void => {
    for (const el of from.querySelectorAll('*')) {
      if (el.shadowRoot) look(el.shadowRoot);
      const hidden = el.scrollHeight - el.clientHeight;
      if (hidden <= most || !/auto|scroll/.test(getComputedStyle(el).overflowY) || el === scrollingElement || forWindow.includes(el as HTMLElement)) continue;
      const { width, height } = shown(el);
      // A closed menu waits beside the page, or is there without being seen.
      if (width >= innerWidth / 2 && height >= innerHeight / 2 && el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) most = hidden;
    }
  };
  look(document);
  return most > 20 ? most : 0;
}

/** How many pixels a part of the page that fills most of the window, and scrolls for itself, has below what shows. No picture fails because this does. */
export const hiddenInside = (page: Page): Promise<number> => mostHidden(page).catch(() => 0);

async function mostHidden(page: Page): Promise<number> {
  const window = page.viewportSize();
  const inFrames = page.frames().map(async (frame) => {
    const isFrame = frame !== page.mainFrame();
    if (isFrame) {
      const el = await frame.frameElement();
      const box = (await el.isVisible()) && (await el.boundingBox());
      if (!box || !window) return 0;
      const width = Math.min(box.x + box.width, window.width) - Math.max(box.x, 0);
      if (width < window.width / 2 || box.height < window.height / 2) return 0;
    }
    return Number(await frame.evaluate(inPage(hiddenInFrame, isFrame)));
  });
  // A frame that is still loading does not answer.
  const late = new Promise<number>((done) => setTimeout(done, 2000, 0).unref());
  return Math.max(...(await Promise.all(inFrames.map((hidden) => Promise.race([hidden.catch(() => 0), late])))));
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
