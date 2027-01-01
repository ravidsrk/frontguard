/** `JSON.parse`, also for a file that an editor on Windows saved with a byte order mark. */
export const parseJson = (text: string): unknown => JSON.parse(text.replace(/^\uFEFF/, ''));

/** `plural(1, 'route')` is "1 route" and `plural(2, 'route')` is "2 routes". */
export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** `value` is on a 0–100 scale. A tiny non-zero change must not read as "0.00%". */
export function formatPercent(value: number): string {
  if (value > 0 && value < 0.01) return 'less than 0.01%';
  return `${value.toFixed(2)}%`;
}

/** Playwright dims a part of its messages with the color codes of a terminal. */
export function withoutColors(message: string): string {
  return message.replace(/\u001b\[[0-9;]*m/g, '');
}

const PLAYWRIGHT_LOG = /\s*(?:Browser logs|Call log):\s*/;

/**
 * What went wrong, for people. Playwright adds a call log on new lines, and
 * its first entry says what it was waiting for.
 */
export function errorText(message: string): string {
  // "Render error:" is how the renderer marks its own errors.
  const plain = withoutColors(message).replace(/^Render error:\s*/, '').trim();
  const [error] = plain.split(PLAYWRIGHT_LOG);
  const [, log = ''] = plain.split(/\s*Call log:\s*/);
  // What a browser printed while it started is of no use either.
  const waitingFor = plain.includes('Browser logs:') ? '' : log.split('\n')[0].replace(/^[-\s]+/, '').trim();
  return waitingFor ? `${error.replace(/\.$/, '')} (${waitingFor})` : error;
}

/** A printed message without the logs of Playwright. Every line that people see goes through here. */
export function withoutLogs(message: string): string {
  return PLAYWRIGHT_LOG.test(message) ? errorText(message) : message;
}

export function oneLineError(message: string): string {
  return errorText(message).replace(/\s*\n\s*/g, ' ');
}

/** Formats a performance metric with its unit (ms as seconds). */
export function formatPerfValue(value: number, unit: string): string {
  if (unit === 'ms') return `${(value / 1000).toFixed(2)}s`;
  if (unit === 'KB') return `${value.toFixed(0)}KB`;
  if (unit === 'reqs') return `${Math.round(value)} reqs`;
  if (unit === '') return value.toFixed(3);
  return `${value}${unit}`;
}

/** Formats a relative change as a signed percentage (0.33 is "+33%"). */
export function formatDeltaPct(change: number | null): string {
  if (change === null) return 'from 0';
  const pct = Math.round(change * 100);
  return `${pct >= 0 ? '+' : ''}${pct}%`;
}

/** How to call this CLI. Works whether or not it is installed in the project. */
/** A name for running text without tags. Arabic and Hebrew letters would turn the signs and numbers beside it around, so invisible marks go round it. */
export const isolate = (name: string): string => (/[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u.test(name) ? `\u2068${name}\u2069` : name);

const WIDE = /[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\ua960-\ua97f\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]|\p{Emoji_Presentation}|\ufe0f/u;

/** The signs of a text as a person counts them, each with the columns that a terminal gives it: two for Japanese, Chinese, Korean and emoji. */
export const signsOf = (text: string): { sign: string; width: number }[] =>
  [...new Intl.Segmenter().segment(text)].map(({ segment }) => ({ sign: segment, width: WIDE.test(segment) ? 2 : /^[\p{M}\p{Cf}]+$/u.test(segment) ? 0 : 1 }));

/** How many columns of a terminal a text takes. */
export const displayWidth = (text: string): number => signsOf(text).reduce((sum, { width }) => sum + width, 0);

export const CLI_COMMAND = 'npx -p @frontguard/cli frontguard';

/** The name that differs from `word` in at most two letters, if there is one. */
export function closestName(word: string, names: readonly string[]): string | undefined {
  const distance = (a: string, b: string): number => {
    let row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const next = [i];
      for (let j = 1; j <= b.length; j++) {
        next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      row = next;
    }
    return row[b.length]!;
  };
  const scored = names
    .map((name) => ({ name, score: distance(word.toLowerCase(), name.toLowerCase()) }))
    .sort((a, b) => a.score - b.score);
  return scored[0] && scored[0].score <= 2 ? scored[0].name : undefined;
}

/** The part of a fix pattern's id that people see and type. */
export const shortId = (id: string): string => id.slice(0, 8);

/** The one of `names` that somebody probably meant with `typed`: one that begins with it, or else the one with the fewest typing mistakes. */
export function closest(typed: string, names: readonly string[]): string | undefined {
  const begun = typed.length > 1 && names.find((name) => name.startsWith(typed));
  if (begun) return begun;
  const best = names.map((name) => ({ name, mistakes: mistakesIn(typed, name) })).sort((a, b) => a.mistakes - b.mistakes)[0];
  return best && best.mistakes <= Math.max(1, Math.floor(typed.length / 3)) ? best.name : undefined;
}

/** How many letters are missing, extra, wrong or in the wrong order. */
function mistakesIn(a: string, b: string): number {
  const rows = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      rows[i]![j] = Math.min(rows[i - 1]![j]! + 1, rows[i]![j - 1]! + 1, rows[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) rows[i]![j] = Math.min(rows[i]![j]!, rows[i - 2]![j - 2]! + 1);
    }
  }
  return rows[a.length]![b.length]!;
}

/** Why a request failed. The message of `fetch` never says it, and that of a host with two addresses is in a list. */
export function causeOf(err: unknown): string {
  const cause = err instanceof Error ? (err.cause as { message?: string; code?: string; errors?: Error[] } | undefined) : undefined;
  return cause?.message || cause?.errors?.[0]?.message || cause?.code || '';
}

/** A line across, not wider than the terminal. */
export const rule = (columns = process.stdout.columns || 60): string => '─'.repeat(Math.min(60, columns));
