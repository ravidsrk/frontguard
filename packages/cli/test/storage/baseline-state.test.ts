/** Where the baselines are, in every kind of clone, and what each command does about it. */
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkBaselineBranch } from '../../src/cli/doctor.js';
import { runPruneBaselines } from '../../src/cli/prune-baselines.js';
import { runReview } from '../../src/cli/review-command.js';
import type { FrontguardConfig } from '../../src/core/types.js';
import { baselineBranch, beforePush, notePruned, pushCommand } from '../../src/storage/baseline-state.js';
import { GitOrphanStorage } from '../../src/storage/git-orphan.js';
import { undoLastBaselines } from '../../src/storage/undo-baselines.js';
import { setLogLevel } from '../../src/utils/logger.js';
import { createTempDir } from '../fixtures/helpers.js';

const BRANCH = 'frontguard-baselines';
/** What the clones call their remote. */
let remote = 'origin';
const fetchLine = (): string => `git fetch ${remote} +refs/heads/${BRANCH}:refs/remotes/${remote}/${BRANCH}`;
const pngBytes = (tag: string): Buffer => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(tag)]);
let root: string;
let cleanup: () => void;
let printed: string[];
const git = (dir: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd: join(root, dir), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const type = (dir: string, command: string): string => git(dir, ...command.split(' ').slice(1));
const tip = (dir: string): string => git(dir, 'rev-parse', BRANCH);

/** Saves a page with `update-baselines`, without a browser. */
async function save(dir: string, page: string): Promise<void> {
  const storage = new GitOrphanStorage(join(root, dir), { mode: 'update' });
  await storage.init();
  await storage.writeBaselines([{ route: page, viewport: 400, browser: 'chromium', buffer: Buffer.from(page) }], (now) => ({
    ...now, routes: { ...now.routes, [page]: { viewports: [400], browsers: ['chromium'], lastUpdated: '', snapshots: { '400/chromium': { sha256: 'a'.repeat(64), updatedAt: '' } } } },
  }));
}
const pages = (dir: string, ref = BRANCH): string[] => Object.keys((JSON.parse(git(dir, 'show', `${ref}:manifest.json`)) as { routes: object }).routes).sort();

beforeEach(async () => {
  const temp = createTempDir();
  root = temp.dir;
  cleanup = temp.cleanup;
  printed = [];
  remote = 'origin';
  for (const [name, value] of Object.entries({ CI: '', GITHUB_ACTIONS: '', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' })) vi.stubEnv(name, value);
  setLogLevel('warn');
  vi.spyOn(console, 'error').mockImplementation((...args) => void printed.push(args.join(' ')));
  mkdirSync(join(root, 'first'));
  git('.', 'init', '-q', '--bare', 'origin.git');
  git('first', 'init', '-qb', 'main');
  writeFileSync(join(root, 'first/frontguard.config.json'), JSON.stringify({ baseUrl: 'http://127.0.0.1:1', viewports: [400], routes: ['/one'] }));
  git('first', 'add', '-A');
  git('first', 'commit', '-qm', 'app');
  git('first', 'remote', 'add', 'origin', `file://${join(root, 'origin.git')}`);
  git('first', 'push', '-q', 'origin', 'main');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  cleanup();
});

const CLONES = { full: [], 'one branch': ['--single-branch'], 'depth 1': ['--depth=1'], 'depth 1, all branches': ['--depth=1', '--no-single-branch'] } as const;
type Clone = keyof typeof CLONES;
const clone = (kind: Clone): void => void git('.', 'clone', '-q', '-o', remote, '-b', 'main', ...CLONES[kind], `file://${join(root, 'origin.git')}`, 'clone');
async function share(page: string): Promise<void> {
  await save('first', page);
  git('first', 'push', '-q', 'origin', BRANCH);
}
const cutOff = (): void => void git('clone', 'remote', 'set-url', remote, join(root, 'nowhere'));

/** What each state is made of. The pages say which baselines a command must see. */
const STATES = {
  none: async (kind: Clone) => clone(kind),
  'only-remote': async (kind: Clone) => {
    await share('/one');
    clone(kind);
  },
  same: async (kind: Clone) => {
    await share('/one');
    clone(kind);
    await new GitOrphanStorage(join(root, 'clone'), { mode: 'update' }).init();
  },
  ahead: async (kind: Clone) => {
    await STATES.same(kind);
    await save('clone', '/mine');
  },
  behind: async (kind: Clone) => {
    await STATES.same(kind);
    await share('/theirs');
  },
  diverged: async (kind: Clone) => {
    await STATES.ahead(kind);
    await share('/theirs');
  },
  pruned: async (kind: Clone) => {
    await share('/zero');
    await STATES.same(kind);
    rewrite();
  },
};
type State = keyof typeof STATES;
/** What a prune of the history does: the same files, under commits of their own. */
function rewrite(): void {
  const before = tip('clone');
  git('clone', 'update-ref', `refs/heads/${BRANCH}`, git('clone', 'commit-tree', `${before}^{tree}`, '-m', 'kept'));
  notePruned(join(root, 'clone'), before);
}

/** The same folders again, because making them takes longer than a command. */
const made = new Map<string, string>();
async function inState(kind: Clone, state: State): Promise<void> {
  const name = `${remote} ${kind} ${state}`;
  const copy = made.get(name);
  if (copy) {
    rmSync(root, { recursive: true, force: true });
    cpSync(copy, root, { recursive: true });
    for (const [dir, name] of [['first', 'origin'], ['clone', remote]] as const) git(dir, 'remote', 'set-url', name, `file://${join(root, 'origin.git')}`);
    return;
  }
  await STATES[state](kind);
  const keep = createTempDir();
  cpSync(root, keep.dir, { recursive: true });
  made.set(name, keep.dir);
}
afterAll(() => {
  for (const dir of made.values()) rmSync(dir, { recursive: true, force: true });
});

const commands = {
  run: async (): Promise<string[]> => {
    const storage = new GitOrphanStorage(join(root, 'clone'));
    await storage.init();
    return Object.keys((await storage.readManifest())?.routes ?? {}).sort();
  },
  update: async (): Promise<string[]> => {
    await save('clone', '/new');
    return pages('clone');
  },
  review: async (): Promise<string[]> => {
    const reportDir = join(root, 'clone/report');
    mkdirSync(reportDir, { recursive: true });
    writeFileSync(join(reportDir, 'new.png'), pngBytes('new'));
    writeFileSync(join(reportDir, 'old.png'), '/new');
    writeFileSync(join(reportDir, 'review.json'), JSON.stringify({ schemaVersion: 1, shots: [{ route: '/new', viewport: 400, browser: 'chromium', status: 'new', current: 'new.png', baseline: 'old.png', fingerprint: undefined }] }));
    const config = { version: 1, baseUrl: 'http://127.0.0.1:1', viewports: [400], browsers: ['chromium'], outputDir: reportDir } as unknown as FrontguardConfig;
    const out = await runReview({ cwd: join(root, 'clone'), reportDir, all: true, confirmBaselines: true, config });
    if (out.exitCode !== 0) throw new Error(out.message);
    return pages('clone');
  },
  undo: async (): Promise<string[]> => {
    const undone = await undoLastBaselines(join(root, 'clone'));
    return undone ? pages('clone') : ['nothing to take back'];
  },
  prune: async (): Promise<string[]> => {
    const text: string[] = [];
    const exit = await runPruneBaselines({ cwd: join(root, 'clone'), apply: true, stdout: (line) => text.push(line) });
    printed.push(...text);
    if (exit !== 0) throw new Error(text.join('\n'));
    return text.some((line) => line.includes('Nothing to prune')) ? ['nothing to prune'] : pages('clone');
  },
  doctor: async (): Promise<string[]> => {
    const { status, message, fix } = checkBaselineBranch(join(root, 'clone'));
    return [status, message, ...(fix ? [fix] : [])];
  },
};
type Command = keyof typeof commands;

/** What a command does in a state: the pages that it reads or leaves behind, or what it says when it refuses. */
const EXPECTED: Record<State, Record<Command, unknown>> = {
  none: { run: [], update: ['/new'], review: ['/new'], undo: ['nothing to take back'], prune: ['nothing to prune'], doctor: ['warn', /not found/, /Save the first/] },
  'only-remote': { run: ['/one'], update: ['/new', '/one'], review: ['/new', '/one'], undo: [], prune: /Refusing.*exists only as origin/s, doctor: ['pass', /\(origin\)/] },
  same: { run: ['/one'], update: ['/new', '/one'], review: ['/new', '/one'], undo: [], prune: ['nothing to prune'], doctor: ['pass', /\(local\)/] },
  ahead: { run: ['/mine', '/one'], update: ['/mine', '/new', '/one'], review: ['/mine', '/new', '/one'], undo: ['/one'], prune: ['/one'], doctor: ['pass', /not pushed/] },
  behind: { run: ['/one', '/theirs'], update: ['/new', '/one', '/theirs'], review: 'old', undo: ['/one'], prune: /Refusing.*newer baselines/s, doctor: ['pass', /newer ones, which a run uses/] },
  diverged: { run: ['/mine', '/one'], update: /have diverged/, review: 'old', undo: /have diverged/, prune: /Refusing.*have diverged/s, doctor: ['warn', /have diverged/, /run the line below\..*afterwards:\ngit branch -f \S+ \S+$/] },
  pruned: { run: ['/one', '/zero'], update: ['/new', '/one', '/zero'], review: ['/new', '/one', '/zero'], undo: ['nothing to take back'], prune: ['/one'], doctor: ['pass', /not pushed/] },
};

const named = (text: RegExp): RegExp => new RegExp(text.source.replaceAll('origin', remote), text.flags);

describe.each((Object.keys(CLONES) as Clone[]).flatMap((kind) => [['origin', kind], ['gitlab', kind]] as const))('with the remote %s, in a clone: %s', (name, kind) => {
  beforeEach(() => {
    remote = name;
  });


  describe.each(Object.keys(STATES) as State[])('with baselines: %s', (state) => {
    it.each(Object.keys(commands) as Command[])('%s', async (command) => {
      await inState(kind, state);
      // `review` asks origin only when this clone cannot know.
      const isBlind = !git('clone', 'for-each-ref', `refs/remotes/${remote}/${BRANCH}`);
      const had = git('clone', 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads');
      let expected = EXPECTED[state][command];
      if (command === 'review' && isBlind && state === 'only-remote') expected = new RegExp(fetchLine().replaceAll('+', '\\+'));
      if (expected === 'old') expected = state === 'behind' ? ['/new', '/one'] : ['/mine', '/new', '/one'];
      // This clone has the last commit of every branch and nothing before it.
      if (command === 'undo' && kind === 'depth 1, all branches' && (state === 'only-remote' || state === 'same')) expected = /git fetch --unshallow origin \+refs/;
      if (expected instanceof RegExp) expected = named(expected);
      const call = commands[command]();
      if (expected instanceof RegExp) {
        await expect(call).rejects.toThrow(expected);
        // A refusal changes nothing. `undo` may take over what origin has, as a save does.
        if (command === 'undo') return;
        expect(git('clone', 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads')).toBe(had);
        return;
      }
      const result = await call;
      expect(result).toEqual((expected as unknown[]).map((part) => (part instanceof RegExp ? expect.stringMatching(named(part)) : part)));
      if (command === 'doctor' || command === 'run' || !tipExists() || state === 'behind' || state === 'diverged') return;
      // What was saved can be shared with the command that is printed.
      type('clone', pushCommand(join(root, 'clone')));
      expect(git('origin.git', 'rev-parse', BRANCH)).toBe(tip('clone'));
    });
  });

  // R-1095
  it('says how to get older baselines when the last save was itself an undo', async () => {
    await inState(kind, 'ahead');
    await undoLastBaselines(join(root, 'clone'));
    git('clone', 'push', '-q', remote, BRANCH);
    const url = `file://${join(root, 'origin.git')}`;
    git('', 'clone', '-q', '--depth', '1', '--no-single-branch', '--origin', remote, url, `cut-${name}-${kind.replace(/\W/g, '')}`);
    await expect(undoLastBaselines(join(root, `cut-${name}-${kind.replace(/\W/g, '')}`))).rejects.toThrow(`git fetch --unshallow ${remote} +refs`);
  });

  it('review stops where it would begin a second branch, and goes on after the command that it prints', async () => {
    await STATES.none(kind);
    await share('/one');
    const message = await commands.review().then(() => '', (err: Error) => err.message);
    expect(message).toContain(fetchLine());
    expect(git('clone', 'branch', '--list', BRANCH)).toBe('');
    type('clone', fetchLine());
    expect(await commands.review()).toEqual(['/new', '/one']);
    git('clone', 'push', '-q', remote, BRANCH);
  });

  it('a refused push can be repaired with the commands that are printed', async () => {
    await STATES.none(kind);
    await commands.review();
    await share('/one');
    expect(() => git('clone', 'push', '-q', remote, BRANCH)).toThrow();
    // A push from a clone of one branch leaves no copy of what origin has, so `review` asks.
    if (kind === 'one branch' || kind === 'depth 1') await expect(commands.review()).rejects.toThrow(fetchLine());
    type('clone', fetchLine());
    const message = await commands.review().then(() => '', (err: Error) => err.message);
    type('clone', message.split('\n').at(-1)!);
    expect(await commands.review()).toEqual(['/new', '/one']);
    git('clone', 'push', '-q', remote, BRANCH);
  });

  it('without a connection, the last fetch counts, and nothing is taken for absent that is not', async () => {
    await STATES['only-remote'](kind);
    const knows = git('clone', 'for-each-ref', `refs/remotes/${remote}/${BRANCH}`) !== '';
    cutOff();
    if (knows) {
      expect(await commands.run()).toEqual(['/one']);
      expect(printed.join('\n')).toContain(`Could not refresh ${remote}/${BRANCH}`);
      expect((await commands.doctor())[1]).toMatch(named(/exists \(origin\)\. Could not refresh/));
    } else {
      for (const command of ['run', 'update', 'review', 'undo', 'prune'] as const) await expect(commands[command](), command).rejects.toThrow(named(/not known whether this project has baselines[\s\S]*git fetch origin \+refs/));
      const [status, message, fix] = await commands.doctor();
      expect([status, fix]).toEqual(['warn', `Check your connection and your access to ${remote}.`]);
      expect(message).toMatch(/it is not known whether/);
      expect(git('clone', 'branch', '--list', BRANCH)).toBe('');
    }
  });
});

const tipExists = (): boolean => git('clone', 'branch', '--list', BRANCH) !== '';

it('undo works in a clone with `--depth 1` after the command that it prints', async () => {
  await share('/one');
  await share('/two');
  clone('depth 1, all branches');
  const message = await commands.undo().then(() => '', (err: Error) => err.message);
  type('clone', message.split('\n').at(-1)!);
  expect(await commands.undo()).toEqual(['/one']);
});

it('a prune of the history, a save on top of it and another prune still know what origin has', async () => {
  await STATES.pruned('full');
  const dir = join(root, 'clone');
  expect(baselineBranch(dir).state).toBe('pruned');
  await save('clone', '/new');
  expect(baselineBranch(dir).state).toBe('pruned');
  expect(await commands.prune()).toEqual(['/one']);
  expect(baselineBranch(dir).state).toBe('pruned');
  expect(printed.join('\n')).toContain('To share this with CI: git push --force-with-lease=');
  // Somebody else saves now, so the push must not replace it, and neither may another prune.
  const command = pushCommand(dir);
  await share('/theirs');
  expect(() => type('clone', command)).toThrow();
  expect(baselineBranch(dir).state).toBe('diverged');
  await expect(commands.prune()).rejects.toThrow(/diverged/);
});

it('says so when git was cut off', async () => {
  await STATES.same('full');
  await share('/theirs');
  const bin = join(root, 'bin');
  mkdirSync(bin);
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  writeFileSync(join(bin, 'git'), `#!/bin/sh\nif [ "$1" = fetch ]; then exec sleep 60; fi\nexec ${real} "$@"\n`);
  chmodSync(join(bin, 'git'), 0o755);
  vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
  vi.resetModules();
  vi.doMock('../../src/utils/git.js', async (original) => ({ ...(await original<object>()), GIT_TIMEOUT: 1500 }));
  try {
    const fresh = await import('../../src/storage/baseline-state.js');
    const found = fresh.baselineBranch(join(root, 'clone'));
    expect(found).toMatchObject({ state: 'same', problem: 'git fetch took longer than 1.5 seconds and was stopped' });
  } finally {
    vi.doUnmock('../../src/utils/git.js');
  }
  rmSync(bin, { recursive: true });
  expect(readFileSync(join(root, 'clone/frontguard.config.json'), 'utf8')).toContain('/one');
});

describe('with several remotes', () => {
  const HINT = `The remote upstream has baselines. If they belong to this project, get them with:`;
  const COMMAND = `git branch ${BRANCH} upstream/${BRANCH}`;
  const said = (): number => printed.join('\n').split(HINT).length - 1;
  /** A fork without baselines, next to the project that has some. The same is true for a project next to one it has nothing to do with. */
  const fork = async (): Promise<void> => {
    await share('/one');
    git('.', 'clone', '-q', '--bare', '--single-branch', '-b', 'main', `file://${join(root, 'origin.git')}`, 'fork.git');
    git('.', 'clone', '-q', `file://${join(root, 'fork.git')}`, 'clone');
    git('clone', 'remote', 'add', 'upstream', `file://${join(root, 'origin.git')}`);
    git('clone', 'fetch', '-q', 'upstream');
  };

  it.each([
    ['run', []], ['update', ['/new']], ['review', ['/new']], ['undo', ['nothing to take back']], ['prune', ['nothing to prune']],
  ] as const)('%s works, and says once that another remote has baselines', async (command, expected) => {
    await fork();
    expect(await commands[command]()).toEqual(expected);
    expect(said()).toBe(1);
    expect(printed.join('\n')).toContain(COMMAND);
  });

  it('go on as if the other remote was not there once there are baselines', async () => {
    await fork();
    const [status, , fix] = await commands.doctor();
    expect(status).toBe('warn');
    expect(fix).toContain(`${HINT}\n${COMMAND}`);
    await commands.update();
    printed = [];
    expect(await commands.review()).toEqual(['/new']);
    // The config does not list the page of this test.
    expect(await commands.prune()).toEqual([]);
    expect((await commands.doctor())[0]).toBe('pass');
    expect(said()).toBe(0);
    type('clone', pushCommand(join(root, 'clone')));
    expect(git('fork.git', 'rev-parse', BRANCH)).toBe(tip('clone'));
  });

  it('the command of the hint gets the baselines', async () => {
    await fork();
    type('clone', COMMAND);
    expect(await commands.run()).toEqual(['/one']);
    expect(pushCommand(join(root, 'clone'))).toBe(`git push origin ${BRANCH}`);
  });

  it('a branch of a fork uses the baselines of the project, and never a second set', async () => {
    await share('/one');
    remote = 'company';
    clone('full');
    git('.', 'init', '-q', '--bare', 'fork.git');
    git('clone', 'remote', 'add', 'myfork', `file://${join(root, 'fork.git')}`);
    git('clone', 'checkout', '-qb', 'feat');
    git('clone', 'push', '-qu', 'myfork', 'feat');
    expect(await commands.run()).toEqual(['/one']);
    expect(said()).toBe(0);
    // With a branch of its own that follows the project, newer baselines there are seen too.
    git('clone', 'branch', '-f', BRANCH, `company/${BRANCH}`);
    await share('/two');
    expect(await commands.run()).toEqual(['/one', '/two']);
    expect(pushCommand(join(root, 'clone'))).toBe(`git push company ${BRANCH}`);
  });

  it('an old copy of the baselines in a fork is never used, whatever the branch follows', async () => {
    await share('/one');
    remote = 'company';
    // Its name comes first in the alphabet.
    git('.', 'clone', '-q', '--bare', `file://${join(root, 'origin.git')}`, 'fork.git');
    await share('/two');
    clone('full');
    git('clone', 'remote', 'add', 'alice', `file://${join(root, 'fork.git')}`);
    git('clone', 'fetch', '-q', 'alice');
    const name = (): string => baselineBranch(join(root, 'clone'), { ask: 'never' }).name;
    git('clone', 'checkout', '-qb', 'feat');
    expect(name()).toBe('company');
    git('clone', 'push', '-qu', 'alice', 'feat');
    expect(name()).toBe('company');
    expect(await commands.run()).toEqual(['/one', '/two']);
    git('clone', 'checkout', '-q', '--detach');
    expect(name()).toBe('company');
    // The fork was fetched later than the project, which has newer ones by now.
    git('clone', 'update-ref', `refs/remotes/company/${BRANCH}`, `company/${BRANCH}~1`);
    git('fork.git', 'fetch', '-q', `file://${join(root, 'origin.git')}`, `${BRANCH}:${BRANCH}`);
    git('clone', 'fetch', '-q', 'alice');
    await share('/three');
    expect(await commands.run()).toEqual(['/one', '/three', '/two']);
    expect(name()).toBe('company');
    // One that does not answer may have newer ones.
    printed = [];
    git('clone', 'remote', 'set-url', 'alice', join(root, 'nowhere'));
    await commands.run();
    expect(printed.join('\n')).toMatch(/alice did not answer, and may have newer baselines than \w+/);
    expect(printed.join('\n')).not.toContain('Could not refresh');
    // Neither has all of the other: the one that main follows.
    git('clone', 'update-ref', `refs/remotes/alice/${BRANCH}`, git('clone', 'commit-tree', '-m', 'other', `company/${BRANCH}^{tree}`));
    expect(name()).toBe('company');
    git('clone', 'branch', '-q', '-u', 'alice/feat', 'main');
    expect(name()).toBe('alice');
  });

  it('take origin, then the only one, then the one that the baselines follow or that has them, then the one of this branch', async () => {
    await share('/one');
    remote = 'gitlab';
    clone('full');
    const dir = join(root, 'clone');
    const name = (): string => baselineBranch(dir, { ask: 'never' }).name;
    expect(name()).toBe('gitlab');
    git('clone', 'remote', 'add', 'backup', join(root, 'nowhere'));
    expect(name()).toBe('gitlab');
    git('clone', 'branch', '--unset-upstream');
    expect(name()).toBe('gitlab');
    git('clone', 'update-ref', '-d', `refs/remotes/gitlab/${BRANCH}`);
    git('clone', 'branch', '-q', '-u', 'gitlab/main');
    // Baselines on a remote that shares nothing with this project are of another one.
    git('clone', 'update-ref', `refs/remotes/backup/${BRANCH}`, git('first', 'rev-parse', BRANCH));
    expect(name()).toBe('gitlab');
    git('clone', 'update-ref', 'refs/remotes/backup/main', 'HEAD');
    expect(name()).toBe('backup');
    git('clone', 'config', `branch.${BRANCH}.remote`, 'gitlab');
    expect(name()).toBe('gitlab');
    git('clone', 'remote', 'add', 'origin', join(root, 'nowhere'));
    expect(name()).toBe('origin');
    expect(pushCommand(dir)).toBe(`git push origin ${BRANCH}`);
  });
});

it('saves the first baselines in a repository with SHA-256', async () => {
  mkdirSync(join(root, 'long'));
  git('long', 'init', '-q', '--object-format=sha256');
  await save('long', '/one');
  expect(pages('long')).toEqual(['/one']);
  expect(tip('long')).toHaveLength(64);
});

it('says on a line of its own that there is no remote to push to', async () => {
  await save('first', '/one');
  expect(beforePush(join(root, 'first'))).toBe('');
  git('first', 'remote', 'remove', 'origin');
  expect(beforePush(join(root, 'first'))).toMatch(/no remote yet.*\n$/);
  expect(pushCommand(join(root, 'first'))).toBe(`git push origin ${BRANCH}`);
});

it('CI compares with the baselines of the only remote', async () => {
  await share('/one');
  remote = 'gitlab';
  clone('one branch');
  vi.stubEnv('CI', 'true');
  expect(await commands.run()).toEqual(['/one']);
  git('origin.git', 'update-ref', '-d', `refs/heads/${BRANCH}`);
  await expect(commands.run()).rejects.toThrow(`git push gitlab ${BRANCH}`);
});

it('review says that there is no finished run, and what is wrong with one that cannot be read', async () => {
  clone('full');
  const cwd = join(root, 'clone');
  const reportDir = join(cwd, 'report');
  const review = () => runReview({ cwd, reportDir, all: true, confirmBaselines: true, config: { version: 1, baseUrl: 'http://127.0.0.1:1' } as unknown as FrontguardConfig });
  expect(await review()).toMatchObject({ exitCode: 2, message: `There is no finished run to review in ${reportDir}. Run \`npx -p @frontguard/cli frontguard run\` first.` });
  mkdirSync(reportDir);
  writeFileSync(join(reportDir, 'review.json'), '{');
  expect(await review()).toMatchObject({ exitCode: 2, message: expect.stringMatching(/review\.json .*invalid/) });
});
