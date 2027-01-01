/** What doctor says about `discover.exclude`, wherever the baselines are, and what a prune does with old ones. */
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { checkBaselineBranch, checkConfig } from '../../src/cli/doctor.js';
import { runPruneBaselines } from '../../src/cli/prune-baselines.js';
import { createTempDir, writeFiles } from '../fixtures/helpers.js';

let root: string;
let cleanup: () => void;
let printed: string[];
const at = (dir: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'protocol.file.allow=always', ...args], { cwd: join(root, dir), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const project = (exclude: string[]): Record<string, string> => ({
  'frontguard.config.json': JSON.stringify({ baseUrl: 'http://127.0.0.1:1', viewports: [400], discover: { exclude } }),
  'next.config.js': '', 'app/page.tsx': '', 'app/a/page.tsx': '',
});
/** Saves a baseline of `/legal`, a page that has no file any more. */
function saveBaseline(dir: string, manifest: string = JSON.stringify({ version: 1, routes: { '/legal': { viewports: [400], browsers: ['chromium'], snapshots: { '400/chromium': { sha256: 'a'.repeat(64) } } } } })): void {
  const write = (command: string[], input: string): string => execFileSync('git', command, { cwd: join(root, dir), input, encoding: 'utf8' }).trim();
  const picture = write(['mktree'], `100644 blob ${write(['hash-object', '-w', '--stdin'], 'picture')}\tchromium.png\n`);
  const tree = write(['mktree'], `100644 blob ${write(['hash-object', '-w', '--stdin'], manifest)}\tmanifest.json\n040000 tree ${picture}\tbaselines\n`);
  let parent: string[] = [];
  try {
    parent = ['-p', at(dir, 'rev-parse', '--verify', '--quiet', 'refs/heads/frontguard-baselines')];
  } catch {
    // The first one.
  }
  at(dir, 'update-ref', 'refs/heads/frontguard-baselines', at(dir, 'commit-tree', tree, ...parent, '-m', 'baselines'));
}

beforeEach(() => {
  const temp = createTempDir();
  root = temp.dir;
  cleanup = temp.cleanup;
  printed = [];
  vi.stubEnv('CI', '');
  vi.stubEnv('GITHUB_ACTIONS', '');
  vi.spyOn(console, 'error').mockImplementation((...args) => void printed.push(args.join(' ')));
  writeFiles(join(root), { 'app/x': '' });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  cleanup();
});
function origin(exclude: string[]): void {
  writeFiles(join(root, 'first'), project(exclude));
  at('first', 'init', '-qb', 'main');
  at('first', 'add', '-A');
  at('first', 'commit', '-qm', 'app');
}

it('a config is fine outside of a repository, and when the baselines cannot be read', async () => {
  origin(['/legal']);
  writeFiles(join(root, 'plain'), project(['/legal']));
  expect(await checkConfig(join(root, 'plain'))).toMatchObject({ status: 'pass' });
  saveBaseline('first', '{ broken');
  expect(await checkConfig(join(root, 'first'))).toMatchObject({ status: 'pass' });
});

it('a pattern for a page with a baseline is in use, also in a clone that has it from origin only', async () => {
  origin(['/legal', '^/typo/.*']);
  saveBaseline('first');
  at('.', 'clone', '-q', 'first', 'clone');
  at('.', 'clone', '-q', '--single-branch', `file://${join(root, 'first')}`, 'single');
  for (const dir of ['first', 'clone', 'single']) {
    const { status, message, fix } = await checkConfig(join(root, dir));
    expect(status).toBe('warn');
    expect(message, dir).toContain('"^/typo/.*"');
    expect(message, dir).not.toContain('/legal');
    expect(fix).toMatch(/spelling.*can stay/);
    expect(checkBaselineBranch(join(root, dir)), dir).toMatchObject({ status: 'pass' });
  }
  // Nobody can say what origin has when it does not answer.
  at('single', 'remote', 'set-url', 'origin', join(root, 'nowhere'));
  at('single', 'update-ref', '-d', 'refs/remotes/origin/frontguard-baselines');
  expect(await checkConfig(join(root, 'single'))).toMatchObject({ status: 'pass' });
  expect(printed.join('\n')).not.toContain('Could not refresh');
});

it('a prune does not begin from baselines that origin has newer ones of', async () => {
  origin([]);
  writeFiles(join(root, 'first'), { 'frontguard.config.json': JSON.stringify({ baseUrl: 'http://127.0.0.1:1', viewports: [400], routes: ['/'] }) });
  at('first', 'commit', '-qam', 'routes');
  saveBaseline('first');
  at('.', 'clone', '-q', 'first', 'clone');
  const prune = async (): Promise<{ exit: number; text: string }> => {
    const text: string[] = [];
    const exit = await runPruneBaselines({ cwd: join(root, 'clone'), apply: true, stdout: (line) => text.push(line) });
    return { exit, text: text.join('\n') };
  };
  const command = 'git fetch origin frontguard-baselines:frontguard-baselines';
  const only = await prune();
  expect(only.exit).toBe(2);
  expect(only.text).toContain(command);
  at('clone', ...command.split(' ').slice(1));
  saveBaseline('first', '{"version":1,"routes":{}}');
  const before = at('clone', 'rev-parse', 'frontguard-baselines');
  const old = await prune();
  expect(old.exit).toBe(2);
  expect(old.text).toContain(command);
  expect(at('clone', 'rev-parse', 'frontguard-baselines')).toBe(before);
  at('clone', ...command.split(' ').slice(1));
  expect((await prune()).exit).toBe(0);
});
