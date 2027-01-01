/**
 * One spelling for the name of a page. `/über` and `/%C3%BCber` are the same page. Everything stored before December 2026
 * has a page as it was typed, or as its address had it, so a stored name goes through here before it is compared or shown.
 *
 * @module page-spelling
 */

import { readableName } from './cli/discovery/story-url.js';
import { withoutSecretParams } from './cli/utils/redact.js';

/** The name of a page that was stored: without secrets, in the spelling that `nameRoutes` gives it. */
export const pageName = (route: string): string => readableName(withoutSecretParams(route));

/** The same for a page with its size, as `shotKey` and `pageOf` write it. */
export const pageKey = (key: string): string => {
  const start = key.indexOf('/');
  return start < 0 ? key : key.slice(0, start) + readableName(key.slice(start));
};

/** Whether the name could have been stored in another spelling. */
export const hasSpellings = (name: string): boolean => /[^\x00-\x7f]|%/.test(name);

/** The spellings of a name, for something that was made from one of them and cannot be read back: its own, letters, and codes in capitals or not. */
export function spellingsOf(name: string): string[] {
  if (!hasSpellings(name)) return [name];
  const own = readableName(name);
  const letters = own.replace(/(?:%[89a-f][0-9a-f])+/gi, (codes) => {
    try {
      return decodeURIComponent(codes);
    } catch {
      return codes;
    }
  });
  const codes = letters.replace(/[^\x00-\x7f]+/g, encodeURIComponent);
  const small = codes.replace(/(?:%[89a-f][0-9a-f])+/gi, (some) => some.toLowerCase());
  return [...new Set([own, letters, codes, small].flatMap((form) => [form, form.replaceAll('%20', ' ')]))];
}
