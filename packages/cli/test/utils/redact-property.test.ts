import { describe, expect, it } from 'vitest';
import { containsSecret, redact, withoutSecretParams } from '../../src/utils/redact.js';
import { chance } from '../fixtures/chance.js';

/** A text in pieces. `secret` is what must go, everything else has to stay letter by letter. */
type Piece = string | { secret: string };
type Random = ReturnType<typeof chance>;

const text = (pieces: Piece[]): string => pieces.map((piece) => (typeof piece === 'string' ? piece : piece.secret)).join('');
const expected = (pieces: Piece[]): string => pieces.map((piece) => (typeof piece === 'string' ? piece : '[REDACTED]')).join('');

function word({ one }: Random, letters: string, length: number): string {
  return Array.from({ length }, () => one([...letters])).join('');
}

function email({ one }: Random): string {
  return `${one(['hi', 'me.you', 'a+b', 'info'])}@${one(['acme.com', 'shop.example', 'b.dev', 'localhost'])}`;
}

function address(random: Random, hasToken: boolean): Piece[] {
  const { is, one } = random;
  const password = `p${word(random, 'aZ09.~%+=!$*-@,;|&:', 1 + Math.floor(random.one([1, 3, 6])))}w`;
  const login = one([password.replace(/[.%]/g, '-'), 'pw', 'token']);
  return [
    one(['https://', 'http://', 'ws://', 'postgres://']),
    ...(is(0.3) ? [{ secret: is(0.8) ? `${one(['me', 'x-y', '', 'me@corp.com'])}:${login}` : 'ab12cd34' }, '@'] : []),
    one(['acme.com', 'www.acme.co.uk', 'localhost', 'bücher.example']) + one(['', '', ':8080', ':80']),
    one(['', '', '/', '/a/b.png', '/@me', '?a=1', '/?q=x@y', '#top', '?to=hi@acme.com']),
    ...(hasToken && is(0.15) ? ['/?token=', { secret: word(random, 'abc123', 12) }] : []),
  ];
}

const HEX = '0123456789abcdef';
const LETTERS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
/** Tokens as services make them. Each has the parts that its service writes, and random letters. */
function token(random: Random): string {
  const some = (length: number, letters = LETTERS): string => `9${word(random, letters, length - 2)}k`;
  return random.one<() => string>([
    () => `${random.one(['1', '12', '40321'])}|${some(40)}`, // Laravel Sanctum
    () => `${some(15, '0123456789').slice(0, 15).replace('k', '1')}|${some(27, `${LETTERS}_-`)}`, // a Facebook app
    () => `eyJhbGciOi${some(12)}.eyJzdWIiOi${some(20)}.${some(43, `${LETTERS}_-`)}`,
    () => `AKIA${word(random, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567', 16)}`,
    () => some(40, `${LETTERS}/+`), // an AWS secret
    () => `ghp_${some(36)}`,
    () => `xoxb-${some(12, '0123456789').replace('k', '0')}-${some(24)}`,
    () => `${some(42, `${LETTERS}+/`)}=`,
    () => `${some(41, `${LETTERS}-_`)}==`,
    () => [8, 4, 4, 4, 12].map((length) => word(random, HEX, length)).join('-'),
    () => `ab{${some(3)}}d`,
    () => `x}${some(20)}`,
  ])();
}

const price = ({ one }: Random): string => one(['49', '49.99', '€5', '1,200']);

/** One of the ways to write some values in a line without a space between them. */
function document(random: Random): Piece[] {
  const { is, one } = random;
  // A comma can be part of a parameter, so a token is only sure to end at other signs.
  const hasToken = is(0.5);
  const value = (): Piece[] => one([() => address(random, hasToken), () => [email(random)], () => [price(random)], () => ['Hi: you']])();
  const values = Array.from({ length: 2 + one([0, 1, 2, 3, 4]) }, value);
  const names = ['url', 'price', 'email', 'sameAs', 'name'];
  const between = (before: string, middle: string, after: string): Piece[] => [
    before, ...values.flatMap((pieces, i) => (i ? [middle, ...pieces] : pieces)), after,
  ];
  return one<() => Piece[]>([
    () => ['{', ...values.flatMap((pieces, i) => [`${i ? ',' : ''}"${one(names)}":"`, ...pieces, '"']), '}'],
    () => ["{", ...values.flatMap((pieces, i) => [`${i ? ',' : ''}${one(names)}:'`, ...pieces, "'"]), '}'],
    () => between('["', '","', '"]'),
    () => between('[\\"', '\\",\\"', '\\"]'),
    () => between('{&quot;a&quot;:&quot;', '&quot;,&quot;b&quot;:&quot;', '&quot;}'),
    () => between('| ', ' | ', ' |'),
    () => between('|', '|', '|'),
    ...(hasToken ? [] : [() => between('', ',', ''), () => between('', ';', '')]),
    () => between('- `', '`,`', '`'),
    () => between('[a](', ')[b](', ')'),
    () => between('<', '><', '>'),
    () => between('<p>', '</p><p>', '</p>'),
    () => between('<a href="', '">x</a><a href="', '">x</a>'),
    () => between('- link:\n  - /url: ', '\n  - /url: ', '\n'),
  ])();
}

const [from = 1, to = 4000] = (process.env.FRONTGUARD_MODEL_SEEDS ?? '').split('-').filter(Boolean).map(Number);

/** An address with a token, in a place where something else follows at once. */
function besideToken(random: Random): Piece[] {
  const { one, is } = random;
  const name = one(['token', 'access_token', 'password', 'api_key', 'client_secret']);
  const at = (more = '&'): Piece[] => [
    `https://app.example${one(['/', '/a/b'])}${one(['?', `?a=1${more}`, '#'])}${name}=`, { secret: token(random) }, ...(is(0.3) ? [`${more}page=2`] : []),
  ];
  const next = one(['b', 'Next cell', '49.99', 'main-content-of-the-page', 'https://acme.com/', '5d41402abc4b2a76b9719d911017c592', '| x']);
  return one<() => Piece[]>([
    () => ['{"url":"', ...at(), `","next":"${next}"}`],
    () => ['{\\"url\\":\\"', ...at(), `\\",\\"next\\":\\"${next}\\"}`],
    () => ['url: ', ...at(), `\nnext: ${next}`],
    () => ["url: '", ...at(), `'\nnext: ${next}`],
    () => ['| ', ...at(), ` | ${next} |`],
    () => ['|', ...at(), `|${next}|`],
    () => ['- link "x":\n  - /url: ', ...at(), `\n- text: ${next}`],
    () => ['<a href="', ...at('&amp;'), `">${next}</a>`],
    () => ["<a href='", ...at('&amp;'), `'>${next}</a>`],
    () => ['[x](', ...at(), `) ${next}`],
    () => ['{{url: ', ...at(), `}} ${next}`],
  ])();
}

describe('redacting a text that has addresses', () => {
  it('takes all of a token, and nothing after it', () => {
    for (let seed = from; seed <= to; seed++) {
      const pieces = besideToken(chance(seed));
      const before = text(pieces);
      expect(redact(before), `seed ${seed}: ${before}`).toBe(expected(pieces));
      expect(redact(redact(before)), `seed ${seed} twice`).toBe(redact(before));
    }
  });

  it('leaves what follows a value that is no secret', () => {
    for (const same of ['|https://x.example/?token=[REDACTED]|b|', '|/?page=12|q9ZkT4abcdefghijkl0123456789abcd|', '{a:/?page=2}q9ZkT4abcdefghijkl0123', '{/?a=%2Fb{c}}']) expect(redact(same)).toBe(same);
  });

  it('changes only what is secret', () => {
    let secrets = 0;
    for (let seed = from; seed <= to; seed++) {
      const pieces = document(chance(seed));
      const isSecret = pieces.some((piece) => typeof piece !== 'string');
      if (isSecret) secrets++;
      const before = text(pieces);
      const after = redact(before);
      expect(after, `seed ${seed}: ${before}`).toBe(expected(pieces));
      expect(redact(after), `seed ${seed} twice`).toBe(after);
      expect(containsSecret(before) || !isSecret || /token=/.test(before), `seed ${seed}: ${before}`).toBe(true);
    }
    expect(secrets).toBeGreaterThan((to - from) / 10);
  });

  it('keeps two texts apart that differ outside of a secret', () => {
    for (let seed = from; seed <= to; seed++) {
      const random = chance(seed);
      const pieces = document(random);
      const places = pieces.flatMap((piece, i) => (typeof piece === 'string' && /[a-z0-9]/i.test(piece) && !/:\/\/|token/.test(piece) ? [i] : []));
      const at = random.one(places);
      const other = pieces.map((piece, i) => (i === at ? (piece as string).replace(/[a-z0-9](?=[^a-z0-9]*$)/i, (c) => (c === '7' ? '8' : '7')) : piece));
      expect(redact(text(other)), `seed ${seed}: ${text(pieces)}`).not.toBe(redact(text(pieces)));
    }
  });
});

describe('a token with other signs around it', () => {
  it('is in no name of a page and in no text, and an address without one keeps its name', () => {
    for (let seed = from; seed <= to; seed++) {
      const random = chance(seed);
      const secret = `9${word(random, LETTERS, 30)}k`;
      const wrapped = random.one([`12|${secret}`, `{${secret}}`, `40321|${secret}=`, `%7B${secret}%7D`, `12%7C${secret}`]);
      const name = random.one(['key', 'code', 'auth', 'pass', 'session', 'token', 'api_key']);
      const address = `/f?a=1&${name}=${wrapped}`;
      expect(withoutSecretParams(address), `seed ${seed}`).toBe('/f?a=1');
      expect(redact(`${address} next`), `seed ${seed}`).toBe(`/f?a=1&${name}=[REDACTED] next`);
      const plain = `/f?${random.one(['key', 'code', 'auth'])}=${random.one(['{name}', '12|blue', '12|main-content-of-the-page', '{main-content-of-the-page}', '404', 'a|b', '{1}'])}`;
      expect(withoutSecretParams(plain)).toBe(plain);
      expect(redact(plain)).toBe(plain);
    }
  });
});
