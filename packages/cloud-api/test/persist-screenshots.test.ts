import { describe, it, expect, beforeEach } from 'vitest';
import { InMemoryStore } from '../src/db/store.js';
import { getMemoryScreenshotStore, resetMemoryScreenshotStore, screenshotKey } from '../src/storage/screenshots.js';
import {
  parseScreenshotName,
  persistScreenshots,
  promoteRunCurrentScreenshotsToBaseline,
  selectApprovedBaselineScreenshots,
  type PendingScreenshot,
} from '../src/storage/persist-screenshots.js';

describe('parseScreenshotName', () => {
  it('parses a standard reporter image basename', () => {
    expect(parseScreenshotName('home_1440_chromium_0_baseline')).toEqual({
      route: '/home',
      viewport: 1440,
      browser: 'chromium',
      type: 'baseline',
    });
  });

  it('maps the root sentinel to /', () => {
    expect(parseScreenshotName('_root_390_webkit_2_current')?.route).toBe('/');
    expect(parseScreenshotName('0_index_1440_chromium_0_current')?.route).toBe('/');
  });

  it('recovers nested routes when knownRoutes are supplied (with or without CLI index prefix)', () => {
    const knownRoutes = ['/', '/blog/post-1', '/docs/api/v2'];
    expect(
      parseScreenshotName('0_blog_post-1_1440_chromium_0_current', knownRoutes),
    ).toEqual({
      route: '/blog/post-1',
      viewport: 1440,
      browser: 'chromium',
      type: 'current',
    });
    expect(
      parseScreenshotName('docs_api_v2_375_webkit_1_diff', knownRoutes),
    ).toEqual({
      route: '/docs/api/v2',
      viewport: 375,
      browser: 'webkit',
      type: 'diff',
    });
  });

  it('rejects unknown browsers and malformed names', () => {
    expect(parseScreenshotName('home_1440_safari_0_baseline')).toBeNull();
    expect(parseScreenshotName('not-an-image-name')).toBeNull();
    expect(parseScreenshotName('home_1440_chromium_0_unknown')).toBeNull();
  });
});

describe('persistScreenshots', () => {
  let store: InMemoryStore;
  beforeEach(async () => {
    store = new InMemoryStore();
    resetMemoryScreenshotStore();
    for (const id of ['user-1', 'u', 'u1']) {
      await store.createUser({ id, email: `${id}@example.com`, plan: 'free', createdAt: '2026-01-01T00:00:00Z' });
    }
  });

  it('writes bytes to the blob store and metadata to the run store, namespaced per user', async () => {
    const blobs = getMemoryScreenshotStore();
    const shots: PendingScreenshot[] = [
      { name: 'home_1440_chromium_0_baseline', type: 'baseline', bytes: new Uint8Array([1, 2, 3]) },
      { name: 'home_1440_chromium_0_current', type: 'current', bytes: new Uint8Array([4, 5]) },
    ];

    const count = await persistScreenshots(store, blobs, 'user-1', 'run-9', shots);
    expect(count).toBe(2);

    const records = await store.listScreenshots('run-9');
    expect(records.length).toBe(2);
    // Keys are namespaced under the user and run.
    for (const r of records) {
      expect(r.r2Key.startsWith('user-1/run-9/')).toBe(true);
      const bytes = await blobs.get(r.r2Key);
      expect(bytes).not.toBeNull();
    }
    expect(records.find((r) => r.type === 'baseline')?.sizeBytes).toBe(3);
  });

  // R-888
  it('stores the size of a picture, and none for bytes that are no PNG', async () => {
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 5, 0xa0, 0, 0, 0x0b, 0xb8]);
    await persistScreenshots(store, getMemoryScreenshotStore(), 'u', 'sizes', [
      { name: 'home_1440_chromium_0_baseline', type: 'baseline', bytes: png.map((byte) => 255 - byte) },
      { name: 'home_1440_chromium_0_current', type: 'current', bytes: png },
    ]);
    expect((await store.listScreenshots('sizes')).map(({ type, width, height }) => [type, width, height])).toEqual([['baseline', undefined, undefined], ['current', 1440, 3000]]);
  });

  it('holds up nothing else of the person while an image is read', async () => {
    let arrive = (_bytes: Uint8Array) => {};
    const slow: PendingScreenshot = { name: 'home_1440_chromium_0_current', type: 'current', bytes: () => new Promise((resolve) => (arrive = resolve)) };
    const first = persistScreenshots(store, getMemoryScreenshotStore(), 'u', 'slow', [slow]);
    const other: PendingScreenshot = { name: 'home_1440_chromium_0_current', type: 'current', bytes: new Uint8Array([1]) };
    expect(await persistScreenshots(store, getMemoryScreenshotStore(), 'u', 'other', [other])).toBe(1);
    // Erasing the account does not wait either, and the image that arrives later is not kept.
    expect(await store.eraseAccount('u', getMemoryScreenshotStore())).toMatchObject({ erased: true });
    arrive(new Uint8Array([2]));
    expect([await first, slow.id]).toEqual([0, undefined]);
    expect(await getMemoryScreenshotStore().get(screenshotKey('u', 'slow', 'current', '/home', 1440, 'chromium'))).toBeNull();
    expect(await store.listScreenshots('slow')).toEqual([]);
  }, 3_000);

  it('skips screenshots whose names do not parse and still persists the rest', async () => {
    const blobs = getMemoryScreenshotStore();
    const shots: PendingScreenshot[] = [
      { name: 'garbage', type: 'baseline', bytes: new Uint8Array([1]) },
      { name: 'pricing_768_firefox_0_diff', type: 'diff', bytes: new Uint8Array([9]) },
    ];
    const count = await persistScreenshots(store, blobs, 'u', 'r', shots);
    expect(count).toBe(1);
    expect((await store.listScreenshots('r')).length).toBe(1);
  });

  it('prefers current over baseline in selectApprovedBaselineScreenshots and promotes current on approval', async () => {
    const blobs = getMemoryScreenshotStore();
    await persistScreenshots(
      store,
      blobs,
      'u1',
      'r1',
      [
        { name: '0_blog_post-1_1440_chromium_0_baseline', type: 'baseline', bytes: new Uint8Array([1]) },
        { name: '0_blog_post-1_1440_chromium_0_current', type: 'current', bytes: new Uint8Array([2, 3]) },
        { name: '1_pricing_1440_chromium_0_current', type: 'current', bytes: new Uint8Array([4]) },
      ],
      { routes: ['/blog/post-1', '/pricing'] },
    );
    const allShots = await store.listScreenshots('r1');
    const selected = selectApprovedBaselineScreenshots(allShots);
    expect(selected).toHaveLength(2);
    expect(selected.find((s) => s.route === '/blog/post-1')?.type).toBe('current');
    expect(selected.find((s) => s.route === '/pricing')?.type).toBe('current');

    await promoteRunCurrentScreenshotsToBaseline(store, 'r1');
    const afterPromote = await store.listScreenshots('r1');
    expect(
      afterPromote.find((s) => s.route === '/pricing' && s.type === 'baseline'),
    ).toBeDefined();
  });
});
