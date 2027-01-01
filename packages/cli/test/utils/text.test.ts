import { describe, expect, it } from 'vitest';
import { oneLineError, rule, withoutLogs } from '../../src/utils/text.js';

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

it('withoutLogs leaves out what a browser printed and what Playwright did, and nothing else', () => {
  const launch = 'Failed to launch chromium: browserType.launch: Failed\nBrowser logs:\n\n<launching> /chrome --headless\n[pid=7] killed\nCall log:\n\u001b[2m  - <launching>\u001b[22m';
  expect(withoutLogs(launch)).toBe('Failed to launch chromium: browserType.launch: Failed');
  expect(withoutLogs('Failed to crawl /b: page.goto: Timeout 1ms exceeded.\nCall log:\n\u001b[2m  - navigating to "/b"\u001b[22m')).toBe(
    'Failed to crawl /b: page.goto: Timeout 1ms exceeded (navigating to "/b")',
  );
  expect(withoutLogs('two\n  lines')).toBe('two\n  lines');
});

// R-1195
it('draws a line that fits the terminal', () => {
  expect([rule(40), rule(200)].map(({ length }) => length)).toEqual([40, 60]);
});
