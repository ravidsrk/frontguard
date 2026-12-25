/**
 * Random histories of branches against one rule: a page that is gone is only excused when no commit of this
 * branch, since it parted from the one that saved the baseline, could show it.
 *
 * A failure names its seed. `FRONTGUARD_MODEL_SEEDS=1-200` runs others, four histories for each.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';
import { emptyBaselineManifest, stampBaselineManifest } from '../../src/core/fingerprint.js';
import type { ScreenshotResult } from '../../src/core/types.js';
import { currentSource, Origins } from '../../src/storage/saved-from.js';
import { chance } from '../fixtures/chance.js';

const [first = 1, last = 3] = (process.env.FRONTGUARD_MODEL_SEEDS ?? '').split('-').filter(Boolean).map(Number);
const PAGES = ['/a', '/b', '/c', '/d'];
/** How often the rule excused a page. A rule that never does would pass too, but a few histories say nothing about that. */
let excused = 0;

beforeEach(() => {
  for (const name of ['GITHUB_REF', 'GITHUB_REF_NAME', 'GITHUB_HEAD_REF']) vi.stubEnv(name, '');
});
afterAll(() => {
  if (process.env.FRONTGUARD_MODEL_SEEDS) process.stderr.write(`excused: ${excused}\n`);
  if (last - first >= 20) expect(excused).toBeGreaterThan(0);
});

async function history(seed: number): Promise<void> {
  const { is, one } = chance(seed);
  const repo = mkdtempSync(join(tmpdir(), 'fg-model-'));
  const git = (...args: string[]): string =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'merge.conflictStyle=merge', ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const tryGit = (...args: string[]): string | undefined => {
    try {
      return git(...args);
    } catch {
      return undefined;
    }
  };
  const write = (name: string, text: string): void => {
    mkdirSync(dirname(join(repo, name)), { recursive: true });
    writeFileSync(join(repo, name), text);
  };
  const story: string[] = [];
  const fileOf = (page: string): string => `app${page}/page.tsx`;
  const DATA = 'data/pages.json';

  /** Whether the app of a commit shows a page: by its file, or by data and a page with a dynamic name. */
  const shows = (commit: string, page: string): boolean => {
    if (tryGit('cat-file', '-e', `${commit}:${fileOf(page)}`) !== undefined) return true;
    return tryGit('cat-file', '-e', `${commit}:app/[slug]/page.tsx`) !== undefined && (tryGit('show', `${commit}:${DATA}`) ?? '').includes(`"${page}"`);
  };
  const lineOf = (n: number, text: string): void => {
    const all = readFileSync(join(repo, 'nav.txt'), 'utf8').split('\n');
    all[n] = text;
    write('nav.txt', all.join('\n'));
  };
  const commitAll = (message: string): void => {
    git('add', '-A', '--', ':!untracked.txt');
    git('commit', '-qm', message, '--allow-empty');
  };
  let manifest = emptyBaselineManifest();
  const save = (): void => {
    const pages = PAGES.filter((page) => shows('HEAD', page));
    const shots = ['/', ...pages].map((path) => ({ route: { path }, viewport: 400, browser: 'chromium', buffer: Buffer.from(path) }) as unknown as ScreenshotResult);
    manifest = stampBaselineManifest(manifest, shots, 'light', currentSource(repo));
    story.push(`save ${pages.join(' ')}`);
  };
  const branches = (): string[] => git('for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n');
  /** Takes the other side in a conflict, as a hurried person does. */
  const bring = (...how: string[]): void => {
    if (tryGit(...how) !== undefined) return;
    tryGit('checkout', '--theirs', '--', '.');
    git('add', '-A', '--', ':!untracked.txt');
  };

  try {
    git('init', '-q', '-b', 'main', repo);
    write('package.json', '{"dependencies":{"next":"15"}}');
    write('app/page.tsx', 'home');
    write('nav.txt', '1\n2\n3\n4\n5\n6\n');
    write(DATA, JSON.stringify(PAGES.filter(() => is(0.2))));
    if (is(0.25)) write('app/[slug]/page.tsx', 'any');
    for (const page of PAGES) if (is(0.2)) write(fileOf(page), page);
    commitAll('start');

    for (let step = 0; step < 14; step++) {
      const here = git('branch', '--show-current');
      const kind = one(['page', 'page', 'lose', 'nav', 'data', 'save', 'save', 'save', 'switch', 'switch', 'new', 'merge', 'squash', 'rebase', 'revert', 'delete', 'untracked']);
      const other = one(branches());
      story.push(`${here}: ${kind} ${other}`);
      if (kind === 'page') {
        write(fileOf(one(PAGES)), `page ${step}`);
        if (is(0.5)) lineOf(Math.floor(step / 3), `page ${step}`);
      } else if (kind === 'lose') rmSync(join(repo, fileOf(one(PAGES))), { force: true });
      else if (kind === 'nav') lineOf(Math.floor(step / 3), `nav ${step}`);
      else if (kind === 'data') write(DATA, JSON.stringify(PAGES.filter(() => is(0.4))));
      else if (kind === 'untracked') write('untracked.txt', 'x');
      else if (kind === 'save') {
        if (is(0.2)) write(fileOf(one(PAGES)), 'not committed yet');
        save();
      } else if (kind === 'new') git('switch', '-qc', `work${step}`);
      else if (kind === 'switch') git('switch', '-q', other);
      else if (kind === 'delete' && other !== here && other !== 'main') git('branch', '-qD', other);
      else if (kind === 'merge' && other !== here) bring('merge', '-q', '--no-ff', '--no-commit', other);
      else if (kind === 'squash' && other !== here) bring('merge', '-q', '--squash', other);
      else if (kind === 'rebase' && other !== here && tryGit('rebase', '-q', other) === undefined) tryGit('rebase', '--abort');
      else if (kind === 'revert' && tryGit('rev-parse', '--verify', '-q', 'HEAD^') !== undefined) {
        const isMerge = tryGit('rev-parse', '--verify', '-q', 'HEAD^2') !== undefined;
        if (tryGit('revert', '--no-edit', ...(isMerge ? ['-m', '1'] : []), 'HEAD') === undefined) tryGit('revert', '--abort');
      }
      if (git('status', '--porcelain', '-uall').split('\n').some((line) => line && !line.endsWith('untracked.txt')) || existsSync(join(repo, '.git/MERGE_HEAD'))) commitAll(`${kind} ${step}`);
    }

    for (const branch of branches()) {
      git('switch', '-q', branch);
      const origins = new Origins(repo);
      for (const page of PAGES.filter((path) => manifest.routes[path] && !shows('HEAD', path))) {
        const result = await origins.gone(manifest, page);
        if (!('leftOut' in result)) continue;
        excused++;
        const { savedFrom } = manifest.routes[page]!.snapshots!['400/chromium']!;
        const base = git('merge-base', 'HEAD', savedFrom!.commit);
        const shown = [base, ...git('rev-list', `${base}..HEAD`).split('\n').filter(Boolean)].filter((commit) => shows(commit, page));
        expect(shown, `seed ${seed}: ${page} was on ${branch}, but ${result.leftOut}\n${story.join('\n')}\n${git('log', '--graph', '--all', '--oneline')}`).toEqual([]);
      }
    }
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
}

it.each(Array.from({ length: last - first + 1 }, (_, i) => first + i))('seed %i', async (seed) => {
  for (let i = 0; i < 4; i++) await history(seed * 1000 + i);
}, 60_000);
