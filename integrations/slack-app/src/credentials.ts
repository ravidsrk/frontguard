/**
 * Whose Frontguard quota a Slack workspace uses.
 *
 * Anybody can install a distributed Slack app, so one API key is never shared
 * between workspaces.
 *
 * @module credentials
 */

import type { KVNamespace } from './storage.js';

export interface Credential {
  apiKey: string;
  /** Frontguard team. Needed when the key's owner belongs to several paid teams, or uses the paid team of somebody else. */
  teamId?: string;
}

export interface CredentialEnv {
  SLACK_TEAMS?: KVNamespace;
  FRONTGUARD_WORKSPACE_KEYS?: string;
  FRONTGUARD_API_KEY?: string;
  FRONTGUARD_TEAM_ID?: string;
  FRONTGUARD_SINGLE_TENANT_SLACK_TEAM_ID?: string;
}

/** Instead of a credential: there is an entry, but no key can be read from it. */
export const UNREADABLE = 'unreadable';

function toCredential(value: unknown): Credential | null {
  const { apiKey, teamId } = (typeof value === 'string' ? { apiKey: value } : (value ?? {})) as Record<string, unknown>;
  if (typeof apiKey !== 'string' || !apiKey.trim()) return null;
  return { apiKey: apiKey.trim(), teamId: typeof teamId === 'string' && teamId.trim() ? teamId.trim() : undefined };
}

/**
 * Looks in KV (`team:<Slack team>:credentials`), then in
 * `FRONTGUARD_WORKSPACE_KEYS`, then takes `FRONTGUARD_API_KEY` for the one
 * workspace the deployment is pinned to. A damaged record is `UNREADABLE`, and
 * no other key is taken instead.
 * Throws when KV does not answer, so that a caller can try again.
 */
export async function resolveCredential(env: CredentialEnv, slackTeamId: string): Promise<Credential | typeof UNREADABLE | null> {
  if (!slackTeamId) return null;
  const stored = await env.SLACK_TEAMS?.get(`team:${slackTeamId}:credentials`);
  try {
    if (stored) return toCredential(JSON.parse(stored)) ?? UNREADABLE;
    const keys = JSON.parse(env.FRONTGUARD_WORKSPACE_KEYS || '{}') as Record<string, unknown>;
    if (Object.hasOwn(keys, slackTeamId)) return toCredential(keys[slackTeamId]) ?? UNREADABLE;
  } catch {
    console.error(`[slack-app] The credentials of workspace ${slackTeamId} are not valid JSON`);
    return UNREADABLE;
  }
  if (env.FRONTGUARD_SINGLE_TENANT_SLACK_TEAM_ID?.trim() !== slackTeamId) return null;
  return toCredential({ apiKey: env.FRONTGUARD_API_KEY, teamId: env.FRONTGUARD_TEAM_ID });
}
