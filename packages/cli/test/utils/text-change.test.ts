import { expect, it } from 'vitest';
import { textChange } from '../../src/utils/text-change.js';

const nav = '- navigation "Main": - link "Products": - /url: /a - link "Pricing": - /url: /b - link "Docs": - /url: /c';

it('begins at the first difference, with a few words before it', () => {
  expect(textChange(`${nav}\n- paragraph: Old text`, `${nav}\n- paragraph: New text`)).toBe(
    'was .../url: /c - paragraph: Old text now .../url: /c - paragraph: New text',
  );
});

it.each([
  ['# Hello', '# Bye', 'was # Hello now # Bye'],
  ['', 'x', 'was nothing now x'],
  [' \n', 'x', 'was nothing now x'],
  ['x', '', 'was x now nothing'],
  ['a\n\nb', 'a\nb', 'only spaces or line breaks changed'],
])('%j to %j', (before, after, said) => expect(textChange(before, after)).toBe(said));

it('is short and never says the same twice', () => {
  for (let i = 0; i < 300; i++) {
    const words = Array.from({ length: 60 }, (_, n) => `w${(n * 7 + i) % 13}`);
    const changed = words.with(i % 60, 'other');
    const said = textChange(words.join(' '), changed.join(' '));
    const [was, now] = said.slice(4).split(' now ');
    expect(was).not.toBe(now);
    expect(now).toContain('other');
    expect(said.length).toBeLessThan(180);
  }
});
