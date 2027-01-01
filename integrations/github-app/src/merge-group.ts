/**
 * The check of a merge queue.
 *
 * GitHub puts the pull requests of a queue on branches of its own, and wants the required checks on those commits. This
 * app tests nothing there: the check says what the checks of the pull requests said. So it does not know how several pull
 * requests look together.
 *
 * @module merge-group
 */

import { installationToken, type GitHubAppEnv } from './env.js';
import { getPullRequest, hasCommit, listBranches } from './github-api.js';
import { retried } from './retry.js';
import { checksOf, createOnce, whatStands, type RunAttempt } from './run.js';
import { newBegunId } from './state.js';
import { buildCheckRunPayload, type CheckConclusion } from './webhook.js';

/** Subset of a `merge_group` webhook payload, or of a `check_run` or `check_suite` one for a commit of the queue. */
export interface MergeGroupEvent {
  action: string;
  merge_group?: { head_sha: string; head_ref: string };
  check_run?: { head_sha: string; check_suite?: { head_branch?: string | null } | null };
  check_suite?: { head_sha: string; head_branch?: string | null };
  repository: { name: string; owner: { login: string } };
  installation?: { id: number };
}

/** A commit of a merge queue, and the branch that GitHub made for it. */
export interface MergeGroup {
  owner: string;
  repo: string;
  commitSha: string;
  branch: string;
  installationId: number;
}

const QUEUE = 'gh-readonly-queue';
/** The branch of a place in the queue: the branch to merge into, the pull request, and the commit it was put on. */
const QUEUE_BRANCH = new RegExp(`^${QUEUE}/(.+)/pr-(\\d+)-([0-9a-f]{40})$`);
/** GitHub merges at most 100 at once. */
const MAX_IN_GROUP = 100;

/** The commit of a merge queue that needs a check. Null when the event is about something else. */
export function decideMergeGroup({ action, merge_group, check_run, check_suite, repository, installation }: MergeGroupEvent): MergeGroup | null {
  if (action !== (merge_group ? 'checks_requested' : 'rerequested') || !installation?.id) return null;
  const commit = merge_group ?? check_run ?? check_suite;
  const branch = (merge_group?.head_ref ?? check_run?.check_suite?.head_branch ?? check_suite?.head_branch ?? '').replace(/^refs\/heads\//, '');
  if (!commit?.head_sha || !(merge_group || branch.startsWith(`${QUEUE}/`))) return null;
  return { owner: repository.owner.login, repo: repository.name, commitSha: commit.head_sha, branch, installationId: installation.id };
}

/**
 * The pull requests that this place in the queue would merge: its own, and those before it. GitHub can merge them together
 * and look only at the last check. Each branch names the commit it was put on, which is the one of the place before it.
 */
async function pullRequestsOf(env: GitHubAppEnv, { owner, repo, branch, installationId }: MergeGroup): Promise<number[]> {
  const [, base] = QUEUE_BRANCH.exec(branch) ?? [];
  if (!base) throw new Error(`\`${branch}\` is not named like a branch of a merge queue`);
  const token = await installationToken(env, installationId);
  const places = await listBranches(token, owner, repo, `${QUEUE}/${base}`);
  const numbers: number[] = [];
  let name = branch;
  while (numbers.length < MAX_IN_GROUP) {
    const [, , number, parent] = QUEUE_BRANCH.exec(name)!;
    numbers.unshift(Number(number));
    const before = places.find((place) => place.sha === parent && QUEUE_BRANCH.exec(place.name)?.[1] === base);
    if (!before) {
      // The one before it has been merged, or was taken out of the queue.
      if (await hasCommit(token, owner, repo, base, parent!)) return numbers;
      throw new Error(`the pull request before #${number} is not known`);
    }
    name = before.name;
  }
  throw new Error(`it has more than ${MAX_IN_GROUP} pull requests`);
}

/** What the newest check of a pull request says, for the merge queue. */
async function resultOf(env: GitHubAppEnv, { owner, repo, installationId }: MergeGroup, number: number): Promise<{ conclusion: CheckConclusion; line: string }> {
  const { head } = await getPullRequest(await installationToken(env, installationId), owner, repo, number);
  const checks = (await checksOf(env, { owner, repo, commitSha: head.sha, installationId })).sort((a, b) => a.id - b.id);
  const newest = checks.at(-1);
  const result = (conclusion: CheckConclusion, what: string) => ({ conclusion, line: `- #${number} (\`${head.sha.slice(0, 7)}\`): ${what}` });
  if (!newest) return result('action_required', 'it has no visual check');
  if (newest.status !== 'completed') return result('action_required', 'its visual check is not finished');
  const said = newest.output?.title || newest.conclusion || 'no result';
  if (newest.conclusion === 'success' || newest.conclusion === 'failure') return result(newest.conclusion, said);
  if (newest.conclusion !== 'neutral') return result('action_required', said);
  // Before December 2026 one could take the place of a failure.
  return whatStands(checks).compared === 'failure' ? result('failure', 'an earlier check of this commit failed') : result('neutral', said);
}

/** The first of these that one of the pull requests has is the one of the group. */
const WORST_FIRST: CheckConclusion[] = ['failure', 'action_required', 'neutral', 'success'];
const TITLES: Record<CheckConclusion, string> = {
  failure: 'A pull request of this merge group failed its visual check',
  action_required: 'A pull request of this merge group has no visual result',
  neutral: 'Nothing was compared for a pull request of this merge group',
  success: 'Every pull request of this merge group passed its visual check',
};

/** Creates the check of a commit of the merge queue, completed with what the pull requests have. */
export async function carryOver(env: GitHubAppEnv, group: MergeGroup): Promise<RunAttempt> {
  const commit = `${group.owner}/${group.repo}@${group.commitSha}`;
  let conclusion: CheckConclusion;
  let summary: string;
  try {
    const results = await retried(async () => {
      const found: Array<Awaited<ReturnType<typeof resultOf>>> = [];
      for (const number of await pullRequestsOf(env, group)) found.push(await resultOf(env, group, number));
      return found;
    });
    conclusion = WORST_FIRST.find((worst) => results.some((result) => result.conclusion === worst))!;
    summary = [
      'Nothing is tested again in a merge queue. This is what the visual checks of the pull requests said:',
      results.map(({ line }) => line).join('\n'),
      ...(conclusion === 'failure' || conclusion === 'action_required' ? ['Get the check of that pull request to pass, then add it to the merge queue again.'] : []),
    ].join('\n\n');
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    console.error(`[github-app] The merge group ${commit} has no result: ${why}`);
    conclusion = 'action_required';
    summary = `The results of the pull requests of this merge group could not be read: ${why}. Add the pull request to the merge queue again.`;
  }
  try {
    const payload = buildCheckRunPayload({ commitSha: group.commitSha, status: 'completed', conclusion, title: TITLES[conclusion], summary });
    const checkRunId = await createOnce(env, group, newBegunId(), payload);
    return { status: 200, body: { triggered: false, checkRunId, conclusion } };
  } catch (err) {
    // Without the check the queue merges nothing. It gives up after its time limit.
    const error = `GitHub did not create the check of the merge group (${err instanceof Error ? err.message : String(err)})`;
    console.error(`[github-app] ${commit}: ${error}`);
    return { status: 502, body: { triggered: false, error } };
  }
}
