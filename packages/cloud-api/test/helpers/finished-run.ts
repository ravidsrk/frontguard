import { vi } from 'vitest';
import { getMemoryStore } from '../../src/db/factory.js';
import { NO_COMPARISON_ERROR } from '../../src/processor.js';

/** Waits until the background work of a submitted run ended, and makes it a first run with a screenshot to approve. */
export async function finishWithScreenshot(runId: string): Promise<void> {
  const store = getMemoryStore();
  await vi.waitFor(async () => {
    if ((await store.getRun(runId))?.status !== 'failed') throw new Error('still running');
  });
  await store.updateRun(runId, { error: NO_COMPARISON_ERROR });
  await store.addScreenshot({
    id: `${runId}-current`,
    runId,
    route: '/',
    viewport: 1440,
    browser: 'chromium',
    type: 'current',
    r2Key: `k/${runId}/current.png`,
    createdAt: '2026-01-01T00:00:00Z',
  });
}
