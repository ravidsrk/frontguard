/**
 * Cloudflare D1 implementation of the {@link Store} interface (Task 5.2).
 *
 * Uses the D1 prepared-statement API (`prepare().bind().first()/all()/run()`).
 * JSON blobs (run config/results) are serialised into TEXT columns.
 *
 * @module db/d1-store
 */

import { DELETED } from './teams.js';
import type {
  HiddenRun,
  Store,
  User,
  ApiKeyRecord,
  ScreenshotRecord,
  UsageRecord,
  UsageAlertState,
  ScreenshotDecision,
  ListRunsOptions,
  AccountErasureResult,
  FinishedRunCommit,
  RunBlobDeleter,
} from './store.js';
import { erasureBlockedBySoleOwnership, keepsImagesOf } from './account-erasure.js';
import { STOPPED_WITH_ACCOUNT } from '../stop-reasons.js';
import { withUserMutation } from './account-writes.js';
import { historyKey, type PageHistory } from './known-pages.js';
import { deleteCasMemoryPrefix } from '../storage/cas-memory.js';
import { byteLength, clampLimit, clampOffset, MAX_RUNNING_MINUTES, MAX_VALUE_BYTES, SWEEP_AFTER_MINUTES } from '../limits.js';
import { countResults, DELETED_RUN_ERROR, DELETED_RUNNING_ERROR, NO_COMPARISON_ERROR } from '../outcome.js';
import { withoutSecretParams } from '../cli/utils/redact.js';
import { shotKey } from '../expected-pages.js';
import { pageOf } from '../monitor-screenshots.js';
import { hasSpellings, pageKey, pageName } from '../page-spelling.js';
import { namedMonitor, pagePath, runIdentity } from '../run-identity.js';
import type { ChangeOfMonitor, DueMonitor, Monitor, MonitorNews, MonitorRun, MonitorRunStatus, MonitorAlertState, MonitorStop, PagesOfMonitors, PictureChange, ToldRecord } from './monitors.js';
import { changeOfMonitor, MONITOR_DUE_TOLERANCE_MS, newNews, newsOfStop, newStop } from './monitors.js';
import type {
  Team,
  TeamMember,
  TeamInvitation,
  TeamProject,
  TeamRole,
  BaselineApproval,
  TeamActivity,
  TeamUsage,
  PayerReads,
} from './teams.js';
import type { IgnoreMask } from './masks.js';
import type { RunAttachment, AttachmentKind } from './attachments.js';
import type { BillingEvent } from '../billing/stripe.js';
import type { TeamBilling } from '../billing/subscription.js';
import type { Run, RunJob, RunOrigin, RunResult, StoredRun } from '../types.js';
import type {
  BackgroundFailure,
  ListBackgroundFailuresOptions,
} from './background-failures.js';

/** Minimal D1 typings (avoids depending on @cloudflare/workers-types). */
export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = unknown>(): Promise<T | null>;
  all<T = unknown>(): Promise<{ results: T[] }>;
  run(): Promise<{ success: boolean; meta?: { changes?: number } }>;
}
export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  exec(query: string): Promise<unknown>;
  /** Runs prepared statements atomically (D1's transactional primitive). */
  batch(statements: D1PreparedStatement[]): Promise<unknown[]>;
}

interface RunRow {
  id: string;
  user_id: string;
  project_id: string | null;
  status: string;
  config: string;
  results: string | null;
  report_html: string | null;
  routes_count: number;
  regressions_count: number;
  baselines_approved: number;
  error: string | null;
  created_at: string;
  completed_at: string | null;
  version?: number;
  monitor_id?: string | null;
}

const OPTIMISTIC_MAX_RETRIES = 5;

/** Column projection for run list / baseline queries — intentionally omits multi-MB `report_html`. */
const RUN_SUMMARY_COLUMNS =
  'id, user_id, project_id, status, config, results, NULL AS report_html, routes_count, regressions_count, baselines_approved, error, created_at, completed_at, version';

/** Maximum teamIds bound into a single D1 `IN (...)` query (D1 hard cap is 100 params). */
const D1_TEAM_ID_CHUNK_SIZE = 50;

class OptimisticConflictError extends Error {
  constructor(entity: string, id: string) {
    super(`optimistic concurrency conflict: ${entity} ${id}`);
    this.name = 'OptimisticConflictError';
  }
}

/** Serialises a Run's mutable, JSON-friendly config fields. */
function runConfig(run: Run): string {
  return JSON.stringify({
    url: run.url,
    routes: run.routes,
    viewports: run.viewports,
    browsers: run.browsers,
    threshold: run.threshold,
    maxHeight: run.maxHeight,
    viewportHeight: run.viewportHeight,
    ai: run.ai,
    reportUrl: run.reportUrl,
    projectId: run.projectId,
    ...(typeof run.duration === 'number' && Number.isFinite(run.duration)
      ? { duration: run.duration }
      : {}),
    // CI linkage (owner/repo/prNumber/commitSha). Folded into the config blob
    // rather than dedicated columns so no schema migration is required. The MCP
    // `list_regressions` / `recent_runs` tools filter on this, so dropping it
    // here is what left them returning empty in production (mcp-1).
    github: run.github,
    ...(run.hasBaseline ? { hasBaseline: true } : {}),
    ...(run.notChecked?.length ? { notChecked: run.notChecked, notCheckedReasons: run.notCheckedReasons } : {}),
  });
}

/**
 * The indexed name that finds the runs of a site or repository without a registered project.
 * Checks of a monitor have none: they are compared within the monitor.
 */
function projectSlug(run: Run, isRegisteredProject: boolean, monitorId?: string | null): string | null {
  return isRegisteredProject || monitorId ? null : (runIdentity(run) ?? null);
}

/** Reconstructs a Run from a D1 row. */
function rowToRun(row: RunRow): Run {
  const cfg = JSON.parse(row.config) as Partial<Run>;
  // Older runs were stored with the secrets in their address, and with other spellings of a page.
  const named = <T extends { path: string }>(route: T): T => (typeof route.path === 'string' ? { ...route, path: pageName(route.path) } : route);
  return {
    id: row.id,
    status: row.status as Run['status'],
    url: withoutSecretParams(cfg.url ?? ''),
    routes: (cfg.routes ?? [{ path: '/' }]).map(named),
    viewports: cfg.viewports ?? [1440],
    browsers: cfg.browsers ?? ['chromium'],
    threshold: cfg.threshold ?? 0.01,
    ...(cfg.maxHeight ? { maxHeight: cfg.maxHeight } : {}),
    ...(cfg.viewportHeight ? { viewportHeight: cfg.viewportHeight } : {}),
    ai: cfg.ai ?? null,
    createdAt: row.created_at,
    completedAt: row.completed_at ?? undefined,
    duration: typeof cfg.duration === 'number' && Number.isFinite(cfg.duration) ? cfg.duration : undefined,
    results: row.results
      ? onePerPage(JSON.parse(row.results) as RunResult[] | null)
      : null,
    reportUrl: cfg.reportUrl ?? null,
    reportHtml: row.report_html ?? undefined,
    baselinesApproved: row.baselines_approved === 1,
    projectId: row.project_id ?? cfg.projectId ?? undefined,
    error: row.error ?? undefined,
    github: cfg.github ?? undefined,
    ...(cfg.hasBaseline ? { hasBaseline: true } : {}),
    ...(cfg.notChecked?.length ? { notChecked: cfg.notChecked, notCheckedReasons: cfg.notCheckedReasons } : {}),
  };
}

/** The results with the names of their pages. A run that had a page in two spellings has the newest result of it. */
function onePerPage(results: RunResult[] | null): RunResult[] | null {
  if (!results) return null;
  const newest = new Map<string, { spelling: string; at: number }>();
  const named: Array<RunResult | undefined> = [];
  for (const result of results) {
    const row = { ...result, route: pageName(result.route) };
    const key = `${pageOf(row)} ${row.browser ?? ''}`;
    const other = newest.get(key);
    const isOther = other !== undefined && other.spelling !== result.route;
    if (isOther && (named[other.at]?.timestamp ?? '') > (row.timestamp ?? '')) continue;
    const at = isOther ? other.at : named.length;
    named[at] = row;
    newest.set(key, { spelling: result.route, at });
  }
  return named as RunResult[];
}

/** Holds for a `team_members` row whose team keeps an owner without it. */
const NOT_LAST_OWNER = `(role != 'owner' OR EXISTS (
  SELECT 1 FROM team_members o
  WHERE o.team_id = team_members.team_id AND o.role = 'owner' AND o.user_id != team_members.user_id))`;

/**
 * Gives people the best plan of the teams they own, like `syncUserPlanFromTeams`. In the batch that changes who owns
 * a team, so that nobody keeps the plan of a team they lost. `which` says who. `except` is a team that they are about to lose.
 */
const planOfOwned = (which: string, except = "''") => `UPDATE users SET plan = coalesce((
  SELECT t.plan FROM team_members own JOIN teams t ON t.id = own.team_id
  WHERE own.user_id = users.id AND own.role = 'owner' AND t.id != ${except} AND t.deleted_at IS NULL AND t.plan IN ('pro', 'business')
  ORDER BY t.plan LIMIT 1), 'free') WHERE ${which}`; // the better one comes first by name

/**
 * Ids of the checks that a new one can be compared with: the best one for each page that `which` holds for.
 * Checks from before pages were stored with their pictures count as one page.
 */
const bestChecks = (scope: 'monitor_id' | 'user_id', which: string, order: string): string => `
  SELECT id FROM (
    SELECT m.id, ROW_NUMBER() OVER (
      PARTITION BY m.monitor_id,
        CASE WHEN shot.type = 'object' THEN json_extract(shot.value, '$.viewport') || ' ' || json_extract(shot.value, '$.route') ELSE '' END
      ORDER BY ${order}) AS position
    FROM monitor_runs m, json_each(m.screenshots) shot
    WHERE m.${scope} = ?1 AND ${OF_THIS_ADDRESS} AND ${which})
  WHERE position = 1`;

/** Which of the checks without an approval comes first: the oldest one when the picture is `fixed`. */
const passedOrder = (fixed: boolean, table = ''): string =>
  fixed ? `${table}created_at ASC` : `${table}status = 'passed' DESC, ${table}created_at DESC`;

const passedChecks = (scope: 'monitor_id' | 'user_id', fixed: boolean): string =>
  bestChecks(
    scope,
    `(m.status IN ('passed', 'error') OR CASE shot.type WHEN 'object' THEN json_extract(shot.value, '$.first') END = 1) AND (shot.type != 'object' OR json_extract(shot.value, '$.rejected') IS NULL)`,
    passedOrder(fixed, 'm.'),
  );

/** Holds for a check `m` whose run is approved now. */
const APPROVED = `EXISTS (SELECT 1 FROM runs WHERE runs.id = m.run_id AND runs.baselines_approved = 1)`;
/** Also holds only for the pictures `shot` that the approval did not leave out. */
const APPROVED_PICTURE = `${APPROVED} AND (shot.type != 'object' OR json_extract(shot.value, '$.leftOut') IS NULL)`;

/**
 * No check may be compared with images that are deleted, or link to their run. Goes before the deletion of the runs
 * that the condition `runs` selects.
 */
const forgetRuns = (runs: string): string =>
  `UPDATE monitor_runs SET screenshots = NULL, run_id = NULL WHERE run_id IN (SELECT id FROM runs WHERE ${runs})`;

/** The projects of deleted teams, and those that were deleted themselves. */
const DELETED_PROJECTS = `SELECT p.id FROM teams t JOIN team_projects p ON p.team_id = t.id WHERE t.deleted_at IS NOT NULL`;
/** Holds for a run that nobody can see, because its project was deleted. */
const IS_HIDDEN = `EXISTS (SELECT 1 FROM team_projects p JOIN teams t ON t.id = p.team_id WHERE p.id = runs.project_id AND t.deleted_at IS NOT NULL)`;

/** Holds for one of `runs` when there may be something to compare it with: a page of its project or site was compared or answered about. */
const MAY_HAVE_BASELINE = `(EXISTS (SELECT 1 FROM known_pages k WHERE k.history = coalesce(runs.project_id, runs.user_id || ' ' || runs.project_slug))
  OR EXISTS (SELECT 1 FROM runs base WHERE base.project_id = runs.project_id AND base.baselines_approved = 1)
  OR (runs.project_id IS NULL AND EXISTS (SELECT 1 FROM runs base
    WHERE base.user_id = runs.user_id AND base.project_slug = runs.project_slug AND base.project_id IS NULL AND base.baselines_approved = 1)))`;
/** Notes that on the unfinished runs that `runs` selects, before it cannot be found out any more. */
const noteBaselines = (runs: string): string =>
  `UPDATE runs SET config = json_set(config, '$.hasBaseline', json('true')) WHERE status IN ('queued', 'running') AND ${runs} AND ${MAY_HAVE_BASELINE}`;
/** Keeps what the GitHub checks need that wait for a run of `?1`, and nothing about the person. `?2` is the time. */
const KEEP_CHECKS = `INSERT OR REPLACE INTO checks_of_erased_runs (run_id, run, due, created_at)
  SELECT id, json_object('id', id, 'createdAt', created_at,
      'status', CASE WHEN status IN ('queued', 'running') THEN 'failed' ELSE status END,
      'error', CASE WHEN status = 'queued' THEN '${DELETED_RUN_ERROR}' WHEN status = 'running' THEN '${DELETED_RUNNING_ERROR}' WHEN error = '${NO_COMPARISON_ERROR}' THEN error END,
      'hasBaseline', json(CASE WHEN json_extract(config, '$.hasBaseline') THEN 'true' ELSE 'false' END),
      'results', json((SELECT json_group_array(json_object('status', json_extract(result.value, '$.status'))) FROM json_each(runs.results) result)),
      'github', json_object('owner', json_extract(config, '$.github.owner'), 'repo', json_extract(config, '$.github.repo'), 'commitSha', json_extract(config, '$.github.commitSha')),
      'checkRunId', json_extract(job, '$.checkRunId'), 'installationId', json_extract(job, '$.installationId')),
    CASE WHEN status = 'running' THEN strftime('%Y-%m-%dT%H:%M:%fZ', coalesce(started_at, created_at), '+${MAX_RUNNING_MINUTES} minutes') ELSE ?2 END,
    created_at
  FROM runs WHERE user_id = ?1 AND check_due IS NOT NULL AND json_extract(config, '$.github.commitSha') IS NOT NULL`;
/** Gives a team back what the queued runs of `?1` reserved. */
const GIVE_BACK_TO_TEAMS = `UPDATE team_usage SET runs_count = MAX(0, runs_count - queued.runs),
    screenshots_count = MAX(0, screenshots_count - queued.screenshots), ai_calls_used = MAX(0, ai_calls_used - queued.ai_calls)
  FROM (SELECT json_extract(job, '$.teamId') AS team_id, json_extract(job, '$.month') AS month, COUNT(*) AS runs,
      SUM(json_extract(job, '$.screenshots')) AS screenshots, SUM(json_extract(job, '$.aiCalls')) AS ai_calls
    FROM runs WHERE user_id = ?1 AND status = 'queued' AND json_extract(job, '$.teamId') IS NOT NULL GROUP BY 1, 2) queued
  WHERE team_usage.team_id = queued.team_id AND team_usage.month = queued.month`;

/** Another owner of the team of a project, the one who joined first, when `?1` leaves. A team that goes with the account has none. */
const heirOf = (projectId: string): string => `(SELECT heir.user_id FROM team_projects p JOIN team_members heir ON heir.team_id = p.team_id
  WHERE p.id = ${projectId} AND heir.role = 'owner' AND heir.user_id != ?1 ORDER BY heir.created_at, heir.user_id LIMIT 1)`;
/** The addresses of a monitor without those in the list `?2`, which are of the person who leaves. */
const OTHER_ADDRESSES = `(SELECT json_group_array(address.value) FROM json_each(monitors.alerts, '$.email') address WHERE lower(address.value) NOT IN (SELECT value FROM json_each(?2)))`;
/** Adds what a column of `users` has now to the earlier addresses and logins of the person. */
const rememberName = (column: string): string =>
  `(SELECT json_group_array(name) FROM (SELECT value AS name FROM json_each(coalesce(former_names, '[]')) UNION SELECT lower(${column})))`;
/** The addresses and logins of `?1` in lower case, with the earlier ones that nobody else has now. */
const NAMES_OF_PERSON = `SELECT lower(email) AS name FROM users WHERE id = ?1 AND email != ''
  UNION SELECT lower(github_login) FROM users WHERE id = ?1 AND github_login != ''
  UNION SELECT former.value FROM users, json_each(users.former_names) former WHERE users.id = ?1
    AND former.value NOT IN (SELECT lower(email) FROM users WHERE id != ?1 AND email IS NOT NULL UNION SELECT lower(github_login) FROM users WHERE id != ?1 AND github_login IS NOT NULL)`;
/** Whether a row of monitor_alert_state says that the monitor is stopped. One that somebody ended by a resume leaves room for another. */
const IS_STOPPED = `s.stop IS NOT NULL AND json_extract(s.stop, '$.isOver') IS NULL`;
/** Whether a monitor has a stop that no check has ended yet. */
const HAS_STOP = `EXISTS (SELECT 1 FROM monitor_alert_state s WHERE s.monitor_id = monitors.id AND s.stop IS NOT NULL)`;
/** Its last turn was no check, see `checkedSomething`. */
const WAS_SKIPPED = `(SELECT r.attempts FROM monitor_runs r WHERE r.monitor_id = monitors.id ORDER BY r.created_at DESC LIMIT 1) = 0`;
/** The same as `isMonitorDue`. `?1` is the time, and `?2` how many seconds a check may come early. */
const INTERVAL_IS_OVER = `(last_run_at IS NULL OR last_run_at < coalesce(changed_at, '') OR unixepoch(?1) - unixepoch(last_run_at) >= interval_minutes * 60 - ?2)`;
const IS_FREE = `(leased_until IS NULL OR leased_until < ?1)`;
/** A check is over, or does not count any more. */
const NO_LEASE = `leased_until = NULL, unfinished_checks = 0`;
/** The ids in a parameter. D1 takes a hundred parameters, but a long text in one. */
const IN = (parameter: string): string => `IN (SELECT value FROM json_each(${parameter}))`;
/** What changes in a monitor that Frontguard turns off. */
const TURNED_OFF = `last_status = CASE WHEN enabled = 1 THEN 'error' ELSE last_status END, enabled = 0, ${NO_LEASE}`;
/** What a change by the owner does to a row of monitor_alert_state, see `changeOfMonitor`. */
const ABOUT_STOP = `json_extract(news, '$.isAboutStop')`;
const AFTER_CHANGE: Record<NonNullable<ChangeOfMonitor['alerts']>, string> = {
  paused: 'stop = NULL, news = NULL',
  resumed: `stop = json_set(stop, '$.isOver', json('true')), news = NULL`,
  unknown: `news = CASE WHEN ${ABOUT_STOP} THEN news END`,
  channels: `news = json_patch(news, ?3)`,
};
/** Holds for a check `m` that shows the address its monitor has now. */
const OF_THIS_ADDRESS = `m.created_at >= coalesce((SELECT address_since FROM monitors WHERE id = m.monitor_id), '')`;
const EMAIL_OF_HEIR = `(SELECT email FROM users WHERE id = ${heirOf('monitors.project_id')})`;
/** The teams in which a person is the only member. */
const ALONE_IN_TEAM = `SELECT team_id FROM team_members WHERE user_id = ?1
  AND NOT EXISTS (SELECT 1 FROM team_members other WHERE other.team_id = team_members.team_id AND other.user_id != ?1)`;

/** Who gets a finished run of `?1`: it goes with its project, or with its monitor. */
const HEIR_OF_RUN = `CASE WHEN runs.status NOT IN ('queued', 'running') THEN coalesce(${heirOf('runs.project_id')},
  ${heirOf('(SELECT project_id FROM monitors WHERE monitors.id = runs.monitor_id)')}) END`;

/** Orders roles like `roleAtLeast`. */
const roleRank = (column: string): string =>
  `CASE ${column} WHEN 'owner' THEN 3 WHEN 'admin' THEN 2 WHEN 'member' THEN 1 ELSE 0 END`;

/** D1-backed store. */
export class D1Store implements Store {
  constructor(private readonly db: D1Database) {}

  async createUser(user: User): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO users (id, github_id, github_login, email, plan, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (github_id) DO NOTHING`,
      )
      .bind(
        user.id,
        user.githubId ?? null,
        user.githubLogin ?? null,
        user.email ?? null,
        user.plan,
        user.createdAt,
      )
      .run();
  }
  async getUser(id: string): Promise<User | null> {
    const row = await this.db.prepare(`SELECT * FROM users WHERE id = ?`).bind(id).first<Record<string, unknown>>();
    return row ? userFromRow(row) : null;
  }
  async getUsers(ids: string[]): Promise<User[]> {
    const { results } = await this.db.prepare(`SELECT * FROM users WHERE id ${IN('?1')}`).bind(JSON.stringify(ids)).all<Record<string, unknown>>();
    return results.map(userFromRow);
  }
  async getUserByGithubId(githubId: string): Promise<User | null> {
    const row = await this.db
      .prepare(`SELECT * FROM users WHERE github_id = ?`)
      .bind(githubId)
      .first<Record<string, unknown>>();
    return row ? userFromRow(row) : null;
  }
  async updateUserPlan(ids: string | string[], plan: string): Promise<void> {
    await this.db.prepare(`UPDATE users SET plan = ?2 WHERE id ${IN('?1')}`).bind(JSON.stringify([ids].flat()), plan).run();
  }
  async updateUserIdentity(id: string, patch: { email?: string; githubLogin?: string }): Promise<void> {
    const changes = [['email', patch.email], ['github_login', patch.githubLogin]].flatMap(([column, value]) =>
      value === undefined
        ? []
        : [
            this.db.prepare(`UPDATE users SET former_names = ${rememberName(column!)}, ${column} = NULL WHERE lower(${column}) = lower(?1) AND id != ?2 AND github_id IS NOT NULL`).bind(value, id),
            this.db.prepare(`UPDATE users SET former_names = ${rememberName(column!)} WHERE id = ?2 AND lower(${column}) != lower(?1)`).bind(value, id),
            this.db.prepare(`UPDATE users SET ${column} = ?1 WHERE id = ?2`).bind(value, id),
          ],
    );
    if (changes.length > 0) await this.db.batch(changes);
  }

  async eraseAccount(
    userId: string,
    blobs?: RunBlobDeleter,
    endSubscriptions?: () => Promise<string | undefined>,
  ): Promise<AccountErasureResult> {
    return withUserMutation(userId, async () => {
      try {
        return await this.eraseAccountUnlocked(userId, blobs, endSubscriptions);
      } catch (err) {
        // The account is still there, so it must not stay closed for writing.
        if (await this.getUser(userId).catch(() => null)) {
          await this.reopenAccountWrites(userId).catch((reopenErr: unknown) =>
            console.error(`[erasure] writes of ${userId} stayed closed`, reopenErr),
          );
        }
        throw err;
      }
    });
  }

  async closeAccountWrites(userId: string): Promise<void> {
    const closedAt = new Date().toISOString();
    await this.db
      .prepare(
        `INSERT INTO account_write_locks (user_id, closed_at) VALUES (?, ?)
         ON CONFLICT(user_id) DO UPDATE SET closed_at = excluded.closed_at`,
      )
      .bind(userId, closedAt)
      .run();
  }
  async reopenAccountWrites(userId: string): Promise<void> {
    for (let attempt = 0; attempt < 5; attempt++) {
      await this.flushPendingRunUpdates(userId);
      const res = await this.db
        .prepare(
          `DELETE FROM account_write_locks WHERE user_id = ?
           AND NOT EXISTS (SELECT 1 FROM pending_run_updates WHERE user_id = ?)`,
        )
        .bind(userId, userId)
        .run();
      if ((res.meta?.changes ?? 0) > 0 || !(await this.accountWritesClosed(userId))) {
        await this.flushPendingRunUpdates(userId);
        return;
      }
    }
    await this.flushPendingRunUpdates(userId);
    await this.db.prepare(`DELETE FROM account_write_locks WHERE user_id = ?`).bind(userId).run();
    await this.flushPendingRunUpdates(userId);
  }
  async accountWritesClosed(userId: string): Promise<boolean> {
    const row = await this.db
      .prepare(`SELECT user_id FROM account_write_locks WHERE user_id = ?`)
      .bind(userId)
      .first<{ user_id: string }>();
    return row != null;
  }
  async accountWriteLockClosedAt(userId: string): Promise<string | null> {
    const row = await this.db
      .prepare(`SELECT closed_at FROM account_write_locks WHERE user_id = ?`)
      .bind(userId)
      .first<{ closed_at: string }>();
    return row?.closed_at ?? null;
  }
  async listAbandonedErasures(before: string, limit: number): Promise<string[]> {
    const { results } = await this.db
      .prepare(`SELECT user_id FROM account_write_locks WHERE closed_at < ? AND user_id IN (SELECT id FROM users) ORDER BY random() LIMIT ?`)
      .bind(before, limit)
      .all<{ user_id: string }>();
    return results.map(({ user_id }) => user_id);
  }
  async listAccountsToSweep(now: string, limit: number): Promise<string[]> {
    const { results } = await this.db
      .prepare(`SELECT user_id FROM account_write_locks WHERE sweep_due <= ? ORDER BY random() LIMIT ?`)
      .bind(now, limit)
      .all<{ user_id: string }>();
    return results.map(({ user_id }) => user_id);
  }
  async accountSwept(userId: string): Promise<void> {
    if (userId.startsWith(DELETED)) return this.reopenAccountWrites(userId); // a team, whose id may be used again
    await this.db.prepare(`UPDATE account_write_locks SET sweep_due = NULL WHERE user_id = ?`).bind(userId).run();
  }
  async existingRuns(ids: string[]): Promise<Set<string>> {
    const { results } = await this.db.prepare(`SELECT id FROM runs WHERE id ${IN('?1')}`).bind(JSON.stringify(ids)).all<{ id: string }>();
    return new Set(results.map(({ id }) => id));
  }
  async commitFinishedRun(
    userId: string,
    run: Run,
    afterWritten?: () => Promise<void>,
  ): Promise<FinishedRunCommit> {
    return withUserMutation(userId, async () => {
      // Park the update ONLY while BOTH the erasure lock and user row exist.
      const saved = await this.savePendingRunUpdate(userId, run);
      if (saved) return 'pending';

      const user = await this.getUser(userId);
      if (!user) {
        await this.deletePendingRunUpdate(run.id);
        return 'skipped';
      }
      if (await this.accountWritesClosed(userId)) {
        // Lock was acquired between the first attempt and now; retry with the
        // same atomic EXISTS(users) + EXISTS(account_write_locks) guard — never force.
        const savedRetry = await this.savePendingRunUpdate(userId, run);
        return savedRetry ? 'pending' : 'skipped';
      }
      await this.updateRun(run.id, run);
      await this.deletePendingRunUpdate(run.id);
      await afterWritten?.();
      return 'written';
    });
  }

  private async savePendingRunUpdate(userId: string, run: Run): Promise<boolean> {
    const payload = JSON.stringify(run);
    const updatedAt = new Date().toISOString();
    const sql = `INSERT INTO pending_run_updates (run_id, user_id, payload, updated_at)
       SELECT ?, ?, ?, ?
       WHERE EXISTS (SELECT 1 FROM account_write_locks WHERE user_id = ?)
         AND EXISTS (SELECT 1 FROM users WHERE id = ?)
       ON CONFLICT(run_id) DO UPDATE SET
         user_id = excluded.user_id,
         payload = excluded.payload,
         updated_at = excluded.updated_at
       WHERE EXISTS (SELECT 1 FROM account_write_locks WHERE user_id = excluded.user_id)
         AND EXISTS (SELECT 1 FROM users WHERE id = excluded.user_id)`;
    const res = await this.db
      .prepare(sql)
      .bind(run.id, userId, payload, updatedAt, userId, userId)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }

  private async deletePendingRunUpdate(runId: string): Promise<void> {
    await this.db.prepare(`DELETE FROM pending_run_updates WHERE run_id = ?`).bind(runId).run();
  }

  private async flushPendingRunUpdates(userId: string): Promise<void> {
    if (!(await this.getUser(userId))) {
      await this.db.prepare(`DELETE FROM pending_run_updates WHERE user_id = ?`).bind(userId).run();
      return;
    }
    const { results } = await this.db
      .prepare(`SELECT run_id, payload FROM pending_run_updates WHERE user_id = ?`)
      .bind(userId)
      .all<{ run_id: string; payload: string }>();
    for (const row of results) {
      const run = JSON.parse(row.payload) as Run;
      await this.updateRun(row.run_id, run);
      await this.db
        .prepare(`DELETE FROM pending_run_updates WHERE run_id = ? AND payload = ?`)
        .bind(row.run_id, row.payload)
        .run();
    }
  }

  private async eraseAccountUnlocked(
    userId: string,
    blobs?: RunBlobDeleter,
    endSubscriptions?: () => Promise<string | undefined>,
  ): Promise<AccountErasureResult> {
    const user = await this.getUser(userId);
    if (!user) return { erased: false, userId, runs: 0, baselines: 0, reports: 0 };

    const { results: memberRows } = await this.db
      .prepare(
        `SELECT team_id, user_id, role FROM team_members
         WHERE team_id IN (SELECT team_id FROM team_members WHERE user_id = ? AND role = 'owner')`,
      )
      .bind(userId)
      .all<{ team_id: string; user_id: string; role: string }>();
    if (
      erasureBlockedBySoleOwnership(
        userId,
        memberRows.map((row) => ({ teamId: row.team_id, userId: row.user_id, role: row.role })),
      )
    ) {
      return { erased: false, userId, runs: 0, baselines: 0, reports: 0, reason: 'sole-owner' };
    }

    // Close writes BEFORE snapshotting runs/attachments/solo-teams so concurrent
    // uploads cannot race past the snapshot window.
    await this.closeAccountWrites(userId);

    const { results: runRows } = await this.db
      .prepare(
        `SELECT id, ${HEIR_OF_RUN} AS heir, report_html IS NOT NULL AND report_html != '' AS has_report,
           (SELECT COUNT(*) FROM screenshots WHERE run_id = runs.id AND type = 'baseline') AS baselines
         FROM runs WHERE user_id = ?1`,
      )
      .bind(userId)
      .all<{ id: string; heir: string | null; has_report: number; baselines: number }>();
    const keptRuns = new Set(runRows.filter((row) => row.heir).map((row) => row.id));
    const erasedRuns = runRows.filter((row) => !row.heir);
    const runIds = erasedRuns.map((row) => row.id);
    const reports = erasedRuns.filter((row) => Number(row.has_report) === 1).length;
    const baselines = erasedRuns.reduce((sum, row) => sum + Number(row.baselines), 0);
    // Collect attachment R2 keys for both owned runs and cross-user attachments uploaded by userId.
    const { results: attachmentRows } = await this.db
      .prepare(
        `SELECT run_id, r2_key FROM run_attachments
         WHERE run_id IN (SELECT id FROM runs WHERE user_id = ?1)
            OR substr(r2_key, 1, length(?1) + 1) = ?1 || '/'`,
      )
      .bind(userId)
      .all<{ run_id: string; r2_key: string }>();
    const attachmentKeys = attachmentRows.filter((row) => !keptRuns.has(row.run_id) || row.r2_key.startsWith(`${userId}/`)).map((row) => row.r2_key);

    // Identify solo teams where userId is the only remaining member.
    const { results: soloTeamRows } = await this.db
      .prepare(ALONE_IN_TEAM)
      .bind(userId)
      .all<{ team_id: string }>();
    const soloTeamIds = soloTeamRows.map((r) => r.team_id);

    // Runs that came from an erased account have their images in its folder.
    const { results: elsewhere } = await this.db
      .prepare(
        `SELECT files.run_id, files.r2_key FROM runs JOIN (
           SELECT run_id, r2_key FROM screenshots UNION ALL SELECT run_id, r2_key FROM run_attachments) files ON files.run_id = runs.id
         WHERE runs.user_id = ?1
           AND substr(files.r2_key, 1, length(runs.user_id) + 1) != runs.user_id || '/'`,
      )
      .bind(userId)
      .all<{ run_id: string; r2_key: string }>();

    if (blobs) {
      try {
        await blobs.deleteMany([...attachmentKeys, ...elsewhere.filter(({ run_id }) => !keptRuns.has(run_id)).map(({ r2_key }) => r2_key)]);
        // The whole folder, and not run by run, because an account can have thousands.
        await blobs.deletePrefix(`${userId}/`, keepsImagesOf(keptRuns));
        await blobs.deletePrefix(`cas/${userId}/`);
      } catch {
        await this.reopenAccountWrites(userId);
        return {
          erased: false,
          userId,
          runs: runIds.length,
          baselines,
          reports,
          reason: 'blob-delete-failed',
        };
      }
    }

    const stillCharged = await endSubscriptions?.();
    if (stillCharged) {
      await this.reopenAccountWrites(userId);
      return { erased: false, userId, runs: 0, baselines: 0, reports: 0, reason: 'subscription-active', error: stillCharged };
    }

    deleteCasMemoryPrefix(`cas/${userId}/`);

    const { results: nameRows } = await this.db.prepare(NAMES_OF_PERSON).bind(userId).all<{ name: string }>();
    const names = nameRows.map(({ name }) => name);
    const nowIso = new Date().toISOString();
    const statements: D1PreparedStatement[] = [
      // Statement 0: atomic sole-owner guard inside the same D1 batch transaction.
      // Because `account_write_locks` already has a PK row for `userId`, inserting
      // when `userId` has become a sole owner of a multi-member team triggers a
      // PRIMARY KEY violation and rolls back the entire erasure batch atomically.
      // The same goes for a team that the other owner has left since it was looked at above:
      // nobody would be in it any more, and its subscription would go on.
      this.db
        .prepare(
          `INSERT INTO account_write_locks (user_id, closed_at)
           SELECT ?, ?
           WHERE EXISTS (
             SELECT 1 FROM team_members tm_self
             WHERE tm_self.user_id = ? AND tm_self.role = 'owner'
               AND EXISTS (
                 SELECT 1 FROM team_members tm_other
                 WHERE tm_other.team_id = tm_self.team_id AND tm_other.user_id != ?
               )
               AND NOT EXISTS (
                 SELECT 1 FROM team_members tm_coowner
                 WHERE tm_coowner.team_id = tm_self.team_id
                   AND tm_coowner.user_id != ?
                   AND tm_coowner.role = 'owner'
               )
           ) OR EXISTS (
             SELECT 1 FROM team_members tm_self
             WHERE tm_self.user_id = ? AND tm_self.team_id NOT IN (SELECT value FROM json_each(?))
               AND NOT EXISTS (
                 SELECT 1 FROM team_members tm_other
                 WHERE tm_other.team_id = tm_self.team_id AND tm_other.user_id != ?
               )
           )`,
        )
        .bind(userId, nowIso, userId, userId, userId, userId, JSON.stringify(soloTeamIds), userId),
      // What belongs to a project of a team that stays goes over to another owner of the team. What is left of the
      // person's is deleted below. Nobody starts to pay for a monitor by this: without a paid team it is turned off.
      // The team can read who has a monitor now. No row may keep the address of the person.
      this.db
        .prepare(
          `INSERT INTO team_activity (id, team_id, user_id, action, target, metadata, created_at)
           SELECT lower(hex(randomblob(16))), p.team_id, ${heirOf('m.project_id')}, 'monitor.taken_over', m.id, json_object('name', m.name), ?2
           FROM monitors m JOIN team_projects p ON p.id = m.project_id
           WHERE m.user_id = ?1 AND ${heirOf('m.project_id')} IS NOT NULL`,
        )
        .bind(userId, nowIso),
      ...names.filter((name) => name.includes('@')).map((email) =>
        this.db
          .prepare(
            `UPDATE monitor_alert_state SET told = json_remove(told, '$.channels."' || ?2 || '"')
             WHERE told IS NOT NULL AND monitor_id IN (SELECT id FROM monitors WHERE user_id = ?1)`,
          )
          .bind(userId, `email:${email.replaceAll('"', '')}`),
      ),
      ...this.stopping(
        `user_id = ?1 AND ${heirOf('monitors.project_id')} IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM team_projects p JOIN teams ON teams.id = p.team_id WHERE p.id = monitors.project_id AND teams.plan != 'free')`,
        userId,
        newStop(STOPPED_WITH_ACCOUNT, new Date(nowIso)),
        TURNED_OFF,
      ),
      this.db
        .prepare(
          `UPDATE monitors SET user_id = ${heirOf('monitors.project_id')},
             alerts = CASE
               WHEN json_type(alerts, '$.email') IS NOT 'array' THEN alerts
               WHEN ${OTHER_ADDRESSES} != '[]' THEN json_set(alerts, '$.email', json(${OTHER_ADDRESSES}))
               WHEN json_array_length(alerts, '$.email') = 0 OR json_extract(alerts, '$.slack') IS NOT NULL
                 OR json_extract(alerts, '$.pagerduty') IS NOT NULL OR coalesce(${EMAIL_OF_HEIR}, '') = '' THEN json_remove(alerts, '$.email')
               ELSE json_set(alerts, '$.email', json_array(${EMAIL_OF_HEIR})) END
           WHERE user_id = ?1 AND ${heirOf('monitors.project_id')} IS NOT NULL`,
        )
        .bind(userId, JSON.stringify(names)),
      this.db
        .prepare(
          `UPDATE monitor_runs SET user_id = (SELECT user_id FROM monitors WHERE monitors.id = monitor_runs.monitor_id)
           WHERE user_id = ?1 AND EXISTS (SELECT 1 FROM monitors WHERE monitors.id = monitor_runs.monitor_id AND monitors.user_id != ?1)`,
        )
        .bind(userId),
      this.db
        .prepare(`UPDATE runs SET user_id = ${HEIR_OF_RUN}, idempotency_key = NULL WHERE user_id = ?1 AND ${HEIR_OF_RUN} IS NOT NULL`)
        .bind(userId),
      this.db.prepare(`UPDATE masks SET user_id = ${heirOf('masks.scope')} WHERE user_id = ?1 AND ${heirOf('masks.scope')} IS NOT NULL`).bind(userId),
      this.db
        .prepare(
          `DELETE FROM background_failures
           WHERE user_id = ?
              OR source_id IN (SELECT id FROM runs WHERE user_id = ?)
              OR source_id IN (SELECT id FROM monitors WHERE user_id = ?)`,
        )
        .bind(userId, userId, userId),
      this.db
        .prepare(
          `DELETE FROM screenshot_decisions
           WHERE user_id = ? OR run_id IN (SELECT id FROM runs WHERE user_id = ?)`,
        )
        .bind(userId, userId),
      this.db.prepare(forgetRuns('user_id = ?1')).bind(userId),
      this.db
        .prepare(
          `DELETE FROM baseline_approvals
           WHERE reviewer_user_id = ? OR run_id IN (SELECT id FROM runs WHERE user_id = ?)`,
        )
        .bind(userId, userId),
      this.db
        .prepare(
          `DELETE FROM run_attachments
           WHERE run_id IN (SELECT id FROM runs WHERE user_id = ?1)
              OR substr(r2_key, 1, length(?1) + 1) = ?1 || '/'`,
        )
        .bind(userId),
      this.db
        .prepare(`DELETE FROM screenshots WHERE run_id IN (SELECT id FROM runs WHERE user_id = ?)`)
        .bind(userId),
      this.db.prepare(`DELETE FROM pending_run_updates WHERE user_id = ?`).bind(userId),
      this.db.prepare(noteBaselines('user_id = ?1')).bind(userId),
      this.db.prepare(KEEP_CHECKS).bind(userId, nowIso),
      this.db.prepare(GIVE_BACK_TO_TEAMS).bind(userId),
      this.db.prepare(`DELETE FROM runs WHERE user_id = ?`).bind(userId),
      this.db.prepare(`DELETE FROM api_keys WHERE user_id = ?`).bind(userId),
      this.db.prepare(`DELETE FROM usage WHERE user_id = ?`).bind(userId),
      this.db.prepare(`DELETE FROM team_member_usage WHERE user_id = ?`).bind(userId),
      this.db.prepare(`DELETE FROM usage_alert_state WHERE user_id = ?`).bind(userId),
      this.db.prepare(`DELETE FROM masks WHERE user_id = ?`).bind(userId),
      this.db
        .prepare(`DELETE FROM monitor_alert_state WHERE monitor_id IN (SELECT id FROM monitors WHERE user_id = ?)`)
        .bind(userId),
      this.db
        .prepare(
          `DELETE FROM monitor_runs WHERE user_id = ? OR monitor_id IN (SELECT id FROM monitors WHERE user_id = ?)`,
        )
        .bind(userId, userId),
      this.db.prepare(`DELETE FROM monitors WHERE user_id = ?`).bind(userId),
      this.db.prepare(`DELETE FROM team_activity WHERE user_id = ?`).bind(userId),
      // Redact PII from remaining team_activity rows where another member targeted this user.
      this.db
        .prepare(`UPDATE team_activity SET target = '[erased]', metadata = NULL WHERE target = ?`)
        .bind(userId),
      this.db.prepare(`DELETE FROM team_invitations WHERE lower(email) ${IN('?1')} OR lower(github_login) ${IN('?1')}`).bind(JSON.stringify(names)),
      this.db.prepare(`UPDATE team_activity SET target = '[erased]', metadata = NULL WHERE lower(target) ${IN('?1')}`).bind(JSON.stringify(names)),
    ];

    // Remove memberships and delete solo teams cleanly (including Stripe metadata & projects).
    statements.push(this.db.prepare(`DELETE FROM team_members WHERE user_id = ?`).bind(userId));
    if (soloTeamIds.length > 0) statements.push(...this.hidingTeams(soloTeamIds));

    statements.push(this.db.prepare(`DELETE FROM users WHERE id = ?`).bind(userId));
    statements.push(
      this.db.prepare(`UPDATE account_write_locks SET sweep_due = ? WHERE user_id = ?`).bind(new Date(Date.parse(nowIso) + SWEEP_AFTER_MINUTES * 60_000).toISOString(), userId),
    );

    try {
      await this.db.batch(statements);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/UNIQUE|PRIMARY KEY|account_write_locks/i.test(msg)) {
        const alone = await this.db.prepare(ALONE_IN_TEAM).bind(userId).all<{ team_id: string }>();
        if (alone.results.some(({ team_id }) => !soloTeamIds.includes(team_id))) return this.eraseAccountUnlocked(userId, blobs, endSubscriptions);
        await this.reopenAccountWrites(userId);
        return { erased: false, userId, runs: 0, baselines: 0, reports: 0, reason: 'sole-owner' };
      }
      throw err;
    }

    return { erased: true, userId, runs: runIds.length, baselines, reports };
  }

  async createApiKey(key: ApiKeyRecord, limit?: number): Promise<boolean> {
    const res = await this.db
      .prepare(
        `INSERT INTO api_keys (key_hash, user_id, name, created_at, last_used_at) SELECT ?1, ?2, ?3, ?4, ?5
         WHERE ?6 IS NULL OR (SELECT COUNT(*) FROM api_keys WHERE user_id = ?2) < ?6`,
      )
      .bind(key.keyHash, key.userId, key.name, key.createdAt, key.lastUsedAt ?? null, limit ?? null)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }
  async getApiKey(keyHash: string): Promise<ApiKeyRecord | null> {
    const row = await this.db
      .prepare(`SELECT * FROM api_keys WHERE key_hash = ?`)
      .bind(keyHash)
      .first<Record<string, unknown>>();
    return row ? apiKeyFromRow(row) : null;
  }
  async listApiKeys(userId: string): Promise<ApiKeyRecord[]> {
    const { results } = await this.db
      .prepare(`SELECT * FROM api_keys WHERE user_id = ? ORDER BY created_at DESC`)
      .bind(userId)
      .all<Record<string, unknown>>();
    return results.map(apiKeyFromRow);
  }
  async deleteApiKey(keyHash: string, userId: string): Promise<boolean> {
    const res = await this.db
      .prepare(`DELETE FROM api_keys WHERE key_hash = ? AND user_id = ?`)
      .bind(keyHash, userId)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }
  async touchApiKey(keyHash: string, at: string): Promise<void> {
    await this.db.prepare(`UPDATE api_keys SET last_used_at = ? WHERE key_hash = ?`).bind(at, keyHash).run();
  }

  async createRun(run: Run, userId: string, job?: RunJob, origin: RunOrigin = {}): Promise<void> {
    const storedProject = run.projectId ? await this.getProjectById(run.projectId) : null;
    await this.db
      .prepare(
        `INSERT INTO runs (id, user_id, project_id, status, config, results, report_html, routes_count, regressions_count, baselines_approved, error, created_at, completed_at, project_slug, job, monitor_id, idempotency_key, check_due)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        run.id,
        userId,
        storedProject ? run.projectId! : null,
        run.status,
        runConfig(run),
        run.results ? JSON.stringify(run.results) : null,
        run.reportHtml ?? null,
        run.routes.length,
        countResults(run.results).regressions,
        run.baselinesApproved ? 1 : 0,
        run.error ?? null,
        run.createdAt,
        run.completedAt ?? null,
        projectSlug(run, storedProject !== null, origin.monitorId),
        job ? JSON.stringify(job) : null,
        origin.monitorId ?? null,
        origin.idempotencyKey ?? null,
        job?.checkRunId ? run.createdAt : null,
      )
      .run();
  }
  async getStoredRun(id: string): Promise<StoredRun | null> {
    const row = await this.db
      .prepare(`SELECT * FROM runs WHERE id = ?`)
      .bind(id)
      .first<RunRow & { job: string | null; check_due: string | null }>();
    if (!row) return null;
    return { run: rowToRun(row), userId: row.user_id, job: row.job ? (JSON.parse(row.job) as RunJob) : undefined, ...(row.check_due ? { isCheckDue: true } : {}) };
  }
  async startRun(id: string, at: string): Promise<boolean> {
    const res = await this.db
      .prepare(
        `UPDATE runs SET status = 'running', started_at = ?, version = version + 1 WHERE id = ? AND status = 'queued' AND NOT ${IS_HIDDEN}`,
      )
      .bind(at, id)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }
  async listStaleRuns(queuedBefore: string, startedBefore: string, limit: number): Promise<string[]> {
    const { results } = await this.db
      .prepare(
        // In any order, so that some that cannot be failed do not keep the others from their turn.
        `SELECT id FROM (
           SELECT id FROM runs WHERE status = 'queued' AND (created_at < ? OR project_id IN (${DELETED_PROJECTS}))
           UNION ALL
           SELECT id FROM runs WHERE status = 'running' AND COALESCE(started_at, created_at) < ?
             AND id NOT IN (SELECT run_id FROM pending_run_updates JOIN account_write_locks USING (user_id))
         ) ORDER BY random() LIMIT ?`,
      )
      .bind(queuedBefore, startedBefore, limit)
      .all<{ id: string }>();
    return results.map((row) => row.id);
  }
  async failUnfinishedRun(id: string, error: string, hasBaseline = false): Promise<boolean> {
    const reserved = `(
      SELECT user_id, json_extract(job, '$.teamId') AS team_id, json_extract(job, '$.month') AS month,
        json_extract(job, '$.screenshots') AS screenshots, json_extract(job, '$.aiCalls') AS ai_calls
      FROM runs WHERE id = ?1 AND status IN ('queued', 'running') AND job IS NOT NULL) reserved`;
    const giveBack = (table: string) =>
      `runs_count = MAX(0, ${table}.runs_count - 1), screenshots_count = MAX(0, ${table}.screenshots_count - reserved.screenshots)`;
    const aiCalls = 'ai_calls_used = MAX(0, ai_calls_used - reserved.ai_calls)';
    const results = (await this.db.batch([
      this.db
        .prepare(
          `UPDATE usage SET ${giveBack('usage')}, ${aiCalls} FROM ${reserved}
           WHERE reserved.team_id IS NULL AND usage.user_id = reserved.user_id AND usage.month = reserved.month`,
        )
        .bind(id),
      this.db
        .prepare(
          `UPDATE team_usage SET ${giveBack('team_usage')}, ${aiCalls} FROM ${reserved}
           WHERE team_usage.team_id = reserved.team_id AND team_usage.month = reserved.month`,
        )
        .bind(id),
      this.db
        .prepare(
          `UPDATE team_member_usage SET ${giveBack('team_member_usage')} FROM ${reserved}
           WHERE team_member_usage.team_id = reserved.team_id AND team_member_usage.user_id = reserved.user_id
             AND team_member_usage.month = reserved.month`,
        )
        .bind(id),
      this.db
        .prepare(
          `UPDATE runs SET status = 'failed', error = ?2, version = version + 1,
             config = CASE WHEN ?3 THEN json_set(config, '$.hasBaseline', json('true')) ELSE config END
           WHERE id = ?1 AND status IN ('queued', 'running')`,
        )
        .bind(id, error, hasBaseline ? 1 : 0),
    ])) as Array<{ meta?: { changes?: number } }>;
    return (results.at(-1)?.meta?.changes ?? 0) > 0;
  }
  async listChecksDue(limit: number): Promise<string[]> {
    const { results } = await this.db
      .prepare(
        `SELECT id FROM runs WHERE check_due IS NOT NULL AND status IN ('completed', 'failed') ORDER BY check_due LIMIT ?`,
      )
      .bind(limit)
      .all<{ id: string }>();
    return results.map((row) => row.id);
  }
  async setCheckDue(id: string, triedAt: string | null): Promise<void> {
    const res = await this.db.prepare(`UPDATE runs SET check_due = ? WHERE id = ?`).bind(triedAt, id).run();
    if ((res.meta?.changes ?? 0) > 0) return;
    await (triedAt
      ? this.db.prepare(`UPDATE checks_of_erased_runs SET due = ? WHERE run_id = ?`).bind(triedAt, id)
      : this.db.prepare(`DELETE FROM checks_of_erased_runs WHERE run_id = ?`).bind(id)
    ).run();
  }
  async getRun(id: string): Promise<Run | null> {
    const row = await this.db.prepare(`SELECT * FROM runs WHERE id = ? AND NOT ${IS_HIDDEN}`).bind(id).first<RunRow>();
    return row ? rowToRun(row) : null;
  }
  async getRunOwner(id: string): Promise<string | null> {
    const row = await this.db.prepare(`SELECT user_id FROM runs WHERE id = ? AND NOT ${IS_HIDDEN}`).bind(id).first<{ user_id: string }>();
    return row?.user_id ?? null;
  }
  async getRunMonitor(id: string): Promise<string | null> {
    const row = await this.db.prepare(`SELECT monitor_id FROM runs WHERE id = ?`).bind(id).first<{ monitor_id: string | null }>();
    return row?.monitor_id ?? null;
  }
  async listRuns(userId: string, opts: ListRunsOptions = {}): Promise<Run[]> {
    const { limit = 50, teamIds = [], includeOwn = true } = opts;
    const safeLimit = clampLimit(limit, 50, 200);
    if (!includeOwn && teamIds.length === 0) return [];

    // Fast path when total bound parameters stay well below D1's 100-param cap.
    if (teamIds.length <= D1_TEAM_ID_CHUNK_SIZE) {
      const clauses: string[] = [];
      const binds: unknown[] = [];
      if (includeOwn) {
        // Registered team-project runs are visible ONLY via active teamIds so
        // removed members lose visibility immediately.
        clauses.push('(user_id = ? AND project_id IS NULL)');
        binds.push(userId);
      }
      if (teamIds.length > 0) {
        const placeholders = teamIds.map(() => '?').join(', ');
        clauses.push(
          `project_id IN (SELECT id FROM team_projects WHERE team_id IN (${placeholders}))`,
        );
        binds.push(...teamIds);
      }
      binds.push(safeLimit);
      const { results } = await this.db
        .prepare(
          `SELECT ${RUN_SUMMARY_COLUMNS} FROM runs WHERE ${clauses.join(' OR ')} ORDER BY created_at DESC LIMIT ?`,
        )
        .bind(...binds)
        .all<RunRow>();
      return results.map(rowToRun);
    }

    // Chunked path for users belonging to > D1_TEAM_ID_CHUNK_SIZE teams.
    const byId = new Map<string, Run>();
    if (includeOwn) {
      const { results } = await this.db
        .prepare(
          `SELECT ${RUN_SUMMARY_COLUMNS} FROM runs WHERE user_id = ? AND project_id IS NULL ORDER BY created_at DESC LIMIT ?`,
        )
        .bind(userId, safeLimit)
        .all<RunRow>();
      for (const row of results) byId.set(row.id, rowToRun(row));
    }
    for (let i = 0; i < teamIds.length; i += D1_TEAM_ID_CHUNK_SIZE) {
      const chunk = teamIds.slice(i, i + D1_TEAM_ID_CHUNK_SIZE);
      const placeholders = chunk.map(() => '?').join(', ');
      const { results } = await this.db
        .prepare(
          `SELECT ${RUN_SUMMARY_COLUMNS} FROM runs
           WHERE project_id IN (SELECT id FROM team_projects WHERE team_id IN (${placeholders}))
           ORDER BY created_at DESC LIMIT ?`,
        )
        .bind(...chunk, safeLimit)
        .all<RunRow>();
      for (const row of results) byId.set(row.id, rowToRun(row));
    }
    return [...byId.values()]
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, safeLimit);
  }
  async updateRun(id: string, patch: Partial<Run>): Promise<void> {
    for (let attempt = 0; attempt < OPTIMISTIC_MAX_RETRIES; attempt++) {
      const row = await this.db.prepare(`SELECT * FROM runs WHERE id = ?`).bind(id).first<RunRow>();
      if (!row) return;
      const version = Number(row.version ?? 0);
      const merged = { ...rowToRun(row), ...patch };
      const storedProject = merged.projectId ? await this.getProjectById(merged.projectId) : null;
      const res = await this.db
        .prepare(
          `UPDATE runs SET project_id = CASE WHEN ${IS_HIDDEN} THEN project_id ELSE ? END, status = ?, config = ?, results = ?, report_html = ?, routes_count = ?, regressions_count = ?, baselines_approved = ?, error = ?, completed_at = ?, project_slug = ?, version = version + 1 WHERE id = ? AND version = ?`,
        )
        .bind(
          storedProject ? merged.projectId! : null,
          merged.status,
          runConfig(merged),
          merged.results ? JSON.stringify(merged.results) : null,
          merged.reportHtml ?? null,
          merged.routes.length,
          countResults(merged.results).regressions,
          merged.baselinesApproved ? 1 : 0,
          merged.error ?? null,
          merged.completedAt ?? null,
          projectSlug(merged, storedProject !== null, row.monitor_id),
          id,
          version,
        )
        .run();
      if ((res.meta?.changes ?? 0) > 0) return;
    }
    throw new OptimisticConflictError('run', id);
  }
  async deleteRun(id: string, userId: string): Promise<boolean> {
    const results = await this.db.batch([
      this.db.prepare(forgetRuns('id = ?1 AND user_id = ?2')).bind(id, userId),
      this.db.prepare(`DELETE FROM runs WHERE id = ? AND user_id = ?`).bind(id, userId),
    ]);
    const deletion = results.at(-1) as { meta?: { changes?: number } };
    return (deletion.meta?.changes ?? 0) > 0;
  }
  async deleteRuns(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.db.batch([
      this.db.prepare(forgetRuns(`id ${IN('?1')}`)).bind(JSON.stringify(ids)),
      this.db.prepare(`DELETE FROM runs WHERE id ${IN('?1')}`).bind(JSON.stringify(ids)),
    ]);
  }
  async hideRun(id: string): Promise<void> {
    const place = `${DELETED}${id}`;
    const now = new Date().toISOString();
    await this.db.batch([
      this.db.prepare(`INSERT OR IGNORE INTO teams (id, name, created_at, deleted_at) VALUES (?1, '', ?2, ?2)`).bind(place, now),
      this.db.prepare(`INSERT OR IGNORE INTO team_projects (id, team_id, name, created_at) VALUES (?1, ?1, '', ?2)`).bind(place, now),
      this.db.prepare(noteBaselines('id = ?1')).bind(id),
      this.db.prepare(`UPDATE runs SET project_id = ?2, idempotency_key = NULL, version = version + 1 WHERE id = ?1`).bind(id, place),
    ]);
  }
  async listHiddenRuns(limit: number): Promise<HiddenRun[]> {
    const { results: runs } = await this.db
      .prepare(
        // In any order, so that some whose images cannot be deleted do not keep the others from their turn.
        `SELECT id, user_id FROM runs
         WHERE project_id IN (${DELETED_PROJECTS}) AND status IN ('completed', 'failed') AND check_due IS NULL
         ORDER BY random() LIMIT ?`,
      )
      .bind(limit)
      .all<{ id: string; user_id: string }>();
    if (runs.length === 0) return [];
    const { results: files } = await this.db
      .prepare(
        `SELECT files.run_id, files.r2_key FROM (
           SELECT run_id, r2_key FROM screenshots WHERE run_id ${IN('?1')} UNION ALL SELECT run_id, r2_key FROM run_attachments WHERE run_id ${IN('?1')}) files
         JOIN runs ON runs.id = files.run_id
         WHERE substr(files.r2_key, 1, length(runs.user_id) + length(runs.id) + 2) != runs.user_id || '/' || runs.id || '/'`,
      )
      .bind(JSON.stringify(runs.map(({ id }) => id)))
      .all<{ run_id: string; r2_key: string }>();
    return runs.map(({ id, user_id }) => ({ id, userId: user_id, elsewhere: files.filter(({ run_id }) => run_id === id).map(({ r2_key }) => r2_key) }));
  }
  async listHiddenQueuedRuns(limit: number): Promise<string[]> {
    const { results } = await this.db
      .prepare(`SELECT id FROM runs WHERE status = 'queued' AND project_id IN (${DELETED_PROJECTS}) LIMIT ?`)
      .bind(limit)
      .all<{ id: string }>();
    return results.map(({ id }) => id);
  }
  async listChecksOfErasedRuns(now: string, limit: number): Promise<Run[]> {
    const { results } = await this.db
      .prepare(`SELECT run FROM checks_of_erased_runs WHERE due <= ? ORDER BY due LIMIT ?`)
      .bind(now, limit)
      .all<{ run: string }>();
    return results.map(({ run }) => JSON.parse(run) as Run);
  }

  async addScreenshot(rec: ScreenshotRecord): Promise<void> {
    await this.addScreenshots([rec]);
  }
  async addScreenshots(records: readonly ScreenshotRecord[]): Promise<void> {
    if (records.length === 0) return;
    const field = (name: string) => `json_extract(value, '$.${name}')`;
    await this.db
      .prepare(
        `INSERT INTO screenshots (id, run_id, route, viewport, browser, type, r2_key, size_bytes, width, height, created_at, accepted_in)
         SELECT ${['id', 'runId', 'route', 'viewport', 'browser', 'type', 'r2Key', 'sizeBytes', 'width', 'height', 'createdAt', 'acceptedIn'].map(field).join(', ')}
         FROM json_each(?) WHERE true
         ON CONFLICT(id) DO NOTHING`,
      )
      .bind(JSON.stringify(records))
      .run();
  }
  async listScreenshots(runId: string): Promise<ScreenshotRecord[]> {
    const { results } = await this.db
      .prepare(`SELECT * FROM screenshots WHERE run_id = ? ORDER BY created_at`)
      .bind(runId)
      .all<Record<string, unknown>>();
    return results.map(screenshotFromRow);
  }
  async savePictures(runId: string, ids: string[], newLooks: string[] = []): Promise<void> {
    await this.db.batch([
      this.db
        .prepare(`UPDATE screenshots SET accepted_in = NULL WHERE run_id = ?1 AND id ${IN('?2')}`)
        .bind(runId, JSON.stringify(newLooks)),
      this.db
        .prepare(`UPDATE screenshots SET left_out = 1 WHERE run_id = ?1 AND NOT EXISTS (SELECT 1 FROM runs WHERE id = ?1 AND baselines_approved = 1)`)
        .bind(runId),
      this.db.prepare(`UPDATE screenshots SET left_out = 0 WHERE run_id = ?1 AND id ${IN('?2')}`).bind(runId, JSON.stringify(ids)),
      this.db
        .prepare(
          `UPDATE runs SET version = version + 1, baselines_approved = NOT EXISTS (SELECT 1 FROM screenshots WHERE run_id = ?1)
             OR EXISTS (SELECT 1 FROM screenshots WHERE run_id = ?1 AND left_out = 0) WHERE id = ?1`,
        )
        .bind(runId),
    ]);
  }
  async leaveOut(runId: string, ids: string[]): Promise<boolean> {
    const results = (await this.db.batch([
      this.db
        .prepare(
          `UPDATE screenshots SET left_out = 1 WHERE run_id = ?1 AND left_out = 0 AND id ${IN('?2')}
             AND EXISTS (SELECT 1 FROM runs WHERE id = ?1 AND baselines_approved = 1)`,
        )
        .bind(runId, JSON.stringify(ids)),
      this.db
        .prepare(
          `UPDATE runs SET version = version + 1, baselines_approved = 0 WHERE id = ?1 AND baselines_approved = 1
             AND NOT EXISTS (SELECT 1 FROM screenshots WHERE run_id = ?1 AND left_out = 0)`,
        )
        .bind(runId),
    ])) as Array<{ meta?: { changes?: number } }>;
    return results.some(({ meta }) => (meta?.changes ?? 0) > 0);
  }

  async incrementUsage(userId: string, month: string, runs: number, screenshots: number): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO usage (user_id, month, runs_count, screenshots_count) VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id, month) DO UPDATE SET
           runs_count = runs_count + excluded.runs_count,
           screenshots_count = screenshots_count + excluded.screenshots_count`,
      )
      .bind(userId, month, runs, screenshots)
      .run();
  }

  async tryReserveRun(userId: string, month: string, limit: number): Promise<boolean> {
    const result = await this.db
      .prepare(
        `INSERT INTO usage (user_id, month, runs_count, screenshots_count) VALUES (?, ?, 1, 0)
         ON CONFLICT(user_id, month) DO UPDATE SET
           runs_count = runs_count + 1
         WHERE runs_count < ?`,
      )
      .bind(userId, month, limit)
      .run();
    return (result.meta?.changes ?? 0) > 0;
  }

  async tryReserveScreenshots(
    userId: string,
    month: string,
    limit: number,
    amount: number,
  ): Promise<boolean> {
    if (amount <= 0) return true;
    const results = await this.db.batch([
      this.db
        .prepare(
          `INSERT OR IGNORE INTO usage (user_id, month, runs_count, screenshots_count)
           VALUES (?, ?, 0, 0)`,
        )
        .bind(userId, month),
      this.db
        .prepare(
          `UPDATE usage SET screenshots_count = screenshots_count + ?
           WHERE user_id = ? AND month = ? AND screenshots_count + ? <= ?`,
        )
        .bind(amount, userId, month, amount, limit),
    ]);
    const update = results[1] as { meta?: { changes?: number } };
    return (update.meta?.changes ?? 0) > 0;
  }

  async tryReserveTeamRun(teamId: string, month: string, limit: number): Promise<boolean> {
    const result = await this.db
      .prepare(
        `INSERT INTO team_usage (team_id, month, runs_count, screenshots_count) VALUES (?, ?, 1, 0)
         ON CONFLICT(team_id, month) DO UPDATE SET
           runs_count = runs_count + 1
         WHERE runs_count < ?`,
      )
      .bind(teamId, month, limit)
      .run();
    return (result.meta?.changes ?? 0) > 0;
  }

  async tryReserveTeamScreenshots(
    teamId: string,
    month: string,
    limit: number,
    amount: number,
  ): Promise<boolean> {
    if (amount <= 0) return true;
    const results = await this.db.batch([
      this.db
        .prepare(
          `INSERT OR IGNORE INTO team_usage (team_id, month, runs_count, screenshots_count)
           VALUES (?, ?, 0, 0)`,
        )
        .bind(teamId, month),
      this.db
        .prepare(
          `UPDATE team_usage SET screenshots_count = screenshots_count + ?
           WHERE team_id = ? AND month = ? AND screenshots_count + ? <= ?`,
        )
        .bind(amount, teamId, month, amount, limit),
    ]);
    const update = results[1] as { meta?: { changes?: number } };
    return (update.meta?.changes ?? 0) > 0;
  }

  async incrementTeamUsage(teamId: string, month: string, runs: number, screenshots: number): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO team_usage (team_id, month, runs_count, screenshots_count) VALUES (?, ?, ?, ?)
         ON CONFLICT(team_id, month) DO UPDATE SET
           runs_count = runs_count + excluded.runs_count,
           screenshots_count = screenshots_count + excluded.screenshots_count`,
      )
      .bind(teamId, month, runs, screenshots)
      .run();
  }

  async addSandboxMinutes(userId: string, month: string, minutes: number): Promise<void> {
    const delta = Math.max(0, Math.ceil(minutes));
    if (delta <= 0) return;
    await this.db
      .prepare(
        `INSERT INTO usage (user_id, month, runs_count, screenshots_count, sandbox_minutes_used, ai_calls_used)
         VALUES (?, ?, 0, 0, ?, 0)
         ON CONFLICT(user_id, month) DO UPDATE SET
           sandbox_minutes_used = sandbox_minutes_used + excluded.sandbox_minutes_used`,
      )
      .bind(userId, month, delta)
      .run();
  }

  async addTeamSandboxMinutes(teamId: string, month: string, minutes: number): Promise<void> {
    const delta = Math.max(0, Math.ceil(minutes));
    if (delta <= 0) return;
    await this.db
      .prepare(
        `INSERT INTO team_usage (team_id, month, runs_count, screenshots_count, sandbox_minutes_used)
         VALUES (?, ?, 0, 0, ?)
         ON CONFLICT(team_id, month) DO UPDATE SET
           sandbox_minutes_used = sandbox_minutes_used + excluded.sandbox_minutes_used`,
      )
      .bind(teamId, month, delta)
      .run();
  }

  async tryReserveAiCalls(userId: string, month: string, limit: number, amount: number): Promise<boolean> {
    if (amount <= 0) return true;
    const results = await this.db.batch([
      this.db
        .prepare(
          `INSERT OR IGNORE INTO usage (user_id, month, runs_count, screenshots_count, sandbox_minutes_used, ai_calls_used)
           VALUES (?, ?, 0, 0, 0, 0)`,
        )
        .bind(userId, month),
      this.db
        .prepare(
          `UPDATE usage SET ai_calls_used = ai_calls_used + ?
           WHERE user_id = ? AND month = ? AND ai_calls_used + ? <= ?`,
        )
        .bind(amount, userId, month, amount, limit),
    ]);
    const update = results[1] as { meta?: { changes?: number } };
    return (update.meta?.changes ?? 0) > 0;
  }

  async tryReserveTeamAiCalls(teamId: string, month: string, limit: number, amount: number): Promise<boolean> {
    if (amount <= 0) return true;
    const results = await this.db.batch([
      this.db
        .prepare(
          `INSERT OR IGNORE INTO team_usage (team_id, month, runs_count, screenshots_count, sandbox_minutes_used, ai_calls_used)
           VALUES (?, ?, 0, 0, 0, 0)`,
        )
        .bind(teamId, month),
      this.db
        .prepare(
          `UPDATE team_usage SET ai_calls_used = ai_calls_used + ?
           WHERE team_id = ? AND month = ? AND ai_calls_used + ? <= ?`,
        )
        .bind(amount, teamId, month, amount, limit),
    ]);
    const update = results[1] as { meta?: { changes?: number } };
    return (update.meta?.changes ?? 0) > 0;
  }

  async incrementAiCalls(userId: string, month: string, amount: number): Promise<void> {
    if (amount === 0) return;
    await this.db
      .prepare(
        `INSERT INTO usage (user_id, month, runs_count, screenshots_count, sandbox_minutes_used, ai_calls_used)
         VALUES (?, ?, 0, 0, 0, MAX(0, ?))
         ON CONFLICT(user_id, month) DO UPDATE SET
           ai_calls_used = MAX(0, ai_calls_used + ?)`,
      )
      .bind(userId, month, amount, amount)
      .run();
  }

  async incrementTeamAiCalls(teamId: string, month: string, amount: number): Promise<void> {
    if (amount === 0) return;
    await this.db
      .prepare(
        `INSERT INTO team_usage (team_id, month, runs_count, screenshots_count, sandbox_minutes_used, ai_calls_used)
         VALUES (?, ?, 0, 0, 0, MAX(0, ?))
         ON CONFLICT(team_id, month) DO UPDATE SET
           ai_calls_used = MAX(0, ai_calls_used + ?)`,
      )
      .bind(teamId, month, amount, amount)
      .run();
  }

  async nameOfRepository(userId: string, githubId: number, repository: string): Promise<string> {
    const read = () => this.db.prepare(`SELECT name FROM repositories WHERE user_id = ? AND github_id = ?`).bind(userId, githubId).first<{ name: string }>();
    const saved = await read();
    if (saved) return saved.name;
    // The second name is for a new repository that took the name of one that was renamed.
    for (const name of [repository, `${repository}#${githubId}`]) {
      await this.db.prepare(`INSERT OR IGNORE INTO repositories (user_id, github_id, name) VALUES (?, ?, ?)`).bind(userId, githubId, name).run();
    }
    return (await read())!.name;
  }

  async getInstallationId(): Promise<string> {
    const read = () => this.db.prepare(`SELECT id FROM installation`).first<{ id: string }>();
    const saved = await read();
    if (saved) return saved.id;
    // Of two requests at the same time, the first one names it.
    await this.db.prepare(`INSERT OR IGNORE INTO installation (only_row, id) VALUES (1, ?)`).bind(crypto.randomUUID()).run();
    return (await read())!.id;
  }
  async applyStripeEvent(
    teamId: string,
    event: BillingEvent,
    activity?: TeamActivity,
  ): Promise<'applied' | 'duplicate' | 'stale'> {
    const { eventId, plan } = event;
    const created = event.created ?? null;
    const statements = [
      plan
        ? this.db
            .prepare(
              `UPDATE teams SET plan = ?, stripe_customer_id = COALESCE(?, stripe_customer_id),
                 stripe_subscription_id = CASE WHEN ? THEN NULL ELSE COALESCE(?, stripe_subscription_id) END,
                 stripe_last_event_created = COALESCE(?, stripe_last_event_created), version = version + 1
               WHERE id = ? AND stripe_last_event_created <= COALESCE(?, stripe_last_event_created)
                 AND COALESCE(stripe_subscription_id = ?, 1)
                 AND NOT (? IN ('customer.subscription.created', 'customer.subscription.updated') AND stripe_subscription_id IS NULL
                   AND stripe_last_event_created = COALESCE(?, 0) AND stripe_last_event_created > 0)`,
            )
            .bind(
              plan,
              event.customerId ?? null,
              event.cancel ? 1 : 0,
              // A failed payment does not start a subscription.
              event.paymentFailed ? null : (event.subscriptionId ?? null),
              created,
              teamId,
              created,
              event.subscriptionId ?? null,
              // Stripe counts in seconds: an update may come after the end it was sent before.
              event.type,
              created,
            )
        : this.db
            .prepare(
              // The time stays: it orders plan changes, and an earlier one may still arrive.
              `UPDATE teams SET version = version + 1
               WHERE id = ? AND stripe_last_event_created <= COALESCE(?, stripe_last_event_created)
                 AND COALESCE(stripe_subscription_id = ?, 1)`,
            )
            .bind(teamId, created, event.subscriptionId ?? null),
    ];
    if (activity) statements.push(this.insertActivity(activity));
    if (eventId) {
      statements.push(
        this.db
          .prepare(
            `INSERT INTO stripe_webhook_events (event_id, event_type, created, team_id, processed_at)
             VALUES (?, ?, ?, ?, ?)`,
          )
          .bind(eventId, event.type, created ?? 0, teamId, new Date().toISOString()),
      );
    }
    try {
      const [update] = (await this.db.batch(statements)) as Array<{ meta?: { changes?: number } }>;
      return (update.meta?.changes ?? 0) > 0 ? 'applied' : 'stale';
    } catch (err) {
      // An event that is there already makes the whole batch fail, so nothing was changed.
      const saved = eventId
        ? await this.db.prepare(`SELECT 1 FROM stripe_webhook_events WHERE event_id = ?`).bind(eventId).first()
        : null;
      if (saved) return 'duplicate';
      throw err;
    }
  }

  async getTeamVersion(teamId: string): Promise<number | null> {
    const row = await this.db.prepare(`SELECT version FROM teams WHERE id = ? AND deleted_at IS NULL`).bind(teamId).first<{ version: number }>();
    return row ? Number(row.version ?? 0) : null;
  }
  async applySubscription(
    teamId: string,
    version: number,
    event: BillingEvent,
    next: TeamBilling,
    activity?: TeamActivity,
  ): Promise<'applied' | 'duplicate' | 'conflict'> {
    const isCurrent = `EXISTS (SELECT 1 FROM teams WHERE id = ? AND version = ?)`;
    const { eventId } = event;
    // The team comes last: the others are written only while it has the version that was read.
    const statements = [
      ...(eventId
        ? [
            this.db
              .prepare(
                `INSERT INTO stripe_webhook_events (event_id, event_type, created, team_id, processed_at)
                 SELECT ?, ?, ?, ?, ? WHERE ${isCurrent}`,
              )
              .bind(eventId, event.type, event.created ?? 0, teamId, new Date().toISOString(), teamId, version),
          ]
        : []),
      ...(activity
        ? [
            this.db
              .prepare(
                `INSERT INTO team_activity (id, team_id, user_id, action, target, metadata, created_at)
                 SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${isCurrent}`,
              )
              .bind(activity.id, activity.teamId, activity.userId ?? null, activity.action, activity.target ?? null, activity.metadata ?? null, activity.createdAt, teamId, version),
          ]
        : []),
      this.db
        .prepare(
          `UPDATE teams SET plan = ?, stripe_customer_id = ?, stripe_subscription_id = ?, stripe_last_event_created = ?, version = version + 1
           WHERE id = ? AND version = ?`,
        )
        .bind(next.plan, next.customerId ?? null, next.subscriptionId ?? null, next.lastEventCreated, teamId, version),
    ];
    const isSaved = async () =>
      !!eventId && !!(await this.db.prepare(`SELECT 1 FROM stripe_webhook_events WHERE event_id = ?`).bind(eventId).first());
    if (await isSaved()) return 'duplicate';
    try {
      const results = (await this.db.batch(statements)) as Array<{ meta?: { changes?: number } }>;
      return (results.at(-1)?.meta?.changes ?? 0) > 0 ? 'applied' : 'conflict';
    } catch (err) {
      if (await isSaved()) return 'duplicate';
      throw err;
    }
  }

  async getUsage(userId: string, month: string): Promise<UsageRecord> {
    const row = await this.db
      .prepare(`SELECT * FROM usage WHERE user_id = ? AND month = ?`)
      .bind(userId, month)
      .first<Record<string, unknown>>();
    return row
      ? {
          userId,
          month,
          runsCount: Number(row.runs_count ?? 0),
          screenshotsCount: Number(row.screenshots_count ?? 0),
          sandboxMinutesUsed: Number(row.sandbox_minutes_used ?? 0),
          aiCallsUsed: Number(row.ai_calls_used ?? 0),
        }
      : { userId, month, runsCount: 0, screenshotsCount: 0, sandboxMinutesUsed: 0, aiCallsUsed: 0 };
  }
  async getUsageAlertState(userId: string, month: string): Promise<UsageAlertState | null> {
    const row = await this.db
      .prepare(`SELECT * FROM usage_alert_state WHERE user_id = ? AND month = ?`)
      .bind(userId, month)
      .first<Record<string, unknown>>();
    if (!row) return null;
    const tier = Number(row.last_tier ?? 0);
    return {
      userId,
      month,
      lastTier: (tier === 80 || tier === 95 ? tier : 0) as 0 | 80 | 95,
      lastAlertAt: row.last_alert_at != null ? String(row.last_alert_at) : undefined,
    };
  }
  async claimUsageWarning(userId: string, month: string, tier: 80 | 95, at: string): Promise<boolean> {
    const result = await this.db
      .prepare(
        `INSERT INTO usage_alert_state (user_id, month, last_tier, last_alert_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id, month) DO UPDATE SET last_tier = excluded.last_tier, last_alert_at = excluded.last_alert_at
         WHERE last_tier < excluded.last_tier`,
      )
      .bind(userId, month, tier, at)
      .run();
    return (result.meta?.changes ?? 0) > 0;
  }

  async releaseUsageWarning(userId: string, month: string, tier: 80 | 95): Promise<void> {
    await this.db.prepare(`UPDATE usage_alert_state SET last_tier = ?3 - 1 WHERE user_id = ?1 AND month = ?2 AND last_tier = ?3`).bind(userId, month, tier).run();
  }

  // Masks --------------------------------------------------------------------
  async createMask(m: IgnoreMask): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO masks (id, user_id, route, viewport, x, y, width, height, label, created_at, scope)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(m.id, m.userId, m.route, m.viewport, m.x, m.y, m.width, m.height, m.label ?? null, m.createdAt, m.scope ?? null)
      .run();
  }
  async listMasks(userId: string): Promise<IgnoreMask[]> {
    const { results } = await this.db
      .prepare(`SELECT * FROM masks WHERE user_id = ? ORDER BY created_at DESC`)
      .bind(userId)
      .all<Record<string, unknown>>();
    return results.map(maskFromRow);
  }
  async listVisibleMasks(userId: string): Promise<IgnoreMask[]> {
    const { results } = await this.db
      .prepare(
        `SELECT * FROM masks
         WHERE (user_id = ?1 AND (scope IS NULL OR scope NOT IN (SELECT id FROM team_projects)))
            OR scope IN (
              SELECT p.id FROM team_projects p JOIN team_members m ON m.team_id = p.team_id WHERE m.user_id = ?1)
         ORDER BY created_at DESC`,
      )
      .bind(userId)
      .all<Record<string, unknown>>();
    return results.map(maskFromRow);
  }
  async listMasksForTargets(userId: string, routes: readonly string[], viewports: readonly number[], scope?: string): Promise<IgnoreMask[]> {
    const { results } = await this.db
      .prepare(
        `SELECT * FROM masks WHERE viewport ${IN('?2')}
           AND ((user_id = ?1 AND (scope IS NULL OR scope = ?3))
             OR (scope = ?3 AND EXISTS (SELECT 1 FROM team_projects WHERE id = ?3)))
         ORDER BY created_at DESC`,
      )
      .bind(userId, JSON.stringify(viewports), scope ?? null)
      .all<Record<string, unknown>>();
    // Not in the query, because a page can be stored in another spelling, and there are few regions.
    const pages = new Set(routes.map(pageName));
    return results.map(maskFromRow).filter((mask) => pages.has(mask.route));
  }
  async deleteMask(id: string, userId: string): Promise<boolean> {
    const res = await this.db
      .prepare(`DELETE FROM masks WHERE id = ? AND user_id = ?`)
      .bind(id, userId)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }

  // Attachments --------------------------------------------------------------
  async addAttachment(att: RunAttachment): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO run_attachments (id, run_id, kind, name, r2_key, content_type, size_bytes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        att.id,
        att.runId,
        att.kind,
        att.name,
        att.r2Key,
        att.contentType ?? null,
        att.sizeBytes ?? null,
        att.createdAt,
      )
      .run();
  }
  async listAttachments(runId: string): Promise<RunAttachment[]> {
    const { results } = await this.db
      .prepare(`SELECT * FROM run_attachments WHERE run_id = ? ORDER BY created_at`)
      .bind(runId)
      .all<Record<string, unknown>>();
    return results.map(attachmentFromRow);
  }
  async getAttachment(id: string): Promise<RunAttachment | null> {
    const row = await this.db
      .prepare(`SELECT * FROM run_attachments WHERE id = ?`)
      .bind(id)
      .first<Record<string, unknown>>();
    return row ? attachmentFromRow(row) : null;
  }
  async deleteAttachment(id: string): Promise<boolean> {
    const res = await this.db.prepare(`DELETE FROM run_attachments WHERE id = ?`).bind(id).run();
    return (res.meta?.changes ?? 0) > 0;
  }

  // Screenshot decisions -----------------------------------------------------
  async addScreenshotDecision(d: ScreenshotDecision): Promise<void> {
    await this.addScreenshotDecisions([d]);
  }
  async addScreenshotDecisions(decisions: readonly ScreenshotDecision[]): Promise<void> {
    if (decisions.length === 0) return;
    await this.db
      .prepare(
        `INSERT INTO screenshot_decisions (id, screenshot_id, run_id, user_id, decision, created_at)
         SELECT ${['id', 'screenshotId', 'runId', 'userId', 'decision', 'createdAt'].map((name) => `json_extract(value, '$.${name}')`).join(', ')}
         FROM json_each(?)`,
      )
      .bind(JSON.stringify(decisions))
      .run();
  }
  async listScreenshotDecisions(runId: string): Promise<ScreenshotDecision[]> {
    const { results } = await this.db
      .prepare(`SELECT * FROM screenshot_decisions WHERE run_id = ? ORDER BY created_at DESC, rowid DESC`)
      .bind(runId)
      .all<Record<string, unknown>>();
    return results.map(decisionFromRow);
  }

  // Monitors -----------------------------------------------------------------
  async createMonitor(m: Monitor): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO monitors (id, user_id, project_id, name, url, routes, viewports, interval_minutes, alert_threshold, alerts, enabled, last_run_at, last_status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        m.id,
        m.userId,
        m.projectId ?? null,
        m.name,
        m.url,
        JSON.stringify(m.routes),
        JSON.stringify(m.viewports),
        m.intervalMinutes,
        m.alertThreshold,
        m.alerts ? JSON.stringify(m.alerts) : null,
        m.enabled ? 1 : 0,
        m.lastRunAt ?? null,
        m.lastStatus ?? null,
        m.createdAt,
      )
      .run();
  }
  async getMonitor(id: string): Promise<Monitor | null> {
    const row = await this.db.prepare(`SELECT * FROM monitors WHERE id = ?`).bind(id).first<Record<string, unknown>>();
    return row ? monitorFromRow(row) : null;
  }
  async getMonitors(ids: string[]): Promise<Monitor[]> {
    const { results } = await this.db.prepare(`SELECT * FROM monitors WHERE id ${IN('?1')}`).bind(JSON.stringify(ids)).all<Record<string, unknown>>();
    return results.map(monitorFromRow);
  }
  async listMonitors(userId: string): Promise<Monitor[]> {
    const { results } = await this.db
      .prepare(`SELECT * FROM monitors WHERE user_id = ? ORDER BY created_at DESC`)
      .bind(userId)
      .all<Record<string, unknown>>();
    return results.map(monitorFromRow);
  }
  async updateMonitor(id: string, patch: Partial<Monitor>): Promise<void> {
    for (let attempt = 0; attempt < OPTIMISTIC_MAX_RETRIES; attempt++) {
      const row = await this.db
        .prepare(`SELECT * FROM monitors WHERE id = ?`)
        .bind(id)
        .first<Record<string, unknown>>();
      if (!row) return;
      const version = Number(row.version ?? 0);
      const current = storedMonitor(row);
      const m = { ...current, ...patch };
      const { also, alerts } = changeOfMonitor(current, m);
      Object.assign(m, also);
      const isThis = `EXISTS (SELECT 1 FROM monitors WHERE id = ?1 AND version = ?2)`;
      // First what goes with the change, because the change is what makes this version an old one.
      const results = (await this.db.batch([
        ...(alerts
          ? [this.db.prepare(`UPDATE monitor_alert_state SET ${AFTER_CHANGE[alerts]} WHERE monitor_id = ?1 AND ${isThis}`)
              .bind(id, version, ...(alerts === 'channels' ? [JSON.stringify(newNews(new Date()))] : []))]
          : []),
        ...(also.addressSince ? [this.db.prepare(`DELETE FROM monitor_pages_awaiting_yes WHERE monitor_id = ?1 AND ${isThis}`).bind(id, version)] : []),
        this.db
          .prepare(
            `UPDATE monitors SET project_id = ?, name = ?, url = ?, routes = ?, viewports = ?, interval_minutes = ?, alert_threshold = ?, alerts = ?, enabled = ?,
               last_run_at = ?, last_status = ?, changed_at = ?, address_since = ?${'leasedUntil' in patch || 'leasedUntil' in also ? ', unfinished_checks = 0, leased_until = ?' : ''}, version = version + 1
             WHERE id = ? AND version = ?`,
          )
          .bind(
            m.projectId ?? null,
            m.name,
            m.url,
            JSON.stringify(m.routes),
            JSON.stringify(m.viewports),
            m.intervalMinutes,
            m.alertThreshold,
            m.alerts ? JSON.stringify(m.alerts) : null,
            m.enabled ? 1 : 0,
            m.lastRunAt ?? null,
            m.lastStatus ?? null,
            m.changedAt ?? null,
            m.addressSince ?? null,
            ...('leasedUntil' in patch || 'leasedUntil' in also ? [m.leasedUntil ?? null] : []),
            id,
            version,
          ),
      ])) as Array<{ meta?: { changes?: number } }>;
      if ((results.at(-1)?.meta?.changes ?? 0) > 0) return;
    }
    throw new OptimisticConflictError('monitor', id);
  }
  async releaseLease(id: string, lease: string | undefined): Promise<void> {
    await this.releaseLeases([id], lease);
  }
  async releaseLeases(ids: string[], lease: string | undefined): Promise<void> {
    await this.db
      .prepare(`UPDATE monitors SET ${NO_LEASE}, version = version + 1 WHERE id ${IN('?1')} AND leased_until IS ?2`)
      .bind(JSON.stringify(ids), lease ?? null)
      .run();
  }
  async deleteMonitor(id: string, userId: string): Promise<boolean> {
    const res = await this.db.prepare(`DELETE FROM monitors WHERE id = ? AND user_id = ?`).bind(id, userId).run();
    return (res.meta?.changes ?? 0) > 0;
  }
  async getRunByIdempotencyKey(userId: string, key: string): Promise<Run | null> {
    const row = await this.db
      .prepare(`SELECT ${RUN_SUMMARY_COLUMNS} FROM runs WHERE user_id = ? AND idempotency_key = ?`)
      .bind(userId, key)
      .first<RunRow>();
    return row ? rowToRun(row) : null;
  }
  async listLeftoverMonitorRuns(limit: number, before: string): Promise<StoredRun[]> {
    const { results } = await this.db
      .prepare(
        `SELECT ${RUN_SUMMARY_COLUMNS} FROM runs
         WHERE monitor_id IS NOT NULL AND status IN ('completed', 'failed')
           AND (NOT EXISTS (SELECT 1 FROM monitors m WHERE m.id = runs.monitor_id)
             OR (created_at < ? AND baselines_approved = 0
               AND NOT EXISTS (SELECT 1 FROM monitor_runs h WHERE h.run_id = runs.id)))
         ORDER BY random() LIMIT ?`,
      )
      .bind(before, limit)
      .all<RunRow>();
    return results.map((row) => ({ run: rowToRun(row), userId: row.user_id }));
  }
  async detachRunFromMonitor(runId: string): Promise<void> {
    await this.db.prepare(`UPDATE runs SET monitor_id = NULL WHERE id = ?`).bind(runId).run();
  }
  async listDueMonitors(now: Date): Promise<DueMonitor[]> {
    const { results } = await this.db
      .prepare(
        `SELECT *, NOT (${INTERVAL_IS_OVER} OR ${HAS_STOP}) AS was_skipped FROM monitors
         WHERE enabled = 1 AND ${IS_FREE} AND (${INTERVAL_IS_OVER} OR ${HAS_STOP} OR ${WAS_SKIPPED})`,
      )
      .bind(now.toISOString(), MONITOR_DUE_TOLERANCE_MS / 1000)
      .all<Record<string, unknown>>();
    return results.map((row) => ({ ...monitorFromRow(row), ...(row.was_skipped ? { wasSkipped: true as const } : {}) }));
  }
  async tryClaimDueMonitor(id: string, now: Date, leaseTtlMs: number): Promise<Monitor | null> {
    return (await this.tryClaimDueMonitors([id], now, leaseTtlMs))[0] ?? null;
  }
  async tryClaimDueMonitors(ids: string[], now: Date, leaseTtlMs: number): Promise<Monitor[]> {
    const { results } = await this.db
      .prepare(
        `UPDATE monitors SET leased_until = ?3, version = version + 1
         WHERE id ${IN('?4')} AND enabled = 1 AND ${IS_FREE} AND (${INTERVAL_IS_OVER} OR ${HAS_STOP} OR ${WAS_SKIPPED})
         RETURNING *`,
      )
      .bind(now.toISOString(), MONITOR_DUE_TOLERANCE_MS / 1000, new Date(now.getTime() + leaseTtlMs).toISOString(), JSON.stringify(ids))
      .all<Record<string, unknown>>();
    return results.map(monitorFromRow);
  }
  async startCheck(id: string, lease: string, now: Date, leaseTtlMs: number): Promise<Monitor | null> {
    const result = await this.db
      .prepare(
        `UPDATE monitors SET leased_until = ?, unfinished_checks = unfinished_checks + 1, version = version + 1
         WHERE id = ? AND enabled = 1 AND leased_until = ? AND leased_until >= ?`,
      )
      .bind(new Date(now.getTime() + leaseTtlMs).toISOString(), id, lease, now.toISOString())
      .run();
    if ((result.meta?.changes ?? 0) === 0) return null;
    return this.getMonitor(id);
  }
  async stopMonitor(id: string, stop: MonitorStop, { staysOn = false } = {}): Promise<boolean> {
    const notStopped = `NOT EXISTS (SELECT 1 FROM monitor_alert_state s WHERE s.monitor_id = monitors.id AND ${IS_STOPPED})`;
    const [history, state, change] = staysOn
      ? this.stopping(`id = ?1 AND ${notStopped}`, id, stop, NO_LEASE)
      : this.stopping('id = ?1', id, stop, `${TURNED_OFF}, project_id = NULL`);
    // With `staysOn` the note of the stop comes last, because without one is what the others look for.
    const [first] = (await this.db.batch(staysOn ? [history!, change!, state!] : [history!, state!, change!])) as Array<{ meta?: { changes?: number } }>;
    return (first?.meta?.changes ?? 0) > 0;
  }
  async stopMonitors(ids: string[], stop: MonitorStop): Promise<void> {
    if (ids.length > 0) await this.db.batch(this.stopping(`id ${IN('?1')}`, JSON.stringify(ids), stop, `${TURNED_OFF}, project_id = NULL`));
  }
  async finishCheck(id: string, lease: string | undefined, result: { lastRunAt: string; lastStatus: MonitorRunStatus }, news: MonitorNews): Promise<boolean> {
    const hasLease = `id = ?1 AND enabled = 1 AND leased_until IS ?2`;
    const [, finished] = (await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO monitor_alert_state (monitor_id, news) SELECT id, ?3 FROM monitors WHERE ${hasLease}
           ON CONFLICT(monitor_id) DO UPDATE SET news = excluded.news, stop = NULL`,
        )
        .bind(id, lease ?? null, JSON.stringify(news)),
      this.db
        .prepare(`UPDATE monitors SET last_run_at = ?3, last_status = ?4, ${NO_LEASE}, version = version + 1 WHERE ${hasLease}`)
        .bind(id, lease ?? null, result.lastRunAt, result.lastStatus),
    ])) as Array<{ meta?: { changes?: number } }>;
    return (finished?.meta?.changes ?? 0) > 0;
  }
  /** For one batch: notes the stop of those of these monitors that are on, and then changes them all. `?1` is `of`. */
  private stopping(which: string, of: string, stop: MonitorStop, change: string): D1PreparedStatement[] {
    return [
      this.db
        .prepare(
          `INSERT INTO monitor_runs (id, monitor_id, user_id, status, regressions_count, attempts, error, created_at, completed_at)
           SELECT lower(hex(randomblob(16))), id, user_id, 'error', 0, 0, ?2, ?3, ?3 FROM monitors WHERE enabled = 1 AND ${which}`,
        )
        .bind(of, stop.reason, stop.since),
      this.db
        .prepare(
          `INSERT INTO monitor_alert_state (monitor_id, stop, news) SELECT id, ?2, json_set(?3, '$.id', lower(hex(randomblob(16)))) FROM monitors WHERE enabled = 1 AND ${which}
           ON CONFLICT(monitor_id) DO UPDATE SET stop = excluded.stop, news = excluded.news`,
        )
        .bind(of, JSON.stringify(stop), JSON.stringify(newsOfStop(stop))),
      this.db.prepare(`UPDATE monitors SET ${change}, version = version + 1 WHERE ${which}`).bind(of),
    ];
  }
  async addMonitorRun(run: MonitorRun): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO monitor_runs (id, monitor_id, user_id, run_id, status, regressions_count, attempts, screenshots, error, created_at, completed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        run.id,
        run.monitorId,
        run.userId,
        run.runId ?? null,
        run.status,
        run.regressionsCount,
        run.attempts,
        run.screenshots ? JSON.stringify(run.screenshots) : null,
        run.error ?? null,
        run.createdAt,
        run.completedAt ?? null,
      )
      .run();
  }
  async listMonitorRuns(monitorId: string, limit = 50, before?: string): Promise<MonitorRun[]> {
    const safeLimit = clampLimit(limit, 50, 200);
    const { results } = await this.db
      .prepare(`SELECT * FROM monitor_runs WHERE monitor_id = ?${before ? ' AND created_at < ?' : ''} ORDER BY created_at DESC LIMIT ?`)
      .bind(monitorId, ...(before ? [before] : []), safeLimit)
      .all<Record<string, unknown>>();
    return results.map(monitorRunFromRow);
  }
  async listRecentOutcomes(
    userId: string,
    perMonitor: number,
  ): Promise<Map<string, Array<Pick<MonitorRun, 'status' | 'attempts' | 'createdAt'>>>> {
    const { results } = await this.db
      .prepare(
        `SELECT monitor_id, status, attempts, created_at FROM (
           SELECT monitor_id, status, attempts, created_at,
             ROW_NUMBER() OVER (PARTITION BY monitor_id ORDER BY created_at DESC) AS position
           FROM monitor_runs m WHERE attempts > 0 AND ${OF_THIS_ADDRESS} AND monitor_id IN (SELECT id FROM monitors WHERE user_id = ?)
         ) WHERE position <= ? ORDER BY position`,
      )
      .bind(userId, perMonitor)
      .all<Record<string, unknown>>();
    const byMonitor = new Map<string, Array<Pick<MonitorRun, 'status' | 'attempts' | 'createdAt'>>>();
    for (const row of results) {
      const id = String(row.monitor_id);
      const outcome = { status: String(row.status) as MonitorRun['status'], attempts: Number(row.attempts), createdAt: String(row.created_at) };
      byMonitor.set(id, [...(byMonitor.get(id) ?? []), outcome]);
    }
    return byMonitor;
  }
  async listMonitorBaselines(monitorId: string, fixed: boolean): Promise<{ approved: MonitorRun[]; passed: MonitorRun[] }> {
    const [approved, passed] = await Promise.all([
      this.db
        .prepare(
          `SELECT * FROM monitor_runs WHERE id IN (${bestChecks('monitor_id', APPROVED_PICTURE, 'm.created_at DESC')})
           ORDER BY created_at DESC`,
        )
        .bind(monitorId)
        .all<Record<string, unknown>>(),
      this.db
        .prepare(
          `SELECT * FROM monitor_runs WHERE id IN (${passedChecks('monitor_id', fixed)})
           ORDER BY ${passedOrder(fixed)}`,
        )
        .bind(monitorId)
        .all<Record<string, unknown>>(),
    ]);
    return { approved: approved.results.map(monitorRunFromRow), passed: passed.results.map(monitorRunFromRow) };
  }
  async listMonitorsOfRun(runId: string): Promise<Array<{ id: string; isCheck: boolean }>> {
    const { results } = await this.db
      .prepare(
        `SELECT id, EXISTS (SELECT 1 FROM monitor_runs WHERE run_id = ?1 AND monitor_id = of_run.id AND screenshots IS NOT NULL) AS is_check FROM (
           SELECT monitor_id AS id FROM monitor_runs WHERE run_id = ?1
           UNION SELECT monitor_id FROM monitor_pages_awaiting_yes WHERE run_id = ?1
           UNION SELECT id FROM monitors WHERE project_id = (SELECT project_id FROM runs WHERE id = ?1)
           UNION SELECT monitor_id FROM runs WHERE monitor_id IS NOT NULL AND project_id = (SELECT project_id FROM runs WHERE id = ?1)) of_run`,
      )
      .bind(runId)
      .all<{ id: string; is_check: number }>();
    return results.map((row) => ({ id: row.id, isCheck: row.is_check === 1 }));
  }
  async listPicturedChecks(
    monitorIds: string[],
    since: string,
    after: Pick<MonitorRun, 'monitorId' | 'createdAt' | 'id'> | undefined,
    limit: number,
  ): Promise<Array<{ check: MonitorRun; approved: boolean }>> {
    const { results } = await this.db
      .prepare(
        `SELECT m.*, ${APPROVED} AS approved FROM monitor_runs m
         WHERE m.monitor_id IN (SELECT value FROM json_each(?1) WHERE value >= ?3) AND m.created_at >= ?2
           AND (m.monitor_id, m.created_at, m.id) > (?3, ?4, ?5) AND m.screenshots IS NOT NULL
         ORDER BY m.monitor_id, m.created_at, m.id LIMIT ?6`,
      )
      .bind(JSON.stringify(monitorIds), since, after?.monitorId ?? '', after?.createdAt ?? '', after?.id ?? '', limit)
      .all<Record<string, unknown>>();
    return results.map((row) => ({ check: monitorRunFromRow(row), approved: row.approved === 1 }));
  }
  async setCheckScreenshots(changes: Map<string, PictureChange[]>): Promise<void> {
    /** JSON objects of some checks each, none too large for one value. */
    const parts: string[] = [];
    let entries: string[] = [];
    let size = 0;
    for (const [id, pictures] of changes) {
      const byKey = Object.fromEntries(pictures.map(({ from, to }) => [from.r2Key, { was: from.answer ?? null, to }]));
      const entry = `${JSON.stringify(id)}:${JSON.stringify(byKey)}`;
      const bytes = byteLength(entry) + 1;
      if (entries.length > 0 && size + bytes > MAX_VALUE_BYTES) {
        parts.push(`{${entries.join(',')}}`);
        entries = [];
        size = 0;
      }
      entries.push(entry);
      size += bytes;
    }
    if (entries.length > 0) parts.push(`{${entries.join(',')}}`);
    const update = this.db.prepare(
      `UPDATE monitor_runs SET screenshots = (
         SELECT json_group_array(json(CASE
           WHEN new IS NULL OR (type = 'object' AND json_extract(value, '$.answer') IS NOT json_extract(new, '$.was'))
           THEN value ELSE json_extract(new, '$.to') END))
         FROM (
           SELECT type, value, json_extract(changed.value,
             '$."' || CASE type WHEN 'object' THEN json_extract(value, '$.r2Key') ELSE value END || '"') AS new
           FROM json_each(monitor_runs.screenshots))
         WHERE type = 'object' OR new IS NOT NULL)
       FROM json_each(?) changed WHERE monitor_runs.id = changed.key AND monitor_runs.screenshots IS NOT NULL`,
    );
    if (parts.length > 0) await this.db.batch(parts.map((part) => update.bind(part)));
  }
  /** Sends a statement whose `?1` has the pages, with some monitors at a time, so that it is not too large for one value. */
  private async forPages(pages: PagesOfMonitors, statement: string, ...values: unknown[]): Promise<void> {
    const all = [...pages].filter(([, some]) => some.length > 0);
    const parts: D1PreparedStatement[] = [];
    for (let i = 0; i < all.length; i += 50) parts.push(this.db.prepare(statement).bind(JSON.stringify(Object.fromEntries(all.slice(i, i + 50))), ...values));
    if (parts.length > 0) await this.db.batch(parts);
  }
  async awaitYes(pages: PagesOfMonitors, since: string, runId: string): Promise<void> {
    await this.forPages(
      pages,
      `INSERT INTO monitor_pages_awaiting_yes (monitor_id, page, run_id, since)
       SELECT m.id, page.value, ?3, ?2 FROM json_each(?1) of_monitor JOIN monitors m ON m.id = of_monitor.key, json_each(of_monitor.value) page WHERE 1
       ON CONFLICT(monitor_id, page, run_id) DO UPDATE SET since = excluded.since`,
      since,
      runId,
    );
  }
  async stopAwaitingYes(pages: PagesOfMonitors, until?: string): Promise<void> {
    await this.forPages(
      await this.withStoredSpellings(pages),
      `DELETE FROM monitor_pages_awaiting_yes
       WHERE (monitor_id, page) IN (SELECT of_monitor.key, page.value FROM json_each(?1) of_monitor, json_each(of_monitor.value) page)
         AND (?2 IS NULL OR since <= ?2)`,
      until ?? null,
    );
  }
  async stopAwaitingYesTo(runId: string, pages: PagesOfMonitors): Promise<void> {
    await this.forPages(
      await this.withStoredSpellings(pages),
      `DELETE FROM monitor_pages_awaiting_yes
       WHERE (monitor_id, page) IN (SELECT of_monitor.key, page.value FROM json_each(?1) of_monitor, json_each(of_monitor.value) page)
         AND run_id = ?2`,
      runId,
    );
  }
  /** Adds the names under which these pages wait since before a page had one spelling. */
  private async withStoredSpellings(pages: PagesOfMonitors): Promise<PagesOfMonitors> {
    const ids = [...pages].filter(([, some]) => some.some(hasSpellings)).map(([id]) => id);
    if (ids.length === 0) return pages;
    const { results } = await this.db
      .prepare(`SELECT monitor_id, page FROM monitor_pages_awaiting_yes WHERE monitor_id ${IN('?')}`)
      .bind(JSON.stringify(ids))
      .all<{ monitor_id: string; page: string }>();
    return new Map(
      [...pages].map(([id, some]) => {
        const names = new Set(some.map(pageKey));
        const stored = results.filter(({ monitor_id, page }) => monitor_id === id && names.has(pageKey(page))).map(({ page }) => page);
        return [id, [...new Set([...names, ...stored])]];
      }),
    );
  }
  async listAllPagesAwaitingYes(userId: string): Promise<Map<string, Set<string>>> {
    const { results } = await this.db
      .prepare(`SELECT monitor_id, page FROM monitor_pages_awaiting_yes WHERE monitor_id IN (SELECT id FROM monitors WHERE user_id = ?)`)
      .bind(userId)
      .all<{ monitor_id: string; page: string }>();
    const all = new Map<string, Set<string>>();
    for (const { monitor_id, page } of results) all.set(monitor_id, (all.get(monitor_id) ?? new Set()).add(pageKey(page)));
    return all;
  }
  async listPagesAwaitingYes(monitorId: string): Promise<Set<string>> {
    const { results } = await this.db
      .prepare(`SELECT page FROM monitor_pages_awaiting_yes WHERE monitor_id = ?`)
      .bind(monitorId)
      .all<{ page: string }>();
    return new Set(results.map(({ page }) => pageKey(page)));
  }
  async rememberPages(history: PageHistory, pages: string[]): Promise<void> {
    if (pages.length === 0) return;
    const [projectId, monitorId, userId] = [
      'projectId' in history ? history.projectId : null, 'monitorId' in history ? history.monitorId : null, 'userId' in history ? history.userId : null,
    ];
    await this.db
      .prepare(
        `INSERT OR IGNORE INTO known_pages (history, page, project_id, monitor_id, user_id)
         SELECT ?1, page.value, ?3, ?4, ?5 FROM json_each(?2) page
         WHERE EXISTS (SELECT 1 FROM team_projects WHERE id = ?3 AND id NOT IN (${DELETED_PROJECTS})) OR EXISTS (SELECT 1 FROM monitors WHERE id = ?4)
           OR EXISTS (SELECT 1 FROM users WHERE id = ?5)`,
      )
      .bind(historyKey(history), JSON.stringify(pages), projectId, monitorId, userId)
      .run();
  }
  async listKnownPages(histories: PageHistory[]): Promise<Set<string>> {
    const { results } = await this.db
      .prepare(`SELECT page FROM known_pages WHERE history IN (SELECT value FROM json_each(?))`)
      .bind(JSON.stringify(histories.map(historyKey)))
      .all<{ page: string }>();
    return new Set(results.map(({ page }) => pageKey(page)));
  }
  async pruneMonitorRuns(userId: string, cutoff: string, fixed: boolean): Promise<number> {
    const res = await this.db
      .prepare(
        `DELETE FROM monitor_runs WHERE user_id = ?1 AND created_at < ?2
           AND id NOT IN (
             SELECT m.id FROM monitor_runs m JOIN runs r ON r.id = m.run_id
             WHERE m.user_id = ?1 AND r.baselines_approved = 1)
           AND id NOT IN (${passedChecks('user_id', fixed)})`,
      )
      .bind(userId, cutoff)
      .run();
    return res.meta?.changes ?? 0;
  }
  async getAlertState(monitorId: string): Promise<MonitorAlertState | null> {
    const row = await this.db
      .prepare(`SELECT * FROM monitor_alert_state WHERE monitor_id = ?`)
      .bind(monitorId)
      .first<Record<string, unknown>>();
    return row && alertStateFromRow(row);
  }
  async getAlertStates(monitorIds: string[]): Promise<Map<string, MonitorAlertState>> {
    const { results } = await this.db
      .prepare(`SELECT * FROM monitor_alert_state WHERE monitor_id ${IN('?1')}`)
      .bind(JSON.stringify(monitorIds))
      .all<Record<string, unknown>>();
    return new Map(results.map(alertStateFromRow).map((state) => [state.monitorId, state]));
  }
  async setAlertState(state: MonitorAlertState): Promise<void> {
    const changes = alertColumns(state);
    if (changes.length === 0) return;
    await this.db
      .prepare(
        `INSERT INTO monitor_alert_state (monitor_id, ${changes.map(([column]) => column).join(', ')})
         VALUES (?${', ?'.repeat(changes.length)})
         ON CONFLICT(monitor_id) DO UPDATE SET ${changes.map(([column]) => `${column} = excluded.${column}`).join(', ')}`,
      )
      .bind(state.monitorId, ...changes.map(([, value]) => value))
      .run();
  }
  async startTelling(monitorId: string, now: string, until: string): Promise<MonitorAlertState | null> {
    const row = await this.db
      .prepare(`UPDATE monitor_alert_state SET telling_until = ?2 WHERE monitor_id = ?1 AND (telling_until IS NULL OR telling_until <= ?3) RETURNING *`)
      .bind(monitorId, until, now)
      .first<Record<string, unknown>>();
    return row && alertStateFromRow(row);
  }
  async saveTold({ news, ...told }: MonitorAlertState): Promise<boolean> {
    const changes = alertColumns(told);
    const sets = changes.map(([column]) => `${column} = ?`);
    if (news) sets.push(`news = CASE WHEN json_extract(news, '$.id') = ? THEN ? ELSE news END`);
    if (sets.length === 0) return true;
    const saved = await this.db
      .prepare(`UPDATE monitor_alert_state SET ${sets.join(', ')} WHERE monitor_id = ? RETURNING monitor_id`)
      .bind(...changes.map(([, value]) => value), ...(news ? [news.id, JSON.stringify(news)] : []), told.monitorId)
      .first();
    return saved != null;
  }
  async listMonitorsWithNews(plans: string[], now: string, limit: number): Promise<Monitor[]> {
    const { results } = await this.db
      .prepare(
        `SELECT m.* FROM monitor_alert_state s JOIN monitors m ON m.id = s.monitor_id JOIN users u ON u.id = m.user_id
         WHERE json_extract(s.news, '$.nextTryAt') <= ?2
           AND (json_extract(s.news, '$.isAboutStop') IS NOT NULL) = (m.enabled = 0 OR u.plan NOT IN (SELECT value FROM json_each(?1)))
           AND (json_extract(s.news, '$.isAboutStop') IS NOT NULL OR m.leased_until IS NULL OR m.leased_until <= ?2)
           AND (json_extract(s.news, '$.isHeld') IS NULL OR s.snoozed_until IS NULL OR s.snoozed_until <= ?2)
         ORDER BY json_extract(s.news, '$.nextTryAt') LIMIT ?3`,
      )
      .bind(JSON.stringify(plans), now, limit)
      .all<Record<string, unknown>>();
    return results.map(monitorFromRow);
  }
  async listMonitorsWithoutPlan(plans: string[], now: Date, limit: number): Promise<Monitor[]> {
    const { results } = await this.db
      .prepare(
        `SELECT m.* FROM monitors m JOIN users u ON u.id = m.user_id LEFT JOIN monitor_alert_state s ON s.monitor_id = m.id
         WHERE m.enabled = 1 AND u.plan NOT IN (SELECT value FROM json_each(?1)) AND NOT (${IS_STOPPED})
           AND NOT EXISTS (SELECT 1 FROM account_write_locks WHERE user_id = m.user_id)
           AND max(julianday(m.created_at), coalesce(julianday(m.last_run_at), 0), coalesce(julianday(m.changed_at), 0)) + m.interval_minutes / 1440.0 >= julianday(?2) - 2
         LIMIT ?3`,
      )
      .bind(JSON.stringify(plans), now.toISOString(), limit)
      .all<Record<string, unknown>>();
    return results.map(monitorFromRow);
  }
  async listStoppedMonitorsWithIncidents(plans: string[], limit: number): Promise<Monitor[]> {
    // An alert from before each channel had its record is only a fingerprint. In any order, so that one that
    // PagerDuty never answers does not keep the others from their turn.
    const { results } = await this.db
      .prepare(
        `SELECT m.* FROM monitor_alert_state s JOIN monitors m ON m.id = s.monitor_id JOIN users u ON u.id = m.user_id
         WHERE (m.enabled = 0 OR u.plan NOT IN (${plans.map(() => '?').join(', ')})) 
           AND (json_extract(s.news, '$.isAboutStop') IS NULL OR json_extract(s.news, '$.nextTryAt') IS NULL)
           AND CASE WHEN s.told IS NOT NULL THEN EXISTS (
               SELECT 1 FROM json_each(s.told, '$.incidents') WHERE json_extract(value, '$.isAboutStop') IS NULL OR (${IS_STOPPED}) IS NOT TRUE)
             ELSE s.last_fingerprint IS NOT NULL AND json_extract(m.alerts, '$.pagerduty') IS NOT NULL END
         ORDER BY random() LIMIT ?`,
      )
      .bind(...plans, limit)
      .all<Record<string, unknown>>();
    return results.map(monitorFromRow);
  }

  // Background failures (OPS-3) ----------------------------------------------
  async recordBackgroundFailure(failure: BackgroundFailure): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO background_failures (id, kind, source_id, user_id, error, attempt, context, created_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?
         WHERE ? IS NULL OR EXISTS (SELECT 1 FROM users WHERE id = ?)`,
      )
      .bind(
        failure.id,
        failure.kind,
        failure.sourceId,
        failure.userId ?? null,
        failure.error,
        failure.attempt,
        failure.context ? JSON.stringify(failure.context) : null,
        failure.createdAt,
        failure.userId ?? null,
        failure.userId ?? null,
      )
      .run();
  }
  async listBackgroundFailures(opts: ListBackgroundFailuresOptions = {}): Promise<BackgroundFailure[]> {
    const { kind, sourceId, limit = 50 } = opts;
    const safeLimit = clampLimit(limit, 50, 200);
    let query = `SELECT * FROM background_failures`;
    const binds: unknown[] = [];
    const clauses: string[] = [];
    if (kind != null) {
      clauses.push('kind = ?');
      binds.push(kind);
    }
    if (sourceId != null) {
      clauses.push('source_id = ?');
      binds.push(sourceId);
    }
    if (clauses.length > 0) query += ` WHERE ${clauses.join(' AND ')}`;
    query += ` ORDER BY created_at DESC LIMIT ?`;
    binds.push(safeLimit);
    const { results } = await this.db.prepare(query).bind(...binds).all<Record<string, unknown>>();
    return results.map(backgroundFailureFromRow);
  }

  // Teams --------------------------------------------------------------------
  async createTeam(team: Team, ownerUserId: string): Promise<void> {
    await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO teams (id, name, plan, stripe_customer_id, stripe_subscription_id, stripe_last_event_created, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          team.id,
          team.name,
          team.plan,
          team.stripeCustomerId ?? null,
          team.stripeSubscriptionId ?? null,
          team.stripeLastEventCreated ?? 0,
          team.createdAt,
        ),
      this.db
        .prepare(
          `INSERT INTO team_members (team_id, user_id, role, reviewer, created_at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(team_id, user_id) DO UPDATE SET role = excluded.role`,
        )
        .bind(team.id, ownerUserId, 'owner', 0, team.createdAt),
    ]);
  }
  async getTeam(id: string): Promise<Team | null> {
    const row = await this.db.prepare(`SELECT * FROM teams WHERE id = ? AND deleted_at IS NULL`).bind(id).first<Record<string, unknown>>();
    return row ? teamFromRow(row) : null;
  }
  async getTeamByStripeSubscriptionId(subscriptionId: string): Promise<Team | null> {
    const row = await this.db
      .prepare(`SELECT * FROM teams WHERE stripe_subscription_id = ? AND deleted_at IS NULL`)
      .bind(subscriptionId)
      .first<Record<string, unknown>>();
    return row ? teamFromRow(row) : null;
  }
  async getTeamByStripeCustomerId(customerId: string): Promise<Team | null> {
    const row = await this.db
      .prepare(`SELECT * FROM teams WHERE stripe_customer_id = ?`)
      .bind(customerId)
      .first<Record<string, unknown>>();
    return row ? teamFromRow(row) : null;
  }
  async updateTeam(id: string, patch: Partial<Team>): Promise<void> {
    for (let attempt = 0; attempt < OPTIMISTIC_MAX_RETRIES; attempt++) {
      const row = await this.db.prepare(`SELECT * FROM teams WHERE id = ? AND deleted_at IS NULL`).bind(id).first<Record<string, unknown>>();
      if (!row) return;
      const version = Number(row.version ?? 0);
      const current = teamFromRow(row);
      const t = { ...current, ...patch };
      const res = await this.db
        .prepare(
          `UPDATE teams SET name = ?, plan = ?, stripe_customer_id = ?, stripe_subscription_id = ?, stripe_last_event_created = ?, version = version + 1 WHERE id = ? AND version = ?`,
        )
        .bind(
          t.name,
          t.plan,
          t.stripeCustomerId ?? null,
          t.stripeSubscriptionId ?? null,
          t.stripeLastEventCreated ?? 0,
          id,
          version,
        )
        .run();
      if ((res.meta?.changes ?? 0) > 0) return;
    }
    throw new OptimisticConflictError('team', id);
  }
  async deleteTeam(id: string): Promise<boolean> {
    const results = await this.db.batch([
      this.db.prepare(planOfOwned(`id IN (SELECT user_id FROM team_members WHERE team_id = ?1 AND role = 'owner')`, '?1')).bind(id),
      ...this.hidingTeams([id]),
    ]);
    const last = results.at(-1) as { meta?: { changes?: number } } | undefined;
    return (last?.meta?.changes ?? 0) > 0;
  }
  /** For one batch: deletes these teams and all that is theirs but the runs, which are left to a deleted team that nobody can see. */
  private hidingTeams(ids: string[]): D1PreparedStatement[] {
    const teams = JSON.stringify(ids);
    const now = new Date().toISOString();
    return [
      // A Worker can be storing an image for the team right now.
      this.db
        .prepare(
          `INSERT INTO account_write_locks (user_id, closed_at, sweep_due)
           SELECT '${DELETED}' || id, ?2, ?3 FROM teams WHERE id ${IN('?1')} AND deleted_at IS NULL
           ON CONFLICT(user_id) DO UPDATE SET closed_at = excluded.closed_at, sweep_due = excluded.sweep_due`,
        )
        .bind(teams, now, new Date(Date.parse(now) + SWEEP_AFTER_MINUTES * 60_000).toISOString()),
      this.db
        .prepare(
          `INSERT INTO teams (id, name, created_at, deleted_at, stripe_subscription_id)
           SELECT '${DELETED}' || id, '', ?2, ?2, stripe_subscription_id FROM teams WHERE id ${IN('?1')} AND deleted_at IS NULL
           ON CONFLICT(id) DO UPDATE SET stripe_subscription_id = coalesce(excluded.stripe_subscription_id, stripe_subscription_id)`,
        )
        .bind(teams, now),
      ...this.leavingProjects(`SELECT id FROM team_projects WHERE team_id ${IN('?1')}`, teams),
      this.db
        .prepare(
          `UPDATE team_projects SET team_id = '${DELETED}' || team_id, name = '', repo_url = NULL, config = NULL
           WHERE team_id IN (SELECT id FROM teams WHERE id ${IN('?1')} AND deleted_at IS NULL)`,
        )
        .bind(teams),
      // CASCADE deletes the rest. Its id is free again, because an integration gives a team the same one each time.
      this.db.prepare(`DELETE FROM teams WHERE id ${IN('?1')} AND deleted_at IS NULL`).bind(teams),
    ];
  }
  /** For one batch: what goes at once with these projects, whatever the number of their runs. A monitor goes on without its project. */
  private leavingProjects(projects: string, ...values: unknown[]): D1PreparedStatement[] {
    return [
      noteBaselines(`project_id IN (${projects})`),
      `DELETE FROM masks WHERE scope IN (${projects})`,
      `DELETE FROM known_pages WHERE project_id IN (${projects})`,
      forgetRuns(`project_id IN (${projects})`),
      `UPDATE monitors SET project_id = NULL, version = version + 1 WHERE project_id IN (${projects})`,
      `UPDATE runs SET idempotency_key = NULL WHERE idempotency_key IS NOT NULL AND project_id IN (${projects})`,
    ].map((change) => this.db.prepare(change).bind(...values));
  }
  async listSubscriptionsOfDeletedTeams(limit: number): Promise<Array<{ teamId: string; subscriptionId: string }>> {
    const { results } = await this.db
      .prepare(
        `SELECT id AS teamId, stripe_subscription_id AS subscriptionId FROM teams
         WHERE deleted_at IS NOT NULL AND stripe_subscription_id IS NOT NULL ORDER BY random() LIMIT ?`,
      )
      .bind(limit)
      .all<{ teamId: string; subscriptionId: string }>();
    return results;
  }
  async unlinkSubscription(teamId: string, subscriptionId: string): Promise<void> {
    await this.db
      .prepare(`UPDATE teams SET stripe_subscription_id = NULL, version = version + 1 WHERE id = ? AND stripe_subscription_id = ?`)
      .bind(teamId, subscriptionId)
      .run();
  }
  async listEmptyDeletedTeams(limit: number): Promise<string[]> {
    const { results } = await this.db
      .prepare(
        `SELECT id FROM teams WHERE deleted_at IS NOT NULL AND stripe_subscription_id IS NULL
           AND NOT EXISTS (SELECT 1 FROM team_projects p JOIN runs ON runs.project_id = p.id WHERE p.team_id = teams.id)
         ORDER BY random() LIMIT ?`,
      )
      .bind(limit)
      .all<{ id: string }>();
    return results.map(({ id }) => id);
  }
  async forgetDeletedTeams(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    // CASCADE deletes the projects.
    await this.db.prepare(`DELETE FROM teams WHERE id ${IN('?1')} AND deleted_at IS NOT NULL`).bind(JSON.stringify(ids)).run();
  }
  async listPlansOf(userIds: string[]): Promise<Map<string, string>> {
    const { results } = await this.db
      .prepare(`SELECT id, plan FROM users WHERE id ${IN('?1')} AND NOT EXISTS (SELECT 1 FROM account_write_locks WHERE user_id = users.id)`)
      .bind(JSON.stringify(userIds))
      .all<{ id: string; plan: string }>();
    return new Map(results.map(({ id, plan }) => [id, plan]));
  }
  async readPayers(userIds: string[], projectIds: string[], month: string): Promise<PayerReads> {
    const [ofUsers, ofProjects] = [JSON.stringify(userIds), JSON.stringify(projectIds)];
    const read = async (query: string, ...values: string[]) =>
      (await this.db.prepare(query).bind(...values).all<Record<string, unknown>>()).results;
    const teamsOf = `SELECT team_id FROM team_members WHERE user_id ${IN('?1')} UNION SELECT team_id FROM team_projects WHERE id ${IN('?2')}`;
    const [users, members, projects, teams, usage, teamUsage] = await Promise.all([
      read(`SELECT id, plan FROM users WHERE id ${IN('?1')}`, ofUsers),
      read(
        `SELECT t.*, m.role AS member_role, m.user_id AS member_id FROM teams t
         JOIN team_members m ON m.team_id = t.id WHERE m.user_id ${IN('?1')} ORDER BY t.created_at, t.id`,
        ofUsers,
      ),
      read(`SELECT * FROM team_projects WHERE id ${IN('?1')}`, ofProjects),
      read(`SELECT * FROM teams WHERE id IN (SELECT team_id FROM team_projects WHERE id ${IN('?1')})`, ofProjects),
      read(`SELECT user_id AS id, sandbox_minutes_used FROM usage WHERE user_id ${IN('?1')} AND month = ?2`, ofUsers, month),
      read(`SELECT team_id AS id, sandbox_minutes_used FROM team_usage WHERE team_id IN (${teamsOf}) AND month = ?3`, ofUsers, ofProjects, month),
    ]);
    const byId = <T>(rows: Record<string, unknown>[], from: (row: Record<string, unknown>) => T) => new Map(rows.map((row) => [String(row.id), from(row)]));
    const plans = byId(users, (row) => ({ id: String(row.id), plan: String(row.plan) }));
    const projectOf = byId(projects, projectFromRow);
    const teamOf = byId(teams, teamFromRow);
    const teamsOfUser = new Map<string, Array<Team & { role: TeamRole }>>();
    for (const row of members) {
      const id = String(row.member_id);
      teamsOfUser.set(id, [...(teamsOfUser.get(id) ?? []), { ...teamFromRow(row), role: String(row.member_role) as TeamRole }]);
    }
    const minutes = (rows: Record<string, unknown>[]) => byId(rows, (row) => ({ sandboxMinutesUsed: Number(row.sandbox_minutes_used ?? 0) }));
    const [usageOf, usageOfTeam] = [minutes(usage), minutes(teamUsage)];
    return {
      getUser: async (id) => plans.get(id) ?? null,
      getProjectById: async (id) => projectOf.get(id) ?? null,
      getTeam: async (id) => teamOf.get(id) ?? null,
      listTeamsForUser: async (id) => teamsOfUser.get(id) ?? [],
      getUsage: async (id) => usageOf.get(id) ?? {},
      getTeamUsage: async (id) => usageOfTeam.get(id) ?? {},
    };
  }
  async listTeamsForUser(userId: string): Promise<Array<Team & { role: TeamRole }>> {
    const { results } = await this.db
      .prepare(
        `SELECT t.*, m.role AS member_role FROM teams t
         JOIN team_members m ON m.team_id = t.id WHERE m.user_id = ? ORDER BY t.created_at, t.id`,
      )
      .bind(userId)
      .all<Record<string, unknown>>();
    return results.map((row) => ({ ...teamFromRow(row), role: String(row.member_role) as TeamRole }));
  }

  async addMember(member: TeamMember): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO team_members (team_id, user_id, role, reviewer, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(team_id, user_id) DO UPDATE SET role = excluded.role`,
      )
      .bind(member.teamId, member.userId, member.role, member.reviewer ? 1 : 0, member.createdAt)
      .run();
  }
  async getMember(teamId: string, userId: string): Promise<TeamMember | null> {
    const row = await this.db
      .prepare(`SELECT * FROM team_members WHERE team_id = ? AND user_id = ?`)
      .bind(teamId, userId)
      .first<Record<string, unknown>>();
    return row ? memberFromRow(row) : null;
  }
  async listMembers(...teamIds: string[]): Promise<TeamMember[]> {
    const { results } = await this.db
      .prepare(`SELECT * FROM team_members WHERE team_id ${IN('?1')}`)
      .bind(JSON.stringify(teamIds))
      .all<Record<string, unknown>>();
    return results.map(memberFromRow);
  }
  async updateMemberRole(teamId: string, userId: string, role: TeamRole): Promise<boolean> {
    const change = this.db
      .prepare(`UPDATE team_members SET role = ? WHERE team_id = ? AND user_id = ? AND (? = 'owner' OR ${NOT_LAST_OWNER})`)
      .bind(role, teamId, userId, role);
    const close = this.closeInvitations(teamId, userId, 'role = ?4', role);
    if (role !== 'owner') return this.loseOwner(teamId, userId, change, close);
    const [changed] = await this.batchChanges(change, this.db.prepare(planOfOwned('id = ?')).bind(userId), close);
    return changed! > 0;
  }
  async setReviewer(teamId: string, userId: string, reviewer: boolean): Promise<void> {
    await this.db
      .prepare(`UPDATE team_members SET reviewer = ? WHERE team_id = ? AND user_id = ?`)
      .bind(reviewer ? 1 : 0, teamId, userId)
      .run();
  }
  async removeMember(teamId: string, userId: string): Promise<boolean> {
    return this.loseOwner(
      teamId,
      userId,
      this.db.prepare(`DELETE FROM team_members WHERE team_id = ? AND user_id = ? AND ${NOT_LAST_OWNER}`).bind(teamId, userId),
      this.closeInvitations(teamId, userId),
    );
  }
  /**
   * Closes what else invites this person into the team, for the batch that lets them in, changes their role or removes
   * them. An invitation that was sent twice would bring them back, or give them their old role again. Closed ones count
   * as accepted, so that somebody who opens one in the team hears that they are in it.
   * It does so if they are a member now as `member` says, and without it if they are none.
   */
  private closeInvitations(teamId: string, userId: string, member?: string, value?: string): D1PreparedStatement {
    const isMember = `EXISTS (SELECT 1 FROM team_members WHERE team_id = ?1 AND user_id = ?2${member ? ` AND ${member}` : ''})`;
    return this.db
      .prepare(
        `UPDATE team_invitations SET accepted_at = ?3 WHERE team_id = ?1 AND accepted_at IS NULL AND ${member ? '' : 'NOT '}${isMember}
           AND EXISTS (SELECT 1 FROM users u WHERE u.id = ?2 AND CASE WHEN coalesce(team_invitations.email, '') != ''
             THEN lower(u.email) = lower(team_invitations.email)
             ELSE lower(u.github_login) = lower(team_invitations.github_login) END)`,
      )
      .bind(teamId, userId, new Date().toISOString(), ...(value === undefined ? [] : [value]));
  }
  /** Makes a `change` after which this person does not own the team, with the plan from their others. Nobody else's plan changes. */
  private async loseOwner(teamId: string, userId: string, change: D1PreparedStatement, close: D1PreparedStatement): Promise<boolean> {
    const isOwner = `EXISTS (SELECT 1 FROM team_members WHERE team_id = ?1 AND user_id = ?2 AND role = 'owner' AND ${NOT_LAST_OWNER})`;
    const plan = this.db.prepare(planOfOwned(`id = ?2 AND ${isOwner}`, '?1')).bind(teamId, userId);
    const [, changed] = await this.batchChanges(plan, change, close);
    return changed! > 0;
  }
  /** Runs all or none, and returns how many rows each changed. */
  private async batchChanges(...statements: D1PreparedStatement[]): Promise<number[]> {
    const results = (await this.db.batch(statements)) as Array<{ meta?: { changes?: number } }>;
    return results.map(({ meta }) => meta?.changes ?? 0);
  }

  async createInvitation(inv: TeamInvitation): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO team_invitations (id, team_id, email, github_login, role, token, created_at, expires_at, accepted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        inv.id,
        inv.teamId,
        inv.email ?? null,
        inv.githubLogin ?? null,
        inv.role,
        inv.token,
        inv.createdAt,
        inv.expiresAt ?? null,
        inv.acceptedAt ?? null,
      )
      .run();
  }
  async getInvitationByToken(token: string): Promise<TeamInvitation | null> {
    const row = await this.db
      .prepare(`SELECT * FROM team_invitations WHERE token = ?`)
      .bind(token)
      .first<Record<string, unknown>>();
    return row ? invitationFromRow(row) : null;
  }
  async listInvitations(teamId: string): Promise<TeamInvitation[]> {
    const nowIso = new Date().toISOString();
    const { results } = await this.db
      .prepare(
        `SELECT * FROM team_invitations
         WHERE team_id = ? AND accepted_at IS NULL AND expires_at IS NOT NULL AND expires_at > ?`,
      )
      .bind(teamId, nowIso)
      .all<Record<string, unknown>>();
    return results.map(invitationFromRow);
  }
  async revokeInvitation(id: string, teamId: string): Promise<boolean> {
    const res = await this.db
      .prepare(`DELETE FROM team_invitations WHERE id = ? AND team_id = ? AND accepted_at IS NULL`)
      .bind(id, teamId)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }
  async acceptInvitation(
    token: string,
    at: string,
    join?: { userId: string; memberLimit: number | null },
  ): Promise<TeamInvitation | null> {
    const inv = await this.getInvitationByToken(token);
    if (!inv || inv.acceptedAt) return null;
    const open = `token = ? AND accepted_at IS NULL AND expires_at > ?`;
    const accept = this.db
      .prepare(
        `UPDATE team_invitations SET accepted_at = ? WHERE ${open}
           AND (? IS NULL OR EXISTS (
             SELECT 1 FROM team_members m WHERE m.team_id = team_invitations.team_id AND m.user_id = ?))`,
      )
      .bind(at, token, at, join?.userId ?? null, join?.userId ?? null);
    // A batch is one transaction, so the invitation cannot be lost without a membership.
    const changed = await this.batchChanges(
      ...(join
        ? [
            this.db
              .prepare(
                `INSERT INTO team_members (team_id, user_id, role, reviewer, created_at)
                 SELECT i.team_id, ?, i.role, 0, ? FROM team_invitations i
                 WHERE ${open}
                   AND (? IS NULL
                     OR (SELECT COUNT(*) FROM team_members m WHERE m.team_id = i.team_id) < ?
                     OR EXISTS (SELECT 1 FROM team_members m WHERE m.team_id = i.team_id AND m.user_id = ?))
                 ON CONFLICT(team_id, user_id) DO UPDATE SET role = excluded.role
                   WHERE ${roleRank('excluded.role')} > ${roleRank('team_members.role')}`,
              )
              .bind(join.userId, at, token, at, join.memberLimit, join.memberLimit, join.userId),
            accept,
            this.closeInvitations(
              inv.teamId,
              join.userId,
              // One with a higher role is still of use: the first can have been a mistake.
              `${roleRank('role')} >= ${roleRank('team_invitations.role')} AND EXISTS (SELECT 1 FROM team_invitations i WHERE i.token = ?4 AND i.accepted_at IS NOT NULL)`,
              token,
            ),
          ]
        : [accept]),
    );
    return changed[join ? 1 : 0]! > 0 ? { ...inv, acceptedAt: at } : null;
  }

  async createProject(project: TeamProject): Promise<void> {
    await this.db
      .prepare(`INSERT INTO team_projects (id, team_id, name, repo_url, config, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .bind(project.id, project.teamId, project.name, project.repoUrl ?? null, project.config ?? null, project.createdAt)
      .run();
  }
  async getProjectById(id: string): Promise<TeamProject | null> {
    const row = await this.db
      .prepare(`SELECT * FROM team_projects WHERE id = ? AND NOT EXISTS (SELECT 1 FROM teams WHERE teams.id = team_id AND deleted_at IS NOT NULL)`)
      .bind(id)
      .first<Record<string, unknown>>();
    return row ? projectFromRow(row) : null;
  }
  async getProjects(ids: string[]): Promise<TeamProject[]> {
    const { results } = await this.db
      .prepare(`SELECT * FROM team_projects WHERE id ${IN('?1')} AND id NOT IN (${DELETED_PROJECTS})`)
      .bind(JSON.stringify(ids))
      .all<Record<string, unknown>>();
    return results.map(projectFromRow);
  }
  async listProjects(teamId: string): Promise<TeamProject[]> {
    const { results } = await this.db
      .prepare(`SELECT * FROM team_projects WHERE team_id = ? ORDER BY created_at DESC`)
      .bind(teamId)
      .all<Record<string, unknown>>();
    return results.map(projectFromRow);
  }
  async deleteProject(id: string, teamId: string): Promise<boolean> {
    const project = `SELECT id FROM team_projects WHERE id = ?1 AND team_id = ?2`;
    const place = `${DELETED}${id}`;
    const results = (await this.db.batch([
      this.db
        .prepare(`INSERT OR IGNORE INTO teams (id, name, created_at, deleted_at) SELECT ?3, '', ?4, ?4 WHERE EXISTS (${project})`)
        .bind(id, teamId, place, new Date().toISOString()),
      ...this.leavingProjects(project, id, teamId),
      this.db
        .prepare(`UPDATE team_projects SET team_id = ?3, name = '', repo_url = NULL, config = NULL WHERE id = ?1 AND team_id = ?2`)
        .bind(id, teamId, place),
    ])) as Array<{ meta?: { changes?: number } }>;
    return (results.at(-1)?.meta?.changes ?? 0) > 0;
  }

  async listProjectRuns(projectId: string, limit = 50, offset = 0, userId?: string): Promise<Run[]> {
    const safeLimit = clampLimit(limit, 50, 200);
    const safeOffset = clampOffset(offset);
    const { where, binds } = await this.projectRunsFilter(projectId, userId);
    const { results } = await this.db
      .prepare(
        `SELECT ${RUN_SUMMARY_COLUMNS} FROM runs WHERE ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
      )
      .bind(...binds, safeLimit, safeOffset)
      .all<RunRow>();
    return results.map(rowToRun);
  }
  async getProjectBaseline(projectId: string, userId?: string): Promise<Run | null> {
    const { where, binds } = await this.projectRunsFilter(projectId, userId);
    const row = await this.db
      .prepare(
        `SELECT ${RUN_SUMMARY_COLUMNS} FROM runs WHERE ${where} AND baselines_approved = 1 ORDER BY created_at DESC LIMIT 1`,
      )
      .bind(...binds)
      .first<RunRow>();
    return row ? rowToRun(row) : null;
  }
  async listProjectBaselineScreenshots(projectId: string, userId?: string): Promise<ScreenshotRecord[]> {
    const { where, binds } = await this.projectRunsFilter(projectId, userId);
    // Runs of a site from before `pagesOfRun` can have a folder in their url, and name the page inside it.
    const site = projectId.includes('://');
    const { results } = await this.db
      .prepare(
        `SELECT * FROM (
           SELECT s.*, r.url AS run_url, ROW_NUMBER() OVER (
             PARTITION BY r.url, s.route, s.viewport, s.browser
             ORDER BY r.created_at DESC, r.id, s.type = 'current' DESC, s.created_at
           ) AS position, r.created_at AS run_created_at, r.id AS from_run
           FROM (SELECT id, created_at, ${site ? "json_extract(config, '$.url')" : 'NULL'} AS url
                 FROM runs WHERE ${where} AND baselines_approved = 1) r
           JOIN screenshots s ON s.run_id = r.id AND s.type IN ('current', 'baseline') AND s.left_out = 0
         ) WHERE position = 1 ORDER BY run_created_at DESC, from_run, created_at DESC`,
      )
      .bind(...binds)
      .all<Record<string, unknown>>();
    const newest = new Map<string, ScreenshotRecord>();
    for (const row of results) {
      const shot = screenshotFromRow(row);
      if (typeof row.run_url === 'string') shot.route = pagePath({ url: row.run_url }, shot.route);
      const page = shotKey(shot);
      if (!newest.has(page)) newest.set(page, shot);
    }
    return [...newest.values()];
  }
  /** A registered project's runs belong to its team. Any other id is a name private to one user. */
  private async projectRunsFilter(
    projectId: string,
    userId: string | undefined,
  ): Promise<{ where: string; binds: string[] }> {
    if (!userId || (await this.getProjectById(projectId))) return { where: 'project_id = ?', binds: [projectId] };
    return { where: 'user_id = ? AND project_slug = ? AND project_id IS NULL', binds: [userId, projectId] };
  }

  async addApproval(approval: BaselineApproval): Promise<void> {
    const storedProject = approval.projectId ? await this.getProjectById(approval.projectId) : null;
    await this.db
      .prepare(
        `INSERT INTO baseline_approvals (id, run_id, project_id, reviewer_user_id, status, comment, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        approval.id,
        approval.runId,
        storedProject ? approval.projectId! : null,
        approval.reviewerUserId,
        approval.status,
        approval.comment ?? null,
        approval.createdAt,
      )
      .run();
  }
  async listApprovals(runId: string): Promise<BaselineApproval[]> {
    const { results } = await this.db
      .prepare(`SELECT * FROM baseline_approvals WHERE run_id = ? ORDER BY created_at DESC, rowid DESC`)
      .bind(runId)
      .all<Record<string, unknown>>();
    return results.map(approvalFromRow);
  }

  async recordActivity(activity: TeamActivity): Promise<void> {
    await this.insertActivity(activity).run();
  }
  private insertActivity(activity: TeamActivity): D1PreparedStatement {
    return this.db
      .prepare(
        `INSERT INTO team_activity (id, team_id, user_id, action, target, metadata, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        activity.id,
        activity.teamId,
        activity.userId ?? null,
        activity.action,
        activity.target ?? null,
        activity.metadata ?? null,
        activity.createdAt,
      );
  }
  async listActivity(teamId: string, limit = 50): Promise<TeamActivity[]> {
    const safeLimit = clampLimit(limit, 50, 200);
    const { results } = await this.db
      .prepare(`SELECT * FROM team_activity WHERE team_id = ? ORDER BY created_at DESC LIMIT ?`)
      .bind(teamId, safeLimit)
      .all<Record<string, unknown>>();
    return results.map(activityFromRow);
  }

  async addTeamMemberUsage(
    teamId: string,
    userId: string,
    month: string,
    runs: number,
    screenshots: number,
  ): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO team_member_usage (team_id, user_id, month, runs_count, screenshots_count)
         VALUES (?1, ?2, ?3, MAX(0, ?4), MAX(0, ?5))
         ON CONFLICT(team_id, user_id, month) DO UPDATE SET
           runs_count = MAX(0, runs_count + ?4),
           screenshots_count = MAX(0, screenshots_count + ?5)`,
      )
      .bind(teamId, userId, month, runs, screenshots)
      .run();
  }

  async claimTeamUsageWarning(teamId: string, month: string, tier: number): Promise<boolean> {
    const result = await this.db
      .prepare(`UPDATE team_usage SET alert_tier = ?1 WHERE team_id = ?2 AND month = ?3 AND alert_tier < ?1`)
      .bind(tier, teamId, month)
      .run();
    return (result.meta?.changes ?? 0) > 0;
  }

  async releaseTeamUsageWarning(teamId: string, month: string, tier: number): Promise<void> {
    await this.db
      .prepare(`UPDATE team_usage SET alert_tier = ?1 - 1 WHERE team_id = ?2 AND month = ?3 AND alert_tier = ?1`)
      .bind(tier, teamId, month)
      .run();
  }

  async getTeamUsage(teamId: string, month: string): Promise<TeamUsage> {
    const { results: members } = await this.db
      .prepare(
        `SELECT m.user_id,
                CASE WHEN t.plan = 'free' THEN u.runs_count ELSE p.runs_count END AS runs_count,
                CASE WHEN t.plan = 'free' THEN u.screenshots_count ELSE p.screenshots_count END AS screenshots_count
         FROM team_members m
         JOIN teams t ON t.id = m.team_id
         LEFT JOIN usage u ON u.user_id = m.user_id AND u.month = ?1
         LEFT JOIN team_member_usage p ON p.team_id = m.team_id AND p.user_id = m.user_id AND p.month = ?1
         WHERE m.team_id = ?2`,
      )
      .bind(month, teamId)
      .all<Record<string, unknown>>();
    const perMember = members.map((m) => ({
      userId: String(m.user_id),
      runsCount: Number(m.runs_count ?? 0),
      screenshotsCount: Number(m.screenshots_count ?? 0),
    }));
    const row = await this.db
      .prepare(`SELECT * FROM team_usage WHERE team_id = ? AND month = ?`)
      .bind(teamId, month)
      .first<Record<string, unknown>>();
    return {
      month,
      runsCount: Number(row?.runs_count ?? 0),
      screenshotsCount: Number(row?.screenshots_count ?? 0),
      sandboxMinutesUsed: Number(row?.sandbox_minutes_used ?? 0),
      aiCallsUsed: Number(row?.ai_calls_used ?? 0),
      memberCount: members.length,
      perMember,
    };
  }
}

function teamFromRow(row: Record<string, unknown>): Team {
  return {
    id: String(row.id),
    name: String(row.name),
    plan: String(row.plan ?? 'free'),
    stripeCustomerId: row.stripe_customer_id != null ? String(row.stripe_customer_id) : undefined,
    stripeSubscriptionId: row.stripe_subscription_id != null ? String(row.stripe_subscription_id) : undefined,
    stripeLastEventCreated:
      row.stripe_last_event_created != null ? Number(row.stripe_last_event_created) : undefined,
    createdAt: String(row.created_at),
  };
}

function memberFromRow(row: Record<string, unknown>): TeamMember {
  return {
    teamId: String(row.team_id),
    userId: String(row.user_id),
    role: String(row.role) as TeamRole,
    reviewer: row.reviewer === 1 || row.reviewer === true,
    createdAt: String(row.created_at),
  };
}

function invitationFromRow(row: Record<string, unknown>): TeamInvitation {
  return {
    id: String(row.id),
    teamId: String(row.team_id),
    email: row.email != null ? String(row.email) : undefined,
    githubLogin: row.github_login != null ? String(row.github_login) : undefined,
    role: String(row.role) as TeamRole,
    token: String(row.token),
    createdAt: String(row.created_at),
    expiresAt: row.expires_at != null ? String(row.expires_at) : undefined,
    acceptedAt: row.accepted_at != null ? String(row.accepted_at) : undefined,
  };
}

function approvalFromRow(row: Record<string, unknown>): BaselineApproval {
  return {
    id: String(row.id),
    runId: String(row.run_id),
    projectId: row.project_id != null ? String(row.project_id) : undefined,
    reviewerUserId: String(row.reviewer_user_id),
    status: String(row.status) as BaselineApproval['status'],
    comment: row.comment != null ? String(row.comment) : undefined,
    createdAt: String(row.created_at),
  };
}

function activityFromRow(row: Record<string, unknown>): TeamActivity {
  return {
    id: String(row.id),
    teamId: String(row.team_id),
    userId: row.user_id != null ? String(row.user_id) : undefined,
    action: String(row.action),
    target: row.target != null ? String(row.target) : undefined,
    metadata: row.metadata != null ? String(row.metadata) : undefined,
    createdAt: String(row.created_at),
  };
}

function projectFromRow(row: Record<string, unknown>): TeamProject {
  return {
    id: String(row.id),
    teamId: String(row.team_id),
    name: String(row.name),
    repoUrl: row.repo_url != null ? String(row.repo_url) : undefined,
    config: row.config != null ? String(row.config) : undefined,
    createdAt: String(row.created_at),
  };
}

function alertStateFromRow(row: Record<string, unknown>): MonitorAlertState {
  const text = (value: unknown) => (value != null ? String(value) : undefined);
  const json = <T>(value: unknown) => (value != null ? (JSON.parse(String(value)) as T) : undefined);
  return {
    monitorId: String(row.monitor_id),
    lastFingerprint: text(row.last_fingerprint),
    lastAlertAt: text(row.last_alert_at),
    snoozedUntil: text(row.snoozed_until),
    told: json<ToldRecord>(row.told),
    stop: json<MonitorStop>(row.stop),
    news: json<MonitorNews>(row.news),
    tellingUntil: text(row.telling_until),
  };
}

/** The columns of the fields that `state` has. */
function alertColumns(state: MonitorAlertState): Array<[column: string, value: string | null]> {
  const changes: Array<[column: string, value: string | null]> = [];
  if ('lastFingerprint' in state) changes.push(['last_fingerprint', state.lastFingerprint ?? null]);
  if ('lastAlertAt' in state) changes.push(['last_alert_at', state.lastAlertAt ?? null]);
  if ('snoozedUntil' in state) changes.push(['snoozed_until', state.snoozedUntil ?? null]);
  if ('told' in state) changes.push(['told', state.told ? JSON.stringify(state.told) : null]);
  if ('stop' in state) changes.push(['stop', state.stop ? JSON.stringify(state.stop) : null]);
  if ('news' in state) changes.push(['news', state.news ? JSON.stringify(state.news) : null]);
  if ('tellingUntil' in state) changes.push(['telling_until', state.tellingUntil ?? null]);
  return changes;
}

const monitorFromRow = (row: Record<string, unknown>): Monitor => namedMonitor(storedMonitor(row));

/** As it was typed, so with the secrets in its address. */
function storedMonitor(row: Record<string, unknown>): Monitor {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    ...(row.project_id != null ? { projectId: String(row.project_id) } : {}),
    name: String(row.name),
    url: String(row.url),
    routes: JSON.parse(String(row.routes ?? '[]')) as string[],
    viewports: JSON.parse(String(row.viewports ?? '[]')) as number[],
    intervalMinutes: Number(row.interval_minutes ?? 60),
    alertThreshold: Number(row.alert_threshold ?? 0.05),
    alerts: row.alerts != null ? (JSON.parse(String(row.alerts)) as Monitor['alerts']) : undefined,
    enabled: row.enabled === 1 || row.enabled === true,
    lastRunAt: row.last_run_at != null ? String(row.last_run_at) : undefined,
    lastStatus: row.last_status != null ? String(row.last_status) : undefined,
    leasedUntil: row.leased_until != null ? String(row.leased_until) : undefined,
    ...(row.unfinished_checks ? { unfinishedChecks: Number(row.unfinished_checks) } : {}),
    ...(row.changed_at != null ? { changedAt: String(row.changed_at) } : {}),
    ...(row.address_since != null ? { addressSince: String(row.address_since) } : {}),
    createdAt: String(row.created_at),
  };
}

function monitorRunFromRow(row: Record<string, unknown>): MonitorRun {
  return {
    id: String(row.id),
    monitorId: String(row.monitor_id),
    userId: String(row.user_id),
    ...(row.run_id != null ? { runId: String(row.run_id) } : {}),
    status: String(row.status) as MonitorRunStatus,
    regressionsCount: Number(row.regressions_count ?? 0),
    attempts: Number(row.attempts ?? 1),
    screenshots: row.screenshots != null ? (JSON.parse(String(row.screenshots)) as string[]) : undefined,
    error: row.error != null ? String(row.error) : undefined,
    createdAt: String(row.created_at),
    completedAt: row.completed_at != null ? String(row.completed_at) : undefined,
  };
}

function backgroundFailureFromRow(row: Record<string, unknown>): BackgroundFailure {
  return {
    id: String(row.id),
    kind: String(row.kind) as BackgroundFailure['kind'],
    sourceId: String(row.source_id),
    userId: row.user_id != null ? String(row.user_id) : undefined,
    error: String(row.error),
    attempt: Number(row.attempt ?? 1),
    context: row.context != null ? (JSON.parse(String(row.context)) as Record<string, unknown>) : undefined,
    createdAt: String(row.created_at),
  };
}

function userFromRow(row: Record<string, unknown>): User {
  return {
    id: String(row.id),
    githubId: row.github_id != null ? String(row.github_id) : undefined,
    githubLogin: row.github_login != null ? String(row.github_login) : undefined,
    email: row.email != null ? String(row.email) : undefined,
    plan: String(row.plan ?? 'free'),
    createdAt: String(row.created_at),
  };
}

function apiKeyFromRow(row: Record<string, unknown>): ApiKeyRecord {
  return {
    keyHash: String(row.key_hash),
    userId: String(row.user_id),
    name: String(row.name),
    createdAt: String(row.created_at),
    lastUsedAt: row.last_used_at != null ? String(row.last_used_at) : undefined,
  };
}

function maskFromRow(row: Record<string, unknown>): IgnoreMask {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    route: pageName(String(row.route)),
    viewport: Number(row.viewport),
    x: Number(row.x),
    y: Number(row.y),
    width: Number(row.width),
    height: Number(row.height),
    label: row.label != null ? String(row.label) : undefined,
    ...(row.scope != null ? { scope: String(row.scope) } : {}),
    createdAt: String(row.created_at),
  };
}

function decisionFromRow(row: Record<string, unknown>): ScreenshotDecision {
  return {
    id: String(row.id),
    screenshotId: String(row.screenshot_id),
    runId: String(row.run_id),
    userId: String(row.user_id),
    decision: String(row.decision) as ScreenshotDecision['decision'],
    createdAt: String(row.created_at),
  };
}

function attachmentFromRow(row: Record<string, unknown>): RunAttachment {
  return {
    id: String(row.id),
    runId: String(row.run_id),
    kind: String(row.kind) as AttachmentKind,
    name: String(row.name),
    r2Key: String(row.r2_key),
    contentType: row.content_type != null ? String(row.content_type) : undefined,
    sizeBytes: row.size_bytes != null ? Number(row.size_bytes) : undefined,
    createdAt: String(row.created_at),
  };
}

function screenshotFromRow(row: Record<string, unknown>): ScreenshotRecord {
  return {
    id: String(row.id),
    runId: String(row.run_id),
    route: pageName(String(row.route)),
    viewport: Number(row.viewport),
    browser: String(row.browser),
    type: String(row.type) as ScreenshotRecord['type'],
    r2Key: String(row.r2_key),
    sizeBytes: row.size_bytes != null ? Number(row.size_bytes) : undefined,
    ...(row.width != null && row.height != null ? { width: Number(row.width), height: Number(row.height) } : {}),
    createdAt: String(row.created_at),
    ...(row.left_out === 1 ? { leftOut: true } : {}),
    ...(row.accepted_in != null ? { acceptedIn: String(row.accepted_in) } : {}),
  };
}
