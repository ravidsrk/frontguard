import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser } from 'playwright';
import { probeCaptureEnvironment, renderPages } from '../../src/render/playwright.js';
import type { FrontguardConfig } from '../../src/core/types.js';

describe('the time zone of a capture mode', () => {
  let browser: Browser;
  beforeAll(async () => { browser = await chromium.launch(); });
  afterAll(() => browser?.close());

  const probe = async (shown: string, expected: string): Promise<unknown> => {
    const context = await browser.newContext({ timezoneId: shown });
    try {
      return await probeCaptureEnvironment(await context.newPage(), { timezoneId: expected }, '/', 'zone');
    } finally {
      await context.close();
    }
  };

  // Chromium gives each of these another name than people do.
  it.each(['Asia/Kolkata', 'Asia/Calcutta', 'Europe/Kyiv', 'America/Argentina/Buenos_Aires', 'Etc/UTC', 'GMT', 'UTC'])(
    'accepts %s, whatever the browser calls it',
    async (zone) => expect(await probe(zone, zone)).toMatchObject({ timeZone: expect.any(String) }),
  );

  it.each([['UTC', 'Asia/Kolkata'], ['Africa/Lagos', 'Europe/Berlin']])('refuses %s where the mode asks for %s', async (shown, expected) => {
    await expect(probe(shown, expected)).rejects.toThrow(`timezoneId expected ${expected}`);
  });
});

it('describes a page that cannot be opened without the colors of a terminal', async () => {
  const config = {
    version: 1, baseUrl: 'http://127.0.0.1:9', viewports: [320], browsers: ['chromium'], threshold: 0.1,
    workers: 1, pageTimeout: 5000, maxHeight: 1000, ignore: [], smartRender: false, outputDir: '/tmp/fg',
  } as FrontguardConfig;
  const [shot] = await renderPages([{ path: '/' }], config);
  expect(shot!.consoleErrors[0]).toContain('Render error:');
  expect(shot!.consoleErrors[0]).toContain('Call log:');
  expect(shot!.consoleErrors[0]).not.toContain('\u001b');
}, 60_000);
