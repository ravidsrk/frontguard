/** Problems that stop a run before any page is checked. */

import { approveInCiUrl } from '../utils/approve.js';
import { CLI_COMMAND, withoutColors } from '../utils/text.js';

/** The setup is wrong or incomplete. The message says how to fix it, so no stack trace is needed. */
export class SetupError extends Error {
  readonly isSetup = true;

  /** Files that are loaded on demand bring their own copy of this class, so the mark counts and not the copy. */
  static [Symbol.hasInstance](error: unknown): boolean {
    // `this` can be one of the more exact classes below.
    if (this !== SetupError) return Function.prototype[Symbol.hasInstance].call(this, error);
    return typeof error === 'object' && error !== null && 'isSetup' in error;
  }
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

/** The search for pages failed. Only `/` would be checked then, and nobody would hear of the rest. */
export function pagesNotFound(cause: unknown): SetupError {
  if (cause instanceof SetupError) return cause;
  const why = cause instanceof Error ? cause.message : String(cause);
  return new SetupError(`The pages could not be found, so nothing was checked. ${withoutColors(why)}`, { cause });
}

/** Thrown in CI when nobody has pushed the branch with the baselines yet. */
export class MissingBaselinesError extends SetupError {
  constructor(branch: string, remote: string) {
    super(
      'This repository has no baselines yet, so there is nothing to compare with.\n' +
        `Make them in CI, so that they come from the system that checks them. Here is how: ${approveInCiUrl()}\n` +
        'If your computer runs the same system, you can also save them there and push them:\n' +
        `${CLI_COMMAND} update-baselines --confirm-baselines\ngit push ${remote} ${branch}`,
    );
    this.name = 'MissingBaselinesError';
  }
}

/** Baselines saved here and on the remote since the last push. The remote would refuse any more from here. */
export class DivergedBaselinesError extends SetupError {
  constructor(branch: string, remote: string) {
    super(
      `Your baselines have diverged from ${remote}/${branch}: both sides have some that the other one misses.\n` +
        `To go on from the ones on ${remote}, run the line below. It drops the baselines you saved but did not push, so save those again afterwards:\n` +
        `git branch -f ${branch} ${remote}/${branch}`,
    );
    this.name = 'DivergedBaselinesError';
  }
}

/** The remote has baselines that this clone does not have. New ones that do not go on from those could never be shared. */
export class UnfetchedBaselinesError extends SetupError {
  constructor(branch: string, remote: string) {
    super(`${remote}/${branch} has baselines that this clone does not have yet. Get them, and then run the same command again:\n${fetchBaselines(branch, remote)}`);
    this.name = 'UnfetchedBaselinesError';
  }
}

/** The remote did not answer, and there are no baselines here. */
export class UnknownBaselinesError extends SetupError {
  constructor(branch: string, remote: string, problem: string) {
    super(
      `Could not check ${remote}/${branch}, so it is not known whether this project has baselines: ${problem}.\n` +
        `Check your connection and your access to ${remote}. To get the baselines by yourself, which may take longer:\n${fetchBaselines(branch, remote)}`,
    );
    this.name = 'UnknownBaselinesError';
  }
}

/** Gets the baselines of the remote in every kind of clone. `git fetch` alone leaves them out in a clone of one branch. */
const fetchBaselines = (branch: string, remote: string): string => `git fetch ${remote} +refs/heads/${branch}:refs/remotes/${remote}/${branch}`;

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
