import { describe, expect, it } from 'vitest';
import { containsSecret, redact } from '../../src/utils/redact.js';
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

describe('redacting a text that has addresses', () => {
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
