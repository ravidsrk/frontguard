/**
 * Whether a link that the search for pages opened has ended the saved login. Then every screenshot would show the login page.
 * Names of pages and links do not tell: a login page can be called anything and have only a button. So a page is
 * compared with the same page without any login.
 *
 * @module discovery/login-check
 */

import type { BrowserContext, Page } from 'playwright';
import { inPage } from '../render/page-scripts.js';
import { LOGIN } from './left-out.js';
import { settling } from '../render/settling.js';

/** The lines, fields and links of a page, and where it led to. */
type Look = Set<string>;

export interface OpenedPage {
  asked: string;
  landed: string;
}

/** Sent to the browser as text. */
function lookInPage(): string[] {
  const lines = (document.body?.innerText ?? '').split('\n').map((line) => line.trim());
  const fields = [...document.querySelectorAll<HTMLInputElement>('input:not([type="hidden"]), button')].map((el) => `\0field ${el.localName} ${el.type} ${el.name} ${el.placeholder ?? ''}`);
  return [document.title, ...lines, ...fields].filter(Boolean).slice(0, 2000).map((text) => text.slice(0, 200));
}

/** How the lines of a look begin that are not text. */
const [AT, TO, FIELD] = ['\0at ', '\0to ', '\0field '];
const isWayIn = (line: string): boolean => line.startsWith(AT) || line.startsWith(`${FIELD}input password`);

const placeOf = (url: string): string => {
  const { origin, pathname, hash } = new URL(url);
  return origin + pathname + (hash.startsWith('#/') ? hash.split('?')[0] : '');
};

async function lookOf(page: Page, links: readonly string[]): Promise<Look> {
  const text = await page.evaluate<string[]>(inPage(lookInPage));
  // A clock or a counter is no other page.
  return new Set([`${AT}${placeOf(page.url())}`, ...text.map((line) => line.replace(/\d+/g, '#')), ...links.map((link) => `${TO}${link.split('?')[0]}`)]);
}

/**
 * What a page says about the login. Only what others saw at the time of `before` counts as a sign of its end, and only
 * with an address, a link or a password field in it: texts change by themselves, and the saved login can hold a language or
 * a cookie consent too, which outlast it. `isPaired` is false when `without` is from later. Then only the way in counts.
 */
export function loginOn(before: Look, now: Look, without: Look, isPaired = true): 'works' | 'ended' | undefined {
  const outside = [...without].filter((line) => !before.has(line));
  const came = outside.filter((line) => now.has(line));
  if (came.some(isWayIn)) return 'ended';
  if (outside.some(isWayIn)) return [...before].some((line) => line.startsWith(AT) && now.has(line)) ? 'works' : undefined;
  const gone = [...before].filter((line) => !without.has(line) && !now.has(line));
  if (!isPaired || came.length === 0) return undefined;
  const isEnd = gone.length > 0 ? [...gone, ...came].some((line) => line.startsWith(TO)) : came.some((line) => line.startsWith(TO) && LOGIN.test(line));
  return isEnd ? 'ended' : undefined;
}

const KEPT = 4;
type Seen = { look: Look; landed: string; isLoaded: boolean } | undefined;

/** Remembers the pages of a search as they were with the login. */
export class LoginCheck {
  readonly opened: OpenedPage[] = [];
  /** The first pages and the last ones, because the first can be for everybody. The first ones with what others saw at that time: opening pages can change a page for all. */
  private readonly looks: Array<{ asked: string; before: Look; isLoaded: boolean; limit: number; without?: Seen }> = [];
  private none?: Promise<BrowserContext>;
  /** After `endedAt`: these pages are the same for somebody without a login. */
  changesNothing = false;

  /** `open` makes a context with the saved login or without. */
  constructor(
    private readonly open: (hasLogin: boolean) => Promise<BrowserContext>,
    private readonly readLinks: (page: Page) => Promise<string[]>,
    private readonly timeout: number,
    private readonly slow: Map<string, number>,
  ) {}

  /** `limit` is how long the search waits for this page. The other looks wait as long, or one of them would show an app that still loads. */
  async remember(asked: string, page: Page, links: readonly string[], isLoaded: boolean, limit: number): Promise<void> {
    const isFirst = this.looks.length < KEPT;
    const before = await lookOf(page, links);
    this.looks.push({ asked, before, isLoaded, limit, without: isFirst ? await this.outside(asked, limit) : undefined });
    if (this.looks.length > 2 * KEPT) this.looks.splice(KEPT, 1);
  }

  private async outside(asked: string, limit: number): Promise<Seen> {
    this.none ??= this.open(false);
    return this.look(this.none, asked, 500, limit);
  }

  /** The page that somebody without a login sees, when the saved login has ended. */
  async endedAt(): Promise<string | undefined> {
    const saved = this.open(true);
    let [compared, same] = [0, 0];
    try {
      for (const { asked, before, isLoaded, limit, without } of this.looks) {
        const others = without ?? (await this.outside(asked, limit));
        if (!others || others.isLoaded !== isLoaded) continue;
        compared++;
        if (before.size === others.look.size && [...before].every((line) => others.look.has(line))) same++;
        let landed: string | undefined;
        // An app can show its login page for a moment, so an end has to be seen three times.
        for (let tries = 0; tries < 3; tries++) {
          const now = await this.look(saved, asked, tries === 0 ? 100 : 1000, limit);
          const login = now?.isLoaded === isLoaded ? loginOn(before, now.look, others.look, Boolean(without)) : undefined;
          if (login === 'works') return undefined;
          landed = login && now?.landed;
          if (!landed) break;
        }
        if (landed) return landed;
      }
      this.changesNothing = compared > 0 && same === compared;
      return undefined;
    } finally {
      for (const context of [saved, this.none]) await (await context?.catch(() => undefined))?.close();
    }
  }

  /** Undefined for a page that fails, which says nothing. */
  private async look(context: Promise<BrowserContext>, address: string, quiet: number, limit: number): Promise<Seen> {
    let page: Page | undefined;
    try {
      page = await (await context).newPage();
      const waits = settling(page, this.slow);
      const status = (await page.goto(address, { waitUntil: 'domcontentloaded', timeout: this.timeout }))?.status() ?? 200;
      if (status === 429 || status >= 500) return undefined;
      const isLoaded = (await waits(quiet, limit)).length === 0;
      return { look: await lookOf(page, await this.readLinks(page)), landed: page.url(), isLoaded };
    } catch {
      return undefined;
    } finally {
      await page?.close().catch(() => {});
    }
  }
}

/** `landed` is the page that somebody without a login sees. The first link that led there ended the login, or the one before it. */
export function loginEnded(opened: readonly OpenedPage[], landed: string, file: string, nameOf: (url: string) => string): string {
  const place = placeOf(landed);
  const first = opened.findIndex((page) => placeOf(page.landed) === place && placeOf(page.asked) !== place);
  const names = [...new Set(opened.map(({ asked }) => nameOf(asked)))];
  const list = names.slice(0, 10).join(', ') + (names.length > 10 ? ', …' : '');
  return (
    `The saved login has ended during the search for pages, so the screenshots would show ${nameOf(landed)} as somebody without a login sees it. ` +
    (first > 0
      ? `From ${nameOf(opened[first]!.asked)} on, the app led there. So that link${first > 1 ? `, or ${nameOf(opened[first - 1]!.asked)} before it,` : ''} ended it: put it in discover.exclude`
      : `One of the links that were opened can end it (${list}): put that one in discover.exclude`) +
    ', or list your pages under routes. If no link does, the app takes a login only once or for a short time: use one that stays valid. ' +
    `Then save a new login to ${file} and run this again.`
  );
}
