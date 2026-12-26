import { loadSibling } from '../cli/load-sibling.js';
import type { Reporter } from '../core/types.js';
import { CompositeReporter } from './composite.js';
import { ConsoleReporter } from './console.js';
import type * as GitHubPR from './github-pr.js';
import { JSONReporter } from './json.js';

export async function createReporter(format: string): Promise<Reporter> {
  let rp: Reporter;
  switch (format) {
    case 'json':
      rp = new JSONReporter(console.log);
      break;
    case 'console':
    default:
      rp = new ConsoleReporter();
      break;
  }

  const comment = await pullRequestComment();
  return comment ? new CompositeReporter([rp, comment]) : rp;
}

/** Says on the pull request that a run could not start, instead of what an earlier run found. */
export async function reportFailure(message: string): Promise<void> {
  await (await pullRequestComment())?.onFailure(message);
}

/** The comment on a pull request is in a file of its own, so that only a run that posts one loads it. */
async function pullRequestComment(): Promise<GitHubPR.GitHubPRReporter | undefined> {
  const isPullRequest = /^refs\/pull\/\d+\/(?:merge|head)$/.test(process.env.GITHUB_REF ?? '');
  if (process.env.GITHUB_ACTIONS !== 'true' || !process.env.GITHUB_TOKEN || !process.env.GITHUB_REPOSITORY || !isPullRequest) return undefined;
  const { GitHubPRReporter } = await loadSibling<typeof GitHubPR>('github-pr', 'report/github-pr');
  return new GitHubPRReporter();
}
