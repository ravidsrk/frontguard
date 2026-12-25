/**
 * Work on many things, a few at a time.
 *
 * @module batches
 */

/** Does `work` for each item, at most `atOnce` at the same time. */
export async function inBatches<T>(items: readonly T[], atOnce: number, work: (item: T) => Promise<unknown>): Promise<void> {
  for (let i = 0; i < items.length; i += atOnce) await Promise.all(items.slice(i, i + atOnce).map(work));
}
