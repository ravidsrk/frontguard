/** A comparison with a design is named as one everywhere, is never a baseline, and stays on this machine. */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runPipeline } from '../../src/core/pipeline.js';
import type { DiffResult, FrontguardPlugin, RunResult } from '../../src/core/types.js';
import { createFigmaPlugin } from '../../src/plugins/figma.js';
import { applyAlertThreshold, createMonitorPlugin } from '../../src/plugins/monitor.js';
import { createPerfBudgetPlugin } from '../../src/plugins/perf-budgets.js';
import { ConsoleReporter } from '../../src/report/console.js';
import { HTMLReporter } from '../../src/report/html.js';
import { JSONReporter } from '../../src/report/json.js';
import { renderComment } from '../../src/report/pr-comment.js';
import { resultExitCode, verdictNote } from '../../src/report/verdict.js';
import { app, git, load, quiet, save, setUp, start } from '../fixtures/page-app.js';
import { createTestPng } from '../fixtures/helpers.js';

/** What went to the model. */
const asked: string[] = [];
const realFetch = globalThis.fetch;

beforeEach(() => {
  start();
  asked.length = 0;
  const design = createTestPng(400, 300, 0, 255, 0);
  vi.stubEnv('FRONTGUARD_OPENAI_KEY', 'key');
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('https://api.figma.com/')) return Response.json({ err: null, images: { '1:2': 'https://figma.example/a.png' } });
    if (url === 'https://figma.example/a.png') return new Response(new Uint8Array(design));
    if (url.startsWith('https://api.openai.com/')) {
      asked.push(String(init?.body));
      return new Response('{"error":{"message":"no"}}', { status: 400 });
    }
    return realFetch(input, init);
  });
});
afterEach(() => vi.unstubAllGlobals());

const figma = (): FrontguardPlugin => createFigmaPlugin({ fileKey: 'abc', accessToken: 'figd_x', pages: { '/': '1:2' }, tolerance: 0.02 });

async function run(extra: object = {}, plugins: FrontguardPlugin[] = [figma()]): Promise<RunResult> {
  const config = await load('crawl');
  return runPipeline(Object.assign(config, { plugins, outputDir: join(app.dir, 'report') }, extra), new HTMLReporter(quiet));
}

function terminal(result: RunResult): string {
  const lines: string[] = [];
  const log = vi.spyOn(console, 'log').mockImplementation((...args) => void lines.push(args.join(' ')));
  void new ConsoleReporter().onComplete(result);
  log.mockRestore();
  return lines.join('\n').replace(/\u001b\[[0-9;]*m/g, '');
}

describe('a page with a design', () => {
  beforeEach(async () => {
    app.site = { '/': { links: ['/b'] }, '/b': {} };
    setUp('crawl', { ai: { provider: 'openai', maxCalls: 5 } });
    await save('crawl');
  });

  it('is named as a design in the terminal, the report, the comment and the JSON', async () => {
    const result = await run();
    expect(resultExitCode(result)).toBe(0);
    expect(result.diffs.find(({ design }) => design)).toMatchObject({ status: 'changed', design: { tolerance: 0.02 } });

    const text = terminal(result);
    expect(text).toMatch(/^ {2}\/ {2,}✓/m);
    expect(text).toMatch(/^ {2}\/ \(design\) +⚠/m);
    expect(text).toMatch(/DIFFERENT FROM THE DESIGN \(1\)\n\n {4}\/ @ 400px \(design\)\n {4}[\d.]+% of pixels differ from the design \(tolerance 2%\)/);
    expect(text).not.toContain('WARNINGS');
    expect(text).toContain('2 passed · 1 of 1 design differs');

    const html = readFileSync(join(app.dir, 'report/report.html'), 'utf8');
    const shot = /<article class="shot[^>]*data-label="\/ at 400 px, design"[\s\S]*?<\/article>/.exec(html)![0];
    expect(shot).toContain('<figcaption>Design</figcaption>');
    expect(shot).toContain('of pixels differ from the design.</strong> The tolerance is 2%.');
    expect(shot.replace(/(?:pane-|_)baseline/g, '')).not.toMatch(/baseline/i);
    expect(html).toContain('Different from the design (1)');
    expect(html).not.toContain('Changed, but passed');
    expect(verdictNote(result)).toBe('All 2 shots match their baselines. 1 of 1 shot with a design differs from it. That does not fail the run.');

    const picture = 'https://pictures.example/a.png';
    const comment = renderComment({ ...result, diffs: result.diffs.map((diff) => (diff.design ? { ...diff, baselineImageUrl: picture, currentImageUrl: picture } : diff)) });
    expect(comment).toMatch(/\| `\/`, design \| ⚠.* \| The tolerance for the design is 2% \|/);
    expect(comment).toContain('<th>Design</th>');
    expect(comment).not.toContain('<th>Baseline</th>');

    let json = '';
    new JSONReporter((out) => (json = out)).onComplete(result);
    const rows = (JSON.parse(json) as { diffs: { route: string; design?: object }[] }).diffs;
    expect(rows.filter(({ design }) => design)).toMatchObject([{ route: '/', design: { tolerance: 0.02 } }]);
  });

  it('is never saved as a baseline, also when its page is monitored', async () => {
    const before = git('rev-parse', 'frontguard-baselines');
    const monitored: FrontguardPlugin = { name: 'x', afterDiscover: (routes) => routes.map((route) => ({ ...route, discoveredVia: 'monitor', path: `${app.baseUrl}${route.path}` })) };
    for (const plugins of [[figma()], [createFigmaPlugin({ fileKey: 'abc', accessToken: 'x', pages: { [`${app.baseUrl}/`]: '1:2' } }), monitored]]) {
      const result = await run({}, plugins);
      expect(result.diffs.filter(({ design }) => design)).toHaveLength(1);
      const { shots } = JSON.parse(readFileSync(join(app.dir, 'report/review.json'), 'utf8')) as { shots: { status: string }[] };
      expect(shots).toHaveLength(2);
      expect(shots.map(({ status }) => status)).not.toContain('changed');
    }
    // The pictures of a page after its design keep their names.
    app.site!['/']!.text = 'Changed '.repeat(60);
    await run();
    const { shots } = JSON.parse(readFileSync(join(app.dir, 'report/review.json'), 'utf8')) as { shots: { current?: string }[] };
    for (const { current } of shots) if (current) expect(existsSync(join(app.dir, 'report', current)), current).toBe(true);
    expect(readdirSync(join(app.dir, 'report/images')).filter((name) => /_baseline/.test(name))).toHaveLength(2);
    expect(git('rev-parse', 'frontguard-baselines')).toBe(before);
  });

  it('does not go to the model, and takes no call from the changed pages', async () => {
    app.site!['/b']!.text = 'Changed '.repeat(60);
    const result = await run();
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('/b');
    expect(result.diffs.find(({ design }) => design)).not.toHaveProperty('aiError');
  });

  it('is one page for the plugin with budgets, whatever the order of the plugins', async () => {
    const budgets = createPerfBudgetPlugin({ budgets: { lcp: 1 } } as never);
    for (const plugins of [[figma(), budgets], [budgets, figma()]]) {
      const { perf = [] } = await run({ ai: undefined }, plugins);
      expect(perf.map(({ route }) => route).sort()).toEqual(['/', '/b']);
    }
  });
});

it('is no alert of a monitor', async () => {
  const page: DiffResult = { route: { path: 'https://a.example/' }, viewport: 400, browser: 'chromium', status: 'pass', diffPercentage: 0 };
  const design: DiffResult = { ...page, status: 'changed', diffPercentage: 90, design: { tolerance: 0.05 } };
  applyAlertThreshold([design], 0.05);
  expect(design.status).toBe('changed');
  const plugin = createMonitorPlugin({ urls: [page.route.path] });
  const ctx = { metadata: new Map(), logger: undefined, config: {} } as never;
  await plugin.afterCompare!([page, design], ctx);
  expect((ctx as { metadata: Map<string, unknown[]> }).metadata.get('monitor:alerts')).toEqual([]);
});
