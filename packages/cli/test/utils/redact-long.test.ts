/** Text of a page or a console message can be very long, and of any shape. */
import { describe, expect, it } from 'vitest';
import { containsSecret, redact, withoutSecretParams } from '../../src/utils/redact.js';

const MB = 1_000_000;
const PEM = '-----BEGIN PRIVATE KEY-----';
const parts = [
  '?a=1', '&a=1', '#a=1', '?a=', '?token=x', '?a=%3Fb%3D1', '%25', '?a=%25', '{', '}', '{a}', '?a={', '1|', 'a', 'a.', 'a@', '@', ':', 'https://', 'https://a', 'https://a:',
  'https://a:b@', 'a://a.a', 'sk-', 'sk-a1-', 'fg_', 'eyJ-', 'eyJ-aaaaaaaa.', '.eyJ', 'key=', 'key=a/', 'key: ', 'key ', 'Bearer ', 'bearer a-', 'xoxb-', '-', '-----BEGIN ', PEM, `${PEM}-----END `, ' ', '\n', '"', '/', '%', '~',
];

describe('a megabyte of the same text', () => {
  for (const part of parts) {
    it(JSON.stringify(part), () => {
      const secret = `sk-proj-${'q9ZkT4vB'.repeat(4)}`;
      const text = `${part.repeat(Math.ceil(MB / part.length))} ${secret} end`;
      const began = performance.now();
      const clean = redact(text);
      containsSecret(text.replace(secret, ''));
      expect(performance.now() - began).toBeLessThan(4000);
      expect(clean).not.toContain(secret);
      expect(clean).toMatch(/end$/);
    });
  }

  it('is as fast when an address is in an address, many times', () => {
    let nested = '/x?token=abc123';
    for (let i = 0; i < 12; i++) nested = `/x?next=${encodeURIComponent(nested)}`;
    expect(redact(nested)).not.toContain('abc123');
    let raw = '';
    for (let i = 0; raw.length < MB; i++) raw += `?p${i}=/a`;
    expect(redact(`${raw}?token=abc123`)).toBe(`${raw}?token=[REDACTED]`);
    expect(withoutSecretParams('/a?b=1')).toBe('/a?b=1');
  });
});

it('still finds a key and a web token in every place', () => {
  const token = 'eyJhbGciOiJI.eyJzdWIiOiIx.c2lnbmF0dXJl';
  for (const before of ['', 'a.', 'x_', 'x-', '/', 'eyJ-', 'eyJ-.', '.']) expect(redact(`${before}${token} after`)).not.toContain('zdWIiOiIx');
  expect(redact(`v1.${token}.more`)).toBe('v1.[REDACTED].more');
  const key = `${PEM}\nabc\n-----END PRIVATE KEY-----`;
  expect(redact(`${PEM} x ${key} b ${key} c ${PEM}`)).toBe(`[REDACTED] b [REDACTED] c ${PEM}`);
});
