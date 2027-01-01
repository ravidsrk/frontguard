/**
 * Monitor management routes (Task 6.1).
 *
 * CRUD for scheduled production monitors. Mounted after the `/v1/*` auth guard,
 * so `store` and `userId` are available on the context.
 *
 * - `GET    /v1/monitors`        → list the caller's monitors.
 * - `POST   /v1/monitors`        → create a monitor.
 * - `GET    /v1/monitors/:id`    → fetch one (owner-scoped).
 * - `PATCH  /v1/monitors/:id`    → update fields (enable/disable, interval, …).
 * - `DELETE /v1/monitors/:id`    → delete.
 *
 * @module routes/monitors
 */

import { Hono } from "hono";
import { z } from "zod";
import { readJson } from "../json-body.js";
import { fieldErrorsOf } from "../request-schemas.js";
import type { Bindings } from "../db/factory.js";
import type { Store } from "../db/store.js";
import { hasChannel, type Monitor } from "../db/monitors.js";
import { can } from "../db/teams.js";
import { deleteMonitorAndRuns } from "../monitor-cleanup.js";
import {
  endIncidentsAfterToggle,
  sendTestAlert,
  type AlertEnv,
  type MonitorAlert,
} from "../alerts/index.js";
import { getPlan, checkLimit, hasFeature } from "../billing/plans.js";
import { whoCanMonitor } from "../billing/usage.js";
import {
  SafeRenderTargetError,
  assertSafeRenderTarget,
  assertSafeRoutePaths,
  assertSafeSlackWebhookUrl,
} from "../security/render-target.js";
import {
  MAX_ALERT_EMAILS,
  MAX_FAN_OUT,
  MAX_MONITORS_PER_USER,
  MAX_ROUTES,
  MAX_VIEWPORTS,
  MIN_MONITOR_INTERVAL_MINUTES,
  clampLimit,
} from "../limits.js";
import { assertSeparateBaselines, distinct } from "../page-selection.js";
import { listPages, namePages } from "../run-identity.js";
import { whyNotChecked } from "../scheduler.js";
import { enforceRateLimit, testAlertRateLimiter } from "../rate-limit.js";

type Variables = { store: Store; userId: string };

export const monitorRoutes = new Hono<{
  Bindings: Bindings;
  Variables: Variables;
}>();

// Field-level validation rules, WITHOUT create-time defaults. Create layers
// defaults on top; update derives a `.partial()` from the bare base so an
// omitted PATCH field stays absent from `parsed.data`. (Zod 4 applies a field's
// `.default()` even when the field is optional, so `createSchema.partial()`
// would resurrect create defaults on omitted fields and reset stored values.)
const baseShape = {
  name: z.string().min(1).max(100),
  url: z.url(),
  projectId: z.string().min(1).optional(),
  routes: z.array(z.string().min(1)).min(1).max(MAX_ROUTES).transform(distinct),
  viewports: z.array(z.number().int().min(320).max(3840)).min(1).max(MAX_VIEWPORTS).transform(distinct),
  intervalMinutes: z.number().int().min(MIN_MONITOR_INTERVAL_MINUTES).max(10_080),
  alertThreshold: z.number().min(0).max(1),
  alerts: z
    .strictObject({
      slack: z.url().optional(),
      email: z.array(z.email()).max(MAX_ALERT_EMAILS).optional(),
      pagerduty: z.string().min(1).optional(),
    })
    .optional(),
  enabled: z.boolean(),
};

export const createSchema = z.strictObject({
  ...baseShape,
  routes: baseShape.routes.default(["/"]),
  viewports: baseShape.viewports.default([1440]),
  intervalMinutes: baseShape.intervalMinutes.default(60),
  alertThreshold: baseShape.alertThreshold.default(0.05),
  enabled: baseShape.enabled.default(true),
});

/** A monitor for an answer, without the secrets in its address. */
const shown = (monitor: Monitor | null): Omit<Monitor, "opens" | "changedAt" | "addressSince" | "unfinishedChecks"> | null => {
  if (!monitor) return null;
  const { opens: _opens, changedAt: _changedAt, addressSince: _addressSince, unfinishedChecks: _unfinishedChecks, ...rest } = monitor;
  return rest;
};

/** With `notChecked`, because `enabled` and `lastStatus` do not tell when Frontguard does not check a monitor. */
async function shownWithReason(store: Store, monitors: Monitor[]) {
  const notChecked = await whyNotChecked(store, monitors);
  return monitors.map((monitor) => ({ ...shown(monitor), ...(notChecked[monitor.id] ? { notChecked: notChecked[monitor.id] } : {}) }));
}

/** With `null`, the monitor leaves its project. */
export const updateSchema = z.strictObject({ ...baseShape, projectId: z.string().min(1).nullable() }).partial();

monitorRoutes.get("/", async (c) => {
  const store = c.get("store");
  const monitors = await store.listMonitors(c.get("userId"));
  return c.json({ monitors: await shownWithReason(store, monitors), total: monitors.length });
});

monitorRoutes.post("/", async (c) => {
  const parsed = createSchema.safeParse(await readJson(c.req));
  if (!parsed.success) {
    return c.json(
      {
        error: "Invalid monitor",
        details: fieldErrorsOf(parsed.error),
      },
      400,
    );
  }
  const d = { ...parsed.data, routes: listPages(parsed.data.url, parsed.data.routes) };
  if (d.routes.length * d.viewports.length > MAX_FAN_OUT) {
    return c.json(
      {
        error: `Monitor fan-out exceeds maximum of ${MAX_FAN_OUT} screenshots per check (${d.routes.length} routes × ${d.viewports.length} viewports).`,
      },
      400,
    );
  }
  try {
    await assertSafeRenderTarget(d.url);
    assertSafeRoutePaths(d.url, d.routes);
    assertSeparateBaselines(namePages(d.url, d.routes).routes);
    if (d.alerts?.slack) {
      await assertSafeSlackWebhookUrl(d.alerts.slack);
    }
  } catch (err) {
    if (err instanceof SafeRenderTargetError) {
      return c.json({ error: err.message }, 400);
    }
    throw err;
  }

  const store = c.get("store");
  const userId = c.get("userId");
  if (await store.accountWritesClosed(userId)) {
    return c.json({ error: "Account erasure is in progress" }, 409);
  }

  // Plan enforcement (Task 8.2): production monitoring is a paid feature and
  // the number of monitors is plan-capped.
  const user = await store.getUser(userId);
  const plan = getPlan(user?.plan);
  if (!hasFeature(plan, "productionMonitoring")) {
    return c.json(
      {
        error: `Production monitoring is not available on the ${plan.name} plan.${await whoCanMonitor(store, userId)}`,
        upgradeUrl: "https://frontguard.dev/pricing",
      },
      402,
    );
  }
  const existing = await store.listMonitors(userId);
  if (existing.length >= MAX_MONITORS_PER_USER) {
    return c.json({ error: `An account can have up to ${MAX_MONITORS_PER_USER} monitors` }, 409);
  }
  const monitorLimit = checkLimit(plan, "monitors", existing.length, 1);
  if (!monitorLimit.allowed) {
    return c.json(
      {
        error: `Monitor limit reached (${monitorLimit.limit} on the ${plan.name} plan).`,
        limit: monitorLimit.limit,
        current: monitorLimit.current,
        upgradeUrl: "https://frontguard.dev/pricing",
      },
      402,
    );
  }

  if (d.projectId) {
    const project = await store.getProjectById(d.projectId);
    if (!project) return c.json({ error: "Project not found" }, 404);
    const member = await store.getMember(project.teamId, userId);
    if (!member || !can(member.role, "run_tests")) {
      return c.json({ error: "Forbidden" }, 403);
    }
  }

  const monitor: Monitor = {
    id: crypto.randomUUID(),
    userId,
    ...(d.projectId ? { projectId: d.projectId } : {}),
    name: d.name,
    url: d.url,
    routes: d.routes,
    viewports: d.viewports,
    intervalMinutes: d.intervalMinutes,
    alertThreshold: d.alertThreshold,
    alerts: d.alerts,
    enabled: d.enabled,
    createdAt: new Date().toISOString(),
  };
  await store.createMonitor(monitor);
  return c.json(shown(await store.getMonitor(monitor.id)), 201);
});

monitorRoutes.get("/:id", async (c) => {
  const store = c.get("store");
  const m = await store.getMonitor(c.req.param("id"));
  if (!m || m.userId !== c.get("userId"))
    return c.json({ error: "Monitor not found" }, 404);
  return c.json((await shownWithReason(store, [m]))[0]);
});

monitorRoutes.patch("/:id", async (c) => {
  const store = c.get("store");
  const userId = c.get("userId");
  const id = c.req.param("id");
  const m = await store.getMonitor(id);
  if (!m || m.userId !== userId)
    return c.json({ error: "Monitor not found" }, 404);

  const parsed = updateSchema.safeParse(await readJson(c.req));
  if (!parsed.success) {
    return c.json(
      {
        error: "Invalid update",
        details: fieldErrorsOf(parsed.error),
      },
      400,
    );
  }
  // `/` stays `/`, so it is the page of the new address.
  const nextUrl = parsed.data.url ?? m.opens?.url ?? m.url;
  const nextRoutes = listPages(nextUrl, parsed.data.routes ?? m.opens?.paths ?? listPages(m.url, m.routes));
  const nextViewports = parsed.data.viewports ?? m.viewports;
  if (nextRoutes.length * nextViewports.length > MAX_FAN_OUT) {
    return c.json(
      {
        error: `Monitor fan-out exceeds maximum of ${MAX_FAN_OUT} screenshots per check (${nextRoutes.length} routes × ${nextViewports.length} viewports).`,
      },
      400,
    );
  }
  if (parsed.data.projectId) {
    const project = await store.getProjectById(parsed.data.projectId);
    if (!project) return c.json({ error: "Project not found" }, 404);
    const member = await store.getMember(project.teamId, userId);
    if (!member || !can(member.role, "run_tests")) {
      return c.json({ error: "Forbidden" }, 403);
    }
  }
  try {
    if (parsed.data.url) {
      await assertSafeRenderTarget(parsed.data.url);
    }
    if (parsed.data.url || parsed.data.routes) {
      assertSafeRoutePaths(nextUrl, nextRoutes);
      assertSeparateBaselines(namePages(nextUrl, nextRoutes).routes);
    }
    if (parsed.data.alerts?.slack) {
      await assertSafeSlackWebhookUrl(parsed.data.alerts.slack);
    }
  } catch (err) {
    if (err instanceof SafeRenderTargetError) {
      return c.json({ error: err.message }, 400);
    }
    throw err;
  }
  const pages = parsed.data.url || parsed.data.routes ? { routes: nextRoutes } : {};
  const { projectId, ...data } = parsed.data;
  await store.updateMonitor(id, { ...data, ...(projectId === undefined ? {} : { projectId: projectId ?? undefined }), ...pages });
  const changed = await store.getMonitor(id);
  if (changed && changed.enabled !== m.enabled) await endIncidentsAfterToggle(store, changed, changed.enabled);
  return c.json(changed && (await shownWithReason(store, [changed]))[0]);
});

monitorRoutes.delete("/:id", async (c) => {
  const deleted = await deleteMonitorAndRuns(c.env, c.get("store"), c.req.param("id"), c.get("userId"));
  return c.json({ deleted });
});

// GET /v1/monitors/:id/runs — per-monitor run history (Task 6.1).
monitorRoutes.get("/:id/runs", async (c) => {
  const store = c.get("store");
  const id = c.req.param("id");
  const m = await store.getMonitor(id);
  if (!m || m.userId !== c.get("userId"))
    return c.json({ error: "Monitor not found" }, 404);
  const limit = clampLimit(c.req.query("limit"), 50, 200);
  const runs = await store.listMonitorRuns(id, limit);
  return c.json({ runs, total: runs.length });
});

// POST /v1/monitors/:id/test-alert — send a sample alert to configured channels (Task 6.2).
monitorRoutes.post("/:id/test-alert", async (c) => {
  const store = c.get("store");
  const userId = c.get("userId");
  const id = c.req.param("id");
  const m = await store.getMonitor(id);
  if (!m || m.userId !== userId)
    return c.json({ error: "Monitor not found" }, 404);

  // Plan + rate-limit checks prevent downgraded or abusive callers from using
  // Frontguard's Resend/Slack credentials as a spam relay.
  const user = await store.getUser(userId);
  const plan = getPlan(user?.plan);
  if (!hasFeature(plan, "productionMonitoring")) {
    return c.json(
      {
        error: `Production monitoring is not available on the ${plan.name} plan.`,
        upgradeUrl: "https://frontguard.dev/pricing",
      },
      402,
    );
  }
  const blocked = enforceRateLimit(c, `test-alert:${userId}`, testAlertRateLimiter);
  if (blocked) return blocked;

  if (!hasChannel(m)) {
    return c.json(
      { error: "No alert channels configured for this monitor" },
      400,
    );
  }
  if (m.alerts?.email && m.alerts.email.length > MAX_ALERT_EMAILS) {
    return c.json(
      { error: `Too many alert emails (maximum ${MAX_ALERT_EMAILS})` },
      400,
    );
  }
  if (m.alerts?.slack) {
    try {
      await assertSafeSlackWebhookUrl(m.alerts.slack);
    } catch (err) {
      if (err instanceof SafeRenderTargetError) {
        return c.json({ error: err.message }, 400);
      }
      throw err;
    }
  }
  const sample: MonitorAlert[] = [
    {
      url: m.url,
      route: m.routes[0] ?? "/",
      viewport: m.viewports[0] ?? 1440,
      diffPercentage: Math.min(100, m.alertThreshold * 100 + 0.1),
      threshold: m.alertThreshold,
    },
  ];
  // Test alerts bypass dedup/snooze on purpose (always delivered).
  const deliveries = await sendTestAlert((c.env ?? {}) as AlertEnv, m, sample, fetch);
  return c.json({ sent: true, deliveries });
});

// POST /v1/monitors/:id/snooze — suppress alerts for N hours (Task 6.2).
export const snoozeSchema = z.strictObject({
  hours: z.number().min(0).max(720).default(24),
});
monitorRoutes.post("/:id/snooze", async (c) => {
  const store = c.get("store");
  const id = c.req.param("id");
  const m = await store.getMonitor(id);
  if (!m || m.userId !== c.get("userId"))
    return c.json({ error: "Monitor not found" }, 404);

  const parsed = snoozeSchema.safeParse(await readJson(c.req));
  if (!parsed.success) {
    return c.json(
      {
        error: "Invalid snooze",
        details: fieldErrorsOf(parsed.error),
      },
      400,
    );
  }
  const snoozedUntil =
    parsed.data.hours === 0
      ? undefined // hours=0 clears the snooze
      : new Date(Date.now() + parsed.data.hours * 3_600_000).toISOString();
  await store.setAlertState({ monitorId: id, snoozedUntil });
  return c.json({ snoozedUntil: snoozedUntil ?? null });
});
