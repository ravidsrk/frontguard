/**
 * The subscription of a team as it is at Stripe now.
 *
 * Stripe sends events in any order, several within one second, and says to read the object when the order
 * matters. So an event only says when to look. What it reports itself counts where the state of the
 * subscription does not say which plan was paid, and when Stripe does not let us read it.
 *
 * @module billing/subscription
 */

import type { Store } from '../db/store.js';
import type { Team } from '../db/teams.js';
import type { PlanId } from './plans.js';
import { findSubscriptions, getSubscription, isGivenUp, planOfSubscription, type BillingEvent, type StripeSubscription } from './stripe.js';

/** What a team has once an event was handled. */
export interface TeamBilling {
  plan: string;
  customerId?: string;
  subscriptionId?: string;
  /** Time of the newest event that changed the plan, for events whose order counts. */
  lastEventCreated: number;
}

/** `alsoCharged` is a second subscription of the team that costs money too. */
export type SettledEvent =
  | { outcome: 'applied' | 'duplicate'; plan: string; alsoCharged?: string }
  /** The team keeps the subscription it has. */
  | { outcome: 'other'; alsoCharged?: string }
  /** Stripe does not say, so the event has to do. */
  | { outcome: 'unknown' };

/** In the order in which a subscription is the one of the team, when there are several. */
type Kind = 'ended' | 'started' | 'unpaid' | 'late' | 'paid';
const RANK: Kind[] = ['ended', 'started', 'unpaid', 'late', 'paid'];
const KIND: Record<string, Kind | undefined> = {
  active: 'paid',
  trialing: 'paid',
  // Paid before, and the next payment is awaited. The plan stays what it was.
  past_due: 'late',
  paused: 'late',
  // The customer pays it in the portal. A second one next to it would charge twice.
  unpaid: 'unpaid',
  // The first payment is not done.
  incomplete: 'started',
  incomplete_expired: 'ended',
  canceled: 'ended',
};
const kindOf = (subscription: StripeSubscription): Kind => KIND[subscription.status] ?? 'late';
const rankOf = (subscription: StripeSubscription): number => RANK.indexOf(kindOf(subscription));

/** Paid, or money is owed for it. */
const isCharged = (subscription: StripeSubscription): boolean => ['paid', 'late', 'unpaid'].includes(kindOf(subscription));

/** The same one whatever the order: the one that is paid, and of several the first. */
const best = (subscriptions: StripeSubscription[]): StripeSubscription =>
  [...subscriptions].sort((a, b) => rankOf(b) - rankOf(a) || (a.created ?? 0) - (b.created ?? 0) || a.id.localeCompare(b.id))[0]!;

const MAX_TRIES = 5;

/**
 * Gives a team the plan and the subscription that it has at Stripe. Throws when Stripe does not answer, so that it
 * sends the event again.
 */
export async function settleSubscription(
  store: Store,
  secretKey: string,
  priceIds: Partial<Record<PlanId, string>>,
  teamId: string,
  event: BillingEvent & { subscriptionId: string },
  activity: Parameters<Store['applySubscription']>[4],
): Promise<SettledEvent> {
  for (let attempt = 0; attempt < MAX_TRIES; attempt++) {
    // Read before Stripe is asked. When another event is handled meanwhile, its answer can be the newer one.
    const version = await store.getTeamVersion(teamId);
    const team = await store.getTeam(teamId);
    if (version === null || !team) return { outcome: 'unknown' };
    const linked = team.stripeSubscriptionId;
    if (linked && linked !== event.subscriptionId && event.cancel) return { outcome: 'other' };

    const [found, current] = await Promise.all([
      getSubscription(secretKey, event.subscriptionId),
      linked && linked !== event.subscriptionId ? getSubscription(secretKey, linked) : undefined,
    ]);
    if (!found || (linked && linked !== event.subscriptionId && !current)) return { outcome: 'unknown' };
    // An end is final, even if the read is a moment behind.
    const asked = event.cancel ? { ...found, status: 'canceled' } : found;
    let chosen = best(current ? [current, asked] : [asked]);
    // Stripe can leave one `past_due` after the last try to charge it.
    if (['ended', 'unpaid'].includes(kindOf(chosen)) || (kindOf(chosen) === 'late' && event.plan === 'free')) {
      // Somebody can have paid in two checkouts. The other one goes on when this one ends or is not paid.
      const installation = await store.getInstallationId();
      const others = ((await findSubscriptions(secretKey, teamId)) ?? []).filter(
        ({ id, metadata }) => id !== asked.id && id !== current?.id && (metadata?.installation ?? installation) === installation,
      );
      // The search can be a minute behind.
      const read = await Promise.all(others.map(async ({ id }) => {
        const other = await getSubscription(secretKey, id);
        // Late for good is as good as unpaid, or the team gets a plan that nobody pays.
        return other && kindOf(other) === 'late' && (await isGivenUp(secretKey, id)) ? { ...other, status: 'unpaid' } : other;
      }));
      chosen = best([chosen, ...read.filter((other): other is StripeSubscription => other !== undefined && isCharged(other))]);
    }
    const second = chosen === asked ? current : asked;
    const alsoCharged = second && isCharged(second) ? second.id : undefined;
    if (chosen === current) return { outcome: 'other', alsoCharged };

    const next = nextBilling(team, event, chosen, planOfSubscription(chosen, priceIds));
    const outcome = await store.applySubscription(teamId, version, event, next, activity);
    if (outcome !== 'conflict') return { outcome, plan: next.plan, alsoCharged };
  }
  throw new Error(`The billing of team ${teamId} is changed by too many events at once`);
}

function nextBilling(team: Team, event: BillingEvent, subscription: StripeSubscription, plan: PlanId | undefined): TeamBilling {
  const kind = kindOf(subscription);
  const before = team.stripeLastEventCreated ?? 0;
  const next: TeamBilling = {
    plan: team.plan,
    customerId: subscription.customer ?? event.customerId ?? team.stripeCustomerId,
    subscriptionId: subscription.id,
    lastEventCreated: Math.max(before, event.plan ? (event.created ?? 0) : 0),
  };
  if (kind === 'ended') return { ...next, plan: 'free', subscriptionId: undefined };
  if (kind === 'unpaid') return { ...next, plan: 'free' };
  if (kind === 'paid' && plan) return { ...next, plan };
  // A checkout whose payment failed can be started again.
  if (kind === 'started') return { ...next, customerId: team.stripeCustomerId, subscriptionId: team.stripeSubscriptionId, lastEventCreated: before };
  // Another one takes the place of the one that ended, so the plan of that one is no measure.
  if (subscription.id !== event.subscriptionId) return { ...next, plan: plan ?? 'free' };
  // The state does not say which plan was paid, so the newest event that does decides.
  if (event.plan && subscription.id === event.subscriptionId && (event.created ?? before) >= before) next.plan = event.plan;
  return next;
}
