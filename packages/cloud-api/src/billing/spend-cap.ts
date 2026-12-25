/**
 * Spend-cap orchestration (Task 15.7).
 *
 * Two ratios matter: 80% (yellow warning) and 95% (red critical). We email
 * once per tier per month so a user near the cap doesn't get re-spammed on
 * every run. State lives in `usage_alert_state`, for a team in `team_usage.alert_tier`.
 *
 * @module billing/spend-cap
 */

import { currentMonth, type Store, type User } from '../db/store.js';
import { highestPlanId, type Plan, type PlanId } from './plans.js';
import { sendUsageWarningEmail, type AlertEnv, type AlertDeliveryResult } from '../alerts/index.js';

/**
 * Recomputes the denormalized `users.plan` of these people from all teams they currently
 * own so cancelling or leaving one team never downgrades an owner who still
 * has another active paid team.
 *
 * Reads the teams again after writing: a plan that changed in between may have been
 * written before this older one.
 */
export async function syncUserPlanFromTeams(store: Store, ...userIds: string[]): Promise<void> {
  const written = new Map<string, PlanId>();
  for (;;) {
    const reads = await store.readPayers(userIds, [], currentMonth());
    const outdated = new Map<PlanId, string[]>();
    for (const id of userIds) {
      const plan = highestPlanId((await reads.listTeamsForUser(id)).filter((t) => t.role === 'owner').map((t) => t.plan));
      if (written.get(id) === plan) continue;
      written.set(id, plan);
      outdated.set(plan, [...(outdated.get(plan) ?? []), id]);
    }
    if (outdated.size === 0) return;
    for (const [plan, ids] of outdated) await store.updateUserPlan(ids, plan);
  }
}

/** The thresholds we alert at, in ascending order. */
export const SPEND_TIERS: Array<{ tier: 80 | 95; ratio: number }> = [
  { tier: 80, ratio: 0.8 },
  { tier: 95, ratio: 0.95 },
];

/**
 * Returns the highest tier `usedRuns` crosses given `runsLimit`, or 0 if
 * below 80%. Unlimited plans (`runsLimit == null`) always return 0.
 */
export function highestTierCrossed(usedRuns: number, runsLimit: number | null): 0 | 80 | 95 {
  if (runsLimit == null || runsLimit <= 0) return 0;
  const ratio = usedRuns / runsLimit;
  let highest: 0 | 80 | 95 = 0;
  for (const t of SPEND_TIERS) {
    if (ratio >= t.ratio) highest = t.tier;
  }
  return highest;
}

/** Result of a spend-cap evaluation. */
export interface SpendCapResult {
  reason: 'sent' | 'unchanged' | 'unlimited' | 'no-email';
  tier: 0 | 80 | 95;
  delivery?: AlertDeliveryResult;
}

/**
 * Evaluates the user's current usage against the plan limit, and — if a new
 * tier (80 or 95) has been crossed since the last email — sends a warning
 * email. Persists the highest tier alerted to `usage_alert_state` so
 * subsequent calls in the same month are idempotent at that tier.
 */
export async function evaluateSpendCap(
  env: AlertEnv,
  store: Store,
  user: User,
  plan: Plan,
  month: string,
  now: Date = new Date(),
  fetchImpl: typeof fetch = fetch,
  teamId?: string,
): Promise<SpendCapResult> {
  const limit = plan.limits.runsPerMonth;
  if (limit == null) return { reason: 'unlimited', tier: 0 };

  const runsCount =
    teamId && plan.id !== 'free'
      ? (await store.getTeamUsage(teamId, month)).runsCount
      : (await store.getUsage(user.id, month)).runsCount;
  const tier = highestTierCrossed(runsCount, limit);
  if (tier === 0) return { reason: 'unchanged', tier: 0 };
  const usage = { plan: plan.name, tier, used: runsCount, limit };

  if (teamId && plan.id !== 'free') {
    // The pool is the team's, so its owners hear about it, once and not once per member.
    const members = await store.listMembers(teamId);
    const owners = await store.getUsers(members.filter((m) => m.role === 'owner').map((m) => m.userId));
    const emails = owners.flatMap((owner) => owner.email ?? []);
    const recipients = emails.length > 0 ? emails : user.email ? [user.email] : [];
    if (recipients.length === 0) return { reason: 'no-email', tier };
    if (!(await store.claimTeamUsageWarning(teamId, month, tier))) return { reason: 'unchanged', tier };
    const delivery = await sendUsageWarningEmail(env, recipients, usage, fetchImpl);
    if (!delivery.ok) await store.releaseTeamUsageWarning(teamId, month, tier);
    return { reason: 'sent', tier, delivery };
  }

  const state = await store.getUsageAlertState(user.id, month);
  if (state && state.lastTier >= tier) {
    // Already alerted at this (or a higher) tier this month — don't re-spam.
    return { reason: 'unchanged', tier };
  }

  if (!user.email) {
    // Persist the tier so we won't keep retrying when there's no inbox.
    await store.setUsageAlertState({ userId: user.id, month, lastTier: tier, lastAlertAt: now.toISOString() });
    return { reason: 'no-email', tier };
  }

  const delivery = await sendUsageWarningEmail(
    env,
    [user.email],
    usage,
    fetchImpl,
  );
  // One that did not go out is tried again with the next run.
  if (delivery.ok) {
    await store.setUsageAlertState({ userId: user.id, month, lastTier: tier, lastAlertAt: now.toISOString() });
  }
  return { reason: 'sent', tier, delivery };
}
