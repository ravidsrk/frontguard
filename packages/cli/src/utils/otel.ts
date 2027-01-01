/**
 * Traces of one CLI run. Nothing is recorded unless `OTEL_EXPORTER_OTLP_ENDPOINT` is set, so what
 * records and sends them (`trace-export.ts`) is a file of its own that is loaded only then.
 *
 * @module utils/otel
 */

import { loadSibling } from '../cli/load-sibling.js';
import type * as TraceExport from './trace-export.js';

/** Ends a span. A second call is ignored. */
export interface CliSpan {
  end(status: 'ok' | 'error', attributes?: Record<string, number>): void;
}

/** One CLI run's traces. `flush` never throws. */
export interface CliTrace {
  start(name: string): CliSpan;
  flush(): Promise<void>;
}

export const NOOP_SPAN: CliSpan = { end() {} };

export const NOOP_TRACE: CliTrace = {
  start() {
    return NOOP_SPAN;
  },
  async flush() {},
};

/** Flushes after `run` returns or throws. */
export async function withCliTrace<T>(
  run: (trace: CliTrace) => Promise<T>,
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<T> {
  const trace = env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim()
    ? (await loadSibling<typeof TraceExport>('trace-export', 'utils/trace-export')).createCliTrace(env, fetchImpl)
    : NOOP_TRACE;
  try {
    return await run(trace);
  } finally {
    await trace.flush();
  }
}
