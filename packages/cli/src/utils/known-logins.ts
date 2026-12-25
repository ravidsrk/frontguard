/**
 * Logins such as `https://me:secret@staging.example.com` in the settings and options. In a free text only signs can tell where a
 * password ends. Here the address is known, so its password is known too, whatever signs it has.
 *
 * @module utils/known-logins
 */

import { decoded, knownLogins } from './redact.js';

/** The login of an address, as it is written there. Also of one that is no valid address, because an error shows it. */
export function loginOf(address: string): { raw: string; name: string; password: string } | undefined {
  const text = address.trim();
  const raw = (/^[a-z][a-z0-9+.-]*:\/\/([^/?#\\]*)@/i.exec(text) ?? (URL.canParse(text) ? undefined : /^[a-z][a-z0-9+.-]*:\/\/([^\s@]*:\S*)@/i.exec(text)))?.[1];
  if (!raw) return undefined;
  const [name = '', ...password] = raw.split(':');
  return { raw, name: decoded(name), password: decoded(password.join(':')) };
}

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const literal = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&');

/** A pattern for `text` as it is, in an address, in HTML and in JSON. What has a code in an address differs between Node and browsers. */
function anyForm(text: string): string {
  return [...text].map((sign) => {
    if (/[a-z0-9]/i.test(sign)) return sign;
    const forms = [ENTITIES[sign], sign === '"' || sign === '\\' ? `\\${sign}` : undefined, sign].flatMap((form) => (form ? [literal(form)] : []));
    // Half of a sign has no code.
    const code = /\p{Cs}/u.test(sign) ? '' : encodeURIComponent(sign);
    const bytes = code.startsWith('%') ? code : `%${sign.charCodeAt(0).toString(16)}`;
    return `(?:${[bytes.replace(/[a-f]/gi, (c) => `[${c.toLowerCase()}${c.toUpperCase()}]`), ...forms].join('|')})`;
  }).join('');
}

/** Whether a password can stand alone in a text and be nothing else. `test` and `main-content` can be anything. */
const isUnusual = (password: string): boolean => (/^[a-z]+(?:[-_. ][a-z]+)*$/i.test(password) || /^[\d.,:-]+$/.test(password) ? password.length >= 16 : password.length >= 6);

/**
 * Takes the logins of all addresses in `value`, such as the settings, for secrets from now on. `redact` finds them wherever
 * they are, also with signs that end an address in a text, such as a bracket.
 */
export function knowLogins(value: unknown, seen = new WeakSet<object>()): void {
  if (value && typeof value === 'object') {
    if (seen.has(value) || ArrayBuffer.isView(value)) return;
    seen.add(value);
    for (const item of Object.values(value)) knowLogins(item, seen);
    return;
  }
  const login = typeof value === 'string' ? loginOf(value) : undefined;
  if (!login) return;
  const { raw, name, password } = login;
  // The name alone is a secret too in `https://token@host`.
  knownLogins.forms.add(`\\/\\/(?:${literal(raw)}|${anyForm(password ? `${name}:${password}` : raw)})@`);
  if (password) knownLogins.forms.add(literal(Buffer.from(`${name}:${password}`).toString('base64')));
  if (isUnusual(password)) knownLogins.forms.add(anyForm(password));
  // An address goes before a password, which can be a part of it.
  knownLogins.pattern = new RegExp([...knownLogins.forms].sort((a, b) => Number(b.startsWith('\\/')) - Number(a.startsWith('\\/')) || b.length - a.length).join('|'), 'g');
}
