/**
 * Whose Frontguard quota a Vercel installation uses.
 *
 * Anybody can install the integration, so one API key is never shared between
 * installations.
 *
 * @module credentials
 */

import type { KVNamespace } from './handler.js';

export interface Credential {
  apiKey: string;
  /** Frontguard team. Needed only when the key's owner belongs to several paid teams. */
  teamId?: string;
}

export interface CredentialEnv {
  KV?: KVNamespace;
  FRONTGUARD_INSTALLATION_KEYS?: string;
  FRONTGUARD_API_KEY?: string;
  FRONTGUARD_TEAM_ID?: string;
  FRONTGUARD_SINGLE_TENANT_VERCEL_ID?: string;
}

/** What Vercel says about the owner of an event. */
export interface VercelOwner {
  configurationId?: string | null;
  teamId?: string | null;
  userId?: string | null;
}

function toCredential(value: unknown): Credential | null {
  const { apiKey, teamId } = (typeof value === 'string' ? { apiKey: value } : (value ?? {})) as Record<string, unknown>;
  if (typeof apiKey !== 'string' || !apiKey.trim()) return null;
  return { apiKey: apiKey.trim(), teamId: typeof teamId === 'string' && teamId.trim() ? teamId.trim() : undefined };
}

/**
 * Looks for the installation or its owner in KV (`credentials:<id>`), then in
 * `FRONTGUARD_INSTALLATION_KEYS`, then takes `FRONTGUARD_API_KEY` for the one
 * owner the deployment is pinned to. A record that cannot be read means no.
 */
export async function resolveCredential(env: CredentialEnv, owner: VercelOwner): Promise<Credential | null> {
  // In a team, the user is only whoever deployed. Their own key is not the team's.
  const ids = [owner.configurationId, owner.teamId || owner.userId].filter((id): id is string => Boolean(id));
  try {
    const keys = JSON.parse(env.FRONTGUARD_INSTALLATION_KEYS || '{}') as Record<string, unknown>;
    for (const id of ids) {
      const stored = await env.KV?.get(`credentials:${id}`);
      if (stored) return toCredential(JSON.parse(stored));
      if (Object.hasOwn(keys, id)) return toCredential(keys[id]);
    }
  } catch {
    console.error('[vercel] The credentials of an installation are not valid JSON');
    return null;
  }
  const pinned = env.FRONTGUARD_SINGLE_TENANT_VERCEL_ID?.trim();
  if (!pinned || !ids.includes(pinned)) return null;
  return toCredential({ apiKey: env.FRONTGUARD_API_KEY, teamId: env.FRONTGUARD_TEAM_ID });
}
