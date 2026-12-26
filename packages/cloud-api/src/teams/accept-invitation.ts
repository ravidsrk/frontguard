/**
 * Joining a team with an invitation, from the API and from the dashboard.
 *
 * @module teams/accept-invitation
 */

import { checkLimit, getPlan } from '../billing/plans.js';
import { count } from '../count.js';
import type { Store } from '../db/store.js';
import type { Team, TeamInvitation, TeamRole } from '../db/teams.js';
import { invitationIsExpired, userMatchesInvitation } from './invitation-match.js';

/** `isIn`: this person has accepted the invitation before, and is in the team. */
type Refusal = { ok: false; status: 402 | 403 | 404 | 409; error: string; isIn?: { team: string; role: TeamRole } };

/** Finds an open invitation for this user, or says why there is none. */
export async function findInvitation(
  store: Store,
  userId: string,
  token: string,
): Promise<{ ok: true; invitation: TeamInvitation; team: Team } | Refusal> {
  const invitation = await store.getInvitationByToken(token);
  const team = invitation && (await store.getTeam(invitation.teamId));
  if (!invitation || !team) return { ok: false, status: 404, error: 'Invalid or already-accepted invitation' };
  if (invitation.acceptedAt) return alreadyAccepted(store, userId, invitation, team);
  if (invitationIsExpired(invitation)) return { ok: false, status: 404, error: 'Invitation expired' };
  if (!userMatchesInvitation(await store.getUser(userId), invitation)) {
    return { ok: false, status: 403, error: 'Invitation is not for this user' };
  }
  return { ok: true, invitation, team };
}

async function alreadyAccepted(store: Store, userId: string, invitation: TeamInvitation, team: Team): Promise<Refusal> {
  const member = userMatchesInvitation(await store.getUser(userId), invitation) && (await store.getMember(team.id, userId));
  return { ok: false, status: 404, error: 'Invalid or already-accepted invitation', ...(member ? { isIn: { team: team.name, role: member.role } } : {}) };
}

/** Adds the user to the team and uses up the invitation, both or neither. */
export async function acceptInvitation(
  store: Store,
  userId: string,
  token: string,
): Promise<{ ok: true; team: Team; role: TeamRole } | Refusal> {
  if (await store.accountWritesClosed(userId)) {
    return { ok: false, status: 409, error: 'Account erasure in progress' };
  }
  const found = await findInvitation(store, userId, token);
  if (!found.ok) return found;
  const { team, invitation } = found;

  // The plan may have changed since the invitation was sent.
  const plan = getPlan(team.plan);
  const members = await store.listMembers(team.id);
  if (!members.some((m) => m.userId === userId) && !checkLimit(plan, 'teamMembers', members.length).allowed) {
    return {
      ok: false,
      status: 402,
      error: `The ${plan.name} plan has room for ${count(plan.limits.teamMembers!, 'member')}, and the team is full.`,
    };
  }

  const now = new Date().toISOString();
  const joined = await store.acceptInvitation(token, now, { userId, memberLimit: plan.limits.teamMembers });
  const member = joined && (await store.getMember(team.id, userId));
  if (!member) return alreadyAccepted(store, userId, invitation, team);

  await store
    .recordActivity({
      id: crypto.randomUUID(),
      teamId: team.id,
      userId,
      action: 'member.joined',
      target: userId,
      metadata: JSON.stringify({
        role: member.role,
        ...(member.role !== invitation.role ? { note: 'kept existing higher role' } : {}),
      }),
      createdAt: now,
    })
    .catch((err: unknown) => console.warn('[teams] activity was not recorded', err));
  return { ok: true, team, role: member.role };
}
