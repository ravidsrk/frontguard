/** Whether a page that is gone here is a page of another branch. Every case is a real repository. */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BaselineManifest, SavedFrom } from '../../src/core/types.js';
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

  describe('with a preview, which has the branch without main', () => {
    const PREVIEW = 'https://preview.example.com';
    let work: string;
    let onMain: SavedFrom;
    beforeEach(() => {
      git(repo, 'switch', '-qc', 'fix');
      commit('fix');
      git(repo, 'switch', '-q', 'main');
      commit('team.html');
      onMain = currentSource(repo)!;
      work = checkout(0, 'fix');
      vi.stubEnv('GITHUB_REF', 'refs/pull/1/merge');
      vi.stubEnv('GITHUB_BASE_REF', 'main');
    });
    const note = async (from: SavedFrom | undefined, url: string, page = '/x'): Promise<string> => {
      const manifest = { routes: { [page]: { snapshots: { '400/chromium': { savedFrom: from } } } } } as unknown as BaselineManifest;
      const gone = await new Origins(work, { baseUrl: url }).gone(manifest, page);
      return 'leftOut' in gone ? 'excused' : gone.note;
    };

    it('asks to merge main for a page that is new there, and does not advise to prune it', async () => {
      const text = await note(onMain, PREVIEW);
      expect(text).toContain('Merge main into this branch.');
      expect(text).not.toContain('prune-baselines');
      expect(new Origins(work, { baseUrl: PREVIEW }).of(onMain)).toMatchObject({ at: 'elsewhere', branch: 'main' });
      // The app that was built from the checkout has all of it.
      expect(await note(onMain, 'http://localhost:3000')).toContain('If it is gone on purpose');
    });

    it.each(['http://web:3000', 'http://10.0.0.5:3000', 'http://172.17.0.2', 'https://192.168.1.7', 'http://[fd00::1]:3000', 'http://host.docker.internal:3000'])('knows that %s was built from this checkout', async (url) => {
      expect(await note(onMain, url)).toContain('If it is gone on purpose');
    });

    it.each(['https://pr-1.shop.example', 'https://10.example.com', 'https://172.32.0.1', 'http://8.8.8.8', 'https://shop.internal'])('takes %s for a preview', async (url) => {
      expect(await note(onMain, url)).toContain('Merge main into this branch.');
    });

    it('sees from the files that main has the page, also when nothing says where its baseline is from', async () => {
      expect(await note(undefined, PREVIEW, '/team')).toMatch(/main has a file for it .*Merge main into this branch\.$/);
      expect(await note(undefined, 'http://localhost:3000', '/team')).not.toContain('Merge main');
    });

    it('keeps what is from the branch itself', async () => {
      const own = { commit: git(repo, 'rev-parse', 'fix'), branch: 'fix' };
      expect(await note(own, PREVIEW)).toMatch(/^ If it is gone on purpose, run `.* prune-baselines --apply`\.$/);
    });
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

/** A page is only excused with proof. Without it, a page that was lost here would pass. */
describe('a page that is gone', () => {
  const write = (files: Record<string, string>): void => {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(repo, name)), { recursive: true });
      writeFileSync(join(repo, name), text);
    }
  };
  const save = (files: Record<string, string>, message = 'work'): string => {
    write(files);
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', message, '--allow-empty');
    return git(repo, 'rev-parse', 'HEAD');
  };
  const gone = async (from: SavedFrom | undefined, page = '/about'): Promise<string> => {
    const manifest = { routes: { [page]: { snapshots: { '400/chromium': { savedFrom: from } } } } } as unknown as BaselineManifest;
    const result = await new Origins(repo).gone(manifest, page);
    return 'leftOut' in result ? 'excused' : result.note;
  };
  const later = (): SavedFrom => ({ ...currentSource(repo)!, addedLater: true });
  const PAGE = { 'app/about/page.tsx': 'about' };
  let saved: SavedFrom;

  beforeEach(() => {
    rmSync(repo, { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    save({ 'package.json': '{"dependencies":{"next":"15"}}', 'app/page.tsx': 'home', 'nav.txt': '1\n2\n3\n4\n5\n' });
    git(repo, 'switch', '-qc', 'feat');
    save({ ...PAGE, 'nav.txt': '1\n2\nabout\n4\n5\n' });
    saved = later();
    git(repo, 'switch', '-q', 'main');
  });

  it('is excused when a branch that is not merged added its file, also when that branch goes on', async () => {
    expect(await gone(saved)).toBe('excused');
    git(repo, 'switch', '-q', 'feat');
    save({ 'more.txt': 'x' });
    git(repo, 'switch', '-q', 'main');
    save({ 'other.txt': 'x' });
    expect(await gone(saved)).toBe('excused');
  });

  it('is not excused when it is in the first set of baselines', async () => {
    const { addedLater: _, ...first } = saved;
    expect(await gone(first)).toContain('nothing proves that the page is new there');
  });

  it('is not excused when files were not committed at the save', async () => {
    git(repo, 'switch', '-q', 'feat');
    write({ 'notes.txt': 'x' });
    const dirty = later();
    expect(dirty.uncommitted).toBe(true);
    git(repo, 'switch', '-q', 'main');
    expect(await gone(dirty)).toContain('nothing proves');
  });

  it('is not excused when its baseline was saved on main with an untracked file', async () => {
    git(repo, 'switch', '-qc', 'work');
    git(repo, 'switch', '-q', 'main');
    write({ 'notes.txt': 'x' });
    const dirty = later();
    save({}, 'unrelated');
    git(repo, 'switch', '-q', 'work');
    expect(await gone(dirty)).not.toBe('excused');
  });

  it('is to be merged when its baseline was saved on main after this branch began', async () => {
    git(repo, 'switch', '-qc', 'work');
    git(repo, 'switch', '-q', 'main');
    save(PAGE);
    const onMain = later();
    git(repo, 'switch', '-q', 'work');
    expect(await gone(onMain)).toContain('Merge main into this branch');
  });

  it('is not excused after a squash next to lines that main changed', async () => {
    save({ 'nav.txt': '1\nmain\n3\n4\n5\n' });
    save({ ...PAGE, 'nav.txt': '1\nmain\nabout\n4\n5\n' }, 'feat (#1)');
    git(repo, 'rm', '-qr', 'app/about');
    git(repo, 'commit', '-qm', 'lost');
    expect(await gone(saved)).toContain('can be merged in part');
  });

  it('is not excused after a squash of a branch that went on', async () => {
    git(repo, 'merge', '-q', '--squash', 'feat');
    git(repo, 'commit', '-qm', 'release');
    git(repo, 'switch', '-q', 'feat');
    save({ 'next.txt': 'x' });
    git(repo, 'switch', '-q', 'main');
    expect(await gone(saved)).toContain('can be merged in part');
  });

  it('is not excused when the merge of its branch was taken back', async () => {
    git(repo, 'merge', '-q', '--no-ff', '--no-edit', 'feat');
    git(repo, 'revert', '-m', '1', '--no-edit', 'HEAD');
    expect(await gone(saved)).not.toBe('excused');
    git(repo, 'reset', '-q', '--hard', 'HEAD~2');
    git(repo, 'merge', '-q', '--squash', 'feat');
    git(repo, 'commit', '-qm', 'feat (#1)');
    git(repo, 'revert', '--no-edit', 'HEAD');
    expect(await gone(saved)).not.toBe('excused');
  });

  it('is not excused after a rebase, or once its branch is deleted', async () => {
    git(repo, 'switch', '-qc', 'rebased', 'feat');
    git(repo, 'commit', '-q', '--amend', '-m', 'other text');
    git(repo, 'switch', '-q', 'main');
    git(repo, 'merge', '-q', '--ff-only', 'rebased');
    expect(await gone(saved)).not.toBe('excused');
    git(repo, 'reset', '-q', '--hard', 'HEAD~1');
    git(repo, 'branch', '-qD', 'feat', 'rebased');
    expect(await gone(saved)).not.toBe('excused');
  });

  it.each([
    ['no file of the branch is the page', {}, { 'src/about.tsx': 'x' }],
    ['a page with a dynamic name could have shown it', { 'app/[slug]/page.tsx': 'x' }, PAGE],
    ['it had a file in another place', { 'content/about.md': 'x' }, PAGE],
    ['a link on main leads to it', { 'app/page.tsx': '<a href="/about">' }, PAGE],
    ['the config of the app can move pages', { 'next.config.js': 'module.exports = { rewrites: () => [] }' }, PAGE],
    ['the app has no known rules for pages', { 'package.json': '{"dependencies":{"express":"4"}}' }, PAGE],
  ])('is not excused when %s', async (_, before, work) => {
    save(before, 'before');
    git(repo, 'switch', '-qc', 'later');
    save(work);
    const from = later();
    git(repo, 'switch', '-q', 'main');
    expect(await gone(from)).toContain('nothing proves');
  });

  it('is excused in a folder of HTML files too', async () => {
    git(repo, 'rm', '-q', 'package.json');
    git(repo, 'commit', '-qm', 'plain');
    git(repo, 'switch', '-qc', 'later');
    save({ 'about.html': 'x' });
    const from = later();
    git(repo, 'switch', '-q', 'main');
    expect(await gone(from)).toBe('excused');
    expect(await gone(from, '/about.html')).toBe('excused');
    expect(await gone(from, '/other.html')).toContain('nothing proves');
  });
});

describe('work that is not committed', () => {
  const put = (files: Record<string, string>): void => {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(repo, name)), { recursive: true });
      writeFileSync(join(repo, name), text);
    }
  };
  const report = (folder: string): Record<string, string> => ({
    [`${folder}/report.html`]: '<html>', [`${folder}/review.json`]: '{"shots":[{"route":"/","viewport":400,"browser":"chromium"}]}', [`${folder}/report.json`]: '{}',
    [`${folder}/images/0__root_400_chromium_0_current.png`]: 'x', [`${folder}/images/12_a_b_1440_firefox_1_baseline.png`]: 'x',
  });
  const isUncommitted = (cwd = repo): boolean => currentSource(cwd)!.uncommitted === true;

  it.each([
    ['a report', report('shots-report')],
    ['the reports of two configs', { ...report('shots/pages'), ...report('shots/stories') }],
    ['a report at the top', { 'report.html': '<html>', 'review.json': '{"shots":[{"route":"/","viewport":400,"browser":"chromium"}]}', 'images/0__root_400_chromium_0_diff.png': 'x' }],
    ['the history of a monitor', { 'history/example-com/1766650000000.json': '{}', 'history/last-run.json': '{"timestamp":"2026-01-01","alerts":[]}' }],
    ['the state of plugins', { 'state/inventory.json': '{"/":["https://cdn.example"]}', 'state/metrics.json': '{"/@400":{"ttfb":1,"pageWeight":2}}' }],
    ['our own folder', { '.frontguard/fix-patterns.db': 'x', 'app/.frontguard-debug/ai/1.txt': 'x' }],
    ['a name with a space and an umlaut', report('m\u00fc report')],
  ])('is not %s that git does not ignore', (_name, files) => {
    put(files);
    expect(isUncommitted()).toBe(false);
    mkdirSync(join(repo, 'deep/er'), { recursive: true });
    expect(isUncommitted(join(repo, 'deep/er'))).toBe(false);
  });

  it.each([
    ['a new page in the folder of the reports', { ...report('src'), 'src/page.tsx': '' }],
    ['a picture of the project next to those of a report', { ...report('src'), 'src/images/logo.png': 'x' }],
    ['a page of the project with the name of the report', { 'public/report.html': '<html>' }],
    ['data of the project with one of our names', { 'data/inventory.json': '{"shoes":[1]}', 'data/metrics.json': '[]', 'data/review.json': '{"shots":["a.png"]}' }],
    ['a changed file', { ...report('shots'), start: 'changed' }],
  ])('is %s', (_name, files) => {
    put(files);
    expect(isUncommitted()).toBe(true);
  });

  it('is a file that is staged, removed or renamed', () => {
    put(report('shots'));
    git(repo, 'add', 'shots/report.html');
    expect(isUncommitted()).toBe(true);
    git(repo, 'rm', '-q', '--cached', 'shots/report.html');
    expect(isUncommitted()).toBe(false);
    rmSync(join(repo, 'start'));
    expect(isUncommitted()).toBe(true);
  });
});
