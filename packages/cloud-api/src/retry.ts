/**
 * Second tries for calls to the image storage and the sandbox.
 *
 * @module retry
 */

/** Pauses before the second and the third try. */
const PAUSES_MS = [200, 1000];

/** Does something up to three times. Only for work that may be done twice. Fails with the last error. */
export async function withRetry<T>(work: () => Promise<T>): Promise<T> {
  for (const pause of PAUSES_MS) {
    try {
      return await work();
    } catch {
      await new Promise((resolve) => setTimeout(resolve, pause));
    }
  }
  return work();
}
