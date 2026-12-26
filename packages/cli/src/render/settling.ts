/**
 * Waiting for a page to finish loading, for the crawler and after the actions of a route.
 *
 * @module render/settling
 */

import { setTimeout as sleep } from 'node:timers/promises';
import type { Page, Request } from 'playwright';

/** Waits until a page has stopped loading what can change it. Returns what it still loads after `limit` milliseconds. */
export type Settling = (quiet: number, limit: number) => Promise<string[]>;

/** What to wait for: what can add links to a page, all that a screenshot shows, or only the pictures and frames on it. */
type Awaited = 'links' | 'screenshot' | 'pictures';
const DATA = ['fetch', 'xhr'];
const PARTS = ['document', 'script', 'stylesheet'];
const PICTURES = ['document', 'image', 'font'];
const OF_PAGE: Record<Awaited, readonly string[]> = { links: [...PARTS, ...DATA], screenshot: [...PARTS, ...DATA, ...PICTURES], pictures: PICTURES };
/** The data of a frame does not count: a chat or a video can ask for more all the time. */
const OF_FRAMES: Record<Awaited, readonly string[]> = { links: [], screenshot: [...PARTS, ...PICTURES], pictures: PICTURES };

/** How long a page waits for an address that kept an earlier page loading. After three such pages, none waits for it. */
const SLOW_LIMIT = 2000;
const SLOW_PAGES = 3;
/** A page that sends the same request so often asks for news, not for its links. */
const POLLS = 10;

/**
 * Follows the requests of a page from the start, for {@link Settling}.
 * `slow` counts, for each address, the pages that it kept loading. Apps can have one address for all of their data,
 * so a slow answer on one page says little about the next: an address that answers counts as slow once.
 */
export function settling(page: Page, slow: Map<string, number>, awaited: Awaited = 'links'): Settling {
  if (typeof page.on !== 'function') return async () => [];
  const open = new Set<Request>();
  const sent = new Map<string, number>();
  let last = Date.now();
  let lastAddress = '';
  const isOwn = (request: Request): boolean => {
    try {
      return (request.frame() === page.mainFrame() ? OF_PAGE : OF_FRAMES)[awaited].includes(request.resourceType());
    } catch {
      return false; // Of a service worker, which has no frame.
    }
  };
  const timesSlow = (request: Request): number => slow.get(withoutQuery(request.url())) ?? 0;
  const touch = (request: Request): void => {
    if (timesSlow(request) >= SLOW_PAGES) return;
    last = Date.now();
    lastAddress = withoutQuery(request.url());
  };
  page.on('request', (request) => {
    if (!isOwn(request)) return;
    const key = `${request.method()} ${request.url()} ${request.postData() ?? ''}`;
    const times = (sent.get(key) ?? 0) + 1;
    sent.set(key, times);
    if (times > POLLS) return;
    open.add(request);
    touch(request);
  });
  page.on('requestfinished', (request) => {
    if (!open.delete(request)) return;
    if (timesSlow(request) > 0) slow.set(withoutQuery(request.url()), 1);
    touch(request);
  });
  page.on('requestfailed', (request) => {
    if (open.delete(request)) touch(request);
  });
  return async (quiet, limit) => {
    const from = Date.now();
    const patience = (request: Request): number => {
      const times = timesSlow(request);
      return times === 0 ? limit : times < SLOW_PAGES ? Math.min(limit, SLOW_LIMIT) : 0;
    };
    const isBusy = (): boolean => {
      const now = Date.now();
      return [...open].some((request) => now - from < patience(request)) || now - Math.max(last, from) < quiet;
    };
    while (Date.now() - from < limit && isBusy()) {
      await sleep(25);
      // A script that still runs can send the next request, and on a slow machine that takes a while.
      // Chrome can leave out this callback on a page that has painted, so the limit is short. It still waits for a script that runs.
      if (!isBusy()) await page.evaluate(() => new Promise<void>((done) => ('requestIdleCallback' in window ? requestIdleCallback(() => done(), { timeout: 100 }) : setTimeout(done)))).catch(() => {});
    }
    const waiting = new Set([...open].map((request) => withoutQuery(request.url())));
    // One request after the other, each of them short.
    if (waiting.size === 0 && isBusy()) waiting.add(lastAddress);
    for (const address of waiting) slow.set(address, (slow.get(address) ?? 0) + 1);
    return [...waiting];
  };
}

export const withoutQuery = (address: string): string => address.replace(/[?#].*/, '');
