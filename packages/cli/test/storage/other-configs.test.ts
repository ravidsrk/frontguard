/** Two configs in one folder share the baselines. What the other one compares is never removed by accident. */
import { beforeEach, describe, expect, it } from 'vitest';
import { runPruneBaselines } from '../../src/cli/prune-baselines.js';
import { buildConfig } from '../../src/cli/index.js';
import { runPipeline, updateBaselines } from '../../src/core/pipeline.js';
import { GitOrphanStorage } from '../../src/storage/git-orphan.js';
import { chance } from '../fixtures/chance.js';
import { writeFiles } from '../fixtures/helpers.js';
import { app, git, quiet, start } from '../fixtures/page-app.js';

const STORIES = {
  storybook: (id: string) => `/iframe.html?id=${id}&viewMode=story`,
  ladle: (id: string) => `/?story=${id}&mode=preview`,
  histoire: (id: string) => `/__sandbox.html?storyId=${id.split('--')[0]}&variantId=${id}`,
};
type Runner = keyof typeof STORIES;
const RUNNERS = Object.keys(STORIES) as Runner[];
const IDS = ['button--one', 'button--two', 'card--one'];
const PAGES = ['/', '/a', '/b', '/c'];

beforeEach(() => {
  start();
  const all = IDS.map((id) => ({ id, title: id.startsWith('b') ? 'Button' : 'Card', name: id.split('--')[1]! }));
  app.site = {
    '/': { text: '<b data-storyloaded>home</b>', links: ['/a', '/b', '/c'] }, '/a': {}, '/b': {}, '/c': {},
    '/iframe.html': { text: '<p id="storybook-root">story</p>' },
    '/__sandbox.html': { text: 'story' },
    '/index.json': { json: { v: 5, entries: Object.fromEntries(all.map((story) => [story.id, { ...story, type: 'story', importPath: './b.stories.ts' }])) } },
    '/meta.json': { json: { stories: Object.fromEntries(all.map(({ id, title, name }) => [id, { name, levels: [title] }])) } },
    '/histoire.json': { json: { stories: ['Button', 'Card'].map((title) => ({ id: title.toLowerCase(), title, variants: all.filter((story) => story.title === title).map(({ id, name }) => ({ id, title: name })) })) } },
  };
});
const DEFAULT = 'frontguard.config.json';
const write = (file: string, settings: object): void => {
  writeFiles(app.dir, { [file]: file.endsWith('.json') ? JSON.stringify({ baseUrl: app.baseUrl, viewports: [400], browsers: ['chromium'], pageTimeout: 1500, ...settings }) : `export default ${JSON.stringify({ baseUrl: app.baseUrl, viewports: [400], browsers: ['chromium'], pageTimeout: 1500, ...settings })}` });
  git('add', '-A');
  git('commit', '-qm', 'config');
};
type Shot = readonly [page: string, viewport: number, kind: string];
const keyOf = ([page, viewport]: Shot): string => `${page} ${viewport}`;
async function saveShots(shots: readonly Shot[], configs: string[] = []): Promise<void> {
  const routes: Record<string, { viewports: number[]; browsers: 'chromium'[]; lastUpdated: string; folder: string; snapshots: Record<string, object> }> = {};
  for (const [page, viewport, kind] of shots) {
    const entry = (routes[page] ??= { viewports: [], browsers: ['chromium'], lastUpdated: '', folder: '.', snapshots: {} });
    entry.viewports.push(viewport);
    entry.snapshots[`${viewport}/chromium`] = { sha256: 'a'.repeat(64), updatedAt: '', fingerprint: { captureRunner: kind } };
  }
  const storage = new GitOrphanStorage(app.dir, { mode: 'update' });
  await storage.init();
  await storage.writeManifest({ schemaVersion: 2, createdBy: 't', updatedAt: '', routes, ...(configs.length > 0 ? { configs } : {}) } as never);
}
const saved = (): string[] => {
  const { routes } = JSON.parse(git('show', 'frontguard-baselines:manifest.json')) as { routes: Record<string, { snapshots: object }> };
  return Object.entries(routes).flatMap(([page, { snapshots }]) => Object.keys(snapshots).map((key) => `${page} ${key.split('/')[0]}`)).sort();
};
async function prune(file: string, confirmGone = false): Promise<string> {
  const text: string[] = [];
  await runPruneBaselines({ cwd: app.dir, apply: true, confirmGone, ...(file === DEFAULT ? {} : { configPath: file }), stdout: (line) => text.push(line) });
  return text.join('\n');
}

describe.each(RUNNERS)('pages and stories of %s', (runner) => {
  const story = STORIES[runner];
  const stories = IDS.map((id): Shot => [story(id), 400, runner]);
  const pages = ['/', '/a'].map((page): Shot => [page, 400, 'routes']);

  it('do not remove each other', async () => {
    write(DEFAULT, { routes: ['/'] });
    write('frontguard.stories.config.json', { [runner]: { url: app.baseUrl } });
    await saveShots([...stories, ...pages]);
    for (const confirm of [false, true]) {
      const text = await prune(DEFAULT, confirm);
      expect(saved()).toEqual([...stories, pages[0]!].map(keyOf).sort());
      expect(text).toContain('frontguard.stories.config.json compares the stories');
    }
    for (const confirm of [false, true]) {
      expect(await prune('frontguard.stories.config.json', confirm)).toContain('frontguard.config.json lists the page');
      expect(saved()).toEqual([...stories, pages[0]!].map(keyOf).sort());
    }
  });

  it('go when the stories are given up, and a person says so', async () => {
    for (const settings of [{ routes: ['/', '/a'] }, { discover: { startUrl: '/' } }]) {
      write(DEFAULT, settings);
      await saveShots([...stories, ...pages]);
      const text = await prune(DEFAULT);
      expect(text).toMatch(/Kept, because they are stories of \w+, and this config does not compare those\. If no other config does, run `npx [^`]+ --confirm-gone`/);
      expect(saved()).toHaveLength(5);
      expect(await prune(DEFAULT, true)).toMatch(/because they are stories of \w+, and this config does not compare those/);
      expect(saved()).toEqual(pages.map(keyOf).sort());
    }
  });

  it('are told apart in a config that lists pages and has a story runner too', async () => {
    write(DEFAULT, { routes: ['/'], [runner]: { url: app.baseUrl } });
    await saveShots([...stories, ...pages]);
    const text = await prune(DEFAULT);
    expect(text).toMatch(/Stale shots removed from the tip:\n {2}\/a 400/);
    expect(saved()).toEqual([...stories, pages[0]!].map(keyOf).sort());
  });

  it('are not named by a run of the other config', { timeout: 90_000 }, async () => {
    write('one.config.mjs', { discover: { startUrl: '/' } });
    write('two.config.mjs', { [runner]: { url: app.baseUrl } });
    const load = (config: string) => buildConfig({ config });
    await updateBaselines(await load('one.config.mjs'), quiet);
    await updateBaselines(await load('two.config.mjs'), quiet);
    const { configs } = JSON.parse(git('show', 'frontguard-baselines:manifest.json')) as { configs: string[] };
    expect(configs).toEqual(['one.config.mjs', 'two.config.mjs']);
    for (const config of ['one.config.mjs', 'two.config.mjs']) {
      const result = await runPipeline(await load(config), quiet);
      expect(result.notChecked ?? []).toEqual([]);
      expect(result.diffs.map(({ status }) => status)).toEqual(result.diffs.map(() => 'pass'));
    }
  });
});

describe('two configs of pages', () => {
  const shots: Shot[] = [['/', 400, 'routes'], ['/', 900, 'routes'], ['/a', 400, 'routes'], ['/b', 900, 'routes']];

  it('keep what the other one lists, and say which one that is', async () => {
    write(DEFAULT, { routes: ['/'] });
    write('frontguard.wide.config.json', { routes: ['/', '/b'], viewports: [900] });
    await saveShots(shots);
    expect(await prune(DEFAULT)).toContain('frontguard.wide.config.json lists the page');
    expect(saved()).toEqual(['/ 400', '/ 900', '/b 900']);
  });

  it('ask when the other one cannot be read, or is not on this branch', async () => {
    write(DEFAULT, { routes: ['/'] });
    writeFiles(app.dir, { 'frontguard.wide.config.json': '{ broken' });
    await saveShots(shots);
    expect(await prune(DEFAULT)).toContain('frontguard.wide.config.json could not be read');
    expect(saved()).toHaveLength(4);
    writeFiles(app.dir, { 'frontguard.wide.config.json': '{"project":"wide","baseUrl":"http://x.example"}' });
    await saveShots(shots, ['wide.json']);
    expect(await prune(DEFAULT)).toContain('wide.json saved baselines too, is not on this branch');
    expect(saved()).toHaveLength(4);
    await prune(DEFAULT, true);
    expect(saved()).toEqual(['/ 400']);
    // Removed on purpose, in this branch.
    write('wide.json', { routes: ['/b'] });
    git('rm', '-q', 'wide.json');
    git('commit', '-qm', 'gone');
    await saveShots(shots, ['wide.json']);
    await prune(DEFAULT);
    expect(saved()).toEqual(['/ 400']);
  });
});

/** Runs a printed command, word by word. */
async function typed(command: string): Promise<string> {
  const words = [...command.matchAll(/'([^']*)'|(\S+)/g)].map(([, inQuotes, word]) => inQuotes ?? word!);
  const after = (option: string): string | undefined => (words.includes(option) ? words[words.indexOf(option) + 1] : undefined);
  const known = ['npx', '-p', '@frontguard/cli', 'frontguard', 'prune-baselines', '--apply', '--confirm-gone', '--config', '--url', after('--config'), after('--url')];
  expect(words.filter((word) => !known.includes(word))).toEqual([]);
  const text: string[] = [];
  await runPruneBaselines({ cwd: app.dir, apply: words.includes('--apply'), confirmGone: words.includes('--confirm-gone'), configPath: after('--config'), url: after('--url'), stdout: (line) => text.push(line) });
  return text.join('\n');
}
const commandsIn = (text: string): string[] => [...new Set([...text.matchAll(/`(npx [^`]*prune-baselines[^`]*)`/g)].map((found) => found[1]!))];

describe.each([['/', ''], ['//localhost', ''], ['?a=1', '/x/']])('two configs that find the pages by themselves, at %s', (change, folder) => {
  it('keep a page that is gone until a person says that it is gone in both', async () => {
    const other = change.startsWith('//') ? app.baseUrl.replace('//127.0.0.1', change) : `${app.baseUrl}${folder}${change}`;
    const isSame = change === '/';
    write(DEFAULT, { discover: { startUrl: '/' } });
    write('frontguard.staging.config.json', { baseUrl: other, discover: { startUrl: '/' } });
    await saveShots([['/', 400, 'routes'], ['/a', 400, 'routes'], ['/gone', 400, 'routes']]);
    const text = await prune(DEFAULT);
    if (!isSame) {
      expect(text).toContain('frontguard.staging.config.json looks for pages by itself');
      expect(saved()).toContain('/gone 400');
      expect(commandsIn(text)).toHaveLength(1);
      await typed(commandsIn(text)[0]!);
    }
    expect(saved()).toEqual(['/ 400', '/a 400']);
  });
});

const LOGINS = ['none', 'cookie', 'password'] as const;
describe.each(LOGINS.flatMap((mine) => LOGINS.map((theirs) => [mine, theirs] as const)))('with the login %s here and %s in the other config', (mine, theirs) => {
  it('a page that only some logins see goes only when no config can see it', async () => {
    app.site!['/private'] = { isPrivate: true };
    const settings = (login: (typeof LOGINS)[number]): object => ({
      discover: { startUrl: '/' },
      ...(login === 'cookie' ? { auth: { storageState: 'state.json' } } : {}),
      ...(login === 'password' ? { baseUrl: app.baseUrl.replace('//', '//me:word@') } : {}),
    });
    writeFiles(app.dir, { 'state.json': JSON.stringify({ cookies: [{ name: 's', value: '1', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] }) });
    write(DEFAULT, settings(mine));
    write('frontguard.other.config.json', settings(theirs));
    await saveShots([['/', 400, 'routes'], ['/a', 400, 'routes'], ['/private', 400, 'routes']]);
    const text = await prune(DEFAULT);
    const [isSeen, isSeenThere] = [mine !== 'none', theirs !== 'none'];
    expect(saved().includes('/private 400'), text).toBe(isSeen || isSeenThere);
    if (!isSeen && isSeenThere) {
      expect(text).toContain('frontguard.other.config.json looks for pages by itself');
      await typed(commandsIn(text)[0]!);
      expect(saved()).toEqual(['/ 400', '/a 400']);
    }
  });
});

it('a plugin of the other config can sign in, so a page that is gone here stays until a person says so', async () => {
  write(DEFAULT, { discover: { startUrl: '/' } });
  writeFiles(app.dir, { 'frontguard.other.config.mjs': `export default { baseUrl: '${app.baseUrl}', viewports: [400], browsers: ['chromium'], discover: { startUrl: '/' }, plugins: [{ name: 'login', beforeDiscover: (config) => config }] };` });
  await saveShots([['/', 400, 'routes'], ['/a', 400, 'routes'], ['/gone', 400, 'routes']]);
  expect(await prune(DEFAULT)).toContain('frontguard.other.config.mjs looks for pages by itself');
  expect(saved()).toContain('/gone 400');
  await prune(DEFAULT, true);
  expect(saved()).toEqual(['/ 400', '/a 400']);
});

it('a file with the address of a site is not another config', async () => {
  // The other file has no settings, so it would be read with the usual sizes.
  write(DEFAULT, { discover: { startUrl: '/' }, viewports: [1440] });
  writeFiles(app.dir, { 'site.config.ts': "export default { baseUrl: 'https://acme.example', name: 'Acme' }" });
  await saveShots([['/', 1440, 'routes'], ['/a', 1440, 'routes'], ['/gone', 1440, 'routes']]);
  await prune(DEFAULT);
  expect(saved()).toEqual(['/ 1440', '/a 1440']);
});

it('the printed commands get rid of a page that is gone everywhere, for random pairs', { timeout: 180_000 }, async () => {
  const GONE_ID = 'button--gone';
  let solved = 0;
  for (let seed = 1; seed <= 14; seed++) {
    const { is, some, one } = chance(seed * 31);
    git('rm', '-rq', '--ignore-unmatch', '.');
    const makeConfig = (canList: boolean): { kind: string; settings: Record<string, unknown> } => {
      const baseUrl = one([app.baseUrl, `${app.baseUrl}/`, app.baseUrl.replace('127.0.0.1', 'localhost'), `${app.baseUrl}/?preview=1`]);
      const kind = one(canList ? (['listed', 'crawl', ...RUNNERS] as const) : (['crawl', 'crawl', ...RUNNERS] as const));
      if (kind === 'listed') return { kind, settings: { baseUrl, routes: ['/', ...some(['/a', '/gone'], 0.5)] } };
      if (kind === 'crawl') return { kind, settings: { baseUrl, discover: { startUrl: '/' } } };
      // A runner reads its index next to its address, so that has no query.
      const url = baseUrl.replace(/\?.*/, '');
      return { kind, settings: { baseUrl: url, [kind]: { url } } };
    };
    const [mine, theirs] = [makeConfig(false), makeConfig(true)];
    const names = one([[DEFAULT, 'frontguard.b.config.json'], ['frontguard.a.config.json', DEFAULT], ['one.json', 'two.json']] as const);
    write(names[0], mine.settings);
    write(names[1], theirs.settings);
    const isPages = mine.kind === 'crawl';
    const lost = isPages ? '/gone' : STORIES[mine.kind as Runner](GONE_ID);
    const others = theirs.kind in STORIES && theirs.kind !== mine.kind ? [...IDS, GONE_ID].map((id): Shot => [STORIES[theirs.kind as Runner](id), 400, theirs.kind]) : [];
    const own = isPages ? [...PAGES] : IDS.map(STORIES[mine.kind as Runner]);
    await saveShots([...[...own, lost].map((page): Shot => [page, 400, isPages ? 'routes' : mine.kind]), ...(isPages ? [] : [['/', 400, 'routes'] as const]), ...others], names.filter((name) => name !== DEFAULT));
    const named = [...others, ...((theirs.settings.routes as string[] | undefined) ?? []).map((page): Shot => [page, 400, 'routes'])].map(keyOf).filter((key) => saved().includes(key));

    const check = async (): Promise<string | undefined> => {
      const result = await runPipeline(await buildConfig(names[0] === DEFAULT ? {} : { config: names[0] }), quiet);
      return result.diffs.find(({ route }) => route.path === lost)?.error ?? result.notCheckedReasons?.[lost];
    };
    const story = `seed ${seed} ${JSON.stringify([names, mine, theirs])}`;
    let text = await check();
    expect(text, story).toBeDefined();
    // A run only names a story that is gone, so the person begins with the command from the docs.
    if (!isPages) text = `\`npx -p @frontguard/cli frontguard prune-baselines --apply${names[0] === DEFAULT ? '' : ` --config ${names[0]}`}\``;
    for (let time = 0; time < 2 && saved().includes(`${lost} 400`); time++) {
      const commands = commandsIn(text!);
      if (!named.includes(`${lost} 400`)) expect(commands.length, `${story}\n${text}`).toBeGreaterThan(0);
      const answers: string[] = [];
      for (const command of commands) answers.push(await typed(command));
      text = answers.join('\n');
    }
    for (const key of named.filter((shot) => !shot.includes('gone') || shot === `${lost} 400`)) expect(saved(), `${story}\n${text}`).toContain(key);
    for (const page of own) expect(saved(), story).toContain(`${page} 400`);
    if (named.includes(`${lost} 400`)) continue;
    expect(saved(), `${story}\n${text}`).not.toContain(`${lost} 400`);
    if (is(0.4)) expect(await check(), story).toBeUndefined();
    solved++;
  }
  expect(solved).toBeGreaterThan(8);
});

it('never removes what the other config of a random pair compares', { timeout: 90_000 }, async () => {
  let removed = 0;
  for (let seed = 1; seed <= 25; seed++) {
    const { is, some, one } = chance(seed);
    git('rm', '-rq', '--ignore-unmatch', '.');
    /** Settings, and the shots that a run with them compares. */
    const makeConfig = (): { settings: object; shots: Shot[] } => {
      const viewports = one([[400], [900], [400, 900]]);
      const kind = one(['listed', 'listed', 'crawl', ...RUNNERS] as const);
      const at = (names: string[], runner: string): Shot[] => names.flatMap((name) => viewports.map((width): Shot => [name, width, runner]));
      if (kind === 'listed') {
        const routes = ['/', ...some(PAGES.slice(1), 0.5)];
        return { settings: { viewports, routes, ...(is(0.3) ? { storybook: { url: app.baseUrl } } : {}) }, shots: at(routes, 'routes') };
      }
      if (kind === 'crawl') {
        const exclude = some(['^/b$', '^/c$'], 0.4);
        return { settings: { viewports, discover: { startUrl: '/', exclude } }, shots: at(PAGES.filter((page) => !exclude.includes(`^${page}$`)), 'routes') };
      }
      return { settings: { viewports, [kind]: { url: app.baseUrl } }, shots: at(IDS.map(STORIES[kind]), kind) };
    };
    const names = one([[DEFAULT, 'frontguard.b.config.json'], [DEFAULT, 'other.config.json'], ['one.json', 'two.json'], ['one.json', DEFAULT]] as const);
    const [mine, theirs] = [makeConfig(), makeConfig()];
    write(names[0], mine.settings);
    write(names[1], theirs.settings);
    const gone: Shot[] = [['/gone', 400, 'routes'], ['/gone', 900, 'routes']];
    const all = new Map([...mine.shots, ...theirs.shots, ...gone].map((shot) => [keyOf(shot), shot]));
    await saveShots([...all.values()], names.filter((name) => !name.startsWith('frontguard.config')));
    const confirm = is(0.5);
    const text = await prune(names[0], confirm);
    const left = saved();
    const story = `seed ${seed}\n${JSON.stringify([names, mine.settings, theirs.settings, confirm])}\n${text}`;
    for (const shot of [...mine.shots, ...theirs.shots]) expect(left, story).toContain(keyOf(shot));
    removed += all.size - left.length;
  }
  expect(removed).toBeGreaterThan(8);
});
