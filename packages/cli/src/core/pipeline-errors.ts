/** Problems that stop a run before any page is checked. */

import { approveInCiUrl } from '../utils/approve.js';
import { CLI_COMMAND } from '../utils/text.js';

/** The setup is wrong or incomplete. The message says how to fix it, so no stack trace is needed. */
export class SetupError extends Error {
  /** Lazily loaded commands bring their own copy of this class, where `instanceof` does not work. */
  readonly isSetup = true;
}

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

/** Thrown in CI when nobody has pushed the branch with the baselines yet. */
export class MissingBaselinesError extends SetupError {
  constructor(branch: string) {
    super(
      'This repository has no baselines yet, so there is nothing to compare with.\n' +
        `Make them in CI, so that they come from the system that checks them. Here is how: ${approveInCiUrl()}\n` +
        'If your computer runs the same system, you can also save them there and push them:\n' +
        `${CLI_COMMAND} update-baselines --confirm-baselines\ngit push origin ${branch}`,
    );
    this.name = 'MissingBaselinesError';
  }
}

/** Baselines saved here and on origin since the last push. Origin would refuse any more from here. */
export class DivergedBaselinesError extends SetupError {
  constructor(branch: string) {
    super(
      `Your baselines have diverged from origin/${branch}: both sides have some that the other one misses.\n` +
        'To go on from the ones on origin, run the line below. It drops the baselines you saved but did not push, so save those again afterwards:\n' +
        `git branch -f ${branch} origin/${branch}`,
    );
    this.name = 'DivergedBaselinesError';
  }
}

/** Origin has baselines that this clone does not have. New ones that do not go on from those could never be shared. */
export class UnfetchedBaselinesError extends SetupError {
  constructor(branch: string) {
    super(`origin/${branch} has baselines that this clone does not have yet. Get them, and then run the same command again:\n${fetchBaselines(branch)}`);
    this.name = 'UnfetchedBaselinesError';
  }
}

/** The baselines are on a remote that is not origin. New ones next to them would be a second set. */
export class ElsewhereBaselinesError extends SetupError {
  constructor({ name, isFetched }: { name: string; isFetched: boolean }, branch = 'frontguard-baselines') {
    super(
      `The baselines of this project are on the remote ${name}, and not here. Get them, and then run the same command again:\n` +
        (isFetched ? `git branch ${branch} ${name}/${branch}` : `git fetch ${name} ${branch}:${branch}`),
    );
    this.name = 'ElsewhereBaselinesError';
  }
}

/** Origin did not answer, and there are no baselines here. */
export class UnknownBaselinesError extends SetupError {
  constructor(branch: string, problem: string) {
    super(
      `Could not check origin/${branch}, so it is not known whether this project has baselines: ${problem}.\n` +
        `Check your connection and your access to origin. To get the baselines by yourself, which may take longer:\n${fetchBaselines(branch)}`,
    );
    this.name = 'UnknownBaselinesError';
  }
}

/** Gets the baselines of origin in every kind of clone. `git fetch origin` alone leaves them out in a clone of one branch. */
export const fetchBaselines = (branch = 'frontguard-baselines'): string => `git fetch origin +refs/heads/${branch}:refs/remotes/origin/${branch}`;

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
