const LENGTH = 77;

/** Two texts in one line, from a few words before the first difference: "was … now …". */
export function textChange(before: string, after: string): string {
  // By character, so that no emoji is cut in half.
  const [was, now] = [before, after].map((text) => [...text.replace(/\s+/g, ' ').trim()]);
  if (was.join('') === now.join('')) return 'only spaces or line breaks changed';
  let same = 0;
  while (same < was.length && was[same] === now[same]) same++;
  // Text can have no spaces for a long time, such as Japanese or an address.
  const start = same > LENGTH / 2 ? Math.max(was.lastIndexOf(' ', same - 20) + 1, same - 40) : 0;
  const clip = (text: string[]): string =>
    text.length ? `${start ? '...' : ''}${text.slice(start, start + LENGTH).join('')}${text.length > start + LENGTH ? '...' : ''}` : 'nothing';
  return `was ${clip(was)} now ${clip(now)}`;
}
