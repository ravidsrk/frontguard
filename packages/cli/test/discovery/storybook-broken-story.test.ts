/** Stories that Storybook cannot show, and stories picked with --routes. The markup is Storybook's own. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { chromium, type Browser } from 'playwright';
import { discoverAllRoutes } from '../../src/core/pipeline-discover.js';
import { storyIframePath } from '../../src/discovery/storybook.js';
import { executeTask } from '../../src/render/playwright.js';
import type { FrontguardConfig, Route } from '../../src/core/types.js';
import { logger } from '../../src/utils/logger.js';

const story = (id: string, extra: object = {}): object => ({ id, title: 'Button', name: id, type: 'story', ...extra });
const INDEX = {
  v: 5,
  entries: {
    good: story('button--good', { parameters: { frontguard: { threshold: 0.3 } } }),
    throws: story('button--throws'),
    skipped: story('button--skipped', { parameters: { frontguard: { skip: true } } }),
  },
};

const iframe = (id: string): string => {
  const [shown, phase] =
    id === 'button--good' ? ['main', 'completed'] : id === 'button--throws' ? ['errordisplay', 'errored'] : id === 'button--play' ? ['main', 'errored'] : ['errordisplay', ''];
  return `<!doctype html><body class="sb-show-${shown}"><div id="storybook-root">Button</div>
    <h1 id="error-message">${shown === 'main' ? '' : 'color is not defined'}</h1><code id="error-stack"></code>
    <script>window.__STORYBOOK_PREVIEW__ = { storyRenders: ${phase ? `[{ phase: '${phase}' }]` : '[]'}, channel: { once() {} } }</script>`;
};

describe('Storybook', () => {
  let browser: Browser;
  let server: Server;
  let url: string;
  beforeAll(async () => {
    browser = await chromium.launch();
    server = createServer((req, res) => {
      const { pathname, searchParams } = new URL(req.url!, 'http://x');
      if (pathname === '/index.json') res.setHeader('content-type', 'application/json').end(JSON.stringify(INDEX));
      else if (pathname === '/iframe.html') res.setHeader('content-type', 'text/html').end(iframe(searchParams.get('id')!));
      else res.writeHead(404).end();
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
    server?.close();
  });
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ['button--throws', 'color is not defined'],
    ['button--no-such-story', 'color is not defined'],
    ['button--play', 'its play function failed'],
    ['button--good', undefined],
  ])('says without a wait when %s is broken', async (id, problem) => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const started = Date.now();
    await executeTask(
      { route: { path: storyIframePath(id), label: 'Button', discoveredVia: 'storybook' }, viewport: 300, browser: 'chromium' },
      { baseUrl: url, viewports: [300], browsers: ['chromium'], threshold: 0.1, ignore: [], pageTimeout: 20_000 } as unknown as FrontguardConfig,
      new Map([['chromium', browser]]),
    );
    expect(warn.mock.calls.map(([text]) => text)).toEqual(
      problem ? [`The story Button @ 300px is broken in Storybook: ${problem}. Look at its picture before you save it`] : [],
    );
    expect(Date.now() - started).toBeLessThan(10_000);
  }, 60_000);

  it('opens every story picked with --routes in Storybook, also one that is not in the list', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const paths = ['button--good', 'button--skipped', 'button--god'].map(storyIframePath);
    const config = { baseUrl: 'http://localhost:3000', storybook: { url }, routes: paths } as unknown as FrontguardConfig;
    const routes: Route[] = await discoverAllRoutes(config);
    expect(config.baseUrl).toBe(url);
    expect(routes.map(({ path, discoveredVia, threshold }) => [path, discoveredVia, threshold])).toEqual([
      [paths[0], 'storybook', 0.3],
      [paths[1], 'storybook', undefined],
      [paths[2], 'storybook', undefined],
    ]);
    expect(warn.mock.calls.flat().filter((text) => String(text).includes('does not list'))).toHaveLength(2);
  }, 60_000);
});
