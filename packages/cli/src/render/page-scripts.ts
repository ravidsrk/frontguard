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

import type { Page, Request } from 'playwright';
import { resolveFreezeTimestamp } from './chromium-args.js';

/** The parts of a Playwright page that are needed before navigation. */
interface PageBeforeLoad {
  clock?: { setFixedTime?: (time: number) => Promise<void> };
  addInitScript?: (script: string) => Promise<unknown>;
}

/**
 * A function of ours as text for `page.evaluate`. A `.ts` config is compiled together with the plugins
 * it imports, and the compiler adds calls of a helper `__name` that a page does not have.
 */
export function inPage(fn: (...args: never[]) => unknown, ...args: unknown[]): string {
  return `(() => { const __name = (f) => f; return (${fn.toString()})(${args.map((arg) => JSON.stringify(arg)).join(', ')}); })()`;
}

/**
 * Elements whose styles are put back after a picture must not fade back in, or the next picture shows them half
 * transparent. `hold` stops the transitions of all that have one of these `marks`, and `release` lets them go again,
 * once the browser has seen the old styles. An important rule in a layer of the page, or in the style of an element,
 * is stronger than the stylesheet here, so what began all the same is brought to its end.
 */
export function holdTransitionsInPage(marks: string[], isHeld: boolean): void {
  type Root = Document | ShadowRoot;
  /** Each lets the elements of one root go, and gives what ends their transitions. */
  const store = globalThis as unknown as Record<symbol, Array<() => () => void> | undefined>;
  const key = Symbol.for('frontguard.held');
  if (!isHeld) {
    const ends = (store[key] ?? []).map((undo) => undo());
    delete store[key];
    // The end of one can start one of an element inside.
    for (let i = 0; i < 3; i++) for (const end of ends) end();
    return;
  }
  const undo: Array<() => () => void> = (store[key] = []);
  const visit = (root: Root, isInside: boolean): void => {
    const all = [...root.querySelectorAll('*')];
    const held = all.filter((el) => isInside || marks.some((mark) => el.closest(`[${mark}]`)));
    const view = (root.nodeType === 9 ? (root as Document) : root.ownerDocument)?.defaultView as (Window & typeof globalThis) | null | undefined;
    if (held.length > 0 && view?.CSSStyleSheet && 'adoptedStyleSheets' in root) {
      const sheet = new view.CSSStyleSheet();
      const at = '[data-frontguard-held]';
      // In a layer, because an important rule there beats one of the page.
      sheet.replaceSync(`@layer frontguard-held{${at},${at}::before,${at}::after,${at}::placeholder{transition:none!important}}`);
      for (const el of held) el.setAttribute('data-frontguard-held', '');
      root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
      undo.push(() => {
        for (const el of held) {
          void view.getComputedStyle(el).opacity;
          void view.getComputedStyle(el, '::before').opacity;
          void view.getComputedStyle(el, '::after').opacity;
          void view.getComputedStyle(el, '::placeholder').opacity;
        }
        for (const el of held) el.removeAttribute('data-frontguard-held');
        root.adoptedStyleSheets = root.adoptedStyleSheets.filter((one) => one !== sheet);
        const those = new Set<unknown>(held);
        return () => {
          for (const one of root.getAnimations()) if ('transitionProperty' in one && those.has((one.effect as KeyframeEffect).target)) one.finish();
        };
      });
    }
    for (const el of all) {
      if (el.shadowRoot) visit(el.shadowRoot, held.includes(el));
      try {
        const frame = (el as HTMLIFrameElement).contentDocument;
        if (frame) visit(frame, held.includes(el));
      } catch {
        // Another origin.
      }
    }
  };
  visit(document, false);
}

/** Adds a stylesheet to a page. A strict Content-Security-Policy turns a `<style>` element away, but not this. */
export async function addCss(page: Pick<Page, 'evaluate' | 'addStyleTag'>, css: string): Promise<void> {
  // Only a `<style>` element can load other stylesheets.
  if (/@import\b/i.test(css)) {
    await page.addStyleTag({ content: css });
    return;
  }
  await page.evaluate(inPage(addCssInPage, css));
}

function addCssInPage(text: string): void {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(text);
  const list = Object.getOwnPropertyDescriptor(Document.prototype, 'adoptedStyleSheets');
  const page = document as Document & Record<symbol, CSSStyleSheet[] | undefined>;
  const key = Symbol.for('frontguard.css');
  const ours = page[key];
  if (ours) ours.push(sheet);
  else if (list?.get && list.set) {
    const kept = (page[key] = [sheet]);
    // A page that sets its own list later, such as for another theme, must not take ours away.
    Object.defineProperty(document, 'adoptedStyleSheets', {
      configurable: true,
      enumerable: true,
      get: () => list.get!.call(document) as CSSStyleSheet[],
      set: (sheets: Iterable<CSSStyleSheet>) => list.set!.call(document, [...[...sheets].filter((one) => !kept.includes(one)), ...kept]),
    });
  }
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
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
 */
export function coverRectsInPage(arg: { rects: Array<{ x: number; y: number; width: number; height: number }> }): void {
  const root = document.documentElement;
  // An absolute box past the page edge would make the page, and the shot, larger.
  const pageWidth = Math.max(root.scrollWidth, document.body?.scrollWidth ?? 0);
  const pageHeight = Math.max(root.scrollHeight, document.body?.scrollHeight ?? 0);
  // A page that reads from right to left grows to the left, and its picture begins there.
  const start = getComputedStyle(document.body ?? root).direction === 'rtl' ? root.clientWidth - root.scrollWidth : 0;
  for (const rect of arg.rects) {
    const width = Math.min(rect.width, pageWidth - rect.x);
    const height = Math.min(rect.height, pageHeight - rect.y);
    if (width <= 0 || height <= 0) continue;
    const box = document.createElement('div');
    box.setAttribute('data-frontguard-mask-region', 'true');
    box.style.cssText = `position:absolute;left:${start + rect.x}px;top:${rect.y}px;width:${width}px;height:${height}px;margin:0;background:#808080;z-index:999999;pointer-events:none;`;
    root.appendChild(box);
  }
}

/**
 * Lifts the boxes of {@link coverRectsInPage} over an open dialog or popover. Those are drawn above every `z-index`,
 * in the order in which they were opened.
 */
export function raiseCoversInPage(): void {
  const isOpen = (root: Document | ShadowRoot): boolean =>
    root.querySelector(':modal, :popover-open') !== null || [...root.querySelectorAll('*')].some((el) => el.shadowRoot !== null && isOpen(el.shadowRoot));
  try {
    if (!isOpen(document)) return;
  } catch {
    return; // A browser without popovers.
  }
  for (const box of document.querySelectorAll<HTMLElement>('[data-frontguard-mask-region]')) {
    // Inside a shadow root, where the page's own styles for popovers cannot make it smaller or see-through.
    const cover = document.createElement('div');
    cover.style.cssText = `all:initial;display:block;${box.style.cssText}`;
    cover.popover = 'manual';
    box.attachShadow({ mode: 'open' }).append(cover);
    cover.showPopover();
  }
}

/** Hides the elements of `ignore`. They keep their space, and are not in the accessibility tree. */
export async function hideIgnored(page: Pick<Page, 'evaluate'>, rules: readonly { selector?: string }[]): Promise<void> {
  const selectors = rules.flatMap(({ selector }) => (selector ? [selector] : []));
  if (selectors.length === 0) return;
  await page.evaluate((list: string[]) => {
    for (const selector of list) {
      for (const el of document.querySelectorAll<HTMLElement>(selector)) {
        // A child can have a visibility of its own. What is in its shadow root cannot be seen through opacity 0.
        for (const part of [el, ...el.querySelectorAll<HTMLElement>('*')]) {
          part.style?.setProperty('transition', 'none', 'important');
          part.style?.setProperty('visibility', 'hidden', 'important');
        }
        el.style.setProperty('opacity', '0', 'important');
      }
    }
  }, selectors);
}

/** How long pictures further down the page may take. A picture that hangs must not hold up the run. */
const LAZY_TIMEOUT_MS = 10_000;

/**
 * How long no request may be open after pictures, or after a frame. A frame is loaded before
 * its script has fetched and drawn anything, so it gets as long as Playwright's `networkidle`.
 */
const QUIET_MS = { none: 0, pictures: 100, frames: 500 };

/** The longest wait for that. A chat or a ticker keeps a request open, or keeps asking, for as long as the page is open. */
const QUIET_TIMEOUT_MS = 3_000;

/** Where {@link loadLazyInPage} keeps what it waits for. */
const LAZY_PENDING = 'frontguard.lazy';

/**
 * Loads the pictures further down the page, down to `maxHeight` when there is one, and
 * waits until what they started is over.
 * The time is kept here, because a test can stop the clock of the page.
 *
 * @returns How many had not loaded in time.
 */
export async function loadLazyPictures(
  page: Pick<Page, 'evaluate'> & Partial<Pick<Page, 'on' | 'off'>>,
  { maxHeight = 0, timeout = LAZY_TIMEOUT_MS }: { maxHeight?: number; timeout?: number } = {},
): Promise<number> {
  const end = Date.now() + Math.min(timeout, LAZY_TIMEOUT_MS);
  const open = new Set<Request>();
  let lastChange = 0;
  const onRequest = (request: Request): void => {
    // A stream stays open for as long as the page does.
    if (!/^(?:eventsource|media)$/.test(request.resourceType())) open.add(request);
    lastChange = Date.now();
  };
  const onDone = (request: Request): void => {
    if (open.delete(request)) lastChange = Date.now();
  };
  page.on?.('request', onRequest);
  page.on?.('requestfinished', onDone);
  page.on?.('requestfailed', onDone);

  let timer: NodeJS.Timeout | undefined;
  const loading = page.evaluate(loadLazyInPage, { maxHeight, key: LAZY_PENDING });
  const late = new Promise<'late'>((done) => {
    timer = setTimeout(() => done('late'), end - Date.now());
  });
  try {
    const loaded = await Promise.race([loading, late]);
    if (loaded !== 'late') {
      const quiet = QUIET_MS[loaded] ?? 0;
      lastChange = Date.now();
      const quietEnd = Math.min(end, lastChange + QUIET_TIMEOUT_MS);
      while (Date.now() < quietEnd && (open.size > 0 || Date.now() - lastChange < quiet) && quiet > 0) {
        await new Promise((done) => setTimeout(done, 20));
      }
      return 0;
    }
  } finally {
    clearTimeout(timer);
    page.off?.('request', onRequest);
    page.off?.('requestfinished', onDone);
    page.off?.('requestfailed', onDone);
  }
  // The page can close while a picture still hangs.
  loading.catch(() => {});
  return page.evaluate((key) => (globalThis as unknown as Record<string, Set<Element>>)[key]?.size ?? 0, LAZY_PENDING);
}

/**
 * Loads the pictures and frames with `loading="lazy"` down to `maxHeight`, and waits for them.
 * A browser loads those when they come near the screen, so a shot of the whole page
 * would show empty boxes. Changing the attribute does it without a scroll, which could
 * start things on the page.
 *
 * @returns What it loaded.
 */
export async function loadLazyInPage(arg: { maxHeight: number; key: string }): Promise<'none' | 'pictures' | 'frames'> {
  const pending = new Set<Element>();
  let kind: 'none' | 'pictures' | 'frames' = 'none';
  const loads: Promise<unknown>[] = [];
  const roots: ParentNode[] = [document];
  for (const root of roots) {
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) roots.push(el.shadowRoot);
      if (!(el instanceof HTMLImageElement || el instanceof HTMLIFrameElement) || el.loading !== 'lazy') continue;
      // A frame that is not loaded yet holds an empty page of our own origin, and so does one that is meant to be empty.
      const isLoaded =
        el instanceof HTMLImageElement
          ? el.complete
          : el.contentDocument?.URL !== 'about:blank' || /^(about:|$)/.test(el.src);
      // One without a box is hidden, and stays so in the shot.
      if (isLoaded || el.getClientRects().length === 0) continue;
      if (arg.maxHeight > 0 && el.getBoundingClientRect().top + window.scrollY >= arg.maxHeight) continue;
      pending.add(el);
      if (el instanceof HTMLIFrameElement) kind = 'frames';
      else if (kind === 'none') kind = 'pictures';
      loads.push(
        new Promise((done) => {
          el.addEventListener('load', done);
          el.addEventListener('error', done);
        })
          .then(() => (el instanceof HTMLImageElement ? el.decode().catch(() => {}) : undefined))
          .then(() => {
            el.loading = 'lazy';
            pending.delete(el);
          }),
      );
      el.loading = 'eager';
    }
  }
  Object.defineProperty(globalThis, arg.key, { value: pending, configurable: true });
  await Promise.all(loads);
  return kind;
}
