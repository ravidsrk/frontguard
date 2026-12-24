/**
 * D1 migration runner (Task 5.2, DM-1).
 *
 * Applies ordered, versioned migrations against a D1 database. Each pending
 * migration runs as one atomic {@link D1Database.batch} (D1's transactional
 * primitive) and is recorded in `schema_migrations`. Re-running
 * {@link migrate} is idempotent.
 *
 * v1 is the canonical `schema.sql` baseline (`CREATE TABLE IF NOT EXISTS`).
 * Later migrations are additive `ALTER TABLE` / `CREATE INDEX` files.
 *
 * For local dev, `npm run db:migrate` invokes `wrangler d1 execute`. This
 * module is the programmatic path used by tests and deploy hooks.
 *
 * @module db/migrate
 */

import type { D1Database, D1PreparedStatement } from './d1-store.js';
import { MIGRATIONS, type Migration } from './migrations/index.js';

export type { Migration } from './migrations/index.js';

const LEDGER_SQL = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);
`;

/** Options for {@link migrate} and {@link runMigrations}. */
export interface MigrateOptions {
  /** Override the migration registry (tests inject v2+ without touching prod). */
  migrations?: readonly Migration[];
}

/**
 * Splits a SQL script into individual statements. Strips line *and* inline
 * comments (anything after `--` on a line), then splits on semicolons. Inline
 * comments must be removed before splitting because a comment may itself
 * contain a semicolon (e.g. "-- alerts suppressed; until then"), which would
 * otherwise produce a broken fragment.
 */
export function splitStatements(sql: string): string[] {
  return sql
    .split('\n')
    .map((line) => {
      const idx = line.indexOf('--');
      return idx === -1 ? line : line.slice(0, idx);
    })
    .join('\n')
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

async function ensureLedger(db: D1Database): Promise<void> {
  for (const stmt of splitStatements(LEDGER_SQL)) {
    await db.prepare(stmt).run();
  }
}

async function getAppliedVersions(db: D1Database): Promise<Set<string>> {
  const { results } = await db
    .prepare('SELECT version FROM schema_migrations')
    .all<{ version: string }>();
  return new Set(results.map((row) => row.version));
}

/** The baseline is the current full schema, applied with `IF NOT EXISTS`. */
const BASELINE_VERSION = '001';

/**
 * True when an index covers a column that an existing, older table does not have yet.
 * The baseline skips such an index: the later migration that adds the column creates it.
 */
async function indexesMissingColumn(db: D1Database, sql: string): Promise<boolean> {
  const match = /^CREATE\s+(?:UNIQUE\s+)?INDEX\s+IF\s+NOT\s+EXISTS\s+\w+\s+ON\s+(\w+)\s*\(([^)]*)\)/i.exec(sql);
  if (!match) return false;
  const [, table, columns] = match;
  const { results } = await db.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>();
  if (results.length === 0) return false;
  const existing = new Set(results.map((r) => r.name));
  return columns.split(',').some((column) => !existing.has(column.trim()));
}

/**
 * Applies a single migration atomically via D1 batch and records it in the ledger.
 */
async function applyMigration(db: D1Database, migration: Migration): Promise<number> {
  const statements = splitStatements(migration.sql);
  const effectiveStatements: string[] = [];
  for (const sql of statements) {
    const match = /^ALTER\s+TABLE\s+(\w+)\s+ADD\s+(?:COLUMN\s+)?(\w+)\b/i.exec(sql);
    if (match) {
      const [, table, col] = match;
      try {
        const { results } = await db
          .prepare(`PRAGMA table_info(${table})`)
          .all<{ name: string }>();
        if (results.some((r) => r.name === col)) {
          effectiveStatements.push('SELECT 1');
          continue;
        }
      } catch {
        // Fall through and run the original statement
      }
    }
    if (migration.version === BASELINE_VERSION && (await indexesMissingColumn(db, sql))) continue;
    effectiveStatements.push(sql);
  }
  const appliedAt = new Date().toISOString();
  const batch: D1PreparedStatement[] = [
    ...effectiveStatements.map((sql) => db.prepare(sql)),
    db
      .prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
      .bind(migration.version, appliedAt),
  ];
  await db.batch(batch);
  return statements.length;
}

/**
 * Runs pending migrations from the given registry against a D1 database.
 *
 * @returns The number of SQL statements executed across newly applied migrations.
 */
export async function runMigrations(
  db: D1Database,
  options?: MigrateOptions,
): Promise<number> {
  const migrations = options?.migrations ?? MIGRATIONS;
  await ensureLedger(db);
  const applied = await getAppliedVersions(db);

  let executed = 0;
  for (const migration of migrations) {
    if (applied.has(migration.version)) continue;
    executed += await applyMigration(db, migration);
    applied.add(migration.version);
  }

  return executed;
}

/**
 * Runs pending migrations against a D1 database.
 *
 * @returns The number of SQL statements executed across newly applied migrations.
 */
export async function migrate(db: D1Database, options?: MigrateOptions): Promise<number> {
  return runMigrations(db, options);
}

/**
 * Undoes the newest applied migration and removes it from the ledger, atomically.
 *
 * @returns The version that was undone.
 */
export async function rollbackLatest(db: D1Database, options?: MigrateOptions): Promise<string> {
  await ensureLedger(db);
  const applied = await getAppliedVersions(db);
  const latest = [...(options?.migrations ?? MIGRATIONS)].reverse().find((m) => applied.has(m.version));
  if (!latest) throw new Error('No applied migration to undo');
  if (!latest.down) throw new Error(`Migration ${latest.version} (${latest.name}) has no rollback`);
  await db.batch([
    ...splitStatements(latest.down).map((sql) => db.prepare(sql)),
    db.prepare('DELETE FROM schema_migrations WHERE version = ?').bind(latest.version),
  ]);
  return latest.version;
}
