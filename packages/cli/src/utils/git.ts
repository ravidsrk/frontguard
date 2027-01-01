/** Settings for the git commands that Frontguard runs for itself. */

import { execFileSync } from 'node:child_process';

/**
 * Arguments that turn the person's git hooks off for one command. A pre-commit or
 * commit-msg hook is meant for their commits. On the baseline branch it can only
 * get in the way: a hook that fails would stop the baselines from being saved.
 */
const NO_HOOKS = ['-c', 'core.hooksPath=/dev/null'] as const;

/**
 * A sparse checkout limits which folders of the project are on disk. Our temporary
 * checkout of the baseline branch copies that limit, and git then refuses to add
 * the baselines, because they lie outside of it.
 */
const FULL_CHECKOUT = ['-c', 'core.sparseCheckout=false'] as const;

/** Baselines are saved as they are. With `core.safecrlf` git would refuse files whose line ends it is set to change. */
const SAME_BYTES = ['-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false'] as const;

/** How long one git command may take. Origin can be slow, or not answer at all. */
export const GIT_TIMEOUT = 30_000;

/** Goes in front of every git command that writes to the baseline branch. */
export const BASELINE_GIT_ARGS = [...NO_HOOKS, ...FULL_CHECKOUT, ...SAME_BYTES] as const;

/**
 * Git sets these for the hooks it runs, to say which repository, index and objects
 * the person's own command works with. Our commands would inherit them and write
 * baselines into the commit that is being made. The list is what
 * `git rev-parse --local-env-vars` prints, without the ones that carry settings
 * (`GIT_CONFIG_*`): CI uses those to sign in.
 */
const REPOSITORY_VARIABLES = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_IMPLICIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_PREFIX',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_SHALLOW_FILE',
  'GIT_GRAFT_FILE',
  'GIT_REPLACE_REF_BASE',
  'GIT_NO_REPLACE_OBJECTS',
];

/**
 * The environment for our git commands. Git finds the repository from the folder,
 * also inside a hook, and answers in English whatever language the machine is set
 * to: some answers, such as "this file is not in that commit", are only told apart
 * by text.
 */
export function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: 'C' };
  for (const name of REPOSITORY_VARIABLES) delete env[name];
  return env;
}

/**
 * Runs git and returns its output lines, or null when git exits non-zero.
 *
 * Takes argv rather than a command string and uses execFileSync, so no shell is
 * involved and nothing in `args` can be read as shell syntax.
 */
export function gitLines(proj: string, args: string[]): string[] | null {
  try {
    const output = execFileSync('git', args, {
      cwd: proj,
      encoding: 'utf-8',
      timeout: 10_000,
      maxBuffer: 64 * 1024 * 1024,
      env: gitEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return output.split(/[\n\0]/).filter((line) => line.length > 0);
  } catch {
    return null;
  }
}
