/**
 * Code that runs inside the captured page: fixed clock, seeded random numbers
 * and cover rectangles. Used by the capture, by the text snapshots and by the
 * Playwright plugin, so all three see the same page.
 *
 * The `…InPage` functions are sent to the browser as text. They may only use
 * their arguments and browser globals.
 *
 * @module render/page-scripts
 */

import { resolveFreezeTimestamp } from './chromium-args.js';

/** The parts of a Playwright page that are needed before navigation. */
interface PageBeforeLoad {
  clock?: { setFixedTime?: (time: number) => Promise<void> };
  addInitScript?: (script: string) => Promise<unknown>;
}

/**
 * Makes `Date` return one fixed time. A page whose clock is already fixed at
 * that time is left alone. The wrapper keeps `Date()` without `new` and
 * `instanceof Date` working.
 */
export function freezeDateInPage(fixed: number): void {
  if (Date.now() === fixed) return;
  const RealDate = Date;
  const FrozenDate = new Proxy(RealDate, {
    construct: (target, args, newTarget) =>
      Reflect.construct(target, args.length === 0 ? [fixed] : args, newTarget),
    apply: () => new RealDate(fixed).toString(),
    get: (target, key) => (key === 'now' ? () => fixed : Reflect.get(target, key)),
  });
  RealDate.prototype.constructor = FrozenDate;
  // Lets the Playwright plugin put the real one back.
  (globalThis as unknown as Record<symbol, unknown>)[Symbol.for('frontguard.date')] = RealDate;
  globalThis.Date = FrozenDate;
}

/** The `freezeDateInPage` call as a script that runs before the page's own code. */
export function freezeDateScript(fixed: number): string {
  return `(${freezeDateInPage.toString()})(${fixed});`;
}

/**
 * Fixes the clock of a page that is not loaded yet. Playwright's own clock
 * does the work. The script is for versions without one, and for a clock that
 * refuses.
 */
export async function freezeTimeBeforeLoad(
  page: unknown,
  freezeTime: boolean | number | string | undefined,
): Promise<void> {
  const fixed = resolveFreezeTimestamp(freezeTime);
  if (fixed === null) return;
  const target = page as PageBeforeLoad;
  if (typeof target.clock?.setFixedTime === 'function') {
    try {
      await target.clock.setFixedTime(fixed);
      return;
    } catch {
      // Use the script instead.
    }
  }
  if (typeof target.addInitScript === 'function') await target.addInitScript(freezeDateScript(fixed));
}

/** Makes `Math.random` repeat the same numbers on a page that is not loaded yet. */
export async function seedRandomBeforeLoad(
  page: unknown,
  seedRandom: boolean | number | undefined,
): Promise<void> {
  if (seedRandom === undefined || seedRandom === false) return;
  const target = page as PageBeforeLoad;
  if (typeof target.addInitScript !== 'function') return;
  const seed = Number(seedRandom === true ? 42 : seedRandom);
  await target.addInitScript(`{let __fg_seed=(${seed}>>>0)||42;Math.random=function(){let t=(__fg_seed+=0x6D2B79F5);t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return((t^(t>>>14))>>>0)/4294967296;};}`);
}

/**
 * Covers rectangles with grey. Coordinates count from the top left of the
 * page, so the boxes are right in a full-page shot of a scrolled page too.
 * With `viewport` they count from the top left of the visible part.
 */
export function coverRectsInPage(arg: {
  rects: Array<{ x: number; y: number; width: number; height: number }>;
  viewport?: boolean;
}): void {
  const root = document.documentElement;
  // An absolute box past the page edge would make the page, and the shot, larger.
  const pageWidth = Math.max(root.scrollWidth, document.body?.scrollWidth ?? 0);
  const pageHeight = Math.max(root.scrollHeight, document.body?.scrollHeight ?? 0);
  for (const rect of arg.rects) {
    let { width, height } = rect;
    if (!arg.viewport) {
      width = Math.min(width, pageWidth - rect.x);
      height = Math.min(height, pageHeight - rect.y);
      if (width <= 0 || height <= 0) continue;
    }
    const box = document.createElement('div');
    box.setAttribute('data-frontguard-mask-region', 'true');
    box.style.cssText = `position:${arg.viewport ? 'fixed' : 'absolute'};left:${rect.x}px;top:${rect.y}px;width:${width}px;height:${height}px;margin:0;background:#808080;z-index:999999;pointer-events:none;`;
    root.appendChild(box);
  }
}
