import { afterEach, describe, expect, it, vi } from 'vitest';
import { discoverAllRoutes } from '../../src/core/pipeline-discover.js';
import type { FrontguardConfig, RouteEntry } from '../../src/core/types.js';
import { pageUrl, routeUrl } from '../../src/discovery/story-url.js';
import { resolveMonitorUrls } from '../../src/plugins/monitor.js';
import cases from './page-addresses.json' with { type: 'json' };

describe('which page a route is (R-343, R-345)', () => {
  afterEach(() => vi.restoreAllMocks());

  const discover = async (baseUrl: string, routes: RouteEntry[]) => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    return discoverAllRoutes({ baseUrl, routes } as FrontguardConfig);
  };

  it.each(cases)('at $address, $route opens $opens as $name', async ({ address, route, opens, name }) => {
    const [page] = await discover(address, [route]);
    expect(page!.path).toBe(name);
    // The capture and the checks after it all ask this.
    expect(routeUrl(address, page!)).toBe(opens);
    for (const via of ['config', 'filesystem']) expect(pageUrl(address, route, via)).toBe(opens);
    // `/` and its name are the same page.
    if (route === '/') expect(pageUrl(address, name)).toBe(opens);
    expect(resolveMonitorUrls([route], address)).toEqual([opens]);
    if (route === '/') expect(resolveMonitorUrls([], address)).toEqual([opens]);
  });

  it('keeps a baseline for each page when only a secret tells them apart', async () => {
    const pages = await discover('https://example.com', ['/invite?token=one', '/invite?token=two', '/invite?token=one']);
    const names = pages.map(({ path }) => path);
    expect(names).toEqual([names[0], expect.stringMatching(/^\/invite#[0-9a-f]{8}$/), names[0]]);
    expect(names[0]).toMatch(/^\/invite#[0-9a-f]{8}$/);
    expect(names[1]).not.toBe(names[0]);
    expect(pages.map((page) => routeUrl('https://example.com', page))).toEqual(
      ['one', 'two', 'one'].map((token) => `https://example.com/invite?token=${token}`),
    );
    // The order of the list says nothing.
    const turned = await discover('https://example.com', ['/invite?token=two', '/invite?token=one']);
    expect(turned.map(({ path }) => path)).toEqual([names[1], names[0]]);
    // A page that has the name already keeps it.
    expect((await discover('https://example.com', ['/invite?token=one', '/invite'])).map(({ path }) => path)[1]).toBe('/invite');
  });

  it('keeps the settings of /, and lists a page once', async () => {
    const address = 'https://example.com/#/pricing';
    expect(await discover(address, [{ path: '/', threshold: 0.2 }])).toMatchObject([{ path: '/#/pricing', threshold: 0.2 }]);
    expect((await discover(address, ['/', '/#/pricing', '/about'])).map(({ path }) => path)).toEqual(['/#/pricing', '/about']);
  });
});
