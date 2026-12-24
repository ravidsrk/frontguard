import { describe, expect, it } from 'vitest';
import { parts, strays } from '../sync-tokens.mjs';

describe('design tokens', () => {
  it('finds a color or spacing that is written by hand', () => {
    expect(strays('.a { color: #fff; }\n.b { padding: 12px 0; }')).toEqual(['#fff (line 1)', 'padding: 12px 0 (line 2)']);
    expect(strays('.a { background: rgb(0 0 0); margin-top: -8px; }')).toHaveLength(2);
  });

  it('allows tokens, hairlines, ids in selectors and comments', () => {
    expect(strays('#fade { color: var(--ink); padding: var(--s2) 1px; } /* was #fff, padding: 12px */')).toEqual([]);
  });

  it('keeps what is around the copied block, and stops when there is none', () => {
    const start = '/* tokens: copied from branding/tokens.css by scripts/sync-tokens.mjs. Do not edit here. */';
    expect(parts(`a${start}x/* end of tokens */b`, 'file.css')).toEqual(['a', 'b']);
    expect(() => parts('a {}', 'file.css')).toThrow('file.css has no token markers');
  });
});
