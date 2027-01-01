/**
 * Parts of a page that only show once a visitor scrolls to them. A file of its own in `dist`.
 *
 * @module render/hidden-parts
 */
import type { Page } from 'playwright';
import { inPage } from './page-scripts.js';

/** Names the animations that show the parts, so that they can be taken away again. */
const SHOWN = 'frontguard-shown';

/**
 * Shows the parts further down a page that fade in when a visitor reaches them. Without that they are blank in a picture
 * of the whole page, and nobody would see a change in them. The page is not scrolled: that would start counters and load
 * more content, which are different in each picture, and close open menus.
 *
 * @returns The ones that are still hidden, because the page insists on it, such as `section.reveal`.
 */
export async function showHiddenParts(page: Pick<Page, 'evaluate'>): Promise<string[]> {
  return (await page.evaluate(inPage(showHiddenPartsInPage, SHOWN))) as string[];
}

/** What to say about the parts that are still hidden. */
export function describeHidden(left: string[] | undefined): string | undefined {
  if (!left?.length) return undefined;
  const names = left.slice(0, 2).join(', ') + (left.length > 2 ? ` and ${left.length - 2} more` : '');
  const [it, is] = left.length === 1 ? ['it', 'is'] : ['they', 'are'];
  return `${names} ${is} see-through until a visitor scrolls there, so ${it} ${is} not checked. A style of the page with !important does that. Leave it out while you test`;
}

/** Leaves the page as it was before {@link showHiddenParts}. */
export async function hideShownParts(page: Pick<Page, 'evaluate'>): Promise<void> {
  await page.evaluate(inPage(hideShownPartsInPage, SHOWN));
}

export function hideShownPartsInPage(name: string): void {
  const roots: (Document | ShadowRoot)[] = [document];
  for (const root of roots) {
    for (const one of root.getAnimations()) if (one.id === name) one.cancel();
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
  }
}

export function showHiddenPartsInPage(name: string): string[] {
  const opacity = (el: Element): number => Number(getComputedStyle(el).opacity);

  /** Selectors of what the page shows under the pointer or with the focus. A visitor who only reads never sees that. */
  const onDemand = (root: Document | ShadowRoot): string[] => {
    const found: string[] = [];
    const read = (rules: CSSRuleList, parent: string): void => {
      for (const rule of rules) {
        const { selectorText: own, style, cssRules } = rule as CSSStyleRule & { selectorText?: string };
        const selector = own === undefined ? parent : !parent ? own : own.includes('&') ? own.replaceAll('&', `:is(${parent})`) : `:is(${parent}) ${own}`;
        if (Number.parseFloat(style?.opacity || '0') > 0 && /:(hover|focus|active)/.test(selector)) found.push(selector.replace(/:(hover|focus-within|focus-visible|focus|active)\b/g, ':where(*)'));
        if (cssRules?.length) read(cssRules, selector);
      }
    };
    for (const sheet of [...root.styleSheets, ...root.adoptedStyleSheets]) {
      try {
        read(sheet.cssRules, '');
      } catch {
        // The stylesheet of another site cannot be read.
      }
    }
    return found;
  };
  const matches = (el: Element, selector: string): boolean => {
    try {
      return el.matches(selector);
    } catch {
      return false;
    }
  };

  const left: string[] = [];
  const roots: (Document | ShadowRoot)[] = [document];
  for (const root of roots) {
    let selectors: string[] | undefined;
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) roots.push(el.shadowRoot);
      const style = getComputedStyle(el);
      // WOW.js hides its parts in another way.
      if (Number(style.opacity) > 0.01 && !(style.visibility === 'hidden' && matches(el, '.wow'))) continue;
      // What lies over something else is a menu, a tip or another slide. The browser draws an own control over a hidden field.
      if (!(el instanceof HTMLElement) || /^(absolute|fixed)$/.test(style.position) || el.matches('input, select, [inert]')) continue;
      // The size without a transform: some grow from nothing. The parts on the first screen had their chance.
      const box = el.getBoundingClientRect();
      if (el.offsetWidth < 20 || el.offsetHeight < 20 || (box.bottom + scrollY <= innerHeight && box.top + scrollY + el.offsetHeight <= innerHeight)) continue;
      selectors ??= onDemand(root);
      if (selectors.some((selector) => matches(el, selector))) continue;

      // An animation changes neither the page nor its styles, and no transition begins when it goes away.
      const shown = el.animate(
        [{ opacity: 1, visibility: 'visible', transform: 'none', translate: 'none', scale: 'none', rotate: 'none', filter: 'none' }],
        { duration: 0, fill: 'both', id: name },
      );
      const now = el.getBoundingClientRect();
      const isCovering = [...(el.parentElement?.children ?? [])].some((other) => {
        if (other === el || opacity(other) <= 0.01) return false;
        const { left: x, right, top, bottom } = other.getBoundingClientRect();
        return (Math.min(right, now.right) - Math.max(x, now.left)) * (Math.min(bottom, now.bottom) - Math.max(top, now.top)) > (now.width * now.height) / 2
          && right > now.left && bottom > now.top;
      });
      // Slides can lie on each other without a position.
      if (isCovering) shown.cancel();
      else if (opacity(el) <= 0.01) left.push(el.localName + (el.id ? `#${el.id}` : [...el.classList].map((one) => `.${one}`).join('')));
    }
  }
  return left;
}
