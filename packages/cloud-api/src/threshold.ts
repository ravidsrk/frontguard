export type ThresholdComparison = -1 | 0 | 1;

/** Compare percentage-point output with a ratio threshold without float-boundary drift. */
export function compareDiffToThreshold(
  diffPercentage: number,
  thresholdRatio: number,
): ThresholdComparison {
  if (!Number.isFinite(diffPercentage) || !Number.isFinite(thresholdRatio)) return 1;

  const thresholdPercentage = thresholdRatio * 100;
  const delta = diffPercentage - thresholdPercentage;
  const tolerance =
    Number.EPSILON * 8 * Math.max(1, Math.abs(diffPercentage), Math.abs(thresholdPercentage));

  if (Math.abs(delta) <= tolerance) return 0;
  return delta < 0 ? -1 : 1;
}

/** How much differs. A few pixels of a large picture are not "0.00%" next to a red result. */
export const differsPercent = (percentage: number): string =>
  percentage > 0 && percentage < 0.01 ? 'less than 0.01%' : `${percentage.toFixed(2)}%`;

/** A limit as people set it. Rounded further, a change of 0.06% could seem to be below a limit of 0.05%. */
export const limitPercent = (ratio: number): string => `${Number((ratio * 100).toFixed(4))}%`;
