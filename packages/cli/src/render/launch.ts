/**
 * Starts Chromium with its sandbox: what stands between the machine and a page that tries to break out.
 * Playwright leaves it off unless it is asked for.
 *
 * Root cannot use it, and some systems do not let anybody: Docker with its default settings, and
 * Ubuntu from 23.10 on for programs that it does not know. Chromium does not start there, so it starts without.
 *
 * @module render/launch
 */

import type { Browser, BrowserType, LaunchOptions } from 'playwright';
import { logger } from '../utils/logger.js';
import { chromiumLaunchArgs } from './chromium-args.js';

/** What Playwright and Chromium say when the sandbox cannot be set up. */
const NO_SANDBOX_ERROR = /sandboxing failed|no usable sandbox|SUID sandbox|without --no-sandbox/i;

/** Parts of the CLI load from bundles of their own, and all of them share what the first launch found out. */
const SHARED = Symbol.for('frontguard.chromium-sandbox');
const known = globalThis as { [SHARED]?: false };

/** Why Chromium starts without its sandbox. Nothing when it is not known to. */
export function sandboxOffReason(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.FRONTGUARD_CHROMIUM_NO_SANDBOX === '1') return 'FRONTGUARD_CHROMIUM_NO_SANDBOX=1 is set';
  if (process.platform === 'linux' && process.getuid?.() === 0) return 'root cannot use it';
  return known[SHARED] === false ? 'this system does not allow it' : undefined;
}

type Launcher = Pick<BrowserType, 'launch'>;

/** Launches the browser `name`. For Chromium, with its sandbox where that works. */
export async function launchBrowser(launcher: Launcher, name: string, options: LaunchOptions = {}): Promise<Browser> {
  if (name !== 'chromium') return launcher.launch(options);
  const args = chromiumLaunchArgs();
  if (sandboxOffReason() !== undefined) return launcher.launch({ ...options, args });
  try {
    return await launcher.launch({ ...options, args, chromiumSandbox: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!NO_SANDBOX_ERROR.test(message)) throw err;
    known[SHARED] = false;
    logger.debug('Chromium cannot use its sandbox on this system, so it starts without it');
    return launcher.launch({ ...options, args });
  }
}
