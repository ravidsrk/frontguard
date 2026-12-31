import { describe as describeBase, it, expect } from 'vitest';
import { acceptDifferences, rejectDifference, rejectRun } from '../src/approve-run.js';
import { migrate, rollbackLatest, runMigrations, splitStatements, type Migration } from '../src/db/migrate.js';
import { MIGRATIONS } from '../src/db/migrations/index.js';
import { readFileSync } from 'node:fs';
import { SCHEMA_SQL } from '../src/db/schema.js';
import { readAnswers } from '../src/page-answers.js';
import { makeMonitor, makeRun, setupApp } from './helpers/d1-app.js';
import { createNodeSqliteD1, nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';
// node:sqlite is absent on Node 20 (CI matrix); skip this shim-backed suite there.
const describe = nodeSqliteAvailable ? describeBase : describeBase.skip;

/** Test-scoped migration — injected at runtime, not shipped in prod registry. */
const TEST_V2_MIGRATION: Migration = {
  version: '099',
  name: 'acceptance_test_col',
  sql: 'ALTER TABLE users ADD COLUMN dm1_test_col TEXT;',
};

/** Baseline tables from schema.sql (excludes the migration ledger). */
const BASELINE_TABLES = [
  'users',
  'api_keys',
  'runs',
  'screenshots',
  'usage',
  'teams',
  'team_members',
  'team_invitations',
  'team_projects',
  'baseline_approvals',
  'team_activity',
  'monitors',
  'monitor_runs',
  'monitor_alert_state',
  'monitor_pages_awaiting_yes',
  'masks',
  'screenshot_decisions',
  'run_attachments',
  'usage_alert_state',
  'team_usage',
  'team_member_usage',
  'account_write_locks',
  'pending_run_updates',
  'installation',
  'stripe_webhook_events',
] as const;

const ALL_VERSIONS = ['001', '002', '003', '004', '005', '006', '007', '008', '009', '010', '011'] as const;

function listTables(raw: ReturnType<typeof createNodeSqliteD1>['raw']): Set<string> {
  const rows = raw
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as Array<{ name: string }>;
  return new Set(rows.map((row) => row.name));
}

function assertBaselineTables(raw: ReturnType<typeof createNodeSqliteD1>['raw']): void {
  const tables = listTables(raw);
  for (const table of BASELINE_TABLES) {
    expect(tables.has(table), `missing baseline table: ${table}`).toBe(true);
  }
}

function assertLedger(
  raw: ReturnType<typeof createNodeSqliteD1>['raw'],
  versions: readonly string[],
): void {
  const ledger = raw.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as Array<{
    version: string;
  }>;
  expect(ledger.map((row) => row.version)).toEqual([...versions]);
}

function applySqlDirect(raw: ReturnType<typeof createNodeSqliteD1>['raw'], sql: string): void {
  for (const stmt of splitStatements(sql)) {
    raw.exec(stmt);
  }
}

describe('migrate (DM-1)', () => {
  it('creates the full baseline on a fresh database and records all migrations', async () => {
    const { db, raw } = createNodeSqliteD1();

    const executed = await migrate(db);
    expect(executed).toBeGreaterThan(0);
    assertBaselineTables(raw);
    assertLedger(raw, ALL_VERSIONS);

    expect(await migrate(db)).toBe(0);
  });

  it('recognizes a legacy database with the full v1 schema and applies pending migrations', async () => {
    const { db, raw } = createNodeSqliteD1();
    applySqlDirect(raw, SCHEMA_SQL);

    const executed = await migrate(db);
    expect(executed).toBeGreaterThan(0);
    assertBaselineTables(raw);
    assertLedger(raw, ALL_VERSIONS);

    expect(await migrate(db)).toBe(0);
  });

  it('applies an injectable v2 migration through the same runner path', async () => {
    const { db, raw } = createNodeSqliteD1();

    await migrate(db, { migrations: [...MIGRATIONS, TEST_V2_MIGRATION] });
    assertBaselineTables(raw);
    assertLedger(raw, [...ALL_VERSIONS, '099']);

    const columns = raw.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
    expect(columns.some((col) => col.name === 'dm1_test_col')).toBe(true);

    expect(await migrate(db, { migrations: [...MIGRATIONS, TEST_V2_MIGRATION] })).toBe(0);
  });

  it('applies pending v2 on a legacy full-v1 database via injectable registry', async () => {
    const { db, raw } = createNodeSqliteD1();
    applySqlDirect(raw, SCHEMA_SQL);

    await migrate(db, { migrations: [...MIGRATIONS, TEST_V2_MIGRATION] });
    assertBaselineTables(raw);
    assertLedger(raw, [...ALL_VERSIONS, '099']);

    const columns = raw.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
    expect(columns.some((col) => col.name === 'dm1_test_col')).toBe(true);
  });

  it('rolls back a failed batch without changing schema or ledger', async () => {
    const { db, raw } = createNodeSqliteD1();
    await migrate(db);

    const ledgerBefore = raw.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as Array<{
      version: string;
    }>;
    const columnsBefore = raw.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;

    const failingMigration: Migration = {
      version: '099',
      name: 'rollback_probe',
      sql: `
        ALTER TABLE users ADD COLUMN rollback_probe TEXT;
        NOT VALID SQL SYNTAX;
      `,
    };

    await expect(runMigrations(db, { migrations: [failingMigration] })).rejects.toThrow();

    const ledgerAfter = raw.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as Array<{
      version: string;
    }>;
    expect(ledgerAfter).toEqual(ledgerBefore);
    expect(ledgerAfter.some((row) => row.version === '099')).toBe(false);

    const columnsAfter = raw.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
    expect(columnsAfter).toEqual(columnsBefore);
    expect(columnsAfter.some((col) => col.name === 'rollback_probe')).toBe(false);
  });

  it('exposes a production registry with baseline and DM-2/DM-3 migration', () => {
    expect(MIGRATIONS).toHaveLength(11);
    expect(MIGRATIONS[0]?.version).toBe('001');
    expect(MIGRATIONS[0]?.name).toBe('baseline');
    expect(MIGRATIONS[0]?.sql).toContain('CREATE TABLE IF NOT EXISTS users');
    expect(MIGRATIONS[1]?.version).toBe('002');
    expect(MIGRATIONS[1]?.name).toBe('cascade_team_usage');
    expect(MIGRATIONS[1]?.sql).toContain('team_usage');
    expect(MIGRATIONS[1]?.sql).toContain('PRAGMA defer_foreign_keys = ON');
    expect(MIGRATIONS[1]?.sql).not.toContain('PRAGMA foreign_keys = OFF');
    expect(MIGRATIONS[2]?.version).toBe('003');
    expect(MIGRATIONS[2]?.name).toBe('optimistic_concurrency_invitation_expiry');
    expect(MIGRATIONS[2]?.sql).toContain('version');
    expect(MIGRATIONS[2]?.sql).toContain('expires_at');
    expect(MIGRATIONS[3]?.version).toBe('004');
    expect(MIGRATIONS[3]?.name).toBe('monitor_lease');
    expect(MIGRATIONS[3]?.sql).toContain('leased_until');
    expect(MIGRATIONS[4]?.version).toBe('005');
    expect(MIGRATIONS[4]?.name).toBe('background_failures');
    expect(MIGRATIONS[4]?.sql).toContain('background_failures');
    expect(MIGRATIONS[5]?.version).toBe('006');
    expect(MIGRATIONS[5]?.name).toBe('monitor_project_id');
    expect(MIGRATIONS[5]?.sql).toContain('project_id');
    expect(MIGRATIONS[6]?.version).toBe('007');
    expect(MIGRATIONS[6]?.name).toBe('account_write_locks');
    expect(MIGRATIONS[6]?.sql).toContain('account_write_locks');
    expect(MIGRATIONS[7]?.version).toBe('008');
    expect(MIGRATIONS[7]?.name).toBe('pending_run_updates');
    expect(MIGRATIONS[7]?.sql).toContain('pending_run_updates');
    expect(MIGRATIONS[8]?.version).toBe('009');
    expect(MIGRATIONS[8]?.name).toBe('metering_billing_monitor_run_id');
    expect(MIGRATIONS[8]?.sql).toContain('stripe_webhook_events');
  });

  it('applies v2 on a fresh database and records both versions', async () => {
    const { db, raw } = createNodeSqliteD1();
    const executed = await migrate(db);
    expect(executed).toBeGreaterThan(0);
    assertBaselineTables(raw);
    assertLedger(raw, ALL_VERSIONS);
    const tables = listTables(raw);
    expect(tables.has('team_usage')).toBe(true);
    expect(tables.has('background_failures')).toBe(true);
    expect(tables.has('stripe_webhook_events')).toBe(true);
    expect(await migrate(db)).toBe(0);
  });

  it('runs migration 002 safely on a non-empty database with foreign_keys = ON', async () => {
    const { db, raw } = createNodeSqliteD1();
    // Apply only 001 baseline first, populate parent & child rows referencing runs/projects,
    // then run all remaining migrations with PRAGMA foreign_keys = ON.
    await runMigrations(db, { migrations: [MIGRATIONS[0]!] });
    raw.exec(`
      INSERT INTO users (id, plan, created_at) VALUES ('u1', 'free', '2026-01-01T00:00:00Z');
      INSERT INTO teams (id, name, plan, created_at) VALUES ('t1', 'Acme', 'free', '2026-01-01T00:00:00Z');
      INSERT INTO team_projects (id, team_id, name, created_at) VALUES ('p1', 't1', 'Web', '2026-01-01T00:00:00Z');
      INSERT INTO runs (id, user_id, project_id, status, config, created_at)
        VALUES ('r1', 'u1', 'p1', 'completed', '{"url":"https://example.com"}', '2026-01-01T00:00:00Z');
      INSERT INTO screenshots (id, run_id, route, viewport, browser, type, r2_key, created_at)
        VALUES ('s1', 'r1', '/', 1440, 'chromium', 'current', 'u1/r1/s1.png', '2026-01-01T00:00:00Z');
      INSERT INTO baseline_approvals (id, run_id, project_id, reviewer_user_id, status, created_at)
        VALUES ('a1', 'r1', 'p1', 'u1', 'approved', '2026-01-01T00:00:00Z');
    `);

    const applied = await migrate(db);
    expect(applied).toBeGreaterThan(0);
    assertLedger(raw, ALL_VERSIONS);
    // Verify existing data survived the table rebuild intact.
    const runs = raw.prepare('SELECT id FROM runs').all() as Array<{ id: string }>;
    const shots = raw.prepare('SELECT id FROM screenshots').all() as Array<{ id: string }>;
    const approvals = raw.prepare('SELECT id FROM baseline_approvals').all() as Array<{ id: string }>;
    expect(runs).toEqual([{ id: 'r1' }]);
    expect(shots).toEqual([{ id: 's1' }]);
    expect(approvals).toEqual([{ id: 'a1' }]);
  });

  it('undoes 010 and applies it again, keeping the runs', async () => {
    const { db, raw } = createNodeSqliteD1();
    const upTo010 = { migrations: MIGRATIONS.slice(0, 10) };
    await runMigrations(db, { migrations: MIGRATIONS.slice(0, 9) });
    raw.exec(`
      INSERT INTO users (id, plan, created_at) VALUES ('u1', 'free', '2026-01-01T00:00:00Z');
      INSERT INTO teams (id, name, plan, created_at) VALUES ('t1', 'Acme', 'free', '2026-01-01T00:00:00Z');
      INSERT INTO team_projects (id, team_id, name, created_at) VALUES ('p1', 't1', 'Web', '2026-01-01T00:00:00Z');
      INSERT INTO runs (id, user_id, project_id, status, config, created_at) VALUES
        ('plain', 'u1', NULL, 'completed', '{"url":"https://example.com"}', '2026-01-01T00:00:00Z'),
        ('ci', 'u1', NULL, 'completed', '{"projectId":"acme/site","github":{"owner":"acme","repo":"site"}}', '2026-01-01T00:00:00Z'),
        ('linked', 'u1', NULL, 'completed', '{"github":{"owner":"acme","repo":"app"}}', '2026-01-01T00:00:00Z'),
        ('registered', 'u1', 'p1', 'completed', '{"projectId":"p1"}', '2026-01-01T00:00:00Z');
    `);
    const slugs = () =>
      Object.fromEntries(
        (raw.prepare('SELECT id, project_slug FROM runs').all() as Array<{ id: string; project_slug: string | null }>).map(
          (row) => [row.id, row.project_slug],
        ),
      );
    const expected = { plain: null, ci: 'acme/site', linked: 'acme/app', registered: null };

    await migrate(db, upTo010);
    expect(slugs()).toEqual(expected);
    const upSchema = describeSchema(raw);

    expect(await rollbackLatest(db, upTo010)).toBe('010');
    assertLedger(raw, ALL_VERSIONS.slice(0, 9));
    const columns = raw.prepare('PRAGMA table_info(runs)').all() as Array<{ name: string }>;
    expect(columns.map((c) => c.name)).not.toEqual(expect.arrayContaining(['job']));
    expect(raw.prepare('SELECT COUNT(*) AS n FROM runs').get()).toEqual({ n: 4 });

    await migrate(db, upTo010);
    assertLedger(raw, ALL_VERSIONS.slice(0, 10));
    expect(slugs()).toEqual(expected);
    expect(describeSchema(raw)).toEqual(upSchema);
  });

  it('011 marks the pictures that were compared with a rejected one', async () => {
    const { db, raw } = createNodeSqliteD1();
    await migrate(db, { migrations: MIGRATIONS.filter((m) => m.version < '011') });
    const picture = `'[{"r2Key":"k","route":"/","viewport":1440,"browser":"chromium","type":"baseline"}]'`;
    raw.exec(`
      INSERT INTO users (id, plan, created_at) VALUES ('u1', 'pro', '2026-01-01');
      INSERT INTO monitors (id, user_id, name, url, routes, viewports, interval_minutes, created_at)
        VALUES ('m1', 'u1', 'M', 'https://example.com', '["/"]', '[1440]', 60, '2026-01-01');
      INSERT INTO runs (id, user_id, status, config, baselines_approved, created_at) VALUES
        ('bad', 'u1', 'completed', '{}', 0, '2026-01-02'), ('unseen', 'u1', 'completed', '{}', 0, '2026-01-04'),
        ('fine', 'u1', 'completed', '{}', 1, '2026-01-04');
      INSERT INTO monitor_runs (id, monitor_id, user_id, run_id, status, screenshots, created_at) VALUES
        ('before', 'm1', 'u1', NULL, 'passed', ${picture}, '2026-01-01'),
        ('bad', 'm1', 'u1', 'bad', 'regression', ${picture}, '2026-01-02'),
        ('used', 'm1', 'u1', NULL, 'passed', ${picture}, '2026-01-04'),
        ('approved', 'm1', 'u1', 'fine', 'passed', ${picture}, '2026-01-04'),
        ('unseen', 'm1', 'u1', 'unseen', 'regression', ${picture}, '2026-01-04'),
        ('after', 'm1', 'u1', NULL, 'passed', ${picture}, '2026-01-06');
      INSERT INTO baseline_approvals (id, run_id, reviewer_user_id, status, created_at) VALUES
        ('a', 'bad', 'u1', 'approved', '2026-01-03'), ('b', 'bad', 'u1', 'rejected', '2026-01-05');
    `);
    await migrate(db);
    const rows = raw.prepare('SELECT id, screenshots FROM monitor_runs').all() as Array<{ id: string; screenshots: string }>;
    const [{ rejected, ...rest }] = JSON.parse(rows.find((r) => r.id === 'used')!.screenshots);
    expect(rejected).toBe(true);
    expect([rest]).toEqual(JSON.parse(picture.slice(1, -1)));
    expect(rows.filter((r) => r.screenshots.includes('rejected')).map((r) => r.id)).toEqual(['used']);
  });

  it('applies 011 to older rows, undoes it and applies it again', async () => {
    const { db, raw } = createNodeSqliteD1();
    await runMigrations(db, { migrations: MIGRATIONS.slice(0, 10) });
    // What a database made before 011 looks like: the baseline has the columns, older rows do not use them.
    raw.exec(`
      INSERT INTO users (id, plan, created_at) VALUES ('u1', 'free', '2026-01-01T00:00:00Z');
      INSERT INTO monitors (id, user_id, name, url, routes, viewports, created_at)
        VALUES ('m1', 'u1', 'Home', 'https://example.com', '["/"]', '[1440]', '2026-01-01T00:00:00Z');
      INSERT INTO monitors (id, user_id, name, url, routes, viewports, created_at) VALUES
        ('hash', 'u1', 'x', 'https://a.com/#/x', '["/","/b","/#/x"]', '[1440]', '2026-01-01T00:00:00Z'),
        ('hash2', 'u1', 'x', 'https://a.com/app/#!/x', '["/"]', '[1440]', '2026-01-01T00:00:00Z'),
        ('hash3', 'u1', 'x', 'https://a.com/#/', '["/"]', '[1440]', '2026-01-01T00:00:00Z'),
        ('place', 'u1', 'x', 'https://a.com/#top', '["/"]', '[1440]', '2026-01-01T00:00:00Z'),
        ('query', 'u1', 'x', 'https://a.com/b?c=1&d=e\\f#top', '["/","/?c=1","/g"]', '[1440]', '2026-01-01T00:00:00Z'),
        ('query2', 'u1', 'x', 'https://a.com/b?c=1#/x?y=2', '["/"]', '[1440]', '2026-01-01T00:00:00Z'),
        ('query3', 'u1', 'x', 'https://a.com/b?', '["/"]', '[1440]', '2026-01-01T00:00:00Z'),
        ('query4', 'u1', 'x', 'https://a.com/#top?c=1', '["/"]', '[1440]', '2026-01-01T00:00:00Z'),
        ('query6', 'u1', 'x', 'https://a.com/?q=${'a'.repeat(300)}', '["/"]', '[1440]', '2026-01-01T00:00:00Z'),
        ('query5', 'u1', 'x', 'https://a.com/b?c=1', '["/g"]', '[1440]', '2026-01-01T00:00:00Z');
      INSERT INTO runs (id, user_id, status, config, project_slug, created_at) VALUES
        ('secret', 'u1', 'completed', '{"url":"https://ann:p@ss@example.com:443/@a"}', NULL, '2026-01-01T00:00:00Z'),
        ('secret2', 'u1', 'completed', '{"url":"http://ann@example.com:81?to=me@x.com"}', NULL, '2026-01-01T00:00:00Z'),
        ('secret3', 'u1', 'completed', '{"url":"https:ann:pw@example.com/?to=https://x.com"}', NULL, '2026-01-01T00:00:00Z'),
        ('port', 'u1', 'completed', '{"url":"https://example.com:443/a"}', NULL, '2026-01-01T00:00:00Z'),
        ('port80', 'u1', 'completed', '{"url":"http://example.com:80"}', NULL, '2026-01-01T00:00:00Z'),
        ('port8443', 'u1', 'completed', '{"url":"https://example.com:8443/"}', NULL, '2026-01-01T00:00:00Z'),
        ('path', 'u1', 'completed', '{"url":"https://Example.com/a?b=1"}', NULL, '2026-01-01T00:00:00Z'),
        ('query', 'u1', 'completed', '{"url":"http://example.com:81?b=/x"}', NULL, '2026-01-01T00:00:00Z'),
        ('ci', 'u1', 'completed', '{"url":"https://example.com"}', 'acme/site', '2026-01-01T00:00:00Z'),
        ('monitored', 'u1', 'completed', '{"url":"https://example.com"}', NULL, '2026-01-01T00:00:00Z');
      INSERT INTO monitor_runs (id, monitor_id, user_id, run_id, status, created_at)
        VALUES ('mr1', 'm1', 'u1', 'monitored', 'passed', '2026-01-01T00:00:00Z');
      INSERT INTO monitor_runs (id, monitor_id, user_id, run_id, status, screenshots, created_at) VALUES
        ('kept', 'm1', 'u1', 'monitored', 'passed', '["u1/monitored/a.png"]', '2026-01-02T00:00:00Z'),
        ('unlinked', 'm1', 'u1', NULL, 'passed', '["u1/x/a.png"]', '2026-01-02T00:00:00Z'),
        ('deleted', 'm1', 'u1', 'deleted-with-its-project', 'passed', '["u1/y/a.png"]', '2026-01-02T00:00:00Z');
      INSERT INTO monitor_runs (id, monitor_id, user_id, run_id, status, screenshots, created_at) VALUES
        ('q-keys', 'query', 'u1', NULL, 'passed', '["u1/x/root-1440-chromium-current.png"]', '2026-01-02T00:00:00Z'),
        ('q-refs', 'query', 'u1', NULL, 'passed', '[{"route":"/"},{"route":"/g","rejected":true}]', '2026-01-02T00:00:00Z'),
        ('q-no-query', 'm1', 'u1', NULL, 'passed', '[{"route":"/"}]', '2026-01-02T00:00:00Z');
      INSERT INTO monitor_alert_state (monitor_id, last_fingerprint) VALUES ('m1', 'open');
    `);
    const rows = () => raw.prepare('SELECT id, project_slug, monitor_id FROM runs ORDER BY id').all();
    const expected = [
      { id: 'ci', project_slug: 'acme/site', monitor_id: null },
      { id: 'monitored', project_slug: null, monitor_id: 'm1' },
      { id: 'path', project_slug: 'https://example.com', monitor_id: null },
      { id: 'port', project_slug: 'https://example.com', monitor_id: null },
      { id: 'port80', project_slug: 'http://example.com', monitor_id: null },
      { id: 'port8443', project_slug: 'https://example.com:8443', monitor_id: null },
      { id: 'query', project_slug: 'http://example.com:81', monitor_id: null },
      { id: 'secret', project_slug: 'https://example.com', monitor_id: null },
      { id: 'secret2', project_slug: 'http://example.com:81', monitor_id: null },
      { id: 'secret3', project_slug: null, monitor_id: null },
    ];
    // Until now a query was left out, so the pictures of `/` show another page.
    const pages = () => raw.prepare('SELECT id, url, routes FROM monitors ORDER BY id').all();
    const older = pages() as Array<{ id: string; url: string }>;
    const pictures = () => raw.prepare("SELECT id, screenshots FROM monitor_runs WHERE id LIKE 'q-%' ORDER BY id").all();
    const kept = [
      { id: 'q-keys', screenshots: null }, { id: 'q-no-query', screenshots: '[{"route":"/"}]' },
      { id: 'q-refs', screenshots: '[{"route":"/g","rejected":true}]' },
    ];
    await migrate(db);
    expect(rows()).toEqual(expected);
    expect(pages()).toEqual(older);
    expect(pictures()).toEqual(kept);
    // The images went with the run, so later checks must not look for them.
    expect(raw.prepare('SELECT id FROM monitor_runs WHERE screenshots IS NOT NULL ORDER BY id').all()).toEqual([
      { id: 'kept' }, { id: 'q-no-query' }, { id: 'q-refs' }, { id: 'unlinked' },
    ]);
    expect(raw.prepare('SELECT id, run_id FROM monitor_runs ORDER BY id').all()).toEqual([
      { id: 'deleted', run_id: null }, { id: 'kept', run_id: 'monitored' }, { id: 'mr1', run_id: 'monitored' },
      { id: 'q-keys', run_id: null }, { id: 'q-no-query', run_id: null }, { id: 'q-refs', run_id: null }, { id: 'unlinked', run_id: null },
    ]);
    const upSchema = describeSchema(raw);
    // R-1081
    raw.exec(`INSERT INTO masks (id, user_id, route, viewport, x, y, width, height, created_at, scope)
      SELECT v.column1, id, '/', 1440, 0, 0, 9, 9, '2026-01-01', v.column2 FROM (SELECT id FROM users LIMIT 1), (VALUES ('of-p', 'p'), ('of-all', NULL)) v`);

    expect(await rollbackLatest(db)).toBe('011');
    const { teams, runs, masks, team_usage, team_member_usage, monitor_pages_awaiting_yes, known_pages, monitor_alert_state, monitors, account_write_locks } = describeSchema(raw);
    for (const column of ['told', 'stop', 'news', 'telling_until']) expect(monitor_alert_state.columns).not.toContain(column);
    for (const column of ['changed_at', 'address_since', 'unfinished_checks']) expect(monitors.columns).not.toContain(column);
    expect(teams.columns).not.toContain('deleted_at');
    expect(account_write_locks.columns).toHaveLength(2);
    expect(raw.prepare('SELECT last_fingerprint FROM monitor_alert_state').all()).toEqual([{ last_fingerprint: 'open' }]);
    expect(runs.columns).not.toContain('monitor_id');
    expect(masks.columns).not.toContain('scope');
    expect(team_usage.columns).not.toContain('alert_tier');
    // R-1201: without it, everybody has 0 after the next upgrade.
    expect(team_member_usage).toBeDefined();
    expect(monitor_pages_awaiting_yes).toBeUndefined();
    expect(known_pages).toBeUndefined();
    expect(raw.prepare('SELECT id, project_slug FROM runs WHERE project_slug IS NOT NULL').all()).toEqual([
      { id: 'ci', project_slug: 'acme/site' },
    ]);

    await migrate(db);
    assertLedger(raw, ALL_VERSIONS);
    expect(rows()).toEqual(expected);
    expect(pages()).toEqual(older);
    expect(raw.prepare("SELECT id, scope FROM masks WHERE id LIKE 'of-%' ORDER BY id").all()).toEqual([{ id: 'of-all', scope: null }, { id: 'of-p', scope: 'p' }]);
    expect(describeSchema(raw)).toEqual(upSchema);
    expect(raw.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  it('knows after 011 which pages are not new', async () => {
    const { db, raw } = createNodeSqliteD1();
    await migrate(db, { migrations: MIGRATIONS.slice(0, 10) });
    const shot = (route: string, type = 'current') => ({ r2Key: 'k', route, viewport: 1440, browser: 'chromium', type });
    raw.exec(`
      INSERT INTO users (id, plan, created_at) VALUES ('u1', 'pro', '2026-01-01');
      INSERT INTO teams (id, name, plan, created_at) VALUES ('t', 'T', 'pro', '2026-01-01');
      INSERT INTO team_projects (id, team_id, name, created_at) VALUES ('p', 't', 'P', '2026-01-01');
      INSERT INTO monitors (id, user_id, name, url, routes, viewports, created_at) VALUES ('m1', 'u1', 'M', 'https://example.com', '["/"]', '[1440]', '2026-01-01');
      INSERT INTO runs (id, user_id, project_id, project_slug, status, config, baselines_approved, created_at) VALUES
        ('saved', 'u1', 'p', NULL, 'completed', '{}', 1, '2026-01-02'), ('taken-back', 'u1', 'p', NULL, 'completed', '{}', 0, '2026-01-02'),
        ('compared', 'u1', 'p', NULL, 'completed', '{}', 0, '2026-01-02'), ('unseen', 'u1', 'p', NULL, 'completed', '{}', 0, '2026-01-02'),
        ('repo', 'u1', NULL, 'acme/site', 'completed', '{"url":"https://example.com/x"}', 1, '2026-01-02'),
        ('site', 'u1', NULL, 'https://example.com', 'completed', '{"url":"https://example.com/"}', 1, '2026-01-02'),
        ('folder', 'u1', NULL, 'https://example.com', 'completed', '{"url":"https://example.com/docs"}', 1, '2026-01-02');
      INSERT INTO screenshots (id, run_id, route, viewport, browser, type, r2_key, created_at) VALUES
        ('1', 'saved', '/saved', 1440, 'chromium', 'current', 'k', '2026-01-02'), ('2', 'saved', '/in?token=a', 1440, 'chromium', 'current', 'k', '2026-01-02'),
        ('3', 'taken-back', '/back', 1440, 'chromium', 'current', 'k', '2026-01-02'), ('4', 'compared', '/differs', 375, 'webkit', 'diff', 'k', '2026-01-02'),
        ('5', 'unseen', '/unseen', 1440, 'chromium', 'current', 'k', '2026-01-02'), ('6', 'repo', 'plain', 1440, 'chromium', 'current', 'k', '2026-01-02'),
        ('7', 'site', '/site', 1440, 'chromium', 'current', 'k', '2026-01-02'), ('8', 'folder', '/', 1440, 'chromium', 'current', 'k', '2026-01-02');
      INSERT INTO baseline_approvals (id, run_id, reviewer_user_id, status, created_at) VALUES ('a', 'taken-back', 'u1', 'approved', '2026-01-03'), ('b', 'taken-back', 'u1', 'rejected', '2026-01-04');
      INSERT INTO monitor_runs (id, monitor_id, user_id, status, screenshots, created_at) VALUES
        ('c1', 'm1', 'u1', 'passed', '${JSON.stringify([shot('/')])}', '2026-01-02'),
        ('c2', 'm1', 'u1', 'regression', '${JSON.stringify([shot('/new'), shot('/in?token=a')])}', '2026-01-03'),
        ('c3', 'm1', 'u1', 'passed', '["u1/x/a.png"]', '2026-01-02');
    `);
    await migrate(db);
    const known = () => raw.prepare('SELECT history, page, project_id, monitor_id, user_id FROM known_pages ORDER BY history, page').all();
    const none = { project_id: null, monitor_id: null, user_id: null };
    const expected = [
      { ...none, history: 'm1', page: '1440 chromium /', monitor_id: 'm1' }, { ...none, history: 'm1', page: '1440 chromium /new', monitor_id: 'm1' },
      { ...none, history: 'p', page: '1440 chromium /back', project_id: 'p' }, { ...none, history: 'p', page: '1440 chromium /saved', project_id: 'p' },
      { ...none, history: 'p', page: '375 webkit /differs', project_id: 'p' },
      { ...none, history: 'u1 acme/site', page: '1440 chromium /plain', user_id: 'u1' },
      { ...none, history: 'u1 https://example.com', page: '1440 chromium /site', user_id: 'u1' },
    ];
    expect(known()).toEqual(expected);
    await rollbackLatest(db);
    await migrate(db);
    expect(known()).toEqual(expected);
  });

  // R-1188
  it('still knows after 011 was undone when the address of a monitor changed', async () => {
    const { db, raw } = createNodeSqliteD1();
    await migrate(db);
    const refs = (route: string) => JSON.stringify([{ r2Key: 'k', route, viewport: 1440, browser: 'chromium', type: 'current' }]);
    raw.exec(`
      INSERT INTO users (id, plan, created_at) VALUES ('u1', 'pro', '2026-01-01');
      INSERT INTO monitors (id, user_id, name, url, routes, viewports, created_at, address_since) VALUES
        ('moved', 'u1', 'M', 'https://b.example.com', '["/"]', '[1440]', '2026-01-01', '2026-01-03T00:00:00.000Z'), ('edited', 'u1', 'E', 'https://d.example.com', '["/"]', '[1440]', '2026-01-01', NULL), ('stayed', 'u1', 'S', 'https://c.example.com', '["/"]', '[1440]', '2026-01-01', NULL);
      INSERT INTO monitor_runs (id, monitor_id, user_id, status, screenshots, created_at) VALUES
        ('before', 'moved', 'u1', 'passed', '${refs('/old')}', '2026-01-02T00:00:00.000Z'), ('after', 'moved', 'u1', 'passed', '${refs('/')}', '2026-01-04T00:00:00.000Z'),
        ('other', 'stayed', 'u1', 'passed', '${refs('/')}', '2026-01-02T00:00:00.000Z');
    `);
    await rollbackLatest(db);
    // By the older code, which does not note when.
    raw.exec("UPDATE monitors SET url = 'https://e.example.com' WHERE id = 'edited'");
    await migrate(db);
    expect(raw.prepare('SELECT id, address_since FROM monitors ORDER BY id').all()).toEqual([
      { id: 'edited', address_since: expect.stringMatching(/^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/) }, { id: 'moved', address_since: '2026-01-03T00:00:00.000Z' }, { id: 'stayed', address_since: null },
    ]);
    expect(raw.prepare('SELECT history, page FROM known_pages ORDER BY history').all()).toEqual([
      { history: 'moved 2026-01-03T00:00:00.000Z', page: '1440 chromium /' }, { history: 'stayed', page: '1440 chromium /' },
    ]);
  });

  it('hides the pictures that nobody chose from the version before 011, and finds them again', async () => {
    const { db, raw } = createNodeSqliteD1();
    await migrate(db);
    const ref = (route: string, marks = {}) => ({ r2Key: route, route, viewport: 1440, browser: 'chromium', type: 'current', ...marks });
    const refs = [ref('/fine'), ref('/left', { leftOut: true }), ref('/no', { rejected: true, answer: 'no' })];
    raw.exec(`
      INSERT INTO users (id, plan, created_at) VALUES ('u1', 'pro', '2026-01-01');
      INSERT INTO monitors (id, user_id, name, url, routes, viewports, created_at) VALUES ('m1', 'u1', 'M', 'https://example.com', '["/"]', '[1440]', '2026-01-01');
      INSERT INTO runs (id, user_id, status, config, baselines_approved, created_at) VALUES ('r', 'u1', 'completed', '{}', 1, '2026-01-02');
      INSERT INTO screenshots (id, run_id, route, viewport, browser, type, r2_key, left_out, created_at) VALUES
        ('1', 'r', '/a', 1440, 'chromium', 'current', 'k', 0, '2026-01-02'), ('2', 'r', '/b', 1440, 'chromium', 'current', 'k', 1, '2026-01-02');
      INSERT INTO baseline_approvals (id, run_id, reviewer_user_id, status, created_at) VALUES ('yes', 'r', 'u1', 'approved', '2026-01-03');
      INSERT INTO runs (id, user_id, status, config, baselines_approved, created_at) VALUES ('mistake', 'u1', 'completed', '{}', 0, '2026-01-06');
      INSERT INTO baseline_approvals (id, run_id, reviewer_user_id, status, created_at) VALUES ('taken-back', 'mistake', 'u1', 'approved', '2026-01-06');
      INSERT INTO monitor_runs (id, monitor_id, user_id, run_id, status, screenshots, created_at) VALUES ('taken-back', 'm1', 'u1', 'mistake', 'regression', '${JSON.stringify([ref('/', { rejected: true })])}', '2026-01-06');
      INSERT INTO monitor_runs (id, monitor_id, user_id, run_id, status, screenshots, created_at) VALUES ('c1', 'm1', 'u1', 'r', 'passed', '${JSON.stringify(refs)}', '2026-01-02');
      INSERT INTO monitor_runs (id, monitor_id, user_id, status, screenshots, created_at) VALUES
        ('good', 'm1', 'u1', 'passed', '${JSON.stringify([ref('/')])}', '2026-01-03'), ('no', 'm1', 'u1', 'passed', '${JSON.stringify([ref('/', { rejected: true })])}', '2026-01-04'),
        ('open', 'm1', 'u1', 'regression', '${JSON.stringify([ref('/')])}', '2026-01-05');
      INSERT INTO monitor_runs (id, monitor_id, user_id, status, screenshots, created_at) VALUES ('c2', 'm1', 'u1', 'passed', '["u1/x/a.png"]', '2026-01-02');
    `);
    const shots = () => raw.prepare('SELECT id, type FROM screenshots ORDER BY id').all();
    const ofCheck = (id: string) => JSON.parse((raw.prepare('SELECT screenshots FROM monitor_runs WHERE id = ?').get(id) as { screenshots: string }).screenshots);
    expect(await rollbackLatest(db)).toBe('011');
    expect(shots()).toEqual([{ id: '1', type: 'current' }, { id: '2', type: 'left_out:current' }]);
    expect(ofCheck('c1').map((shot: { type: string }) => shot.type)).toEqual(['current', 'left_out:current', 'left_out:current']);
    // R-951: the older code compares with the newest check that has pictures and is no error. A failed one would let the changed page pass.
    const withPictures = () => raw.prepare("SELECT id FROM monitor_runs WHERE screenshots IS NOT NULL AND created_at > '2026-01-02' ORDER BY id").all().map(({ id }) => id);
    expect(withPictures()).toEqual(['good']);
    await migrate(db);
    expect(raw.prepare('SELECT id, type, left_out FROM screenshots ORDER BY id').all()).toEqual([
      { id: '1', type: 'current', left_out: 0 }, { id: '2', type: 'current', left_out: 1 },
    ]);
    expect(ofCheck('c1')).toEqual(refs);
    expect(ofCheck('c2')).toEqual(['u1/x/a.png']);
    expect(withPictures()).toEqual(['good', 'no', 'open', 'taken-back']);
    expect(ofCheck('no')).toEqual([ref('/', { rejected: true })]);
  });

  it('turns a standing no to a whole run into a no to each of its pages with 011, once', async () => {
    const { db, raw } = createNodeSqliteD1();
    await migrate(db, { migrations: MIGRATIONS.filter((m) => m.version < '011') });
    raw.exec(`
      INSERT INTO users (id, plan, created_at) VALUES ('ann', 'pro', '2026-01-01'), ('bob', 'pro', '2026-01-01');
      INSERT INTO runs (id, user_id, status, config, created_at) VALUES ('r', 'ann', 'completed', '{}', '2026-01-02');
      INSERT INTO screenshots (id, run_id, route, viewport, browser, type, r2_key, created_at) VALUES
        ('a-old', 'r', '/a', 1440, 'chromium', 'baseline', 'k', '2026-01-02'), ('a-new', 'r', '/a', 1440, 'chromium', 'current', 'k', '2026-01-02'),
        ('a-diff', 'r', '/a', 1440, 'chromium', 'diff', 'k', '2026-01-02'), ('b-new', 'r', '/b', 1440, 'chromium', 'current', 'k', '2026-01-02');
      INSERT INTO baseline_approvals (id, run_id, reviewer_user_id, status, created_at) VALUES
        ('1', 'r', 'ann', 'rejected', '2026-01-03'), ('2', 'r', 'ann', 'approved', '2026-01-04'), ('3', 'r', 'bob', 'rejected', '2026-01-03');
      INSERT INTO screenshot_decisions (id, screenshot_id, run_id, user_id, decision, created_at) VALUES ('later', 'b-new', 'r', 'bob', 'accepted', '2026-01-05');
    `);
    // Undone, the rows stay, because they say which reviews have their answers already. The older code reads them like any other.
    const answers = () => raw.prepare('SELECT screenshot_id shot, user_id who, decision, created_at at FROM screenshot_decisions ORDER BY created_at, screenshot_id').all();
    const before = answers();
    const after = [{ shot: 'a-diff', who: 'bob', decision: 'rejected', at: '2026-01-03' }, ...before];
    await migrate(db);
    expect(answers()).toEqual(after);
    expect(await rollbackLatest(db)).toBe('011');
    expect(answers()).toEqual(after);
    // A yes to one page afterwards takes back the no to that page and to no other, and it can write a review.
    raw.exec("INSERT INTO baseline_approvals (id, run_id, reviewer_user_id, status, created_at) VALUES ('4', 'r', 'bob', 'approved', '2026-01-05')");
    await migrate(db);
    expect(answers()).toEqual(after);
  });

  // R-758: the review was about the saved page only, and another upgrade made it a no to every page.
  it('makes no new answers when 011 is undone and applied again', async () => {
    const { store, db, raw } = await setupApp();
    await store.setReviewer('t', 'bob', true);
    await store.createRun(makeRun('r', { status: 'completed', projectId: 'p' }), 'ann');
    for (const route of ['/a', '/b', '/c']) {
      for (const type of ['baseline', 'current', 'diff'] as const) {
        await store.addScreenshot({ id: `${type}${route}`, runId: 'r', route, viewport: 1440, browser: 'chromium', type, r2Key: route, createdAt: '2026-05-01' });
      }
    }
    const run = async () => (await store.getRun('r'))!;
    const diffs = async (...routes: string[]) => (await store.listScreenshots('r')).filter((shot) => shot.type === 'diff' && routes.includes(shot.route));
    // Bob rejects /c, so /a and /b are saved, and Ann takes those two back. Bob rejects all, and takes back his no to /b.
    await rejectDifference(store, await run(), (await diffs('/c'))[0]!, 'bob');
    await acceptDifferences(store, await run(), await diffs('/a', '/b'), 'bob');
    expect((await run()).baselinesApproved).toBe(true);
    await rejectRun(store, await run(), 'ann', { onlySaved: true });
    await rejectRun(store, await run(), 'bob');
    await acceptDifferences(store, await run(), await diffs('/b'), 'bob');
    await store.createMonitor(makeMonitor({ projectId: 'p' }));
    const check = { monitorId: 'm', userId: 'ann', regressionsCount: 0, attempts: 1, status: 'passed' as const };
    const picture = { r2Key: 'k', route: '/x', viewport: 1440, browser: 'chromium', type: 'baseline' as const };
    await store.addMonitorRun({ ...check, id: 'own', runId: 'r', screenshots: [picture], createdAt: '2026-05-01T00:00:00Z' });
    await store.addMonitorRun({ ...check, id: 'next', screenshots: [picture], createdAt: '2026-05-02T00:00:00Z' });
    const said = async () => [(await readAnswers(store, 'r')).counting.map((d) => `${d.userId} ${d.decision} ${d.screenshotId}`).sort(), raw.prepare('SELECT id, screenshots FROM monitor_runs ORDER BY id').all()];
    const before = await said();
    for (let i = 0; i < 2; i++) {
      expect(await rollbackLatest(db)).toBe('011');
      await migrate(db);
    }
    expect(await said()).toEqual(before);
  });

  it('refuses to undo a migration that has no rollback', async () => {
    const { db } = createNodeSqliteD1();
    await runMigrations(db, { migrations: MIGRATIONS.slice(0, 9) });
    await expect(rollbackLatest(db)).rejects.toThrow('009');
  });

  it('gives a migrated database the same columns and indexes as schema.sql', async () => {
    const file = readFileSync(new URL('../src/db/schema.sql', import.meta.url), 'utf8');
    expect(SCHEMA_SQL.trim()).toBe(file.trim());

    const migrated = createNodeSqliteD1();
    await migrate(migrated.db);
    const direct = createNodeSqliteD1();
    applySqlDirect(direct.raw, SCHEMA_SQL);
    const { schema_migrations: _ledger, ...tables } = describeSchema(migrated.raw);
    expect(tables).toEqual(describeSchema(direct.raw));
  });

  it('migrates a database without a ledger whose tables predate later columns', async () => {
    const { db, raw } = createNodeSqliteD1();
    raw.exec(`
      CREATE TABLE monitors (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT NOT NULL, url TEXT NOT NULL,
        routes TEXT NOT NULL, viewports TEXT NOT NULL, interval_minutes INTEGER NOT NULL DEFAULT 60,
        alert_threshold REAL NOT NULL DEFAULT 0.05, alerts TEXT, enabled INTEGER NOT NULL DEFAULT 1,
        last_run_at TEXT, last_status TEXT, created_at TEXT NOT NULL);
      CREATE TABLE runs (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, project_id TEXT, status TEXT NOT NULL,
        config TEXT NOT NULL, results TEXT, report_html TEXT, routes_count INTEGER, regressions_count INTEGER,
        baselines_approved INTEGER, error TEXT, created_at TEXT NOT NULL, completed_at TEXT);
    `);
    await migrate(db);
    assertLedger(raw, ALL_VERSIONS);
    const { monitors, runs } = describeSchema(raw);
    expect(monitors.indexes).toEqual(expect.arrayContaining(['idx_monitors_lease', 'idx_monitors_project']));
    expect(runs.indexes).toEqual(expect.arrayContaining(['idx_runs_project_slug', 'idx_runs_status']));
  });
});

/** Column and index names per table, in a stable order. */
function describeSchema(
  raw: ReturnType<typeof createNodeSqliteD1>['raw'],
): Record<string, { columns: string[]; indexes: string[] }> {
  return Object.fromEntries(
    [...listTables(raw)].sort().map((table) => {
      const columns = raw.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
      const indexes = raw.prepare(`PRAGMA index_list(${table})`).all() as Array<{ name: string }>;
      return [table, { columns: columns.map((c) => c.name).sort(), indexes: indexes.map((i) => i.name).sort() }];
    }),
  );
}
