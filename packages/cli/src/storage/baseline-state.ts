/**
 * Where the baselines are: here, on origin, or on both, and which of the two has more. Every command asks here before it reads
 * or writes them, so they all agree. A second branch with the same name could never be shared.
 *
 * @module storage/baseline-state
 */

import { execFileSync } from 'node:child_process';
import { GIT_TIMEOUT, gitEnv } from '../utils/git.js';
import { gitIn } from './saved-from.js';

export const BASELINE_BRANCH = 'frontguard-baselines';

export type BaselineState =
  /** Nowhere, as far as origin or the last fetch says. */
  | 'none'
  | 'only-origin'
  /** Only on a remote with another name, such as the project that this is a fork of. */
  | 'elsewhere'
  | 'same'
  /** Origin misses some of the ones here, or all of them. */
  | 'ahead'
  | 'behind'
  /** Both sides have some that the other one misses. */
  | 'diverged'
  /** A prune took old ones out of the history here, and nobody has saved on origin since. Nothing is lost by a push of it. */
  | 'pruned'
  /** Origin has some that this clone does not have, next to the ones here. */
  | 'unfetched'
  /** None here, and origin did not say whether it has some. */
  | 'unknown';

export interface BaselineBranch {
  state: BaselineState;
  /** The last commit here. */
  local?: string;
  /** The last commit on origin, as far as it is known. */
  remote?: string;
  /** Whether this clone has that commit. A clone of one branch does not, until somebody fetches it. */
  isFetched: boolean;
  hasOrigin: boolean;
  /** The remote that has them, in the state `elsewhere`, and whether its last commit is here. */
  elsewhere?: { name: string; isFetched: boolean };
  /** Why origin could not be asked. Then `remote` is what the last fetch or clone brought. */
  problem?: string;
}

/** What went wrong, in a few words. */
function problemOf(command: string, err: unknown): string {
  const { code, stderr, message } = err as { code?: string; stderr?: string; message: string };
  if (code === 'ETIMEDOUT') return `${command} took longer than ${GIT_TIMEOUT / 1000} seconds and was stopped`;
  const said = (stderr ?? '').split('\n').find((line) => /^(?:fatal|error|ERROR|remote):/.test(line));
  return said ?? `${command} failed: ${message.split('\n')[0]}`;
}

const pruneSetting = (branch: string): string => `branch.${branch}.frontguardPruned`;

/**
 * Says where the baselines are. `ask`: `always` gets what origin has now, `if-needed` asks origin only when this clone cannot
 * tell and fetches nothing, and `never` stays offline.
 */
export function baselineBranch(repoDir: string, { branch = BASELINE_BRANCH, ask = 'always' }: { branch?: string; ask?: 'always' | 'if-needed' | 'never' } = {}): BaselineBranch {
  const git = gitIn(repoDir);
  const commit = (ref: string): string | undefined => git('rev-parse', '--verify', '--quiet', `${ref}^{commit}`) || undefined;
  const ref = `refs/heads/${branch}`;
  const tracking = `refs/remotes/origin/${branch}`;
  const local = commit(ref);
  const hasOrigin = git('remote', 'get-url', 'origin') !== undefined;
  // Without an origin, an old copy of its branch only counts when there is nothing else.
  let remote = hasOrigin || !local ? commit(tracking) : undefined;
  let problem: string | undefined;

  // With such a setting, a fetch or a push would have left a copy here.
  const isTracked = (): boolean => (git('config', '--get-all', 'remote.origin.fetch') ?? '').split('\n').some((spec) => new RegExp(`^\\+?refs/heads/(?:\\*|${branch}):`).test(spec));
  if (hasOrigin && (ask === 'always' || (ask === 'if-needed' && !remote && !(local && isTracked())))) {
    const call = (...args: string[]): string =>
      execFileSync('git', args, { cwd: repoDir, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: GIT_TIMEOUT, env: gitEnv() });
    let command = 'git ls-remote';
    try {
      const now = call('ls-remote', '--exit-code', '--heads', 'origin', ref).split(/\s/)[0]!;
      if (ask === 'always' && now !== remote) {
        command = 'git fetch';
        call('fetch', '--no-tags', 'origin', `+${ref}:${tracking}`);
        remote = commit(tracking);
      } else {
        remote = now;
      }
    } catch (err) {
      // 2 is the answer that origin does not have the branch. No answer is something else.
      if (command === 'git ls-remote' && (err as { status?: number }).status === 2) remote = undefined;
      else problem = problemOf(command, err);
    }
  }

  const isFetched = remote !== undefined && commit(remote) !== undefined;
  const elsewhere = local || remote ? undefined : findElsewhere(git, branch, !hasOrigin && ask !== 'never');
  return { state: stateOf(), ...(local ? { local } : {}), ...(remote ? { remote } : {}), isFetched, hasOrigin, ...(elsewhere ? { elsewhere } : {}), ...(problem ? { problem } : {}) };

  function stateOf(): BaselineState {
    const isIn = (older: string, newer: string): boolean => git('merge-base', '--is-ancestor', older, newer) !== undefined;
    if (elsewhere) return 'elsewhere';
    // `git clone` and `git fetch` leave a copy here, but not in a clone of one branch. Only there, no copy says nothing.
    if (!local) return remote ? 'only-origin' : problem && !(ask === 'if-needed' && isTracked()) ? 'unknown' : 'none';
    if (!remote) return 'ahead';
    if (local === remote) return 'same';
    if (!isFetched) return 'unfetched';
    if (isIn(remote, local)) return 'ahead';
    if (isIn(local, remote)) return 'behind';
    const [prunedFrom, prunedTo] = (git('config', '--get', pruneSetting(branch)) ?? '').split(' ');
    return prunedFrom === remote && prunedTo && isIn(prunedTo, local) ? 'pruned' : 'diverged';
  }
}

/** Finds the branch on the other remotes. Without an origin, one of them is where this clone is from, so it is asked. */
function findElsewhere(git: ReturnType<typeof gitIn>, branch: string, canAsk: boolean): BaselineBranch['elsewhere'] {
  const names = (git('remote') ?? '').split('\n').filter((name) => name && name !== 'origin');
  const find = (has: (name: string) => unknown): string | undefined => names.find((name) => has(name));
  const known = find((name) => git('rev-parse', '--verify', '--quiet', `refs/remotes/${name}/${branch}`));
  const name = known ?? (canAsk ? find((other) => git('ls-remote', '--heads', other, `refs/heads/${branch}`)) : undefined);
  return name ? { name, isFetched: known !== undefined } : undefined;
}

/** Remembers what origin had when a prune rewrote the history here, so that this is not taken for two people who saved. */
export function notePruned(repoDir: string, remote: string | undefined, branch = BASELINE_BRANCH): void {
  const git = gitIn(repoDir);
  const tip = git('rev-parse', '--verify', '--quiet', `refs/heads/${branch}`);
  if (!remote || !tip || git('merge-base', '--is-ancestor', remote, tip) !== undefined) return;
  git('config', pruneSetting(branch), `${remote} ${tip}`);
}

/** Shares the baselines with others. After a prune of the history, it replaces only what that prune has seen. */
export function pushCommand(repoDir = process.cwd(), branch = BASELINE_BRANCH): string {
  const { state, remote, hasOrigin } = baselineBranch(repoDir, { branch, ask: 'never' });
  const git = gitIn(repoDir);
  const others = (git('remote') ?? '').split('\n').filter(Boolean);
  if (!hasOrigin && others.length > 0) return `git push ${others.length > 1 ? (git('config', '--get', `branch.${branch}.remote`) ?? others[0]) : others[0]} ${branch}`;
  return `git push ${state === 'pruned' ? `--force-with-lease=${branch}:${remote} ` : ''}origin ${branch}${hasOrigin ? '' : '  # first add a remote named origin, because this repository has none'}`;
}
