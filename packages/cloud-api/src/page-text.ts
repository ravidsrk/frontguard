/**
 * Names of pages in running text. A name in Arabic or Hebrew runs from right to left, and would take the numbers and
 * signs beside it along: `/صفحة @ 1440px` would be shown as `/1440 @ …px`.
 *
 * @module page-text
 */

/** For plain text, Markdown and attributes, where no element can hold the name together. Other names stay as they are. */
export const isolate = (text: string): string => (/[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u.test(text) ? `\u2068${text}\u2069` : text);
