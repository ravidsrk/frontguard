/**
 * Small shared helpers for the HTML report: escaping, icons, number formats
 * and the stylesheet and script that ship beside the built CLI.
 *
 * @module report/html-util
 */

import { readFileSync } from 'node:fs';
import { assertSafePngBounds } from '../diff/png-safe.js';
import { redact } from '../utils/redact.js';

/** Escapes untrusted text for HTML and redacts secrets. Every interpolated value goes through this. */
export function escapeHtml(str: string): string {
  return redact(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** A page address that breaks after a slash, not inside a name, and reads the same beside Arabic or Hebrew text. */
export function breakable(path: string): string {
  return `<bdi>${escapeHtml(path).replace(/(?<=.)\/(?=.)/g, '/<wbr>')}</bdi>`;
}

export function safeCssToken(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, '');
}

/** The Frontguard mark: a shield split by the seam between baseline and current. */
export const MARK_SVG =
  '<svg viewBox="0 0 24 28" aria-hidden="true"><path fill="#e8862e" d="M0 0h24v17.36L12 28 0 17.36z"/><path fill="#0d0c0b" d="M11.25 0h1.5v27.34L12 28l-.75-.66z"/></svg>';

const ICONS: Record<string, string> = {
  pass: '<span class="icon icon-pass" aria-hidden="true">✓</span>',
  changed: '<span class="icon icon-warning" aria-hidden="true">⚠</span>',
  regression: '<span class="icon icon-regression" aria-hidden="true">✘</span>',
  new: '<span class="icon icon-new" aria-hidden="true">★</span>',
  error: '<span class="icon icon-regression" aria-hidden="true">✘</span>',
  flaky: '<span class="icon icon-warning" aria-hidden="true">~</span>',
};

export function statusIcon(status: string): string {
  return ICONS[status] ?? '<span class="icon" aria-hidden="true">?</span>';
}

export function badge(level: string): string {
  return `<span class="badge badge-${safeCssToken(level) || 'info'}">${escapeHtml(level)}</span>`;
}

export { plural } from '../utils/text.js';

/** `diffPercentage` is on a 0–100 scale. A tiny non-zero change must not read as "0.00%". */
export function formatPercent(value: number): string {
  if (value > 0 && value < 0.01) return 'less than 0.01%';
  return `${value.toFixed(2)}%`;
}

export function formatSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

/** Pixel size from the PNG header, or null when the buffer is not a usable PNG. */
export function pngSize(buffer: Buffer | undefined): { width: number; height: number } | null {
  if (!buffer || buffer.length === 0) return null;
  try {
    return assertSafePngBounds(buffer);
  } catch {
    return null;
  }
}

const assetCache = new Map<string, Buffer>();

/**
 * Reads a stylesheet or script that is inlined into the report.
 *
 * The files live in `src/report/assets` and are copied to `dist/report-assets`
 * by the build, so they stay out of the size-budgeted bin. The bundled module
 * can sit one or two folders below `dist`, so look upward a few levels.
 * A missing file leaves a plain but readable report.
 */
function readAssetFile(name: string): Buffer {
  const cached = assetCache.get(name);
  if (cached) return cached;
  for (const folder of ['./assets/', './report-assets/', '../report-assets/', '../../report-assets/']) {
    try {
      const file = readFileSync(new URL(`${folder}${name}`, import.meta.url));
      assetCache.set(name, file);
      return file;
    } catch {
      // Not in this folder. Try the next one.
    }
  }
  return Buffer.alloc(0);
}

export const readAsset = (name: string): string => readAssetFile(name).toString('utf8');

/** The report loads nothing, so its typeface is inside it. It falls back to Helvetica or Arial. */
export function fontFace(): string {
  const data = readAssetFile('archivo.woff2').toString('base64');
  return data
    ? `@font-face{font-family:Archivo;src:url(data:font/woff2;base64,${data}) format("woff2");font-weight:400 700;font-stretch:75% 100%}`
    : '';
}
