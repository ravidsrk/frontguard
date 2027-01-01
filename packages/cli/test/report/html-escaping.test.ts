/** Nothing from a page, a config, a branch name or a model becomes markup in the report. */
import { describe, expect, it } from 'vitest';
import type { RunResult } from '../../src/core/types.js';
import { HTMLReporter } from '../../src/report/html.js';

const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const cluster = { id: 1, bbox: { x: 0, y: 0, width: 1, height: 1 }, rawDiffPixels: 1, area: 1, density: 1, centroid: { x: 0, y: 0 }, targetSelector: 'button.pay', chromaSSIM: 0, cwSSIM: 0 };
const place = { route: '/a', viewport: 390, browser: 'chromium' };

/** A run with something in every part of the report. */
const run = (): RunResult => ({
  summary: { total: 5, passed: 1, regressions: 1, warnings: 1, newPages: 1, errors: 1 },
  diffs: [
    {
      route: { path: '/a', label: 'A' }, viewport: 390, browser: 'chromium', mode: 'dark', status: 'regression', diffPercentage: 12,
      baselineImage: image, currentImage: image, diffImage: image, clusters: [cluster], dimensionNote: 'The page got longer.',
      aiAnalysis: { classification: 'regression', severity: 'critical', explanation: 'The button vanished.', confidence: 0.9 },
      suggestedFix: { explanation: 'A variable is missing.', target: 'button.pay', patch: 'button { color: red }', confidence: 0.8, category: 'color', patternId: 'abc' },
    },
    { route: { path: '/b' }, viewport: 390, browser: 'chromium', status: 'error', diffPercentage: 0, error: 'net::ERR_FAILED' },
    { route: { path: '/c' }, viewport: 390, browser: 'chromium', status: 'new', diffPercentage: 0, currentImage: image },
    { route: { path: '/a' }, viewport: 390, browser: 'chromium', mode: 'dark', status: 'changed', diffPercentage: 40, design: { tolerance: 0.05 }, baselineImage: image, currentImage: image, diffImage: image },
    { route: { path: '/d' }, viewport: 390, browser: 'chromium', status: 'pass', diffPercentage: 0 },
  ],
  timing: { discovery: 1, render: 1, compare: 1, ai: 0, total: 3 },
  config: { baseUrl: 'http://localhost:3000', threshold: 0.1, maxHeight: 5000, outputDir: 'x' },
  notChecked: ['/e', '/f', '/g'],
  notCheckedReasons: { '/e': 'its baseline was saved on branch feat', '/f': 'its baseline was saved on branch feat', '/g': 'the app answered HTTP 404' },
  accessibilityFailure: '1 violation: color-contrast',
  fingerprintCheck: { fields: ['browser'], lines: ['browser: chromium 140 to 141'] },
  accessibility: [{ route: '/a', viewport: 390, passes: 1, incomplete: 0, violations: [{ id: 'color-contrast', impact: 'serious', description: 'd', help: 'Not enough contrast', helpUrl: 'https://example.com', nodes: [{ target: ['a.b'], html: '<a>' }] }] }],
  perf: [{ route: '/a', viewport: 390, metrics: {}, violations: [{ metric: 'lcp', actual: 2, budget: 1, unit: 'ms' }], regressions: [{ metric: 'pageWeight', previous: 1, current: 2, unit: 'bytes', deltaPct: 100 }] }],
  thirdPartyScripts: [{ route: '/a', viewport: 390, added: ['https://new.example'], removed: ['https://old.example'], current: [] }],
  horizontalOverflow: [{ ...place, flagged: true, scrollWidth: 400, innerWidth: 390, elements: [{ selector: 'main', overflowPx: 10 }] }],
  textSnapshots: [{ ...place, kind: 'aria', status: 'mismatch', excerpt: 'was a now b' }],
}) as unknown as RunResult;

const PAYLOAD = `"'><svg/onload=evil()>`;

/** One copy of `value` for each text in it, with the payload behind that text. */
function* poisoned(value: unknown, path = ''): Generator<[string, unknown]> {
  if (typeof value === 'string') yield [path, value + PAYLOAD];
  if (typeof value !== 'object' || value === null || Buffer.isBuffer(value)) return;
  for (const key of Object.keys(value)) {
    const copy = (change: Record<string, unknown>): unknown => (Array.isArray(value) ? Object.assign([...value], change) : { ...value, ...change });
    for (const [where, changed] of poisoned((value as Record<string, unknown>)[key], `${path}.${key}`)) yield [where, copy({ [key]: changed })];
  }
}

describe('text in the HTML report', () => {
  const cases = [...poisoned(run())];

  it('covers the texts of a run', () => {
    expect(cases.length).toBeGreaterThan(50);
  });

  it.each(cases)('escapes %s', (_path, result) => {
    // A status that no version writes may stop the report, but may not get into it.
    let html = '';
    try { html = new HTMLReporter().generateReport(result as RunResult); } catch { return; }
    expect(html).not.toContain('<svg/onload');
  });

  it('escapes a reason that several pages share', () => {
    const reason = `its baseline was saved on branch fix/${PAYLOAD}`;
    const html = new HTMLReporter().generateReport({ ...run(), notChecked: ['/e', '/f'], notCheckedReasons: { '/e': reason, '/f': reason } });
    expect(html).toContain('<strong>2 pages not checked</strong>, each because its baseline');
    expect(html).not.toContain('<svg/onload');
  });

  it('escapes a judged run', () => {
    const judged = { ...run(), diffs: [], judgements: [{ route: { path: `/a${PAYLOAD}` }, viewport: 390, browser: `chromium${PAYLOAD}`, pass: false, confidence: 0.8, issues: [{ severity: `warning${PAYLOAD}`, category: `contrast${PAYLOAD}`, description: `Hard to read${PAYLOAD}`, suggestion: `Darker${PAYLOAD}` }] }] };
    expect(new HTMLReporter().generateReport(judged as unknown as RunResult)).not.toContain('<svg/onload');
  });
});
