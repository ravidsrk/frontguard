/**
 * Where the baselines are: here, on the remote, or on both, and which of the two has more. Every command asks here before it reads
 * or writes them, so they all agree. A second branch with the same name could never be shared.
 *
 * @module storage/baseline-state
 */

import { execFileSync } from 'node:child_process';
import { GIT_TIMEOUT, gitEnv } from '../utils/git.js';
import { baselineRemote, gitIn, lines } from './saved-from.js';

export const BASELINE_BRANCH = 'frontguard-baselines';

export type BaselineState =
  /** Nowhere, as far as the remote or the last fetch says. */
  | 'none'
  | 'only-remote'
  | 'same'
  /** The remote misses some of the ones here, or all of them. */
  | 'ahead'
  | 'behind'
  /** Both sides have some that the other one misses. */
  | 'diverged'
  /** A prune took old ones out of the history here, and nobody has saved on the remote since. Nothing is lost by a push of it. */
  | 'pruned'
  /** The remote has some that this clone does not have, next to the ones here. */
  | 'unfetched'
  /** None here, and the remote did not say whether it has some. */
  | 'unknown';

export interface BaselineBranch {
  state: BaselineState;
  /** The last commit here. */
  local?: string;
  /** The last commit on the remote, as far as it is known. */
  remote?: string;
  /** Whether this clone has that commit. A clone of one branch does not, until somebody fetches it. */
  isFetched: boolean;
  /** The remote of the baselines. Without any, it is the name that the first one gets. */
  name: string;
  hasRemote: boolean;
  /** Another remote that has some, when there are none here and on this one. */
  elsewhere?: string;
  /** Something to say about another remote. The baselines here are up to date with `name`. */
  note?: string;
  /** Why the remote could not be asked. Then `remote` is what the last fetch or clone brought. */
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
 * Says where the baselines are. `ask`: `always` gets what the remote has now, `if-needed` asks it only when this clone cannot
 * tell and fetches nothing, and `never` stays offline.
 */
export function baselineBranch(repoDir: string, { branch = BASELINE_BRANCH, ask = 'always' }: { branch?: string; ask?: 'always' | 'if-needed' | 'never' } = {}): BaselineBranch {
  const git = gitIn(repoDir);
  const commit = (ref: string): string | undefined => git('rev-parse', '--verify', '--quiet', `${ref}^{commit}`) || undefined;
  const ref = `refs/heads/${branch}`;
  const others = lines(git('remote'));
  const copies = others.filter((other) => commit(`refs/remotes/${other}/${branch}`));
  // Which remote has the newest baselines is only known after asking all that have some.
  const silent: string[] = [];
  if (ask === 'always' && copies.length > 1 && !others.includes('origin') && !git('config', '--get', `branch.${branch}.remote`)) {
    for (const other of copies) {
      if (git('fetch', '--no-tags', other, `+${ref}:refs/remotes/${other}/${branch}`) !== undefined) continue;
      if (git('ls-remote', '--heads', other, ref) === undefined) silent.push(other);
    }
  }
  const found = baselineRemote(git, branch);
  const name = found ?? 'origin';
  const tracking = `refs/remotes/${name}/${branch}`;
  const local = commit(ref);
  const hasRemote = found !== undefined;
  // Without a remote, an old copy of its branch only counts when there is nothing else.
  let remote = hasRemote || !local ? commit(tracking) : undefined;
  let problem: string | undefined;

  // With such a setting, a fetch or a push would have left a copy here.
  const isTracked = (): boolean => (git('config', '--get-all', `remote.${name}.fetch`) ?? '').split('\n').some((spec) => new RegExp(`^\\+?refs/heads/(?:\\*|${branch}):`).test(spec));
  if (hasRemote && (ask === 'always' || (ask === 'if-needed' && !remote && !(local && isTracked())))) {
    const call = (...args: string[]): string =>
      execFileSync('git', args, { cwd: repoDir, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: GIT_TIMEOUT, env: gitEnv() });
    let command = 'git ls-remote';
    try {
      const now = call('ls-remote', '--exit-code', '--heads', name, ref).split(/\s/)[0]!;
      if (ask === 'always' && now !== remote) {
        command = 'git fetch';
        call('fetch', '--no-tags', name, `+${ref}:${tracking}`);
        remote = commit(tracking);
      } else {
        remote = now;
      }
    } catch (err) {
      // 2 is the answer that the remote does not have the branch. No answer is something else.
      if (command === 'git ls-remote' && (err as { status?: number }).status === 2) remote = undefined;
      else problem = problemOf(command, err);
    }
  }

  const isFetched = remote !== undefined && commit(remote) !== undefined;
  const state = stateOf();
  const elsewhere = state === 'none' && copies[0];
  return { state, ...(local ? { local } : {}), ...(remote ? { remote } : {}), isFetched, name, hasRemote, ...(elsewhere ? { elsewhere } : {}), ...(problem ? { problem } : {}), ...(silent.length > 0 && !silent.includes(name) ? { note: `${silent.join(' and ')} did not answer, and may have newer baselines than ${name}` } : {}) };

  function stateOf(): BaselineState {
    const isIn = (older: string, newer: string): boolean => git('merge-base', '--is-ancestor', older, newer) !== undefined;
    // `git clone` and `git fetch` leave a copy here, but not in a clone of one branch. Only there, no copy says nothing.
    if (!local) return remote ? 'only-remote' : problem && !(ask === 'if-needed' && isTracked()) ? 'unknown' : 'none';
    if (!remote) return 'ahead';
    if (local === remote) return 'same';
    if (!isFetched) return 'unfetched';
    if (isIn(remote, local)) return 'ahead';
    if (isIn(local, remote)) return 'behind';
    const [prunedFrom, prunedTo] = (git('config', '--get', pruneSetting(branch)) ?? '').split(' ');
    return prunedFrom === remote && prunedTo && isIn(prunedTo, local) ? 'pruned' : 'diverged';
  }
}

/** Remembers what the remote had when a prune rewrote the history here, so that this is not taken for two people who saved. */
export function notePruned(repoDir: string, remote: string | undefined, branch = BASELINE_BRANCH): void {
  const git = gitIn(repoDir);
  const tip = git('rev-parse', '--verify', '--quiet', `refs/heads/${branch}`);
  if (!remote || !tip || git('merge-base', '--is-ancestor', remote, tip) !== undefined) return;
  git('config', pruneSetting(branch), `${remote} ${tip}`);
}

/** Shares the baselines with others. After a prune of the history, it replaces only what that prune has seen. */
export function pushCommand(repoDir = process.cwd(), branch = BASELINE_BRANCH): string {
  const { state, remote, name } = baselineBranch(repoDir, { branch, ask: 'never' });
  return `git push ${state === 'pruned' ? `--force-with-lease=${branch}:${remote} ` : ''}${name} ${branch}`;
}

/** The GitHub Action pushes them after this run. */
export const arePushedByAction = (): boolean => Boolean(process.env.FRONTGUARD_PUSHES_BASELINES);

/** What to do before the push command can work. Print it on a line above, with the indent of the next line. */
export function beforePush(repoDir = process.cwd(), indent = ''): string {
  return baselineRemote(gitIn(repoDir)) ? '' : `This repository has no remote yet, so first add one with the name origin.\n${indent}`;
}

/** Another remote can have baselines too: of the project that this is a fork of, or of one that has nothing to do with it. */
export function elsewhereHint({ elsewhere }: BaselineBranch, branch = BASELINE_BRANCH): string | undefined {
  return elsewhere && `The remote ${elsewhere} has baselines. If they belong to this project, get them with:\ngit branch ${branch} ${elsewhere}/${branch}`;
}
