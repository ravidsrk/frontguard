/** Compares pictures on a thread of its own, for {@link ComparePool}. */
import { parentPort } from 'node:worker_threads';
import type { ScreenshotResult } from '../core/types.js';
import { compareScreenshot, type SSIMOptions } from './pixel.js';

export interface CompareJob {
  shot: ScreenshotResult;
  baseline: Uint8Array;
  threshold: number;
  ssim: SSIMOptions;
}

parentPort?.on('message', ({ shot, baseline, threshold, ssim }: CompareJob) => {
  // A Buffer arrives as a plain array of bytes. The two pictures are at home already.
  const { baselineImage: _, currentImage: __, ...result } = compareScreenshot({ ...shot, buffer: Buffer.from(shot.buffer) }, Buffer.from(baseline), threshold, ssim);
  parentPort!.postMessage(result);
});
