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
  // Without its label, which is in the language of the page.
  const fields = [...document.querySelectorAll<HTMLInputElement>('input:not([type="hidden"]), button')].map((el) => `\0field ${el.localName} ${el.type}`);
  return [document.title, ...lines, ...fields].filter(Boolean).slice(0, 2000).map((text) => text.slice(0, 200));
}

/** How the lines of a look begin that are not text. */
const [AT, TO, FIELD] = ['\0at ', '\0to ', '\0field '];
/** Stand for a text that offers a login, or its end, whatever its words are. */
const [SIGN_IN, SIGN_OUT] = ['\0sign-in', '\0sign-out'];
const OFFERS_LOGIN = /\b(?:log[ -]?in|sign[ -]?in|anmelden|einloggen|se connecter|connexion|iniciar sesi[oó]n|accedi|inloggen|logga in)\b/i;
const OFFERS_LOGOUT = /^(?:log[ -]?out|sign[ -]?out|abmelden|ausloggen|se déconnecter|déconnexion|cerrar sesión|esci|uitloggen|logga ut)$/i;

const PASSWORD = `${FIELD}input password`;
const isLink = (line: string): boolean => line.startsWith(TO);
const isOffer = (line: string): boolean => line === SIGN_IN || line === PASSWORD || (isLink(line) && LOGIN.test(line));
const offersLogin = (line: string): boolean => line.length < 60 && !line.startsWith('\0') && OFFERS_LOGIN.test(line);

const placeOf = (url: string): string => {
  const { origin, pathname, hash } = new URL(url);
  return origin + pathname + (hash.startsWith('#/') ? hash.split('?')[0] : '');
};

/** The same page in another language counts as the same place. */
const withoutLanguage = (url: string): string => url.replace(/(?<=[^/]\/)[a-z]{2}(?:[-_][a-z]{2})?(?:\/|$)/i, '');

async function lookOf(page: Page, links: readonly string[]): Promise<Look> {
  const text = await page.evaluate<string[]>(inPage(lookInPage));
  const short = text.filter((line) => line.length < 60);
  return new Set([
    `${AT}${withoutLanguage(placeOf(page.url()))}`,
    // A clock or a counter is no other page.
    ...text.map((line) => line.replace(/\d+/g, '#')),
    ...links.map((link) => `${TO}${withoutLanguage(link.split('?')[0]!)}`),
    ...(short.some(offersLogin) ? [SIGN_IN] : []),
    ...(short.some((line) => OFFERS_LOGOUT.test(line)) ? [SIGN_OUT] : []),
  ]);
}

const addressOf = (url: string): string => withoutLanguage(placeOf(url)).replace(/\/$/, '');

/** True when the server itself sends a way to log out, and not a script that can have it from what it saved in the browser. */
const sendsLogout = (html: string): boolean =>
  html.replace(/<script\b.*?<\/script>/gis, '').split(/<[^>]*>/).some((text) => OFFERS_LOGOUT.test(text.trim()));

/** What only the login has on a page: its address, its links and a way to log out. They are the same in every language. */
const ownOf = (withLogin: Look, without: Look): string[] => [...withLogin].filter((line) => (line.startsWith(AT) || isLink(line) || line === SIGN_OUT) && !without.has(line));

/**
 * What a page says about the login. `before` is the page with the login and without at that time, and `now` both after the
 * search. Texts change by themselves, can have the word "login" in them, and the saved login can hold a language or a cookie
 * consent too, which outlast it. So it is mostly what only the login has that counts: whether it is left, or whether the page
 * has nothing now that a visitor does not get. With `isSentAway` the page leads visitors elsewhere, such as to the login page.
 */
export function loginOn(before: { first: Look; withLogin: Look; without: Look }, now: Look, visitor: Look, isSentAway = false): 'works' | 'ended' | undefined {
  const { first, withLogin, without } = before;
  const came = [...without].filter((line) => !withLogin.has(line) && now.has(line) && visitor.has(line));
  if (came.includes(PASSWORD)) return 'ended';
  if (now.has(SIGN_OUT) && !visitor.has(SIGN_OUT)) return 'works';
  // Links that are others each time are no sign.
  const own = ownOf(withLogin, without).filter((line) => first.has(line) && !visitor.has(line));
  if (own.some((line) => now.has(line))) return 'works';
  const isVisitor = [...now].every((line) => !isLink(line) || visitor.has(line));
  // A link that only the login has can go by itself, such as that of an unread message, and a start page can become the one that
  // visitors get. Then visitors are offered a login, and this page is not.
  const isOffered = [...visitor].some((line) => isOffer(line) && !withLogin.has(line) && !now.has(line));
  if (came.some((line) => line.startsWith(AT))) return isOffered && !isVisitor && !isSentAway ? undefined : 'ended';
  if (own.length > 0 && isVisitor && came.length > 0 && !isOffered) return 'ended';
  if (came.some((line) => offersLogin(line) || (isLink(line) && LOGIN.test(line)))) return 'ended';
  // In another language. A new text that visitors get too, such as the title of an article, offers nothing.
  if (isVisitor && came.includes(SIGN_IN) && [...now].some((line) => offersLogin(line) && !withLogin.has(line) && !visitor.has(line))) return 'ended';
  // It can lead to a page of its own, such as `/session-expired`.
  const inside = [...withLogin].filter((line) => !without.has(line));
  return inside.length > 1 && inside.some((line) => line.startsWith(AT)) && !inside.some((line) => now.has(line)) ? 'ended' : undefined;
}

/** True for an app that takes a saved login only once, for the search itself. */
const isTakenOnce = (first: Look, again: Look, without: Look): boolean =>
  loginOn({ first, withLogin: first, without }, again, without) === 'ended' && ![...first].some((line) => !without.has(line) && again.has(line));

/** The page offers a login to somebody who should have one, and has nothing that a visitor does not get. */
const isOutside = (withLogin: Look, without: Look): boolean =>
  ownOf(withLogin, without).length === 0 && [...withLogin].some((line) => without.has(line) && isOffer(line));

const isSame = (a: Look, b: Look): boolean => a.size === b.size && [...a].every((line) => b.has(line));

const KEPT = 4;
interface Seen { look: Look; landed: string; isLoaded: boolean; status: number; sendsLogout: boolean }
interface Kept { asked: string; isOwn: boolean; limit: number; first: Look; withLogin: Pick<Seen, 'look' | 'isLoaded'>; without?: Seen }

/** Remembers the pages of a search as they were with the login. */
export class LoginCheck {
  readonly opened: OpenedPage[] = [];
  /**
   * The first pages and the last ones, because the first can be for everybody. The first ones are opened twice more at that
   * time, with the saved login and without: opening pages can change a page, and a new visitor sees other things.
   * Of those between, one stays that only the login has a link to: visitors can probably not open it.
   */
  private readonly pages: Kept[] = [];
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
    const first = { look: await lookOf(page, links), isLoaded };
    const [again, without] = this.pages.length < KEPT ? await Promise.all([this.look(true, asked, 500, limit), this.look(false, asked, 500, limit)]) : [];
    const withLogin = again && without && !isTakenOnce(first.look, again.look, without.look) ? again : first;
    const link = `${TO}${withoutLanguage(asked.split('?')[0]!)}`;
    const isOwn =
      addressOf(page.url()) === addressOf(asked) &&
      !this.pages.some((kept) => kept.isOwn) &&
      this.pages.some((kept) => kept.without && kept.withLogin.look.has(link) && !kept.without.look.has(link));
    this.pages.push({ asked, isOwn, limit, first: first.look, withLogin, without });
    if (this.pages.length > 2 * KEPT) this.pages.splice(this.pages[KEPT]!.isOwn ? KEPT + 1 : KEPT, 1);
  }

  /** The page that somebody without a login sees, when the saved login has ended. */
  async endedAt(): Promise<string | undefined> {
    let [compared, same, isAlive, isSure] = [0, 0, false, false];
    for (const { asked, limit, first, withLogin, ...kept } of this.pages) {
      // An app can draw its menu from what it saved in the browser, also when the login has ended. A page that visitors cannot open tells.
      const isGated = (other: Seen): boolean => [...withLogin.look].some((line) => line.startsWith(AT) && !other.look.has(line));
      if (isAlive && kept.without && !isGated(kept.without)) continue;
      const without = kept.without ?? (await this.look(false, asked, 500, limit));
      if (!without) continue;
      compared++;
      if (isSame(withLogin.look, without.look) || isOutside(withLogin.look, without.look)) same++;
      let landed: string | undefined;
      // An app can show its login page for a moment, and a page can have something else each time. So an end has to be seen three times.
      for (let tries = 0; tries < 3; tries++) {
        const quiet = tries === 0 ? 100 : 1000;
        const [now, visitor = without] = await Promise.all([this.look(true, asked, quiet, limit), this.look(false, asked, quiet, limit)]);
        // Some servers answer so to too many requests, and then a visitor gets it too.
        const isRefused = now?.status === 403 && without.status !== 403;
        // The page of another team, or a checkout without a cart, can be closed although the login works.
        if (now && isSure && ![...now.look].some(isOffer)) {
          landed = undefined;
          break;
        }
        if (isRefused && visitor.status !== 403) {
          landed = now.landed;
          continue;
        }
        // What an app shows while it loads can look like its login page.
        const login = now && !isRefused && (now.isLoaded || !withLogin.isLoaded) ? loginOn({ first, withLogin: withLogin.look, without: without.look }, now.look, visitor.look, addressOf(visitor.landed) !== addressOf(asked)) : undefined;
        if (login === 'works' && isGated(without)) return undefined;
        isAlive ||= login === 'works';
        isSure ||= login === 'works' && now!.sendsLogout && !visitor.sendsLogout;
        landed = login === 'ended' ? now?.landed : undefined;
        if (!landed) break;
      }
      if (landed) return landed;
    }
    this.changesNothing = !isAlive && compared > 0 && same === compared;
    return undefined;
  }

  /** The page as a new visitor sees it. Undefined for a page that fails, which says nothing. */
  private async look(hasLogin: boolean, address: string, quiet: number, limit: number): Promise<Seen | undefined> {
    const context = await this.open(hasLogin);
    try {
      const page = await context.newPage();
      const waits = settling(page, this.slow);
      const answer = await page.goto(address, { waitUntil: 'domcontentloaded', timeout: this.timeout });
      const status = answer?.status() ?? 200;
      if (status === 429 || status >= 500) return undefined;
      const isLoaded = (await waits(quiet, limit)).length === 0;
      return { look: await lookOf(page, await this.readLinks(page)), landed: page.url(), isLoaded, status, sendsLogout: sendsLogout((await answer?.text().catch(() => '')) ?? '') };
    } catch {
      return undefined;
    } finally {
      await context.close().catch(() => {});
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
