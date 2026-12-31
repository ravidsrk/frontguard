/**
 * Compares pictures on several threads. A change on every page of a large site is over a second of
 * work for each picture, and one thread would need half an hour for a few hundred of them.
 *
 * @module diff/compare-pool
 */

import { existsSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { DiffResult, ScreenshotResult } from '../core/types.js';
import type { CompareJob } from './compare-worker.js';
import type { compareScreenshot, SSIMOptions } from './pixel.js';

/** Each thread holds two unpacked pictures, so a machine with many cores does not get one for each. */
const MAX_THREADS = 4;
/** Starting threads takes as long as comparing one or two pictures. */
const BEFORE_THREADS = 3;

/** Beside this file in `dist/`. Not there when the source runs. */
const workerFile = fileURLToPath(new URL('./compare-worker.js', import.meta.url));

export class ComparePool {
  private readonly idle: Worker[] = [];
  private readonly all: Worker[] = [];
  private changed = 0;
  private broken = false;
  /** How many comparisons to ask for at the same time. */
  readonly size: number;

  /** @param inline - Compares on this thread, for the first few and when there are no others. */
  constructor(private readonly inline: typeof compareScreenshot, private readonly file = workerFile, threads = Math.min(MAX_THREADS, availableParallelism())) {
    this.size = existsSync(file) ? Math.max(1, threads) : 1;
  }

  async compare(shot: ScreenshotResult, baseline: Buffer, threshold: number, ssim: SSIMOptions): Promise<DiffResult> {
    const here = (): DiffResult => this.inline(shot, baseline, threshold, ssim);
    if (this.size === 1 || this.broken || !shot.buffer?.length || shot.buffer.equals(baseline) || ++this.changed <= BEFORE_THREADS) return here();
    try {
      const { route, viewport, browser, buffer, domElements, stability, redactedCount, truncatedHeight, hiddenBelow, blockedRequestsCount } = shot;
      // The settings of a route can hold functions, which no thread can be sent.
      const small = { route: { path: route.path }, viewport, browser, buffer, domElements, stability, redactedCount, truncatedHeight, hiddenBelow, blockedRequestsCount };
      const result = await this.send({ shot: small as ScreenshotResult, baseline, threshold, ssim });
      const { diffImage } = result;
      return { ...result, route, baselineImage: baseline, currentImage: buffer, ...(diffImage ? { diffImage: Buffer.from(diffImage) } : {}) };
    } catch {
      // For example no memory for another thread.
      this.broken = true;
      return here();
    }
  }

  private send(job: CompareJob): Promise<DiffResult> {
    const worker = this.idle.pop() ?? this.start();
    return new Promise((resolve, reject) => {
      const settle = (result?: DiffResult): void => {
        // Only ours: Node has listeners there too, and without them the thread is not heard again.
        worker.off('message', settle).off('exit', failed);
        if (!result) return reject(new Error('The thread ended'));
        this.idle.push(worker);
        resolve(result);
      };
      const failed = (): void => settle();
      worker.on('message', settle).on('exit', failed);
      worker.postMessage(job);
    });
  }

  private start(): Worker {
    const worker = new Worker(this.file);
    // It ends after an error. With nobody listening, the error would end the run too.
    worker.on('error', () => {});
    this.all.push(worker);
    return worker;
  }

  async close(): Promise<void> {
    await Promise.all(this.all.map((worker) => worker.terminate()));
  }
}
