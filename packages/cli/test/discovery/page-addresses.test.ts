import { afterEach, describe, expect, it, vi } from 'vitest';
import { discoverAllRoutes } from '../../src/core/pipeline-discover.js';
import type { FrontguardConfig, RouteEntry } from '../../src/core/types.js';
import { pageUrl } from '../../src/discovery/story-url.js';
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
    // The name alone has to lead to the same page: the capture and the checks after it only know the name.
    for (const path of [route, name]) for (const via of ['config', 'filesystem']) expect(pageUrl(address, path, via)).toBe(opens);
    expect(resolveMonitorUrls([route], address)).toEqual([opens]);
    if (route === '/') expect(resolveMonitorUrls([], address)).toEqual([opens]);
  });

  it('keeps the settings of /, and lists a page once', async () => {
    const address = 'https://example.com/#/pricing';
    expect(await discover(address, [{ path: '/', threshold: 0.2 }])).toMatchObject([{ path: '/#/pricing', threshold: 0.2 }]);
    expect((await discover(address, ['/', '/#/pricing', '/about'])).map(({ path }) => path)).toEqual(['/#/pricing', '/about']);
  });
});
