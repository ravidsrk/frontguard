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
import { SetupError } from '../core/pipeline-errors.js';
import { baselineRemote, gitIn } from './saved-from.js';
import { GitOrphanStorage } from './git-orphan.js';

export interface UndoneBaselines {
  /** What the save that was taken back was called. */
  subject: string;
  /** When it was saved, as git prints it: 2026-12-24. */
  date: string;
  /** The files that are as they were before the save. */
  files: string[];
  /** Those of them that are gone, because the save had added them. */
  removed: string[];
}

const UNDID = /^Undid-Commit: ([0-9a-f]{40,64})$/m;

export async function undoLastBaselines(
  repoDir: string,
  branch = 'frontguard-baselines',
  project?: string,
): Promise<UndoneBaselines | null> {
  // Gets what others have pushed first, and refuses when the two histories went separate ways.
  await new GitOrphanStorage(repoDir, { branch, mode: 'update' }).init({ create: false });

  const run = (args: string[], input?: string): string =>
    execFileSync('git', [...BASELINE_GIT_ARGS, ...args], {
      cwd: repoDir,
      encoding: 'utf8',
      input: input ?? '',
      stdio: ['pipe', 'pipe', 'pipe'],
      env: gitEnv(),
      maxBuffer: 64 * 1024 * 1024,
    }).trim();
  const git = (...args: string[]): string => run(args);
  const find = (ref: string): string | null => {
    try {
      return git('rev-parse', '--verify', '--quiet', ref);
    } catch {
      return null;
    }
  };

  // Apps with a `project` share the branch. Only what this one saved is taken back.
  const own = project ? [`:(top)projects/${project}`] : [':(top)', ':(top,exclude)projects'];
  // Saving the same pictures again changes only the manifest, and there is nothing to take back.
  const pictures = [...own, `:(top,exclude)${project ? `projects/${project}/` : ''}manifest.json`];
  /** A save after an upgrade can only have given files their new names. */
  const isMove = (commit: string): boolean =>
    find(`${commit}^`) !== null && git('diff', '--find-renames=100%', '--diff-filter=ACDMT', '--name-only', `${commit}^`, commit, '--', ...pictures) === '';
  const lastSave = (from: string | null): string | null => {
    let commit = (from && git('rev-list', '-1', from, '--', ...pictures)) || null;
    while (commit && isMove(commit)) commit = git('rev-list', '-1', `${commit}^`, '--', ...pictures) || null;
    return commit;
  };
  const sameFiles = (a: string, b: string): boolean => {
    try {
      git('diff', '--quiet', a, b, '--', ...own);
      return true;
    } catch {
      return false;
    }
  };
  /** A clone with `--depth 1` has the last commit only. */
  const cutOff = (): Error => {
    const remote = baselineRemote(gitIn(repoDir)) ?? 'origin';
    return new SetupError(`This clone does not have the older baselines, so it cannot bring them back. Get them, and then run the same command again:\ngit fetch --unshallow ${remote} +refs/heads/${branch}:refs/remotes/${remote}/${branch}`);
  };
  /** The state that an undo brought back. Pruning gives commits new names, so then the files tell. */
  const broughtBack = (undo: string, undid: string): string | null => {
    if (find(`${undid}^{commit}`)) return find(`${undid}^`);
    if (!find(`${undo}^`)) throw cutOff();
    return (git('rev-list', `${undo}^`).split('\n').find((commit) => commit && sameFiles(commit, undo)) ?? null);
  };

  const tip = find(`refs/heads/${branch}^{commit}`);
  let save = lastSave(tip);
  // What was already undone, and the undoing itself, do not count.
  for (let undid; save && (undid = UNDID.exec(git('log', '-1', '--format=%B', save))); ) {
    save = lastSave(broughtBack(save, undid[1]!));
  }
  const before = save && find(`${save}^`);
  // In a clone that is cut off, a commit still names the one before it.
  if (save && !before && /^parent /m.test(git('cat-file', '-p', save).split('\n\n', 1)[0]!)) throw cutOff();
  if (!tip || !save || !before) return null;

  /** `tree` with the entry `name` as it is in `source`, or without it. */
  const withEntry = (tree: string | null, name: string, source: string | null): string => {
    const list = (from: string | null): string[] =>
      from ? git('ls-tree', '--full-tree', from).split('\n').filter(Boolean) : [];
    const isIt = (line: string): boolean => line.endsWith(`\t${name}`);
    const entries = [...list(tree).filter((line) => !isIt(line)), ...list(source).filter(isIt)];
    return run(['mktree'], entries.map((line) => `${line}\n`).join(''));
  };
  const others = (commit: string): string | null => find(`${commit}:projects`);
  let tree: string;
  if (project) {
    const projects = withEntry(others(tip), project, others(before));
    const entry = git('ls-tree', '--full-tree', projects) ? `040000 tree ${projects}\tprojects\n` : '';
    const rest = git('ls-tree', '--full-tree', tip).split('\n').filter((line) => line && !line.endsWith('\tprojects'));
    tree = run(['mktree'], rest.map((line) => `${line}\n`).join('') + entry);
  } else {
    tree = withEntry(before, 'projects', tip);
  }

  const [subject, date] = git('log', '-1', '--format=%s%n%cs', save).split('\n');
  const changed = (...only: string[]): string[] =>
    git('diff', '--name-only', '--no-renames', '-z', ...only, tip, tree).split('\0').filter(Boolean);
  const files = changed();
  const removed = changed('--diff-filter=D');
  const commit = git(
    '-c', 'user.name=Frontguard', '-c', 'user.email=frontguard@local', '-c', 'commit.gpgsign=false',
    'commit-tree', tree, '-p', tip, '-m', `Undo: ${subject}`, '-m', `Undid-Commit: ${save}`,
  );
  // The old value makes this fail when another update got in between.
  git('update-ref', `refs/heads/${branch}`, commit, tip);
  return { subject: subject!, date: date!, files, removed };
}
