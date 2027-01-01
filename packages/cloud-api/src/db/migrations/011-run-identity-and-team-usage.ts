/**
 * v11 migration: what keeps runs, regions and usage apart.
 *
 * - `runs.project_slug`: a run with only a URL is now found by the origin of that URL,
 *   which leaves out a user name, a password and the usual port.
 * - `runs.monitor_id`: the monitor that made a run, so that its runs can go with it.
 * - `runs.idempotency_key`: a repeated submission finds the run of the first one.
 * - `runs.check_due`: a GitHub check still waits for the result of the run.
 * - `masks.scope`: the project or site an ignored region belongs to. Older regions have
 *   none and still apply to every site of their owner. The older code applies all of them everywhere, so the rollback
 *   keeps the project or site of each in `scopes_set_aside`, and the next upgrade puts it back.
 * - `team_usage.alert_tier` and `team_member_usage`: one usage warning per team, and
 *   what each member used of the team's pool.
 * - `monitor_runs.screenshots` and `run_id`: emptied where the run and so its images were
 *   deleted, which until now left a monitor looking for them at every check, and dead links.
 * - `monitor_runs.screenshots`: pictures that were compared with one that was rejected since are
 *   marked `rejected`, which from now on happens when a reviewer rejects it.
 * - `monitor_pages_awaiting_yes`: pages of a monitor that a reviewer said no to.
 * - `monitor_runs.screenshots`: `/` is now exactly the address of the monitor, with its query, and until now the
 *   query was left out. So monitors with a query forget their pictures of `/`, and the next check starts anew.
 *   A file or a page behind the hash has a name of its own, which has no pictures yet.
 * - `screenshots.left_out`: a picture of an approved run that nobody chose, so it is no baseline.
 * - `screenshots.accepted_in`: the run in which somebody accepted the look that the page was compared with.
 *   The rollback keeps such pictures, and rejected ones, under another type, so that the older code does not compare with them.
 *   It sets aside the pictures of failed checks whose approval does not stand, in `pictures_set_aside`: the older code would compare the next
 *   check with the changed picture and pass. So it compares with an earlier check. The next upgrade puts them back. A page that was rejected while others of its check were
 *   approved has no baseline in the older code, so look at such pages after a rollback.
 * - `screenshot_decisions`: a no to a whole run is a no to each of its pages from now on, so every no to a run that was
 *   the last review of its person gets those rows. The rollback keeps them, so that the next upgrade makes no new ones, neither for
 *   pages that the person accepted since, nor for reviews that were about some of the pages only.
 * - `known_pages`: pages that were compared or answered about. They start with those of the approved runs and of the
 *   checks of monitors, and with every page that somebody answered about. A name with a query is left out, because older rows have secrets there, and so is an older run
 *   of a folder of a site. Those pages follow with their next comparison.
 * - `monitor_alert_state.told`: what each channel of a monitor was told. Rows without it count as if every
 *   channel had been told of the last problem.
 * - `monitor_alert_state.stop`: why Frontguard stopped checking a monitor, until it goes on.
 * - `monitor_alert_state.news`: what the channels of a monitor still have to hear, or heard last: the result of the last
 *   check, or the stop. `telling_until`: until then one Worker alone tells them.
 * - `monitors.changed_at` and `address_since`: when the owner last resumed the monitor or changed what is checked, so that a
 *   check is due, and when the address changed. No picture of an earlier address is a baseline.
 * - `monitors.unfinished_checks`: how many checks began since the last one that had a result, so that one whose Worker
 *   ends each time is noticed.
 * - `teams.deleted_at`: a deleted team, or one that stands for a deleted project. Nobody can see it. It has the projects
 *   whose runs and images are still to be deleted. After a rollback it has no members, so nobody can see it either. The
 *   next upgrade knows it by its id.
 * - `users.former_names`: the addresses and logins that a person had before, so that erasing the account finds them too.
 * - `checks_of_erased_runs`: GitHub checks that wait for a run whose account was erased, without anything about the person.
 * - `account_write_locks.sweep_due`: when to look once more for images of an erased account or a deleted team, which a Worker that ended
 *   at the wrong moment can have left.
 * - `installation`: a name for this database, which tells its Stripe subscriptions from those of another one. The rollback
 *   keeps it, because Stripe has the name already.
 * - `repositories`: the name under which the runs of a GitHub repository are kept, also after it was renamed. The rollback
 *   keeps it, so that the next upgrade knows them again.
 *
 * @module db/migrations/011-run-identity-and-team-usage
 */

import { DELETED } from '../teams.js';
import type { Migration } from './types.js';

const REST = `substr(json_extract(config, '$.url'), instr(json_extract(config, '$.url'), '://') + 3)`;
/** What stands before the path, and in it only what follows the last `@`: no user name and no password. */
const AUTHORITY = `substr(${REST}, 1, instr(replace(replace(${REST}, '?', '/'), '#', '/') || '/', '/') - 1)`;
const HOST = `substr(${AUTHORITY}, length(rtrim(${AUTHORITY}, replace(${AUTHORITY}, '@', ''))) + 1)`;

/** A picture that no code before this version may take for a baseline. */
const HIDDEN = 'left_out:';
const hiddenShot = (type: string, where: string): string => `UPDATE monitor_runs SET screenshots = (
    SELECT json_group_array(json(CASE WHEN ${where} THEN json_set(shot.value, '$.type', ${type}) ELSE shot.value END))
    FROM json_each(monitor_runs.screenshots) shot)
  WHERE json_type(screenshots, '$[0]') = 'object' AND EXISTS (SELECT 1 FROM json_each(monitor_runs.screenshots) shot WHERE ${where});`;
const SHOT_TYPE = `json_extract(shot.value, '$.type')`;

/** The ids of the answers to single pages that were made from the review of a run. */
const OF_REVIEW = 'review:';
/** The review `a` has its answers to pages: this migration made them before it was undone, or the review was written since. */
const hasAnswers = (a: string): string =>
  `EXISTS (SELECT 1 FROM screenshot_decisions own WHERE own.run_id = ${a}.run_id AND own.user_id = ${a}.reviewer_user_id
        AND own.decision = 'rejected' AND own.created_at = ${a}.created_at)`;

/** Where the rollback keeps pictures that the older code must not see. They go with their check. */
const SET_ASIDE = `CREATE TABLE IF NOT EXISTS pictures_set_aside (
  check_id TEXT PRIMARY KEY REFERENCES monitor_runs(id) ON DELETE CASCADE,
  screenshots TEXT NOT NULL
);`;

/** The same for what an ignored region belongs to. */
const SCOPES_SET_ASIDE = `CREATE TABLE IF NOT EXISTS scopes_set_aside (
  mask_id TEXT PRIMARY KEY REFERENCES masks(id) ON DELETE CASCADE,
  scope TEXT NOT NULL
);`;

/** The same for the last change of an address. Without it, a picture of the earlier address is a baseline again. The address tells whether the older code changed it too. */
const ADDRESSES_SET_ASIDE = `CREATE TABLE IF NOT EXISTS addresses_set_aside (
  monitor_id TEXT PRIMARY KEY REFERENCES monitors(id) ON DELETE CASCADE,
  since TEXT,
  url TEXT NOT NULL
);`;

/** A route as `shotKey` writes it. */
const routeKey = (route: string): string => `CASE WHEN ${route} LIKE '/%' THEN '' ELSE '/' END || ${route}`;

export const migration011RunIdentityAndTeamUsage: Migration = {
  version: '011',
  name: 'run_identity_and_team_usage',
  sql: `
${SET_ASIDE}
UPDATE monitor_runs SET screenshots = (SELECT screenshots FROM pictures_set_aside WHERE check_id = monitor_runs.id)
  WHERE id IN (SELECT check_id FROM pictures_set_aside);
DROP TABLE pictures_set_aside;
ALTER TABLE runs ADD COLUMN monitor_id TEXT;
ALTER TABLE runs ADD COLUMN idempotency_key TEXT;
ALTER TABLE runs ADD COLUMN check_due TEXT;
ALTER TABLE masks ADD COLUMN scope TEXT;
${SCOPES_SET_ASIDE}
UPDATE masks SET scope = (SELECT scope FROM scopes_set_aside WHERE mask_id = masks.id);
DROP TABLE scopes_set_aside;
ALTER TABLE monitor_alert_state ADD COLUMN told TEXT;
ALTER TABLE monitor_alert_state ADD COLUMN stop TEXT;
ALTER TABLE monitor_alert_state ADD COLUMN news TEXT;
ALTER TABLE monitor_alert_state ADD COLUMN telling_until TEXT;
ALTER TABLE monitors ADD COLUMN changed_at TEXT;
ALTER TABLE monitors ADD COLUMN address_since TEXT;
${ADDRESSES_SET_ASIDE}
UPDATE monitors SET address_since = (SELECT CASE WHEN kept.url = monitors.url THEN kept.since ELSE strftime('%Y-%m-%dT%H:%M:%fZ', 'now') END
  FROM addresses_set_aside kept WHERE kept.monitor_id = monitors.id);
DROP TABLE addresses_set_aside;
ALTER TABLE monitors ADD COLUMN unfinished_checks INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN former_names TEXT;
ALTER TABLE account_write_locks ADD COLUMN sweep_due TEXT;
ALTER TABLE teams ADD COLUMN deleted_at TEXT;
UPDATE teams SET deleted_at = created_at WHERE id LIKE '${DELETED}%';
ALTER TABLE screenshots ADD COLUMN left_out INTEGER NOT NULL DEFAULT 0;
ALTER TABLE screenshots ADD COLUMN accepted_in TEXT;
ALTER TABLE screenshots ADD COLUMN width INTEGER;
ALTER TABLE screenshots ADD COLUMN height INTEGER;
ALTER TABLE team_usage ADD COLUMN alert_tier INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS team_member_usage (
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  runs_count INTEGER NOT NULL DEFAULT 0,
  screenshots_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (team_id, user_id, month)
);
CREATE TABLE IF NOT EXISTS monitor_pages_awaiting_yes (
  monitor_id TEXT NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
  page TEXT NOT NULL,
  run_id TEXT NOT NULL,
  since TEXT NOT NULL,
  PRIMARY KEY (monitor_id, page, run_id)
);
CREATE TABLE IF NOT EXISTS known_pages (
  history TEXT NOT NULL,
  page TEXT NOT NULL,
  project_id TEXT REFERENCES team_projects(id) ON DELETE CASCADE,
  monitor_id TEXT REFERENCES monitors(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (history, page)
);
CREATE TABLE IF NOT EXISTS repositories (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  github_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  PRIMARY KEY (user_id, github_id),
  UNIQUE (user_id, name)
);
CREATE TABLE IF NOT EXISTS installation (
  only_row INTEGER PRIMARY KEY CHECK (only_row = 1),
  id TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS checks_of_erased_runs (
  run_id TEXT PRIMARY KEY,
  run TEXT NOT NULL,
  due TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_checks_of_erased_runs_due ON checks_of_erased_runs(due);
CREATE INDEX IF NOT EXISTS idx_known_pages_project ON known_pages(project_id);
CREATE INDEX IF NOT EXISTS idx_known_pages_monitor ON known_pages(monitor_id);
CREATE INDEX IF NOT EXISTS idx_known_pages_user ON known_pages(user_id);
CREATE INDEX IF NOT EXISTS idx_team_member_usage_user ON team_member_usage(user_id);
CREATE INDEX IF NOT EXISTS idx_monitor_runs_run ON monitor_runs(run_id);
CREATE INDEX IF NOT EXISTS idx_runs_monitor ON runs(monitor_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_runs_idempotency ON runs(user_id, idempotency_key);
CREATE INDEX IF NOT EXISTS idx_runs_check_due ON runs(check_due) WHERE check_due IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_masks_scope ON masks(scope, route, viewport);
CREATE INDEX IF NOT EXISTS idx_teams_deleted ON teams(deleted_at) WHERE deleted_at IS NOT NULL;
UPDATE monitor_runs SET screenshots = CASE json_type(screenshots, '$[0]') WHEN 'object' THEN (
    SELECT json_group_array(json(shot.value)) FROM json_each(monitor_runs.screenshots) shot
    WHERE json_extract(shot.value, '$.route') <> '/') END
  WHERE screenshots IS NOT NULL AND monitor_id IN (SELECT id FROM monitors WHERE url LIKE '%?_%');
UPDATE runs SET monitor_id = (SELECT monitor_id FROM monitor_runs WHERE run_id = runs.id LIMIT 1)
  WHERE monitor_id IS NULL AND id IN (SELECT run_id FROM monitor_runs WHERE run_id IS NOT NULL);
UPDATE monitor_runs SET screenshots = NULL, run_id = NULL
  WHERE run_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM runs WHERE runs.id = monitor_runs.run_id);
UPDATE monitor_runs SET screenshots = (
    SELECT json_group_array(json_set(shot.value, '$.rejected', json('true'))) FROM json_each(monitor_runs.screenshots) shot)
  WHERE json_type(screenshots, '$[0]') = 'object' AND id IN (
    WITH rejected AS MATERIALIZED (
      SELECT base.monitor_id, base.created_at AS since, rejection.created_at AS until
      FROM baseline_approvals rejection
        JOIN runs ON runs.id = rejection.run_id AND runs.baselines_approved = 0
        JOIN monitor_runs base ON base.run_id = rejection.run_id
      WHERE rejection.status = 'rejected' AND NOT ${hasAnswers('rejection')} AND (base.status != 'regression' OR EXISTS (
        SELECT 1 FROM baseline_approvals a WHERE a.run_id = base.run_id AND a.status = 'approved')))
    SELECT m.id FROM rejected JOIN monitor_runs m ON m.monitor_id = rejected.monitor_id AND m.created_at BETWEEN since AND until
    WHERE m.status != 'regression' AND NOT EXISTS (SELECT 1 FROM runs WHERE runs.id = m.run_id AND runs.baselines_approved = 1));
UPDATE runs SET project_slug = lower(
    substr(json_extract(config, '$.url'), 1, instr(json_extract(config, '$.url'), '://') + 2)
    || ${HOST})
  WHERE project_id IS NULL AND project_slug IS NULL AND monitor_id IS NULL
    AND (json_extract(config, '$.url') LIKE 'http://%' OR json_extract(config, '$.url') LIKE 'https://%');
UPDATE runs SET project_slug = substr(project_slug, 1, length(project_slug) - 4) WHERE project_slug LIKE 'https://%:443';
UPDATE runs SET project_slug = substr(project_slug, 1, length(project_slug) - 3) WHERE project_slug LIKE 'http://%:80';
UPDATE screenshots SET left_out = 1, type = substr(type, ${HIDDEN.length + 1}) WHERE type LIKE '${HIDDEN}%';
${hiddenShot(`substr(${SHOT_TYPE}, ${HIDDEN.length + 1})`, `${SHOT_TYPE} LIKE '${HIDDEN}%'`)}
INSERT INTO screenshot_decisions (id, screenshot_id, run_id, user_id, decision, created_at)
  SELECT '${OF_REVIEW}' || a.id || ' ' || s.id, s.id, a.run_id, a.reviewer_user_id, 'rejected', a.created_at
  FROM baseline_approvals a JOIN screenshots s ON s.run_id = a.run_id
  WHERE a.status = 'rejected' AND NOT ${hasAnswers('a')}
    AND NOT EXISTS (SELECT 1 FROM baseline_approvals later WHERE later.run_id = a.run_id AND later.reviewer_user_id = a.reviewer_user_id
      AND (later.created_at > a.created_at OR (later.created_at = a.created_at AND later.rowid > a.rowid)))
    AND NOT EXISTS (SELECT 1 FROM screenshot_decisions d WHERE d.screenshot_id = s.id AND d.user_id = a.reviewer_user_id AND d.created_at >= a.created_at)
    AND (s.type = 'diff' OR (s.type IN ('current', 'baseline') AND NOT EXISTS (SELECT 1 FROM screenshots other
      WHERE other.run_id = s.run_id AND other.route = s.route AND other.viewport = s.viewport AND other.browser = s.browser
        AND (other.type = 'diff' OR (other.type = 'current' AND s.type = 'baseline')))));
INSERT OR IGNORE INTO known_pages (history, page, project_id, user_id)
  SELECT DISTINCT coalesce(r.project_id, r.user_id || ' ' || r.project_slug), s.viewport || ' ' || s.browser || ' ' || ${routeKey('s.route')},
    r.project_id, CASE WHEN r.project_id IS NULL THEN r.user_id END
  FROM runs r JOIN screenshots s ON s.run_id = r.id
  WHERE s.route NOT LIKE '%?%'
    AND (r.project_id IS NOT NULL OR (r.monitor_id IS NULL AND (r.project_slug NOT LIKE '%://%'
      OR rtrim(json_extract(r.config, '$.url'), '/') = r.project_slug)))
    AND ((s.type = 'diff' AND r.monitor_id IS NULL)
      OR (s.left_out = 0 AND (r.baselines_approved = 1 OR EXISTS (SELECT 1 FROM baseline_approvals a WHERE a.run_id = r.id))));
INSERT OR IGNORE INTO known_pages (history, page, monitor_id)
  SELECT DISTINCT m.monitor_id || coalesce(' ' || monitors.address_since, ''), json_extract(shot.value, '$.viewport') || ' ' || json_extract(shot.value, '$.browser') || ' '
    || ${routeKey("json_extract(shot.value, '$.route')")}, m.monitor_id
  FROM monitor_runs m JOIN monitors ON monitors.id = m.monitor_id, json_each(m.screenshots) shot
  WHERE shot.type = 'object' AND json_extract(shot.value, '$.route') NOT LIKE '%?%' AND m.created_at >= coalesce(monitors.address_since, '');
`,
  down: `
UPDATE runs SET project_slug = NULL WHERE project_slug LIKE 'http%://%';
UPDATE screenshots SET type = '${HIDDEN}' || type WHERE left_out = 1;
${hiddenShot(`'${HIDDEN}' || ${SHOT_TYPE}`, `(json_extract(shot.value, '$.leftOut') = 1 OR json_extract(shot.value, '$.rejected') = 1)`)}
${SET_ASIDE}
INSERT INTO pictures_set_aside (check_id, screenshots) SELECT id, screenshots FROM monitor_runs
  WHERE screenshots IS NOT NULL AND (status = 'regression' OR screenshots LIKE '%"type":"${HIDDEN}%')
    AND NOT EXISTS (SELECT 1 FROM runs WHERE runs.id = monitor_runs.run_id AND runs.baselines_approved = 1);
UPDATE monitor_runs SET screenshots = NULL WHERE id IN (SELECT check_id FROM pictures_set_aside);
DROP INDEX IF EXISTS idx_teams_deleted;
DROP INDEX IF EXISTS idx_masks_scope;
DROP INDEX IF EXISTS idx_runs_check_due;
DROP INDEX IF EXISTS idx_runs_idempotency;
DROP INDEX IF EXISTS idx_runs_monitor;
DROP INDEX IF EXISTS idx_monitor_runs_run;
DROP TABLE IF EXISTS monitor_pages_awaiting_yes;
DROP TABLE IF EXISTS known_pages;
DROP TABLE IF EXISTS checks_of_erased_runs;
ALTER TABLE team_usage DROP COLUMN alert_tier;
${SCOPES_SET_ASIDE}
INSERT INTO scopes_set_aside (mask_id, scope) SELECT id, scope FROM masks WHERE scope IS NOT NULL;
ALTER TABLE masks DROP COLUMN scope;
ALTER TABLE users DROP COLUMN former_names;
ALTER TABLE account_write_locks DROP COLUMN sweep_due;
ALTER TABLE teams DROP COLUMN deleted_at;
ALTER TABLE monitors DROP COLUMN unfinished_checks;
${ADDRESSES_SET_ASIDE}
INSERT INTO addresses_set_aside (monitor_id, since, url) SELECT id, address_since, url FROM monitors;
ALTER TABLE monitors DROP COLUMN address_since;
ALTER TABLE monitors DROP COLUMN changed_at;
ALTER TABLE monitor_alert_state DROP COLUMN telling_until;
ALTER TABLE monitor_alert_state DROP COLUMN news;
ALTER TABLE monitor_alert_state DROP COLUMN stop;
ALTER TABLE monitor_alert_state DROP COLUMN told;
ALTER TABLE screenshots DROP COLUMN height;
ALTER TABLE screenshots DROP COLUMN width;
ALTER TABLE screenshots DROP COLUMN accepted_in;
ALTER TABLE screenshots DROP COLUMN left_out;
ALTER TABLE runs DROP COLUMN check_due;
ALTER TABLE runs DROP COLUMN idempotency_key;
ALTER TABLE runs DROP COLUMN monitor_id;
`,
};
