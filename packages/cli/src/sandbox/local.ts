/**
 * Local Playwright sandbox for fix verification.
 *
 * Renders a URL with the generated CSS patch injected as a stylesheet, using a
 * locally-launched Playwright browser. This is the zero-dependency fallback
 * that works without Daytona.
 *
 * @module sandbox/local
 */

import type { FrontguardConfig } from '../core/types.js';
import type { Sandbox, SandboxPatch, SandboxScreenshotParams } from './types.js';
import { assertSafeCssPatch } from './css-sanitize.js';
import { assertHttpUrl } from '../discovery/story-url.js';
import { chromiumLaunchArgs } from '../render/chromium-args.js';
import { logger } from '../utils/logger.js';

/** Local Playwright-based sandbox. */
export class LocalSandbox implements Sandbox {
  private cssPatches: string[] = [];
  private blockedRequests = 0;

  async create(): Promise<void> {
    // Nothing to boot ahead of time — browsers are launched per screenshot to
    // support multiple engines. We just verify Playwright is importable.
    try {
      await import('playwright');
    } catch {
      throw new Error(
        'Local sandbox requires Playwright. Install it: npm install playwright',
      );
    }
  }

  async applyPatch(patch: SandboxPatch): Promise<void> {
    if (patch.type === 'css') {
      this.cssPatches.push(assertSafeCssPatch(patch.content));
    } else {
      // HTML/config patches can't be applied via simple injection — log and skip.
      logger.debug(`LocalSandbox: ignoring non-CSS patch of type "${patch.type}"`);
    }
  }

  async screenshot(params: SandboxScreenshotParams): Promise<Buffer> {
    const target = assertHttpUrl(params.url, 'sandbox url');
    this.blockedRequests = 0;
    const pw = await import('playwright');
    const { executeTask } = await import('../render/playwright.js');
    const capture = params.capture ?? captureFor(target, params);
    const browser = await pw[params.browser].launch({
      headless: true,
      args: params.browser === 'chromium' ? chromiumLaunchArgs() : undefined,
    });
    try {
      // The same code as the normal capture, so the page differs only by the patch.
      const shot = await executeTask(
        capture.task,
        capture.config,
        new Map([[params.browser, browser]]),
        {
          css: this.cssPatches,
          // The patch comes from a model, so the page may only reach its own origin.
          prepareContext: (context) =>
            context.route('**/*', async (route) => {
              try {
                const url = route.request().url();
                if (url.startsWith('about:') || new URL(url).origin === target.origin) {
                  // On to the `blockUrls` rules, if there are any.
                  await route.fallback();
                } else {
                  this.blockedRequests++;
                  await route.abort('blockedbyclient');
                }
              } catch {
                await route.abort('blockedbyclient').catch(() => {});
              }
            }),
        },
      );
      return shot.buffer;
    } finally {
      await browser.close();
    }
  }

  difference(): string | undefined {
    if (this.blockedRequests === 0) return undefined;
    return `the check blocks requests to other hosts, and this page made ${this.blockedRequests}`;
  }

  async destroy(): Promise<void> {
    this.cssPatches = [];
  }
}

/** A plain capture of `url`, for a caller that has no capture to repeat. */
function captureFor(
  url: URL,
  params: SandboxScreenshotParams,
): NonNullable<SandboxScreenshotParams['capture']> {
  return {
    task: {
      route: { path: url.pathname + url.search + url.hash, discoveredVia: 'config' },
      viewport: params.viewport,
      browser: params.browser,
    },
    config: {
      version: 1,
      baseUrl: url.origin,
      viewports: [params.viewport],
      browsers: [params.browser],
      threshold: 0,
      ignore: [],
      viewportHeight: params.viewportHeight,
      maxHeight: params.maxHeight ?? 0,
    } as unknown as FrontguardConfig,
  };
}
