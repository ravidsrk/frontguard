/**
 * Parts of a page that only show once a visitor scrolls to them. A file of its own in `dist`.
 *
 * @module render/hidden-parts
 */
import type { Page } from 'playwright';
import { inPage } from './page-scripts.js';

/** The longest that it takes to go to all parts. */
const TIMEOUT_MS = 10_000;
/** The longest wait for them to stand still. One can pulse for as long as the page is open. */
const STILL_TIMEOUT_MS = 3_000;

/** Where {@link hiddenPartsInPage} keeps the parts. */
const HIDDEN_PARTS = 'frontguard.parts';

/**
 * Brings the parts of a page that fade in when a visitor reaches them onto the screen, one after the other, and goes back.
 * Without that they are blank in a picture of the whole page, and nobody would see a change in them. A page that has none
 * is not scrolled. The waiting is done here, because a test can stop the clock of the page.
 *
 * @returns How many have hidden themselves again.
 */
export async function showHiddenParts(page: Pick<Page, 'evaluate'>, maxHeight = 0): Promise<number> {
  const ask = (step: number): Promise<number> => page.evaluate(inPage(hiddenPartsInPage, { key: HIDDEN_PARTS, maxHeight, step })) as Promise<number>;
  const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
  const end = Date.now() + TIMEOUT_MS;
  const count = await ask(-1);
  if (!count) return 0;
  for (let step = 0; step < count && Date.now() < end; step++) if (await ask(step)) await wait(150);
  // Some fade in by script, which a picture does not bring to its end.
  let [seen, since] = [await ask(-2), Date.now()];
  const stillEnd = since + STILL_TIMEOUT_MS;
  while (Date.now() < Math.min(stillEnd, since + 500)) {
    await wait(50);
    const now = await ask(-3);
    if (now !== seen) [seen, since] = [now, Date.now()];
  }
  return ask(-4);
}

/** -1 finds the parts and counts them, 0 and up goes to one and says whether it did, -2 goes back, -3 says how far all are, -4 counts those that are gone again. */
export function hiddenPartsInPage({ key, maxHeight, step }: { key: string; maxHeight: number; step: number }): number {
  type Part = { el: Element; wasSeen: boolean };
  type Kept = { parts: Part[]; x: number; y: number; at: number };
  const store = globalThis as unknown as Record<string, Kept>;
  const opacity = (el: Element): number => Number(getComputedStyle(el).opacity);
  const go = (left: number, top: number): void => window.scrollTo({ left, top, behavior: 'instant' });
  if (step === -1) {
    const parts: Part[] = [];
    const roots: ParentNode[] = [document];
    for (const root of roots) {
      for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) roots.push(el.shadowRoot);
        // What lies over something else is a menu, a tip or another slide.
        if (opacity(el) > 0.01 || el.matches('input') || /^(absolute|fixed)$/.test(getComputedStyle(el).position)) continue;
        const { top, bottom, width, height } = el.getBoundingClientRect();
        if (width < 20 || height < 20 || bottom + scrollY <= innerHeight || (maxHeight > 0 && top + scrollY >= maxHeight)) continue;
        if (!parts.some((part) => part.el.contains(el))) parts.push({ el, wasSeen: false });
      }
    }
    Object.defineProperty(globalThis, key, { value: { parts, x: scrollX, y: scrollY, at: -1 }, configurable: true });
    return parts.length;
  }
  const kept = store[key]!;
  for (const part of kept.parts) part.wasSeen ||= opacity(part.el) > 0.01;
  if (step === -2) go(kept.x, kept.y);
  if (step === -4) return kept.parts.filter(({ el, wasSeen }) => wasSeen && opacity(el) <= 0.01).length;
  if (step < 0) return kept.parts.reduce((sum, { el }, i) => sum + opacity(el) * (i + 1), 0);
  const { el, wasSeen } = kept.parts[step]!;
  const { top, height } = el.getBoundingClientRect();
  const at = Math.max(0, top + scrollY - Math.max(0, innerHeight - height) / 2);
  // The one before had the same place on the screen, so this one had its chance.
  if (wasSeen || Math.abs(at - kept.at) < 20) return 0;
  kept.at = at;
  go(scrollX, at);
  return 1;
}
