/** A page without the element of a text snapshot has no such text. Everything else that goes wrong is still said. */
import { beforeEach, describe, expect, it } from 'vitest';
import { buildConfig } from '../../src/cli/index.js';
import { runPipeline, updateBaselines } from '../../src/core/pipeline.js';
import type { RunResult } from '../../src/core/types.js';
import { createTextSnapshotPlugin, type TextSnapshotConfig } from '../../src/plugins/text-snapshot.js';
import { app, git, quiet, setUp, start } from '../fixtures/page-app.js';

const NOTES = '<p id="notes">first</p>';
const config = async (texts: TextSnapshotConfig) => ({ ...(await buildConfig({})), pageTimeout: 20_000, plugins: [createTextSnapshotPlugin(texts)] });
const update = async (texts: TextSnapshotConfig): Promise<RunResult> => updateBaselines(await config(texts), quiet);
const run = async (texts: TextSnapshotConfig): Promise<RunResult> => runPipeline(await config(texts), quiet);
const files = (): string[] => git('ls-tree', '-r', '--name-only', 'frontguard-baselines').split('\n').filter((file) => /\.(md|json)$/.test(file) && !file.includes('manifest'));
const rows = (result: RunResult): string[] => (result.textSnapshots ?? []).map((row) => `${row.route} ${row.kind} ${row.status}`).sort();

beforeEach(() => {
  start();
  app.site = { '/': { text: NOTES }, '/b': {} };
  setUp('routes');
});

describe('a page without the element', () => {
  it('has no text, and the other pages are saved and compared', { timeout: 60_000 }, async () => {
    const began = Date.now();
    const result = await update({ markdown: '#notes', json: '#notes' });
    expect(Date.now() - began).toBeLessThan(15_000);
    expect(result.savedBaselines?.saved).toBe(2);
    expect(rows(result)).toEqual(['/ json new', '/ markdown new']);
    expect(result.savedTexts).toEqual({ saved: 2, replaced: 0, unchanged: 0 });
    expect(files()).toHaveLength(2);
    expect(rows(await run({ markdown: '#notes' }))).toEqual(['/ markdown match']);
    expect(app.printed.join('\n')).not.toContain('typing mistake');
    const told = app.printed.filter((line) => line.includes('No text of #notes is saved for /b, because'));
    expect(told).toHaveLength(1);
  });

  it('is a change when it had one, until that is saved', { timeout: 60_000 }, async () => {
    await update({ markdown: '#notes' });
    app.site!['/'] = {};
    app.site!['/b'] = { text: NOTES };
    const result = await run({ markdown: '#notes' });
    expect(rows(result)).toEqual(['/ markdown mismatch', '/b markdown new']);
    expect(result.textSnapshots!.find(({ route }) => route === '/')!.excerpt).toBe('was first now nothing, because the page has no #notes');
    expect(rows(await update({ markdown: '#notes' }))).toEqual(['/ markdown replaced', '/b markdown new']);
    expect(rows(await run({ markdown: '#notes' }))).toEqual(['/ markdown match', '/b markdown match']);
    app.site!['/'] = { text: NOTES };
    const back = await run({ markdown: '#notes' });
    expect(back.textSnapshots!.find(({ route }) => route === '/')!.excerpt).toBe('was nothing now first');
    expect(rows(await run({ markdown: '#notes' }))).toEqual(['/ markdown mismatch', '/b markdown match']);
  });
});

it('warns once about a selector that is on no page', { timeout: 60_000 }, async () => {
  const result = await update({ markdown: '#ntoes', json: '#notes' });
  expect(result.savedBaselines?.saved).toBe(2);
  const told = app.printed.filter((line) => line.includes('typing mistake'));
  expect(told).toHaveLength(1);
  expect(told[0]).toContain('#ntoes');
});

it('does not take a selector for a mistake when a text was saved for it, or when not every page was checked', { timeout: 90_000 }, async () => {
  await update({ markdown: '#notes' });
  app.site!['/'] = {};
  expect(rows(await run({ markdown: '#notes' }))).toEqual(['/ markdown mismatch']);
  await update({ markdown: '#notes' });
  expect(rows(await run({ markdown: '#notes' }))).toEqual(['/ markdown match']);
  const some = { ...(await buildConfig({ routes: '/b' })), pageTimeout: 20_000, plugins: [createTextSnapshotPlugin({ markdown: '#ntoes' })] };
  await runPipeline(some, quiet);
  expect(app.printed.join('\n')).not.toContain('typing mistake');
  await updateBaselines(some, quiet);
  expect(app.printed.join('\n')).not.toContain('typing mistake');
  expect(app.printed.join('\n')).toContain('No text of #ntoes is saved for /b, because');
  expect(rows(await run({ markdown: '#ntoes' }))).toEqual(['/ markdown match']);
  expect(app.printed.join('\n')).not.toContain('typing mistake');
});

it('refuses to save when a selector is wrong, and names it and the page', { timeout: 60_000 }, async () => {
  await expect(update({ markdown: 'p[[' })).rejects.toThrow(/The text of \/b? ?at 400 px in chromium could not be read\. p\[\[: /);
  expect(git('branch', '--list', 'frontguard-baselines')).toBe('');
  await update({});
  const { textSnapshots } = await run({ markdown: 'p[[' });
  expect(textSnapshots!.map(({ status, excerpt }) => [status, excerpt])).toEqual([['error', expect.stringContaining('p[[')], ['error', expect.stringContaining('p[[')]]);
  expect(app.printed.join('\n')).not.toContain('typing mistake');
});

// R-1289
it('leaves what ignore hides out of the texts too', { timeout: 60_000 }, async () => {
  const changing = (n: number) => ({ text: `<div id="notes">a<b class="live">${n}<i>${n}</i></b>b</div>` });
  const all = async () => ({ ...(await config({ markdown: '#notes' })), ignore: [{ selector: 'body .live' }] });
  app.site!['/'] = changing(1);
  await updateBaselines(await all(), quiet);
  app.site!['/'] = changing(2);
  expect(rows(await runPipeline(await all(), quiet))).toEqual(['/ markdown match']);
});

// R-973
it('leaves an element of ignore out of the accessibility tree, and not out of a text that names it', { timeout: 60_000 }, async () => {
  const changing = (n: number) => ({ text: `<div class="live"><p id="notes">note ${n}</p></div><p>rest</p>` });
  const all = async () => ({ ...(await config({ aria: true, markdown: '#notes' })), ignore: [{ selector: '.live' }] });
  app.site!['/'] = changing(1);
  await updateBaselines(await all(), quiet);
  app.site!['/'] = changing(2);
  const result = await runPipeline(await all(), quiet);
  expect(rows(result)).toEqual(['/ aria match', '/ markdown mismatch', '/b aria match']);
});
