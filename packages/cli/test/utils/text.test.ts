import { describe, expect, it } from 'vitest';
import { oneLineError } from '../../src/utils/text.js';

describe('oneLineError', () => {
  it('keeps what Playwright was waiting for and drops the rest of its call log', () => {
    const message =
      "page.waitForSelector: Timeout 2000ms exceeded.\nCall log:\n\u001b[2m  - waiting for locator('#total') to be visible\u001b[22m\n\u001b[2m    - retrying\u001b[22m\n";
    expect(oneLineError(message)).toBe(
      "page.waitForSelector: Timeout 2000ms exceeded (waiting for locator('#total') to be visible)",
    );
  });

  it('leaves other messages alone', () => {
    expect(oneLineError('dimension mismatch')).toBe('dimension mismatch');
  });
});
