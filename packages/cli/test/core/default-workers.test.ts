import { afterEach, describe, expect, it } from 'vitest';
import { configSchema, generateDefaultConfig } from '../../src/core/config.js';
import { coreLimit, defaultWorkers } from '../../src/core/default-workers.js';
import { createTempDir, writeFiles } from '../fixtures/helpers.js';

const GB = 1024 ** 3;

describe('how many pages are open at a time by default', () => {
  let cleanup: (() => void) | undefined;
  afterEach(() => cleanup?.());

  it.each([
    [1, 64, 4],
    [2, 64, 4],
    [3, 64, 6],
    [4, 16, 8],
    [32, 64, 8],
    [1.5, 64, 4],
    [8, 0.5, 4],
    [8, 2, 4],
    [8, 2.5, 6],
    [8, 3, 8],
  ])('with %d cores and %d GB free: %d workers', (cores, memory, workers) => {
    expect(defaultWorkers({ cores, memory: memory * GB })).toBe(workers);
  });

  it('reads the cores that a container may use', () => {
    let dir: string;
    const limit = (files: Record<string, string>): number => {
      cleanup?.();
      ({ dir, cleanup } = createTempDir());
      writeFiles(dir, files);
      return coreLimit(dir);
    };
    expect(limit({ 'cpu.max': '150000 100000\n' })).toBe(1.5);
    expect(limit({ 'cpu.max': 'max 100000\n' })).toBe(Infinity);
    expect(limit({ 'cpu/cpu.cfs_quota_us': '200000\n', 'cpu/cpu.cfs_period_us': '100000\n' })).toBe(2);
    expect(limit({ 'cpu/cpu.cfs_quota_us': '-1\n', 'cpu/cpu.cfs_period_us': '100000\n' })).toBe(Infinity);
    expect(limit({})).toBe(Infinity);
  });

  it('leaves the number to the machine unless the config names one', () => {
    const { workers } = configSchema.parse({ baseUrl: 'http://localhost:3000' });
    expect(workers).toBeGreaterThanOrEqual(4);
    expect(workers).toBeLessThanOrEqual(8);
    expect(configSchema.parse({ baseUrl: 'http://localhost:3000', workers: 2 }).workers).toBe(2);
    // A number in the file that init writes would switch this off for everyone.
    for (const format of ['ts', 'json'] as const) expect(generateDefaultConfig({ format })).not.toContain('workers');
  });
});
