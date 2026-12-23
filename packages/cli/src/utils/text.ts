/** `plural(1, 'route')` is "1 route" and `plural(2, 'route')` is "2 routes". */
export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** Playwright adds a call log on new lines. Its first entry says what it was waiting for. */
export function oneLineError(message: string): string {
  // The call log is dimmed with ANSI codes.
  const plain = message.replace(/\u001b\[[0-9;]*m/g, '').trim();
  const [error, log = ''] = plain.split(/\s*Call log:\s*/);
  const waitingFor = log.split('\n')[0].replace(/^[-\s]+/, '').trim();
  const line = error.replace(/\s*\n\s*/g, ' ');
  return waitingFor ? `${line.replace(/\.$/, '')} (${waitingFor})` : line;
}

/** How to call this CLI. Works whether or not it is installed in the project. */
export const CLI_COMMAND = 'npx -p @frontguard/cli frontguard';
