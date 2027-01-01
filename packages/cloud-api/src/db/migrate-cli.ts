/**
 * Applies pending database migrations. Runs on Node, never in the Worker.
 *
 *   node dist/db/migrate-cli.js --local [--persist-to DIR]   the database of `wrangler dev`
 *   node dist/db/migrate-cli.js --remote                     the deployed database
 *   ... --rollback                                           undo the newest migration
 *
 * @module db/migrate-cli
 */

import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { createCliD1, type ExecuteSql } from './d1-cli.js';
import type { D1Database } from './d1-store.js';
import { migrate, rollbackLatest } from './migrate.js';

const DATABASE = 'frontguard';

/** Runs SQL against the deployed database. D1 undoes a whole `--file` when a statement fails. */
const executeRemote: ExecuteSql = async (sql, kind) => {
  const args = ['d1', 'execute', DATABASE, '--remote', '--json', '--yes'];
  if (kind === 'statement') {
    return (await promisify(execFile)('wrangler', [...args, '--command', sql])).stdout;
  }
  const dir = await mkdtemp(join(tmpdir(), 'frontguard-migrate-'));
  try {
    const file = join(dir, 'migration.sql');
    await writeFile(file, sql);
    return (await promisify(execFile)('wrangler', [...args, '--file', file])).stdout;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

async function withDatabase<T>(
  options: { remote?: boolean; persistTo: string },
  use: (db: D1Database) => Promise<T>,
): Promise<T> {
  if (options.remote) return use(createCliD1(executeRemote));
  const { getPlatformProxy } = await import('wrangler');
  const proxy = await getPlatformProxy<{ DB: D1Database }>({ persist: { path: join(options.persistTo, 'v3') } });
  try {
    return await use(proxy.env.DB);
  } finally {
    await proxy.dispose();
  }
}

const { values } = parseArgs({
  options: {
    local: { type: 'boolean' },
    remote: { type: 'boolean' },
    rollback: { type: 'boolean' },
    'persist-to': { type: 'string', default: '.wrangler/state' },
  },
});

if (Boolean(values.local) === Boolean(values.remote)) {
  console.error('Say which database: --local or --remote.');
  process.exit(2);
}
try {
  await withDatabase({ remote: values.remote, persistTo: values['persist-to'] }, async (db) => {
    if (values.rollback) {
      console.log(`Undid migration ${await rollbackLatest(db)}.`);
      return;
    }
    const statements = await migrate(db);
    console.log(statements > 0 ? `Applied pending migrations (${statements} statements).` : 'Database is up to date.');
  });
} catch (err) {
  console.error('Migration failed:', err instanceof Error ? err.message : err);
  process.exit(1);
}
