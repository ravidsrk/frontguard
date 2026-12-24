/**
 * Takes back the last change to the saved baselines.
 *
 * Adds a commit with the files as they were before, so nothing is lost and a normal push is enough.
 * Asked for again, it goes one save further back.
 *
 * @module storage/undo-baselines
 */

import { execFileSync } from 'node:child_process';
import { BASELINE_GIT_ARGS, gitEnv } from '../utils/git.js';
import { GitOrphanStorage } from './git-orphan.js';

export interface UndoneBaselines {
  /** What the save that was taken back was called. */
  subject: string;
  /** When it was saved, as git prints it: 2026-12-24. */
  date: string;
  /** The files that changed back. */
  files: string[];
}

const UNDID = /^Undid-Commit: ([0-9a-f]{40,64})$/m;

export async function undoLastBaselines(
  repoDir: string,
  branch = 'frontguard-baselines',
): Promise<UndoneBaselines | null> {
  // Gets what others have pushed first, and refuses when the two histories went separate ways.
  await new GitOrphanStorage(repoDir, { branch, mode: 'update' }).init({ create: false });

  const git = (...args: string[]): string =>
    execFileSync('git', [...BASELINE_GIT_ARGS, ...args], {
      cwd: repoDir,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      env: gitEnv(),
      maxBuffer: 64 * 1024 * 1024,
    }).trim();
  const find = (ref: string): string | null => {
    try {
      return git('rev-parse', '--verify', '--quiet', `${ref}^{commit}`);
    } catch {
      return null;
    }
  };

  const tip = find(`refs/heads/${branch}`);
  let save = tip;
  // What was already undone, and the undoing itself, do not count.
  for (let undid; save && (undid = UNDID.exec(git('log', '-1', '--format=%B', save))); ) save = find(`${undid[1]}^`);
  const before = save && find(`${save}^`);
  if (!tip || !save || !before) return null;

  const [subject, date] = git('log', '-1', '--format=%s%n%cs', save).split('\n');
  const files = git('diff', '--name-only', '--no-renames', '-z', before, tip).split('\0').filter(Boolean);
  const commit = git(
    '-c', 'user.name=Frontguard', '-c', 'user.email=frontguard@local', '-c', 'commit.gpgsign=false',
    'commit-tree', `${before}^{tree}`, '-p', tip, '-m', `Undo: ${subject}`, '-m', `Undid-Commit: ${save}`,
  );
  // The old value makes this fail when another update got in between.
  git('update-ref', `refs/heads/${branch}`, commit, tip);
  return { subject, date, files };
}
