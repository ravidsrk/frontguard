import { describe, expect, it } from 'vitest';
import { configSchema } from '../../src/core/config.js';
import { excludeSetting, isExcluded } from '../../src/discovery/left-out.js';
import { chance } from '../fixtures/chance.js';

const left = (pattern: string, ...pages: string[]): string[] => pages.filter((page) => isExcluded(`https://app.example${page}`, [pattern]));

describe('a pattern of discover.exclude', () => {
  it.each([
    ['^/admin/.*', ['/admin/', '/admin/users']],
    ['/blog/.*', ['/en/blog/a']],
    ['^/(admin|blog)(/.*)?$', ['/admin', '/admin/', '/admin/users']],
    ['/u[a-z]*s$', ['/admin/users']],
    ['/admin/*', ['/admin/', '/admin/users']],
    ['*.html', ['/a.html']],
    ['^/#/a.*', ['/#/admin']],
    ['^/docs$', ['/docs/']],
    ['^/docs/$', ['/docs/']],
    ['/admin/**', ['/admin/', '/admin/users']],
  ])('%s', (pattern, expected) => {
    expect(left(pattern, '/', '/admin', '/admin/', '/admin/users', '/en/blog/a', '/a.html', '/#/admin', '/docs/')).toEqual(expected);
  });

  /** As it was before a `*` could be part of a regular expression. */
  function before(url: string, pattern: string): boolean {
    const { pathname, hash } = new URL(url);
    if (pattern.includes('*')) {
      const glob = new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*+/g, '[^]*')}$`);
      return [pathname, pathname + hash, url].some((text) => glob.test(text));
    }
    try {
      const regex = new RegExp(pattern);
      return regex.test(pathname) || regex.test(url);
    } catch {
      return pathname.includes(pattern);
    }
  }

  it('leaves out every page that it left out before, and a plain glob or a regular expression without * no other one', () => {
    const PARTS = ['/', '/a', '/b.c', '/(x)', '/[id]', '/c++', '/$5', '/a|b', '/v1_2', '#/a', '#/b', '*', '**', '.*', '.+', '^', '$', '(', '+', '?', '[ab]', 'a', '.html', '\\d', '1', 'https://app.example'];
    let hits = 0;
    for (let seed = 1; seed <= 20_000; seed++) {
      const { one } = chance(seed);
      const pattern = Array.from({ length: one([1, 2, 3, 4]) }, () => one(PARTS)).join('');
      const path = Array.from({ length: one([1, 2, 3]) }, () => one(PARTS.slice(0, 9))).join('').replace(/^\/{2,}/, '/');
      const url = new URL(path + one(['', '', '#/a', '#/b']), 'https://app.example').href;
      const was = before(url, pattern);
      const is = isExcluded(url, [pattern]);
      if (was) hits++;
      if (was) expect(is, `${pattern} ${url}`).toBe(true);
      // What is new needs a `*` in a regular expression, a last slash or a hash.
      else if (is && !/\/$|\/#/.test(url) && !url.includes('#')) expect(pattern).toMatch(/\*/);
      if (is && !was && !/[\^$\\[(|+]|\.\*/.test(pattern)) expect(url).toMatch(/\/(?:#.*)?$|#/);
    }
    expect(hits).toBeGreaterThan(1000);
  });

  it('is an error when it can only be a regular expression, and is not a valid one', () => {
    const check = (pattern: string) => configSchema.safeParse({ baseUrl: 'http://localhost:3000', discover: { exclude: [pattern] } });
    expect(check('^/admin/**').error?.issues[0]?.message).toBe('"^/admin/**" is not a valid regular expression (Nothing to repeat). For everything below /admin, write "/admin/*" or "^/admin/.*"');
    for (const works of ['/c++', '/admin/**', '/a(b', '^/x$', '[']) expect(check(works).success, works).toBe(true);
  });
});

it('the advice can be typed as it is', () => {
  const baseUrl = 'http://localhost:3000';
  expect(excludeSetting('/x', [], { baseUrl })).toBe('"discover": {"exclude":["^/x$"]} in your config');
  expect(excludeSetting('/x', [], { baseUrl, discover: { startUrl: '/', maxDepth: 1, maxRoutes: 1, exclude: ['/b'] } })).toBe('discover.exclude: ["/b","^/x$"]');
  const secret = excludeSetting('/x', [], { baseUrl: 'https://me:pa55word@app.example/shop?token=abc123', noConfigFile: true });
  expect(secret).toBe('a new file frontguard.config.json: {"baseUrl":"https://app.example/shop","discover":{"exclude":["^/x$"]}} (without the secret in the address, so keep passing it with --url)');
  expect(excludeSetting('/x', [], { baseUrl, noConfigFile: true })).toBe('a new file frontguard.config.json: {"baseUrl":"http://localhost:3000","discover":{"exclude":["^/x$"]}}');
});
