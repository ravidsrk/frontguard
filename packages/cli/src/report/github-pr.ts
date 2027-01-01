/**
 * GitHub PR comment reporter for Frontguard.
 *
 * Posts the result of a run on the pull request, and updates that comment on
 * the next run. `pr-comment.ts` writes the text.
 *
 * @module report/github-pr
 */

import type { Reporter, PipelineStage, RunResult } from '../core/types.js';
import { logger } from '../utils/logger.js';
import { redact } from '../utils/redact.js';
import { commentMarker, renderComment, renderFailure } from './pr-comment.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const MAX_COMMENT_PAGES = 10;
const TRUSTED_BOT_LOGINS = new Set([
  'github-actions[bot]',
  'frontguard[bot]',
  'frontguard-bot[bot]',
]);
const DEFAULT_GITHUB_API = 'https://api.github.com';
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;

const FORKS = 'https://frontguard.dev/docs/guides/github-actions#pull-requests-from-forks';

/** A request that GitHub did not accept. */
class GitHubApiError extends Error {
  constructor(readonly status: number, reason: string) {
    super(`GitHub answered: ${reason} (${status}).`);
  }
}

async function apiError(response: Response): Promise<GitHubApiError> {
  const body = await response.text();
  let reason: unknown;
  try {
    reason = (JSON.parse(body) as { message?: unknown }).message;
  } catch {
    // A proxy may answer with a web page.
  }
  return new GitHubApiError(response.status, String(reason ?? (response.statusText || body)).slice(0, 300));
}

// ---------------------------------------------------------------------------
// GitHub PR Reporter
// ---------------------------------------------------------------------------

export class GitHubPRReporter implements Reporter {
  readonly needsResult = true;
  private owner: string;
  private repo: string;
  private prNumber: number;
  private requestTimeoutMs: number;
  private apiUrl: string;
  private commentKey: string | undefined;

  constructor(options?: {
    owner?: string;
    repo?: string;
    prNumber?: number;
    requestTimeoutMs?: number;
    apiUrl?: string;
    /** Keeps the comments of several jobs on one pull request apart. */
    commentKey?: string;
  }) {
    this.owner = options?.owner ?? '';
    this.repo = options?.repo ?? '';
    this.prNumber = options?.prNumber ?? 0;
    this.commentKey = options?.commentKey ?? process.env.FRONTGUARD_COMMENT_KEY;
    this.requestTimeoutMs = options?.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.apiUrl = (
      options?.apiUrl ?? process.env.GITHUB_API_URL ?? DEFAULT_GITHUB_API
    ).replace(/\/+$/, '');

    // Auto-detect from GitHub Actions environment
    if (!this.owner || !this.repo) {
      const repository = process.env.GITHUB_REPOSITORY ?? '';
      const parts = repository.split('/');
      if (parts.length === 2) {
        this.owner = parts[0];
        this.repo = parts[1];
      }
    }

    if (!this.prNumber) {
      // GITHUB_REF format: refs/pull/123/merge
      const ref = process.env.GITHUB_REF ?? '';
      const match = ref.match(/refs\/pull\/(\d+)/);
      if (match) {
        this.prNumber = parseInt(match[1], 10);
      }
    }
  }

  // -----------------------------------------------------------------------
  // Reporter Interface (stage callbacks are no-ops for PR reporter)
  // -----------------------------------------------------------------------

  onStageStart(_stage: PipelineStage, _detail?: string): void {}
  onStageProgress(_stage: PipelineStage, _current: number, _total: number, _detail?: string): void {}
  onStageComplete(_stage: PipelineStage, _detail?: string): void {}

  onError(error: Error): void {
    logger.error(`GitHub PR reporter error: ${redact(error.message)}`);
  }

  async onComplete(result: RunResult): Promise<void> {
    await this.tryTo(() => this.postComment(this.generateComment(result)));
  }

  /** Replaces the comment of an earlier run when this one could not start. Without one, the red check says enough. */
  async onFailure(message: string): Promise<void> {
    await this.tryTo(() => this.postComment(renderFailure(message, this.commentKey), true));
  }

  private async tryTo(post: () => Promise<void>): Promise<void> {
    try {
      await post();
    } catch (err) {
      const lines = [`No comment on the pull request. ${redact(err instanceof Error ? err.message : String(err))}`];
      if (err instanceof GitHubApiError && (err.status === 403 || err.status === 404) && !/rate limit/i.test(err.message)) {
        lines.push(`That is normal for a fork. Otherwise, the workflow needs pull-requests: write. More: ${FORKS}`);
      }
      logger.warn([...lines, 'The result of this run stays the same.'].join('\n    '));
    }
  }

  /** The comment as Markdown. */
  generateComment(result: RunResult): string {
    return renderComment(result, this.commentKey);
  }

  // -----------------------------------------------------------------------
  // GitHub API — Post / Update Comment
  // -----------------------------------------------------------------------

  async postComment(markdown: string, onlyReplace = false): Promise<void> {
    const token = process.env.GITHUB_TOKEN;

    if (!token) {
      logger.warn(
        'GITHUB_TOKEN not set — cannot post PR comment. ' +
        'Set the GITHUB_TOKEN environment variable to enable PR comments.'
      );
      return;
    }

    if (!this.owner || !this.repo || !this.prNumber) {
      logger.warn(
        'Cannot determine GitHub repository or PR number. ' +
        'Ensure GITHUB_REPOSITORY and GITHUB_REF environment variables are set, ' +
        'or pass owner/repo/prNumber to the reporter constructor.'
      );
      return;
    }

    const headers: Record<string, string> = {
      'Accept': 'application/vnd.github.v3+json',
      'Authorization': `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
    };

    const existingId = await this.findExistingComment(headers);
    if (existingId) {
      await this.updateComment(existingId, markdown, headers);
      logger.info('Updated the comment on the pull request');
    } else if (!onlyReplace) {
      await this.createComment(markdown, headers);
      logger.info('Commented on the pull request');
    }
  }

  private async findExistingComment(headers: Record<string, string>): Promise<number | null> {
    const marker = commentMarker(this.commentKey);
    let authenticatedLogin: string | null | undefined;
    const getAuthenticatedLogin = async (): Promise<string | null> => {
      if (authenticatedLogin !== undefined) return authenticatedLogin;
      try {
        const res = await fetch(`${this.apiUrl}/user`, {
          headers,
          signal: AbortSignal.timeout(this.requestTimeoutMs),
        });
        if (!res.ok) {
          authenticatedLogin = null;
          return null;
        }
        const data = (await res.json()) as { login?: unknown };
        authenticatedLogin = typeof data.login === 'string' ? data.login.toLowerCase() : null;
        return authenticatedLogin;
      } catch {
        authenticatedLogin = null;
        return null;
      }
    };

    for (let page = 1; page <= MAX_COMMENT_PAGES; page += 1) {
      const url = `${this.apiUrl}/repos/${this.owner}/${this.repo}/issues/${this.prNumber}/comments?per_page=100&page=${page}`;
      const response = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });

      if (!response.ok) throw await apiError(response);

      const comments = (await response.json()) as Array<{
        id: number;
        body?: string;
        user?: { login?: string; type?: string } | null;
      }>;
      for (const comment of comments) {
        if (!comment.body?.includes(marker)) continue;
        const login = comment.user?.login?.toLowerCase();
        if (!login) continue;
        if (TRUSTED_BOT_LOGINS.has(login)) {
          return comment.id;
        }
        const me = await getAuthenticatedLogin();
        if (me !== null && login === me) {
          return comment.id;
        }
      }

      if (comments.length < 100) return null;
    }
    return null;
  }

  private async createComment(body: string, headers: Record<string, string>): Promise<void> {
    const url = `${this.apiUrl}/repos/${this.owner}/${this.repo}/issues/${this.prNumber}/comments`;

    const response = await fetch(url, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ body }),
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });

    if (!response.ok) throw await apiError(response);
  }

  private async updateComment(commentId: number, body: string, headers: Record<string, string>): Promise<void> {
    const url = `${this.apiUrl}/repos/${this.owner}/${this.repo}/issues/comments/${commentId}`;

    const response = await fetch(url, {
      method: 'PATCH',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ body }),
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });

    if (!response.ok) throw await apiError(response);
  }
}
