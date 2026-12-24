/**
 * Consumer of the optional `RUN_QUEUE`: submitted runs and due monitors.
 *
 * @module queue
 */

import type { AlertEnv } from './alerts/index.js';
import type { Bindings, RunQueueMessage } from './db/factory.js';
import type { OtelEnv } from './otel/index.js';
import type { ProcessorEnv } from './processor.js';
import { executeRun } from './run-pipeline.js';
import { runQueuedMonitor } from './scheduler.js';

/** The part of a Cloudflare queue batch that the consumer uses. */
export interface RunQueueBatch {
  messages: ReadonlyArray<{ body: RunQueueMessage; ack(): void; retry(): void }>;
}

/** Problems of a run or check are saved with it. Only failing to reach the database leads to another try. */
export async function consumeRunQueue(
  batch: RunQueueBatch,
  env: Bindings & AlertEnv & OtelEnv & ProcessorEnv,
): Promise<void> {
  for (const message of batch.messages) {
    const { body } = message;
    try {
      if ('runId' in body) await executeRun(env, body.runId);
      else await runQueuedMonitor(env, body);
      message.ack();
    } catch (err) {
      console.error('[queue] message could not be processed', body, err);
      message.retry();
    }
  }
}
