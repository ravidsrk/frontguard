/**
 * Pages with one message, for a person whose browser would otherwise show JSON.
 *
 * @module message-page
 */

import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { escapeHtml } from './dashboard/format.js';
import { actionLink, renderNotice } from './dashboard/page.js';

const csp = (formAction: string) =>
  `default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'self'; base-uri 'none'; form-action ${formAction}; frame-ancestors 'none'`;

/** True for requests of a browser page, as opposed to `fetch`, an image or an API client. */
export const wantsHtml = (c: Context): boolean => (c.req.header('accept') ?? '').includes('text/html');

export { actionLink, escapeHtml };

/** A message and what to do next: `action` is HTML, `home` is where the logo leads. */
export interface Notice {
  title: string;
  message: string;
  action?: string;
  home?: string;
  /** Where a form in `action` may lead, for the Content-Security-Policy. */
  formAction?: string;
}

export function noticePage(c: Context, notice: Notice, status: ContentfulStatusCode = 200): Response {
  c.header('Content-Security-Policy', csp(notice.formAction ?? "'none'"));
  // Addresses that show a notice may contain a one-time code.
  c.header('Referrer-Policy', 'same-origin');
  c.header('Cache-Control', 'no-store');
  return c.html(renderNotice(notice.title, notice.message, notice.action, notice.home), status);
}

/** The same with a way back to the dashboard. */
export const messagePage = (
  c: Context,
  title: string,
  message: string,
  status: ContentfulStatusCode,
  back = { href: '/dashboard', label: 'Go to the dashboard' },
): Response => noticePage(c, { title, message, action: actionLink(back.href, back.label), home: '/dashboard' }, status);
