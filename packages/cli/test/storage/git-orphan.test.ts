import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DivergedBaselinesError, MissingBaselinesError, SetupError } from '../../src/core/pipeline-errors.js';
import type { BaselineManifest } from '../../src/core/types.js';
import { logger } from '../../src/utils/logger.js';
import {
  sanitizeRoutePath,
  GitOrphanStorage,
  gitSpawnErrorMessage,
} from '../../src/storage/git-orphan.js';

describe('sanitizeRoutePath', () => {
  it('strips leading slash from normal routes', () => {
    expect(sanitizeRoutePath('/checkout/step-1')).toBe('checkout/step-1');
  });

  it('converts root path / to _root', () => {
    expect(sanitizeRoutePath('/')).toBe('_root');
  });

  it('sanitizes path traversal attempts', () => {
    const result = sanitizeRoutePath('../../etc/passwd');
    expect(result).not.toContain('..');
    // No path traversal should survive
    expect(result).not.toMatch(/\.\./);
    // Should produce something like: ____etc_passwd
    expect(result).toMatch(/^[a-zA-Z0-9_\-\/]+$/);
  });

  it('converts empty string to _root', () => {
    expect(sanitizeRoutePath('')).toBe('_root');
  });

  it('strips special characters', () => {
    const result = sanitizeRoutePath('/hello?foo=bar&baz=1');
    // ? = & should be replaced with _
    expect(result).not.toContain('?');
    expect(result).not.toContain('=');
    expect(result).not.toContain('&');
    expect(result).toMatch(/^[a-zA-Z0-9_\-\/]+$/);
  });

  it('converts single dot to _root', () => {
    expect(sanitizeRoutePath('.')).toBe('_root');
  });

  it('handles route with hyphens and underscores', () => {
    expect(sanitizeRoutePath('/my-route/sub_page')).toBe('my-route/sub_page');
  });

  it('strips multiple leading slashes', () => {
    expect(sanitizeRoutePath('///foo')).toBe('foo');
  });

  it('strips trailing and repeated slashes', () => {
    expect(sanitizeRoutePath('/about/')).toBe('about');
    expect(sanitizeRoutePath('/docs//intro')).toBe('docs/intro');
    expect(sanitizeRoutePath('https://example.com/')).toBe('https_/example_com');
  });

  it('handles deeply nested paths', () => {
    expect(sanitizeRoutePath('/a/b/c/d/e')).toBe('a/b/c/d/e');
  });

  it('handles URL-encoded characters', () => {
    const result = sanitizeRoutePath('/hello%20world');
    // % should be replaced with _
    expect(result).not.toContain('%');
    expect(result).toMatch(/^[a-zA-Z0-9_\-\/]+$/);
  });
});

describe('GitOrphanStorage', () => {
  it('can be instantiated without throwing', () => {
    // Use a temporary path — we're not calling init() so no git ops happen
    const storage = new GitOrphanStorage('/tmp/fake-repo');
    expect(storage).toBeDefined();
    expect(storage).toBeInstanceOf(GitOrphanStorage);
  });

  it('can be instantiated with a custom branch name', () => {
    const storage = new GitOrphanStorage('/tmp/fake-repo', { branch: 'my-baselines' });
    expect(storage).toBeDefined();
  });

  it('throws if readBaseline is called before init', async () => {
    const storage = new GitOrphanStorage('/tmp/fake-repo');
    await expect(storage.readBaseline('/test', 1440, 'chromium')).rejects.toThrow('not initialized');
  });

  it('throws if writeBaseline is called before init', async () => {
    const storage = new GitOrphanStorage('/tmp/fake-repo');
    await expect(storage.writeBaseline('/test', 1440, 'chromium', Buffer.from('png'))).rejects.toThrow('not initialized');
  });

  it('throws if readManifest is called before init', async () => {
    const storage = new GitOrphanStorage('/tmp/fake-repo');
    await expect(storage.readManifest()).rejects.toThrow('not initialized');
  });

  it('throws if writeManifest is called before init', async () => {
    const storage = new GitOrphanStorage('/tmp/fake-repo');
    const manifest = {
      schemaVersion: 1,
      createdBy: 'test',
      updatedAt: new Date().toISOString(),
      routes: {},
    };
    await expect(storage.writeManifest(manifest)).rejects.toThrow('not initialized');
  });
});

/**
 * Regression coverage for install-2: a git spawn whose output overflows the
 * buffer must NOT surface the cryptic `spawnSync git ENOBUFS`, and the per-spawn
 * buffer must be large enough that reading/writing real baselines never hits the
 * 1 MiB Node default in the first place.
 */
describe('gitSpawnErrorMessage (install-2)', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'fg-git-err-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('maps an ENOBUFS failure to a friendly node_modules error (not the raw ENOBUFS)', () => {
    // Simulate the worktree path resolving to a dir that contains node_modules.
    mkdirSync(join(dir, 'node_modules'), { recursive: true });
    const err = Object.assign(new Error('spawnSync git ENOBUFS'), { code: 'ENOBUFS' });

    const msg = gitSpawnErrorMessage('rm', err, dir);

    expect(msg).toContain('node_modules');
    expect(msg).toContain('.gitignore');
    // The cryptic raw form must be gone.
    expect(msg).not.toBe('git rm failed: spawnSync git ENOBUFS');
  });

  it('detects ENOBUFS by message text even when code is absent', () => {
    const err = new Error('some wrapper: spawnSync git ENOBUFS');
    const msg = gitSpawnErrorMessage('checkout', err, dir); // no node_modules in dir
    expect(msg).toMatch(/large tracked directory|node_modules/);
    expect(msg).not.toContain('failed: some wrapper');
  });

  it('passes non-ENOBUFS errors through with the original message', () => {
    const err = new Error('fatal: not a git repository');
    const msg = gitSpawnErrorMessage('status', err, dir);
    expect(msg).toBe('git status failed: fatal: not a git repository');
  });
});

describe('GitOrphanStorage maxBuffer (install-2)', () => {
  let repoDir: string;

  function git(...args: string[]): void {
    execFileSync('git', args, { cwd: repoDir, stdio: 'pipe' });
  }

  beforeEach(() => {
    repoDir = mkdtempSync(join(tmpdir(), 'fg-orphan-repo-'));
    git('init', '--quiet');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    git('config', 'commit.gpgsign', 'false');
    writeFileSync(join(repoDir, 'README.md'), '# fixture\n');
    git('add', '-A');
    git('commit', '--quiet', '-m', 'initial');
  });

  afterEach(() => {
    rmSync(repoDir, { recursive: true, force: true });
  });

  it('round-trips a baseline larger than the 1 MiB default buffer without ENOBUFS', async () => {
    const storage = new GitOrphanStorage(repoDir, { mode: 'update' });
    await storage.init();

    // 2 MiB payload — reading this back via `git show` would throw ENOBUFS
    // under Node's 1 MiB execFileSync default; the raised maxBuffer fixes it.
    const big = Buffer.alloc(2 * 1024 * 1024, 7);
    await storage.writeBaseline('/big', 1440, 'chromium', big);

    const read = await storage.readBaseline('/big', 1440, 'chromium');
    expect(read).not.toBeNull();
    expect(read!.length).toBeGreaterThan(1024 * 1024);
    expect(read!.equals(big)).toBe(true);
  }, 30_000);

  it.each(['/about/', '/docs//intro', 'https://example.com/pricing/'])(
    'finds the baseline it saved for %s',
    async (route) => {
      const storage = new GitOrphanStorage(repoDir, { mode: 'update' });
      await storage.init();
      const shot = Buffer.from('approved');
      await storage.writeBaseline(route, 390, 'chromium', shot);
      expect(await storage.readBaseline(route, 390, 'chromium')).toEqual(shot);
    },
    30_000,
  );

  it('saves baselines whose names an ignore file of the project or the person covers', async () => {
    const ignores = join(repoDir, 'my-ignores');
    writeFileSync(ignores, 'build/\n*.png\nmanifest.json\n');
    git('config', 'core.excludesFile', ignores);
    const storage = new GitOrphanStorage(repoDir, { mode: 'update' });
    await storage.init();
    const shot = Buffer.from('approved');
    await storage.writeBaseline('/build', 390, 'chromium', shot);
    expect(await storage.readBaseline('/build', 390, 'chromium')).toEqual(shot);
  }, 30_000);

  it('creates the orphan branch without disturbing a dirty working tree', async () => {
    const uncommitted = join(repoDir, 'frontguard.config.ts');
    writeFileSync(uncommitted, 'export default { baseUrl: "http://localhost:3000" };\n');

    const storage = new GitOrphanStorage(repoDir, { mode: 'update' });
    await expect(storage.init()).resolves.toBeUndefined();

    expect(existsSync(uncommitted)).toBe(true);
    expect(readFileSync(uncommitted, 'utf8')).toContain('baseUrl');
  });

  it('does not create baseline state during comparison initialization', async () => {
    // Pin the precondition: this asserts LOCAL comparison behaviour. In CI,
    // compare mode deliberately fails closed when no origin remote exists
    // (src/storage/git-orphan.ts:242-247), which is a different contract
    // covered by its own tests. Without this stub the test inherits the
    // ambient CI variable and passes or fails depending on the shell.
    vi.stubEnv('CI', 'false');

    const storage = new GitOrphanStorage(repoDir);

    await storage.init();

    expect(execFileSync('git', ['branch', '--list', 'frontguard-baselines'], {
      cwd: repoDir,
      encoding: 'utf8',
    }).trim()).toBe('');
    await expect(storage.hasBaselines()).resolves.toBe(false);
    await expect(storage.readBaseline('/missing', 1440, 'chromium')).resolves.toBeNull();
    await expect(
      storage.writeBaseline('/missing', 1440, 'chromium', Buffer.from('png')),
    ).rejects.toThrow('explicit update mode');
  });

  it('returns null only when the requested baseline path is absent', async () => {
    const storage = new GitOrphanStorage(repoDir, { mode: 'update' });
    await storage.init();

    await expect(storage.readBaseline('/missing', 1440, 'chromium')).resolves.toBeNull();
  });

  it('keeps git output off the terminal when a page is new or a baseline is written', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const storage = new GitOrphanStorage(repoDir, { mode: 'update' });
      await storage.init();
      await storage.writeBaseline('/home', 1440, 'chromium', Buffer.from('png'));
      await expect(storage.readBaseline('/missing', 1440, 'chromium')).resolves.toBeNull();
      const printed = stderr.mock.calls.map(([chunk]) => String(chunk)).join('');
      expect(printed).not.toMatch(/fatal:|Preparing worktree/);
    } finally {
      stderr.mockRestore();
    }
  });

  it('propagates git failures instead of treating them as missing baselines', async () => {
    const storage = new GitOrphanStorage(repoDir, { mode: 'update' });
    await storage.init();
    git('update-ref', '-d', 'refs/heads/frontguard-baselines');

    await expect(storage.readBaseline('/missing', 1440, 'chromium')).rejects.toThrow(
      'Could not read baseline',
    );
  });
});

describe('GitOrphanStorage remote branch adoption', () => {
  let rootDir: string;

  function git(cwd: string, ...args: string[]): string {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  }

  beforeEach(() => {
    rootDir = mkdtempSync(join(tmpdir(), 'fg-orphan-remote-'));
    vi.stubEnv('CI', 'false');
    // Isolate from ambient git config. createRemoteFixture configures an
    // identity on `sourceDir`, but tests that clone from the bare remote get a
    // fresh repo with none, and production code then commits a baseline into
    // it. A developer machine has a global user.name/user.email so this passes
    // locally; a CI runner has neither, so `git commit` fails there. Setting
    // the identity through the environment covers every repo created, cloned,
    // or written to in this block at once.
    vi.stubEnv('GIT_AUTHOR_NAME', 'Test');
    vi.stubEnv('GIT_AUTHOR_EMAIL', 'test@example.com');
    vi.stubEnv('GIT_COMMITTER_NAME', 'Test');
    vi.stubEnv('GIT_COMMITTER_EMAIL', 'test@example.com');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(rootDir, { recursive: true, force: true });
  });

  function createRemoteFixture(expected: Buffer): {
    sourceDir: string;
    remoteDir: string;
  } {
    const sourceDir = join(rootDir, 'source');
    const remoteDir = join(rootDir, 'remote.git');
    mkdirSync(sourceDir);

    git(sourceDir, 'init', '--quiet', '--initial-branch=main');
    git(sourceDir, 'config', 'user.email', 'test@example.com');
    git(sourceDir, 'config', 'user.name', 'Test');
    git(sourceDir, 'config', 'commit.gpgsign', 'false');
    writeFileSync(join(sourceDir, 'README.md'), '# fixture\n');
    git(sourceDir, 'add', 'README.md');
    git(sourceDir, 'commit', '--quiet', '-m', 'initial');

    git(rootDir, 'init', '--quiet', '--bare', remoteDir);
    git(sourceDir, 'remote', 'add', 'origin', remoteDir);
    git(sourceDir, 'push', '--quiet', 'origin', 'main');

    git(sourceDir, 'checkout', '--quiet', '--orphan', 'frontguard-baselines');
    git(sourceDir, 'rm', '--quiet', '-rf', '.');
    const baselineDir = join(sourceDir, 'baselines', 'home', '1440');
    mkdirSync(baselineDir, { recursive: true });
    writeFileSync(join(baselineDir, 'chromium.png'), expected);
    writeFileSync(
      join(sourceDir, 'manifest.json'),
      JSON.stringify({ schemaVersion: 1, createdBy: 'test', updatedAt: '2026-08-29', routes: {} }),
    );
    git(sourceDir, 'add', '-A');
    git(sourceDir, 'commit', '--quiet', '-m', 'baseline');
    git(sourceDir, 'push', '--quiet', 'origin', 'frontguard-baselines');

    return { sourceDir, remoteDir };
  }

  it('fetches a remote-only baseline branch in a full clone', async () => {
    const expected = Buffer.from('accepted-png');
    const { remoteDir } = createRemoteFixture(expected);
    const cloneDir = join(rootDir, 'clone');

    git(rootDir, 'clone', '--quiet', '--branch', 'main', remoteDir, cloneDir);
    git(cloneDir, 'update-ref', '-d', 'refs/remotes/origin/frontguard-baselines');
    expect(git(cloneDir, 'branch', '--list', 'frontguard-baselines')).toBe('');

    const storage = new GitOrphanStorage(cloneDir);
    await storage.init();

    expect(await storage.readBaseline('/home', 1440, 'chromium')).toEqual(expected);
    expect(git(cloneDir, 'branch', '--list', 'frontguard-baselines')).toBe('');
  });

  it('adopts a remote-only baseline branch in a single-branch shallow clone', async () => {
    const expected = Buffer.from('shallow-accepted-png');
    const { remoteDir } = createRemoteFixture(expected);
    const cloneDir = join(rootDir, 'shallow-clone');

    git(
      rootDir,
      'clone',
      '--quiet',
      '--depth=1',
      '--single-branch',
      '--branch',
      'main',
      `file://${remoteDir}`,
      cloneDir,
    );

    const storage = new GitOrphanStorage(cloneDir);
    await storage.init();

    expect(await storage.readBaseline('/home', 1440, 'chromium')).toEqual(expected);
  });

  it('fast-forwards a stale local baseline branch in CI', async () => {
    const initial = Buffer.from('initial-png');
    const latest = Buffer.from('latest-png');
    const { sourceDir, remoteDir } = createRemoteFixture(initial);
    const cloneDir = join(rootDir, 'stale-clone');
    git(rootDir, 'clone', '--quiet', '--branch', 'main', remoteDir, cloneDir);

    await new GitOrphanStorage(cloneDir).init();

    writeFileSync(join(sourceDir, 'baselines', 'home', '1440', 'chromium.png'), latest);
    git(sourceDir, 'add', '-A');
    git(sourceDir, 'commit', '--quiet', '-m', 'update baseline');
    git(sourceDir, 'push', '--quiet', 'origin', 'frontguard-baselines');

    vi.stubEnv('CI', 'true');
    const refreshed = new GitOrphanStorage(cloneDir);
    await refreshed.init();
    expect(await refreshed.readBaseline('/home', 1440, 'chromium')).toEqual(latest);
  });

  it('reads a newly published remote baseline locally without moving the local branch', async () => {
    const initial = Buffer.from('initial-png');
    const latest = Buffer.from('latest-png');
    const { sourceDir, remoteDir } = createRemoteFixture(initial);
    const cloneDir = join(rootDir, 'local-refresh-clone');
    git(rootDir, 'clone', '--quiet', '--branch', 'main', remoteDir, cloneDir);

    const updater = new GitOrphanStorage(cloneDir, { mode: 'update' });
    await updater.init();
    const localCommit = git(cloneDir, 'rev-parse', 'frontguard-baselines');

    writeFileSync(join(sourceDir, 'baselines', 'home', '1440', 'chromium.png'), latest);
    git(sourceDir, 'add', '-A');
    git(sourceDir, 'commit', '--quiet', '-m', 'publish newer baseline');
    git(sourceDir, 'push', '--quiet', 'origin', 'frontguard-baselines');

    const comparison = new GitOrphanStorage(cloneDir);
    await comparison.init();

    expect(await comparison.readBaseline('/home', 1440, 'chromium')).toEqual(latest);
    expect(git(cloneDir, 'rev-parse', 'frontguard-baselines')).toBe(localCommit);
  });

  it('preserves unpublished local baseline commits in update mode', async () => {
    const initial = Buffer.from('initial-png');
    const local = Buffer.from('local-unpublished-png');
    const { remoteDir } = createRemoteFixture(initial);
    const cloneDir = join(rootDir, 'ahead-clone');
    git(rootDir, 'clone', '--quiet', '--branch', 'main', remoteDir, cloneDir);

    const storage = new GitOrphanStorage(cloneDir, { mode: 'update' });
    await storage.init();
    await storage.writeBaseline('/home', 1440, 'chromium', local);

    vi.stubEnv('CI', 'true');
    const refreshed = new GitOrphanStorage(cloneDir, { mode: 'update' });
    await refreshed.init();
    expect(await refreshed.readBaseline('/home', 1440, 'chromium')).toEqual(local);
  });

  // R-860
  it('says how to add the remote that CI compares with', async () => {
    const dir = join(rootDir, 'no-remote');
    git(rootDir, 'init', '--quiet', dir);
    vi.stubEnv('CI', 'true');
    const failed = new GitOrphanStorage(dir).init();
    await expect(failed).rejects.toBeInstanceOf(SetupError);
    await expect(failed).rejects.toThrow('git remote add origin <address of the repository>');
  });

  it('rejects unpublished local baseline commits during CI comparison', async () => {
    const initial = Buffer.from('initial-png');
    const { remoteDir } = createRemoteFixture(initial);
    const cloneDir = join(rootDir, 'ahead-comparison-clone');
    git(rootDir, 'clone', '--quiet', '--branch', 'main', remoteDir, cloneDir);

    const updater = new GitOrphanStorage(cloneDir, { mode: 'update' });
    await updater.init();
    await updater.writeBaseline('/home', 1440, 'chromium', Buffer.from('unpublished-png'));

    vi.stubEnv('CI', 'true');
    const comparison = new GitOrphanStorage(cloneDir);
    await expect(comparison.init()).rejects.toThrow('refuses unpublished baseline commits');
    await expect(comparison.readBaseline('/home', 1440, 'chromium')).rejects.toThrow(
      'not initialized',
    );
  });

  it('does not fall back to a stale local branch deleted from origin in CI', async () => {
    const expected = Buffer.from('published-png');
    const { sourceDir, remoteDir } = createRemoteFixture(expected);
    const cloneDir = join(rootDir, 'deleted-remote-clone');
    git(rootDir, 'clone', '--quiet', '--branch', 'main', remoteDir, cloneDir);

    vi.stubEnv('CI', 'true');
    const comparison = new GitOrphanStorage(cloneDir);
    await comparison.init();
    expect(await comparison.readBaseline('/home', 1440, 'chromium')).toEqual(expected);

    git(sourceDir, 'push', '--quiet', 'origin', '--delete', 'frontguard-baselines');

    await expect(comparison.init()).rejects.toThrow(MissingBaselinesError);
    await expect(comparison.readBaseline('/home', 1440, 'chromium')).rejects.toThrow(
      'not initialized',
    );
  });

  it('pins CI comparison reads to the fetched remote commit', async () => {
    const published = Buffer.from('published-png');
    const { remoteDir } = createRemoteFixture(published);
    const cloneDir = join(rootDir, 'pinned-comparison-clone');
    git(rootDir, 'clone', '--quiet', '--branch', 'main', remoteDir, cloneDir);

    vi.stubEnv('CI', 'true');
    const comparison = new GitOrphanStorage(cloneDir);
    await comparison.init();

    const updater = new GitOrphanStorage(cloneDir, { mode: 'update' });
    await updater.init();
    await updater.writeBaseline('/home', 1440, 'chromium', Buffer.from('unpublished-png'));

    expect(await comparison.readBaseline('/home', 1440, 'chromium')).toEqual(published);
  });

  it('treats CI=false as local development and keeps an existing baseline offline', async () => {
    const expected = Buffer.from('offline-png');
    const { remoteDir } = createRemoteFixture(expected);
    const cloneDir = join(rootDir, 'offline-clone');
    git(rootDir, 'clone', '--quiet', '--branch', 'main', remoteDir, cloneDir);
    await new GitOrphanStorage(cloneDir, { mode: 'update' }).init();
    git(cloneDir, 'remote', 'set-url', 'origin', join(rootDir, 'missing.git'));
    vi.stubEnv('CI', 'false');

    const offline = new GitOrphanStorage(cloneDir);
    await expect(offline.init()).resolves.toBeUndefined();
    expect(await offline.readBaseline('/home', 1440, 'chromium')).toEqual(expected);
  });

  it('warns once when origin does not answer, although an update opens the storage twice', async () => {
    const { remoteDir } = createRemoteFixture(Buffer.from('initial-png'));
    const cloneDir = join(rootDir, 'offline-update-clone');
    git(rootDir, 'clone', '--quiet', '--branch', 'main', remoteDir, cloneDir);
    await new GitOrphanStorage(cloneDir, { mode: 'update' }).init();
    git(cloneDir, 'remote', 'set-url', 'origin', join(rootDir, 'missing.git'));
    vi.stubEnv('CI', '');
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      const update = new GitOrphanStorage(cloneDir, { mode: 'update' });
      await update.init({ create: false });
      await update.init();
      expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Could not refresh origin/frontguard-baselines'));
    } finally {
      warn.mockRestore();
    }
  });

  it('fails closed when CI cannot refresh the remote baseline branch', async () => {
    const { remoteDir } = createRemoteFixture(Buffer.from('initial-png'));
    const cloneDir = join(rootDir, 'network-failure-clone');
    git(rootDir, 'clone', '--quiet', '--branch', 'main', remoteDir, cloneDir);
    await new GitOrphanStorage(cloneDir).init();
    git(cloneDir, 'remote', 'set-url', 'origin', join(rootDir, 'missing.git'));
    vi.stubEnv('CI', 'true');

    await expect(new GitOrphanStorage(cloneDir).init()).rejects.toThrow(
      'Could not check origin/frontguard-baselines',
    );
  });

  /** A clone and its remote both save a baseline that the other one misses. */
  async function createDivergedClone(): Promise<string> {
    const { sourceDir, remoteDir } = createRemoteFixture(Buffer.from('initial-png'));
    const cloneDir = join(rootDir, 'diverged-clone');
    git(rootDir, 'clone', '--quiet', '--branch', 'main', remoteDir, cloneDir);

    const localStorage = new GitOrphanStorage(cloneDir, { mode: 'update' });
    await localStorage.init();
    await localStorage.writeBaseline('/home', 1440, 'chromium', Buffer.from('local-png'));

    writeFileSync(
      join(sourceDir, 'baselines', 'home', '1440', 'chromium.png'),
      Buffer.from('remote-png'),
    );
    git(sourceDir, 'add', '-A');
    git(sourceDir, 'commit', '--quiet', '-m', 'remote baseline update');
    git(sourceDir, 'push', '--quiet', 'origin', 'frontguard-baselines');
    return cloneDir;
  }

  it('rejects divergent local and remote baseline histories in CI', async () => {
    const cloneDir = await createDivergedClone();
    vi.stubEnv('CI', 'true');
    await expect(new GitOrphanStorage(cloneDir).init()).rejects.toThrow(DivergedBaselinesError);
  });

  it('says how to join two histories, compares with the local one, and saves nothing that origin would refuse', async () => {
    const cloneDir = await createDivergedClone();
    vi.stubEnv('CI', '');
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      const comparison = new GitOrphanStorage(cloneDir);
      await comparison.init();
      expect(await comparison.readBaseline('/home', 1440, 'chromium')).toEqual(Buffer.from('local-png'));
      expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('This run compares with yours.'));
    } finally {
      warn.mockRestore();
    }

    const update = new GitOrphanStorage(cloneDir, { mode: 'update' });
    const refused = await update.init({ create: false }).catch((err: unknown) => err);
    expect(refused).toBeInstanceOf(DivergedBaselinesError);

    // The last line of the message is the command that solves it.
    const [command, ...args] = (refused as Error).message.split('\n').at(-1)!.split(' ');
    expect(command).toBe('git');
    git(cloneDir, ...args);
    await update.init();
    expect(await update.readBaseline('/home', 1440, 'chromium')).toEqual(Buffer.from('remote-png'));
  });

  it('goes on from the last fetched baselines without the network, so origin accepts the push', async () => {
    const { remoteDir } = createRemoteFixture(Buffer.from('published-png'));
    const cloneDir = join(rootDir, 'colleague');
    git(rootDir, 'clone', '--quiet', '--branch', 'main', remoteDir, cloneDir);
    const url = git(cloneDir, 'remote', 'get-url', 'origin');
    git(cloneDir, 'remote', 'set-url', 'origin', join(rootDir, 'unreachable.git'));

    const reader = new GitOrphanStorage(cloneDir, { offline: true });
    await reader.init();
    expect(await reader.readBaseline('/home', 1440, 'chromium')).toEqual(Buffer.from('published-png'));

    const writer = new GitOrphanStorage(cloneDir, { mode: 'update', offline: true });
    await writer.init();
    await writer.writeBaseline('/new', 1440, 'chromium', Buffer.from('new-png'));

    git(cloneDir, 'remote', 'set-url', 'origin', url);
    git(cloneDir, 'push', '--quiet', 'origin', 'frontguard-baselines');
    const files = git(remoteDir, 'ls-tree', '-r', '--name-only', 'frontguard-baselines');
    expect(files).toContain('baselines/home/1440/chromium.png');
    expect(files).toContain('baselines/new/1440/chromium.png');
  });

  it('starts empty in CI only when the caller allows it, and never from a stale local branch', async () => {
    const { sourceDir, remoteDir } = createRemoteFixture(Buffer.from('published-png'));
    const cloneDir = join(rootDir, 'monitor-clone');
    git(rootDir, 'clone', '--quiet', '--branch', 'main', remoteDir, cloneDir);
    await new GitOrphanStorage(cloneDir, { mode: 'update' }).init();
    git(sourceDir, 'push', '--quiet', 'origin', '--delete', 'frontguard-baselines');
    vi.stubEnv('CI', 'true');

    await expect(new GitOrphanStorage(cloneDir).init()).rejects.toThrow(MissingBaselinesError);
    const monitor = new GitOrphanStorage(cloneDir, { mayBeEmpty: true });
    await monitor.init();
    expect(await monitor.readBaseline('/home', 1440, 'chromium')).toBeNull();
  });
});

describe('GitOrphanStorage in a repository without commits', () => {
  let repoDir: string;

  beforeEach(() => {
    repoDir = mkdtempSync(join(tmpdir(), 'fg-orphan-unborn-'));
    execFileSync('git', ['init', '--quiet', '--initial-branch=main'], {
      cwd: repoDir,
      stdio: 'pipe',
    });
  });

  afterEach(() => {
    rmSync(repoDir, { recursive: true, force: true });
  });

  it('creates baselines while preserving uncommitted project files', async () => {
    const configPath = join(repoDir, 'frontguard.config.ts');
    writeFileSync(configPath, 'export default { baseUrl: "http://localhost:3000" };\n');

    const storage = new GitOrphanStorage(repoDir, { mode: 'update' });
    await storage.init();

    expect(existsSync(configPath)).toBe(true);
    const version = readFileSync(new URL('../../../../VERSION', import.meta.url), 'utf8').trim();
    expect(await storage.readManifest()).toMatchObject({
      schemaVersion: 2,
      createdBy: `frontguard@${version}`,
      routes: {},
    });
  });

  it('creates nothing when it only checks whether baselines can be saved', async () => {
    await new GitOrphanStorage(repoDir, { mode: 'update' }).init({ create: false });
    const branches = execFileSync('git', ['branch', '--list'], { cwd: repoDir, encoding: 'utf8' });
    expect(branches).toBe('');
  });

  // R-840
  it('says that the disk is full at once, although git names a lock file', async () => {
    const storage = new GitOrphanStorage(repoDir, { mode: 'update' });
    await storage.init();
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    vi.spyOn(storage as unknown as { gitIn: () => string }, 'gitIn').mockImplementation(() => {
      throw new Error("fatal: Unable to create '/x/index.lock': No space left on device");
    });
    await expect(storage.writeBaselines([{ route: '/', viewport: 1440, browser: 'chromium', buffer: Buffer.from('png') }], { schemaVersion: 1, createdBy: 't', updatedAt: '2026-01-01T00:00:00.000Z', routes: {} })).rejects.toThrow('No space left on device');
    expect(warn).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('writes multiple baselines and manifest in a single commit via writeBaselines', async () => {
    const storage = new GitOrphanStorage(repoDir, { mode: 'update' });
    await storage.init();

    const commitsBefore = execFileSync(
      'git',
      ['rev-list', '--count', 'frontguard-baselines'],
      { cwd: repoDir, encoding: 'utf8' },
    ).trim();

    const buf1 = Buffer.from('png-1');
    const buf2 = Buffer.from('png-2');
    await storage.writeBaselines(
      [
        { route: '/', viewport: 1440, browser: 'chromium', buffer: buf1 },
        { route: '/about', viewport: 375, browser: 'chromium', buffer: buf2 },
      ],
      {
        schemaVersion: 1,
        createdBy: 'frontguard@test',
        updatedAt: '2026-01-01T00:00:00.000Z',
        routes: {
          '/': { viewports: [1440], browsers: ['chromium'], lastUpdated: '2026-01-01T00:00:00.000Z' },
          '/about': { viewports: [375], browsers: ['chromium'], lastUpdated: '2026-01-01T00:00:00.000Z' },
        },
      },
    );

    const commitsAfter = execFileSync(
      'git',
      ['rev-list', '--count', 'frontguard-baselines'],
      { cwd: repoDir, encoding: 'utf8' },
    ).trim();

    expect(Number(commitsAfter)).toBe(Number(commitsBefore) + 1);
    expect(await storage.readBaseline('/', 1440, 'chromium')).toEqual(buf1);
    expect(await storage.readBaseline('/about', 375, 'chromium')).toEqual(buf2);
    const manifest = await storage.readManifest();
    expect(Object.keys(manifest?.routes ?? {})).toEqual(['/', '/about']);
  });

  it("does not run the person's git hooks on baseline commits", async () => {
    const hooks = join(repoDir, '.git', 'hooks');
    mkdirSync(hooks, { recursive: true });
    for (const hook of ['pre-commit', 'commit-msg', 'post-checkout', 'reference-transaction']) {
      writeFileSync(join(hooks, hook), '#!/bin/sh\necho "refused by a hook" >&2\nexit 1\n', { mode: 0o755 });
    }

    const storage = new GitOrphanStorage(repoDir, { mode: 'update' });
    await storage.init();
    await storage.writeBaseline('/', 1440, 'chromium', Buffer.from('png'));

    expect(await storage.readBaseline('/', 1440, 'chromium')).toEqual(Buffer.from('png'));
  });

  it.each(['the main checkout', 'a linked worktree'])(
    "keeps out of the person's commit when a git hook in %s saves the baselines",
    async (where) => {
      const git = (cwd: string, ...args: string[]): string =>
        execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.test', ...args], {
          cwd,
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'pipe'],
        }).trim();
      writeFileSync(join(repoDir, 'a.txt'), 'a\n');
      git(repoDir, 'add', 'a.txt');
      git(repoDir, 'commit', '--quiet', '-m', 'first');
      let project = repoDir;
      if (where === 'a linked worktree') {
        project = join(repoDir, 'linked');
        git(repoDir, 'worktree', 'add', '--quiet', project);
      }
      writeFileSync(join(project, 'b.txt'), 'b\n');
      git(project, 'add', 'b.txt');
      const gitDir = git(project, 'rev-parse', '--absolute-git-dir');

      // What git sets for a pre-commit hook.
      vi.stubEnv('GIT_DIR', gitDir);
      vi.stubEnv('GIT_INDEX_FILE', join(gitDir, 'index'));
      vi.stubEnv('GIT_PREFIX', '');
      try {
        const storage = new GitOrphanStorage(project, { mode: 'update' });
        await storage.init();
        await storage.writeBaseline('/', 1440, 'chromium', Buffer.from('png'));
        await storage.writeBaseline('/', 1440, 'chromium', Buffer.from('newer png'));
        expect(await storage.readBaseline('/', 1440, 'chromium')).toEqual(Buffer.from('newer png'));
      } finally {
        vi.unstubAllEnvs();
      }

      expect(git(project, 'ls-files').split('\n')).toEqual(['a.txt', 'b.txt']);
      expect(git(project, 'ls-tree', '-r', '--name-only', 'frontguard-baselines').split('\n')).toEqual([
        'baselines/_root/1440/chromium.png',
        'manifest.json',
      ]);
      expect(git(project, 'log', '-1', '--format=%s', 'HEAD')).toBe('first');
    },
  );

  it('saves baselines from a sparse checkout, and keeps the ones it has', async () => {
    const git = (...args: string[]): string =>
      execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.test', ...args], {
        cwd: repoDir,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
      }).trim();
    mkdirSync(join(repoDir, 'packages', 'a'), { recursive: true });
    writeFileSync(join(repoDir, 'packages', 'a', 'a.txt'), 'a\n');
    git('add', '.');
    git('commit', '--quiet', '-m', 'first');
    git('sparse-checkout', 'set', 'packages/a');

    const storage = new GitOrphanStorage(repoDir, { mode: 'update' });
    await storage.init();
    await storage.writeBaseline('/', 1440, 'chromium', Buffer.from('png'));
    await storage.writeBaseline('/about', 1440, 'chromium', Buffer.from('png 2'));

    expect(await storage.readBaseline('/', 1440, 'chromium')).toEqual(Buffer.from('png'));
    expect(await storage.readBaseline('/about', 1440, 'chromium')).toEqual(Buffer.from('png 2'));
    expect(git('sparse-checkout', 'list')).toBe('packages/a');
  });

  it('knows a missing baseline when git speaks another language', async () => {
    const writer = new GitOrphanStorage(repoDir, { mode: 'update' });
    await writer.init();
    await writer.writeBaseline('/', 1440, 'chromium', Buffer.from('png'));

    // Stands in for a git with a German locale: it translates unless told LC_ALL=C.
    const bin = mkdtempSync(join(tmpdir(), 'fg-german-git-'));
    const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    writeFileSync(
      join(bin, 'git'),
      `#!/bin/sh
[ "$LC_ALL" = C ] && exec "${realGit}" "$@"
"${realGit}" "$@" 2>"${bin}/stderr"; code=$?
sed -e 's/does not exist in/existiert nicht in/' -e 's/exists on disk, but not in/existiert auf der Festplatte, aber nicht in/' "${bin}/stderr" >&2
exit $code
`,
      { mode: 0o755 },
    );
    vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
    vi.stubEnv('LC_ALL', 'de_DE.UTF-8');
    try {
      const reader = new GitOrphanStorage(repoDir);
      await reader.init();
      expect(await reader.readBaseline('/new-page', 1440, 'chromium')).toBeNull();
      expect(await reader.textFile('/new-page', 1440, 'chromium', '.aria.txt')).toBeNull();
    } finally {
      vi.unstubAllEnvs();
      rmSync(bin, { recursive: true, force: true });
    }
  });

  it('keeps the manifest entries that another update saved in the meantime', async () => {
    const routes = ['/a', '/b', '/c'];
    const add = (route: string) => (current: BaselineManifest): BaselineManifest => ({
      ...current,
      routes: {
        ...current.routes,
        [route]: { viewports: [1440], browsers: ['chromium'], lastUpdated: '2026-01-01T00:00:00.000Z' },
      },
    });
    const storages = routes.map(() => new GitOrphanStorage(repoDir, { mode: 'update' }));
    for (const storage of storages) await storage.init();

    // The other two save their page after the first one has read the branch, and before it writes.
    const [first, ...others] = storages;
    let interrupted = false;
    const saveOthers = async (): Promise<void> => {
      for (const [i, storage] of others.entries()) {
        await storage!.writeBaselines(
          [{ route: routes[i + 1]!, viewport: 1440, buffer: Buffer.from(routes[i + 1]!) }],
          add(routes[i + 1]!),
        );
      }
    };
    const pending: Promise<void>[] = [];
    await first!.writeBaselines([{ route: '/a', viewport: 1440, buffer: Buffer.from('/a') }], (current) => {
      if (!interrupted) {
        interrupted = true;
        pending.push(saveOthers());
      }
      return add('/a')(current);
    });
    await Promise.all(pending);

    const reader = new GitOrphanStorage(repoDir);
    await reader.init();
    expect(Object.keys((await reader.readManifest())?.routes ?? {}).sort()).toEqual(routes);
  });
});

