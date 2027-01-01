import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createLocalReportClient, type CloudClient } from '../src/client/cloud.js';
import { groupOf } from '../src/tools/_regression.js';
import { listRegressions, listRegressionsOutputSchema } from '../src/tools/list-regressions.js';
import { recentRuns, recentRunsOutputSchema } from '../src/tools/recent-runs.js';

describe('the groups of results', () => {
  it('has no group for a first baseline (mcp-8) or a page that matches', () => {
    expect(groupOf({ status: 'new', classification: undefined })).toBeUndefined();
    expect(groupOf({ status: 'pass' })).toBeUndefined();
  });

  it('keeps regressions, changes and errors apart', () => {
    expect(groupOf({ status: 'regression' })).toBe('regression');
    expect(groupOf({ status: 'changed', classification: 'regression' })).toBe('changed');
    expect(groupOf({ status: 'error' })).toBe('error');
    expect(groupOf({ status: 'pass', classification: 'regression' })).toBe('regression');
  });
});

describe('what an agent reads about a run', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'frontguard-mcp-groups-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const report = (content: object): CloudClient => {
    const file = join(dir, 'report.json');
    writeFileSync(file, JSON.stringify(content));
    return createLocalReportClient(file);
  };
  const shot = (route: string, status: string, diffPercentage = 0) => ({ route, viewport: 375, browser: 'chromium', status, diffPercentage });

  it('counts only what is over the limit as a regression, and still lists the rest', async () => {
    const client = report({ diffs: [shot('/a', 'changed', 4), shot('/b', 'error'), shot('/c', 'regression', 1), shot('/d', 'pass'), shot('/e', 'new')] });
    const list = await listRegressions(client, { pr_id: 'latest' });
    expect(list).toMatchObject({ regressionsCount: 1, changedCount: 1, errorsCount: 1, total: 3 });
    expect(list.regressions.map(({ route, status }) => [route, status])).toEqual([['/c', 'regression'], ['/b', 'error'], ['/a', 'changed']]);
    expect(listRegressionsOutputSchema.parse(list)).toEqual(list);

    const recent = await recentRuns(client, {});
    expect(recent.runs).toMatchObject([{ regressionsCount: 1, changedCount: 1, errorsCount: 1 }]);
    expect(recent.runs[0]).not.toHaveProperty('notCheckedCount');
    expect(recentRunsOutputSchema.parse(JSON.parse(JSON.stringify(recent)))).toBeTruthy();
  });

  it('does not let a run that left pages out look like one where everything passed', async () => {
    const notChecked = Array.from({ length: 60 }, (_, i) => `/p${i}`);
    const client = report({ diffs: [shot('/', 'pass')], notChecked });
    const list = await listRegressions(client, { pr_id: 'latest' });
    expect(list.notChecked).toEqual({ count: 60, pages: notChecked.slice(0, 50) });
    expect(list.warning).toMatch(/^60 pages were not checked, because "onlyChanged" is on .* says nothing about them/);
    expect(listRegressionsOutputSchema.parse(list)).toEqual(list);
    expect((await recentRuns(client, {})).runs[0]).toMatchObject({ regressionsCount: 0, notCheckedCount: 60 });

    const all = await listRegressions(report({ diffs: [shot('/', 'pass')] }), { pr_id: 'latest' });
    expect(all.notChecked).toBeUndefined();

    const notCheckedReasons = { '/gone': 'the app answered HTTP 404', '/old': 'the app answered HTTP 404' };
    const gone = await listRegressions(report({ diffs: [shot('/', 'pass')], notChecked: ['/shop', '/gone', '/old'], notCheckedReasons }), { pr_id: 'latest' });
    expect(gone.notChecked).toEqual({ count: 3, pages: ['/shop', '/gone', '/old'], reasons: notCheckedReasons });
    expect(gone.warning).toContain('1 page was not checked, because "onlyChanged" is on');
    expect(gone.warning).toContain('2 pages were not checked, because the app answered HTTP 404. This list says nothing about them.');
    const onlyGone = await listRegressions(report({ diffs: [shot('/', 'pass')], notChecked: ['/gone'], notCheckedReasons }), { pr_id: 'latest' });
    expect(onlyGone.warning).not.toMatch(/onlyChanged|--all-routes/);
    const reasons = { '/a': 'its baseline was saved on branch x', '/b': 'its baseline was saved on branch x' };
    const each = await listRegressions(report({ diffs: [shot('/', 'pass')], notChecked: ['/a', '/b'], notCheckedReasons: reasons }), { pr_id: 'latest' });
    expect(each.warning).toContain('2 pages were not checked, each because its baseline was saved on branch x.');
    expect(all.warning).toBeUndefined();
  });
});
