import type { Browser, LaunchOptions } from 'playwright';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { launchBrowser, sandboxOffReason } from '../../src/render/launch.js';

const forget = (): void => void delete (globalThis as Record<symbol, unknown>)[Symbol.for('frontguard.chromium-sandbox')];
/** A browser that starts, or fails with `error` when it is asked to use its sandbox. */
const launcher = (error?: string) => {
  const asked: (boolean | undefined)[] = [];
  return {
    asked,
    launch: async ({ chromiumSandbox }: LaunchOptions = {}) => {
      asked.push(chromiumSandbox);
      if (error && chromiumSandbox) throw new Error(error);
      return {} as Browser;
    },
  };
};

describe('the sandbox of Chromium', () => {
  beforeEach(() => {
    forget();
    vi.stubEnv('FRONTGUARD_CHROMIUM_NO_SANDBOX', '');
    vi.spyOn(process, 'getuid').mockReturnValue(1000);
  });
  afterEach(() => {
    forget();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('is on', async () => {
    const chromium = launcher();
    await launchBrowser(chromium, 'chromium');
    expect(chromium.asked).toEqual([true]);
    expect(sandboxOffReason()).toBeUndefined();
  });

  it.each([
    'browserType.launch: Target page, context or browser has been closed\nBrowser logs:\nChromium sandboxing failed!',
    '[FATAL:zygote_host_impl_linux.cc(128)] No usable sandbox! If you are running on Ubuntu 23.10+',
  ])('is given up once and for all where the system does not allow it: %s', async (error) => {
    const chromium = launcher(error);
    await launchBrowser(chromium, 'chromium');
    await launchBrowser(chromium, 'chromium');
    expect(chromium.asked).toEqual([true, undefined, undefined]);
    expect(sandboxOffReason()).toBe('this system does not allow it');
  });

  it('is tried without after any other failure, which can be how this system refuses it', async () => {
    const chromium = launcher('browserType.launch: Target page, context or browser has been closed');
    await launchBrowser(chromium, 'chromium');
    expect(chromium.asked).toEqual([true, undefined]);
    expect(sandboxOffReason()).toBe('this system does not allow it');
  });

  it('is not given up when Chromium does not start without it either, and the first error counts', async () => {
    const asked: (boolean | undefined)[] = [];
    const launch = async ({ chromiumSandbox }: LaunchOptions = {}): Promise<Browser> => {
      asked.push(chromiumSandbox);
      throw new Error(chromiumSandbox ? 'Executable does not exist' : 'another');
    };
    await expect(launchBrowser({ launch }, 'chromium')).rejects.toThrow('Executable does not exist');
    expect(asked).toEqual([true, undefined]);
    expect(sandboxOffReason()).toBeUndefined();
  });

  it.each([
    'browserType.launch: Timeout 180000ms exceeded.\nCall log:\n  - <launching>',
    'Timeout 180000ms exceeded.',
  ])('is not given up after a timeout, which would double the wait: %s', async (error) => {
    const chromium = launcher(error);
    await expect(launchBrowser(chromium, 'chromium')).rejects.toThrow('exceeded');
    expect(chromium.asked).toEqual([true]);
    expect(sandboxOffReason()).toBeUndefined();
  });

  it('is off for root, with the setting, and does not concern other browsers', async () => {
    const chromium = launcher();
    vi.mocked(process.getuid!).mockReturnValue(0);
    if (process.platform === 'linux') expect(sandboxOffReason()).toBe('root cannot use it');
    vi.mocked(process.getuid!).mockReturnValue(1000);
    expect(sandboxOffReason({ FRONTGUARD_CHROMIUM_NO_SANDBOX: '1' })).toContain('FRONTGUARD_CHROMIUM_NO_SANDBOX=1');
    await launchBrowser(chromium, 'firefox');
    expect(chromium.asked).toEqual([undefined]);
  });
});
