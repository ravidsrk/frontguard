/** A page that forbids inline styles is captured like any other, with its animations stopped. */
import { beforeEach, expect, it } from 'vitest';
import { buildConfig } from '../../src/cli/index.js';
import { runPipeline, updateBaselines } from '../../src/core/pipeline.js';
import { app, quiet, setUp, start } from '../fixtures/page-app.js';

beforeEach(() => {
  start();
  const policy = "default-src 'self'; script-src 'self'";
  app.site = { '/': { text: 'Text', policy }, '/b': { text: 'More', policy } };
  setUp('routes');
});

it('saves and compares it', { timeout: 60_000 }, async () => {
  await updateBaselines(await buildConfig({}), quiet);
  const result = await runPipeline(await buildConfig({}), quiet);
  expect(result.diffs.map(({ status }) => status)).toEqual(['pass', 'pass']);
  expect(result.consoleErrors ?? []).toEqual([]);
});
