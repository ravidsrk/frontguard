/**
 * Pages with one message, for a person whose request went wrong.
 *
 * @module message-page
 */

import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { renderMessage } from './dashboard/render.js';

const HEADERS = {
  'Content-Security-Policy':
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'self'; frame-ancestors 'none'",
};

/** True for requests of a browser page, as opposed to `fetch`, an image or an API client. */
export const wantsHtml = (c: Context): boolean => (c.req.header('accept') ?? '').includes('text/html');

export const messagePage = (c: Context, title: string, message: string, status: ContentfulStatusCode): Response =>
  c.html(renderMessage(title, message), status, HEADERS);
