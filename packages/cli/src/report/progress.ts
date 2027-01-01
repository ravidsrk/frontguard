import type { PipelineStage } from '../core/types.js';

export const STAGE_LABELS: Record<PipelineStage, string> = {
  init: 'Loading config',
  discover: 'Discovering routes',
  filter: 'Filtering',
  render: 'Rendering',
  compare: 'Comparing',
  analyze: 'Analyzing',
  fix: 'Generating fixes',
  report: 'Reporting',
};

/** How long a stage may take before a log without a moving line says how far it is. */
const QUIET_MS = 60_000;

/** Some CI services end a job that prints nothing for ten minutes. Not to standard output, which can be JSON. */
export class QuietProgress {
  private last = Date.now();

  start(): void {
    this.last = Date.now();
  }

  show(label: string, current: number, total: number): void {
    if (Date.now() - this.last < QUIET_MS || current === total) return;
    this.last = Date.now();
    console.error(`  ${label}: ${current} of ${total}`);
  }
}
