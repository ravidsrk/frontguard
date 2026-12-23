/**
 * Where a change becomes the new baseline: which page people are sent to, and
 * when they hear that their own machine is not the place for it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { articles } from '../../../../apps/web/src/lib/docs-content.js';
import type { FrontguardConfig, FrontguardPlugin, RunResult } from '../../src/core/types.js';
import { createMonitorPlugin } from '../../src/plugins/monitor.js';
import { APPROVE_ON_GITHUB, approveInCiUrl, differsFromCi, fromAnotherSystem, isCi, setupNote } from '../../src/utils/approve.js';

const system = process.platform;
const on = (platform: NodeJS.Platform): void => {
  Object.defineProperty(process, 'platform', { value: platform });
};
const withPlugins = (plugins: FrontguardPlugin[]): Pick<RunResult, 'config'> => ({ config: { plugins } as FrontguardConfig });
const baselinesDiffer = (...fields: string[]): Pick<RunResult, 'fingerprintCheck'> =>
  ({ fingerprintCheck: { fields, lines: [], missing: false, strictFailure: false } });

beforeEach(() => {
  vi.stubEnv('CI', '');
  vi.stubEnv('GITHUB_ACTIONS', '');
});
afterEach(() => {
  vi.unstubAllEnvs();
  on(system);
});

describe('isCi', () => {
  it.each(['true', '1', 'TRUE', 'yes'])('CI=%s is a CI runner', (value) => {
    vi.stubEnv('CI', value);
    expect(isCi()).toBe(true);
  });

  it.each(['', '0', 'false', ' False ', 'no', 'off'])('CI=%j is not', (value) => {
    vi.stubEnv('CI', value);
    expect(isCi()).toBe(false);
  });
});

describe('approveInCiUrl', () => {
  it('has a page for GitHub, for any other CI and for a live site', () => {
    const anyCi = approveInCiUrl(withPlugins([]));
    vi.stubEnv('GITHUB_ACTIONS', 'true');
    const monitor = createMonitorPlugin({ urls: ['https://example.com/'] });
    const pages = [anyCi, approveInCiUrl(withPlugins([])), approveInCiUrl(withPlugins([monitor]))];
    expect(pages[1]).toBe(APPROVE_ON_GITHUB);

    // The command line prints these, so the headings have to exist.
    expect(new Set(pages).size).toBe(3);
    for (const page of pages) {
      const { origin, pathname, hash } = new URL(page);
      expect(origin).toBe('https://frontguard.dev');
      const article = articles.find(({ id }) => pathname === `/docs/${id}`);
      expect(article?.html, page).toContain(`<h2 id="${hash.slice(1)}">`);
    }
  });
});

describe('differsFromCi', () => {
  it('is true on a Mac or Windows machine, but not on Linux or on a runner', () => {
    for (const platform of ['darwin', 'win32'] as const) {
      on(platform);
      expect(differsFromCi(), platform).toBe(true);
    }
    vi.stubEnv('CI', 'true');
    expect(differsFromCi()).toBe(false);
    vi.stubEnv('CI', '');
    on('linux');
    expect(differsFromCi()).toBe(false);
  });
});

describe('setupNote', () => {
  it('speaks of another system first, then of another browser version', () => {
    expect(setupNote(baselinesDiffer('browser.version', 'os'))?.[0]).toBe('The baselines were made on another operating system.');
    expect(setupNote(baselinesDiffer('browser.version'))?.[0]).toBe('The baselines were made with another version of the browser.');
    expect(setupNote(baselinesDiffer('frontguard'))).toBeUndefined();
    expect(setupNote({})).toBeUndefined();

    expect(fromAnotherSystem(baselinesDiffer('browser.version'))).toBe(false);
    expect(fromAnotherSystem(baselinesDiffer('os'))).toBe(true);
    expect(fromAnotherSystem({})).toBe(false);
  });
});
