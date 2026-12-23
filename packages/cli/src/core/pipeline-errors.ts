/** Problems that stop a run before any page is checked. */

/** The setup is wrong or incomplete. The message says how to fix it, so no stack trace is needed. */
export class SetupError extends Error {}

/**
 * Thrown when nothing answers at the configured base URL (ECONNREFUSED,
 * getaddrinfo ENOTFOUND, etc.), so the user gets one message instead of the
 * same connection error for every page and viewport.
 */
export class UnreachableBaseUrlError extends SetupError {
  readonly baseUrl: string;
  constructor(baseUrl: string, cause?: unknown) {
    super(
      `Nothing answers at ${baseUrl}.\n` +
        'Start your app in another terminal, or pass --url with an address that works.',
      cause === undefined ? undefined : { cause },
    );
    this.name = 'UnreachableBaseUrlError';
    this.baseUrl = baseUrl;
  }
}

/**
 * The command that installs browsers for this CLI. Plain `npx playwright` can
 * run another Playwright version, whose browsers the CLI does not find.
 */
export function browserInstallCommand(browsers: readonly string[]): string {
  return `npx -p @frontguard/cli playwright install ${browsers.join(' ')}`;
}

/** Thrown when the browsers this version of the CLI needs are not on the machine. */
export class MissingBrowserError extends SetupError {
  constructor(browsers: readonly string[], cause?: unknown) {
    super(
      `Frontguard needs its own copy of ${browsers.join(' and ')}. Install it with:\n${browserInstallCommand(browsers)}`,
      { cause },
    );
    this.name = 'MissingBrowserError';
  }
}

/** True when the system stopped a browser to free memory. That is exit code 137, but a port or a page can have a 137 too. */
export function isOutOfMemoryError(err: unknown): boolean {
  return /exit(?:ed with)?[ _]?(?:code|status)\W{0,3}137\b|\bOOM\b|out[ _]of[ _]memory/i.test(
    err instanceof Error ? err.message : String(err),
  );
}

/** True when Playwright could not start a browser because it was never downloaded. */
export function isMissingBrowserError(err: unknown): boolean {
  return /Executable doesn't exist/i.test(err instanceof Error ? err.message : String(err));
}

/**
 * Returns true if `message` looks like a transport-layer failure that means
 * "we never reached the host" — connection refused, DNS lookup failure,
 * unreachable network, or a Playwright net::ERR_CONNECTION_* error. These
 * are exactly the failures where falling back to `/` would just re-fail
 * identically on every viewport.
 */
export function isUnreachableHostError(message: string): boolean {
  if (!message) return false;
  return (
    /ECONNREFUSED/i.test(message) ||
    /ENOTFOUND/i.test(message) ||
    /ECONNRESET/i.test(message) ||
    /EHOSTUNREACH/i.test(message) ||
    /ENETUNREACH/i.test(message) ||
    /net::ERR_CONNECTION_REFUSED/i.test(message) ||
    /net::ERR_CONNECTION_RESET/i.test(message) ||
    /net::ERR_NAME_NOT_RESOLVED/i.test(message)
  );
}

/**
 * True when no page on the host can load. A dropped connection does not prove
 * that: one page that crashes its server can cause it while the others work.
 */
export function isDeadHostError(message: string): boolean {
  return isUnreachableHostError(message) && !/CONN(ECTION_)?RESET/i.test(message);
}
