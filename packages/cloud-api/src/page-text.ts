/**
 * Names of pages and other texts of any length in running text. A name in Arabic or Hebrew runs from right to left, and would take the numbers and
 * signs beside it along: `/صفحة @ 1440px` would be shown as `/1440 @ …px`.
 *
 * @module page-text
 */

/** For plain text, Markdown and attributes, where no element can hold the name together. Other names stay as they are. */
export const isolate = (text: string): string => (/[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u.test(text) ? `\u2068${text}\u2069` : text);

/** The start of a text that is too long, never with half a sign such as an emoji. */
export const cut = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, max - 1).replace(/[\ud800-\udbff]$/, '')}…` : text;

/** The HTML of a page address, as it is escaped already. Its lines break after a slash, not inside a name. */
export const breakable = (escaped: string): string => escaped.replace(/(?<=.)\/(?=.)/g, '/<wbr>');
