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
