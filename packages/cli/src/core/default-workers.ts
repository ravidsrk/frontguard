/**
 * How many pages to open at a time when the config does not say.
 *
 * @module core/default-workers
 */

import { readFileSync } from 'node:fs';
import { availableParallelism, totalmem } from 'node:os';

const MIN_WORKERS = 4;
/** More hardly helps, and a dev server has to answer them all. */
const MAX_WORKERS = 8;
const GB = 1024 ** 3;
/** For Node, the browser itself and the app. */
const RESERVED_MEMORY = GB;
/** A long page takes less than half of this while it is captured. */
const MEMORY_PER_WORKER = GB / 4;

export interface Machine {
  cores: number;
  /** In bytes. */
  memory: number;
}

/** The numbers in a file of the kernel. Empty when there is none, as on macOS and Windows. */
function numbersIn(file: string): number[] {
  try {
    return readFileSync(file, 'utf-8').trim().split(/\s+/).map(Number);
  } catch {
    return [];
  }
}

/** The cores that a container may use. `max` or `-1` instead of a number means all of them. */
export function coreLimit(cgroup = '/sys/fs/cgroup'): number {
  const [quota, period] = [numbersIn(`${cgroup}/cpu.max`), [...numbersIn(`${cgroup}/cpu/cpu.cfs_quota_us`), ...numbersIn(`${cgroup}/cpu/cpu.cfs_period_us`)]].find(
    (pair) => pair.length === 2,
  ) ?? [NaN, NaN];
  return quota! > 0 && period! > 0 ? quota! / period! : Infinity;
}

function thisMachine(): Machine {
  return {
    cores: Math.min(availableParallelism(), coreLimit()),
    // Node knows the limit of a container. macOS counts memory that it can free at once as used.
    memory: process.platform === 'darwin' ? totalmem() / 2 : process.availableMemory(),
  };
}

/** Two pages for each core, because a page waits about as long as it works. Fewer when memory is short. */
export function defaultWorkers({ cores, memory }: Machine = thisMachine()): number {
  const fit = Math.min(cores * 2, (memory - RESERVED_MEMORY) / MEMORY_PER_WORKER, MAX_WORKERS);
  return Math.max(MIN_WORKERS, Math.floor(fit));
}
