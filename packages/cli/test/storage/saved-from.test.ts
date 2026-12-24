/** Whether a page that is gone here is a page of another branch. Every case is a real repository. */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SavedFrom } from '../../src/core/types.js';
import { currentSource, Origins } from '../../src/storage/saved-from.js';

let top: string;
let repo: string;
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'protocol.file.allow=always', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const commit = (name: string, cwd = repo): string => {
  writeFileSync(join(cwd, name), `${name}\n`);
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-qm', name);
  return git(cwd, 'rev-parse', 'HEAD');
};
const originOf = (from: SavedFrom | undefined, cwd = repo): string => {
  const origin = new Origins(cwd).of(from);
  return origin.at === 'elsewhere' ? origin.branch : origin.at;
};

let onFeat: SavedFrom;
beforeEach(() => {
  for (const name of ['GITHUB_REF', 'GITHUB_REF_NAME', 'GITHUB_HEAD_REF']) vi.stubEnv(name, '');
  top = mkdtempSync(join(tmpdir(), 'fg-origin-'));
  repo = join(top, 'repo');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  commit('start');
  git(repo, 'switch', '-qc', 'feat');
  commit('page');
  onFeat = currentSource(repo)!;
  commit('more');
  git(repo, 'switch', '-q', 'main');
  commit('other');
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(top, { recursive: true, force: true });
});

describe('a baseline that was saved on branch feat', () => {
  it('is of feat until that is merged, on main and on every other branch', () => {
    expect(onFeat).toMatchObject({ branch: 'feat' });
    expect(originOf(onFeat)).toBe('feat');
    git(repo, 'switch', '-qc', 'another');
    commit('x');
    expect(originOf(onFeat)).toBe('feat');
    git(repo, 'switch', '-q', 'feat');
    expect(originOf(onFeat)).toBe('here');
  });

  it('is ours after a merge', () => {
    git(repo, 'merge', '-q', '--no-edit', 'feat');
    expect(originOf(onFeat)).toBe('here');
  });

  it('is ours after a squash, with the branch and without it', () => {
    git(repo, 'merge', '-q', '--squash', 'feat');
    git(repo, 'commit', '-qm', 'feat (#1)');
    commit('later');
    expect(originOf(onFeat)).toBe('here');
    git(repo, 'branch', '-qD', 'feat');
    expect(originOf(onFeat)).toBe('here');
  });

  it('is of a branch that has no change in its files', () => {
    git(repo, 'switch', '-qc', 'empty');
    git(repo, 'commit', '-qm', 'nothing', '--allow-empty');
    const saved = currentSource(repo);
    git(repo, 'switch', '-q', 'main');
    git(repo, 'commit', '-qm', 'nothing either', '--allow-empty');
    expect(originOf(saved)).toBe('empty');
  });

  it('is ours after a rebase', () => {
    git(repo, 'switch', '-q', 'feat');
    git(repo, 'switch', '-qc', 'rebased');
    git(repo, 'rebase', '-q', 'main');
    git(repo, 'switch', '-q', 'main');
    git(repo, 'merge', '-q', '--ff-only', 'rebased');
    expect(originOf(onFeat)).toBe('here');
  });

  it('is of feat in a clone that only knows it as a branch of the remote', () => {
    const clone = join(top, 'clone');
    git(top, 'clone', '-q', repo, clone);
    expect(originOf(onFeat, clone)).toBe('feat');
  });

  it('is not known in a shallow clone, or when the commit is not there', () => {
    const shallow = join(top, 'shallow');
    git(top, 'clone', '-q', '--depth', '1', '--no-single-branch', `file://${repo}`, shallow);
    expect(originOf(onFeat, shallow)).toBe('unknown');
    git(shallow, 'fetch', '-q', '--depth', '2', 'origin', 'feat');
    expect(git(shallow, 'cat-file', '-t', onFeat.commit)).toBe('commit');
    expect(originOf(onFeat, shallow)).toBe('unknown');
    expect(originOf({ commit: 'f'.repeat(40) })).toBe('unknown');
    expect(originOf({ commit: '--all' })).toBe('unknown');
    expect(originOf(undefined)).toBe('unknown');
  });

  it('is of feat when it was saved before the first commit there', () => {
    git(repo, 'switch', '-qc', 'early');
    writeFileSync(join(repo, 'early'), 'x');
    const saved = currentSource(repo)!;
    expect(saved).toEqual({ commit: git(repo, 'rev-parse', 'main'), branch: 'early', uncommitted: true });
    commit('early');
    git(repo, 'switch', '-q', 'main');
    expect(originOf(saved)).toBe('early');
    git(repo, 'merge', '-q', 'early');
    git(repo, 'switch', '-q', 'early');
    commit('early 2');
    git(repo, 'switch', '-q', 'main');
    expect(originOf(saved)).toBe('here');
  });
});

/** What actions/checkout does for a pull request: it is on a merge of the two that no branch has. */
describe('a pull request in GitHub Actions', () => {
  const checkout = (depth: number, head: string): string => {
    const work = join(top, `work-${depth}-${head}`);
    const merge = git(repo, 'commit-tree', `${git(repo, 'merge-tree', '--write-tree', 'main', head)}`, '-p', 'main', '-p', head, '-m', 'merge');
    git(repo, 'update-ref', 'refs/pull/1/merge', merge);
    execFileSync('git', ['init', '-q', work]);
    git(work, 'remote', 'add', 'origin', `file://${repo}`);
    const refs = depth === 0 ? ['+refs/heads/*:refs/remotes/origin/*'] : [`--depth=${depth}`];
    git(work, 'fetch', '-q', ...refs.filter((ref) => ref.startsWith('--')), 'origin', '+refs/pull/1/merge:refs/remotes/pull/1/merge', ...refs.filter((ref) => !ref.startsWith('--')));
    git(work, 'checkout', '-q', '--detach', 'refs/remotes/pull/1/merge');
    return work;
  };

  it.each([0, 1])('writes down the work, and not the merge, with depth %i', (depth) => {
    const work = checkout(depth, 'feat');
    vi.stubEnv('GITHUB_REF', 'refs/pull/1/merge');
    vi.stubEnv('GITHUB_REF_NAME', '1/merge');
    vi.stubEnv('GITHUB_HEAD_REF', 'feat');
    expect(currentSource(work)).toEqual({ commit: git(repo, 'rev-parse', 'feat'), branch: 'feat' });
  });

  it('knows the pages of another branch with the whole history, and says so without it', () => {
    git(repo, 'switch', '-qc', 'fix');
    commit('fix');
    expect(originOf(onFeat, checkout(0, 'fix'))).toBe('feat');
    expect(originOf(onFeat, checkout(1, 'fix'))).toBe('unknown');
    expect(originOf(onFeat, checkout(0, 'feat'))).toBe('here');
  });

  it('takes a page that main got after the branch began for one of main', () => {
    git(repo, 'switch', '-qc', 'behind', 'main~1');
    commit('behind');
    git(repo, 'switch', '-q', 'main');
    const onMain = currentSource(repo)!;
    git(repo, 'switch', '-q', 'behind');
    expect(originOf(onMain)).toBe('main');
  });
});
