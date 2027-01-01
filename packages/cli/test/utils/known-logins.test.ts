import { afterEach, describe, expect, it, vi } from 'vitest';
import { detectSecrets } from '../../src/core/config.js';
import { knowLogins, loginOf } from '../../src/utils/known-logins.js';
import { containsSecret, knownLogins, redact, redactDeep } from '../../src/utils/redact.js';
import { chance } from '../fixtures/chance.js';

afterEach(() => {
  knownLogins.forms.clear();
  delete knownLogins.pattern;
  vi.restoreAllMocks();
});

describe('a login in the settings', () => {
  it.each([
    ['http://me:Tr0ub(4)dor@127.0.0.1:5401', 'Tr0ub(4)dor'],
    ["https://me:it's[me]{1}@staging.example.com/app", "it's[me]{1}"],
    ['https://jane.doe:2024&Spring@staging.example.com', '2024&Spring'],
    ['https://me:"a<b>c`d@staging.example.com', '"a<b>c`d'],
    ['https://me:p%28ss%2Fw0rd@staging.example.com', 'p(ss/w0rd'],
    ['https://me:a/b(c)9d@staging.example.com', 'a/b(c)9d'],
  ])('is gone from every text: %s', (address, password) => {
    knowLogins({ routes: [{ path: address }] });
    const escaped = password.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
    const texts = [
      `Cannot reach ${address}`, `Cannot reach "${address}/a": refused`, URL.canParse(address) ? new URL('/a', address).href : address, JSON.stringify({ address, password }),
      `<a href="${address.replaceAll('&', '&amp;')}">`, `<b>${escaped}</b>`, `password ${password}`, `Basic ${Buffer.from(`${loginOf(address)!.name}:${password}`).toString('base64')}`, encodeURIComponent(password),
    ];
    for (const text of texts) {
      const clean = redact(text);
      expect(clean).toContain('[REDACTED]');
      for (const form of [password, encodeURIComponent(password), escaped, JSON.stringify(password).slice(1, -1), password.slice(3)]) expect(clean, text).not.toContain(form);
      expect(redact(clean)).toBe(clean);
    }
    expect(redactDeep({ a: [address] }).a[0]).toMatch(/^https?:\/\/\[REDACTED\]@/);
  });

  it.each(['a', 'test', 'main-content', '12345', '2024'])('takes %s for a secret only in its address', (password) => {
    knowLogins(`https://me:${password}@staging.example.com`);
    expect(redact(`https://me:${password}@staging.example.com/a`)).toBe('https://[REDACTED]@staging.example.com/a');
    expect(redact(`A ${password} is ${password}`)).toBe(`A ${password} is ${password}`);
  });

  it('is none where an address only looks like it has one', () => {
    for (const address of ['https://medium.com:443/@me', 'http://localhost:3000/?q=a:b@c', '/a:b@c', 'https://example.com']) {
      expect(loginOf(address), address).toBeUndefined();
      knowLogins(address);
    }
    expect(knownLogins.pattern).toBeUndefined();
  });

  it('gets the warning, and changes no name of a page', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    detectSecrets({ baseUrl: 'http://me:Tr0ub(4)dor@127.0.0.1:5401' });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('`config.baseUrl`'));
    knowLogins('http://me:Tr0ub(4)dor@127.0.0.1:5401');
    expect(containsSecret('/Tr0ub(4)dor')).toBe(false);
  });

  it('is gone with any signs in it', () => {
    for (let seed = 1; seed <= 2000; seed++) {
      const { one } = chance(seed);
      const some = (letters: string): string => Array.from({ length: one([5, 8, 14]) }, () => one([...letters])).join('');
      // A `%` in an address starts a code, and the rest ends the login.
      const password = `7x${some('aZ09()[]{}<>|&;,:@\'"`!$*+=^~._-')}`;
      knownLogins.forms.clear();
      knowLogins(`http://me:${password}@app.example`);
      for (const text of [`(http://me:${password}@app.example/x)`, new URL(`http://me:${password}@app.example/x`).href, JSON.stringify([password]), `<p>${password}</p>`]) {
        const clean = redact(text);
        expect(clean, `seed ${seed}: ${text}`).not.toContain(password.slice(-4));
      }
    }
  });
});
