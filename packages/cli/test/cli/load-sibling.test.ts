/** Parts of the CLI that load from a file of their own. */
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { loadSibling } from '../../src/cli/load-sibling.js';
import { getLogLevel, setLogLevel } from '../../src/utils/logger.js';

it('finds the smart filter in the source, and the build has a file for it', async () => {
  const { smartFilter } = await loadSibling<typeof import('../../src/graph/filter.js')>('smart-filter', 'graph/filter');
  expect(typeof smartFilter).toBe('function');
  const build = readFileSync(new URL('../../tsup.config.ts', import.meta.url), 'utf-8');
  expect(build).toContain("'smart-filter': 'src/graph/filter.ts'");
});

it('says which module it did not find', async () => {
  await expect(loadSibling('no-such-module')).rejects.toThrow('Could not load the module no-such-module');
});

it('shares the log level with a bundle that has its own copy of the logger', async () => {
  const before = getLogLevel();
  vi.resetModules();
  const copy = await import('../../src/utils/logger.js');
  try {
    copy.setLogLevel('error');
    expect(getLogLevel()).toBe('error');
  } finally {
    setLogLevel(before);
  }
});
