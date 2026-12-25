/**
 * What `discover.exclude` leaves out. The search for pages, the pages that lost their link, `prune-baselines` and the advice all
 * ask here, about the name of a page. So a page that a run compares is never one that another command takes for left out.
 *
 * @module discovery/left-out
 */

import type { FrontguardConfig } from '../core/types.js';
import { withoutSecretParams } from '../utils/redact.js';
import { isOriginBoundPath, pageUrl } from './story-url.js';

/** Linear-time anchored `*` glob matcher (ReDoS-safe). */
function globMatchAnchored(text: string, pattern: string): boolean {
  const parts = pattern.split('*');
  if (parts.length === 1) return text === pattern;
  const first = parts[0];
  const last = parts[parts.length - 1];
  if (!text.startsWith(first) || !text.endsWith(last)) return false;
  if (first.length + last.length > text.length) return false;
  let pos = first.length;
  const end = text.length - last.length;
  for (let i = 1; i < parts.length - 1; i++) {
    const seg = parts[i];
    if (!seg) continue;
    const idx = text.indexOf(seg, pos);
    if (idx === -1 || idx + seg.length > end) return false;
    pos = idx + seg.length;
  }
  return true;
}

/** Signs that a glob does not need. With one of them, `*` is that of a regular expression, as in `^/admin/.*`. */
const REGEX_SIGNS = /[\^$\\[(|+]|\.\*/;

function matches(pattern: string, texts: string[]): boolean {
  if (pattern.includes('*')) {
    if (texts.some((text) => globMatchAnchored(text, pattern))) return true;
    if (!REGEX_SIGNS.test(pattern)) return false;
  }
  try {
    const regex = new RegExp(pattern);
    return texts.some((text) => regex.test(text));
  } catch {
    return texts.some((text) => text.includes(pattern));
  }
}

/**
 * Checks if an address matches any of the patterns. One with a `*` and no other sign of a regular expression is a glob for the
 * whole address or path (`*` is any text). Every other one is a regular expression that can match anywhere in it. An address
 * with a last slash is also the one without it, because most servers answer both with one page.
 */
export function isExcluded(url: string, patterns: readonly string[]): boolean {
  if (patterns.length === 0) return false;
  const texts = [url];
  if (URL.canParse(url)) {
    const address = new URL(url);
    for (const path of new Set([address.pathname, address.pathname.replace(/(.)\/$/, '$1')])) {
      address.pathname = path;
      texts.push(address.pathname, address.pathname + address.hash, address.href);
    }
  }
  return patterns.some((pattern) => matches(pattern, texts));
}

/** The name of a page and the same one with or without the last slash. A link can have either. */
export function slashForms(page: string): string[] {
  const [, path = page, rest = ''] = /^([^?#]*)(.*)$/s.exec(page) ?? [];
  if (path === '/') return [page];
  return [page, (path.endsWith('/') ? path.slice(0, -1) : `${path}/`) + rest];
}

/** With nothing to check, a run would pass whatever the pages look like. */
export const NOTHING_LEFT = 'discover.exclude leaves out every page that was found, so there is nothing to check. Take a pattern out of it, or list the pages to check under routes.';

type Settings = Pick<FrontguardConfig, 'baseUrl' | 'discover' | 'noConfigFile'>;

/** True when `discover.exclude` leaves out the page with this name. */
export function isLeftOut(page: string, { baseUrl, discover }: Settings, patterns = discover?.exclude ?? []): boolean {
  return patterns.length > 0 && isOriginBoundPath(page, baseUrl) && isExcluded(pageUrl(baseUrl, page, 'crawl'), patterns);
}

/** What to do about a pattern that matches no page. It can be there for a page such as `/login`, which only shows when a login has expired. */
export const PATTERN_ADVICE = 'Check its spelling. It can stay if it is for pages that appear only at times, such as a login page.';

/** The patterns that leave out none of `pages`. */
export function uselessPatterns(pages: readonly string[], config: Settings): string[] {
  return (config.discover?.exclude ?? []).filter((pattern) => !pages.some((page) => isLeftOut(page, config, [pattern])));
}

/**
 * A pattern for {@link isExcluded} that leaves out `page` and nothing else, also when it is pasted. `/product` as a pattern
 * also leaves out `/products` and `/en/product`. `others` are the pages that must stay.
 */
export function excludeOnly(page: string, others: readonly string[]): string {
  // People copy it from markdown, which eats a `\`. So it has one only where nothing else works. A `*` would make it a glob.
  const { href, origin } = new URL(page, 'http://localhost');
  const exact = href.slice(origin.length).replace(/[.+$?()[{|*^\]\\]/g, (sign) => (/[*^\]\\]/.test(sign) ? `\\x${sign.charCodeAt(0).toString(16)}` : `[${sign}]`));
  // Pages with a query or a hash have the same path, and only the whole address tells them apart.
  const isAlone = !/[?#]/.test(page) && !others.some((other) => /^[?#]/.test(other.slice(page.length)) && other.startsWith(page));
  return `${isAlone ? '^' : '^https?://[^/]+'}${exact}$`;
}

/** The setting that leaves out `page` and no other, as it can be typed into the config of this project. */
export function excludeSetting(page: string, others: readonly string[], { baseUrl, discover, noConfigFile }: Settings): string {
  const exclude = [...(discover?.exclude ?? []), excludeOnly(page, others)];
  if (noConfigFile) {
    // The file goes into git, so it gets no login and no token. The option still has them.
    const address = withoutSecretParams(baseUrl);
    return `a new file frontguard.config.json: ${JSON.stringify({ baseUrl: address, discover: { exclude } })}${address === baseUrl ? '' : ' (without the secret in the address, so keep passing it with --url)'}`;
  }
  return discover ? `discover.exclude: ${JSON.stringify(exclude)}` : `"discover": ${JSON.stringify({ exclude })} in your config`;
}
