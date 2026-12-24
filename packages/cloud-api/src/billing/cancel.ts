/**
 * Ends paid subscriptions before the team they belong to is deleted. Otherwise
 * Stripe would keep charging for a team that nobody can manage any more.
 *
 * @module billing/cancel
 */

import { erasureBlockedBySoleOwnership } from '../db/account-erasure.js';
import type { Store } from '../db/store.js';
import type { Team } from '../db/teams.js';
import { cancelSubscription } from './stripe.js';

/** Returns why the team must stay, or undefined when nothing is being charged any more. */
export async function endTeamSubscription(
  env: { STRIPE_SECRET_KEY?: string } | undefined,
  team: Team,
  fetchImpl: typeof fetch = fetch,
): Promise<string | undefined> {
  if (!team.stripeSubscriptionId) return undefined;
  if (!env?.STRIPE_SECRET_KEY) {
    return `Team "${team.name}" has a paid subscription and billing is not configured here. Cancel it at Stripe first.`;
  }
  try {
    await cancelSubscription(env.STRIPE_SECRET_KEY, team.stripeSubscriptionId, fetchImpl);
    return undefined;
  } catch (err) {
    console.error(`[billing] subscription of team ${team.id} was not cancelled`, err);
    return `The subscription of team "${team.name}" could not be cancelled, so nothing was deleted. Try again later.`;
  }
}

/** The same for every team that erasing this account would delete. */
export async function endSubscriptionsBeforeErasure(
  env: { STRIPE_SECRET_KEY?: string } | undefined,
  store: Store,
  userId: string,
): Promise<string | undefined> {
  const teams = await store.listTeamsForUser(userId);
  const members = (await Promise.all(teams.map((team) => store.listMembers(team.id)))).flat();
  // The erasure will be refused, so nothing may be cancelled for it.
  if (erasureBlockedBySoleOwnership(userId, members)) return undefined;
  for (const team of teams) {
    if (members.some((m) => m.teamId === team.id && m.userId !== userId)) continue;
    const blocked = await endTeamSubscription(env, team);
    if (blocked) return blocked;
  }
  return undefined;
}
