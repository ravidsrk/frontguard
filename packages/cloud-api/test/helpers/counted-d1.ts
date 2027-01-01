import type { D1Database, D1PreparedStatement } from '../../src/db/d1-store.js';

/** Our own ceiling for one invocation: what D1 allows on Workers Free. Workers Paid allows ten times as many. */
export const D1_LIMIT = 1000;

/** A database that counts what is sent to it. Each statement of a batch counts, although D1 takes a batch for one. With `limit` it refuses the rest, as D1 does. */
export function countedD1(db: D1Database, limit = Infinity) {
  const count = { statements: 0, limit };
  const add = (howMany: number): void => {
    count.statements += howMany;
    if (count.statements > count.limit) throw new Error('D1_ERROR: too many API requests by single worker invocation');
  };
  const inner = new WeakMap<D1PreparedStatement, D1PreparedStatement>();
  const counted = (statement: D1PreparedStatement): D1PreparedStatement => {
    const wrapped: D1PreparedStatement = {
      bind: (...values) => counted(statement.bind(...values)),
      first: async () => (add(1), statement.first()),
      all: async () => (add(1), statement.all()),
      run: async () => (add(1), statement.run()),
    };
    inner.set(wrapped, statement);
    return wrapped;
  };
  const DB: D1Database = {
    prepare: (query) => counted(db.prepare(query)),
    exec: (query) => db.exec(query),
    batch: async (list) => (add(list.length), db.batch(list.map((statement) => inner.get(statement)!))),
  };
  return { DB, count };
}
