import { describe, it, expect } from 'vitest';
import { redact, redactDeep, containsSecret, withoutSecretParams } from '../../src/utils/redact.js';

describe('redact', () => {
  it('redacts OpenAI API keys', () => {
    const input = 'my key is sk-abc123456789012345678';
    const result = redact(input);
    expect(result).not.toContain('sk-abc123456789012345678');
    expect(result).toContain('[REDACTED]');
  });

  it('redacts OpenAI project keys', () => {
    const key = 'sk-proj-' + 'a'.repeat(50);
    const result = redact(`token: ${key}`);
    expect(result).not.toContain(key);
    expect(result).toContain('[REDACTED]');
  });

  it('redacts Anthropic API keys', () => {
    const key = 'anthropic-' + 'x'.repeat(30);
    const result = redact(`key=${key}`);
    expect(result).not.toContain(key);
    expect(result).toContain('[REDACTED]');
  });

  it('redacts GitHub PAT tokens (ghp_)', () => {
    const key = 'ghp_' + 'A'.repeat(36);
    const result = redact(`Authorization: ${key}`);
    expect(result).not.toContain(key);
    expect(result).toContain('[REDACTED]');
  });

  it('redacts Bearer tokens', () => {
    const token = 'Bearer ' + 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9';
    const result = redact(`Header: ${token}`);
    expect(result).not.toContain(token);
    expect(result).toContain('[REDACTED]');
  });

  it.each(['ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_'])('redacts every kind of GitHub token (%s)', (prefix) => {
    expect(redact(`token ${prefix}${'aB3'.repeat(12)}`)).toBe('token [REDACTED]');
  });

  it.each([
    'sk-ant-api03-Ab1_cD-2eFgHiJkLmNoPqRsTuV',
    'sk-proj-Ab1_cD-2eFgHiJkLmNoPqRsTuV',
    'xoxb-123456789012-abcdefABCDEF',
    'Basic dXNlcjpwYXNzd29yZDEyMw==',
    'bearer abcdefghijklmnop1234',
  ])('redacts %s inside other text', (secret) => {
    expect(redact(`x="${secret}" y`)).toBe('x="[REDACTED]" y');
    expect(redact(`/path/${secret}`)).toBe('/path/[REDACTED]');
  });

  it.each([
    '/risk-assessment-questionnaire/step-1',
    '/help-desk-ticket-management-console',
    '.task-list-item-description-wrapper',
    '/sk-learn-tutorial-for-beginners-2024',
    '/news/anthropic-partnership-announcement-day',
    '.fg_color_on_dark_surface_muted',
    'Covers basic internationalization-support',
  ])('leaves the page address, selector or text %s as it is', (text) => {
    expect(redact(text)).toBe(text);
    expect(containsSecret(text)).toBe(false);
  });

  it('leaves normal text unchanged', () => {
    const text = 'Hello world, this is a normal log message with no secrets.';
    expect(redact(text)).toBe(text);
  });

  it('redacts multiple secrets in one string', () => {
    const sk = 'sk-' + 'a'.repeat(25);
    const ghp = 'ghp_' + 'B'.repeat(36);
    const input = `keys: ${sk} and ${ghp}`;
    const result = redact(input);
    expect(result).not.toContain(sk);
    expect(result).not.toContain(ghp);
    expect(result.match(/\[REDACTED\]/g)!.length).toBeGreaterThanOrEqual(2);
  });

  it('returns empty string for empty input', () => {
    expect(redact('')).toBe('');
  });

  it('returns falsy values as-is', () => {
    // The function returns early on falsy input
    expect(redact(undefined as unknown as string)).toBeUndefined();
  });
});

describe('secret parameters of an address', () => {
  it.each([
    ['?x-vercel-protection-bypass=abc', '?x-vercel-protection-bypass=[REDACTED]'],
    ['https://a.com/?tab=2&token=abc&lang=en', 'https://a.com/?tab=2&token=[REDACTED]&lang=en'],
    ['"https://a.com/?X-Amz-Signature=abc" failed', '"https://a.com/?X-Amz-Signature=[REDACTED]" failed'],
    ['<a href="/?a=1&amp;sig=abc">', '<a href="/?a=1&amp;sig=[REDACTED]">'],
    ['https://a.com/#/x?accessToken=abc', 'https://a.com/#/x?accessToken=[REDACTED]'],
    ['https://a.com/#access_token=abc', 'https://a.com/#access_token=[REDACTED]'],
    ['?to%6Ben=abc', '?to%6Ben=[REDACTED]'],
    ['?key=name&code=404&design=x&author=me&keyword=a&session=3', '?key=name&code=404&design=x&author=me&keyword=a&session=3'],
  ])('in %s', (text, clean) => {
    expect(redact(text)).toBe(clean);
    expect(redact(clean)).toBe(clean);
  });

  it('are found inside the value of another parameter, and by their form', () => {
    const next = encodeURIComponent('/invite?token=abc123&tab=2');
    expect(withoutSecretParams(`/login?next=${next}&a=1`)).toBe(`/login?next=${encodeURIComponent('/invite?tab=2')}&a=1`);
    expect(redact(`https://x.dev/login?next=${next}`)).not.toContain('abc123');
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJl';
    expect(withoutSecretParams(`/a?whatever=${jwt}&b=2`)).toBe('/a?b=2');
    expect(redact(`got ${jwt}`)).not.toContain('eyJzdWIi');
    for (const plain of ['/a?next=%2Fshop%3Fpage%3D2', '/a?q=50%25', '/a?q=%E4%BD%A0']) expect(withoutSecretParams(plain)).toBe(plain);
  });

  it('are left out of a name, and the others stay as they are written', () => {
    expect(withoutSecretParams('/a?x=%C3%A9+b&token=1&y#/b?sig=2')).toBe('/a?x=%C3%A9+b&y#/b');
    expect(withoutSecretParams('/a?next=/b?token=1')).toBe('/a?next=/b');
    expect(withoutSecretParams('/a?')).toBe('/a?');
  });

  const github = `ghp_${'a1'.repeat(18)}`;
  it.each([
    [`/invite/${github}`, '/invite/:secret'],
    [`https://a.com/r/${github}/x#top`, 'https://a.com/r/:secret/x#top'],
    [`/r/${encodeURIComponent(`https://a.com/invite?token=${github}`)}`, `/r/${encodeURIComponent('https://a.com/invite')}`],
    [`/a/token=${'abcde/'.repeat(9)}`, '/a/:secret'],
    ['/a&token=abc&b=1', '/a&b=1'],
    ['/a#token=abc', '/a'],
    ['/a#x=1&sig=abc', '/a#x=1'],
    [`/a#${github}`, '/a'],
    [`/a?${github}`, '/a'],
    [`/#/reset/${github}?tab=1`, '/#/reset/:secret?tab=1'],
    ['/docs#credentials', '/docs#credentials'],
    ['/risk-assessment/sk-learn-tutorial-for-teams#/a/b', '/risk-assessment/sk-learn-tutorial-for-teams#/a/b'],
  ])('leave the name of %s, wherever they are', (address, name) => {
    expect(withoutSecretParams(address)).toBe(name);
    expect(withoutSecretParams(name)).toBe(name);
    expect(redact(name)).toBe(name);
  });
});

describe('containsSecret', () => {
  it('detects OpenAI keys', () => {
    expect(containsSecret('sk-' + 'x'.repeat(25))).toBe(true);
  });

  it('returns false for normal text', () => {
    expect(containsSecret('just a normal string')).toBe(false);
  });

  it('returns false for empty/non-string input', () => {
    expect(containsSecret('')).toBe(false);
    expect(containsSecret(null as unknown as string)).toBe(false);
  });
});

describe('redactDeep', () => {
  it('keeps a value that appears twice, and stops at one that contains itself', () => {
    const route = { path: '/', key: 'sk-proj-Ab12Cd34Ef56Gh78Ij90Kl12Mn34' };
    const loop: Record<string, unknown> = { route };
    loop.self = loop;
    const clean = { path: '/', key: '[REDACTED]' };
    expect(redactDeep([route, route, loop])).toEqual([clean, clean, { route: clean, self: '[Circular]' }]);
  });
});

describe('a login in an address', () => {
  it.each([
    ['https://me:pw@host.dev/a?b=1', 'https://host.dev/a?b=1'],
    ['https://me:p@w@host.dev', 'https://host.dev'],
    ['https://token@host.dev/#/a', 'https://host.dev/#/a'],
    ['/go?to=https%3A%2F%2Fme%3Apw%40host.dev%2Fa', '/go?to=https%3A%2F%2Fhost.dev%2Fa'],
    ['https://host.dev/@me/x@y', 'https://host.dev/@me/x@y'],
  ])('is not in the name of %s', (address, name) => {
    expect(withoutSecretParams(address)).toBe(name);
    expect(withoutSecretParams(name)).toBe(name);
  });

  it('is redacted whole when the password has an @', () => {
    expect(redact('at https://me:p@w@host.dev/a of me@b.dev')).toBe('at https://[REDACTED]@host.dev/a of me@b.dev');
  });

  it.each([
    '{"url":"https://acme.com","price":"49","email":"hi@acme.com"}',
    "{url:'http://localhost:3000',email:'hi@acme.com'}",
    'https://acme.com:8080,hi@acme.com',
    'https://acme.com;hi@acme.com',
    '|https://acme.com|hi@acme.com|',
    '[site](https://acme.com)(hi@acme.com)',
    '<https://acme.com><hi@acme.com>',
    '`https://acme.com`,`hi@acme.com`',
    'http://web:3000?to=hi@acme.com',
    'url=https://acme.com&email=hi@acme.com',
    '{"key":"/images/products/2024/blue-shirt-large-front-view.png"}',
  ])('is not seen in %s', (text) => {
    expect(redact(text)).toBe(text);
    expect(containsSecret(text)).toBe(false);
  });

  it.each([
    ['https://me:p,w;1|2&3#4?5@host.dev,hi@acme.com', 'https://[REDACTED]@host.dev,hi@acme.com'],
    ['{"db":"postgres://me:p@w,x@db:5432/a","to":"hi@acme.com"}', '{"db":"postgres://[REDACTED]@db:5432/a","to":"hi@acme.com"}'],
    ['https://user:8080,x@host.dev', 'https://[REDACTED]@host.dev'],
  ])('is redacted, and nothing after it, in %s', (text, clean) => {
    expect(redact(text)).toBe(clean);
  });

  it('is found fast in a long text', () => {
    const start = performance.now();
    for (const part of ['a.', 'https://a:b,', 'a@', 'https://a:b@a.b.', 'x:']) redact(part.repeat(60_000 / part.length));
    expect(performance.now() - start).toBeLessThan(1500);
  });

  it('leaves the name of a long secret readable', () => {
    const value = 'aB3dE6gH9jK2mN5pQ8sT1vW4yZ7bC0eF3hJ6kM9n';
    expect(redact(`{"apiKey":"${value}","n":1}`)).toBe('{"apiKey":"[REDACTED]","n":1}');
    expect(redact(`token=${value} secret: ${value}`)).toBe('token=[REDACTED] secret: [REDACTED]');
  });
});
