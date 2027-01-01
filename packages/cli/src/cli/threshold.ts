import { SetupError } from '../core/pipeline-errors.js';

export interface ParsedThresholdRatio {
  ratio: number;
  legacyPercentage: boolean;
}

/** Parse the public threshold boundary into the internal 0-1 ratio. */
export function parseThresholdRatio(raw: string): ParsedThresholdRatio {
  const trimmed = raw.trim();
  const value = Number(trimmed);

  if (trimmed.length === 0 || !Number.isFinite(value) || value < 0 || value > 100) {
    throw new SetupError(`Invalid --threshold value "${trimmed}": expected a number from 0 to 1, such as 0.01 for 1%`);
  }

  if (value > 1) {
    return { ratio: Number((value / 100).toPrecision(6)), legacyPercentage: true };
  }

  return { ratio: value, legacyPercentage: false };
}
