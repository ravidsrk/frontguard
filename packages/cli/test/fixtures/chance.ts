/** Random choices that a seed repeats. */
/** Mulberry32. */
export function chance(seed: number) {
  const next = (): number => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const is = (share: number): boolean => next() < share;
  const some = <T>(all: readonly T[], share: number): T[] => all.filter(() => is(share));
  const one = <T>(all: readonly T[]): T => all[Math.floor(next() * all.length)]!;
  return { is, some, one };
}
