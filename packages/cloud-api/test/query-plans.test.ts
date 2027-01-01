/** Queries that must stay fast with a long history. SQLite says how it would run them, so no clock is needed. */
import { describe as describeBase, expect, it } from 'vitest';
import { D1Store } from '../src/db/d1-store.js';
import { migrate } from '../src/db/migrate.js';
import { createNodeSqliteD1, nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const describe = nodeSqliteAvailable ? describeBase : describeBase.skip;

interface Step { id: number; parent: number; detail: string }

/** The steps of every query that `use` sends, each with the steps it is a part of. */
async function plansOf(use: (store: D1Store) => Promise<unknown>): Promise<string[][]> {
  const { db, raw } = createNodeSqliteD1();
  await migrate(db);
  const sent: string[] = [];
  await use(new D1Store({ ...db, prepare: (sql) => (sent.push(sql), db.prepare(sql)) }));
  return sent.flatMap((sql) => {
    const steps = raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as unknown as Step[];
    const path = (step: Step): string[] => {
      const parent = steps.find((s) => s.id === step.parent);
      return [...(parent ? path(parent) : []), step.detail];
    };
    return steps.map(path);
  });
}

describe('the baselines of a monitor', () => {
  it.each([
    ['looked up', (store: D1Store) => store.listMonitorBaselines('m', false)],
    ['looked up when fixed', (store: D1Store) => store.listMonitorBaselines('m', true)],
    ['kept when old checks go', (store: D1Store) => store.pruneMonitorRuns('u', '2026-01-01T00:00:00Z', false)],
    ['kept when old checks go and it is fixed', (store: D1Store) => store.pruneMonitorRuns('u', '2026-01-01T00:00:00Z', true)],
  ])('are %s without going through its history again for each check', async (_what, use) => {
    const plans = await plansOf(use);
    // `m` are its checks, of which there are as many as the history is long.
    const history = plans.filter((path) => /^(SEARCH|SCAN) m\b/.test(path.at(-1)!));
    expect(history).not.toEqual([]);
    // What a correlated part materializes is worked out once and kept.
    const perCheck = history.filter((path) => path.findLast((step) => /^(CORRELATED|MATERIALIZE)/.test(step))?.startsWith('CORRELATED'));
    expect(perCheck).toEqual([]);
  });

  it('are marked by reading its checks from the index, one part after another', async () => {
    const [path] = await plansOf((store) => store.listPicturedChecks(['m'], '2026-01-01', undefined, 100));
    expect(path!.at(-1)).toMatch(/^SEARCH m USING INDEX idx_monitor_runs_monitor/);
  });
});
