/**
 * Which commit a baseline was first saved from, and whether this branch has that work.
 *
 * All branches share one set of baselines. A page that is new on a branch has its baseline there before
 * any other branch has the page, so there a 404 is no news.
 *
 * @module storage/saved-from
 */

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { BaselineManifest, SavedFrom } from '../core/types.js';
import { readApp } from '../graph/app.js';
import { gitEnv } from '../utils/git.js';
import { isAddedPage, mentionOf } from './added-page.js';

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
  const isUncommitted = git('status', '--porcelain') !== '';
  return { commit, ...(branch ? { branch } : {}), ...(isUncommitted ? { uncommitted: true as const } : {}) };
}

/**
 * `here`: this branch has the work. `elsewhere`: only the other branch has it. `unknown`: this clone cannot tell,
 * and with `branch`, some of that branch can be here under other commits.
 */
export type Origin = { at: 'here' } | { at: 'elsewhere'; branch: string; tips: string[] } | { at: 'unknown'; from?: SavedFrom; branch?: string };

/** What is known about a page that is gone: it was never here, or this note for the error. */
export type Gone = { leftOut: string } | { note: string };

const lines = (text = ''): string[] => text.split('\n').filter(Boolean);

export class Origins {
  private readonly git: ReturnType<typeof gitIn>;
  private readonly seen = new Map<string, Origin>();
  private readonly added = new Map<string, { added: string[]; before: string[] } | undefined>();

  constructor(private readonly cwd = process.cwd()) {
    this.git = gitIn(cwd);
  }

  /**
   * What to say about a page that is gone here. It is only excused with proof that a branch which is not merged
   * added it. Everything else, such as a page that nobody had saved before, could have been lost here.
   */
  gone(manifest: BaselineManifest | null, page: string): Gone {
    const all = Object.values(manifest?.routes?.[page]?.snapshots ?? {}).map(({ savedFrom }) => ({ savedFrom, origin: this.of(savedFrom) }));
    // Any baseline that is from here is enough: then the page was here.
    if (all.some(({ origin }) => origin.at === 'here')) return { note: '' };
    const doubt = all.find(({ origin }) => origin.at === 'unknown')?.origin;
    if (doubt || !all[0]) return { note: unknownOriginNote(doubt ?? { at: 'unknown' }) };
    const { branch, tips } = all[0].origin as Extract<Origin, { at: 'elsewhere' }>;
    const main = tips.map(shortName).find((name) => this.defaultBranches().includes(name));
    if (main) return { note: ` Its baseline was saved on ${main} after this branch began. If the page is new there, merge ${main} into this branch.` };
    if (all.every(({ savedFrom }) => savedFrom!.addedLater && !savedFrom!.uncommitted && this.addedPage(savedFrom!.commit, page))) {
      return { leftOut: elsewhereReason(branch) };
    }
    return { note: ` Its baseline was saved on branch ${branch}, which is not merged, but nothing proves that the page is new there.` };
  }

  /** Where the work behind a baseline is. A cautious reading: a baseline that can be another branch's is not 'here'. */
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
        const next = lines(this.git('rev-list', '--first-parent', '--reverse', `${commit}..${tip}`, '--'))[0];
        if (next && this.isIn(commit, tip) && !this.isIn(next, 'HEAD') && !this.wasMerged(tip)) return this.elsewhere(from, branch, [tip]);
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
    return this.elsewhere(from, branch && names.includes(branch) ? branch : names[0]!, tips);
  }

  /** A squash of a branch has other changes than the branch when somebody changed lines close to them, or when the branch went on. */
  private elsewhere(from: SavedFrom, branch: string, tips: string[]): Origin {
    const base = this.git('merge-base', 'HEAD', tips[0]!);
    const theirs = base && this.touched(base, tips[0]!);
    const ours = base && this.touched(base, 'HEAD');
    const here = new Set(ours);
    if (!theirs || !ours || theirs.some((file) => here.has(file))) return { at: 'unknown', from, branch };
    return { at: 'elsewhere', branch, tips };
  }

  private isIn(commit: string, tip: string): boolean {
    return this.git('merge-base', '--is-ancestor', commit, tip) !== undefined;
  }

  /** Every file that a commit after `base` changed, also when a later one took it back. */
  private touched(base: string, tip: string): string[] | undefined {
    const files = this.git('log', '-m', '--format=', '--name-only', '--no-renames', '-z', `${base}..${tip}`, '--');
    return files?.split(/[\0\n]/).filter(Boolean);
  }

  /** Names that the main branch of this repository can have. Any of them that exists counts. */
  private defaultBranches(): string[] {
    const remote = this.git('symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD');
    return [remote && shortName(remote), this.git('config', 'init.defaultBranch'), 'main', 'master'].filter((name): name is string => Boolean(name));
  }

  /** Whether the way to `commit` added the file of a page that nothing here ever had, by a rule that cannot be wrong. */
  addedPage(commit: string, page: string): boolean {
    let files = this.added.get(commit);
    if (!this.added.has(commit)) this.added.set(commit, (files = this.filesOf(commit)));
    const prefix = this.git('rev-parse', '--show-prefix');
    if (!files || prefix === undefined || !isAddedPage(page, prefix, files.added, files.before)) return false;
    // An app without known rules can have any page. A folder of HTML files has none but its files.
    const byName = files.added.some((file) => /\.html?$/.test(file) && isAddedPage(page, prefix, [file], []));
    if (!(byName && !existsSync(join(this.cwd, 'package.json'))) && 'unknown' in readApp(this.cwd)) return false;
    // `git grep` fails when it finds nothing, and also when it cannot look. The second search tells them apart.
    const base = this.git('merge-base', 'HEAD', commit)!;
    const canLook = this.git('grep', '-qE', '', 'HEAD') !== undefined;
    return canLook && ['HEAD', base].every((tree) => this.git('grep', '-qIE', mentionOf(page), tree) === undefined);
  }

  private filesOf(commit: string): { added: string[]; before: string[] } | undefined {
    const bases = lines(this.git('merge-base', '--all', 'HEAD', commit));
    // Without one common start there is no list of what the branch added.
    if (bases.length !== 1) return undefined;
    const names = (text: string | undefined): string[] | undefined => text?.split('\0').filter(Boolean);
    const added = names(this.git('diff', '--diff-filter=A', '--no-renames', '--name-only', '-z', bases[0]!, commit, '--'));
    const atBase = names(this.git('ls-tree', '-r', '--name-only', '--full-tree', '-z', bases[0]!));
    const since = this.touched(bases[0]!, 'HEAD');
    const now = names(this.git('ls-files', '--full-name', '--cached', '--others', '--exclude-standard', '-z', ':/'));
    return added && atBase && since && now && { added, before: [...atBase, ...since, ...now] };
  }

  /** True when HEAD has the changes of a branch, but as other commits: after a rebase, or a squash into one. */
  private wasMerged(tip: string): boolean {
    const base = this.git('merge-base', 'HEAD', tip);
    // A branch without a change, such as one with an empty commit, leaves no trace that tells.
    if (!base || this.git('diff', '--quiet', base, tip) !== undefined) return false;
    const isHere = (commit: string): boolean => {
      const found = lines(this.git('cherry', 'HEAD', commit));
      return found.length > 0 && found.every((line) => line.startsWith('- '));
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
  const { from, branch } = origin;
  if (!from) return ' It can also be a page of another branch that is not merged.';
  if (branch) return ` Its baseline was saved on branch ${branch}, and commits here change the same files, so that branch can be merged in part.`;
  return (
    ` Its baseline was saved${from.branch ? ` on branch ${from.branch}` : ''} from commit ${from.commit.slice(0, 7)}, which this clone does not have or cannot place, ` +
    'so it can also be a page of a branch that is not merged. Fetch the whole history to know: fetch-depth: 0 in CI, or `git fetch --unshallow`.'
  );
}

/** Why a page of another branch is not checked here. */
export const elsewhereReason = (branch: string): string => `its baseline was saved on branch ${branch}, which is not merged`;
