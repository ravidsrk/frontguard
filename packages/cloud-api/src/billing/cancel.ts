/**
 * Ends paid subscriptions before the team they belong to is deleted. Otherwise
 * Stripe would keep charging for a team that nobody can manage any more.
 *
 * @module billing/cancel
 */

import { erasureBlockedBySoleOwnership } from '../db/account-erasure.js';
import type { Store } from '../db/store.js';
import type { Team } from '../db/teams.js';
import { cancelSubscription, expireCheckoutSessions, findSubscriptions, getSubscription, hasEnded, SubscriptionNotShownError } from './stripe.js';

/** Subscriptions of deleted teams that are ended at a time. */
const LATE_SUBSCRIPTIONS = 5;

type StripeEnv = { STRIPE_SECRET_KEY?: string } | undefined;

/** Why the subscription of a team cannot be cancelled from here, which is known before anything is deleted. */
export const cannotCancel = (env: StripeEnv, team: Team): string | undefined =>
  team.stripeSubscriptionId && !env?.STRIPE_SECRET_KEY
    ? `Team "${team.name}" has a paid subscription and billing is not configured here. Cancel it at Stripe first.`
    : undefined;

type What = 'team' | 'account';

/** Why the `what` stays. Trying again cannot help when the key is not the one that the subscription was paid with. */
function whyKept(err: unknown, team: Team, what: What, isWithoutImages = false): string {
  const images = isWithoutImages ? ' Its screenshots are deleted already.' : '';
  if (err instanceof SubscriptionNotShownError) {
    return `The ${what} still exists.${images} Stripe does not show the subscription of team "${team.name}" to the key set here. Set the key it was paid with, delete the ${what}, then change the key back.`;
  }
  return `The subscription of team "${team.name}" could not be cancelled, so the ${what} still exists.${images} Try again later. If that does not help, whoever runs this Frontguard has to check its STRIPE_SECRET_KEY, or cancel the subscription at Stripe.`;
}

/** Whether anybody has paid for a team yet, or began to. */
const hasPaid = (team: Team): boolean => Boolean(team.stripeSubscriptionId || team.stripeCustomerId);

/**
 * Why the subscriptions of the teams of an account cannot be cancelled, as far as Stripe tells without cancelling any. Asked
 * before the first image is deleted, because the account stays when one of them goes on.
 */
export async function whyNotCancellable(env: StripeEnv, teams: readonly Team[], fetchImpl: typeof fetch = fetch): Promise<string | undefined> {
  const problem = teams.map((team) => cannotCancel(env, team)).find(Boolean);
  const secretKey = env?.STRIPE_SECRET_KEY;
  if (problem || !secretKey) return problem;
  for (const team of teams.filter(hasPaid)) {
    try {
      if (!(await findSubscriptions(secretKey, team.id, fetchImpl))) throw new Error(`Stripe did not show the subscriptions of team ${team.id}`);
      const id = team.stripeSubscriptionId;
      if (id && !(await getSubscription(secretKey, id, fetchImpl))) throw new SubscriptionNotShownError(id);
    } catch (err) {
      console.error(`[billing] the subscription of team ${team.id} cannot be cancelled now`, err);
      return whyKept(err, team, 'account');
    }
  }
  return undefined;
}

/**
 * Cancels `known` and every other subscription of a team of this installation that has not ended. Two
 * checkouts can both have been paid, and a team is linked to one only. Returns the ids of those that
 * had not ended. Throws when one
 * was not cancelled, or with `mustFind` when Stripe does not show which there are.
 */
export async function cancelSubscriptionsOf(
  secretKey: string,
  store: Store,
  teamId: string,
  { known, mustFind = false, fetchImpl = fetch }: { known?: string; mustFind?: boolean; fetchImpl?: typeof fetch } = {},
): Promise<string[]> {
  const found = await findSubscriptions(secretKey, teamId, fetchImpl);
  if (!found && mustFind) throw new Error(`Stripe did not show the subscriptions of team ${teamId}`);
  const installation = await store.getInstallationId();
  const ours = (found ?? []).filter(({ metadata }) => (metadata?.installation ?? installation) === installation);
  const ended = ours.filter(hasEnded).map(({ id }) => id);
  const ids = [...new Set([...(known ? [known] : []), ...ours.map(({ id }) => id)])].filter((id) => !ended.includes(id));
  const cancelled: string[] = [];
  for (const id of ids) if (await cancelSubscription(secretKey, id, fetchImpl)) cancelled.push(id);
  return cancelled;
}

/**
 * Cancels the subscriptions of a team that is deleted next, and closes a
 * checkout that is still open. Returns why the `what` must stay, or undefined when nothing is being
 * charged any more.
 */
export async function endTeamSubscription(
  env: StripeEnv,
  store: Store,
  teamId: string,
  what: What = 'team',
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
  // Read now, because deleting the images of an account takes time in which somebody can finish a checkout.
  const team = await store.getTeam(teamId);
  if (!team) return undefined;
  const problem = cannotCancel(env, team);
  if (problem) return problem;
  // Without either, nobody has paid for this team yet.
  if (!env?.STRIPE_SECRET_KEY || !hasPaid(team)) return undefined;
  try {
    await cancelSubscriptionsOf(env.STRIPE_SECRET_KEY, store, teamId, { known: team.stripeSubscriptionId, mustFind: true, fetchImpl });
    // What the team is linked to when it is deleted was paid later.
    if (team.stripeSubscriptionId) await store.unlinkSubscription(teamId, team.stripeSubscriptionId);
    return undefined;
  } catch (err) {
    console.error(`[billing] subscription of team ${team.id} was not cancelled`, err);
    return whyKept(err, team, what, what === 'account');
  }
}

/** Ends what somebody paid for a team while it was being deleted. Its webhook came before the deletion, so no other event has to come. */
export async function endSubscriptionsOfDeletedTeams(env: StripeEnv, store: Store, fetchImpl: typeof fetch = fetch): Promise<void> {
  if (!env?.STRIPE_SECRET_KEY) return;
  for (const { teamId, subscriptionId } of await store.listSubscriptionsOfDeletedTeams(LATE_SUBSCRIPTIONS)) {
    try {
      if (await cancelSubscription(env.STRIPE_SECRET_KEY, subscriptionId, fetchImpl)) {
        console.error(`[billing] cancelled ${subscriptionId}: ${teamId} was deleted while somebody paid. Refund the payment at Stripe by hand.`);
      }
      await store.unlinkSubscription(teamId, subscriptionId);
    } catch (err) {
      console.error(`[billing] subscription ${subscriptionId} of a deleted team is cancelled at a later tick`, err);
    }
  }
}

/** The teams that erasing this account would delete. None when the erasure will be refused. */
export async function teamsErasedWith(store: Store, userId: string): Promise<Team[]> {
  const teams = await store.listTeamsForUser(userId);
  const members = await store.listMembers(...teams.map((team) => team.id));
  if (erasureBlockedBySoleOwnership(userId, members)) return [];
  return teams.filter((team) => !members.some((m) => m.teamId === team.id && m.userId !== userId));
}
