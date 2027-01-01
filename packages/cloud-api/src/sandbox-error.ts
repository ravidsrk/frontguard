/** The error of a step that ended with an exit code. The output at its end differs from one time to the next: it has times, ids and paths. */
export const stepError = (step: string, exitCode: number, output: string): Error =>
  new Error(`${step} failed (exit code ${exitCode})${output}`);

/** The step that such an error is about, wherever the message went meanwhile. */
export const failedStep = (message: string): string | undefined => /^([^\n]{1,80}?) failed \(exit code -?\d+\)/.exec(message)?.[1];

/** A sandbox run that failed after its sandbox had started, with the time it used. */
export class SandboxError extends Error {
  constructor(
    message: string,
    readonly durationMs: number,
  ) {
    super(message);
    this.name = 'SandboxError';
  }
}
