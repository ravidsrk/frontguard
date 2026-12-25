/** Layouts change with the window measured in text, so that larger text gets the layout of a smaller screen. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

it.each([
  'apps/web/src/styles.css',
  'packages/cloud-api/src/dashboard/styles.ts',
  'packages/cli/src/report/assets/report.css',
  'packages/cli/src/report/assets/report.client.js',
])('%s measures windows in em', (file) => {
  const source = readFileSync(path.join(repoRoot, file), 'utf8');
  const queries = source.match(/@media[^{]*|matchMedia\([^)]*\)/g) ?? [];
  expect(queries.length).toBeGreaterThan(0);
  expect(queries.filter((query) => /\d(?:px|rem)/.test(query))).toEqual([]);
});
