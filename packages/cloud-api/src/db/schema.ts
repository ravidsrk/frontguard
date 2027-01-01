/**
 * D1 schema as an importable string constant (Workers cannot import .sql).
 * Generated from schema.sql — keep in sync.
 *
 * @module db/schema
 */

export const SCHEMA_SQL = `-- Frontguard Cloud API — D1 schema (Task 5.2)
-- SQLite dialect (Cloudflare D1).

-- Users & API keys --------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  github_id TEXT UNIQUE,
  github_login TEXT,
  email TEXT,
  plan TEXT NOT NULL DEFAULT 'free',
  created_at TEXT NOT NULL,
  former_names TEXT              -- JSON array of earlier addresses and logins, in lower case, so that an erasure finds them
);

CREATE TABLE IF NOT EXISTS api_keys (
  key_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_api_keys_user ON api_keys(user_id);

-- Runs & results ----------------------------------------------------------
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  project_id TEXT REFERENCES team_projects(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'queued',
  config TEXT NOT NULL,          -- JSON blob
  results TEXT,                  -- JSON blob
  report_html TEXT,
  routes_count INTEGER DEFAULT 0,
  regressions_count INTEGER DEFAULT 0,
  baselines_approved INTEGER DEFAULT 0,
  error TEXT,
  version INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  completed_at TEXT,
  project_slug TEXT,             -- owner/repo or site origin of a run without a registered project
  started_at TEXT,
  job TEXT,                      -- JSON blob: what the run reserved, never returned
  monitor_id TEXT,               -- the monitor that made it, kept when the monitor is deleted
  idempotency_key TEXT,
  check_due TEXT                 -- its GitHub check waits for the result; when it was last tried
);
CREATE INDEX IF NOT EXISTS idx_runs_user ON runs(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_runs_project ON runs(project_id, created_at);
CREATE INDEX IF NOT EXISTS idx_runs_project_slug ON runs(user_id, project_slug, created_at);
CREATE INDEX IF NOT EXISTS idx_runs_status ON runs(status, created_at);
CREATE INDEX IF NOT EXISTS idx_runs_monitor ON runs(monitor_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_runs_idempotency ON runs(user_id, idempotency_key);
CREATE INDEX IF NOT EXISTS idx_runs_check_due ON runs(check_due) WHERE check_due IS NOT NULL;

-- Screenshots (metadata only — images live in R2) -------------------------
CREATE TABLE IF NOT EXISTS screenshots (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  route TEXT NOT NULL,
  viewport INTEGER NOT NULL,
  browser TEXT NOT NULL,
  type TEXT NOT NULL,            -- baseline, current, diff
  r2_key TEXT NOT NULL,
  size_bytes INTEGER,
  created_at TEXT NOT NULL,
  left_out INTEGER NOT NULL DEFAULT 0, -- 1: the approval of the run leaves this picture out
  accepted_in TEXT,              -- the run in which somebody accepted this look of the page, when it is an earlier one
  width INTEGER,                 -- of the picture, so that a page keeps its room while it loads
  height INTEGER
);
CREATE INDEX IF NOT EXISTS idx_screenshots_run ON screenshots(run_id);

-- Usage tracking ----------------------------------------------------------
CREATE TABLE IF NOT EXISTS usage (
  user_id TEXT NOT NULL REFERENCES users(id),
  month TEXT NOT NULL,           -- YYYY-MM
  runs_count INTEGER DEFAULT 0,
  screenshots_count INTEGER DEFAULT 0,
  sandbox_minutes_used INTEGER NOT NULL DEFAULT 0,
  ai_calls_used INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, month)
);

-- Teams (workspaces, Task 8.1) -------------------------------------------
CREATE TABLE IF NOT EXISTS teams (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  plan TEXT NOT NULL DEFAULT 'free',
  stripe_customer_id TEXT,
  stripe_subscription_id TEXT,
  stripe_last_event_created INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  deleted_at TEXT                -- nobody can see it: it only has projects whose runs are still to be deleted
);
CREATE INDEX IF NOT EXISTS idx_teams_deleted ON teams(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_teams_stripe_subscription ON teams(stripe_subscription_id);
CREATE INDEX IF NOT EXISTS idx_teams_stripe_customer ON teams(stripe_customer_id);

CREATE TABLE IF NOT EXISTS team_members (
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL DEFAULT 'member',  -- owner, admin, member, viewer
  reviewer INTEGER NOT NULL DEFAULT 0,  -- designated baseline reviewer flag
  created_at TEXT NOT NULL,
  PRIMARY KEY (team_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_team_members_user ON team_members(user_id);

CREATE TABLE IF NOT EXISTS team_invitations (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  email TEXT,                            -- nullable: one of email/github_login required
  github_login TEXT,                     -- invite by GitHub handle
  role TEXT NOT NULL DEFAULT 'member',
  token TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  accepted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_team_invitations_team ON team_invitations(team_id);

CREATE TABLE IF NOT EXISTS team_projects (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  repo_url TEXT,
  config TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_team_projects_team ON team_projects(team_id);

-- Team-scoped usage pool (DM-3) -------------------------------------------
CREATE TABLE IF NOT EXISTS team_usage (
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  runs_count INTEGER DEFAULT 0,
  screenshots_count INTEGER DEFAULT 0,
  sandbox_minutes_used INTEGER NOT NULL DEFAULT 0,
  diffs_used INTEGER NOT NULL DEFAULT 0,
  ai_calls_used INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  alert_tier INTEGER NOT NULL DEFAULT 0, -- highest usage warning already sent: 0, 80, 95
  PRIMARY KEY (team_id, month)
);

-- What each member used of the pool.
CREATE TABLE IF NOT EXISTS team_member_usage (
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  runs_count INTEGER NOT NULL DEFAULT 0,
  screenshots_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (team_id, user_id, month)
);
CREATE INDEX IF NOT EXISTS idx_team_member_usage_user ON team_member_usage(user_id);

-- Baseline approvals (review workflow, Task 8.1) --------------------------
CREATE TABLE IF NOT EXISTS baseline_approvals (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  project_id TEXT REFERENCES team_projects(id) ON DELETE CASCADE,
  reviewer_user_id TEXT NOT NULL REFERENCES users(id),
  status TEXT NOT NULL,                  -- approved, rejected
  comment TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_baseline_approvals_run ON baseline_approvals(run_id, created_at);
CREATE INDEX IF NOT EXISTS idx_baseline_approvals_project ON baseline_approvals(project_id);
CREATE INDEX IF NOT EXISTS idx_baseline_approvals_reviewer ON baseline_approvals(reviewer_user_id);

-- Team activity feed (Task 8.1) -------------------------------------------
CREATE TABLE IF NOT EXISTS team_activity (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id TEXT,
  action TEXT NOT NULL,                  -- team.created, member.invited, etc.
  target TEXT,
  metadata TEXT,                         -- JSON blob
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_team_activity_team ON team_activity(team_id, created_at);
CREATE INDEX IF NOT EXISTS idx_team_activity_user ON team_activity(user_id);

-- Monitors (scheduled production checks, Task 6.1) ------------------------
CREATE TABLE IF NOT EXISTS monitors (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  project_id TEXT REFERENCES team_projects(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  routes TEXT NOT NULL,          -- JSON array
  viewports TEXT NOT NULL,       -- JSON array
  interval_minutes INTEGER NOT NULL DEFAULT 60,
  alert_threshold REAL NOT NULL DEFAULT 0.05,
  alerts TEXT,                   -- JSON: { slack?, email?[] }
  enabled INTEGER NOT NULL DEFAULT 1,
  last_run_at TEXT,
  last_status TEXT,
  leased_until TEXT,
  changed_at TEXT,               -- last resume or change of what is checked: a check is due
  address_since TEXT,            -- last change of the address: no older picture is a baseline
  unfinished_checks INTEGER NOT NULL DEFAULT 0, -- checks that began since the last one with a result
  version INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_monitors_user ON monitors(user_id);
CREATE INDEX IF NOT EXISTS idx_monitors_project ON monitors(project_id);
CREATE INDEX IF NOT EXISTS idx_monitors_due ON monitors(enabled, last_run_at);
CREATE INDEX IF NOT EXISTS idx_monitors_lease ON monitors(leased_until);

-- Per-monitor run history (Task 6.1) --------------------------------------
CREATE TABLE IF NOT EXISTS monitor_runs (
  id TEXT PRIMARY KEY,
  monitor_id TEXT NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id),
  run_id TEXT,
  status TEXT NOT NULL,           -- passed, regression, error
  regressions_count INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 1,
  screenshots TEXT,               -- JSON: array of R2 keys
  error TEXT,
  created_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_monitor_runs_monitor ON monitor_runs(monitor_id, created_at);
CREATE INDEX IF NOT EXISTS idx_monitor_runs_user ON monitor_runs(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_monitor_runs_run ON monitor_runs(run_id);

-- Alert state per monitor (dedup + snooze, Task 6.2) ----------------------
CREATE TABLE IF NOT EXISTS monitor_alert_state (
  monitor_id TEXT PRIMARY KEY REFERENCES monitors(id) ON DELETE CASCADE,
  last_fingerprint TEXT,         -- hash of the last alerted regression set
  last_alert_at TEXT,
  snoozed_until TEXT,            -- ISO timestamp until which alerts are suppressed
  told TEXT,                     -- JSON: what each channel was told, and the open PagerDuty incidents
  stop TEXT,                     -- JSON: why Frontguard stopped checking the monitor
  news TEXT,                     -- JSON: what its channels are to know now, and when the next try is
  telling_until TEXT             -- ISO timestamp until which one Worker alone tells them
);

-- Pages of a monitor that somebody said no to. A check in which they still differ needs a yes.
CREATE TABLE IF NOT EXISTS monitor_pages_awaiting_yes (
  monitor_id TEXT NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
  page TEXT NOT NULL,            -- viewport and route
  run_id TEXT NOT NULL,          -- the run of the no. Once the monitor has left it, a yes to it ends only this no
  since TEXT NOT NULL,           -- time of the last no
  PRIMARY KEY (monitor_id, page, run_id)
);

-- Pages that were compared, saved or answered about before. Without a usable baseline they need a yes: they are not new.
CREATE TABLE IF NOT EXISTS known_pages (
  history TEXT NOT NULL,         -- project id, monitor id, or user id and site
  page TEXT NOT NULL,            -- viewport, browser and route
  project_id TEXT REFERENCES team_projects(id) ON DELETE CASCADE,
  monitor_id TEXT REFERENCES monitors(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (history, page)
);
CREATE INDEX IF NOT EXISTS idx_known_pages_project ON known_pages(project_id);
CREATE INDEX IF NOT EXISTS idx_known_pages_monitor ON known_pages(monitor_id);
CREATE INDEX IF NOT EXISTS idx_known_pages_user ON known_pages(user_id);

-- The name under which the runs of a GitHub repository are kept. It stays when the repository is renamed or moved.
CREATE TABLE IF NOT EXISTS repositories (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  github_id INTEGER NOT NULL,
  name TEXT NOT NULL,            -- owner/repo at its first run, with its id when an earlier repository had that name
  PRIMARY KEY (user_id, github_id),
  UNIQUE (user_id, name)
);

-- A name for this database, made when it is first needed. Stripe metadata carries it.
-- Delete the row in a copy that serves as another installation.
CREATE TABLE IF NOT EXISTS installation (
  only_row INTEGER PRIMARY KEY CHECK (only_row = 1),
  id TEXT NOT NULL
);

-- Ignore-region masks (Task 15.5) ----------------------------------------
-- A saved rectangle (in image coordinates relative to a route+viewport)
-- that diff comparisons should ignore. Without a scope it applies to all sites of its owner.
CREATE TABLE IF NOT EXISTS masks (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  route TEXT NOT NULL,
  viewport INTEGER NOT NULL,
  x INTEGER NOT NULL,
  y INTEGER NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  label TEXT,
  created_at TEXT NOT NULL,
  scope TEXT                     -- project id, owner/repo or site origin
);
CREATE INDEX IF NOT EXISTS idx_masks_user ON masks(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_masks_match ON masks(user_id, route, viewport);
CREATE INDEX IF NOT EXISTS idx_masks_scope ON masks(scope, route, viewport);

-- Per-diff baseline decisions (Task 15.4) ---------------------------------
-- Bulk-approve / reject decisions made in the diff viewer. One row per
-- (screenshot, decision); the screenshot row already knows route/viewport.
CREATE TABLE IF NOT EXISTS screenshot_decisions (
  id TEXT PRIMARY KEY,
  screenshot_id TEXT NOT NULL REFERENCES screenshots(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id),
  decision TEXT NOT NULL,        -- accepted, rejected
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_screenshot_decisions_run ON screenshot_decisions(run_id);
CREATE INDEX IF NOT EXISTS idx_screenshot_decisions_shot ON screenshot_decisions(screenshot_id);
CREATE INDEX IF NOT EXISTS idx_screenshot_decisions_user ON screenshot_decisions(user_id);

-- Run attachments (Task 15.6) ---------------------------------------------
-- Trace bundles, DOM snapshots, console logs, and other artifacts produced
-- during a run. Bytes live in R2; this table is the metadata index.
CREATE TABLE IF NOT EXISTS run_attachments (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,            -- trace, dom-snapshot, console-log, video, other
  name TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  content_type TEXT,
  size_bytes INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_run_attachments_run ON run_attachments(run_id, created_at);
CREATE INDEX IF NOT EXISTS idx_run_attachments_r2_key ON run_attachments(r2_key);

-- Spend-cap alert state (Task 15.7) ---------------------------------------
-- Tracks the highest usage-warning tier already emailed per (user, month)
-- so we don't re-spam the user every cron tick. Tiers: 0=none, 80, 95.
CREATE TABLE IF NOT EXISTS usage_alert_state (
  user_id TEXT NOT NULL REFERENCES users(id),
  month TEXT NOT NULL,
  last_tier INTEGER NOT NULL DEFAULT 0,
  last_alert_at TEXT,
  PRIMARY KEY (user_id, month)
);

-- Background failures dead-letter table (OPS-3) ---------------------------
CREATE TABLE IF NOT EXISTS background_failures (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'run',
  source_id TEXT NOT NULL DEFAULT '',
  run_id TEXT,
  stage TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL DEFAULT '',
  user_id TEXT,
  error TEXT NOT NULL DEFAULT '',
  attempt INTEGER NOT NULL DEFAULT 1,
  context TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_background_failures_source ON background_failures(kind, source_id);
CREATE INDEX IF NOT EXISTS idx_background_failures_created ON background_failures(created_at);
CREATE INDEX IF NOT EXISTS idx_background_failures_user ON background_failures(user_id);

-- Account erasure write lock ----------------------------------------------
-- Set before blob deletion so a run still in flight does not put new PNGs.
CREATE TABLE IF NOT EXISTS account_write_locks (
  user_id TEXT PRIMARY KEY,
  closed_at TEXT NOT NULL,
  sweep_due TEXT                 -- when to delete the images of an erased account again
);

-- Finished runs parked while an erasure lock is held. Applied if writes reopen.
CREATE TABLE IF NOT EXISTS pending_run_updates (
  run_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pending_run_updates_user ON pending_run_updates(user_id);

-- Checks that GitHub still waits for although the account of their run was erased. Deleted once they are told, and after a day.
CREATE TABLE IF NOT EXISTS checks_of_erased_runs (
  run_id TEXT PRIMARY KEY,
  run TEXT NOT NULL,             -- JSON blob: the repository, commit and check, and what the check says
  due TEXT NOT NULL,             -- when to tell it, or when it was last tried
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_checks_of_erased_runs_due ON checks_of_erased_runs(due);

-- Stripe webhook idempotency ledger ---------------------------------------
CREATE TABLE IF NOT EXISTS stripe_webhook_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  created INTEGER NOT NULL DEFAULT 0,
  team_id TEXT,
  processed_at TEXT NOT NULL
);
`;
