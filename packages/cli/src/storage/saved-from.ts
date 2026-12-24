/**
 * Which commit a baseline was first saved from, and whether this branch has that work.
 *
 * All branches share one set of baselines. A page that is new on a branch has its baseline there before
 * any other branch has the page, so there a 404 is no news.
 *
 * @module storage/saved-from
 */

import { execFileSync } from 'node:child_process';
import type { BaselineManifest, SavedFrom } from '../core/types.js';
import { gitEnv } from '../utils/git.js';

/** What git prints, or nothing when it fails. */
function gitIn(cwd: string): (...args: string[]) => string | undefined {
  return (...args) => {
    try {
      return execFileSync('git', args, {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        env: gitEnv(),
        maxBuffer: 64 * 1024 * 1024,
        timeout: 20_000,
      }).trim();
    } catch {
      return undefined;
    }
  };
}

const isCommit = (id: string | undefined): id is string => /^[0-9a-f]{40,64}$/.test(id ?? '');
/** The branches among these refs. `origin/HEAD` is another name for one, and a pull request is not one. */
const branchesIn = (refs = ''): string[] => refs.split('\n').filter((ref) => ref && !/\/HEAD$|^refs\/remotes\/pull\//.test(ref));
const shortName = (ref: string): string => ref.replace(/^refs\/(?:heads|remotes\/[^/]+)\//, '');

/** The commit to write next to a new baseline. Nothing outside of a repository, or before its first commit. */
export function currentSource(cwd = process.cwd()): SavedFrom | undefined {
  const git = gitIn(cwd);
  let commit = git('rev-parse', '--verify', '--quiet', 'HEAD^{commit}');
  if (!isCommit(commit)) return undefined;
  const { GITHUB_REF = '', GITHUB_REF_NAME, GITHUB_HEAD_REF } = process.env;
  // GitHub tests a pull request on a merge that no branch ever gets. Its second parent is the work.
  const isPull = /^refs\/pull\/\d+\/merge$/.test(GITHUB_REF);
  if (isPull) {
    // A shallow clone does not have the parent, but the commit still names it.
    const parents = [...(git('cat-file', '-p', commit) ?? '').split('\n\n', 1)[0]!.matchAll(/^parent (\w+)$/gm)];
    if (isCommit(parents[1]?.[1])) commit = parents[1]![1]!;
  }
  const branch = git('symbolic-ref', '--short', '--quiet', 'HEAD') || (isPull ? GITHUB_HEAD_REF : GITHUB_REF && GITHUB_REF_NAME);
  if (!branch) return { commit };
  // People often save before they commit. When another branch has this commit too, the page is in the next one.
  const holders = branchesIn(git('for-each-ref', '--format=%(refname)', '--contains', commit, 'refs/heads', 'refs/remotes'));
  const isShared = holders.some((ref) => shortName(ref) !== branch);
  const isUncommitted = isShared && Boolean(git('status', '--porcelain'));
  return { commit, branch, ...(isUncommitted ? { uncommitted: true as const } : {}) };
}

/** `here`: this branch has the work. A name: only that other branch has it. `unknown`: this clone cannot tell. */
export type Origin = { at: 'here' } | { at: 'elsewhere'; branch: string } | { at: 'unknown'; from?: SavedFrom };

export class Origins {
  private readonly git: ReturnType<typeof gitIn>;
  private readonly seen = new Map<string, Origin>();

  constructor(cwd = process.cwd()) {
    this.git = gitIn(cwd);
  }

  /** Where the baselines of a page come from. One of them that is from here is enough: then the page was here. */
  ofPage(manifest: BaselineManifest | null, page: string): Origin {
    const all = Object.values(manifest?.routes?.[page]?.snapshots ?? {}).map(({ savedFrom }) => this.of(savedFrom));
    return (
      all.find(({ at }) => at === 'here') ??
      all.find(({ at }) => at === 'unknown') ??
      all[0] ?? { at: 'unknown' }
    );
  }

  of(from: SavedFrom | undefined): Origin {
    // A manifest is a file, so what is in it is not passed to git unchecked.
    if (!from || !isCommit(from.commit)) return { at: 'unknown' };
    const key = JSON.stringify(from);
    let origin = this.seen.get(key);
    if (!origin) this.seen.set(key, (origin = this.find(from)));
    return origin;
  }

  private find(from: SavedFrom): Origin {
    const { commit, branch } = from;
    const unknown: Origin = { at: 'unknown', from };
    if (this.git('cat-file', '-e', `${commit}^{commit}`) === undefined) return unknown;
    if (this.isIn(commit, 'HEAD')) {
      if (!from.uncommitted || !branch) return { at: 'here' };
      // The page was not in this commit yet, but in the next one of its branch.
      for (const tip of [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`]) {
        const next = this.git('rev-list', '--first-parent', '--reverse', `${commit}..${tip}`, '--')?.split('\n')[0];
        if (next && this.isIn(commit, tip) && !this.isIn(next, 'HEAD') && !this.wasMerged(tip)) return { at: 'elsewhere', branch };
      }
      return { at: 'here' };
    }
    // Part of the history is missing, so the way between the two can be in that part.
    if (this.git('rev-parse', '--is-shallow-repository') !== 'false') return unknown;
    const tips = branchesIn(this.git('for-each-ref', '--format=%(refname)', '--contains', commit, 'refs/heads', 'refs/remotes'));
    // After a squash, no branch has the old commit once the merged branch is deleted. While it is
    // there, its changes tell.
    if (tips.length === 0 || tips.some((tip) => this.wasMerged(tip))) return { at: 'here' };
    const names = tips.map(shortName);
    return { at: 'elsewhere', branch: branch && names.includes(branch) ? branch : names[0]! };
  }

  private isIn(commit: string, tip: string): boolean {
    return this.git('merge-base', '--is-ancestor', commit, tip) !== undefined;
  }

  /** True when HEAD has the changes of a branch, but as other commits: after a rebase, or a squash into one. */
  private wasMerged(tip: string): boolean {
    const base = this.git('merge-base', 'HEAD', tip);
    // A branch without a change, such as one with an empty commit, leaves no trace that tells.
    if (!base || this.git('diff', '--quiet', base, tip) !== undefined) return false;
    const isHere = (commit: string): boolean => {
      const lines = (this.git('cherry', 'HEAD', commit) ?? '').split('\n').filter(Boolean);
      return lines.length > 0 && lines.every((line) => line.startsWith('- '));
    };
    if (isHere(tip)) return true;
    const squashed = this.git(
      '-c', 'user.name=Frontguard', '-c', 'user.email=frontguard@local', '-c', 'commit.gpgsign=false',
      'commit-tree', `${tip}^{tree}`, '-p', base, '-m', 'squash',
    );
    return isCommit(squashed) && isHere(squashed);
  }
}

/** Says in a few words what is not known about a page that is gone. */
export function unknownOriginNote(origin: Origin): string {
  if (origin.at !== 'unknown') return '';
  const { from } = origin;
  if (!from) return ' It can also be a page of another branch that is not merged.';
  return (
    ` Its baseline was saved${from.branch ? ` on branch ${from.branch}` : ''} from commit ${from.commit.slice(0, 7)}, which this clone does not have or cannot place, ` +
    'so it can also be a page of a branch that is not merged. Fetch the whole history to know: fetch-depth: 0 in CI, or `git fetch --unshallow`.'
  );
}

/** Why a page of another branch is not checked here. */
export const elsewhereReason = (branch: string): string => `its baseline was saved on branch ${branch}, which is not merged`;
