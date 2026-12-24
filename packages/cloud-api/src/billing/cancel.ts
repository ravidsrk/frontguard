/**
 * Ends paid subscriptions before the team they belong to is deleted. Otherwise
 * Stripe would keep charging for a team that nobody can manage any more.
 *
 * @module billing/cancel
 */

import { erasureBlockedBySoleOwnership } from '../db/account-erasure.js';
import type { Store } from '../db/store.js';
import type { Team } from '../db/teams.js';
import { cancelSubscription, expireCheckoutSessions } from './stripe.js';

type StripeEnv = { STRIPE_SECRET_KEY?: string } | undefined;

/** Why the subscription of a team cannot be cancelled from here, which is known before anything is deleted. */
export const cannotCancel = (env: StripeEnv, team: Team): string | undefined =>
  team.stripeSubscriptionId && !env?.STRIPE_SECRET_KEY
    ? `Team "${team.name}" has a paid subscription and billing is not configured here. Cancel it at Stripe first.`
    : undefined;

/**
 * Cancels the subscription of a team whose images are deleted and whose rows are next, and closes a
 * checkout that is still open. Returns why the `what` must stay, or undefined when nothing is being
 * charged any more.
 */
export async function endTeamSubscription(
  env: StripeEnv,
  store: Store,
  teamId: string,
  what: 'team' | 'account' = 'team',
  fetchImpl: typeof fetch = fetch,
): Promise<string | undefined> {
  if (env?.STRIPE_SECRET_KEY) {
    try {
      await expireCheckoutSessions(env.STRIPE_SECRET_KEY, teamId, fetchImpl);
    } catch (err) {
      // Paid this very moment, or no answer. The webhook cancels a subscription whose team is gone.
      console.error(`[billing] open checkouts of team ${teamId} were not closed`, err);
    }
  }
  // Read now, because deleting the images takes time in which somebody can finish a checkout.
  const team = await store.getTeam(teamId);
  if (!team) return undefined;
  const problem = cannotCancel(env, team);
  if (problem || !team.stripeSubscriptionId) return problem;
  try {
    await cancelSubscription(env!.STRIPE_SECRET_KEY!, team.stripeSubscriptionId, fetchImpl);
    return undefined;
  } catch (err) {
    console.error(`[billing] subscription of team ${team.id} was not cancelled`, err);
    return `The subscription of team "${team.name}" could not be cancelled, so the ${what} still exists. Its screenshots are deleted already. Try again later.`;
  }
}

/** The teams that erasing this account would delete. None when the erasure will be refused. */
export async function teamsErasedWith(store: Store, userId: string): Promise<Team[]> {
  const teams = await store.listTeamsForUser(userId);
  const members = (await Promise.all(teams.map((team) => store.listMembers(team.id)))).flat();
  if (erasureBlockedBySoleOwnership(userId, members)) return [];
  return teams.filter((team) => !members.some((m) => m.teamId === team.id && m.userId !== userId));
}
