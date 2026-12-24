/**
 * A deployed D1 database, reached through `wrangler d1 execute`. Only what
 * migrations need: every call starts wrangler once.
 *
 * @module db/d1-cli
 */

import type { D1Database, D1PreparedStatement } from './d1-store.js';

/** Runs one statement, or a script as one transaction. Returns what `wrangler d1 execute --json` prints. */
export type ExecuteSql = (sql: string, kind: 'statement' | 'transaction') => Promise<string>;

interface Statement extends D1PreparedStatement {
  readonly sql: string;
}

const quote = (value: unknown): string =>
  value === null || typeof value === 'number' ? String(value) : `'${String(value).replaceAll("'", "''")}'`;

export function createCliD1(execute: ExecuteSql): D1Database {
  async function query<T>(sql: string, kind: 'statement' | 'transaction' = 'statement'): Promise<T[]> {
    const output = await execute(sql, kind);
    // Wrangler may print notices before the JSON.
    const [last] = (JSON.parse(output.slice(output.indexOf('['))) as Array<{ results?: T[] }>).slice(-1);
    return last?.results ?? [];
  }
  function statement(sql: string): Statement {
    return {
      sql,
      // `?` appears only as a placeholder in the statements of the migration runner.
      bind: (...values: unknown[]) => statement(sql.replace(/\?/g, () => quote(values.shift()))),
      first: async <T>() => (await query<T>(sql))[0] ?? null,
      all: async <T>() => ({ results: await query<T>(sql) }),
      run: async () => {
        await query(sql);
        return { success: true };
      },
    };
  }
  return {
    prepare: statement,
    exec: (sql) => query(sql),
    batch: async (statements: D1PreparedStatement[]) =>
      query(statements.map((s) => `${(s as Statement).sql};`).join('\n'), 'transaction'),
  };
}
