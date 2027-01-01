/**
 * Fix verification pipeline.
 *
 * Applies a {@link SuggestedFix} in a sandbox, re-renders the affected page,
 * and compares the result against the baseline the way a run does. The fix is
 * `verified` only when the page then looks the same: a regression can be a tiny spot,
 * so a small percentage proves nothing.
 *
 * Cleanup of the sandbox is guaranteed via try/finally, even on error.
 *
 * @module sandbox/verify-fix
 */

import type {
  DiffResult,
  SuggestedFix,
  FixVerification,
  FrontguardConfig,
} from '../core/types.js';
import type { Sandbox, SandboxScreenshotParams } from './types.js';
import { LocalSandbox } from './local.js';
import { DaytonaSandbox } from './daytona.js';
import { assertSafeCssPatch } from './css-sanitize.js';
import { routeUrl } from '../discovery/story-url.js';
import { isNearHost } from '../utils/local-https.js';
import { logger } from '../utils/logger.js';
import { compareScreenshot } from '../diff/pixel.js';

/** Selects a sandbox implementation. */
export function createSandbox(kind: 'local' | 'daytona'): Sandbox {
  return kind === 'daytona' ? new DaytonaSandbox() : new LocalSandbox();
}

/** The warning of the last fix, so that ten fixes do not say it ten times. */
let lastFallback = '';

/** Options for {@link verifyFix}. */
export interface VerifyFixOptions {
  /** Base URL of the running app (to build the route URL). */
  baseUrl: string;
  /** Sandbox kind. Defaults to `local`. */
  sandbox?: 'local' | 'daytona';
  /** Override sandbox instance (for testing). */
  sandboxImpl?: Sandbox;
  /** The same for the one that takes over from Daytona. */
  localImpl?: Sandbox;
}

/**
 * Verifies a suggested fix by applying it in a sandbox, re-rendering, and
 * comparing to the baseline.
 *
 * @param diff   - The regression diff (must have `baselineImage`).
 * @param fix    - The fix to verify.
 * @param config - Run config (for threshold).
 * @param opts   - Verification options.
 * @returns A {@link FixVerification} result.
 */
export async function verifyFix(
  diff: DiffResult,
  fix: SuggestedFix,
  config: FrontguardConfig,
  opts: VerifyFixOptions,
): Promise<FixVerification> {
  if (!diff.baselineImage) {
    return { fixApplied: false, diffPercentage: 100, verified: false, error: 'No baseline image to verify against.' };
  }

  const requestedKind = opts.sandbox ?? 'local';
  let sandbox = opts.sandboxImpl ?? createSandbox(requestedKind);

  try {
    const url = routeUrl(opts.baseUrl, diff.route);
    if (fix.fixType === 'css') {
      assertSafeCssPatch(fix.patch);
    }
    try {
      const { hostname } = new URL(url);
      if (requestedKind === 'daytona' && (isNearHost(hostname) || /\.(?:local|internal)$/.test(hostname))) {
        throw new Error(`Daytona cannot open ${new URL(url).origin}, because only this machine or its network can reach that address`);
      }
      await sandbox.create();
    } catch (createErr) {
      if (requestedKind !== 'daytona') throw createErr;
      // Daytona needs a key, its SDK, our snapshot and an address that it can open. A browser here needs none of them.
      const reason = `Fixes are tried in a browser on this machine. ${createErr instanceof Error ? createErr.message : String(createErr)}`;
      if (reason !== lastFallback) logger.warn(reason);
      lastFallback = reason;
      await sandbox.destroy().catch(() => {});
      sandbox = opts.localImpl ?? createSandbox('local');
      await sandbox.create();
    }
    await sandbox.applyPatch({ type: fix.fixType, content: fix.patch });

    const params: SandboxScreenshotParams = {
      url,
      viewport: diff.viewport,
      browser: diff.browser,
      viewportHeight: config.viewportHeight,
      maxHeight: config.maxHeight,
      capture: {
        task: {
          route: diff.route,
          viewport: diff.viewport,
          browser: diff.browser,
          mode: diff.mode,
          modeConfig: diff.modeConfig,
        },
        config: { ...config, baseUrl: opts.baseUrl },
      },
    };
    const afterBuffer = await sandbox.screenshot(params);

    const threshold =
      typeof diff.route.threshold === 'number' ? diff.route.threshold : config.threshold;
    const after = compareScreenshot(
      {
        route: diff.route,
        viewport: diff.viewport,
        browser: diff.browser,
        buffer: afterBuffer,
        domSnapshot: '',
        consoleErrors: [],
        timestamp: Date.now(),
        duration: 0,
      },
      diff.baselineImage,
      threshold,
      { enabled: config.ssimFallback, ssimThreshold: config.ssimThreshold },
    );
    if (after.status === 'error') throw new Error(after.error);
    const afterDiff = after.diffPercentage;
    const verified = after.status === 'pass' || after.looksSame === true;

    logger.debug(
      `Fix verification for ${diff.route.path}: after-fix diff ${afterDiff.toFixed(2)}% ` +
        `(threshold ${(threshold * 100).toFixed(2)}%) → ${verified ? 'verified' : 'rejected'}`,
    );

    // A page that was rendered differently says little about the fix.
    const difference = verified ? undefined : sandbox.difference?.(params);
    if (difference) logger.info(`The fix for ${diff.route.path} could not be verified: ${difference}`);
    return {
      fixApplied: true,
      diffPercentage: afterDiff,
      verified,
      ...(difference ? { error: `${difference}.` } : {}),
    };
  } catch (err) {
    return {
      fixApplied: false,
      diffPercentage: 100,
      verified: false,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    // Cleanup is guaranteed — no leaked sandboxes even on crash.
    await sandbox.destroy().catch(() => {});
  }
}
