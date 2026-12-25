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

it('refuses to save when a selector is wrong, and names it and the page', { timeout: 60_000 }, async () => {
  await expect(update({ markdown: 'p[[' })).rejects.toThrow(/The text of \/b? ?at 400 px in chromium could not be read\. p\[\[: /);
  expect(git('branch', '--list', 'frontguard-baselines')).toBe('');
  await update({});
  const { textSnapshots } = await run({ markdown: 'p[[' });
  expect(textSnapshots!.map(({ status, excerpt }) => [status, excerpt])).toEqual([['error', expect.stringContaining('p[[')], ['error', expect.stringContaining('p[[')]]);
  expect(app.printed.join('\n')).not.toContain('typing mistake');
});
