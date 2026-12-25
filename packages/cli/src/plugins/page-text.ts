/**
 * The text of an element that not every page has. `@frontguard/playwright` uses this file too.
 *
 * @module plugins/page-text
 */

import type { Page } from 'playwright';

/** The page is stable already, so this is only for an element that comes a moment later. */
const WAIT_MS = 2_000;
/** For a page that does not even say how many elements match. */
const ANSWER_MS = 10_000;

/** Gives nothing when no element matches. Throws when that cannot be known, such as for a wrong selector or a page that crashed. */
export async function elementText(page: Page, selector: string): Promise<string | undefined> {
  const all = page.locator(selector);
  const target = typeof all.first === 'function' ? all.first() : all;
  try {
    return (await target.textContent({ timeout: WAIT_MS })) ?? '';
  } catch (error) {
    if (!(error instanceof Error) || error.name !== 'TimeoutError') throw error;
    let timer: NodeJS.Timeout | undefined;
    const noAnswer = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('The page does not answer.')), ANSWER_MS);
    });
    const count = await Promise.race([all.count(), noAnswer]).finally(() => clearTimeout(timer));
    if (count === 0) return undefined;
    throw error;
  }
}

/** Playwright adds a call log below the reason. */
export function firstLine(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).split('\n')[0]!;
}
