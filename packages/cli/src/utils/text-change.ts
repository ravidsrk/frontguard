const LENGTH = 77;

/** Two texts in one line, from a few words before the first difference: "was … now …". */
export function textChange(before: string, after: string): string {
  const [was, now] = [before, after].map((text) => text.replace(/\s+/g, ' ').trim());
  if (was === now) return 'only spaces or line breaks changed';
  let same = 0;
  while (same < was.length && was[same] === now[same]) same++;
  const start = same > LENGTH / 2 ? was.lastIndexOf(' ', same - 20) + 1 : 0;
  const clip = (text: string): string =>
    text ? `${start ? '...' : ''}${text.slice(start, start + LENGTH)}${text.length > start + LENGTH ? '...' : ''}` : 'nothing';
  return `was ${clip(was)} now ${clip(now)}`;
}
