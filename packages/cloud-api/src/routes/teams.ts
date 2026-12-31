/**
 * Team workspace routes (Task 8.1).
 *
 * Mounted after the `/v1/*` auth guard (so `store` + `userId` are set).
 * Role capabilities are enforced per-route via {@link can}.
 *
 * - `POST   /v1/teams`                     → create a team (caller becomes owner).
 * - `GET    /v1/teams`                     → list teams the caller belongs to.
 * - `GET    /v1/teams/:id`                 → team detail (members + projects).
 * - `PATCH  /v1/teams/:id`                 → rename / update (owner).
 * - `DELETE /v1/teams/:id`                 → delete (owner).
 * - `POST   /v1/teams/:id/invitations`     → invite a member (admin+).
 * - `POST   /v1/teams/invitations/accept`  → accept an invite (any auth'd user).
 * - `PATCH  /v1/teams/:id/members/:userId` → change role (admin+).
 * - `DELETE /v1/teams/:id/members/:userId` → remove member (admin+), or leave (yourself).
 * - `GET/POST/DELETE /v1/teams/:id/projects` → project management (member+).
 *
 * @module routes/teams
 */

import { Hono } from "hono";
import { z } from "zod";
import { readJson } from "../json-body.js";
import { fieldErrorsOf } from "../request-schemas.js";
import type { Bindings } from "../db/factory.js";
import type { Store } from "../db/store.js";
import { currentMonth } from "../db/store.js";
import {
  can,
  roleAtLeast,
  type Capability,
  type Team,
  type TeamRole,
} from "../db/teams.js";
import { sendInviteEmail } from "../teams/invite-email.js";
import { INVITE_TTL_MS } from "../teams/invitation-match.js";
import { acceptInvitation } from "../teams/accept-invitation.js";
import { cannotCancel, endTeamSubscription } from "../billing/cancel.js";
import { getPlan, checkLimit } from "../billing/plans.js";
import type { AlertEnv } from "../alerts/index.js";
import { newStop } from "../db/monitors.js";
import { OWNER_NOT_IN_TEAM } from "../stop-reasons.js";
import { beginDeletion } from "../deletions.js";
import { approveRun, NOT_FINISHED, rejectRun, whyNoAnswerCounts } from "../approve-run.js";
import { MAX_PROJECTS_PER_TEAM, clampLimit, clampOffset } from "../limits.js";

type Variables = { store: Store; userId: string };

export const teamRoutes = new Hono<{
  Bindings: Bindings;
  Variables: Variables;
}>();

/** What members see of a team. When Stripe last wrote is only for the order of its messages. */
function shown<T extends Team | null>(team: T): T {
  if (!team) return team;
  const { stripeLastEventCreated: _created, ...rest } = team;
  return rest as T;
}

/** Best-effort activity recorder — never blocks the request on failure. */
async function logActivity(
  store: Store,
  teamId: string,
  userId: string | undefined,
  action: string,
  target?: string,
  metadata?: Record<string, unknown>,
): Promise<void> {
  try {
    await store.recordActivity({
      id: crypto.randomUUID(),
      teamId,
      userId,
      action,
      target,
      metadata: metadata ? JSON.stringify(metadata) : undefined,
      createdAt: new Date().toISOString(),
    });
  } catch {
    // Activity logging is best-effort.
  }
}

/** Resolves the caller's role on a team, or null if not a member. */
async function callerRole(
  store: Store,
  teamId: string,
  userId: string,
): Promise<TeamRole | null> {
  const m = await store.getMember(teamId, userId);
  return m?.role ?? null;
}

/** Guard: returns the role if the caller has `cap`, else writes an error. */
async function requireCap(
  store: Store,
  teamId: string,
  userId: string,
  cap: Capability,
): Promise<{ ok: true; role: TeamRole } | { ok: false; status: 403 | 404 }> {
  const role = await callerRole(store, teamId, userId);
  if (!role) return { ok: false, status: 404 };
  if (!can(role, cap)) return { ok: false, status: 403 };
  return { ok: true, role };
}

/** Somebody who is not in a team hears the same as when there is none. */
const refused = (status: 403 | 404): string => (status === 404 ? "Team not found" : "Forbidden");

export const createTeamSchema = z.strictObject({ name: z.string().min(1).max(100) });
export const inviteSchema = z
  .strictObject({
    email: z.email().optional(),
    // Nobody could use an invitation for "https://github.com/octocat".
    githubLogin: z.string().regex(/^@?[A-Za-z0-9][A-Za-z0-9_-]{0,38}$/, "expected a GitHub login such as octocat").transform((login) => login.replace("@", "")).optional(),
    role: z.enum(["admin", "member", "viewer"]).default("member"),
  })
  .refine((d) => !!d.email || !!d.githubLogin, {
    message: "Either email or githubLogin is required",
  });
export const acceptSchema = z.strictObject({ token: z.string().min(1) });
export const roleSchema = z.strictObject({
  role: z.enum(["owner", "admin", "member", "viewer"]),
});
export const reviewerSchema = z.strictObject({ reviewer: z.boolean() });
export const reviewSchema = z.strictObject({
  status: z.enum(["approved", "rejected"]),
  comment: z.string().max(2000).optional(),
  actorKind: z.enum(["human", "agent", "model"]).optional(),
  confirmHumanReview: z.boolean().optional(),
  judgeMode: z.boolean().optional(),
  axeBlocked: z.boolean().optional(),
  axeViolationSummary: z.string().max(500).optional(),
  saveNotCompared: z.boolean().optional(),
});
export const projectSchema = z.strictObject({
  name: z.string().min(1).max(100),
  repoUrl: z.url().optional(),
  config: z.string().optional(),
});

teamRoutes.post("/", async (c) => {
  const parsed = createTeamSchema.safeParse(
    await readJson(c.req),
  );
  if (!parsed.success)
    return c.json(
      {
        error: "Invalid team",
        details: fieldErrorsOf(parsed.error),
      },
      400,
    );
  const store = c.get("store");
  const userId = c.get("userId");
  if (await store.accountWritesClosed(userId)) {
    return c.json({ error: "Account erasure in progress" }, 409);
  }
  const team = {
    id: crypto.randomUUID(),
    name: parsed.data.name,
    plan: "free",
    createdAt: new Date().toISOString(),
  };
  await store.createTeam(team, userId);
  await logActivity(store, team.id, userId, "team.created", team.id, {
    name: team.name,
  });
  return c.json({ ...shown(team), role: "owner" }, 201);
});

teamRoutes.get("/", async (c) => {
  const teams = await c.get("store").listTeamsForUser(c.get("userId"));
  return c.json({ teams: teams.map(shown), total: teams.length });
});

teamRoutes.get("/:id", async (c) => {
  const store = c.get("store");
  const id = c.req.param("id");
  const guard = await requireCap(store, id, c.get("userId"), "view");
  if (!guard.ok) return c.json({ error: "Team not found" }, guard.status);
  const [team, members, projects] = await Promise.all([
    store.getTeam(id),
    store.listMembers(id),
    store.listProjects(id),
  ]);
  return c.json({ team: shown(team), members, projects, role: guard.role });
});

teamRoutes.patch("/:id", async (c) => {
  const store = c.get("store");
  const id = c.req.param("id");
  const guard = await requireCap(store, id, c.get("userId"), "manage_team");
  if (!guard.ok) return c.json({ error: refused(guard.status) }, guard.status);
  const parsed = createTeamSchema
    .partial()
    .safeParse(await readJson(c.req));
  if (!parsed.success) return c.json({ error: "Invalid update", details: fieldErrorsOf(parsed.error) }, 400);
  await store.updateTeam(id, parsed.data);
  return c.json(shown(await store.getTeam(id)));
});

teamRoutes.delete("/:id", async (c) => {
  const store = c.get("store");
  const id = c.req.param("id");
  const guard = await requireCap(store, id, c.get("userId"), "manage_team");
  if (!guard.ok) return c.json({ error: refused(guard.status) }, guard.status);
  const team = await store.getTeam(id);
  const problem = team && cannotCancel(c.env, team);
  if (problem) return c.json({ deleted: false, error: problem }, 409);
  // First, because nobody could cancel it any more. A checkout that is paid from here on is cancelled by the webhook.
  const blocked = await endTeamSubscription(c.env, store, id);
  if (blocked) return c.json({ deleted: false, error: blocked }, 409);
  const deleted = await store.deleteTeam(id);
  if (deleted) {
    await beginDeletion(c.env, store);
  }
  return c.json({ deleted });
});

teamRoutes.get("/:id/invitations", async (c) => {
  const store = c.get("store");
  const id = c.req.param("id");
  const guard = await requireCap(store, id, c.get("userId"), "manage_members");
  if (!guard.ok) return c.json({ error: refused(guard.status) }, guard.status);
  const invitations = await store.listInvitations(id);
  return c.json({
    invitations: invitations.map(({ token: _token, ...rest }) => rest),
    total: invitations.length,
  });
});

teamRoutes.delete("/:id/invitations/:invitationId", async (c) => {
  const store = c.get("store");
  const id = c.req.param("id");
  const invitationId = c.req.param("invitationId");
  const guard = await requireCap(store, id, c.get("userId"), "manage_members");
  if (!guard.ok) return c.json({ error: refused(guard.status) }, guard.status);
  const revoked = await store.revokeInvitation(invitationId, id);
  if (revoked) {
    await logActivity(store, id, c.get("userId"), "invitation.revoked", invitationId);
  }
  return c.json({ revoked });
});

teamRoutes.post("/:id/invitations", async (c) => {
  const store = c.get("store");
  const id = c.req.param("id");
  const guard = await requireCap(store, id, c.get("userId"), "manage_members");
  if (!guard.ok) return c.json({ error: refused(guard.status) }, guard.status);
  const parsed = inviteSchema.safeParse(await readJson(c.req));
  if (!parsed.success)
    return c.json(
      {
        error: "Invalid invitation",
        details: fieldErrorsOf(parsed.error),
      },
      400,
    );

  // Plan enforcement (Task 8.2): the team-member count (current members plus
  // outstanding invitations) is capped per plan.
  const team = await store.getTeam(id);
  const plan = getPlan(team?.plan);
  const [members, pending] = await Promise.all([
    store.listMembers(id),
    store.listInvitations(id),
  ]);
  const memberLimit = checkLimit(
    plan,
    "teamMembers",
    members.length + pending.length,
    1,
  );
  if (!memberLimit.allowed) {
    return c.json(
      {
        error: `Team member limit reached (${memberLimit.limit} on the ${plan.name} plan).`,
        limit: memberLimit.limit,
        current: memberLimit.current,
        upgradeUrl: "https://frontguard.dev/pricing",
      },
      402,
    );
  }

  const createdAt = new Date();
  const invitation = {
    id: crypto.randomUUID(),
    teamId: id,
    email: parsed.data.email,
    githubLogin: parsed.data.githubLogin,
    role: parsed.data.role as TeamRole,
    token: crypto.randomUUID().replace(/-/g, ""),
    createdAt: createdAt.toISOString(),
    expiresAt: new Date(createdAt.getTime() + INVITE_TTL_MS).toISOString(),
  };
  await store.createInvitation(invitation);

  // Best-effort email delivery for email-based invites.
  let emailed = false;
  if (invitation.email) {
    const result = await sendInviteEmail(
      (c.env ?? {}) as AlertEnv,
      invitation,
      team?.name ?? "your team",
    );
    emailed = result.ok;
  }

  await logActivity(
    store,
    id,
    c.get("userId"),
    "member.invited",
    invitation.email ?? invitation.githubLogin,
    {
      role: invitation.role,
      via: invitation.email ? "email" : "github",
    },
  );

  return c.json(
    {
      id: invitation.id,
      email: invitation.email ?? null,
      githubLogin: invitation.githubLogin ?? null,
      role: invitation.role,
      token: invitation.token,
      emailed,
    },
    201,
  );
});

teamRoutes.post("/invitations/accept", async (c) => {
  const store = c.get("store");
  const userId = c.get("userId");
  const parsed = acceptSchema.safeParse(await readJson(c.req));
  if (!parsed.success) return c.json({ error: "Missing token", details: fieldErrorsOf(parsed.error) }, 400);
  const result = await acceptInvitation(store, userId, parsed.data.token);
  if (!result.ok) return c.json({ error: result.error }, result.status);
  return c.json({ joined: true, teamId: result.team.id, role: result.role });
});

teamRoutes.patch("/:id/members/:userId", async (c) => {
  const store = c.get("store");
  const id = c.req.param("id");
  const actorId = c.get("userId");
  const guard = await requireCap(store, id, actorId, "manage_members");
  if (!guard.ok) return c.json({ error: refused(guard.status) }, guard.status);
  const parsed = roleSchema.safeParse(await readJson(c.req));
  if (!parsed.success) return c.json({ error: "Invalid role", details: fieldErrorsOf(parsed.error) }, 400);
  const targetUserId = c.req.param("userId");
  const newRole = parsed.data.role as TeamRole;

  // No self-role-change (prevents an admin self-promoting to owner).
  if (targetUserId === actorId) {
    return c.json({ error: "You cannot change your own role" }, 403);
  }
  const target = await store.getMember(id, targetUserId);
  if (!target) return c.json({ error: "Member not found" }, 404);

  // Owners manage everyone, other owners included. Others must outrank the target,
  // and nobody can assign a role above their own.
  if (guard.role !== "owner" && roleAtLeast(target.role, guard.role)) {
    return c.json(
      { error: "You cannot modify a member of equal or higher rank" },
      403,
    );
  }
  if (!roleAtLeast(guard.role, newRole)) {
    return c.json(
      { error: "You cannot assign a role higher than your own" },
      403,
    );
  }

  if (!(await store.updateMemberRole(id, targetUserId, newRole))) {
    return c.json({ error: "A team must have at least one owner" }, 409);
  }
  await logActivity(store, id, actorId, "member.role_changed", targetUserId, {
    role: newRole,
  });
  return c.json({ updated: true });
});

teamRoutes.patch("/:id/members/:userId/reviewer", async (c) => {
  const store = c.get("store");
  const id = c.req.param("id");
  const guard = await requireCap(store, id, c.get("userId"), "manage_members");
  if (!guard.ok) return c.json({ error: refused(guard.status) }, guard.status);
  const parsed = reviewerSchema.safeParse(await readJson(c.req));
  if (!parsed.success) return c.json({ error: "Invalid reviewer flag", details: fieldErrorsOf(parsed.error) }, 400);
  const targetUserId = c.req.param("userId");
  const member = await store.getMember(id, targetUserId);
  if (!member) return c.json({ error: "Member not found" }, 404);
  await store.setReviewer(id, targetUserId, parsed.data.reviewer);
  await logActivity(
    store,
    id,
    c.get("userId"),
    "member.reviewer_changed",
    targetUserId,
    {
      reviewer: parsed.data.reviewer,
    },
  );
  return c.json({ updated: true, reviewer: parsed.data.reviewer });
});

teamRoutes.delete("/:id/members/:userId", async (c) => {
  const store = c.get("store");
  const id = c.req.param("id");
  const actorId = c.get("userId");
  const targetUserId = c.req.param("userId");
  const guard = await requireCap(
    store,
    id,
    actorId,
    targetUserId === actorId ? "view" : "manage_members",
  );
  if (!guard.ok) return c.json({ error: refused(guard.status) }, guard.status);
  const target = await store.getMember(id, targetUserId);
  if (!target) return c.json({ removed: false });

  // Members may leave. Owners remove anyone, others only members they outrank.
  if (
    targetUserId !== actorId &&
    guard.role !== "owner" &&
    roleAtLeast(target.role, guard.role)
  ) {
    return c.json(
      { error: "You cannot remove a member of equal or higher rank" },
      403,
    );
  }
  // Listed first, so that nobody is removed when that fails.
  const teamProjects = new Set((await store.listProjects(id)).map((p) => p.id));
  const linked = (await store.listMonitors(targetUserId)).filter((m) => m.projectId && teamProjects.has(m.projectId));
  const monitorsStopped = linked.filter((m) => m.enabled).length;
  const removed = await store.removeMember(id, targetUserId);
  if (!removed && target.role === "owner") {
    return c.json({ error: "A team must have at least one owner" }, 409);
  }
  if (removed) {
    // Stop the member's monitors of this team's projects, so that cron ticks cannot continue reading
    // team baselines. Their channels hear it at the next tick.
    await store.stopMonitors(linked.map((m) => m.id), newStop(OWNER_NOT_IN_TEAM, new Date())).catch((err: unknown) =>
      console.error(`[teams] the monitors of removed member ${targetUserId} are stopped by their next checks`, err),
    );
    await logActivity(store, id, actorId, "member.removed", targetUserId, { monitorsStopped });
  }
  return c.json({ removed, ...(removed ? { monitorsStopped } : {}) });
});

teamRoutes.get("/:id/projects", async (c) => {
  const store = c.get("store");
  const id = c.req.param("id");
  const guard = await requireCap(store, id, c.get("userId"), "view");
  if (!guard.ok) return c.json({ error: "Team not found" }, guard.status);
  const projects = await store.listProjects(id);
  return c.json({ projects, total: projects.length });
});

teamRoutes.post("/:id/projects", async (c) => {
  const store = c.get("store");
  const id = c.req.param("id");
  const userId = c.get("userId");
  if (await store.accountWritesClosed(userId)) {
    return c.json({ error: "Account erasure in progress" }, 409);
  }
  const guard = await requireCap(store, id, userId, "run_tests");
  if (!guard.ok) return c.json({ error: refused(guard.status) }, guard.status);
  const parsed = projectSchema.safeParse(await readJson(c.req));
  if (!parsed.success)
    return c.json(
      {
        error: "Invalid project",
        details: fieldErrorsOf(parsed.error),
      },
      400,
    );
  if ((await store.listProjects(id)).length >= MAX_PROJECTS_PER_TEAM) {
    return c.json({ error: `A team can have up to ${MAX_PROJECTS_PER_TEAM} projects` }, 409);
  }
  const project = {
    id: crypto.randomUUID(),
    teamId: id,
    name: parsed.data.name,
    repoUrl: parsed.data.repoUrl,
    config: parsed.data.config,
    createdAt: new Date().toISOString(),
  };
  await store.createProject(project);
  await logActivity(store, id, c.get("userId"), "project.created", project.id, {
    name: project.name,
  });
  return c.json(project, 201);
});

teamRoutes.delete("/:id/projects/:projectId", async (c) => {
  const store = c.get("store");
  const id = c.req.param("id");
  const projectId = c.req.param("projectId");
  const guard = await requireCap(store, id, c.get("userId"), "delete_projects");
  if (!guard.ok) return c.json({ error: guard.status === 403 ? "Only an admin or owner of the team can delete a project" : refused(guard.status) }, guard.status);
  const project = await store.getProjectById(projectId);
  const deleted = await store.deleteProject(projectId, id);
  if (deleted) {
    await logActivity(store, id, c.get("userId"), "project.deleted", projectId, { name: project?.name });
    await beginDeletion(c.env, store);
  }
  return c.json({ deleted });
});

// --- Project-scoped runs & baselines ---------------------------------------

teamRoutes.get("/:teamId/projects/:projectId/runs", async (c) => {
  const store = c.get("store");
  const teamId = c.req.param("teamId");
  const guard = await requireCap(store, teamId, c.get("userId"), "view");
  if (!guard.ok) return c.json({ error: "Team not found" }, guard.status);
  const projectId = c.req.param("projectId");
  const project = await store.getProjectById(projectId);
  if (!project || project.teamId !== teamId)
    return c.json({ error: "Project not found" }, 404);
  const limit = clampLimit(c.req.query("limit"), 50, 200);
  const runs = await store.listProjectRuns(projectId, limit, clampOffset(c.req.query("offset")));
  return c.json({ runs, total: runs.length });
});

teamRoutes.get("/:teamId/projects/:projectId/baseline", async (c) => {
  const store = c.get("store");
  const teamId = c.req.param("teamId");
  const guard = await requireCap(store, teamId, c.get("userId"), "view");
  if (!guard.ok) return c.json({ error: "Team not found" }, guard.status);
  const projectId = c.req.param("projectId");
  const project = await store.getProjectById(projectId);
  if (!project || project.teamId !== teamId)
    return c.json({ error: "Project not found" }, 404);
  const baseline = await store.getProjectBaseline(projectId);
  if (!baseline) return c.json({ error: "No approved baseline" }, 404);
  return c.json({ baseline });
});

// --- Baseline review workflow ----------------------------------------------

teamRoutes.post(
  "/:teamId/projects/:projectId/runs/:runId/review",
  async (c) => {
    const store = c.get("store");
    const teamId = c.req.param("teamId");
    const userId = c.get("userId");
    const guard = await requireCap(store, teamId, userId, "run_tests");
    if (!guard.ok) return c.json({ error: refused(guard.status) }, guard.status);

    const projectId = c.req.param("projectId");
    const runId = c.req.param("runId");
    const project = await store.getProjectById(projectId);
    if (!project || project.teamId !== teamId)
      return c.json({ error: "Project not found" }, 404);
    const run = await store.getRun(runId);
    if (!run || run.projectId !== projectId)
      return c.json({ error: "Run not found" }, 404);

    // Only a designated reviewer, or an owner/admin, may approve/reject.
    const member = await store.getMember(teamId, userId);
    const isPrivileged = member ? roleAtLeast(member.role, "admin") : false;
    if (!member?.reviewer && !isPrivileged) {
      return c.json(
        { error: "Only a designated reviewer can review baselines" },
        403,
      );
    }

    const parsed = reviewSchema.safeParse(await readJson(c.req));
    if (!parsed.success)
      return c.json(
        {
          error: "Invalid review",
          details: fieldErrorsOf(parsed.error),
        },
        400,
      );

    const { status, ...options } = parsed.data;
    if (status === "approved") {
      const result = await approveRun(store, run, userId, options);
      if (!result.approved) {
        return c.json(
          {
            reviewed: false,
            status,
            promoted: false,
            error: result.reason,
            tally: result.tally,
          },
          409,
        );
      }
      const { approval, notSaved } = result;
      return c.json({ reviewed: true, status, approval, notSaved }, 201);
    }

    const reason = await whyNoAnswerCounts(store, run);
    if (reason === NOT_FINISHED) return c.json({ reviewed: false, status, error: reason }, 409);
    const approval = await rejectRun(store, run, userId, options);
    return c.json({ reviewed: true, status, approval }, 201);
  },
);

teamRoutes.get(
  "/:teamId/projects/:projectId/runs/:runId/reviews",
  async (c) => {
    const store = c.get("store");
    const teamId = c.req.param("teamId");
    const guard = await requireCap(store, teamId, c.get("userId"), "view");
    if (!guard.ok) return c.json({ error: "Team not found" }, guard.status);
    const projectId = c.req.param("projectId");
    const runId = c.req.param("runId");
    const project = await store.getProjectById(projectId);
    if (!project || project.teamId !== teamId)
      return c.json({ error: "Project not found" }, 404);
    const run = await store.getRun(runId);
    if (!run || run.projectId !== projectId)
      return c.json({ error: "Run not found" }, 404);
    const reviews = await store.listApprovals(runId);
    return c.json({ reviews, total: reviews.length });
  },
);

// --- Activity feed ----------------------------------------------------------

teamRoutes.get("/:id/activity", async (c) => {
  const store = c.get("store");
  const id = c.req.param("id");
  const guard = await requireCap(store, id, c.get("userId"), "view");
  if (!guard.ok) return c.json({ error: "Team not found" }, guard.status);
  const limit = clampLimit(c.req.query("limit"), 50, 200);
  const activity = await store.listActivity(id, limit);
  return c.json({ activity, total: activity.length });
});

// --- Aggregated usage -------------------------------------------------------

teamRoutes.get("/:id/usage", async (c) => {
  const store = c.get("store");
  const id = c.req.param("id");
  const guard = await requireCap(store, id, c.get("userId"), "view");
  if (!guard.ok) return c.json({ error: "Team not found" }, guard.status);
  const month = c.req.query("month") || currentMonth();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return c.json({ error: "month must look like 2026-06" }, 400);
  const usage = await store.getTeamUsage(id, month);
  return c.json(usage);
});
