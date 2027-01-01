/**
 * Bindings of the GitHub App worker, and the credentials they hold.
 *
 * @module env
 */

import { timingSafeEqual } from './webhook.js';
import { createAppJwt, getInstallationToken, getRepo, getRepoInstallation } from './github-api.js';

/** Minimal KV binding (Cloudflare Workers KV or compatible test stub). */
export interface KVNamespace {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete?(key: string): Promise<void>;
  list?(options: { prefix: string; cursor?: string }): Promise<{
    keys: Array<{ name: string }>;
    list_complete: boolean;
    cursor?: string;
  }>;
}

export interface GitHubAppEnv {
  GITHUB_WEBHOOK_SECRET?: string;
  GITHUB_APP_ID?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
  FRONTGUARD_API_URL?: string;
  /**
   * API key for explicit single-tenant self-hosted deployments. Only used when
   * `FRONTGUARD_SINGLE_TENANT_INSTALLATION_ID` matches the webhook's
   * `installation.id` so a single key is never shared across untrusted tenants.
   */
  FRONTGUARD_API_KEY?: string;
  /**
   * Explicit single-tenant installation ID bound to `FRONTGUARD_API_KEY`.
   */
  FRONTGUARD_SINGLE_TENANT_INSTALLATION_ID?: string;
  /** Optional team that runs with `FRONTGUARD_API_KEY` are billed to. */
  FRONTGUARD_TEAM_ID?: string;
  /**
   * Optional JSON map of `{ "<installationId>": "<apiKey>" }`, or of
   * `{ "<installationId>": { "apiKey": "...", "teamId": "..." } }`, for
   * multi-tenant per-installation credentials when KV is not used.
   */
  FRONTGUARD_INSTALLATION_KEYS?: string;
  /**
   * Shared service-to-service secret exchanged with the Cloud API:
   * - Sent on `POST /v1/run` as `X-Frontguard-Callback-Secret` so Cloud API
   *   accepts `checkRunId` / `installationId` linkage only from `github-app`.
   * - Verified on `POST /runs/:checkRunId/complete` as `Authorization: Bearer`.
   */
  FRONTGUARD_CALLBACK_SECRET?: string;
  /**
   * Optional URL template used when no provider (Vercel/Netlify/Cloudflare)
   * event has been observed yet for the PR's head commit. Supports `{owner}`,
   * `{repo}`, `{prNumber}`, `{commitSha}`, `{commitShortSha}`, and `{branch}`.
   */
  FRONTGUARD_PREVIEW_URL_TEMPLATE?: string;
  /**
   * Which preview to test when several projects deploy the same commit: the name of the
   * deployment environment or the host, with `*` for any text. `previewMatch` in the
   * configuration of a repository goes before it.
   */
  FRONTGUARD_PREVIEW_MATCH?: string;
  /**
   * Set to `"true"` to opt into running checks on fork PRs. Disabled by default.
   */
  FRONTGUARD_ALLOW_FORK_PRS?: string;
  /**
   * Optional Workers KV namespace for durable preview-URL cache, pending PRs,
   * Check Run bindings, and per-installation credentials
   * (`installation:<id>:credentials`, `{ "apiKey": "...", "teamId": "..." }`).
   * Without it a pull request that waits for its preview is only remembered
   * by the isolate that received it.
   */
  KV?: KVNamespace;
}

/** Whose Frontguard quota an installation uses. */
export interface Credential {
  apiKey: string;
  /** Needed when the key's owner belongs to several paid teams, or uses the paid team of somebody else. */
  teamId?: string;
}

/** Instead of a credential: there is an entry, but no key can be read from it. */
export const UNREADABLE = 'unreadable';

function toCredential(value: unknown): Credential | null {
  const { apiKey, teamId } = (value ?? {}) as { apiKey?: unknown; teamId?: unknown };
  if (typeof apiKey !== 'string' || !apiKey.trim()) return null;
  return { apiKey: apiKey.trim(), teamId: typeof teamId === 'string' && teamId.trim() ? teamId.trim() : undefined };
}

/**
 * Resolves the Frontguard Cloud API credential for a specific GitHub App
 * installation. Never shares a global `FRONTGUARD_API_KEY` across arbitrary
 * installations unless `FRONTGUARD_SINGLE_TENANT_INSTALLATION_ID` explicitly
 * pins the deployment to that single installation. `null` means that no key is set up.
 */
export async function resolveInstallationCredential(
  env: GitHubAppEnv,
  installationId: number | undefined,
): Promise<Credential | typeof UNREADABLE | null> {
  if (installationId == null || !Number.isSafeInteger(installationId) || installationId <= 0) {
    return null;
  }
  const idKey = String(installationId);
  let isDamaged = false;

  if (env.KV) {
    const raw = await env.KV.get(`installation:${idKey}:credentials`);
    if (raw) {
      try {
        const credential = toCredential(JSON.parse(raw));
        if (credential) return credential;
        isDamaged = true;
      } catch {
        // Fail closed on corrupt credential record.
        return UNREADABLE;
      }
    }
  }

  if (env.FRONTGUARD_INSTALLATION_KEYS) {
    try {
      const map = JSON.parse(env.FRONTGUARD_INSTALLATION_KEYS) as Record<string, unknown>;
      if (map && typeof map === 'object') {
        const candidate = map[idKey];
        const credential = toCredential(typeof candidate === 'string' ? { apiKey: candidate } : candidate);
        if (credential) return credential;
        isDamaged ||= candidate !== undefined;
      }
    } catch {
      return UNREADABLE;
    }
  }

  if (
    env.FRONTGUARD_API_KEY &&
    env.FRONTGUARD_SINGLE_TENANT_INSTALLATION_ID &&
    timingSafeEqual(idKey, env.FRONTGUARD_SINGLE_TENANT_INSTALLATION_ID.trim())
  ) {
    return { apiKey: env.FRONTGUARD_API_KEY, teamId: env.FRONTGUARD_TEAM_ID?.trim() || undefined };
  }

  return isDamaged ? UNREADABLE : null;
}

function appJwt(env: GitHubAppEnv): Promise<string> {
  if (!env.GITHUB_APP_ID || !env.GITHUB_APP_PRIVATE_KEY) throw new Error('GitHub App credentials not configured');
  return createAppJwt(env.GITHUB_APP_ID, env.GITHUB_APP_PRIVATE_KEY);
}

/** Mints an installation token from app credentials. Throws if not configured. */
export const installationToken = async (env: GitHubAppEnv, installationId: number): Promise<string> =>
  getInstallationToken(await appJwt(env), installationId);

/** The installation and the name that a repository has now, if it has moved to another installation. */
export async function movedTo(
  env: GitHubAppEnv,
  { owner, repo, installationId }: { owner: string; repo: string; installationId: number },
): Promise<{ owner: string; repo: string; installationId: number } | undefined> {
  const id = await getRepoInstallation(await appJwt(env), owner, repo);
  if (id === undefined || id === installationId) return undefined;
  const now = await getRepo(await installationToken(env, id), `${owner}/${repo}`);
  return { owner: now.owner, repo: now.name, installationId: id };
}
