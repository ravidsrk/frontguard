import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createLocalReportClient,
  diffIdFor,
  parseDiffId,
  redactSecrets,
  type CloudClient,
  type CloudRun,
} from '../src/client/cloud.js';
import { getSuggestedFix } from '../src/tools/get-suggested-fix.js';
import { inspectDiffClusterDom } from '../src/tools/inspect-diff-cluster-dom.js';
import { listRegressions } from '../src/tools/list-regressions.js';
import { recentRuns } from '../src/tools/recent-runs.js';

function clientWith(run: Partial<CloudRun>): CloudClient {
  const full: CloudRun = {
    id: 'run_1',
    status: 'completed',
    url: 'https://shop.example.com',
    createdAt: '2026-12-01T10:00:00.000Z',
    results: null,
    reportUrl: null,
    ...run,
  };
  return {
    mode: 'cloud-api',
    listRuns: async () => ({ runs: [full], total: 1 }),
    getRun: async () => full,
  } as unknown as CloudClient;
}

describe('recent_runs on a local report', () => {
  it('counts the pages of the report and says how long it took', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'frontguard-mcp-recent-'));
    try {
      const file = join(dir, 'report.json');
      const diffs = ['/', '/about'].flatMap((route) =>
        [375, 1440].map((viewport) => ({ route, viewport, browser: 'chromium', status: 'pass', diffPercentage: 0 })),
      );
      writeFileSync(file, JSON.stringify({ timing: { total: 3184 }, diffs }));
      const { runs } = await recentRuns(createLocalReportClient(file), {});
      expect(runs).toMatchObject([{ routesCount: 2, durationMs: 3184 }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// R-1055
it('reads a local report that PowerShell wrote, and names one that is not complete', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'frontguard-mcp-report-'));
  try {
    const file = join(dir, 'report.json');
    const text = `\uFEFF${JSON.stringify({ timing: { total: 3184 }, diffs: [{ route: '/ü', viewport: 375, status: 'pass' }] })}`;
    for (const encoding of ['utf8', 'utf16le'] as const) {
      writeFileSync(file, text, encoding);
      expect((await recentRuns(createLocalReportClient(file), {})).runs).toMatchObject([{ routesCount: 1, durationMs: 3184 }]);
    }
    for (const [broken, what] of [['', 'empty'], ['{"diffs":[', 'not complete']] as const) {
      writeFileSync(file, broken);
      await expect(recentRuns(createLocalReportClient(file), {})).rejects.toThrow(`The Frontguard report "${file}" is ${what}. A run may still be writing it`);
    }
    // R-1075
    writeFileSync(file, '\n> x@1.0.0 vr\n> frontguard run\n\n{"diffs":[]}');
    await expect(recentRuns(createLocalReportClient(file), {})).rejects.toThrow('has other text before the report');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('list_regressions on a run that did not finish', () => {
  it.each(['queued', 'running'] as const)('says that a %s run is not a clean result', async (status) => {
    const result = await listRegressions(clientWith({ status }), { pr_id: 'latest' });
    expect(result).toMatchObject({ status, total: 0 });
    expect(result.warning).toContain('does not mean the pages are unchanged');
  });

  it('gives the reason of a failed run', async () => {
    const run = { status: 'failed', error: 'Preview\nnever answered' } as const;
    const result = await listRegressions(clientWith(run), { pr_id: 'latest' });
    expect(result.status).toBe('failed');
    expect(result.warning).toContain('Reason: Preview never answered');
  });

  it('says that pages without a baseline were not compared', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'frontguard-mcp-new-'));
    try {
      const file = join(dir, 'report.json');
      const diffs = ['/', '/about'].map((route) => ({ route, viewport: 375, browser: 'chromium', status: 'new', diffPercentage: 0 }));
      const list = async (report: object) => {
        writeFileSync(file, JSON.stringify({ diffs, ...report }));
        return listRegressions(createLocalReportClient(file), { pr_id: 'latest' });
      };
      expect(await list({})).toMatchObject({ status: 'completed', total: 0, warning: expect.stringMatching(/^2 new shots have no baseline/) });
      expect((await list({ baselineUpdate: true })).warning).toBeUndefined();
      expect((await list({ diffs: [], accessibilityFailure: 'Accessibility check failed: 1 violation(s)' })).warning).toBe(
        'Accessibility check failed: 1 violation(s)',
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('says why the list of a run that is not clean can be empty', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'frontguard-mcp-unclean-'));
    try {
      const file = join(dir, 'report.json');
      const page = { route: '/', viewport: 375, browser: 'chromium', status: 'pass', diffPercentage: 0 };
      const warning = async (report: object) => {
        writeFileSync(file, JSON.stringify({ diffs: [page], ...report }));
        return (await listRegressions(createLocalReportClient(file), { pr_id: 'latest' })).warning;
      };
      expect(await warning({})).toBeUndefined();
      expect(await warning({ diffs: [] })).toBe('No screenshot was captured, so nothing was compared.');
      expect(await warning({ diffs: [], judgements: [{ route: { path: '/' }, pass: false }] })).toBe(
        'This run used judge mode: a model looked at the pages, and nothing was compared with a baseline. Read "judgements" in the report instead.',
      );

      const fingerprintCheck = { strictFailure: true, fields: ['browser.version'], lines: ['browser 140 instead of 139'], missing: false };
      expect(await warning({ fingerprintCheck })).toBe(
        'The run fails, because this setup differs from the one that made the baselines: browser 140 instead of 139.',
      );
      expect(await warning({ fingerprintCheck: { ...fingerprintCheck, strictFailure: false } })).toBeUndefined();

      expect(await warning({ perfBudgetFailed: true })).toBe('The run fails, because a page is over its performance budget.');

      const cut = { ...page, truncatedHeight: 9000 };
      expect(await warning({ diffs: [cut], config: { maxHeight: 5000 } })).toBe(
        'Only the first 5000 px of 1 shot were compared, because the page is taller than "maxHeight". A change below that is not in this list.',
      );
      expect(await warning({ diffs: [cut, { ...cut, route: '/b' }], config: { maxHeight: 5000 } })).toContain('5000 px of 2 shots');
      expect(await warning({ diffs: [cut], config: { maxHeight: 5000 }, baselineUpdate: true })).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('adds no warning to a completed run', async () => {
    const result = await listRegressions(clientWith({ results: [] }), { pr_id: 'latest' });
    expect(result.status).toBe('completed');
    expect(result.warning).toBeUndefined();
  });
});

describe('capture modes', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'frontguard-mcp-modes-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function reportWithModes(): CloudClient {
    const shot = (mode: string, patch: string, verified: boolean) => ({
      route: '/',
      viewport: 400,
      browser: 'chromium',
      mode,
      status: 'regression',
      diffPercentage: 3,
      suggestedFix: { fixType: 'css', category: 'color', patch, confidence: 1, explanation: '' },
      fixVerification: { verified, sandbox: 'local' },
      clusters: [{ id: 1, bbox: { x: 0, y: 0, width: 1, height: 1 }, targetSelector: `.${mode}` }],
    });
    const file = join(dir, 'report.json');
    writeFileSync(
      file,
      JSON.stringify({
        results: [shot('light', 'a{color:red}', false), shot('dark', 'a{color:blue}', true)],
      }),
    );
    return createLocalReportClient(file);
  }

  it('gives each mode its own id and reaches the right one', async () => {
    const client = reportWithModes();
    const { regressions } = await listRegressions(client, { pr_id: 'latest' });
    expect(regressions.map((row) => row.mode).sort()).toEqual(['dark', 'light']);
    expect(new Set(regressions.map((row) => row.diffId)).size).toBe(2);

    const dark = regressions.find((row) => row.mode === 'dark')!;
    const { fix } = await getSuggestedFix(client, { diff_id: dark.diffId });
    expect(fix).toMatchObject({ patch: 'a{color:blue}', verified: true });
    const inspected = await inspectDiffClusterDom(client, { diff_id: dark.diffId, cluster_id: 1 });
    expect(JSON.stringify(inspected)).toContain('.dark');
  });

  it('round-trips ids with colons in the route and odd mode names', () => {
    for (const ref of [
      { runId: 'run_1', route: '/a:b/c', viewport: 390, browser: 'webkit', mode: '2' },
      { runId: 'run_1', route: '/a:b', viewport: 390, browser: 'webkit', mode: 'high contrast:1' },
      { runId: 'run_1', route: '/', viewport: 390 },
    ]) {
      expect(parseDiffId(diffIdFor(ref.runId, ref))).toEqual(ref);
    }
  });
});

describe('redactSecrets', () => {
  it('leaves ordinary routes and selectors alone', () => {
    for (const text of [
      '/risk-assessment-questionnaire/step-1',
      '.task-list-item-description-wrapper',
      '/help-desk-ticket-management-console',
    ]) {
      expect(redactSecrets(text)).toBe(text);
    }
  });

  it('removes every kind of GitHub token', () => {
    for (const kind of ['p', 's', 'o', 'u', 'r']) {
      expect(redactSecrets(`t=gh${kind}_${'a1'.repeat(18)}`)).not.toContain('a1a1');
    }
  });
});

describe('a comparison with a design in a local report', () => {
  it('is named as one, and has an id of its own', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'frontguard-mcp-design-'));
    try {
      const file = join(dir, 'report.json');
      const page = { route: '/', viewport: 375, browser: 'chromium', mode: 'dark' };
      writeFileSync(file, JSON.stringify({ diffs: [
        { ...page, status: 'changed', diffPercentage: 1 },
        { ...page, status: 'changed', diffPercentage: 99, design: { tolerance: 0.02 } },
      ] }));
      const client = createLocalReportClient(file);
      const { regressions } = await listRegressions(client, { pr_id: 'latest' });
      expect(regressions.map(({ design }) => design)).toEqual([{ tolerance: 0.02 }, undefined]);
      expect(new Set(regressions.map(({ diffId }) => diffId)).size).toBe(2);
      for (const { diffId, design } of regressions) {
        expect(parseDiffId(diffId)).toMatchObject({ route: '/', viewport: 375, browser: 'chromium', mode: 'dark', ...(design ? { design: true } : {}) });
        expect((await getSuggestedFix(client, { diff_id: diffId })).diffId).toBe(diffId);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
