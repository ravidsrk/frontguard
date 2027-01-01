import { expect, it } from 'vitest';
import { differsPercent, limitPercent } from '../src/threshold.js';

// R-1395
it.each([[0.0005, '0.05%'], [0.0004, '0.04%'], [0.1, '10%'], [0.07, '7%'], [0.285, '28.5%'], [0, '0%'], [1, '100%']])('writes a limit of %s as people set it', (ratio, text) => {
  expect(limitPercent(ratio)).toBe(text);
});

// R-1400
it.each([[0, '0.00%'], [0.004, 'less than 0.01%'], [0.01, '0.01%'], [5.1, '5.10%']])('writes a difference of %s so that it is not lost', (percentage, text) => {
  expect(differsPercent(percentage)).toBe(text);
});
