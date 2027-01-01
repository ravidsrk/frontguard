/**
 * Where a change becomes the new baseline.
 *
 * Every operating system draws text a little differently, so baselines have to
 * come from the system that later compares with them. For most teams that is
 * CI, and not the machine of whoever approves the change.
 *
 * @module utils/approve
 */

import type { FrontguardConfig, RunResult } from '../core/types.js';

export const APPROVE_ON_GITHUB = 'https://frontguard.dev/docs/guides/github-actions#approve-from-github';
const IN_ANY_CI = 'https://frontguard.dev/docs/ci-cd/index#approve-a-change';
const LIVE_SITE = 'https://frontguard.dev/docs/guides/production-monitoring';

/** True on a CI runner. Some people set CI to "false" on their own machine. */
export function isCi(): boolean {
  return !['', '0', 'false', 'no', 'off'].includes(process.env.CI?.trim().toLowerCase() ?? '');
}

/** True for `frontguard monitor`. */
export function isMonitoring(config: Pick<FrontguardConfig, 'plugins'>): boolean {
  return config.plugins?.some((plugin) => plugin.name === 'frontguard-monitor') ?? false;
}

/** The page that says how to make baselines in CI. `monitor` checks a live site, which has its own way. */
export function approveInCiUrl(result?: Pick<RunResult, 'config'>): string {
  const onGitHub = process.env.GITHUB_ACTIONS === 'true';
  if (result && isMonitoring(result.config)) return `${LIVE_SITE}#${onGitHub ? 'save-them-on-github' : 'save-the-first-pictures'}`;
  return onGitHub ? APPROVE_ON_GITHUB : IN_ANY_CI;
}

/** True when baselines from this machine may not match what CI draws. */
export function differsFromCi(): boolean {
  return process.platform !== 'linux' && !isCi();
}

/** Said next to the command that pushes baselines, when they may not match what CI draws. */
export const MAKE_THEM_IN_CI = 'CI usually runs Linux, where text looks a little different. To make the baselines there instead';

type Setup = Pick<RunResult, 'fingerprintCheck'>;

/** True when the baselines were made on another operating system than this one. */
export function fromAnotherSystem(result: Setup): boolean {
  return result.fingerprintCheck?.fields.includes('os') ?? false;
}

/** What is different about the baselines, and what that does to pages nobody changed. */
export function setupNote(result: Setup): [what: string, effect: string] | undefined {
  if (fromAnotherSystem(result)) {
    return ['The baselines were made on another operating system.', 'Text looks different there, so pages can fail without a real change.'];
  }
  if (result.fingerprintCheck?.fields.includes('browser.version')) {
    return ['The baselines were made with another version of the browser.', 'Small differences can come from that, not from your code.'];
  }
  return undefined;
}
