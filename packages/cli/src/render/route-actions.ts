/**
 * Declarative pre-capture interactions shared by screenshot capture and the
 * accessibility audit, so both see the same page state.
 *
 * @module render/route-actions
 */

import type { Page, Request } from 'playwright';
import type { RouteAction } from '../core/types.js';
import { settling, withoutQuery } from './settling.js';

/** How long a page has to be quiet after the last action, like Playwright's `networkidle`. */
const QUIET_MS = 500;
/** An element can be there before its picture is. */
const QUIET_PICTURES_MS = 100;

/** What the actions of a route led to. */
export interface ActionsOutcome {
  /** The HTTP status of the last page they opened. Not set when they stayed on the page. */
  opened?: number;
  /** Addresses that still loaded when the time was up. */
  loading: string[];
}

/**
 * Does the actions of a route, then waits until what they started has loaded. Actions that end with a step that waits say
 * themselves which data to wait for, so only pictures and frames are waited for then.
 */
export async function executeRouteActions(
  page: Page,
  actions: RouteAction[],
  timeoutMs: number,
): Promise<ActionsOutcome> {
  const last = actions.at(-1)?.type;
  const saysWhat = last === 'wait' || last === 'waitForSelector';
  const settled = settling(page, new Map(), saysWhat ? 'pictures' : 'screenshot');
  const outcome: ActionsOutcome = { loading: [] };
  let failure: string | undefined;
  if (typeof page.on === 'function') {
    const isPage = (request: Request): boolean => {
      try {
        return request.isNavigationRequest() && request.frame() === page.mainFrame();
      } catch {
        return false; // Of a service worker, which has no frame.
      }
    };
    page.on('response', (response) => {
      const status = response.status();
      if (!isPage(response.request()) || (status >= 300 && status < 400)) return;
      [outcome.opened, failure] = [status, undefined];
    });
    page.on('requestfailed', (request) => {
      const why = request.failure()?.errorText ?? 'failed';
      // Stopped by a download or by the next page.
      if (isPage(request) && !/ABORTED|NS_BINDING|interrupted/i.test(why)) failure = `${withoutQuery(request.url())}: ${why}`;
    });
  }
  for (const action of actions) {
    switch (action.type) {
      case 'click':
        await page.click(action.selector, { timeout: timeoutMs });
        break;
      case 'hover':
        await page.hover(action.selector, { timeout: timeoutMs });
        break;
      case 'fill':
        await page.fill(action.selector, action.value, { timeout: timeoutMs });
        break;
      case 'press':
        if (action.selector) {
          await page.press(action.selector, action.key, { timeout: timeoutMs });
        } else {
          await page.keyboard.press(action.key);
        }
        break;
      case 'waitForSelector':
        await page.waitForSelector(action.selector, {
          state: action.state ?? 'visible',
          timeout: timeoutMs,
        });
        break;
      case 'wait': {
        const clampedMs = Math.min(Math.max(0, action.ms), 30_000);
        if (typeof page.waitForTimeout === 'function') {
          await page.waitForTimeout(clampedMs);
        } else {
          await new Promise((r) => setTimeout(r, clampedMs));
        }
        break;
      }
    }
  }
  outcome.loading = await settled(saysWhat ? QUIET_PICTURES_MS : QUIET_MS, timeoutMs);
  if (failure) throw new Error(`The actions led to a page that could not be opened: ${failure}`);
  return outcome;
}
