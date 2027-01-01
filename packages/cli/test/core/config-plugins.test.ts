import { describe, expect, it } from 'vitest';
import { configSchema } from '../../src/core/config.js';
import * as exported from '../../src/plugins/index.js';
import { createAccessibilityPlugin } from '../../src/plugins/accessibility.js';

const read = (plugins: unknown[]) => configSchema.safeParse({ version: 1, baseUrl: 'http://localhost:3000', plugins });

// R-1393
describe('plugins in the config', () => {
  it.each([
    [createAccessibilityPlugin, 'is a function, not a plugin. Call it: createAccessibilityPlugin()'],
    ['perf-budgets', 'is the text "perf-budgets", not a plugin. Import the plugin in frontguard.config.ts'],
    [Promise.resolve({ name: 'x' }), 'is a promise, not a plugin. Write await'],
    [{}, 'is not a plugin: it has no name'],
    [undefined, 'is empty. To leave a plugin out, write false'],
    [null, 'is empty. To leave a plugin out, write false'],
    ['', 'is empty. To leave a plugin out, write false'],
    [[createAccessibilityPlugin()], 'is not a plugin: it has no name'],
  ])('stops at %s, which would leave its check out', (entry, message) => {
    const issue = read([createAccessibilityPlugin(), entry]).error?.issues[0];
    expect(issue?.path).toEqual(['plugins', 1]);
    expect(issue?.message).toContain(message);
  });

  it('names a function that exists', () => {
    const said = read(['a11y']).error?.issues[0]?.message.match(/such as (\w+)\(\)/)?.[1];
    expect(Object.keys(exported)).toContain(said);
  });

  it('keeps plugins as they are, and leaves out one that a condition switched off', () => {
    const plugin = createAccessibilityPlugin();
    expect(read([false, plugin]).data?.plugins).toEqual([plugin]);
    expect(read([plugin]).data?.plugins?.[0]).toBe(plugin);
  });
});

it('refuses an empty login file, which would check the pages signed out', () => {
  const issue = configSchema.safeParse({ version: 1, baseUrl: 'http://localhost:3000', auth: { storageState: '' } }).error?.issues[0];
  expect(issue?.message).toContain('auth.storageState is empty');
});
