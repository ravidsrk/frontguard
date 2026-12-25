/**
 * Asks GitHub, KV and the Cloud API again when they fail for a moment.
 *
 * @module retry
 */

/** The pauses between the tries. After `RETRY_WITHIN_MS` there is no other one: GitHub and Cloudflare do not wait. */
export const RETRY_AFTER_MS = [500, 2_000];
export const RETRY_WITHIN_MS = 8_000;

/** The answer of `work`, which is tried up to three times. Throws what the last try threw. */
export async function retried<T>(work: () => Promise<T>): Promise<T> {
  const since = Date.now();
  for (const pause of RETRY_AFTER_MS) {
    try {
      return await work();
    } catch (err) {
      if (Date.now() - since > RETRY_WITHIN_MS) throw err;
    }
    await new Promise((resolve) => setTimeout(resolve, pause));
  }
  return work();
}
