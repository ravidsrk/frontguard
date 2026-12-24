/**
 * Ctrl+C, or a job that is cancelled, while pages are being captured.
 *
 * The browsers get the signal too and close, so every page that is left would look broken. The process ends
 * at once instead: no report, no comment and no alert is made from half a run.
 *
 * @module cli/stop
 */

import { logger } from '../utils/logger.js';

const EXIT_CODES = { SIGINT: 130, SIGTERM: 143 } as const;

/** Runs `work`. A signal in the meantime prints `message` and ends the process with the usual exit code. */
export async function stoppable<T>(message: string, work: () => Promise<T>): Promise<T> {
  let stopping = false;
  const stop = (signal: NodeJS.Signals): void => {
    if (stopping) return;
    stopping = true;
    logger.newline();
    logger.warn(message);
    // The others who listen, such as a save that has a folder to remove, get to do so first.
    setImmediate(() => process.exit(EXIT_CODES[signal as keyof typeof EXIT_CODES]));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    return await work();
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}
