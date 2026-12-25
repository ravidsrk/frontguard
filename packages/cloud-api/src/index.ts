import { Hono, type Context, type MiddlewareHandler } from "hono";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { count } from "./count.js";
import type { Opens, Run, RunJob } from "./types.js";
import {
  getStore,
  isProduction,
  isProductionMisconfigured,
  type Bindings,
} from "./db/factory.js";
import {
  apiRateLimiter,
  clientIpFromHeaders,
  enforceRateLimit,
} from "./rate-limit.js";
import { currentMonth, type Store } from "./db/store.js";
import { hashKey } from "./auth/keys.js";
import { allocateDemoUserId } from "./auth/demo-user.js";
import {
  canUserApproveRun,
  canUserDeleteRun,
  canUserMutateRun,
  isRunAccessibleByUser,
} from "./auth/run-access.js";
import { approveRun } from "./approve-run.js";
import { pictureName } from "./run-pictures.js";
import { authRoutes } from "./routes/auth.js";
import { keyRoutes } from "./routes/keys.js";
import { screenshotRoutes } from "./routes/screenshots.js";
import { casRoutes } from "./routes/cas.js";
import { getScreenshotStore, type R2Bucket } from "./storage/screenshots.js";
import { monitorRoutes } from "./routes/monitors.js";
import { dashboardRoutes, sessionDashboardRoutes } from "./routes/dashboard.js";
import { messagePage, wantsHtml } from "./message-page.js";
import { REPORT_CSP } from "./report-html.js";
import { hasValidSessionSecret } from "./auth/session.js";
import { teamRoutes } from "./routes/teams.js";
import { can, roleAtLeast } from "./db/teams.js";
import { cannotCancel, endTeamSubscription, teamsErasedWith } from "./billing/cancel.js";
import { refundRun } from "./billing/refund.js";
import { beginDeletion, deleteHiddenRuns, sweepErasedAccounts } from "./deletions.js";
import { deleteRunImages, IMAGES_NOT_DELETED, purgeLateImages } from "./storage/run-images.js";
import { billingRoutes } from "./routes/billing.js";
import { checkLimit, getPlan } from "./billing/plans.js";
import { teamsToName, teamThatPays, usageOfPlan } from "./billing/usage.js";
import {
  MAX_ROUTES,
  MAX_VIEWPORTS,
  MAX_BROWSERS,
  MAX_FAN_OUT,
  clampLimit,
  plannedScreenshotCount,
} from "./limits.js";
import { consumeRunQueue } from "./queue.js";
import { runVerdict } from "./outcome.js";
import { pagesOfRun } from "./run-identity.js";
import { cancelQueuedRun, executeRun, failStaleRuns, giveUpRun, tellChecksOfErasedRuns, tellWaitingChecks } from "./run-pipeline.js";
import { assertComparable, distinct } from "./page-selection.js";
import { evaluateSpendCap } from "./billing/spend-cap.js";
import { deleteLeftoverMonitorRuns } from "./monitor-cleanup.js";
import { runScheduledChecks } from "./scheduler.js";
import { endIncidentsOf, type AlertEnv } from "./alerts/index.js";
import { PACKAGE_VERSION } from "./version.js";
import {
  SafeRenderTargetError,
  assertSafeRenderTarget,
  assertSafeRoutePaths,
} from "./security/render-target.js";
import { OPENAPI_SPEC } from "./openapi-spec.js";

// ---------------------------------------------------------------------------
// Types & helpers
// ---------------------------------------------------------------------------
type Variables = {
  apiKey: string;
  userId: string;
  store: Store;
};

/** Constant-time UTF-8 string comparison (Workers + Node safe). */
function timingSafeEqualStr(a: string, b: string): boolean {
  const aBytes = new TextEncoder().encode(a);
  const bBytes = new TextEncoder().encode(b);
  const maxLen = Math.max(aBytes.length, bBytes.length);
  let diff = aBytes.length ^ bBytes.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (aBytes[i] ?? 0) ^ (bBytes[i] ?? 0);
  }
  return diff === 0;
}

const LOCALHOST_ORIGIN_RE = /^http:\/\/localhost(:\d+)?$/;
const VERCEL_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();

// ---------------------------------------------------------------------------
// Zod validation schema for POST /v1/run
// ---------------------------------------------------------------------------
const runRequestSchema = z.object({
  url: z.url("url must be a valid URL"),
  routes: z
    .array(
      z.object({
        path: z.string().min(1),
        name: z.string().optional(),
      }),
    )
    .min(1)
    .max(MAX_ROUTES)
    .transform((routes) =>
      routes.filter(({ path }, i) => routes.findIndex((route) => route.path === path) === i),
    )
    .optional(),
  viewports: z
    .array(z.number().int().min(320).max(3840))
    .min(1)
    .max(MAX_VIEWPORTS)
    .transform(distinct)
    .optional(),
  browsers: z
    .array(z.enum(["chromium", "firefox", "webkit"]))
    .min(1)
    .max(MAX_BROWSERS)
    .transform(distinct)
    .optional(),
  threshold: z.number().min(0).max(1).optional(),
  ai: z
    .object({
      // Another name would use up AI quota without a key to call it with.
      provider: z
        .string()
        .transform((name) => name.toLowerCase())
        .pipe(z.enum(["openai", "anthropic"])),
      model: z.string().trim().min(1).optional(),
    })
    .nullable()
    .optional(),
  projectId: z.string().optional(),
  // CI linkage (Tasks 7.1/7.2): forwarded by the integrations. It names the site
  // of a run, and the Check Run that the GitHub App completes afterwards.
  github: z
    .object({
      owner: z.string(),
      repo: z.string(),
      prNumber: z.number().int().optional(),
      commitSha: z.string().optional(),
    })
    .optional(),
  checkRunId: z.number().int().optional(),
  installationId: z.number().int().optional(),
});

/** Headers of a message page. The API's own policy would block its styles. */
const approveBaselineOptionsSchema = z
  .object({
    actorKind: z.enum(["human", "agent", "model"]).optional(),
    confirmHumanReview: z.boolean().optional(),
    judgeMode: z.boolean().optional(),
    axeBlocked: z.boolean().optional(),
    axeViolationSummary: z.string().max(500).optional(),
    saveNotCompared: z.boolean().optional(),
  })
  .optional();

// ---------------------------------------------------------------------------
// Middleware — CORS (explicit origins; localhost allowed strictly outside prod)
// ---------------------------------------------------------------------------
app.use(
  "*",
  cors({
    origin: (origin, c) => {
      const allowed = ["https://frontguard.dev", "https://www.frontguard.dev"];
      if (!origin) return origin;
      if (allowed.includes(origin)) return origin;
      if (!isProduction(c.env) && LOCALHOST_ORIGIN_RE.test(origin)) {
        return origin;
      }
      return undefined;
    },
    credentials: true,
  }),
);

// ---------------------------------------------------------------------------
// Middleware — Security headers
// ---------------------------------------------------------------------------
app.use("*", async (c, next) => {
  await next();
  c.header("X-Content-Type-Options", "nosniff");
  c.header("X-Frame-Options", "DENY");
  c.header("X-XSS-Protection", "0");
  c.header("Referrer-Policy", "strict-origin-when-cross-origin");
  c.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (isProduction(c.env)) {
    c.header(
      "Strict-Transport-Security",
      "max-age=31536000; includeSubDomains",
    );
  }
  if (!c.res.headers.has("Content-Security-Policy")) {
    c.header("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
  }
});

// ---------------------------------------------------------------------------
// Middleware — Fail closed when production is declared but DB is missing (SEC-6)
// ---------------------------------------------------------------------------
app.use("*", async (c, next) => {
  if (isProductionMisconfigured(c.env)) {
    const problem = "Service misconfigured (DB binding missing in production)";
    return wantsHtml(c)
      ? messagePage(c, "This server is not set up", "Whoever runs it has to connect a database (binding DB).", 503)
      : c.text(problem, 503);
  }
  await next();
});

// ---------------------------------------------------------------------------
// Middleware — Resolve the store for every request (D1 in prod, memory in dev)
// ---------------------------------------------------------------------------
app.use("*", async (c, next) => {
  c.set("store", getStore(c.env));
  await next();
});

// ---------------------------------------------------------------------------
// Errors nobody handled: JSON for API clients, a page for people
// ---------------------------------------------------------------------------
const isPage = (c: Context) => wantsHtml(c) && !c.req.path.startsWith("/v1/");

app.onError((err, c) => {
  if (err instanceof HTTPException) return err.getResponse();
  console.error(`[http] ${c.req.method} ${c.req.path} failed`, err);
  return isPage(c)
    ? messagePage(c, "Something went wrong", "Please try again. If it keeps happening, contact whoever runs this service.", 500)
    : c.json({ error: "Internal server error" }, 500);
});

app.notFound((c) =>
  isPage(c)
    ? messagePage(c, "Page not found", "The address may be wrong or out of date.", 404)
    : c.json({ error: "Not found" }, 404),
);

// ---------------------------------------------------------------------------
// Health check (outside /v1/* — no auth required)
// ---------------------------------------------------------------------------
app.get("/health", (c) => c.json({ status: "ok", version: PACKAGE_VERSION }));

// The address of the server itself is what people type.
app.get("/", (c) => (wantsHtml(c) ? c.redirect("/dashboard") : c.notFound()));

// Public OpenAPI contract (mirrors apps/web/public/openapi.json)
app.get("/openapi.json", (c) => {
  c.header("Cache-Control", "public, max-age=3600");
  return c.json(OPENAPI_SPEC);
});

// ---------------------------------------------------------------------------
// Auth + API-key management routes (mounted before the /v1 guard so the OAuth
// callback and key bootstrap don't require a pre-existing key).
// ---------------------------------------------------------------------------
app.route("/auth", authRoutes);
app.route("/v1/keys", keyRoutes);
app.route("/v1/billing", billingRoutes);

// Fail closed (sec-1, cloud-4): in production the dashboard session secret MUST
// be configured (set + >= 32 chars). Without it we refuse to serve any
// dashboard route rather than silently signing `fg_session` cookies with the
// insecure fallback that ships in the published source — which would let anyone
// reading the OSS repo forge a cookie for any user. Returns 503 so an operator
// who forgot `wrangler secret put DASHBOARD_SESSION_SECRET` gets a clear signal.
// Dev/tests (ENVIRONMENT not set to production) keep their no-config UX.
const requireDashboardSecret: MiddlewareHandler<{
  Bindings: Bindings;
  Variables: Variables;
}> = async (c, next) => {
  if (isProduction(c.env) && !hasValidSessionSecret(c.env)) {
    return wantsHtml(c)
      ? messagePage(c, "The dashboard is not set up", "Whoever runs this server has to set DASHBOARD_SESSION_SECRET to at least 32 characters.", 503)
      : c.text("Dashboard not configured (DASHBOARD_SESSION_SECRET missing)", 503);
  }
  await next();
};
app.use("/dashboard", requireDashboardSecret);
app.use("/dashboard/*", requireDashboardSecret);

// Browser dashboard (session-cookie auth) — mounted before the /v1 guard so it
// is NOT behind the API-key requirement.
app.route("/dashboard", sessionDashboardRoutes);

// ---------------------------------------------------------------------------
// Middleware — Auth for all /v1/* routes
// ---------------------------------------------------------------------------
app.use("/v1/*", async (c, next) => {
  const clientIp = clientIpFromHeaders((name) => c.req.header(name));
  const apiKey = c.req.header("Authorization")?.replace("Bearer ", "");
  if (!apiKey) {
    const blocked = enforceRateLimit(c, `unauth:${clientIp}`);
    if (blocked) return blocked;
    return c.json({ error: "Missing API key" }, 401);
  }

  const store = c.get("store");
  let userId: string;

  if (isProduction(c.env)) {
    // Production: resolve the key hash to a user.
    const keyHash = await hashKey(apiKey);
    const record = await store.getApiKey(keyHash);
    if (!record) {
      const blocked = enforceRateLimit(c, `unauth:${clientIp}`);
      if (blocked) return blocked;
      return c.json({ error: "Invalid API key" }, 401);
    }
    userId = record.userId;
    await store.touchApiKey(keyHash, new Date().toISOString());
  } else {
    // Dev / tests: accept any token and scope data to a per-token demo user.
    // After erasure the old id stays locked, so the same token gets a new id.
    userId = await allocateDemoUserId(store, apiKey);
    if (!(await store.getUser(userId))) {
      await store.createUser({
        id: userId,
        plan: "free",
        createdAt: new Date().toISOString(),
      });
    }
  }

  c.set("apiKey", apiKey);
  c.set("userId", userId);
  await next();
});

// ---------------------------------------------------------------------------
// Middleware — Rate limiting for all /v1/* routes (keyed per authenticated user)
// ---------------------------------------------------------------------------
app.use("/v1/*", async (c, next) => {
  const blocked = enforceRateLimit(c, `user:${c.get("userId")}`);
  if (blocked) return blocked;
  await next();
});

// ---------------------------------------------------------------------------
// Screenshot + monitor routes (mounted after the /v1 auth guard above).
// ---------------------------------------------------------------------------
app.route("/v1/screenshots", screenshotRoutes);
app.route("/v1/monitors", monitorRoutes);
app.route("/v1/dashboard", dashboardRoutes);
app.route("/v1/teams", teamRoutes);
app.route("/v1/cas", casRoutes);

// ---------------------------------------------------------------------------
// POST /v1/run — Submit a visual regression run
// ---------------------------------------------------------------------------
/** Hands a run to the queue. False without a queue, or when it does not accept the message. */
async function enqueueRun(env: Bindings, runId: string): Promise<boolean> {
  if (!env.RUN_QUEUE) return false;
  try {
    await env.RUN_QUEUE.send({ runId });
    return true;
  } catch (err) {
    console.error(`[runs] run ${runId} was not queued, processing it in the request`, err);
    return false;
  }
}

const MAX_IDEMPOTENCY_KEY = 200;

app.post("/v1/run", (c) => submitRun(c));

// ---------------------------------------------------------------------------
// POST /v1/run/validate — Whether POST /v1/run would accept these settings. Starts nothing and costs nothing
// ---------------------------------------------------------------------------
app.post("/v1/run/validate", async (c) => {
  const res = await submitRun(c, true);
  if (res.ok) return c.json({ valid: true });
  if (res.status >= 500) return res;
  const { error, reason, about, setting, teams } = (await res.json()) as Record<string, unknown>;
  return c.json({ valid: false, status: res.status, error, reason, about, setting, teams });
});

/** Starts a run. With `onlyValidate` it stops before the limits of the plan, when nothing in the request itself is wrong. */
async function submitRun(
  c: Context<{ Bindings: Bindings; Variables: Variables }>,
  onlyValidate = false,
): Promise<Response> {
  const body = await c.req.json().catch(() => ({}));

  const parsed = runRequestSchema.safeParse(body);
  if (!parsed.success) {
    const fieldErrors = z.flattenError(parsed.error).fieldErrors;
    const fields = Object.keys(fieldErrors);
    return c.json(
      {
        error: `Invalid request: missing or invalid ${fields.length === 1 ? "field" : "fields"}: ${fields.join(", ")}`,
        details: fieldErrors,
        about: "settings",
      },
      400,
    );
  }

  const data = parsed.data;

  // Cross-service contract (#401): checkRunId / installationId may only be
  // supplied by authenticated GitHub App service-to-service requests.
  if (data.checkRunId !== undefined || data.installationId !== undefined) {
    const expectedSecret = c.env?.FRONTGUARD_CALLBACK_SECRET;
    const providedSecret = c.req.header("X-Frontguard-Callback-Secret");
    if (
      !expectedSecret ||
      !providedSecret ||
      !timingSafeEqualStr(providedSecret, expectedSecret)
    ) {
      return c.json(
        {
          error:
            "checkRunId and installationId require authenticated service-to-service authorization",
          about: "account",
        },
        403,
      );
    }
  }

  const asked = { url: data.url, projectId: data.projectId, github: data.github };
  let url: string;
  let routes: Run["routes"];
  let opens: Opens | undefined;
  const viewports = data.viewports ?? [1440];
  const browsers = data.browsers ?? ["chromium"];

  let about = "address";
  try {
    await assertSafeRenderTarget(data.url);
    about = "settings";
    assertSafeRoutePaths(data.url, data.routes ?? []);
    ({ url, routes, opens } = pagesOfRun(asked, data.routes));
    assertSafeRoutePaths(url, routes);
    assertComparable(routes.map((route) => route.path));
  } catch (err) {
    if (err instanceof SafeRenderTargetError) {
      return c.json({ error: err.message, about }, 400);
    }
    throw err;
  }

  const store = c.get("store");
  const userId = c.get("userId");

  if (await store.accountWritesClosed(userId)) {
    return c.json({ error: "Account erasure is in progress", about: "account" }, 409);
  }

  // A client that got no answer sends the request again, and must not pay for two runs.
  const idempotencyKey = c.req.header("Idempotency-Key")?.trim() || undefined;
  if (idempotencyKey && idempotencyKey.length > MAX_IDEMPOTENCY_KEY) {
    return c.json(
      { error: `Idempotency-Key is longer than ${MAX_IDEMPOTENCY_KEY} characters` },
      400,
    );
  }
  const repeated = async (): Promise<Response | null> => {
    if (!idempotencyKey || onlyValidate) return null;
    const existing = await store.getRunByIdempotencyKey(userId, idempotencyKey);
    if (!existing) return null;
    const paths = (list: Run["routes"]) => JSON.stringify(list.map((route) => route.path));
    const before = (await store.getStoredRun(existing.id))?.job?.opens;
    return existing.url === url && paths(existing.routes) === paths(routes) && JSON.stringify(before) === JSON.stringify(opens)
      ? c.json(runAccepted(existing.id), 202)
      : c.json({ error: "This Idempotency-Key was used for another url or other routes" }, 409);
  };
  const answer = await repeated();
  if (answer) return answer;

  const plannedScreenshots = plannedScreenshotCount(
    routes,
    viewports,
    browsers,
  );
  if (plannedScreenshots > MAX_FAN_OUT) {
    return c.json(
      {
        error: `Fan-out exceeds maximum (${plannedScreenshots} screenshots; limit is ${MAX_FAN_OUT}).`,
        fanOut: plannedScreenshots,
        maxFanOut: MAX_FAN_OUT,
        about: "settings",
      },
      400,
    );
  }

  // Project scoping (Task 8.1): if a projectId is supplied, the caller must be
  // a member of the project's team with run_tests capability. CI runs may also name
  // their repository. Any other name would silently start a history of its own.
  let projectTeamId: string | undefined;
  if (data.projectId) {
    const project = await store.getProjectById(data.projectId);
    if (project) {
      const member = await store.getMember(project.teamId, userId);
      if (!member || !can(member.role, "run_tests")) {
        return c.json(
          {
            error: "Not a member of the project team",
            reason: "The API key may not run tests for the team of this project.",
            about: "account",
            setting: "projectId",
          },
          403,
        );
      }
      projectTeamId = project.teamId;
    } else {
      const repository = `${data.github?.owner}/${data.github?.repo}`;
      if (!data.github || data.projectId.toLowerCase() !== repository.toLowerCase()) {
        return c.json(
          { error: `There is no project with the id "${data.projectId}". Check the id, or leave out projectId.`, about: "settings" },
          404,
        );
      }
      data.projectId = repository;
    }
  }

  // Plan enforcement (Task 8.2, DM-3): resolve plan from team scope when present.
  // Paid team plans meter against a shared team_usage pool; personal/free runs
  // stay on the per-user counter. Reject mismatched ?teamId= vs projectId and
  // enforce run_tests capability so read-only viewers cannot bill team quota.
  const queryTeamId = c.req.query("teamId");
  if (queryTeamId && projectTeamId && queryTeamId !== projectTeamId) {
    return c.json(
      {
        error: "teamId does not match the project's team",
        reason: "The project belongs to another team than the one that is set to pay.",
        about: "account",
        setting: "projectId",
      },
      400,
    );
  }
  let billingTeamId = queryTeamId ?? projectTeamId;
  const user = billingTeamId ? null : await store.getUser(userId);
  if (user) {
    const { team, question } = await teamThatPays(
      store,
      user,
      "Paid plan runs require a team scope (?teamId= or projectId on a team project).",
    );
    if (question) return c.json({ ...question, about: "account" }, 400);
    billingTeamId = team?.id;
  }
  let planId = user?.plan ?? "free";
  if (billingTeamId) {
    const member = await store.getMember(billingTeamId, userId);
    if (!member)
      return c.json(
        {
          error: "Not a member of the requested team",
          reason: "The API key has no access to the team that is set to pay.",
          about: "account",
        },
        403,
      );
    if (!can(member.role, "run_tests")) {
      return c.json(
        { error: "Read-only viewers cannot submit team runs", about: "account" },
        403,
      );
    }
    const team = await store.getTeam(billingTeamId);
    if (team) planId = team.plan;
  }
  if (onlyValidate) return c.json({ valid: true });
  const plan = getPlan(planId);
  /** Says which limit was reached, and which team could pay instead when none was named. */
  const overLimit = async (body: { error: string } & Record<string, unknown>) => {
    const { hint, teams } = billingTeamId
      ? { hint: "", teams: undefined }
      : await teamsToName(store, userId, " or the projectId of one of its projects");
    return c.json(
      { ...body, error: body.error + hint, reason: body.error, about: "account", teams, upgradeUrl: "https://frontguard.dev/pricing" },
      402,
    );
  };
  const month = currentMonth();
  const meterTeam = billingTeamId != null && plan.id !== "free";

  // Gate AI classification on plan entitlement before reserving run/screenshot quota.
  const aiCallsLimit = plan.limits.aiCallsPerMonth;
  if (data.ai && aiCallsLimit === 0) {
    return overLimit({
      error: `AI diff classification is not available on the ${plan.name} plan.`,
    });
  }

  // Enforce monthly sandbox compute minutes cap (sandboxMinutesPerMonth) using
  // the monotonic usage counter so deleted runs cannot reset monthly usage.
  const sandboxLimit = plan.limits.sandboxMinutesPerMonth;
  if (sandboxLimit !== null) {
    const usedSandboxMinutes = meterTeam
      ? ((await store.getTeamUsage(billingTeamId!, month)).sandboxMinutesUsed ?? 0)
      : ((await store.getUsage(userId, month)).sandboxMinutesUsed ?? 0);
    const sandboxCheck = checkLimit(plan, "sandboxMinutesPerMonth", usedSandboxMinutes);
    if (!sandboxCheck.allowed) {
      return overLimit({
        error: `Monthly sandbox compute limit reached (${sandboxLimit} minutes on the ${plan.name} plan).`,
        limit: sandboxLimit,
        current: usedSandboxMinutes,
      });
    }
  }

  /** Grows with what is reserved, so that exactly that is given back when a later step fails. */
  const job: RunJob = {
    ...(meterTeam ? { teamId: billingTeamId } : {}),
    month,
    screenshots: 0,
    aiCalls: 0,
    allowAi: aiCallsLimit !== 0,
    opens,
    checkRunId: data.checkRunId,
    installationId: data.installationId,
  };
  let counted = false;
  let shared = false;
  const giveBack = async (): Promise<void> => {
    if (!counted) return;
    counted = false;
    await refundRun(store, userId, job, shared);
  };

  // Atomic monthly reservations (CONC-1, COST-1, DM-3): reserve the run and
  // planned screenshot count up front so concurrent submissions cannot overshoot
  // limits and giant fan-out cannot spend compute before metering.
  try {
    const runLimit = plan.limits.runsPerMonth;
    if (runLimit !== null) {
      const reserved = meterTeam
        ? await store.tryReserveTeamRun(billingTeamId!, month, runLimit)
        : await store.tryReserveRun(userId, month, runLimit);
      if (!reserved) {
        const usage = meterTeam
          ? await store.getTeamUsage(billingTeamId!, month)
          : await store.getUsage(userId, month);
        return overLimit({
          error: `Monthly run limit reached (${runLimit} on the ${plan.name} plan).`,
          limit: runLimit,
          current: usage.runsCount,
        });
      }
    } else if (meterTeam) {
      await store.incrementTeamUsage(billingTeamId!, month, 1, 0);
    } else {
      await store.incrementUsage(userId, month, 1, 0);
    }
    counted = true;

    const screenshotLimit = plan.limits.screenshotsPerMonth;
    if (screenshotLimit !== null) {
      const reserved = meterTeam
        ? await store.tryReserveTeamScreenshots(
            billingTeamId!,
            month,
            screenshotLimit,
            plannedScreenshots,
          )
        : await store.tryReserveScreenshots(
            userId,
            month,
            screenshotLimit,
            plannedScreenshots,
          );
      if (!reserved) {
        await giveBack();
        const usage = meterTeam
          ? await store.getTeamUsage(billingTeamId!, month)
          : await store.getUsage(userId, month);
        return overLimit({
          error: `Monthly screenshot limit reached (${screenshotLimit} on the ${plan.name} plan).`,
          limit: screenshotLimit,
          current: usage.screenshotsCount,
          requested: plannedScreenshots,
        });
      }
    } else if (plannedScreenshots > 0) {
      if (meterTeam) {
        await store.incrementTeamUsage(
          billingTeamId!,
          month,
          0,
          plannedScreenshots,
        );
      } else {
        await store.incrementUsage(userId, month, 0, plannedScreenshots);
      }
    }
    job.screenshots = plannedScreenshots;

    // Reserve AI classification budget when AI analysis is requested.
    if (data.ai) {
      if (aiCallsLimit !== null) {
        const reservedAi = meterTeam
          ? await store.tryReserveTeamAiCalls(
              billingTeamId!,
              month,
              aiCallsLimit,
              plannedScreenshots,
            )
          : await store.tryReserveAiCalls(
              userId,
              month,
              aiCallsLimit,
              plannedScreenshots,
            );
        if (!reservedAi) {
          await giveBack();
          const usage = meterTeam
            ? await store.getTeamUsage(billingTeamId!, month)
            : await store.getUsage(userId, month);
          return overLimit({
            error: `Monthly AI classification limit reached (${aiCallsLimit} on the ${plan.name} plan).`,
            limit: aiCallsLimit,
            current: usage.aiCallsUsed ?? 0,
            requested: plannedScreenshots,
          });
        }
      } else if (meterTeam) {
        await store.incrementTeamAiCalls(billingTeamId!, month, plannedScreenshots);
      } else {
        await store.incrementAiCalls(userId, month, plannedScreenshots);
      }
      job.aiCalls = plannedScreenshots;
    }
  } catch (err) {
    await giveBack();
    throw err;
  }

  const runId = crypto.randomUUID();
  const run: Run = {
    id: runId,
    status: "queued",
    url,
    routes,
    viewports,
    browsers,
    threshold: data.threshold ?? 0.01,
    ai: data.ai ?? null,
    createdAt: new Date().toISOString(),
    results: null,
    reportUrl: null,
    projectId: data.projectId,
    github: data.github,
    checkRunId: data.checkRunId,
    installationId: data.installationId,
  };

  try {
    if (job.teamId) await store.addTeamMemberUsage(job.teamId, userId, month, 1, plannedScreenshots);
    shared = true;
    await store.createRun(run, userId, job, { idempotencyKey });
  } catch (err) {
    await giveBack();
    // The same request may have arrived twice at the same moment.
    const first = await repeated();
    if (first) return first;
    throw err;
  }

  // Spend-cap check (Task 15.7): fire an 80%/95% warning email once per tier.
  // Best-effort — failures must never block the run submission.
  try {
    const u = await store.getUser(userId);
    if (u) {
      await evaluateSpendCap(
        c.env ?? {},
        store,
        u,
        plan,
        month,
        new Date(),
        fetch,
        meterTeam ? billingTeamId : undefined,
      );
    }
  } catch (err) {
    console.warn("[spend-cap] evaluation failed", err);
  }

  // Record project run submission to the team activity feed. The run goes on without it.
  if (data.projectId && projectTeamId) {
    try {
      await store.recordActivity({
        id: crypto.randomUUID(),
        teamId: projectTeamId,
        userId,
        action: "run.submitted",
        target: runId,
        metadata: JSON.stringify({ projectId: data.projectId, url: run.url }),
        createdAt: new Date().toISOString(),
      });
    } catch (err) {
      console.error(`[runs] activity for run ${runId} was not recorded`, err);
    }
  }

  const env = c.env ?? {};
  if (!(await enqueueRun(env, runId))) {
    const processing = executeRun(env, runId, store).catch((err: unknown) => {
      console.error(`[runs] run ${runId} could not be processed`, err);
      // Nobody tries it again without a queue.
      return giveUpRun(env, store, runId);
    });
    try {
      c.executionCtx.waitUntil(processing);
    } catch {
      // Dev and tests without a Workers ExecutionContext.
      void processing;
    }
  }

  return c.json(runAccepted(runId), 202);
}

const runAccepted = (id: string) => ({
  id,
  status: "queued" as const,
  reportUrl: `/v1/reports/${id}`,
  statusUrl: `/v1/runs/${id}`,
});

// ---------------------------------------------------------------------------
// GET /v1/runs/:id — Check run status
// ---------------------------------------------------------------------------
app.get("/v1/runs/:id", async (c) => {
  const store = c.get("store");
  const userId = c.get("userId");
  const id = c.req.param("id");
  if (!(await isRunAccessibleByUser(store, id, userId))) {
    return c.json({ error: "Run not found" }, 404);
  }
  const run = await store.getRun(id);
  if (!run) return c.json({ error: "Run not found" }, 404);
  const finished = run.status === "completed" || run.status === "failed";
  return c.json(finished ? { ...run, outcome: runVerdict(run) } : run);
});

// ---------------------------------------------------------------------------
// GET /v1/runs — List runs
//
// Team-scoped (mcp-7): mirrors POST /v1/run's team handling. By default the
// caller sees their own runs plus runs from every team they belong to, so a
// personal MCP key still finds the runs a CI service account submitted under a
// shared team. An explicit `?teamId=` narrows to that team only and 403s for a
// non-member.
// ---------------------------------------------------------------------------
app.get("/v1/runs", async (c) => {
  const store = c.get("store");
  const userId = c.get("userId");
  const teamId = c.req.query("teamId");
  const limit = clampLimit(c.req.query("limit"), 50, 200);

  if (teamId) {
    const member = await store.getMember(teamId, userId);
    if (!member)
      return c.json({ error: "Not a member of the requested team" }, 403);
    const runs = await store.listRuns(userId, {
      teamIds: [teamId],
      includeOwn: false,
      limit,
    });
    return c.json({ runs, total: runs.length });
  }

  const teams = await store.listTeamsForUser(userId);
  const runs = await store.listRuns(userId, {
    teamIds: teams.map((t) => t.id),
    limit,
  });
  return c.json({ runs, total: runs.length });
});

// ---------------------------------------------------------------------------
// GET /v1/reports/:id — Get HTML report
// ---------------------------------------------------------------------------
app.get("/v1/reports/:id", async (c) => {
  const store = c.get("store");
  const userId = c.get("userId");
  const id = c.req.param("id");
  if (!(await isRunAccessibleByUser(store, id, userId))) {
    return c.json({ error: "Run not found" }, 404);
  }
  const run = await store.getRun(id);
  if (!run) return c.json({ error: "Run not found" }, 404);

  // 202 means "ask again". A failed run never gets a report.
  if (run.status === "failed") {
    return c.json({ error: run.error ?? "The run failed", status: run.status }, 410);
  }
  if (run.status !== "completed") {
    return c.json({ error: "Run not yet completed", status: run.status }, 202);
  }
  if (run.reportHtml) {
    c.header("Content-Security-Policy", REPORT_CSP);
    return c.html(run.reportHtml);
  }
  return c.json({ error: "No report available" }, 404);
});

// ---------------------------------------------------------------------------
// POST /v1/baselines/:runId/approve — Approve new baselines
// ---------------------------------------------------------------------------
app.post("/v1/baselines/:runId/approve", async (c) => {
  const store = c.get("store");
  const userId = c.get("userId");
  const id = c.req.param("runId");
  const run = await store.getRun(id);
  if (!run || !(await isRunAccessibleByUser(store, id, userId))) {
    return c.json({ error: "Run not found" }, 404);
  }

  if (!(await canUserApproveRun(store, id, userId))) {
    return c.json(
      {
        error:
          "Only a designated reviewer or team admin/owner can approve baselines",
      },
      403,
    );
  }

  const rawBody = await c.req.json().catch(() => undefined);
  const parsedOpts = approveBaselineOptionsSchema.safeParse(rawBody);
  if (!parsedOpts.success) {
    return c.json({ error: "Invalid approval options" }, 400);
  }
  const result = await approveRun(store, run, userId, parsedOpts.data);
  if (!result.approved) {
    return c.json(
      {
        approved: false,
        runId: id,
        error: result.reason,
        tally: result.tally,
      },
      409,
    );
  }
  return c.json({ approved: true, runId: id, notSaved: result.leftOut.map(pictureName) });
});

// ---------------------------------------------------------------------------
// DELETE /v1/account — Erase the calling account
//
// Deletes the user and the baselines, reports, and other rows that account
// owns. Finished runs, monitors and ignored regions of a project belong to its
// team: they go over to another owner of it. A different account's rows are not deleted. This does not deploy.
// ---------------------------------------------------------------------------
app.delete("/v1/account", async (c) => {
  const store = c.get("store");
  const userId = c.get("userId");
  const blobs = getScreenshotStore(c.env?.SCREENSHOTS as R2Bucket | undefined);
  const teams = await teamsErasedWith(store, userId);
  const kept = { erased: false, userId, runs: 0, baselines: 0, reports: 0 };
  const problem = teams.map((team) => cannotCancel(c.env, team)).find(Boolean);
  if (problem) return c.json({ ...kept, reason: "subscription-active", error: problem }, 409);
  const monitors = await store.listMonitors(userId);
  const alertStates = await store.getAlertStates(monitors.map(({ id }) => id));
  const result = await store.eraseAccount(userId, blobs, async () => {
    // Read again: another owner can have left in the meantime, and then this account takes the team with it.
    for (const team of await teamsErasedWith(store, userId)) {
      const blocked = await endTeamSubscription(c.env, store, team.id, "account");
      if (blocked) return blocked;
    }
    return undefined;
  });
  if (result.reason === "subscription-active") return c.json(result, 409);
  if (result.reason === "blob-delete-failed") return c.json({ ...result, error: IMAGES_NOT_DELETED }, 503);
  if (result.erased) {
    await tellChecksOfErasedRuns(c.env ?? {}, store).catch((err: unknown) =>
      console.error("[erasure] GitHub checks are told at the next cron tick", err),
    );
    await beginDeletion(c.env, store);
    const kept = new Set((await store.getMonitors([...alertStates.keys()])).map(({ id }) => id));
    for (const monitor of monitors) {
      const state = alertStates.get(monitor.id);
      if (state && !kept.has(monitor.id)) await endIncidentsOf(monitor, state);
    }
  }
  return c.json(result);
});

// ---------------------------------------------------------------------------
// DELETE /v1/runs/:id — Delete a run
// ---------------------------------------------------------------------------
app.delete("/v1/runs/:id", async (c) => {
  const store = c.get("store");
  const id = c.req.param("id");
  const userId = c.get("userId");
  const run = await store.getRun(id);
  if (!run) {
    return c.json({ deleted: false });
  }
  const ownerId = await store.getRunOwner(id);
  const allowed = await canUserDeleteRun(store, id, userId);
  if (!allowed) {
    const visibleOrFormerOwner =
      ownerId === userId || (await isRunAccessibleByUser(store, id, userId));
    if (visibleOrFormerOwner) {
      const error = run.baselinesApproved && (await canUserMutateRun(store, id, userId))
        ? `The screenshots of this run are baselines. ${
            ownerId === userId
              ? "Only a reviewer, admin or owner of the team can remove them."
              : "Only the person who started it, or an admin or owner of the team, can delete it."
          }`
        : "Forbidden";
      return c.json({ error }, 403);
    }
    return c.json({ deleted: false });
  }

  const effectiveOwner = ownerId ?? userId;
  const blobs = getScreenshotStore(c.env?.SCREENSHOTS as R2Bucket | undefined);
  // The images first: once the run is gone, nobody knows which ones were its own.
  try {
    await deleteRunImages(store, blobs, effectiveOwner, id);
  } catch (err) {
    console.error(`[runs] images of run ${id} were not deleted`, err);
    return c.json({ deleted: false, error: IMAGES_NOT_DELETED }, 503);
  }
  await cancelQueuedRun(c.env ?? {}, store, id);
  const stored = await store.getStoredRun(id);
  if (stored?.isCheckDue || stored?.run.status === "running") {
    // The cron tick tells the check, and then deletes the run. One that is running can still store images.
    await store.hideRun(id);
    return c.json({ deleted: true });
  }
  const deleted = await store.deleteRun(id, effectiveOwner);
  if (deleted) await purgeLateImages(blobs, effectiveOwner, id);
  return c.json({ deleted });
});

// ---------------------------------------------------------------------------
// GET /v1/usage — Usage stats for API key
// ---------------------------------------------------------------------------
app.get("/v1/usage", async (c) => {
  const store = c.get("store");
  const userId = c.get("userId");
  // The same team that POST /v1/run counts the runs of this key against.
  const named = c.req.query("teamId");
  if (named && !(await store.getMember(named, userId))) {
    return c.json({ error: "Not a member of the requested team" }, 403);
  }
  const { plan, runs, screenshots, teamId } = await usageOfPlan(
    store,
    userId,
    named ? await store.getTeam(named) : undefined,
  );
  return c.json({
    runs,
    screenshots,
    period: "current_month",
    plan: plan.id,
    limits: {
      runs: plan.limits.runsPerMonth,
      screenshots: plan.limits.screenshotsPerMonth,
    },
    ...(teamId ? { teamId } : {}),
  });
});

// ---------------------------------------------------------------------------
// POST /v1/integrations/vercel/install — Register a Vercel integration install
// ---------------------------------------------------------------------------
const vercelInstallSchema = z.object({
  configurationId: z.string().optional(),
  vercelTeamId: z.string().nullish(),
  vercelUserId: z.string().nullish(),
  installationType: z.string().optional(),
  teamId: z.string().optional(),
  projectId: z.string().optional(),
});

app.post("/v1/integrations/vercel/install", async (c) => {
  const configuredSecret = c.env?.VERCEL_INTEGRATION_SECRET;
  if (configuredSecret) {
    const provided = c.req.header("X-Vercel-Integration-Secret");
    if (!provided || !timingSafeEqualStr(provided, configuredSecret)) {
      return c.json(
        { error: "Invalid Vercel integration authorization" },
        403,
      );
    }
  } else if (isProduction(c.env)) {
    return c.json({ error: "Vercel integration is not configured" }, 503);
  }

  const store = c.get("store");
  const userId = c.get("userId");
  const parsed = vercelInstallSchema.safeParse(
    await c.req.json().catch(() => null),
  );
  if (!parsed.success) return c.json({ error: "Invalid JSON body" }, 400);
  const body = parsed.data;
  if (!body.configurationId || !VERCEL_ID_RE.test(body.configurationId)) {
    return c.json({ error: "configurationId is required and must be valid" }, 400);
  }
  if (body.vercelTeamId && !VERCEL_ID_RE.test(body.vercelTeamId)) {
    return c.json({ error: "Invalid vercelTeamId" }, 400);
  }
  if (body.vercelUserId && !VERCEL_ID_RE.test(body.vercelUserId)) {
    return c.json({ error: "Invalid vercelUserId" }, 400);
  }

  const teamKey = body.vercelTeamId ?? body.configurationId;
  const teamId = body.teamId ?? `vercel_${teamKey}`;
  const now = new Date().toISOString();
  const existing = await store.getTeam(teamId);
  if (existing) {
    // Prevent cross-tenant takeover / audit injection: caller must be an active
    // admin or owner of the existing team.
    const member = await store.getMember(teamId, userId);
    if (!member || !roleAtLeast(member.role, "admin")) {
      return c.json(
        { error: "Only team owners/admins can manage Vercel installations" },
        403,
      );
    }
  } else if (body.teamId) {
    return c.json({ error: "Team not found" }, 404);
  } else {
    await store.createTeam(
      {
        id: teamId,
        name: body.vercelTeamId
          ? `Vercel (${body.vercelTeamId})`
          : `Vercel (${body.configurationId})`,
        plan: "free",
        createdAt: now,
      },
      userId,
    );
  }

  if (body.projectId) {
    const project = await store.getProjectById(body.projectId);
    if (!project || project.teamId !== teamId) {
      return c.json({ error: "Project not found in target team" }, 404);
    }
  }

  await store.recordActivity({
    id: crypto.randomUUID(),
    teamId,
    userId,
    action: "integration.vercel.installed",
    target: body.configurationId,
    metadata: JSON.stringify({
      configurationId: body.configurationId,
      vercelTeamId: body.vercelTeamId ?? null,
      vercelUserId: body.vercelUserId ?? null,
      installationType: body.installationType ?? "external",
      ...(body.projectId ? { projectId: body.projectId } : {}),
    }),
    createdAt: now,
  });

  return c.json(
    {
      installed: true,
      teamId,
      configurationId: body.configurationId,
    },
    existing ? 200 : 201,
  );
});

// ---------------------------------------------------------------------------
// Export — Cloudflare Workers compatible (fetch + scheduled cron, Task 6.1)
// ---------------------------------------------------------------------------

/** Minimal Workers types to avoid a @cloudflare/workers-types dependency. */
interface ScheduledEvent {
  cron: string;
  scheduledTime: number;
}
interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

export default {
  fetch: app.fetch,
  /** Consumer of the optional `RUN_QUEUE`. */
  queue: consumeRunQueue,
  /** Cron trigger — fails stale runs, runs due monitors and removes the runs of deleted ones. */
  async scheduled(
    event: ScheduledEvent,
    env: Bindings & AlertEnv,
    ctx: ExecutionContext,
  ): Promise<void> {
    ctx.waitUntil(
      failStaleRuns(env).then((failed) => {
        if (failed > 0) console.error(`[scheduler] failed ${count(failed, "run")} that never finished`);
      }),
    );
    ctx.waitUntil(
      tellWaitingChecks(env).catch((err: unknown) => {
        console.error("[scheduler] waiting GitHub checks were not told their results", err);
      }),
    );
    ctx.waitUntil(
      deleteLeftoverMonitorRuns(env, getStore(env)).catch((err: unknown) => {
        console.error("[scheduler] runs of deleted monitors were not all removed", err);
      }),
    );
    ctx.waitUntil(
      deleteHiddenRuns(env, getStore(env)).catch((err: unknown) => {
        console.error("[deletions] the rest of what was deleted is left for the next tick", err);
      }),
    );
    ctx.waitUntil(
      sweepErasedAccounts(env, getStore(env)).catch((err: unknown) => {
        console.error("[deletions] images of erased accounts are looked for at the next tick", err);
      }),
    );
    // The planned time, because a tick that starts a moment early or late must not
    // make a monitor miss its turn.
    ctx.waitUntil(
      runScheduledChecks(env, new Date(event.scheduledTime)).then((res) => {
        console.log(
          `[scheduler] checked=${res.checked} processed=${res.processed} deferred=${res.deferred} alerted=${res.alerted} errors=${res.errors}`,
        );
      }),
    );
  },
};

// Also export the Hono app for tests and embedding.
export { app, apiRateLimiter };
