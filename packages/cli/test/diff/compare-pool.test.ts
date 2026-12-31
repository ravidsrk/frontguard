import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSync } from 'esbuild';
import { PNG } from 'pngjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ScreenshotResult } from '../../src/core/types.js';
import { ComparePool } from '../../src/diff/compare-pool.js';
import { compareScreenshot } from '../../src/diff/pixel.js';

const dir = mkdtempSync(join(tmpdir(), 'fg-pool-'));
const worker = join(dir, 'worker.mjs');
beforeAll(() => {
  buildSync({ entryPoints: [join(import.meta.dirname, '../../src/diff/compare-worker.ts')], bundle: true, platform: 'node', format: 'esm', outfile: worker, banner: { js: "import { createRequire as from } from 'node:module'; const require = from(import.meta.url);" } });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const picture = (at: number): Buffer => {
  const png = new PNG({ width: 60, height: 60 });
  png.data.fill(255);
  for (let i = at; i < at + 400; i++) png.data.set([0, 0, 0, 255], i * 4);
  return PNG.sync.write(png);
};
const baseline = picture(0);
const shot = (at: number): ScreenshotResult => ({
  // A setting that no thread can be sent.
  route: { path: `/${at}`, actions: [() => {}] } as unknown as ScreenshotResult['route'],
  viewport: 60, browser: 'chromium', buffer: picture(at), domSnapshot: '', consoleErrors: [], timestamp: 0, duration: 0,
  domElements: [{ selector: '#it', tagName: 'div', x: 0, y: 0, width: 60, height: 60 }] as unknown as ScreenshotResult['domElements'],
});
const shots = Array.from({ length: 15 }, (_, i) => shot(i * 200));

// R-1139
describe('ComparePool', () => {
  it('says the same as one thread, for each shot', async () => {
    const pool = new ComparePool(compareScreenshot, worker, 3);
    expect(pool.size).toBe(3);
    const results = [];
    for (let i = 0; i < shots.length; i += 3) results.push(...await Promise.all(shots.slice(i, i + 3).map((one) => pool.compare(one, baseline, 0.01, {}))));
    // It would also be right without them.
    expect(pool).toMatchObject({ broken: false, idle: { length: 3 } });
    await pool.close();
    expect(results).toEqual(shots.map((one) => compareScreenshot(one, baseline, 0.01, {})));
    expect(results[8]!.route).toBe(shots[8]!.route);
    expect(Buffer.isBuffer(results[8]!.diffImage)).toBe(true);
  });

  it.each([['ends', 'process.exit(3)'], ['cannot start', 'throw new Error("no")'], ['ends at work', "require('node:worker_threads').parentPort.on('message', () => process.exit(3))"]])('goes on without a thread that %s', async (_name, code) => {
    const file = join(dir, 'bad.cjs');
    writeFileSync(file, code);
    const pool = new ComparePool(compareScreenshot, file, 2);
    const results = [];
    for (let i = 0; i < 6; i += 2) results.push(...await Promise.all(shots.slice(i, i + 2).map((one) => pool.compare(one, baseline, 0.01, {}))));
    await pool.close();
    expect(results).toEqual(shots.slice(0, 6).map((one) => compareScreenshot(one, baseline, 0.01, {})));
  });

  it('compares one after the other where it cannot have threads', () => {
    expect(new ComparePool(compareScreenshot, worker, 1).size).toBe(1);
    expect(new ComparePool(compareScreenshot, '/none', 4).size).toBe(1);
  });
});
