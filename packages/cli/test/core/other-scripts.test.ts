/** Pages with letters outside ASCII: one name however they are found, a file of their own, and never the picture of another page. */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { runPruneBaselines } from '../../src/cli/prune-baselines.js';
import { readableName } from '../../src/discovery/story-url.js';
import { baselineStoragePath } from '../../src/storage/baseline-path.js';
import { app, git, run, save, setUp, start, statusOf } from '../fixtures/page-app.js';

const enc = encodeURI;
const pages = (): string[] => Object.keys(JSON.parse(git('show', 'frontguard-baselines:manifest.json')).routes).sort();
const files = (): string[] => git('ls-tree', '-r', '--name-only', 'frontguard-baselines').split('\n').filter((name) => name.endsWith('.png'));
const prune = (): Promise<number> => runPruneBaselines({ cwd: app.dir, apply: true, stdout: () => {} });

/** Changes the baselines into those of an older version, which had other names for `from`. */
function asSavedBefore(from: string, name: string, folder: string): void {
  const tree = join(app.dir, '..', `${app.dir.split('/').pop()}-wt`);
  git('worktree', 'add', '-q', tree, 'frontguard-baselines');
  const manifest = JSON.parse(readFileSync(join(tree, 'manifest.json'), 'utf8'));
  manifest.routes[name] = manifest.routes[from];
  if (name !== from) delete manifest.routes[from];
  writeFileSync(join(tree, 'manifest.json'), JSON.stringify(manifest));
  const target = join(tree, `baselines/${folder}/400/chromium.png`);
  mkdirSync(dirname(target), { recursive: true });
  renameSync(join(tree, baselineStoragePath(from, 400, 'chromium')), target);
  git('-C', tree, 'add', '-A');
  git('-C', tree, 'commit', '-qm', 'old');
  git('worktree', 'remove', '--force', tree);
}

it.each([
  ['/%C3%BCber', '/über'],
  ['/%c3%bcber', '/über'],
  ['/case studies', '/case%20studies'],
  ['/%E8%A3%BD%E5%93%81?q=%C3%A9', '/製品?q=é'],
  ['/a%2Fb%3F%25', '/a%2Fb%3F%25'],
  ['/a%E2%80%AEb', '/a%E2%80%AEb'],
  ['/a\u202Eb', '/a%E2%80%AEb'],
  ['/a%ff%C3', '/a%ff%C3'],
  ['/a\uD800', '/a%EF%BF%BD'],
])('writes %s as %s', (given, name) => {
  expect(readableName(given)).toBe(name);
  expect(readableName(name)).toBe(name);
});

it('gives a page with a long name a file that a disk can have', () => {
  const [long, other] = ['製', '会'].map((sign) => baselineStoragePath(`/${sign.repeat(90)}`, 400, 'chromium'));
  expect(long).not.toBe(other);
  for (const name of long!.split('/')) expect(name.length).toBeLessThanOrEqual(255);
});

it('checks two pages in another script side by side', async () => {
  start();
  app.site = { '/': {}, [enc('/製品')]: { text: 'Products' }, [enc('/会社')]: { text: 'Company' } };
  setUp('routes', { routes: ['/', '/製品', '/会社'] });
  await save('routes');
  expect(await run('routes')).toMatchObject({ exit: 0, summary: { total: 3, passed: 3 } });
  app.site[enc('/会社')] = { text: 'Something else' };
  const changed = await run('routes');
  expect(statusOf(changed, '/製品')).toBe('pass');
  expect(statusOf(changed, '/会社')).toBe('regression');
});

it('gives a page one name, by a link, in the config and on the command line', async () => {
  start();
  app.site = { '/': { links: [enc('/über-uns'), '/case studies'] }, [enc('/über-uns')]: {}, '/case%20studies': {} };
  setUp('crawl');
  await save('crawl');
  expect(pages()).toEqual(['/', '/case%20studies', '/über-uns']);
  for (const asked of ['/über-uns', enc('/über-uns'), '/case studies', '/case%20studies']) {
    expect(await run('--routes', asked), asked).toMatchObject({ exit: 0, summary: { total: 1, passed: 1 } });
  }
  setUp('routes', { routes: ['/', '/über-uns', '/case studies'] });
  expect(await run('routes')).toMatchObject({ exit: 0, summary: { total: 3, passed: 3 } });
});

it('leaves out a page by its letters and by its codes', async () => {
  start();
  app.site = { '/': { links: [enc('/über-uns'), '/a'] }, [enc('/über-uns')]: {}, '/a': {} };
  for (const pattern of ['/über*', '/%C3%BCber*']) {
    setUp('crawl', { discover: { startUrl: '/', exclude: [pattern] } });
    const result = await run('crawl');
    expect(result.diffs.map(({ route }) => route.path).sort(), pattern).toEqual(['/', '/a']);
  }
});

it.each([
  ['a listed page', '/über-uns', '_ber-uns'],
  ['a crawled page', '/%C3%BCber-uns', '_C3_BCber-uns'],
  ['a crawled page with small letters in the codes', '/%c3%bcber-uns', '_c3_bcber-uns'],
])('goes on with the baseline of %s from an older version', async (_, name, folder) => {
  start();
  app.site = { '/': {}, [enc('/über-uns')]: {} };
  setUp('routes', { routes: ['/', '/über-uns'] });
  await save('routes');
  asSavedBefore('/über-uns', name, folder);
  expect(await run('routes')).toMatchObject({ exit: 0, summary: { total: 2, passed: 2 } });
  // The next save moves it, and leaves no second file.
  app.site[enc('/über-uns')] = { text: 'New' };
  await save('routes');
  expect(pages()).toEqual(['/', '/über-uns']);
  expect(files()).toEqual(['baselines/_C3_BCber-uns/400/chromium.png', 'baselines/_root/400/chromium.png']);
  expect((await run('routes')).exit).toBe(0);
  asSavedBefore('/über-uns', name, folder);
  setUp('routes', { routes: ['/'] });
  expect(await prune()).toBe(0);
  expect(files()).toEqual(['baselines/_root/400/chromium.png']);
});

it('calls a page new whose file has the picture of another page, and does not replace that', async () => {
  start();
  app.site = { '/v1.2': { text: 'Same' }, '/v1_2': { text: 'Same' } };
  setUp('routes', { routes: ['/v1.2'] });
  await save('routes');
  setUp('routes', { routes: ['/v1_2'] });
  const result = await run('routes');
  expect(result.exit).toBe(1);
  expect(statusOf(result, '/v1_2')).toBe('new');
  await expect(save('routes')).rejects.toThrow(/\/v1_2 and \/v1\.2 would share one baseline file.*\n.*prune-baselines --apply/);
  expect(pages()).toEqual(['/v1.2']);
  // The advice works.
  expect(await prune()).toBe(0);
  await save('routes');
  expect(pages()).toEqual(['/v1_2']);
  expect((await run('routes')).exit).toBe(0);
  expect(existsSync(join(app.dir, 'baselines'))).toBe(false);
});
