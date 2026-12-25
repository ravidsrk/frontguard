import { describe, it, expect, vi } from 'vitest';
import { PNG } from 'pngjs';
import { cropToMaxHeight, tallerThanAPng } from '../../src/render/crop.js';
import { logger } from '../../src/utils/logger.js';
import { createTestPng } from '../fixtures/helpers.js';

function dims(buf: Buffer): { width: number; height: number } {
  const png = PNG.sync.read(buf);
  return { width: png.width, height: png.height };
}

describe('cropToMaxHeight', () => {
  it('crops a tall image down to maxHeight, preserving width', async () => {
    const tall = createTestPng(40, 9000, 0, 0, 0);
    const cropped = await cropToMaxHeight(tall, 5000);
    expect(dims(cropped)).toEqual({ width: 40, height: 5000 });
  });

  it('leaves a short image unchanged', async () => {
    const short = createTestPng(40, 100, 0, 0, 0);
    const out = await cropToMaxHeight(short, 5000);
    expect(dims(out)).toEqual({ width: 40, height: 100 });
  });

  it('does not unpack an image that is short enough', async () => {
    // Its pixels are cut off, so only its header can say how tall it is.
    const cut = createTestPng(400, 100, 0, 0, 0).subarray(0, 60);
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    expect(await cropToMaxHeight(cut, 100)).toBe(cut);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('produces matching dimensions for renderer and sandbox paths', async () => {
    // Same source height + same maxHeight => identical cropped dimensions, so a
    // baseline (renderer) and after-fix (sandbox) buffer can be diffed.
    const rendererBaseline = await cropToMaxHeight(createTestPng(30, 8000), 5000);
    const sandboxAfter = await cropToMaxHeight(createTestPng(30, 8000), 5000);
    expect(dims(rendererBaseline)).toEqual(dims(sandboxAfter));
  });

  it('returns the original buffer when it cannot parse', async () => {
    const garbage = Buffer.from('not a png');
    const out = await cropToMaxHeight(garbage, 5000);
    expect(out).toBe(garbage);
  });
});

describe('tallerThanAPng', () => {
  const page = (width: number, height: number) => ({ evaluate: async () => ({ width, height }) }) as never;

  it.each([[1280, 800], [1280, 49_999], [390, 50_000], [2000, 50_000]])('takes a page of %i × %i px whole, as always', async (width, height) => {
    expect(await tallerThanAPng(page(width, height), 5000)).toBeUndefined();
  });

  it('takes only the part that counts of a page that is too large', async () => {
    expect(await tallerThanAPng(page(390, 50_001), 5000)).toEqual({ height: 50_001, clip: { x: 0, y: 0, width: 390, height: 5000 } });
    // Not more pixels than a picture may have.
    expect((await tallerThanAPng(page(4000, 60_000), 50_000))!.clip.height).toBe(25_000);
  });
});
