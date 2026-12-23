/** `plural(1, 'route')` is "1 route" and `plural(2, 'route')` is "2 routes". */
export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * What went wrong, for people. Playwright adds a call log on new lines, and
 * its first entry says what it was waiting for.
 */
export function errorText(message: string): string {
  // The call log is dimmed with ANSI codes. "Render error:" is how the renderer marks its own errors.
  const plain = message.replace(/\u001b\[[0-9;]*m/g, '').replace(/^Render error:\s*/, '').trim();
  const [error, log = ''] = plain.split(/\s*Call log:\s*/);
  const waitingFor = log.split('\n')[0].replace(/^[-\s]+/, '').trim();
  return waitingFor ? `${error.replace(/\.$/, '')} (${waitingFor})` : error;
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
export function formatDeltaPct(change: number): string {
  const pct = Math.round(change * 100);
  return `${pct >= 0 ? '+' : ''}${pct}%`;
}

/** How to call this CLI. Works whether or not it is installed in the project. */
export const CLI_COMMAND = 'npx -p @frontguard/cli frontguard';
