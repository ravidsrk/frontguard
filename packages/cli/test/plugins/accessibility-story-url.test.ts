/**
 * The baseline gate must audit the URL capture opened. A hosted Storybook,
 * Ladle or Histoire keeps its directory; a normal route does not.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginContext } from '../../src/core/plugins.js';
import type { FrontguardConfig, ScreenshotResult } from '../../src/core/types.js';

const goto = vi.hoisted(() => vi.fn(async () => undefined));
const route = vi.hoisted(() => vi.fn(async (_matches: (url: URL) => boolean) => undefined));

vi.mock('playwright', () => ({
  chromium: {
    launch: async () => ({
      newContext: async () => ({
        route,
        newPage: async () => ({ goto, waitForSelector: async () => undefined }),
        close: async () => undefined,
      }),
      close: async () => undefined,
    }),
  },
}));

vi.mock('@axe-core/playwright', () => ({
  default: class {
    analyze = async () => ({ violations: [], passes: [], incomplete: [] });
  },
}));

import { createAccessibilityPlugin } from '../../src/plugins/accessibility.js';

function shot(path: string, discoveredVia: 'ladle' | 'histoire' | 'config' | 'storybook'): ScreenshotResult {
  return {
    route: { path, discoveredVia },
    viewport: 1280,
    browser: 'chromium',
    buffer: Buffer.alloc(0),
    domSnapshot: '',
    consoleErrors: [],
    timestamp: 0,
    duration: 0,
  };
}

function context(baseUrl: string): PluginContext {
  return {
    config: { baseUrl } as FrontguardConfig,
    logger: { debug() {}, info() {}, warn() {}, error() {} } as unknown as PluginContext['logger'],
    metadata: new Map(),
  };
}

describe('accessibility audit URL', () => {
  beforeEach(() => {
    goto.mockClear();
  });

  it('audits a hosted Ladle or Histoire preview at the captured directory', async () => {
    const plugin = createAccessibilityPlugin({ failOnViolation: true });
    const ctx = context('https://example.com/components');
    await plugin.setup!(ctx);
    await plugin.afterRender!(
      [
        shot('/?story=control--first&mode=preview', 'ladle'),
        shot('/__sandbox.html?storyId=button&variantId=primary', 'histoire'),
      ],
      ctx,
    );

    expect(goto.mock.calls.map((call) => call[0])).toEqual([
      'https://example.com/components/?story=control--first&mode=preview',
      'https://example.com/components/__sandbox.html?storyId=button&variantId=primary',
    ]);
  });

  // R-942: a chat widget that never stops loading would hold up the audit.
  it('leaves out what blockUrls names for the project and for the page', async () => {
    const plugin = createAccessibilityPlugin();
    const ctx = context('https://example.com');
    ctx.config.blockUrls = ['**/chat/**'];
    await plugin.setup!(ctx);
    const page = shot('/pricing', 'config');
    page.route.blockUrls = ['ads.example.net'];
    await plugin.afterRender!([page], ctx);
    const blocked = route.mock.calls[0][0];
    expect(['https://example.com/chat/poll', 'https://ads.example.net/a.js', 'https://example.com/app.js'].map((url) => blocked(new URL(url)))).toEqual([true, true, false]);
  });

  it('opens a normal route and a Storybook iframe where the capture does', async () => {
    const plugin = createAccessibilityPlugin();
    const ctx = context('https://example.com/components');
    await plugin.setup!(ctx);
    await plugin.afterRender!(
      [shot('/pricing', 'config'), shot('/iframe.html?id=button--primary', 'storybook')],
      ctx,
    );

    expect(goto.mock.calls.map((call) => call[0])).toEqual([
      'https://example.com/components/pricing',
      'https://example.com/components/iframe.html?id=button--primary',
    ]);
  });
});
