/**
 * How much of a plan is used.
 *
 * @module billing/usage
 */

import { currentMonth, type Store } from '../db/store.js';
import type { Team } from '../db/teams.js';
import { getPlan, highestPlanId, type Plan } from './plans.js';

/**
 * The plan of `team`, or without one the best plan of the user and their teams, and what counts
 * against it this month: the pool of a paid team, or else the user's own runs.
 */
export async function usageOfPlan(
  store: Store,
  userId: string,
  team?: Team | null,
): Promise<{ plan: Plan; runs: number; screenshots: number }> {
  let paying = team;
  if (!team) {
    const teams = await store.listTeamsForUser(userId);
    const best = highestPlanId(teams.map((t) => t.plan));
    paying = teams.find((t) => getPlan(t.plan).id === best);
  }
  const plan = getPlan(paying?.plan);
  const month = currentMonth();
  if (paying && plan.id !== 'free') {
    const pool = await store.getTeamUsage(paying.id, month);
    return { plan, runs: pool.runsCount, screenshots: pool.screenshotsCount };
  }
  const own = await store.getUsage(userId, month);
  return {
    plan: team ? plan : getPlan((await store.getUser(userId))?.plan),
    runs: own.runsCount,
    screenshots: own.screenshotsCount,
  };
}
