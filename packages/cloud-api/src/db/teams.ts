/**
 * Team workspace records and store contract (Task 8.1).
 *
 * Teams enable multi-user workspaces with role-based access:
 *   owner > admin > member > viewer
 *
 * Roles gate capabilities (see {@link can}). Baselines, projects, and usage are
 * scoped to a team.
 *
 * @module db/teams
 */

import type { Run } from '../types.js';
import type { ScreenshotRecord } from './store.js';

/** Team roles, highest privilege first. */
export type TeamRole = 'owner' | 'admin' | 'member' | 'viewer';

/** A team workspace. */
export interface Team {
  id: string;
  name: string;
  plan: string;
  stripeCustomerId?: string;
  stripeSubscriptionId?: string;
  /** Stripe Unix timestamp of the last applied billing event (ordering guard). */
  stripeLastEventCreated?: number;
  createdAt: string;
}

/** A team membership. */
export interface TeamMember {
  teamId: string;
  userId: string;
  role: TeamRole;
  /** Designated baseline reviewer flag. */
  reviewer?: boolean;
  createdAt: string;
}

/** A pending invitation. Invites carry either an email or a GitHub login. */
export interface TeamInvitation {
  id: string;
  teamId: string;
  /** Invitee email (nullable — one of email/githubLogin is required). */
  email?: string;
  /** Invitee GitHub login (alternative to email). */
  githubLogin?: string;
  role: TeamRole;
  token: string;
  createdAt: string;
  /** ISO timestamp after which the token is no longer valid (SEC-4). */
  expiresAt?: string;
  acceptedAt?: string;
}

/** A team project (shared baselines, config). */
export interface TeamProject {
  id: string;
  teamId: string;
  name: string;
  repoUrl?: string;
  config?: string;
  createdAt: string;
}

/** A baseline approval/rejection by a reviewer (review workflow). */
export interface BaselineApproval {
  id: string;
  runId: string;
  projectId?: string;
  reviewerUserId: string;
  status: 'approved' | 'rejected';
  comment?: string;
  createdAt: string;
}

/** A team activity feed entry. */
export interface TeamActivity {
  id: string;
  teamId: string;
  userId?: string;
  action: string;
  target?: string;
  /** JSON-serialised metadata blob. */
  metadata?: string;
  createdAt: string;
}

/** What says who pays for somebody, and how many minutes are used. */
export interface PayerReads {
  getUser(id: string): Promise<{ id: string; plan: string } | null>;
  getProjectById(id: string): Promise<TeamProject | null>;
  getTeam(id: string): Promise<Team | null>;
  listTeamsForUser(userId: string): Promise<Array<Team & { role: TeamRole }>>;
  getUsage(userId: string, month: string): Promise<{ sandboxMinutesUsed?: number }>;
  getTeamUsage(teamId: string, month: string): Promise<{ sandboxMinutesUsed?: number }>;
}

/**
 * Aggregated team usage for a month. `perMember` says what each member used of the pool of a
 * paid team. A free team has no pool, so there it is their personal usage.
 */
export interface TeamUsage {
  month: string;
  runsCount: number;
  screenshotsCount: number;
  sandboxMinutesUsed?: number;
  aiCallsUsed?: number;
  memberCount: number;
  perMember: Array<{ userId: string; runsCount: number; screenshotsCount: number }>;
}

/** Capabilities gated by role. */
export type Capability =
  | 'manage_team' // rename, delete, billing
  | 'manage_members' // invite/remove/role-change
  | 'delete_projects' // with all their runs and baselines
  | 'run_tests' // submit runs, create projects
  | 'view'; // read-only

const ROLE_RANK: Record<TeamRole, number> = { owner: 3, admin: 2, member: 1, viewer: 0 };

/** Minimum role required for each capability. */
const CAPABILITY_MIN_ROLE: Record<Capability, TeamRole> = {
  manage_team: 'owner',
  manage_members: 'admin',
  delete_projects: 'admin',
  run_tests: 'member',
  view: 'viewer',
};

/** Returns true if `role` is permitted to perform `capability`. */
export function can(role: TeamRole, capability: Capability): boolean {
  return ROLE_RANK[role] >= ROLE_RANK[CAPABILITY_MIN_ROLE[capability]];
}

/** Compares two roles; returns true if `a` outranks (or equals) `b`. */
export function roleAtLeast(a: TeamRole, b: TeamRole): boolean {
  return ROLE_RANK[a] >= ROLE_RANK[b];
}

/** Begins the id of a deleted team, which has the runs of a deleted team or project until they are deleted, too. */
export const DELETED = 'deleted ';

/** Storage operations for teams. */
export interface TeamStore {
  createTeam(team: Team, ownerUserId: string): Promise<void>;
  getTeam(id: string): Promise<Team | null>;
  /** Resolves a team by its Stripe subscription id (fallback when webhook metadata is absent). */
  getTeamByStripeSubscriptionId(subscriptionId: string): Promise<Team | null>;
  /** Resolves a team by its Stripe customer id (fallback for invoice events). */
  getTeamByStripeCustomerId(customerId: string): Promise<Team | null>;
  updateTeam(id: string, patch: Partial<Team>): Promise<void>;
  /**
   * From then on nobody finds the team, its projects or their runs, and nothing new starts in them. The runs and images are
   * still there, however many there are, for `deleteHiddenRuns`. Its owners have the plan of their other teams.
   */
  deleteTeam(id: string): Promise<boolean>;
  /** Subscriptions that deleted teams were still linked to: somebody paid while the team was being deleted. */
  listSubscriptionsOfDeletedTeams(limit: number): Promise<Array<{ teamId: string; subscriptionId: string }>>;
  /** After this subscription of a team has ended, before or after the team was deleted. Another one stays linked. */
  unlinkSubscription(teamId: string, subscriptionId: string): Promise<void>;
  /** Deleted teams that have no runs any more, and no subscription that has to be ended. */
  listEmptyDeletedTeams(limit: number): Promise<string[]>;
  forgetDeletedTeams(ids: string[]): Promise<void>;
  listTeamsForUser(userId: string): Promise<Array<Team & { role: TeamRole }>>;

  addMember(member: TeamMember): Promise<void>;
  getMember(teamId: string, userId: string): Promise<TeamMember | null>;
  /** The members of these teams. */
  listMembers(...teamIds: string[]): Promise<TeamMember[]>;
  /** False when this would leave the team without an owner, or there is no such member. An owner has the plan of the teams they own. */
  updateMemberRole(teamId: string, userId: string, role: TeamRole): Promise<boolean>;
  setReviewer(teamId: string, userId: string, reviewer: boolean): Promise<void>;
  /** False when this would leave the team without an owner, or there is no such member. An owner loses the plan of the team with it. */
  removeMember(teamId: string, userId: string): Promise<boolean>;

  createInvitation(inv: TeamInvitation): Promise<void>;
  getInvitationByToken(token: string): Promise<TeamInvitation | null>;
  listInvitations(teamId: string): Promise<TeamInvitation[]>;
  /**
   * Uses up an open invitation. With `join`, the user also becomes a member (keeping a
   * higher role they have), and nothing changes when the team is full.
   */
  acceptInvitation(
    token: string,
    at: string,
    join?: { userId: string; memberLimit: number | null },
  ): Promise<TeamInvitation | null>;
  revokeInvitation(id: string, teamId: string): Promise<boolean>;

  createProject(project: TeamProject): Promise<void>;
  getProjectById(id: string): Promise<TeamProject | null>;
  getProjects(ids: string[]): Promise<TeamProject[]>;
  listProjects(teamId: string): Promise<TeamProject[]>;
  /** The same as {@link deleteTeam} for one project. */
  deleteProject(id: string, teamId: string): Promise<boolean>;

  // Project-scoped runs & baselines
  listProjectRuns(projectId: string, limit?: number, offset?: number, userId?: string): Promise<Run[]>;
  /** The newest approved run. It need not cover every page of the project. */
  getProjectBaseline(projectId: string, userId?: string): Promise<Run | null>;
  /** The newest approved image of each route, viewport and browser, from all approved runs. */
  listProjectBaselineScreenshots(projectId: string, userId?: string): Promise<ScreenshotRecord[]>;
  /**
   * The newest approved run of a registered project in which somebody had to say yes to this page, because it was new or
   * differed enough to fail. Later ones can have saved a picture of it that differs a little.
   */
  getLastAcceptedChange(projectId: string, page: Pick<ScreenshotRecord, 'route' | 'viewport' | 'browser'>): Promise<string | undefined>;

  // Baseline approvals / review workflow
  addApproval(approval: BaselineApproval): Promise<void>;
  /** Newest first, also within one millisecond. */
  listApprovals(runId: string): Promise<BaselineApproval[]>;

  // Activity feed
  recordActivity(activity: TeamActivity): Promise<void>;
  listActivity(teamId: string, limit?: number): Promise<TeamActivity[]>;

  // Aggregated usage
  getTeamUsage(teamId: string, month: string): Promise<TeamUsage>;
  /** The plans of those of these people who have an account that is not being erased. */
  listPlansOf(userIds: string[]): Promise<Map<string, string>>;
  /** Reads at once what {@link PayerReads} answers for these people and projects in this month, and nothing else. */
  readPayers(userIds: string[], projectIds: string[], month: string): Promise<PayerReads>;
  /** Adds to what a member used of the team's pool. Negative amounts give back, never below zero. */
  addTeamMemberUsage(teamId: string, userId: string, month: string, runs: number, screenshots: number): Promise<void>;
  /** Marks a usage warning as sent. False when this one, or a higher one, already was this month. */
  claimTeamUsageWarning(teamId: string, month: string, tier: number): Promise<boolean>;
  /** Undoes a claim whose email did not go out, so that the next run sends it. */
  releaseTeamUsageWarning(teamId: string, month: string, tier: number): Promise<void>;
}
