/** Settings for the git commands that Frontguard runs for itself. */

/**
 * Arguments that turn the person's git hooks off for one command. A pre-commit or
 * commit-msg hook is meant for their commits. On the baseline branch it can only
 * get in the way: a hook that fails would stop the baselines from being saved.
 */
export const NO_HOOKS = ['-c', 'core.hooksPath=/dev/null'] as const;

/**
 * Makes git answer in English whatever language the machine is set to. Some
 * answers, such as "this file is not in that commit", are only told apart by text.
 */
export function gitEnv(): NodeJS.ProcessEnv {
  return { ...process.env, LC_ALL: 'C' };
}
