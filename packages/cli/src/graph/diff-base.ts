import { readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';

/**
 * Optional pin for smartFilter's git diff.
 *
 * `FRONTGUARD_DIFF_BASE` replaces the base branch when it is set. A value that
 * starts with `-` or contains whitespace is ignored so it cannot become a
 * git flag. Unset compares with the pull request's target or the default branch.
 */
export function pinnedDiffBase(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = env.FRONTGUARD_DIFF_BASE;
  if (typeof raw !== 'string') return null;
  const base = raw.trim();
  if (base.length === 0 || base.startsWith('-') || /\s/.test(base)) return null;
  return base;
}

/**
 * In a GitHub push run, the commit the branch was on before the push. A push can
 * bring several commits, and comparing with the last one alone would miss the rest.
 */
export function pushedFromCommit(proj: string, env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.GITHUB_EVENT_NAME !== 'push' || !env.GITHUB_EVENT_PATH || !env.GITHUB_WORKSPACE) return null;
  // The event is about the repository in the workspace. This may be another one.
  if (!(resolve(proj) + sep).startsWith(resolve(env.GITHUB_WORKSPACE) + sep)) return null;
  try {
    const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')) as { before?: unknown };
    // A new branch has no commit before it. GitHub then sends zeros.
    return typeof event.before === 'string' && /^(?!0+$)[0-9a-f]{40,64}$/.test(event.before)
      ? event.before
      : null;
  } catch {
    return null;
  }
}
