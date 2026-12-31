/**
 * Whether a link that the search for pages opened has ended the saved login. Then every screenshot would show the login page.
 * Names of pages and links do not tell: a login page can be called anything and have only a button. So a page is
 * compared with the same page without any login.
 *
 * @module discovery/login-check
 */

import type { BrowserContext, Page } from 'playwright';
import { inPage } from '../render/page-scripts.js';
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
  const fields = [...document.querySelectorAll<HTMLInputElement>('input:not([type="hidden"]), button')].map((el) => `${el.localName} ${el.type} ${el.name} ${el.placeholder ?? ''}`);
  return [document.title, ...lines, ...fields].filter(Boolean).slice(0, 2000).map((text) => text.slice(0, 200));
}

const placeOf = (url: string): string => {
  const { origin, pathname, hash } = new URL(url);
  return origin + pathname + (hash.startsWith('#/') ? hash.split('?')[0] : '');
};

async function lookOf(page: Page, links: readonly string[]): Promise<Look> {
  const text = await page.evaluate<string[]>(inPage(lookInPage));
  // A clock or a counter is no other page.
  return new Set([`at ${placeOf(page.url())}`, ...text.map((line) => line.replace(/\d+/g, '#')), ...links.map((link) => `to ${link.split('?')[0]}`)]);
}

const share = (part: string[], of: Look): number => part.filter((line) => of.has(line)).length / part.length;

/**
 * What a page says about the login: `ended` when what only somebody with a login sees is gone, and what only others see is
 * there. Undefined for a page that is the same for all, or that has changed in another way.
 */
export function loginOn(before: Look, now: Look, without: Look): 'works' | 'ended' | undefined {
  const inside = [...before].filter((line) => !without.has(line));
  const outside = [...without].filter((line) => !before.has(line));
  if (inside.length === 0) return outside.length > 0 && share(outside, now) > 0.5 ? 'ended' : undefined;
  const left = share(inside, now);
  if (left >= 0.5) return 'works';
  return left <= 0.25 && outside.length > 0 && share(outside, now) >= 0.25 ? 'ended' : undefined;
}

const KEPT = 4;
type Seen = { look: Look; landed: string } | undefined;

/** Remembers the pages of a search as they were with the login. */
export class LoginCheck {
  readonly opened: OpenedPage[] = [];
  /** The first pages and the last ones, because the first can be for everybody. With what others saw at that time: opening pages can change a page for all. */
  private readonly looks: Array<{ asked: string; before: Look; without?: Promise<Seen> }> = [];
  private none?: Promise<BrowserContext>;

  /** `open` makes a context with the saved login or without. */
  constructor(
    private readonly open: (hasLogin: boolean) => Promise<BrowserContext>,
    private readonly readLinks: (page: Page) => Promise<string[]>,
    private readonly timeout: number,
  ) {}

  async remember(asked: string, page: Page, links: readonly string[]): Promise<void> {
    const isFirst = this.looks.length < KEPT;
    this.looks.push({ asked, before: await lookOf(page, links), without: isFirst ? this.outside(asked) : undefined });
    if (this.looks.length > 2 * KEPT) this.looks.splice(KEPT, 1);
  }

  private async outside(asked: string): Promise<Seen> {
    this.none ??= this.open(false);
    return this.look(this.none, asked, 500);
  }

  /** The page that somebody without a login sees, when the saved login has ended. */
  async endedAt(): Promise<string | undefined> {
    const saved = this.open(true);
    try {
      for (const { asked, before, without } of this.looks) {
        const others = await (without ?? this.outside(asked));
        if (!others) continue;
        let landed: string | undefined;
        // An app can show its login page for a moment, so an end has to be seen three times.
        for (let tries = 0; tries < 3; tries++) {
          const now = await this.look(saved, asked, tries === 0 ? 100 : 1000);
          const login = now && loginOn(before, now.look, others.look);
          if (login === 'works') return undefined;
          landed = login && now?.landed;
          if (!landed) break;
        }
        if (landed) return landed;
      }
      return undefined;
    } finally {
      for (const context of [saved, this.none]) await (await context?.catch(() => undefined))?.close();
    }
  }

  /** Undefined for a page that fails, which says nothing. */
  private async look(context: Promise<BrowserContext>, address: string, quiet: number): Promise<Seen> {
    let page: Page | undefined;
    try {
      page = await (await context).newPage();
      const waits = settling(page, new Map());
      const status = (await page.goto(address, { waitUntil: 'domcontentloaded', timeout: this.timeout }))?.status() ?? 200;
      if (status === 429 || status >= 500) return undefined;
      // A request that never ends must not keep all of these pages waiting.
      await waits(quiet, Math.min(this.timeout, 3000));
      return { look: await lookOf(page, await this.readLinks(page)), landed: page.url() };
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
