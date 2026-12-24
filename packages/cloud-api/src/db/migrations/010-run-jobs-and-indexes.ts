/**
 * v10 migration: what background runs need, and indexes for lookups that scanned.
 *
 * - `runs.project_slug`: `owner/repo` (or another unregistered project id), so a
 *   repository's baseline is found without loading every run of the user.
 * - `runs.started_at` and `runs.job`: when the work started, and what it reserved,
 *   so that a run that never finishes can be failed and refunded.
 *
 * @module db/migrations/010-run-jobs-and-indexes
 */

import type { Migration } from './types.js';

export const migration010RunJobsAndIndexes: Migration = {
  version: '010',
  name: 'run_jobs_and_indexes',
  sql: `
ALTER TABLE runs ADD COLUMN project_slug TEXT;
ALTER TABLE runs ADD COLUMN started_at TEXT;
ALTER TABLE runs ADD COLUMN job TEXT;
UPDATE runs SET project_slug = CASE
    WHEN project_id IS NULL AND json_extract(config, '$.projectId') IS NOT NULL THEN json_extract(config, '$.projectId')
    ELSE json_extract(config, '$.github.owner') || '/' || json_extract(config, '$.github.repo')
  END
  WHERE project_slug IS NULL;
CREATE INDEX IF NOT EXISTS idx_runs_project_slug ON runs(user_id, project_slug, created_at);
CREATE INDEX IF NOT EXISTS idx_runs_status ON runs(status, created_at);
CREATE INDEX IF NOT EXISTS idx_run_attachments_r2_key ON run_attachments(r2_key);
CREATE INDEX IF NOT EXISTS idx_teams_stripe_subscription ON teams(stripe_subscription_id);
CREATE INDEX IF NOT EXISTS idx_teams_stripe_customer ON teams(stripe_customer_id);
CREATE INDEX IF NOT EXISTS idx_baseline_approvals_project ON baseline_approvals(project_id);
CREATE INDEX IF NOT EXISTS idx_baseline_approvals_reviewer ON baseline_approvals(reviewer_user_id);
CREATE INDEX IF NOT EXISTS idx_monitors_project ON monitors(project_id);
CREATE INDEX IF NOT EXISTS idx_screenshot_decisions_user ON screenshot_decisions(user_id);
CREATE INDEX IF NOT EXISTS idx_background_failures_user ON background_failures(user_id);
CREATE INDEX IF NOT EXISTS idx_team_activity_user ON team_activity(user_id);
`,
  down: `
DROP INDEX IF EXISTS idx_team_activity_user;
DROP INDEX IF EXISTS idx_background_failures_user;
DROP INDEX IF EXISTS idx_screenshot_decisions_user;
DROP INDEX IF EXISTS idx_monitors_project;
DROP INDEX IF EXISTS idx_baseline_approvals_reviewer;
DROP INDEX IF EXISTS idx_baseline_approvals_project;
DROP INDEX IF EXISTS idx_teams_stripe_customer;
DROP INDEX IF EXISTS idx_teams_stripe_subscription;
DROP INDEX IF EXISTS idx_run_attachments_r2_key;
DROP INDEX IF EXISTS idx_runs_status;
DROP INDEX IF EXISTS idx_runs_project_slug;
ALTER TABLE runs DROP COLUMN job;
ALTER TABLE runs DROP COLUMN started_at;
ALTER TABLE runs DROP COLUMN project_slug;
`,
};
