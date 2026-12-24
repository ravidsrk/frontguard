/** Runs of an unregistered repository are found through an index, not by loading every run (C-34). */
import { describe as describeBase, expect, it } from 'vitest';
import { D1Store, type D1Database } from '../src/db/d1-store.js';
import { migrate } from '../src/db/migrate.js';
import type { Run } from '../src/types.js';
import { createNodeSqliteD1, nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const describe = nodeSqliteAvailable ? describeBase : describeBase.skip;

const run = (id: string, patch: Partial<Run> = {}): Run => ({
  id,
  status: 'completed',
  url: 'https://example.com',
  routes: [{ path: '/' }],
  viewports: [1440],
  browsers: ['chromium'],
  threshold: 0.01,
  ai: null,
  createdAt: '2026-05-01T00:00:00.000Z',
  results: null,
  reportUrl: null,
  ...patch,
});
const github = { owner: 'acme', repo: 'site' };

async function seededStore() {
  const { db, raw } = createNodeSqliteD1();
  await migrate(db);
  const queries: string[] = [];
  const spied: D1Database = {
    ...db,
    prepare(query) {
      queries.push(query);
      return db.prepare(query);
    },
  };
  const store = new D1Store(spied);
  for (const id of ['u1', 'u2']) await store.createUser({ id, plan: 'free', createdAt: '2026-01-01T00:00:00Z' });
  return { store, raw, queries };
}

describe('project slug lookup', () => {
  it('returns only the repository runs of that user, without reading the others', async () => {
    const { store, queries } = await seededStore();
    await store.createRun(run('other', { baselinesApproved: true }), 'u1');
    await store.createRun(run('by-id', { projectId: 'acme/site', github }), 'u1');
    await store.createRun(run('by-github', { github, baselinesApproved: true }), 'u1');
    await store.createRun(run('foreign', { github, baselinesApproved: true }), 'u2');
    queries.length = 0;

    const listed = await store.listProjectRuns('acme/site', 50, 0, 'u1');
    expect(listed.map((r) => r.id).sort()).toEqual(['by-github', 'by-id']);
    expect((await store.getProjectBaseline('acme/site', 'u1'))?.id).toBe('by-github');
    expect(queries.filter((q) => /FROM runs/.test(q) && !/project_slug = \?/.test(q))).toEqual([]);
  });

  it('uses an index for the lookup', async () => {
    const { raw } = await seededStore();
    const plan = raw
      .prepare(
        `EXPLAIN QUERY PLAN SELECT id FROM runs WHERE user_id = ? AND project_slug = ? ORDER BY created_at DESC`,
      )
      .all('u1', 'acme/site') as Array<{ detail: string }>;
    expect(plan.map((row) => row.detail).join()).toContain('idx_runs_project_slug');
  });
});
