/**
 * The document around every page, and the page with one message. The GitHub, Slack and Vercel
 * Workers show it too, through the package export `./message-page`, so this module stays small.
 *
 * @module dashboard/page
 */

import { escapeHtml } from './format.js';
import { DASHBOARD_STYLES, FONT_FACE } from './styles.js';

export const MARK =
  '<svg width="18" height="21" viewBox="0 0 24 28" aria-hidden="true"><path fill="var(--amber)" d="M0 0h24v17.36L12 28 0 17.36z"/><path fill="var(--film)" d="M11.25 0h1.5v27.34L12 28l-.75-.66z"/></svg>';

/**
 * The whole document. The logo leads to `home` if there is one; `bar` is the HTML next to it.
 * Without `home` another Worker shows the page, which does not have the typeface.
 */
export function renderDocument(title: string, main: string, { home, bar = '' }: { home?: string; bar?: string } = {}): string {
  const brand = home
    ? `<a class="brand" href="${escapeHtml(home)}">${MARK}frontguard</a>`
    : `<span class="brand">${MARK}frontguard</span>`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<meta name="color-scheme" content="light dark"/>
<title>${escapeHtml(title)} · Frontguard</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='-2 0 28 28'%3E%3Cpath fill='%23e8862e' d='M0 0h24v17.36L12 28 0 17.36z'/%3E%3C/svg%3E"/>
${home ? '<link rel="preload" href="/dashboard/archivo.woff2" as="font" type="font/woff2" crossorigin/>\n' : ''}<style>${home ? FONT_FACE : ''}${DASHBOARD_STYLES}</style>
</head>
<body>
<a class="skip-link" href="#main-content">Skip to main content</a>
<header class="bar">${brand}${bar}</header>
${main}
</body>
</html>`;
}

/** A page with one message, such as "not found", and what to do next as HTML. */
export const renderNotice = (title: string, message: string, action = '', home?: string): string =>
  renderDocument(
    title,
    `<main class="wrap ask" id="main-content">
  <h1>${escapeHtml(title)}</h1>
  <p>${escapeHtml(message)}</p>
  ${action}
</main>`,
    { home },
  );

export const actionLink = (href: string, label: string): string =>
  `<a class="btn primary" href="${escapeHtml(href)}">${escapeHtml(label)}</a>`;
