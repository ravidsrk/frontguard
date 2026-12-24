/**
 * What a run is a run of: the name its baselines and ignored regions are kept under.
 *
 * @module run-identity
 */

import type { Run } from './types.js';

/**
 * The run's project, else its repository, else the origin of its URL. Only the id of a
 * registered project is shared by a team. Every other name is private to one account.
 */
export function runIdentity(run: Pick<Run, 'projectId' | 'github' | 'url'>): string | undefined {
  if (run.projectId) return run.projectId;
  if (run.github?.owner && run.github.repo) return `${run.github.owner}/${run.github.repo}`;
  try {
    const { origin } = new URL(run.url);
    return origin === 'null' ? undefined : origin;
  } catch {
    return undefined;
  }
}
