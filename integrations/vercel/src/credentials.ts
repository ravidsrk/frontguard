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
  /** Frontguard team. Needed when the key's owner belongs to several paid teams, or uses the paid team of somebody else. */
  teamId?: string;
  /** Frontguard project of every Vercel project that is not in `projects`. */
  projectId?: string;
  /** Frontguard projects by Vercel project id. */
  projects?: Record<string, string>;
}

/** The Frontguard project whose baselines the previews of a Vercel project are compared with. */
export function frontguardProject(credential: Credential, vercelProjectId?: string): string | undefined {
  const { projects, projectId } = credential;
  return vercelProjectId && projects && Object.hasOwn(projects, vercelProjectId) ? projects[vercelProjectId] : projectId;
}

export interface CredentialEnv {
  KV?: KVNamespace;
  FRONTGUARD_INSTALLATION_KEYS?: string;
  FRONTGUARD_API_KEY?: string;
  FRONTGUARD_TEAM_ID?: string;
  FRONTGUARD_PROJECT_ID?: string;
  FRONTGUARD_SINGLE_TENANT_VERCEL_ID?: string;
}

/** What Vercel says about the owner of an event. */
export interface VercelOwner {
  configurationId?: string | null;
  teamId?: string | null;
  userId?: string | null;
}

const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);

/** Whether a setting is there, but not as text. */
const isDamaged = (value: unknown) => value != null && typeof value !== 'string';

/** Instead of a credential: there is an entry, but no key can be read from it, or not which projects it is for. */
export const UNREADABLE = 'unreadable';

function toCredential(value: unknown): Credential | null {
  const record = (typeof value === 'string' ? { apiKey: value } : (value ?? {})) as Record<string, unknown>;
  const apiKey = text(record.apiKey);
  if (!apiKey) return null;
  const named = record.projects ?? {};
  // Without the right project, a preview would be compared with other baselines or with none.
  if (isDamaged(record.projectId) || typeof named !== 'object' || Array.isArray(named) || Object.values(named).some(isDamaged)) return null;
  const projects = Object.entries(named).flatMap(([id, project]) => {
    const name = text(project);
    return name ? [[id, name]] : [];
  });
  return {
    apiKey,
    teamId: text(record.teamId),
    projectId: text(record.projectId),
    projects: Object.fromEntries(projects) as Record<string, string>,
  };
}

/**
 * Looks for the installation or its owner in KV (`credentials:<id>`), then in
 * `FRONTGUARD_INSTALLATION_KEYS`, then takes `FRONTGUARD_API_KEY` for the one
 * owner the deployment is pinned to. A damaged record is `UNREADABLE`, and
 * no other key is taken instead.
 * Throws when KV does not answer, so that Vercel sends the event again.
 */
export async function resolveCredential(env: CredentialEnv, owner: VercelOwner): Promise<Credential | typeof UNREADABLE | null> {
  // In a team, the user is only whoever deployed. Their own key is not the team's.
  const ids = [owner.configurationId, owner.teamId || owner.userId].filter((id): id is string => Boolean(id));
  const records = await Promise.all(ids.map((id) => env.KV?.get(`credentials:${id}`)));
  try {
    const keys = JSON.parse(env.FRONTGUARD_INSTALLATION_KEYS || '{}') as Record<string, unknown>;
    for (const [i, id] of ids.entries()) {
      const stored = records[i];
      if (stored) return toCredential(JSON.parse(stored)) ?? UNREADABLE;
      if (Object.hasOwn(keys, id)) return toCredential(keys[id]) ?? UNREADABLE;
    }
  } catch {
    console.error('[vercel] The credentials of an installation are not valid JSON');
    return UNREADABLE;
  }
  const pinned = env.FRONTGUARD_SINGLE_TENANT_VERCEL_ID?.trim();
  if (!pinned || !ids.includes(pinned)) return null;
  return toCredential({ apiKey: env.FRONTGUARD_API_KEY, teamId: env.FRONTGUARD_TEAM_ID, projectId: env.FRONTGUARD_PROJECT_ID });
}
