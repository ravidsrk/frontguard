/**
 * How much of a plan is used.
 *
 * @module billing/usage
 */

import { currentMonth, type Store, type User } from '../db/store.js';
import { can, type PayerReads, type Team } from '../db/teams.js';
import { getPlan, hasFeature, highestPlanId, type Plan } from './plans.js';

/** The paid teams the user may run tests for. */
async function paidTeamsOf(store: Pick<PayerReads, 'listTeamsForUser'>, userId: string): Promise<Team[]> {
  return (await store.listTeamsForUser(userId)).filter(
    (team) => getPlan(team.plan).id !== 'free' && can(team.role, 'run_tests'),
  );
}

/**
 * The teams that may pay for a run that names none. Only a user with a paid plan of their own
 * has any: everybody else uses their personal quota until they name a team.
 */
export async function listBillableTeams(store: Pick<PayerReads, 'listTeamsForUser'>, user: Pick<User, 'id' | 'plan'>): Promise<Team[]> {
  return getPlan(user.plan).id === 'free' ? [] : paidTeamsOf(store, user.id);
}

/**
 * The team that pays for what a user does on their own, such as a monitor without a project: the
 * best paid team they own, then the oldest. Never the team of somebody else, who did not ask for it.
 */
export async function ownPaidTeam(store: Pick<PayerReads, 'listTeamsForUser'>, user: Pick<User, 'id' | 'plan'> | null): Promise<Team | null> {
  const teams = user ? (await store.listTeamsForUser(user.id)).filter((team) => team.role === 'owner') : [];
  const best = highestPlanId(teams.map((team) => team.plan));
  return best === 'free' ? null : teams.find((team) => getPlan(team.plan).id === best)!;
}

/**
 * The team that pays for a run or an upload that names none, or the answer that asks for one.
 * Integrations often do not know the team. With one paid team there is no doubt.
 */
export async function teamThatPays(
  store: Store,
  user: User,
  what: string,
): Promise<{ team?: Team; question?: { error: string; reason: string; teams?: unknown } }> {
  const teams = await listBillableTeams(store, user);
  if (teams.length === 1) return { team: teams[0] };
  const plan = getPlan(user.plan);
  if (plan.id === 'free') return {};
  const named = await teamsToName(store, user.id, '');
  return {
    question: {
      error: `${what}${named.hint}`,
      reason: `The ${plan.name} plan is paid per team, and it is not set which team pays.`,
      teams: named.teams,
    },
  };
}

/** For a run that was refused without a team: the paid teams it could name, and how, to go after the reason. */
export async function teamsToName(
  store: Store,
  userId: string,
  how: string,
): Promise<{ hint: string; teams?: Array<Pick<Team, 'id' | 'name' | 'plan'>> }> {
  const teams = (await paidTeamsOf(store, userId)).map(({ id, name, plan }) => ({ id, name, plan }));
  const [first] = teams;
  if (!first) return { hint: '' };
  const hint =
    teams.length === 1
      ? ` To use the ${getPlan(first.plan).name} plan of ${first.name}, add ?teamId=${first.id}${how}.`
      : ` Name the team that pays: ${teams.map(({ id, name }) => `${name} (?teamId=${id})`).join(', ')}.`;
  return { hint, teams };
}

/** For a person whose own plan has no monitoring: whom to ask, when a team of theirs has it. */
export async function whoCanMonitor(store: Store, userId: string): Promise<string> {
  const team = (await paidTeamsOf(store, userId)).find((t) => hasFeature(getPlan(t.plan), 'productionMonitoring'));
  return team ? ` A monitor uses the plan of the person who adds it, so ask an owner of ${team.name} to add it.` : '';
}

/**
 * The plan of `team`, or without one the plan that runs without a team use, and what counts
 * against it this month: the pool of a paid team, or else the user's own runs. `null` is the user's own.
 */
export async function usageOfPlan(
  store: Store,
  userId: string,
  team?: Team | null,
): Promise<{ plan: Plan; runs: number; screenshots: number; teamId?: string }> {
  const { plan, teamId } = await planThatPays(store, userId, team);
  const month = currentMonth();
  const usage = teamId ? await store.getTeamUsage(teamId, month) : await store.getUsage(userId, month);
  return { plan, runs: usage.runsCount, screenshots: usage.screenshotsCount, teamId };
}

/** The same without what is used. */
export async function planThatPays(
  store: Pick<PayerReads, 'getUser' | 'listTeamsForUser'>,
  userId: string,
  team?: Team | null,
): Promise<{ plan: Plan; teamId?: string }> {
  const user = team ? null : await store.getUser(userId);
  let paying = team;
  if (user && team === undefined) {
    const teams = await listBillableTeams(store, user);
    paying = teams.length === 1 ? teams[0] : await ownPaidTeam(store, user);
  }
  const plan = getPlan(paying ? paying.plan : user?.plan);
  return { plan, teamId: paying && plan.id !== 'free' ? paying.id : undefined };
}
