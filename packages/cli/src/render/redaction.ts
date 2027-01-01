/**
 * Sensitive-DOM Pixel & HTML Snapshot Redaction Engine.
 *
 * Prevents credentials, payment card fields, one-time codes, and elements
 * marked with `[data-frontguard-redact]` or `[data-sensitive]` from leaking
 * into baseline screenshots, cloud storage, or multimodal LLM prompts while
 * preserving exact element box geometry so layout regressions are still caught.
 *
 * @module render/redaction
 */

import type { Page } from 'playwright';
import { inPage } from './page-scripts.js';

/** Default CSS selectors for sensitive inputs that should be redacted. */
export const DEFAULT_SENSITIVE_SELECTORS: readonly string[] = [
  'input[type="password"]',
  'input[autocomplete="current-password"]',
  'input[autocomplete="new-password"]',
  'input[autocomplete="one-time-code"]',
  'input[autocomplete^="cc-"]',
  // Also while a button shows what is typed. The box or button that does so is often named alike.
  'input[name*="passw" i]:not([type="checkbox"], [type="radio"], [type="button"], [type="submit"])',
  'input[name*="card" i]',
  'input[name*="cvv" i]',
  'input[name*="cvc" i]',
  '[data-frontguard-redact]',
  '[data-sensitive]',
] as const;

/**
 * Resolves the active list of CSS selectors to redact based on configuration.
 *
 * - `false` or `undefined`: returns `[]` (opt-in or controlled by caller)
 * - `true`: returns `DEFAULT_SENSITIVE_SELECTORS`
 * - `string[]`: merges custom selectors with `DEFAULT_SENSITIVE_SELECTORS`
 */
export function resolveRedactSelectors(
  redactConfig?: boolean | string[],
): string[] {
  if (!redactConfig) return [];
  if (redactConfig === true) {
    return [...DEFAULT_SENSITIVE_SELECTORS];
  }
  const merged = new Set<string>([
    ...DEFAULT_SENSITIVE_SELECTORS,
    ...redactConfig.map((s) => s.trim()).filter(Boolean),
  ]);
  return [...merged];
}

/** Stops when the browser cannot read a selector. What it was meant to hide would be shown without a word. */
export async function checkRedactSelectors(page: Pick<Page, 'evaluate'>, selectors: string[]): Promise<void> {
  const wrong = await page.evaluate<string[]>(
    `${JSON.stringify(selectors)}.filter((selector) => { try { document.querySelector(selector); return false; } catch { return true; } })`,
  );
  if (Array.isArray(wrong) && wrong.length > 0) throw new Error(`redactSensitive has a selector that the browser cannot read: ${wrong.join(', ')}`);
}

/**
 * Takes the secrets out of a page before its text or HTML is read. Throws when that fails, so
 * that nothing is read then.
 */
export async function scrubPage(page: Pick<Page, 'evaluate'>, selectors: string[], options: CoverOptions = {}): Promise<void> {
  if (selectors.length === 0) return;
  await checkRedactSelectors(page, selectors);
  await page.evaluate(inPage(redactInPage, selectors, 'scrub', options));
}

/** How the Playwright plugin differs from the CLI, so that the pictures and texts it saved before still count. */
export interface CoverOptions {
  /** Hides pictures and frames. Without it they are a black box. */
  hideMedia?: boolean;
  /** Empties a field, and changes only the attributes that it has. Without it the field says `[REDACTED]`. */
  emptyFields?: boolean;
  /** Writes over a placeholder and leaves it there. axe takes it for the name of a field. */
  keepPlaceholders?: boolean;
}

/** Covers what is secret for the screenshots, until {@link uncoverPage}. Gives the number of matching elements. */
export async function coverPage(page: Pick<Page, 'evaluate'>, selectors: string[], options: CoverOptions = {}): Promise<number> {
  if (selectors.length === 0) return 0;
  await checkRedactSelectors(page, selectors);
  return page.evaluate<number>(inPage(redactInPage, selectors, 'mask', options));
}

/** Puts back what {@link coverPage} and {@link scrubPage} changed, for a test that goes on with the page. */
export async function uncoverPage(page: Pick<Page, 'evaluate'>): Promise<void> {
  await page.evaluate(inPage(restoreSensitiveRedactionInPage));
}

/**
 * Runs in the page. `mask` makes the matching elements and all that is in them unreadable in a screenshot and keeps
 * their size. `scrub` writes over their texts, values and labels. Both go through open shadow roots and frames of
 * the same origin, and both go on for elements that the page adds later, until the page is put back or closed.
 */
export function redactInPage(selectors: string[], what: 'mask' | 'scrub', options: CoverOptions = {}): number {
  type Root = Document | ShadowRoot;
  type Written = { was: string | null; now: string | null };
  interface State {
    written: Map<Node, Map<string, Written>>;
    sheets: Array<[Root, CSSStyleSheet]>;
    /** Elements that were taken out, and what stands in their place. */
    removed: Array<[Element, Comment]>;
    stops: Array<() => void>;
  }
  const HIDDEN = '[REDACTED]';
  const PREVIOUS = 'data-frontguard-redact-prev-style';
  const SCRUB_ATTRS = ['alt', 'title', 'label', 'aria-label', 'aria-description', 'aria-valuetext', 'aria-placeholder', 'aria-roledescription', 'data-value', 'href', 'xlink:href'];
  // Their value is their attribute. Writing to the one changes the other.
  const SAME_VALUE = ['hidden', 'submit', 'image', 'reset', 'button', 'checkbox', 'radio'];
  const MEDIA = ['IMG', 'VIDEO', 'CANVAS', 'PICTURE', 'OBJECT', 'EMBED', 'IFRAME'];
  const TEXT = {
    // First, or the text would fade out while the picture is taken.
    transition: 'none',
    color: 'transparent', '-webkit-text-fill-color': 'transparent', '-webkit-text-stroke-color': 'transparent', 'text-shadow': 'none',
    'caret-color': 'transparent', 'background-image': 'none', fill: 'transparent', stroke: 'transparent',
  };
  // The background makes a box of a picture with see-through parts, or its writing would stay as black letters.
  const BOX: Record<string, string> = options.hideMedia ? { opacity: '0' } : { filter: 'brightness(0)', 'background-color': '#000' };
  const store = globalThis as unknown as Record<symbol, State | undefined>;
  const key = Symbol.for('frontguard.redaction');
  const state: State = (store[key] ??= { written: new Map(), sheets: [], removed: [], stops: [] });
  const wanted = selectors.filter(Boolean);
  const tagOf = (el: Element): string => (typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '');
  const inSvg = (el: Element): boolean => el.namespaceURI === 'http://www.w3.org/2000/svg';

  const frameOf = (el: Element): Document | null => {
    try {
      return ['IFRAME', 'FRAME', 'OBJECT'].includes(tagOf(el)) ? (el as HTMLIFrameElement).contentDocument : null;
    } catch {
      return null; // Another origin.
    }
  };
  const inner = (el: Element): Root[] => [el.shadowRoot, frameOf(el)].filter((root): root is Root => Boolean(root));

  const mask = (el: HTMLElement): void => {
    if (!el.style) return;
    if (!el.hasAttribute(PREVIOUS)) el.setAttribute(PREVIOUS, el.getAttribute('style') ?? '');
    const set = (rules: Record<string, string>): void => {
      for (const [name, value] of Object.entries(rules)) el.style.setProperty(name, value, 'important');
    };
    // A background that is cut out in the shape of the text would still show the text.
    if (typeof getComputedStyle === 'function' && getComputedStyle(el).backgroundClip?.includes('text')) set({ 'background-clip': 'border-box' });
    set(TEXT);
    // The transition of a placeholder is not among the animations of the page. One that an important rule keeps would show it.
    const placeholder = el.getAttribute('placeholder');
    if (placeholder?.trim() && el.ownerDocument.defaultView?.getComputedStyle?.(el, '::placeholder').transitionDuration !== '0s') {
      write(el, 'placeholder', placeholder.replace(/\S/g, '\u00a0'), () => el.getAttribute('placeholder'), (value) => el.setAttribute('placeholder', value));
    }
    if (inSvg(el)) set({ opacity: '0' });
    else if (MEDIA.includes(tagOf(el))) set(tagOf(el) === 'PICTURE' && !options.hideMedia ? { filter: 'brightness(0)' } : BOX);
  };

  const write = (node: Node, name: string, now: string, read: () => string | null, put: (value: string) => void): void => {
    const is = read();
    const before = state.written.get(node)?.get(name);
    if (is === now || (before && is === before.now)) return;
    put(now);
    const names = state.written.get(node) ?? new Map<string, Written>();
    names.set(name, { was: is, now: read() });
    state.written.set(node, names);
  };
  const scrub = (el: HTMLElement): void => {
    if (typeof el.setAttribute !== 'function') return;
    const attribute = (name: string): void => write(el, name, HIDDEN, () => el.getAttribute(name), (value) => el.setAttribute(name, value));
    if (tagOf(el) === 'INPUT' || tagOf(el) === 'TEXTAREA') {
      const field = el as HTMLInputElement;
      // Writing to a file field would drop the file.
      if (field.type !== 'file' && !(options.emptyFields && SAME_VALUE.includes(field.type))) write(el, '.value', options.emptyFields ? '' : HIDDEN, () => field.value, (value) => { field.value = value; });
      if (!options.emptyFields || el.hasAttribute('value')) attribute('value');
      if (el.hasAttribute('placeholder')) {
        // The mask of the picture may have emptied it. That is not what the text is to say.
        const names = state.written.get(el);
        const emptied = names?.get('placeholder');
        if (emptied && !emptied.now?.trim() && el.getAttribute('placeholder') === emptied.now) {
          names!.delete('placeholder');
          el.setAttribute('placeholder', emptied.was!);
        }
        if (options.keepPlaceholders || options.emptyFields) attribute('placeholder');
        else el.removeAttribute('placeholder');
      }
    }
    for (const name of SCRUB_ATTRS) if (el.hasAttribute(name)) attribute(name);
    for (const node of Array.from(el.childNodes ?? [])) {
      if (node.nodeType === 3 && node.nodeValue?.trim()) write(node, '', HIDDEN, () => node.nodeValue, (value) => { node.nodeValue = value; });
    }
  };

  /** Everything in an element, also what is in its shadow roots and frames. */
  const cover = (el: HTMLElement, inside: Set<Root>): void => {
    el.setAttribute('data-frontguard-redacted', '1');
    if (what === 'mask') mask(el);
    else scrub(el);
    if (typeof el.querySelectorAll !== 'function') return;
    const all = [el, ...el.querySelectorAll<HTMLElement>('*')];
    for (const child of all.slice(1)) {
      child.setAttribute('data-frontguard-redacted', '1');
      if (what === 'mask') mask(child);
      else scrub(child);
    }
    for (const root of all.flatMap(inner)) {
      inside.add(root);
      for (const child of root.children ?? []) cover(child as HTMLElement, inside);
    }
  };

  const inlineRules = (rules: Record<string, string>): string => Object.entries(rules).map(([name, value]) => `${name}:${value}!important`).join(';');
  /** Holds for an element from the moment it is added. In a layer, because an important rule there beats one of the page. */
  const addSheet = (root: Root, whole: boolean): void => {
    const view = (root.nodeType === 9 ? (root as Document) : root.ownerDocument)?.defaultView as (Window & typeof globalThis) | null | undefined;
    if (!view?.CSSStyleSheet || !('adoptedStyleSheets' in root)) return;
    const media = MEDIA.filter((tag) => tag !== 'PICTURE').join(',');
    const css = (whole ? [':host', '*'] : wanted).map((one) => {
      const at = `:is(${one})`;
      const all = `${at},${at} *`;
      return `${all}{${inlineRules(TEXT)}}${['before', 'after', 'placeholder'].map((part) => `${at}::${part},${at} *::${part}`).join()}{${inlineRules(TEXT)}}
${at}:is(${media}),${at} :is(${media}){${inlineRules(BOX)}}${at}:is(svg,svg *),${at} :is(svg,svg *){opacity:0!important}`;
    });
    const sheet = new view.CSSStyleSheet();
    sheet.replaceSync(`@layer frontguard-redact{${css.join('\n')}}`);
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
    state.sheets.push([root, sheet]);
  };

  const watched = new Set<Root>();
  const styled = new Set<Root>();
  let rounds = 0;
  let changes: MutationObserver | undefined;
  const watch = (root: Root): void => {
    if (watched.has(root)) return;
    watched.add(root);
    changes?.observe(root, what === 'mask'
      ? { childList: true, subtree: true }
      : { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['value', 'placeholder', ...SCRUB_ATTRS] });
    if (what === 'mask') addSheet(root, false);
  };

  const visit = (): number => {
    let count = 0;
    const seen = new Set<Root>();
    const visitRoot = (root: Root): void => {
      if (seen.has(root)) return;
      seen.add(root);
      watch(root);
      const matched = new Set<Element>();
      for (const selector of what === 'scrub' ? ['[data-frontguard-redacted]', ...wanted] : wanted) {
        try {
          for (const el of root.querySelectorAll(selector)) matched.add(el);
        } catch {
          // One selector that cannot be read must not switch off the others.
        }
      }
      const inside = new Set<Root>();
      for (const el of matched) cover(el as HTMLElement, inside);
      count += matched.size;
      for (const one of inside) {
        watch(one);
        if (what === 'mask' && !styled.has(one)) {
          styled.add(one);
          addSheet(one, true);
        }
      }
      for (const el of root.querySelectorAll('*')) for (const one of inner(el)) visitRoot(one);
    };
    visitRoot(document);
    // A rule of the page can be stronger than the one here that stops the transition of a `::before`.
    if (what === 'mask') for (const root of watched) for (const one of root.getAnimations?.() ?? []) {
      if ('transitionProperty' in one && ((one.effect as KeyframeEffect).target)?.hasAttribute('data-frontguard-redacted')) one.finish();
    }
    return count;
  };

  if (typeof MutationObserver !== 'undefined') {
    // Runs before the browser draws the change.
    changes = new MutationObserver(() => {
      rounds += 1;
      if (rounds <= 5000) {
        visit();
        return;
      }
      // The page writes its text back each time. Without the elements there is nothing left to read.
      changes!.disconnect();
      for (const selector of wanted) for (const el of document.querySelectorAll(selector)) {
        const place = document.createComment('');
        el.replaceWith(place);
        state.removed.push([el, place]);
      }
    });
    const loaded = (): void => { visit(); };
    document.addEventListener('load', loaded, true);
    state.stops.push(() => changes!.disconnect(), () => document.removeEventListener('load', loaded, true));
  }
  return visit();
}

/** Masks for a screenshot. See {@link redactInPage}. */
export const applySensitiveRedactionInPage = (selectors: string[]): number => (selectors?.length ? redactInPage(selectors, 'mask') : 0);

/** Writes over texts, values and labels, before the text or HTML of a page is read. See {@link redactInPage}. */
export const scrubRedactedDomInPage = (selectors: string[], keepPlaceholders = false): void => void redactInPage(selectors, 'scrub', { keepPlaceholders });

/** Runs in the page. Puts styles, texts, values and labels back, and stops looking for new elements. */
export function restoreSensitiveRedactionInPage(): void {
  const store = globalThis as unknown as Record<symbol, { written: Map<Node, Map<string, { was: string | null; now: string | null }>>; sheets: Array<[Document | ShadowRoot, CSSStyleSheet]>; removed: Array<[Element, Comment]>; stops: Array<() => void> } | undefined>;
  const key = Symbol.for('frontguard.redaction');
  const state = store[key];
  delete store[key];
  for (const stop of state?.stops ?? []) stop();
  for (const [root, sheet] of state?.sheets ?? []) root.adoptedStyleSheets = root.adoptedStyleSheets.filter((one) => one !== sheet);
  for (const [el, place] of [...(state?.removed ?? [])].reverse()) place.replaceWith(el);
  for (const [node, names] of state?.written ?? []) {
    // The attribute of a field comes before its value, which it can change. What the page wrote since then stays.
    for (const [name, { was, now }] of [...names].sort(([a], [b]) => Number(a === '.value') - Number(b === '.value'))) {
      if (name === '') {
        if (node.nodeValue === now) node.nodeValue = was;
      } else if (name === '.value') {
        if ((node as HTMLInputElement).value === now) (node as HTMLInputElement).value = was ?? '';
      } else if ((node as Element).getAttribute(name) === now) {
        if (was === null) (node as Element).removeAttribute(name);
        else (node as Element).setAttribute(name, was);
      }
    }
  }

  const visitRoot = (root: Document | ShadowRoot): void => {
    for (const el of root.querySelectorAll('[data-frontguard-redacted]')) el.removeAttribute('data-frontguard-redacted');
    for (const el of root.querySelectorAll<HTMLElement>('[data-frontguard-redact-prev-style]')) {
      const previous = el.getAttribute('data-frontguard-redact-prev-style');
      el.removeAttribute('data-frontguard-redact-prev-style');
      el.removeAttribute('data-frontguard-redacted');
      if (previous) {
        // A strict Content-Security-Policy changes only the attribute when that is set, so this comes first.
        el.style.cssText = previous;
        if (el.getAttribute('style') !== previous) el.setAttribute('style', previous);
      } else if (el.getAttribute('style') !== null) {
        // Chromium removes the attribute only after it was read. Else it leaves `style=""`.
        el.removeAttribute('style');
      }
    }
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) visitRoot(el.shadowRoot);
      try {
        const frame = (el as HTMLIFrameElement).contentDocument;
        if (frame) visitRoot(frame);
      } catch {
        // Another origin.
      }
    }
  };
  visitRoot(document);
}

const SENSITIVE_ATTR_RE =
  /\b(?:type\s*=\s*["']?password["']?|autocomplete\s*=\s*["']?(?:current-password|new-password|one-time-code|cc-[a-z0-9-]+)["']?|name\s*=\s*["']?[^"'>]*(?:card|cvv|cvc|passw)[^"'>]*["']?|data-(?:frontguard-redact(?:ed)?|sensitive)\b)/i;

/**
 * Scrubs sensitive `value="..."`, `placeholder="..."`, `<textarea>` bodies,
 * and `[data-frontguard-redact]`/`[data-sensitive]` element text from
 * serialized DOM HTML snapshots so plaintext is never persisted or sent to LLMs.
 */
export function redactSensitiveDomHtml(html: string): string {
  if (!html) return html;

  let out = html.replace(/<input\b[^>]*>/gi, (tag) => {
    if (!SENSITIVE_ATTR_RE.test(tag)) return tag;
    return tag
      .replace(/\bvalue\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, 'value="[REDACTED]"')
      .replace(/\bplaceholder\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, 'placeholder="[REDACTED]"');
  });

  out = out.replace(/<textarea\b([^>]*)>([\s\S]*?)<\/textarea>/gi, (full, attrs: string) => {
    if (!SENSITIVE_ATTR_RE.test(attrs)) return full;
    return `<textarea${attrs}>[REDACTED]</textarea>`;
  });

  out = out.replace(
    /<([a-z][a-z0-9-]*)\b([^>]*\bdata-(?:frontguard-redact(?:ed)?|sensitive)\b[^>]*)>([\s\S]*?)<\/\1>/gi,
    (_full, tag: string, attrs: string, body: string) =>
      `<${tag}${attrs}>${body.replace(/>([^<]+)</g, '>[REDACTED]<').replace(/^([^<]+)$/, '[REDACTED]')}</${tag}>`,
  );

  return out;
}
