/**
 * Parts of a page that only show once a visitor scrolls to them. A file of its own in `dist`.
 *
 * @module render/hidden-parts
 */
import type { Page } from 'playwright';
import { inPage } from './page-scripts.js';

/** Names what shows the parts, so that it can be taken away again. */
const SHOWN = 'data-frontguard-shown';
/** A frame that does not load answers never. */
const FRAME_TIMEOUT_MS = 3_000;

type Scripted = Pick<Page, 'evaluate'> & Partial<Pick<Page, 'frames' | 'context'>>;

/**
 * Shows the parts further down a page that fade in when a visitor reaches them. Without that they are blank in a picture
 * of the whole page, and nobody would see a change in them. The page is not scrolled: that would start counters and load
 * more content, which are different in each picture, and close open menus.
 *
 * Nothing says which parts a scroll shows. So all are shown but those that would lie over what a visitor sees now, such as
 * menus, dialogs and other slides, and those that a style shows under the pointer or with the focus.
 */
export async function showHiddenParts(page: Scripted): Promise<void> {
  await page.evaluate(inPage(showHiddenPartsInPage, { name: SHOWN, isFrame: false, css: await readForeignStyles(page) }));
  await eachFrame(page, (frame) => frame.evaluate(inPage(showHiddenPartsInPage, { name: SHOWN, isFrame: true, css: [] })));
}

/** Leaves the page as it was before {@link showHiddenParts}. */
export async function hideShownParts(page: Scripted): Promise<void> {
  await page.evaluate(inPage(hideShownPartsInPage, SHOWN));
  await eachFrame(page, (frame) => frame.evaluate(inPage(hideShownPartsInPage, SHOWN)));
}

async function eachFrame(page: Scripted, ask: (frame: Pick<Page, 'evaluate'>) => Promise<unknown>): Promise<void> {
  await Promise.all(
    (page.frames?.() ?? []).slice(1).map((frame) => {
      const late = new Promise((done) => void setTimeout(done, FRAME_TIMEOUT_MS).unref());
      return Promise.race([ask(frame).catch(() => undefined), late]);
    }),
  );
}

/** A page may not read the stylesheets of another site. Chromium lets a test do it. In another browser they stay unknown. */
async function readForeignStyles(page: Scripted): Promise<string[]> {
  const isForeign = '[...document.styleSheets].some((sheet) => { try { return !sheet.cssRules; } catch { return true; } })';
  if (!page.context || (await page.evaluate(isForeign)) !== true) return [];
  try {
    const session = await page.context().newCDPSession(page as Page);
    try {
      const ids: string[] = [];
      session.on('CSS.styleSheetAdded', ({ header }) => void (header.sourceURL && !header.isInline && ids.push(header.styleSheetId)));
      await session.send('DOM.enable');
      await session.send('CSS.enable');
      return await Promise.all(ids.map(async (styleSheetId) => (await session.send('CSS.getStyleSheetText', { styleSheetId })).text));
    } finally {
      await session.detach();
    }
  } catch {
    return [];
  }
}

export function hideShownPartsInPage(name: string): void {
  const roots: (Document | ShadowRoot)[] = [document];
  for (const root of roots) {
    for (const one of root.getAnimations()) if (one.id === name) one.cancel();
    for (const el of root.querySelectorAll<HTMLElement>('*')) {
      if (el.shadowRoot) roots.push(el.shadowRoot);
      const before = el.getAttribute(name);
      if (before === null) continue;
      // First without a transition, or it would fade out.
      el.style.removeProperty('opacity');
      void getComputedStyle(el).opacity;
      if (before) el.setAttribute('style', before);
      else el.removeAttribute('style');
      el.removeAttribute(name);
    }
  }
}

export function showHiddenPartsInPage({ name, isFrame, css }: { name: string; isFrame: boolean; css: string[] }): void {
  type Box = { left: number; right: number; top: number; bottom: number };
  type Part = { el: HTMLElement | SVGSVGElement; animation: Animation; isLayer: boolean; hasPicture: boolean };
  /** A line of text or a picture. `part` is the part that it is in, and `isLayer` whether it lies over the page. */
  type Content = { box: Box; part?: Part; isLayer: boolean; isText: boolean };

  const parentOf = (el: Element): Element | null => el.parentElement ?? (el.getRootNode() as Partial<ShadowRoot>).host ?? null;
  const positionOf = (el: Element): string => getComputedStyle(el).position;
  /** The nearest of an element and those around it that passes. */
  const closest = (el: Element | null, test: (el: Element) => boolean): Element | undefined => {
    for (let at = el; at; at = parentOf(at)) if (test(at)) return at;
    return undefined;
  };
  const PICTURES = 'img, video, canvas';
  const isPicture = (el: Element): boolean => el.matches(PICTURES) || getComputedStyle(el).backgroundImage.includes('url(');
  const isLayer = (el: Element): boolean => /^(absolute|fixed)$/.test(positionOf(el));
  const isFixed = (el: Element): boolean => positionOf(el) === 'fixed';

  /** What the page shows with the pointer, the focus or a state such as ticked, selected or open. */
  const STATE = /:(hover|focus-within|focus-visible|focus|active|checked|user-invalid|invalid)\b|\[aria-(selected|checked|pressed|expanded|current|invalid)\b[^\]]*\]|\[data-(checked|selected|state=["']?(checked|open|active|on)\b)[^\]]*\]/g;
  /** Selectors of what such a state of something around it or before it shows. */
  const onDemand = (sheets: CSSStyleSheet[]): string[] => {
    const found: string[] = [];
    const read = (rules: CSSRuleList, parent: string): void => {
      for (const rule of rules) {
        const { selectorText: own, style, cssRules, styleSheet } = rule as CSSStyleRule & { selectorText?: string; styleSheet?: CSSStyleSheet };
        const selector = own === undefined ? parent : !parent ? own : own.includes('&') ? own.replaceAll('&', `:is(${parent})`) : `:is(${parent}) ${own}`;
        // In `matches`, the scope is the element itself: `a:hover` only dims a link, and hides nothing.
        if (/^(1|100%)$/.test(style?.opacity ?? '') && selector.search(STATE) >= 0) found.push(selector.replace(STATE, ':not(:scope)'));
        if (cssRules?.length) read(cssRules, selector);
        if (styleSheet) readSheet(styleSheet);
      }
    };
    const readSheet = (sheet: CSSStyleSheet): void => {
      try {
        read(sheet.cssRules, '');
      } catch {
        // The stylesheet of another site. Its text is in `css`, if it could be read at all.
      }
    };
    for (const sheet of sheets) readSheet(sheet);
    return found.filter((selector) => CSS.supports(`selector(${selector})`));
  };
  const foreign = css.map((text) => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(text);
    return sheet;
  });

  // 1. All that could be one. Nothing is changed yet, because each change makes the browser work out the page again.
  const CONTROLS = 'label, button, [role=option], [role=checkbox], [role=radio], [role=switch], [role=tab], [role=menuitemcheckbox], [role=menuitemradio]';
  const choices = new Map<Element | null, boolean>();
  const hasChoice = (around: Element | null): boolean => {
    if (!choices.has(around)) choices.set(around, Boolean(around?.querySelector(':scope > input:is([type=checkbox], [type=radio])')));
    return choices.get(around)!;
  };
  /** Such as the tick of a checkbox. Shown, it would say what is not so. A large part beside one is no tick. */
  const isMark = (el: Element, height: number): boolean => closest(parentOf(el), (one) => one.matches(CONTROLS)) !== undefined || (height <= 64 && hasChoice(parentOf(el)));
  const found: { el: Part['el']; isLayer: boolean; isInvisible: boolean }[] = [];
  const all = new Set<Element>();
  const roots: (Document | ShadowRoot)[] = [document];
  for (const root of roots) {
    let selectors: string[] | undefined;
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) roots.push(el.shadowRoot);
      const style = getComputedStyle(el);
      const isInvisible = style.visibility === 'hidden';
      // WOW.js and Elementor hide their parts in this way only, and AOS turns some away. A wipe begins with nothing.
      const isAway = (isInvisible && el.matches('.wow, .elementor-invisible')) || (style.backfaceVisibility === 'hidden' && el.matches('[data-aos^=flip]:not(.aos-animate)')) || /^inset\((.* )?100%|^circle\(0(px|%)/.test(style.clipPath);
      if (Number(style.opacity) > 0.01 && !isAway) continue;
      // The browser draws an own control over a hidden field.
      if (!(el instanceof HTMLElement || el instanceof SVGSVGElement) || el.matches('input, select, [inert]')) continue;
      // The size without a transform: some grow from nothing. A single letter can be a part.
      const box = el.getBoundingClientRect();
      const [width, height] = el instanceof HTMLElement ? [el.offsetWidth, el.offsetHeight] : [box.width, box.height];
      if (width < 3 || height < 3 || isMark(el, height)) continue;
      if (closest(el, isFixed)) continue;
      // The parts on the first screen had their chance. So had a menu that begins in its upper half. A frame can stand further down itself.
      const inLayer = closest(el, isLayer) !== undefined;
      if (!isFrame && (inLayer ? box.top + innerHeight / 2 : Math.max(box.bottom, box.top + height)) + scrollY <= innerHeight) continue;
      selectors ??= onDemand([...root.styleSheets, ...root.adoptedStyleSheets, ...foreign]);
      if (selectors.some((selector) => el.matches(selector))) continue;
      const around = parentOf(el);
      // In something invisible that is no part, it stays as it is.
      if (isInvisible && around && getComputedStyle(around).visibility === 'hidden' && !closest(around, (one) => all.has(one))) continue;
      all.add(el);
      found.push({ el, isLayer: inLayer, isInvisible });
    }
  }
  if (found.length === 0) return;

  // 2. An animation changes neither the page nor its styles, and no transition begins when it goes away.
  const parts = new Map<Element, Part>();
  for (const { el, isLayer, isInvisible } of found) {
    // What has a position of its own often needs its transform to be there.
    const place = isLayer && /^(absolute|fixed)$/.test(getComputedStyle(el).position) ? {} : { transform: 'none', translate: 'none', scale: 'none', rotate: 'none' };
    const animation = el.animate([{ opacity: 1, filter: 'none', clipPath: 'none', ...place, ...(isInvisible ? { visibility: 'visible' } : {}) }], { duration: 0, fill: 'both', id: name });
    parts.set(el, { el, animation, isLayer, hasPicture: isPicture(el) || [...el.children].some(isPicture) || el.querySelector(PICTURES) !== null });
  }

  // 3. Where text and pictures are, now that all parts show.
  const visible: Content[] = [];
  const within = new Map<Part, Content[]>();
  const add = (from: Element, box: Box, isText: boolean): void => {
    if (box.right - box.left < 1 || box.bottom - box.top < 1) return;
    const part = parts.get(closest(from, (el) => parts.has(el))!);
    const content = { box, part, isLayer: closest(from, isLayer) !== undefined, isText };
    if (!part) visible.push(content);
    else if (within.has(part)) within.get(part)!.push(content);
    else within.set(part, [content]);
  };
  for (const root of roots) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const isText = node.nodeType === Node.TEXT_NODE;
      if (isText ? !(node as Text).data.trim() : !(isPicture(node as Element) || (node as Element).matches('iframe, button, input, select, textarea'))) continue;
      const from = isText ? (node.parentElement ?? (root as Partial<ShadowRoot>).host) : (node as Element);
      if (!from?.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || closest(from, isFixed)) continue;
      if (!isText) add(from, from.getBoundingClientRect(), false);
      else {
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const line of range.getClientRects()) add(from, line, true);
      }
    }
  }

  // 4. In the order of the page, those that would cover something are hidden again.
  const ROW = 200;
  const rows = new Map<number, Content[]>();
  const rowsOf = ({ top, bottom }: Box): number[] => {
    const first = Math.floor(top / ROW);
    return Array.from({ length: Math.min(500, Math.floor(bottom / ROW) - first + 1) }, (_, i) => first + i);
  };
  const keep = (content: Content): void => {
    for (const row of rowsOf(content.box)) {
      if (rows.has(row)) rows.get(row)!.push(content);
      else rows.set(row, [content]);
    }
  };
  visible.forEach(keep);
  const hidden = new Set<Part>();
  for (const part of parts.values()) {
    const around = parts.get(closest(parentOf(part.el), (el) => parts.has(el))!);
    const box = part.el.getBoundingClientRect();
    const covers = ({ box: one, isLayer, isText }: Content): boolean => {
      // A picture or a layer under a part in the flow of the page is its background.
      if (!part.isLayer && (isLayer || (!isText && !part.hasPicture))) return false;
      const width = Math.min(box.right, one.right) - Math.max(box.left, one.left);
      const height = Math.min(box.bottom, one.bottom) - Math.max(box.top, one.top);
      return width > 0 && height > 0 && width * height > ((one.right - one.left) * (one.bottom - one.top)) / 2;
    };
    if ((around && hidden.has(around)) || rowsOf(box).some((row) => rows.get(row)?.some(covers))) hidden.add(part);
    else within.get(part)?.forEach(keep);
  }
  for (const part of parts.values()) {
    const { el, animation } = part;
    if (hidden.has(part)) animation.cancel();
    else if (Number(getComputedStyle(el).opacity) <= 0.01) {
      // A style with !important is stronger than an animation.
      el.setAttribute(name, el.getAttribute('style') ?? '');
      el.style.setProperty('transition', 'none', 'important');
      el.style.setProperty('opacity', '1', 'important');
    }
  }
}
