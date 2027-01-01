import { afterEach, expect, it, vi } from 'vitest';
import * as plugins from '../../src/plugins/index.js';
import { createMonitorPlugin } from '../../src/plugins/monitor.js';
import { logger } from '../../src/utils/logger.js';

afterEach(() => vi.restoreAllMocks());

// R-1006
it.each([
  ['Accessibility plugin', () => plugins.createAccessibilityPlugin({ failOnViolations: true } as never), 'failOnViolations'],
  ['Performance budget plugin', () => plugins.createPerfBudgetPlugin({ budgets: {}, failOnExceed: true } as never), 'failOnExceed'],
  ['Performance budget plugin, budgets', () => plugins.createPerfBudgetPlugin({ budgets: { LCP: 1 } } as never), 'LCP'],
  ['Figma plugin', () => plugins.createFigmaPlugin({ fileKey: 'k', pages: { '/': '1:2' }, accessToken: 't', tolerence: 1 } as never), 'tolerence'],
  ['Text snapshot plugin', () => plugins.createTextSnapshotPlugin({ Aria: true } as never), 'Aria'],
  ['Third-party script plugin', () => plugins.createThirdPartyScriptPlugin({ dir: 'x' } as never), 'dir'],
  ['Monitor plugin, alerts', () => createMonitorPlugin({ urls: [], alerts: { slack: 'x' } } as never), 'slack'],
])('%s names an option that it does not have', (name, make, option) => {
  const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
  make();
  expect(warn.mock.calls.flat()).toEqual([expect.stringMatching(`^${name}: unknown option\\(s\\): ${option}\\. Supported options: `)]);
});
