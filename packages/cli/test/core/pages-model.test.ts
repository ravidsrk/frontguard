/**
 * Random apps, changes, settings and branches against two rules:
 * - A page with a baseline that is not as it was never goes unsaid.
 * - A page that only a secret tells from others is never taken for a new one when its name changes.
 * - `prune-baselines` never removes the baseline of a page that still answers, or of another branch.
 *
 * A failure names its seed. `FRONTGUARD_MODEL_SEEDS=1-200` runs others.
 */
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runPruneBaselines } from '../../src/cli/prune-baselines.js';
import { updateBaselines } from '../../src/core/pipeline.js';
import { isExcluded } from '../../src/discovery/crawler.js';
import { nameWithoutHash, routeNames } from '../../src/discovery/page-names.js';
import { pageUrl } from '../../src/discovery/story-url.js';
import { app, git, load, quiet, run, save, start, type SitePage } from '../fixtures/page-app.js';
import { writeFiles } from '../fixtures/helpers.js';

const [first = 1, last = 3] = (process.env.FRONTGUARD_MODEL_SEEDS ?? '').split('-').filter(Boolean).map(Number);
const seeds = Array.from({ length: last - first + 1 }, (_, i) => first + i);
const PATHS = ['/a', '/b', '/docs', '/docs/x', '/docs/y', '/admin/z', '/shop', '/shop/one'];

/** Mulberry32. */
function chance(seed: number) {
  const next = (): number => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const is = (share: number): boolean => next() < share;
  const some = <T>(all: readonly T[], share: number): T[] => all.filter(() => is(share));
  const one = <T>(all: readonly T[]): T => all[Math.floor(next() * all.length)]!;
  return { is, some, one };
}

const site = (): Record<string, SitePage> => app.site!;
const manifestPages = (): string[] => {
  try {
    return Object.keys((JSON.parse(git('show', 'frontguard-baselines:manifest.json')) as { routes: object }).routes);
  } catch {
    return [];
  }
};

/** What a browser gets for a page: its status and what it shows. */
function answer(page: string, baseUrl: string): string {
  let path = new URL(pageUrl(baseUrl, page, 'crawl')).pathname;
  for (let hops = 0; hops < 10; hops++) {
    const found = site()[path];
    if (!found) return '404';
    if (!found.to) return `${found.status ?? 200} ${found.text ?? path}`;
    path = found.to;
  }
  return 'loop';
}
const isFine = (page: string, baseUrl: string): boolean => answer(page, baseUrl).startsWith('200');

describe('random lists of pages with secrets', () => {
  it.each(seeds)('seed %i', async (seed) => {
    const { some, one } = chance(seed);
    const tokens = ['t1', 't2', 't3'];
    const all = ['/a', '/invite', ...['/invite', '/a'].flatMap((path) => tokens.map((token) => `${path}?token=${token}`))];
    app.site = { '/': {}, ...Object.fromEntries(all.map((path) => [path, { text: path }])) };
    const list = (): string[] => {
      const routes = ['/', ...some(all, 0.4)];
      writeFiles(app.dir, { 'frontguard.config.json': JSON.stringify({ baseUrl: app.baseUrl, viewports: [400], browsers: ['chromium'], routes }) });
      git('add', '-A');
      git('commit', '-qm', 'list', '--allow-empty');
      return routes;
    };
    start();
    const before = list();
    await save('routes');
    const names = manifestPages();
    const after = list();
    const changed = one(all);
    app.site[changed] = { text: `CHANGED ${changed} CHANGED` };
    const context = JSON.stringify({ seed, before, after, changed });
    const result = await run('routes');
    const namesNow = routeNames(after, app.baseUrl);
    for (const [i, page] of after.entries()) {
      const { status, error } = result.diffs.find(({ route }) => route.path === namesNow[i])!;
      const isOrphaned = names.some((name) => nameWithoutHash(name) === nameWithoutHash(namesNow[i]!) && !namesNow.includes(name));
      if (before.includes(page) && (page === changed || !names.includes(namesNow[i]!))) expect(status, `${page} ${context}`).toMatch(/regression|changed|error/);
      if (page.includes('?') && isOrphaned) expect(status, `${page} ${context}`).not.toBe('new');
      if (before.includes(page) && page !== changed && names.includes(namesNow[i]!)) expect(status, `${page} ${error} ${context}`).toBe('pass');
    }
    await save('routes');
    expect((await run('routes')).exit, context).toBe(0);
  }, 90_000);
});

describe('random apps', () => {
  it.each(seeds)('seed %i', async (seed) => {
    const { is, some, one } = chance(seed);
    const isByFiles = is(0.3);
    const settings: Record<string, unknown> & { baseUrl: string } = {
      baseUrl: app.baseUrl, viewports: [400], browsers: ['chromium'], pageTimeout: 1500, workers: 4,
    };
    const writeSettings = (): void => {
      settings.baseUrl = !isByFiles && is(0.3) ? `${app.baseUrl}/docs` : app.baseUrl;
      settings.onlyChanged = is(0.5);
      const exclude = is(0.3) ? [one(['/admin/**', '/b', '/shop/**'])] : undefined;
      if (isByFiles) return;
      settings.discover = { startUrl: is(0.2) ? '/shop' : settings.baseUrl === app.baseUrl ? '/' : '/docs', maxRoutes: is(0.3) ? 3 : 50, ...(exclude ? { exclude } : {}) };
    };
    const excluded = (page: string): boolean =>
      !isByFiles && isExcluded(pageUrl(settings.baseUrl, page, 'crawl'), (settings.discover as { exclude?: string[] }).exclude ?? []);
    const commit = (what: string): void => {
      if (isByFiles || settings.onlyChanged) {
        rmSync(join(app.dir, 'app'), { recursive: true, force: true });
        // At times nobody has written down a change, such as one of the data.
        const files = Object.entries(site()).filter(([, { to, text }]) => !to && (!text?.startsWith('CHANGED') || is(0.7)));
        writeFiles(app.dir, { 'package.json': '{"dependencies":{"next":"15","react":"19"}}', 'app/layout.tsx': 'export default 1', ...Object.fromEntries(files.map(([path, { text = '' }]) => [`app${path === '/' ? '' : path}/page.tsx`, `export default ${JSON.stringify(text)};`])) });
      }
      writeFiles(app.dir, { 'frontguard.config.json': JSON.stringify(settings) });
      git('add', '-A');
      git('commit', '-qm', what, '--allow-empty');
    };
    const newPage = (path: string): SitePage => {
      if (is(0.12)) return { to: one(PATHS) };
      const links = some(PATHS, 0.35).map((link) => (is(0.1) ? `${link}?token=t0ken${seed}` : link));
      return { links, text: path, ...(is(0.08) ? { status: one([404, 500]) } : {}) };
    };
    const newSite = (paths: string[]): Record<string, SitePage> => ({
      '/': is(0.15) ? { to: one(paths) } : { links: some(PATHS, 0.6), text: 'Home' },
      ...Object.fromEntries(paths.map((path) => [path, newPage(path)])),
    });
    /** What each page showed when its baseline was saved. */
    const saved = new Map<string, string>();
    const saveAll = async (): Promise<void> => {
      if (!isFine('/', settings.baseUrl)) return;
      const config = await load('crawl');
      const before = new Map(saved);
      const result = await updateBaselines(config, quiet).catch(() => undefined);
      for (const { route } of result?.diffs ?? []) if (isFine(route.path, settings.baseUrl)) saved.set(route.path, answer(route.path, settings.baseUrl));
      for (const page of before.keys()) expect(manifestPages(), `a save lost ${page}`).toContain(page);
    };

    start();
    git('checkout', '-qb', 'main');
    app.site = newSite(some(PATHS, 0.8));
    writeSettings();
    commit('main');
    await saveAll();

    let onFeat: string[] = [];
    if (is(0.4)) {
      const main = structuredClone(site());
      const before = new Set(manifestPages());
      git('checkout', '-qb', 'feat');
      for (const path of ['/new', '/docs/new']) site()[path] = { text: path };
      site()['/']!.links?.push('/new', '/docs/new');
      commit('feat');
      await saveAll();
      git('checkout', '-q', 'main');
      if (is(0.4)) git('merge', '-q', '--squash', 'feat');
      else {
        onFeat = manifestPages().filter((page) => !before.has(page));
        app.site = main;
      }
    }

    // Something changes: pages, links, answers, and at times the settings.
    git('checkout', '-qB', 'work');
    for (const path of some(Object.keys(site()), 0.35)) {
      const page = site()[path]!;
      const kind = one(['gone', 'status', 'text', 'links', 'redirect']);
      if (kind === 'gone' && path !== '/') delete site()[path];
      else if (kind === 'status' && path !== '/') page.status = one([404, 410, 500]);
      else if (kind === 'text') page.text = `CHANGED ${path} CHANGED`;
      else if (kind === 'links') page.links = some(PATHS, 0.2);
      else if (kind === 'redirect') Object.assign(page, { to: one(Object.keys(site()).filter((other) => other !== path)) });
    }
    if (is(0.3)) writeSettings();
    commit('work');
    const context = (): string => `seed ${seed}: ${JSON.stringify({ isByFiles, settings, site: site(), saved: [...saved], onFeat }, null, 1)}`;

    const result = await run('crawl').catch((error: Error) => error);
    // A run that fails as a whole says so.
    if (!(result instanceof Error)) {
      const said = new Set([...(result.notChecked ?? []), ...result.diffs.filter(({ status }) => status !== 'pass').map(({ route }) => route.path)]);
      for (const [page, before] of saved) {
        if (answer(page, settings.baseUrl) === before || excluded(page)) continue;
        expect([...said], `${page} is not as it was. ${context()}`).toContain(page);
      }
    }

    const all = manifestPages();
    const lines: string[] = [];
    const exit = await runPruneBaselines({ cwd: app.dir, apply: true, confirmGone: is(0.5), stdout: (text) => lines.push(text) });
    const left = manifestPages();
    for (const page of all.filter((name) => !left.includes(name))) {
      const why = `prune removed ${page}: ${lines.join('\n')} ${context()}`;
      expect(exit, why).toBe(0);
      expect(onFeat, why).not.toContain(page);
      if (!excluded(page)) expect(answer(page, settings.baseUrl), why).toMatch(/^4(04|10)/);
    }
  }, 90_000);
});
