import { describe, expect, it } from 'vitest';
import { configSchema } from '../../src/core/config.js';
import { createAccessibilityPlugin } from '../../src/plugins/accessibility.js';

const read = (plugins: unknown[]) => configSchema.safeParse({ version: 1, baseUrl: 'http://localhost:3000', plugins });

// R-1393
describe('plugins in the config', () => {
  it.each([
    [createAccessibilityPlugin, 'is a function, not a plugin. Call it: createAccessibilityPlugin()'],
    ['perf-budgets', 'is the text "perf-budgets", not a plugin. Import the plugin in frontguard.config.ts'],
    [Promise.resolve({ name: 'x' }), 'is a promise, not a plugin. Write await'],
    [{}, 'is not a plugin: it has no name'],
    [undefined, 'is not a plugin: it has no name'],
    [[createAccessibilityPlugin()], 'is not a plugin: it has no name'],
  ])('stops at %s, which would leave its check out', (entry, message) => {
    const issue = read([createAccessibilityPlugin(), entry]).error?.issues[0];
    expect(issue?.path).toEqual(['plugins', 1]);
    expect(issue?.message).toContain(message);
  });

  it('keeps plugins as they are, and leaves out one that a condition switched off', () => {
    const plugin = createAccessibilityPlugin();
    expect(read([false, plugin]).data?.plugins).toEqual([plugin]);
    expect(read([plugin]).data?.plugins?.[0]).toBe(plugin);
  });
});
