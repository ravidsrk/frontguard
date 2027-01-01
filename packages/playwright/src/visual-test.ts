import { createHash } from 'node:crypto';
import * as path from 'node:path';
import { PNG } from 'pngjs';
import { test as playwrightTest, type Page, type Route, type TestInfo } from '@playwright/test';
import type { VisualTestOptions, VisualTestResult } from './types.js';
import { assertComparable, compareImages } from './diff.js';
import { analyzeWithAI, warnOnce } from './ai.js';
import { BaselineStorage } from './storage.js';
import { coverPage, resolveRedactSelectors, scrubPage, uncoverPage } from '../../cli/src/render/redaction.js';
export { DEFAULT_SENSITIVE_SELECTORS } from '../../cli/src/render/redaction.js';
import { elementText, firstLine } from '../../cli/src/plugins/page-text.js';
import { recordTextSnapshots } from './text-snapshot.js';
import type { TextSnapshotKind } from './types.js';
import {
  coverRectsInPage,
  freezeDateInPage,
  freezeDateScript,
  holdTransitionsInPage,
  inPage,
  loadLazyPictures,
  raiseCoversInPage,
} from '../../cli/src/render/page-scripts.js';
import { hiddenInside } from '../../cli/src/render/hidden-inside.js';
import { formatPercent } from '../../cli/src/utils/text.js';
import { hideShownParts, showHiddenParts } from '../../cli/src/render/hidden-parts.js';

/** Default frozen timestamp when `freezeTime: true` (`2024-01-01T00:00:00.000Z`, matching CLI). */
export const DEFAULT_FREEZE_TIMESTAMP = 1704067200000;

/** True when running in a CI environment (`CI` env var set and not `'0'` / `'false'`). */
export function isCIEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.CI?.trim().toLowerCase();
  return Boolean(raw && raw !== '0' && raw !== 'false');
}

/**
 * Resolve `freezeTime` option (`true`, epoch ms number, or ISO 8601 string) to
 * a numeric epoch millisecond timestamp, or `null` when disabled/invalid.
 */
export function resolveFreezeTimestamp(
  freezeTime: boolean | number | string | undefined,
): number | null {
  if (freezeTime === undefined || freezeTime === false) return null;
  if (freezeTime === true) return DEFAULT_FREEZE_TIMESTAMP;
  if (typeof freezeTime === 'number') return Number.isFinite(freezeTime) ? freezeTime : null;
  if (typeof freezeTime === 'string') {
    const parsed = Date.parse(freezeTime);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * Linear-time, ReDoS-safe URL matcher supporting `*` wildcards and
 * case-insensitive substring matching. All regex metacharacters (including `?`)
 * are matched literally.
 */
export function matchesBlockedUrl(url: string, patterns: readonly string[]): boolean {
  const lowerUrl = url.toLowerCase();
  for (const rawPattern of patterns) {
    const pattern = rawPattern.trim();
    if (!pattern) continue;
    const lowerPattern = pattern.toLowerCase();
    if (!lowerPattern.includes('*')) {
      if (lowerUrl.includes(lowerPattern)) return true;
      continue;
    }
    const segments = lowerPattern.split('*').filter((s) => s.length > 0);
    if (segments.length === 0) return true; // Pattern was only `*`
    let searchFrom = 0;
    let matched = true;
    for (const seg of segments) {
      const idx = lowerUrl.indexOf(seg, searchFrom);
      if (idx === -1) {
        matched = false;
        break;
      }
      searchFrom = idx + seg.length;
    }
    if (matched) return true;
  }
  return false;
}

function currentTestInfo(): TestInfo | undefined {
  try {
    return playwrightTest.info();
  } catch {
    // visualTest can also be called with a standalone Playwright Page.
    return undefined;
  }
}

function readablePart(value: string, maxLength: number): string {
  return value.slice(0, maxLength);
}

/**
 * The id of the first of the runs that `--repeat-each` makes of one test. Each has an id of its own,
 * and would get a baseline of its own, so the page would never be compared. An id that was not made
 * the way we know stays as it is.
 */
function firstRunId(testInfo: TestInfo): string {
  if (!testInfo.repeatEachIndex) return testInfo.testId;
  const [file = '', ...titles] = testInfo.titlePath;
  const test = `[project=${testInfo.project.name}]${file.replaceAll('\\', '/')}\x1e${titles.join('\x1e')}`;
  const idOf = (text: string): string =>
    testInfo.testId.replace(/-.*/, `-${createHash('sha1').update(text).digest('hex').slice(0, 20)}`);
  return idOf(`${test} (repeat:${testInfo.repeatEachIndex})`) === testInfo.testId ? idOf(test) : testInfo.testId;
}

/** The three pictures, under the names that Playwright's own report shows as one comparison. A test that is over takes none. */
async function attachPictures(name: string, { baselinePath, currentPath, diffPath }: VisualTestResult): Promise<void> {
  const testInfo = currentTestInfo();
  if (typeof testInfo?.attach !== 'function') return;
  // The name becomes the name of a file, and those have a limit of 255 bytes.
  const short = Buffer.byteLength(name) <= 150 ? name : `${Buffer.from(name).subarray(0, 140).toString().replace(/\uFFFD+$/, '')}-${createHash('sha1').update(name).digest('hex').slice(0, 8)}`;
  for (const [part, file] of [['expected', baselinePath], ['actual', currentPath], ['diff', diffPath]] as const) {
    if (file) await testInfo.attach(`${short}-${part}.png`, { path: file, contentType: 'image/png' }).catch(() => {});
  }
}

/** The operating systems that Playwright runs on, as people call them. */
const SYSTEMS: Partial<Record<NodeJS.Platform, string>> = { linux: 'Linux', darwin: 'macOS', win32: 'Windows' };

function getBaselineKey(page: Page, name: string, platform: NodeJS.Platform = process.platform): string {
  const testInfo = currentTestInfo();
  const viewport = page.viewportSize();
  const browser = page.context().browser()?.browserType().name()
    ?? testInfo?.project.use.browserName
    ?? null;
  const ownPath = (file: string): string =>
    platform === process.platform ? file : file.replace(/[\\/]/g, platform === 'win32' ? '\\' : '/');
  const testFile = testInfo ? ownPath(path.relative(testInfo.project.testDir, testInfo.file)) : null;
  const testName = testInfo ? testInfo.titlePath.slice(1).join(' ') : 'standalone';
  const viewportName = viewport ? `${viewport.width}x${viewport.height}` : 'default';
  const identity = {
    test: testInfo
      ? {
          id: firstRunId(testInfo),
          file: testFile,
          titlePath: testInfo.titlePath.map((part, i) => (i === 0 ? ownPath(part) : part)),
        }
      : null,
    project: testInfo?.project.name ?? null,
    browser,
    platform,
    caller: name,
    viewport,
  };
  const readable = [
    `test-${readablePart(`${testName} ${testFile ?? ''}`.trim(), 36)}`,
    `name-${readablePart(name, 20)}`,
    `project-${readablePart(testInfo?.project.name || 'default', 16)}`,
    `browser-${readablePart(browser ?? 'unknown', 12)}`,
    `platform-${readablePart(identity.platform, 10)}`,
    `viewport-${readablePart(viewportName, 15)}`,
  ].join('__');

  // JSON preserves the complete, untruncated dimensions for storage's digest.
  return `${readable}__identity-${JSON.stringify(identity)}`;
}

/** Lets the page's clock run at the real time again and puts the real `Math.random` back. */
async function restoreTimeAndRandom(page: Page, wasFrozen: boolean): Promise<void> {
  const clock = (page as { clock?: Page['clock'] }).clock;
  if (wasFrozen && typeof clock?.setSystemTime === 'function') {
    await clock.setSystemTime(Date.now()).catch(() => {});
  }
  await page
    .evaluate(() => {
      const saved = globalThis as unknown as Record<symbol, unknown>;
      const random = Symbol.for('frontguard.random');
      if (saved[random]) Math.random = saved[random] as () => number;
      delete saved[random];
      const date = Symbol.for('frontguard.date');
      if (saved[date]) {
        globalThis.Date = saved[date] as DateConstructor;
        Date.prototype.constructor = Date;
      }
      delete saved[date];
    })
    .catch(() => {});
}

/** Every option. Playwright does not check types, so a mistyped one would have no effect without a word. */
const OPTIONS: Record<keyof Required<VisualTestOptions>, 1> = {
  threshold: 1, fullPage: 1, mask: 1, maskRegions: 1, ai: 1, freezeTime: 1, seedRandom: 1, restoreAfter: 1, blockUrls: 1,
  captureAriaSnapshot: 1, textSnapshot: 1, baselineDir: 1, update: 1, selector: 1, redactSensitive: 1, waitForStable: 1,
};
/** The unknown ones that were named already. */
const told = new Set<string>();

async function compareVisual(
  page: Page,
  name: string,
  options: VisualTestOptions = {}
): Promise<VisualTestResult> {
  const opts = {
    threshold: 0.01,
    fullPage: true,
    ai: false as VisualTestOptions['ai'],
    freezeTime: false as VisualTestOptions['freezeTime'],
    baselineDir: '__visual_baselines__',
    update: process.env.FRONTGUARD_UPDATE === '1',
    ...options,
  };

  for (const option of Object.keys(options)) {
    if (option in OPTIONS || told.has(option)) continue;
    told.add(option);
    console.warn(`[frontguard] visualTest has no option "${option}", so it does nothing. It has: ${Object.keys(OPTIONS).join(', ')}.`);
  }

  const storage = new BaselineStorage(opts.baselineDir);

  // Freeze time if requested.
  const frozenTs = resolveFreezeTimestamp(opts.freezeTime);
  if (frozenTs !== null) {
    const clock = (page as { clock?: Page['clock'] }).clock;
    if (clock) {
      // Works on a page that is already loaded.
      await clock.setFixedTime(frozenTs).catch(() => {});
      // Changes something only if the clock did not take the time.
      await page.evaluate(freezeDateInPage, frozenTs).catch(() => {});
    } else {
      await page.addInitScript(freezeDateScript(frozenTs));
      await page.reload();
    }
  }

  // Seed Math.random with deterministic Mulberry32 PRNG if requested.
  if (opts.seedRandom !== undefined && opts.seedRandom !== false) {
    const seed = typeof opts.seedRandom === 'number' ? opts.seedRandom : 42;
    await page
      .evaluate((initialSeed: number) => {
        // Kept for `restoreAfter`.
        const saved = globalThis as unknown as Record<symbol, (() => number) | undefined>;
        saved[Symbol.for('frontguard.random')] ??= Math.random;
        let state = initialSeed >>> 0;
        Math.random = () => {
          state = (state + 0x6d2b79f5) >>> 0;
          let t = Math.imul(state ^ (state >>> 15), 1 | state);
          t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
      }, seed)
      .catch(() => {});
  }

  // Block matching network URLs if requested.
  let blockedRequestsCount: number | undefined;
  let routeInterceptor: ((route: Route) => Promise<void>) | undefined;
  if (opts.blockUrls && opts.blockUrls.length > 0 && typeof page.route === 'function') {
    blockedRequestsCount = 0;
    const patterns = opts.blockUrls;
    routeInterceptor = async (route) => {
      if (matchesBlockedUrl(route.request().url(), patterns)) {
        blockedRequestsCount = (blockedRequestsCount ?? 0) + 1;
        await route.abort();
      } else {
        // `continue()` would skip the test's own `page.route` mocks. It is left
        // for Playwright versions before 1.23, which have no `fallback()`.
        await (typeof route.fallback === 'function' ? route.fallback() : route.continue());
      }
    };
    await page.route('**/*', routeInterceptor);
  }

  const redactSelectors = resolveRedactSelectors(opts.redactSensitive);

  const hasMasks = Boolean(
    opts.mask?.length || opts.maskRegions?.length || redactSelectors.length,
  );
  const wantsTextSnapshot = Boolean(
    opts.captureAriaSnapshot || opts.textSnapshot?.json || opts.textSnapshot?.markdown,
  );
  let currentBuffer: Buffer;
  let settled: boolean | undefined;
  let windowPart: Awaited<ReturnType<typeof partOfWidePage>> = null;
  let onScreen = null as OnScreen | null;
  let ariaSnapshot: string | undefined;
  let jsonText: { body: string; missing?: string } | undefined;
  let markdownText: { body: string; missing?: string } | undefined;
  const textErrors: Array<{ kind: TextSnapshotKind; ext: string; message: string }> = [];
  try {
    // Load the pictures further down. The visible part of the page has its own already.
    if (opts.fullPage || opts.selector) {
      if (opts.fullPage) await showHiddenParts(page).catch(() => {});
      await loadLazyPictures(page).catch(() => {});
    }

    // Mask elements
    if (opts.mask?.length) {
      const wrong = await page.evaluate((selectors: string[]) => {
        const unread: string[] = [];
        for (const sel of selectors) {
          try {
            document.querySelectorAll(sel).forEach((el) => {
              // A child can have a visibility of its own. What is in its shadow root cannot be seen through opacity 0.
              for (const part of [el, ...el.querySelectorAll('*')] as HTMLElement[]) {
                if (!part.hasAttribute('data-frontguard-prev-style')) {
                  part.setAttribute('data-frontguard-prev-style', part.getAttribute('style') ?? '');
                }
                part.style.cssText += `;transition:none!important;visibility:hidden!important;${part === el ? 'opacity:0!important;' : ''}`;
              }
            });
          } catch {
            unread.push(sel);
          }
        }
        return unread;
      }, opts.mask);
      if (wrong?.length) throw new Error(`mask has a selector that the browser cannot read: ${wrong.join(', ')}`);
    }

    // Redact sensitive elements across Document, open Shadow DOM, and same-origin iframes.
    if (redactSelectors.length > 0) {
      await coverPage(page, redactSelectors, { hideMedia: true });
    }

    // Mask regions
    if (opts.maskRegions?.length) {
      await page.evaluate(opts.fullPage || opts.selector ? coverRectsInPage : coverRectsInWindow, { rects: opts.maskRegions });
      await page.evaluate(inPage(raiseCoversInPage));
    }

    const takeCapture = async (): Promise<Buffer> => {
      // A picture of the whole page moves what a phone shows of it, so the window is looked for once.
      onScreen = opts.fullPage && !opts.selector ? null : await shootOnScreen(page, name, opts.selector);
      if (onScreen) return onScreen.picture;
      windowPart ??= opts.fullPage || opts.selector ? null : await partOfWidePage(page);
      const clip = opts.selector ? await partOfWidePage(page, opts.selector) : windowPart;
      if (clip) return Buffer.from(await page.screenshot({ fullPage: true, clip, type: 'png' }));
      if (opts.selector && typeof (page as unknown as { locator?: unknown }).locator === 'function') {
        const rawLoc = (
          page as unknown as {
            locator: (s: string) => {
              first?: () => { screenshot: (o: { type: 'png' }) => Promise<Buffer> };
              screenshot?: (o: { type: 'png' }) => Promise<Buffer>;
            };
          }
        ).locator(opts.selector);
        const target = typeof rawLoc.first === 'function' ? rawLoc.first() : rawLoc;
        return Buffer.from(await target.screenshot!({ type: 'png' }));
      }
      return Buffer.from(await page.screenshot({ fullPage: opts.fullPage, type: 'png' }));
    };

    if (opts.waitForStable) {
      const stableCfg = typeof opts.waitForStable === 'object' ? opts.waitForStable : {};
      const maxAttempts = Math.max(2, stableCfg.maxAttempts ?? 3);
      const intervalMs = Math.max(0, stableCfg.intervalMs ?? 80);
      let prev = await takeCapture();
      settled = false;
      const stableTolerance = Math.min(opts.threshold, 0.0005);
      for (let attempt = 1; attempt < maxAttempts; attempt++) {
        if (intervalMs > 0) {
          await new Promise((r) => setTimeout(r, intervalMs));
        }
        const next = await takeCapture();
        if (prev.equals(next) || compareImages(prev, next, stableTolerance).passed) {
          prev = next;
          settled = true;
          break;
        }
        prev = next;
      }
      currentBuffer = prev;
    } else {
      currentBuffer = await takeCapture();
    }
    const unseen = opts.fullPage && !opts.selector ? await hiddenInside(page) : 0;
    if (unseen > 0) {
      console.warn(`[frontguard] "${name}" scrolls inside a part of the page, so its last ${unseen} pixels are not checked. Make the viewport that much taller to check all of it.`);
    }

    // Scrub redacted DOM values/text before capturing ARIA / JSON / Markdown text snapshots
    // so plaintext secrets never leak into saved text baselines or diffs.
    if (redactSelectors.length > 0 && wantsTextSnapshot) {
      await scrubPage(page, redactSelectors, { emptyFields: true });
    }

    if (opts.captureAriaSnapshot) {
      const rootSelector = opts.selector || 'body';
      if (typeof (page as unknown as { locator?: unknown }).locator === 'function') {
        try {
          const rawLoc = (
            page as unknown as {
              locator: (s: string) => {
                ariaSnapshot?: () => Promise<string>;
                first?: () => { ariaSnapshot?: () => Promise<string> };
              };
            }
          ).locator(rootSelector);
          if (typeof rawLoc?.ariaSnapshot === 'function') {
            ariaSnapshot = await rawLoc.ariaSnapshot();
          } else if (typeof rawLoc?.first === 'function') {
            const firstLoc = rawLoc.first();
            if (typeof firstLoc?.ariaSnapshot === 'function') {
              ariaSnapshot = await firstLoc.ariaSnapshot();
            }
          }
        } catch {
          // Fall back to evaluate tree below
        }
      }
      if (ariaSnapshot === undefined) {
        try {
          const evaluated = await page.evaluate((sel: string) => {
            const root = document.querySelector(sel) || document.body;
            if (!root) return '';
            const lines: string[] = [];
            const walk = (el: Element, depth: number) => {
              const role = el.getAttribute('role') || el.tagName.toLowerCase();
              const label =
                el.getAttribute('aria-label') ||
                (el as HTMLElement).innerText?.trim()?.slice(0, 50) ||
                '';
              lines.push(`${'  '.repeat(depth)}- ${role}${label ? ` "${label}"` : ''}`);
              for (const child of Array.from(el.children)) {
                walk(child, depth + 1);
              }
            };
            walk(root, 0);
            return lines.join('\n');
          }, rootSelector);
          ariaSnapshot = typeof evaluated === 'string' ? evaluated : '';
        } catch {
          ariaSnapshot = '';
        }
      }
    }
    if (opts.textSnapshot?.json) {
      const read = await readOptionalPageText(page, opts.textSnapshot.json, opts.mask);
      if ('error' in read) textErrors.push({ kind: 'json', ext: '.json', message: read.error });
      else jsonText = read;
    }
    if (opts.textSnapshot?.markdown) {
      const read = await readOptionalPageText(page, opts.textSnapshot.markdown, opts.mask);
      if ('error' in read) textErrors.push({ kind: 'markdown', ext: '.md', message: read.error });
      else markdownText = read;
    }
  } finally {
    const hold = async (isHeld: boolean): Promise<void> => {
      try {
        await page.evaluate(inPage(holdTransitionsInPage, ['data-frontguard-prev-style', 'data-frontguard-redact-prev-style'], isHeld));
      } catch {
        // The page can be closed. What went wrong before that is what the test has to say.
      }
    };
    if (opts.fullPage) await hideShownParts(page).catch(() => {});
    if (hasMasks) await hold(true);
    if (redactSelectors.length > 0) await uncoverPage(page).catch(() => {});
    if (hasMasks) {
      await page
        .evaluate(() => {
          const seenRoots = new Set<Document | ShadowRoot>();
          const restoreRoot = (root: Document | ShadowRoot) => {
            if (seenRoots.has(root)) return;
            seenRoots.add(root);

            root.querySelectorAll('[data-frontguard-prev-style]').forEach((el) => {
              const prev = el.getAttribute('data-frontguard-prev-style');
              el.removeAttribute('data-frontguard-prev-style');
              if (prev) {
                // A strict Content-Security-Policy changes only the attribute when that is set, so this comes first.
                (el as HTMLElement).style.cssText = prev;
                if (el.getAttribute('style') !== prev) el.setAttribute('style', prev);
              } else if (el.getAttribute('style') !== null) {
                // Chromium removes the attribute only after it was read. Else it leaves `style=""`.
                el.removeAttribute('style');
              }
            });
            root.querySelectorAll('[data-frontguard-mask-region]').forEach((el) => {
              el.remove();
            });

            root.querySelectorAll('*').forEach((el) => {
              if (el.shadowRoot) restoreRoot(el.shadowRoot);
              if (el.tagName.toLowerCase() === 'iframe') {
                try {
                  const doc = (el as HTMLIFrameElement).contentDocument;
                  if (doc) restoreRoot(doc);
                } catch {
                  // Cross-origin iframe
                }
              }
            });
          };

          restoreRoot(document);
        })
        .catch(() => {});
      await hold(false);
    }
    if (routeInterceptor && typeof page.unroute === 'function') {
      await page.unroute('**/*', routeInterceptor).catch(() => {});
    }
    if (opts.restoreAfter) await restoreTimeAndRandom(page, frozenTs !== null);
  }
  const current = Buffer.from(currentBuffer);

  const caller = opts.selector ? `${name}__${opts.selector}` : name;
  const baselineKey = getBaselineKey(page, caller);
  const textItems: Array<{ kind: TextSnapshotKind; ext: string; body: string; missing?: string }> = [];
  if (ariaSnapshot !== undefined) textItems.push({ kind: 'aria', ext: '.aria.txt', body: ariaSnapshot });
  if (jsonText !== undefined) textItems.push({ kind: 'json', ext: '.json', ...jsonText });
  if (markdownText !== undefined) textItems.push({ kind: 'markdown', ext: '.md', ...markdownText });

  // Load or create baseline (fail closed in CI when baseline is missing and update is off)
  const baseline = storage.readBaseline(baselineKey);
  // Version 0.2.2 named them so. Without a word, a page that has changed since would become the new baseline.
  const { width, height } = page.viewportSize() ?? {};
  const before = baseline === null ? storage.findOld(`${name}-${width ? `${width}x${height}` : 'default'}`) : undefined;
  const missingInCI = baseline === null && opts.update !== true && (before !== undefined || isCIEnv());
  const writing = !missingInCI && (baseline === null || opts.update === true);
  const textFailure = textErrors[0];
  if (writing && textFailure) throw new Error(textFailure.message);
  const recorded = textItems.length
    ? recordTextSnapshots(storage, baselineKey, textItems, writing)
    : [];
  for (const { kind, missing } of writing ? textItems : []) {
    // A text that comes late looks the same as none, so a person has to see this.
    if (missing && !recorded.some((row) => row.kind === kind)) {
      console.warn(`[frontguard] No text of ${missing} is saved for "${name}", because there was no such element after 2 seconds. If it should be there, look for a typing mistake, or wait for it before this check.`);
    }
  }
  const failed = textErrors.map((item) => ({
    kind: item.kind,
    status: 'error' as const,
    path: storage.textPath(baselineKey, item.ext),
  }));
  const textSnapshots = recorded.length + failed.length > 0 ? [...recorded, ...failed] : undefined;

  if (missingInCI) {
    storage.writeFile(baselineKey, 'current', current);
    const others = (Object.keys(SYSTEMS) as NodeJS.Platform[]).filter(
      (platform) => platform !== process.platform && storage.readBaseline(getBaselineKey(page, caller, platform)) !== null,
    );
    const system = SYSTEMS[process.platform] ?? process.platform;
    // Playwright's report does not break lines, so each one has to be short.
    const why = [
      'Run the tests once in CI with FRONTGUARD_UPDATE=1 and commit the baselines from that run.',
      others.length > 0
        ? `Each operating system has its own. This is ${system}, and there is only one for ${others.map((one) => SYSTEMS[one]).join(' and ')}.`
        : `Each operating system has its own. Yours only count if your computer runs ${system} too.`,
    ].join('\n');
    return {
      passed: false,
      message: before
        ? `The baseline for "${name}" is from version 0.2.2, which named it otherwise.\nCheck that the page is as it should be, save it with FRONTGUARD_UPDATE=1,\nand delete the old file: ${before}`
        : `Missing visual baseline for "${name}" in CI.\n${why}\nIt belongs at ${storage.getPath(baselineKey)}`,
      diffPercentage: 1,
      baselinePath: storage.getPath(baselineKey),
      currentPath: storage.getPath(baselineKey, 'current'),
      isNewBaseline: false,
      missingBaseline: true,
      ...(settled !== undefined ? { settled } : {}),
      ...(blockedRequestsCount !== undefined ? { blockedRequestsCount } : {}),
      ...(ariaSnapshot !== undefined ? { ariaSnapshot } : {}),
      ...(textSnapshots ? { textSnapshots } : {}),
    };
  }

  if (writing) {
    assertComparable(current);
    storage.writeBaseline(baselineKey, current);
    storage.writeFile(baselineKey, 'current', current);
    return {
      passed: true,
      diffPercentage: 0,
      baselinePath: storage.getPath(baselineKey),
      currentPath: storage.getPath(baselineKey, 'current'),
      isNewBaseline: true,
      ...(settled !== undefined ? { settled } : {}),
      ...(blockedRequestsCount !== undefined ? { blockedRequestsCount } : {}),
      ...(ariaSnapshot !== undefined ? { ariaSnapshot } : {}),
      ...(textSnapshots ? { textSnapshots } : {}),
    };
  }

  // Compare
  const diff = compareImages(baseline!, current, opts.threshold);

  // Attribute clusters to specific DOM selectors when clusters exist.
  // When `opts.selector` scopes the screenshot to a component, subtract that
  // component's document-space origin so DOM boxes match component-local clusters.
  if (diff.clusters && diff.clusters.length > 0) {
    try {
      const domBoxes = await page.evaluate(({ componentSelector, fullPage, part, seen }: { componentSelector: string | null; fullPage: boolean; part: { x: number; y: number } | null; seen: { left: number; top: number; scale: number } | null }) => {
        const root = document.documentElement;
        // A page that reads from right to left grows to the left, and its picture begins there.
        const isRtl = getComputedStyle(document.body ?? root).direction === 'rtl';
        const shown = window.visualViewport;
        const start = isRtl ? root.clientWidth - root.scrollWidth : 0;
        let originX = fullPage ? start : part ? part.x + start : (shown?.pageLeft ?? window.scrollX);
        let originY = fullPage ? 0 : part ? part.y : (shown?.pageTop ?? window.scrollY);
        // The picture is in pixels of the screen. A phone has two or three of them for each pixel of the page.
        // Without `initial-scale` a phone shows a wide page smaller, and a picture of its window has it that small too.
        const isWindow = !fullPage && !componentSelector && !part;
        const scale = seen?.scale ?? window.devicePixelRatio * (isWindow ? (shown?.scale ?? 1) : 1);
        let rootElements: Element[];

        if (componentSelector) {
          let compEl: Element | null = null;
          try {
            compEl = document.querySelector(componentSelector);
          } catch {
            compEl = null;
          }
          if (compEl) {
            const compRect = compEl.getBoundingClientRect();
            originX = compRect.left + window.scrollX;
            originY = compRect.top + window.scrollY;
            rootElements = [compEl, ...Array.from(compEl.querySelectorAll('*'))];
          } else {
            rootElements = Array.from(document.querySelectorAll('*'));
          }
        } else {
          rootElements = Array.from(document.querySelectorAll('*'));
        }

        if (seen) [originX, originY] = [seen.left + window.scrollX, seen.top + window.scrollY];

        const results: Array<{
          selector: string;
          x: number;
          y: number;
          width: number;
          height: number;
        }> = [];
        for (const el of rootElements) {
          const tag = el.tagName.toLowerCase();
          if (tag === 'html' || tag === 'body' || tag === 'head' || tag === 'script' || tag === 'style') {
            continue;
          }
          const rect = el.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) continue;
          const testId = el.getAttribute('data-testid');
          let selector = tag;
          if (testId) {
            selector = `[data-testid="${testId}"]`;
          } else if (el.id) {
            selector = `#${el.id}`;
          } else if (typeof el.className === 'string' && el.className.trim()) {
            const cls = el.className.trim().split(/\s+/).slice(0, 2).join('.');
            selector = `${tag}.${cls}`;
          }
          results.push({
            selector,
            x: (rect.left + window.scrollX - originX) * scale,
            y: (rect.top + window.scrollY - originY) * scale,
            width: rect.width * scale,
            height: rect.height * scale,
          });
        }
        return results;
      }, { componentSelector: opts.selector ?? null, fullPage: opts.fullPage !== false, part: windowPart, seen: onScreen && { left: onScreen.left, top: onScreen.top, scale: onScreen.scale } });

      if (Array.isArray(domBoxes) && domBoxes.length > 0) {
        for (const cluster of diff.clusters) {
          const cb = cluster.bbox;
          const clusterArea = Math.max(1, cb.width * cb.height);
          let bestSelector: string | undefined;
          let bestOverlap = 0;
          let bestIoU = 0;

          for (const item of domBoxes as Array<{
            selector?: string;
            bbox?: { x: number; y: number; width: number; height: number };
            x?: number;
            y?: number;
            width?: number;
            height?: number;
          }>) {
            if (!item || typeof item.selector !== 'string' || !item.selector.trim()) continue;
            const eb = item.bbox ?? {
              x: item.x ?? 0,
              y: item.y ?? 0,
              width: item.width ?? 0,
              height: item.height ?? 0,
            };
            if (eb.width <= 0 || eb.height <= 0) continue;

            // In whole pixels, as the changed area is. Or a button of 101.7 px overlaps it less than the box around does.
            const [left, top] = [Math.floor(eb.x), Math.floor(eb.y)];
            const [right, bottom] = [Math.ceil(eb.x + eb.width), Math.ceil(eb.y + eb.height)];
            const ix = Math.max(0, Math.min(cb.x + cb.width, right) - Math.max(cb.x, left));
            const iy = Math.max(0, Math.min(cb.y + cb.height, bottom) - Math.max(cb.y, top));
            const overlap = ix * iy;
            if (overlap <= 0) continue;

            const elArea = (right - left) * (bottom - top);
            const iou = overlap / (clusterArea + elArea - overlap);

            if (
              overlap > bestOverlap ||
              (overlap === bestOverlap && iou > bestIoU)
            ) {
              bestOverlap = overlap;
              bestIoU = iou;
              bestSelector = item.selector.trim();
            }
          }

          if (bestSelector) {
            cluster.targetSelector = bestSelector;
          }
        }
      }
    } catch {
      // Best-effort DOM attribution
    }
  }

  // Save current for debugging
  storage.writeFile(baselineKey, 'current', current);
  if (diff.diffBuffer) {
    storage.writeFile(baselineKey, 'diff', diff.diffBuffer);
  }

  const result: VisualTestResult = {
    passed: diff.passed,
    diffPercentage: diff.diffPercentage,
    windowMax: diff.windowMax,
    baselinePath: storage.getPath(baselineKey),
    currentPath: storage.getPath(baselineKey, 'current'),
    diffPath: diff.diffBuffer ? storage.getPath(baselineKey, 'diff') : undefined,
    ssim: diff.ssim,
    ...(diff.ssimOverride ? { ssimOverride: true } : {}),
    isNewBaseline: false,
    ...(settled !== undefined ? { settled } : {}),
    ...(diff.clusters && diff.clusters.length > 0 ? { clusters: diff.clusters } : {}),
    ...(blockedRequestsCount !== undefined ? { blockedRequestsCount } : {}),
    ...(ariaSnapshot !== undefined ? { ariaSnapshot } : {}),
    ...(textSnapshots ? { textSnapshots } : {}),
  };

  if (!diff.passed) {
    const pct = formatPercent(diff.diffPercentage * 100);
    const windowNote = diff.windowMax > 64 && diff.diffPercentage <= opts.threshold ? `, packed into one spot: ${diff.windowMax} of 256 pixels in a 16×16 square (limit 64)` : '';
    // Playwright's report does not wrap a line, so what to do has one of its own.
    const toKeep = isCIEnv()
      ? `run this test once in CI with FRONTGUARD_UPDATE=1 and commit the baseline from that run. This is ${SYSTEMS[process.platform] ?? process.platform}, and each operating system has its own.`
      : 'run this test with FRONTGUARD_UPDATE=1 to keep it.';
    result.message = `Visual regression detected for "${name}": ${pct} diff${windowNote}.
If the change is meant, ${toKeep}
Difference: ${result.diffPath ?? result.currentPath}`;
    await attachPictures(name, result);
  }

  // AI analysis if enabled and diff detected
  if (opts.ai && !diff.passed) {
    const aiOpts = typeof opts.ai === 'object' ? opts.ai : { provider: 'openai' as const };
    const outcome = await analyzeWithAI(baseline!, current, aiOpts, diff.diffBuffer);
    if (outcome.ai) result.ai = outcome.ai;
    if (outcome.aiError) {
      result.aiError = outcome.aiError;
      warnOnce(outcome.aiError);
    }
  }

  return result;
}

async function readOptionalPageText(
  page: Page,
  selector: string,
  masks: string[] | undefined,
): Promise<{ body: string; missing?: string } | { error: string }> {
  if (typeof page.locator !== 'function') return { body: '' };
  try {
    const body = await elementText(page, selector, masks);
    if (body !== undefined) return { body };
    return { body: '', missing: selector };
  } catch (err) {
    return { error: `The text of ${selector} could not be read. ${firstLine(err)}` };
  }
}

/** Covers rectangles with gray, like {@link coverRectsInPage}, but they count from the top left of the part that shows. */
function coverRectsInWindow(arg: { rects: Array<{ x: number; y: number; width: number; height: number }> }): void {
  const root = document.documentElement;
  const shown = window.visualViewport;
  // A phone shows a part of its window when something is wider than the screen. That part moves while a picture is taken, so
  // these boxes have their place on the page, and may not make it larger.
  const part = shown && window.innerWidth - shown.width > 0.5 ? shown : null;
  const isRtl = getComputedStyle(document.body ?? root).direction === 'rtl';
  const [left, top] = part ? [part.pageLeft, part.pageTop] : [0, 0];
  for (const { x, y, ...size } of arg.rects) {
    const width = part ? Math.min(size.width, (isRtl ? root.clientWidth : root.scrollWidth) - left - x) : size.width;
    const height = part ? Math.min(size.height, root.scrollHeight - top - y) : size.height;
    if (width <= 0 || height <= 0) continue;
    const box = document.createElement('div');
    box.setAttribute('data-frontguard-mask-region', 'true');
    box.style.cssText = `position:${part ? 'absolute' : 'fixed'};left:${left + x}px;top:${top + y}px;width:${width}px;height:${height}px;margin:0;background:#808080;z-index:999999;pointer-events:none;`;
    root.appendChild(box);
  }
}

/** How long web fonts may take, as in the CLI. */
const FONTS_MS = 5_000;

/** Whether Chromium would take another part than the element or the window, and why. Other browsers take the right one. */
async function isWiderThanScreen(page: Page, hasSelector: boolean): Promise<'rtl' | 'phone' | null> {
  const wide = await page.evaluate((hasSelector) => {
    const root = document.documentElement;
    if (getComputedStyle(document.body ?? root).direction === 'rtl' && root.scrollWidth > root.clientWidth) return 'rtl';
    if (!hasSelector || !window.visualViewport) return null;
    // On a computer the bar at the side is not in the part that shows either. Phones have none.
    const probe = document.createElement('div');
    probe.style.cssText = 'position:absolute;visibility:hidden;width:100px;height:100px;overflow:scroll;';
    root.appendChild(probe);
    const bar = probe.offsetWidth - probe.clientWidth;
    probe.remove();
    return window.innerWidth - bar - window.visualViewport.width > 0.5 ? 'phone' : null;
  }, hasSelector);
  // Anything else is a page of a test without a browser.
  if (wide !== 'rtl' && wide !== 'phone') return null;
  if ((page.context().browser()?.browserType().name() ?? 'chromium') !== 'chromium') return null;
  // Playwright waits for them only when it takes the picture, and by then the element was measured. A font that never comes may not hold up the test.
  await page.evaluate((limit) => Promise.race([document.fonts.ready.then(() => {}), new Promise<void>((done) => setTimeout(done, limit))]), FONTS_MS);
  return wide;
}

/**
 * Where the element or the window is in the picture of the whole page, when Chromium would take another part: on a page
 * that reads from right to left and is wider than the window, which grows to the left, and for an element on a phone
 * whose page is wider than the screen, which shows a part of a larger window. Null for every other page.
 */
async function partOfWidePage(page: Page, selector?: string): Promise<{ x: number; y: number; width: number; height: number } | null> {
  if (!(await isWiderThanScreen(page, Boolean(selector)))) return null;
  const target = selector ? page.locator(selector).first() : null;
  await target?.scrollIntoViewIfNeeded();
  const place = (el: Element | null) => {
    const root = document.documentElement;
    const isRtl = getComputedStyle(document.body ?? root).direction === 'rtl';
    const box = el?.getBoundingClientRect();
    const shown = window.visualViewport!;
    const left = (box ? box.left + window.scrollX : shown.pageLeft) + (isRtl ? root.scrollWidth - root.clientWidth : 0);
    const top = box ? box.top + window.scrollY : shown.pageTop;
    const { width, height } = box ?? shown;
    const [x, y] = [Math.floor(left), Math.floor(top)];
    return { x, y, width: Math.ceil(left + width) - x, height: Math.ceil(top + height) - y };
  };
  const clip = target ? await target.evaluate(place) : await page.evaluate(place, null);
  return clip.width > 0 && clip.height > 0 ? clip : null;
}

/** `position: fixed` and the like: what stays on the screen while the page scrolls. An element without a selector stands for all of them. */
function isPinnedInPage(el: Element | null): boolean {
  const pins = (part: Element): boolean => {
    try {
      if (part.matches(':modal, :popover-open')) return true;
    } catch {
      // A browser without popovers.
    }
    return ['fixed', 'sticky'].includes(getComputedStyle(part).position);
  };
  if (el) {
    for (let part: Element | null = el; part; part = part.assignedSlot ?? part.parentElement ?? ((part.getRootNode() as ShadowRoot).host as Element | undefined) ?? null) {
      if (pins(part)) return true;
    }
    return false;
  }
  const shows = (part: Element): boolean => {
    const { left, top, right, bottom } = part.getBoundingClientRect();
    return right > Math.max(left, 0) && bottom > Math.max(top, 0) && left < window.innerWidth && top < window.innerHeight;
  };
  const within = (root: Document | ShadowRoot): boolean =>
    [...root.querySelectorAll('*')].some((part) =>
      (!part.hasAttribute('data-frontguard-mask-region') && pins(part) && shows(part)) || (part.shadowRoot !== null && within(part.shadowRoot)));
  return within(document);
}

interface OnScreen {
  picture: Buffer;
  /** Where the picture begins, as `getBoundingClientRect` counts, and its pixels for each of the page. */
  left: number;
  top: number;
  scale: number;
}

/**
 * The element or the window as the screen shows it. {@link partOfWidePage} cuts from a picture of the whole page, and for
 * that Chromium makes the window as large as the page: bars, dialogs and the like then are somewhere else. Null when there
 * are none, or when the browser takes the right part by itself.
 */
async function shootOnScreen(page: Page, name: string, selector?: string): Promise<OnScreen | null> {
  const wide = await isWiderThanScreen(page, Boolean(selector));
  if (!wide) return null;
  const target = selector ? page.locator(selector).first() : null;
  await target?.scrollIntoViewIfNeeded();
  if (!(target ? await target.evaluate(isPinnedInPage) : await page.evaluate(isPinnedInPage, null))) return null;
  const measure = (el: Element | null) => {
    const shown = window.visualViewport!;
    const box = el?.getBoundingClientRect();
    const view = { left: shown.offsetLeft, top: shown.offsetTop, width: shown.width, height: shown.height, zoom: shown.scale };
    return { view, box: box ? { left: box.left, top: box.top, width: box.width, height: box.height } : null };
  };
  const { view, box } = target ? await target.evaluate(measure) : await page.evaluate(measure, null);
  const picture = wide === 'rtl' ? await rawWindow(page) : Buffer.from(await page.screenshot({ type: 'png' }));
  const png = PNG.sync.read(picture);
  const scale = wide === 'rtl' ? view.zoom : png.width / view.width;
  if (!box) return { picture, left: view.left, top: view.top, scale };

  // Half a pixel more or less is how the browser rounds.
  const isCut = box.left < view.left - 1 || box.top < view.top - 1 || box.left + box.width > view.left + view.width + 1 || box.top + box.height > view.top + view.height + 1;
  if (isCut) {
    const fits = box.width <= view.width + 1 && box.height <= view.height + 1;
    console.warn(`[frontguard] "${name}" ${fits ? 'lies partly beside the screen, because the page is wider than that' : 'stays on the screen while the page scrolls and is larger than the screen'}, so only the part that shows is checked.${fits ? ' Make the page fit the screen, or use a wider viewport, to check all of it.' : ''}`);
  }
  const edge = (value: number, max: number) => Math.min(max, Math.max(0, value));
  const x = edge(Math.floor((box.left - view.left) * scale + 0.01), png.width);
  const y = edge(Math.floor((box.top - view.top) * scale + 0.01), png.height);
  const width = edge(Math.ceil((box.left + box.width - view.left) * scale - 0.01), png.width) - x;
  const height = edge(Math.ceil((box.top + box.height - view.top) * scale - 0.01), png.height) - y;
  if (width <= 0 || height <= 0) throw new Error(`"${name}": the element ${selector} does not show on the screen.`);
  const cut = new PNG({ width, height });
  PNG.bitblt(png, cut, x, y, width, height, 0, 0);
  return { picture: PNG.sync.write(cut), left: view.left + x / scale, top: view.top + y / scale, scale };
}

/** What the window shows, one pixel for each of the page. Playwright's own picture misses a part of a page that grew to the left. */
async function rawWindow(page: Page): Promise<Buffer> {
  // As Playwright does for its pictures.
  const caret = await page.evaluateHandle(() => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync('*{caret-color:transparent!important}');
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    return sheet;
  });
  const session = await page.context().newCDPSession(page);
  try {
    return Buffer.from((await session.send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
  } finally {
    await session.detach().catch(() => {});
    await caret.evaluate((sheet) => void (document.adoptedStyleSheets = document.adoptedStyleSheets.filter((other) => other !== sheet))).catch(() => {});
  }
}

/** Compares the page with its baseline. When that fails it prints why, because `expect(passed)` only shows `false`. */
export async function visualTest(page: Page, name: string, options: VisualTestOptions = {}): Promise<VisualTestResult> {
  const result = await compareVisual(page, name, options);
  if (result.message) console.warn(`[frontguard] ${result.message}`);
  return result;
}

export async function expectVisual(
  page: Page,
  name: string,
  options: VisualTestOptions = {}
): Promise<VisualTestResult> {
  const result = await compareVisual(page, name, options);
  if (!result.passed) throw new Error(result.message);
  return result;
}
