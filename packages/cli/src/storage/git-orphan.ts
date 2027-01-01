/**
 * Git orphan branch baseline storage.
 *
 * Stores baseline screenshots in a dedicated orphan branch that carries
 * no project history, keeping baselines out of the main working tree.
 * All git operations use child_process — no JS git libraries.
 *
 * @module storage/git-orphan
 */

import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import type { BaselineStorage, BaselineManifest, BrowserEngine } from '../core/types.js';
import { emptyBaselineManifest, isNamedMode, parseBaselineManifest } from '../core/fingerprint.js';
import { DivergedBaselinesError, MissingBaselinesError, SetupError, UnfetchedBaselinesError, UnknownBaselinesError } from '../core/pipeline-errors.js';
export { isNamedMode };
import { readableName, slashForms } from '../discovery/story-url.js';
import { isCi } from '../utils/approve.js';
import { BASELINE_GIT_ARGS, GIT_TIMEOUT, gitEnv } from '../utils/git.js';
import { logger } from '../utils/logger.js';
import { CLI_COMMAND } from '../utils/text.js';
import { baselineBranch, elsewhereHint, type BaselineBranch } from './baseline-state.js';
import { baselineStoragePath, baselineStoragePaths, projectPrefix, sanitizeRoutePath } from './baseline-path.js';
import { shotsFromManifest } from './prune-baselines.js';


/**
 * Buffer ceiling for every git child process (install-2).
 *
 * Node's `execFileSync` defaults to a 1 MiB stdout/stderr buffer. When the
 * orphan-baseline worktree checks out a tree that tracks a large directory
 * (most commonly a committed `node_modules/`), `git rm -rf .` and the worktree
 * checkout emit one line per file — tens of thousands of lines, well past 1 MiB —
 * and the spawn dies with a cryptic `spawnSync git ENOBUFS`. Reading a large
 * baseline PNG via `git show` can also exceed 1 MiB. 64 MiB removes both cliffs.
 */
const GIT_MAX_BUFFER = 64 * 1024 * 1024;

/**
 * Builds a user-facing message for a failed git spawn (install-2).
 *
 * ENOBUFS almost always means a huge tracked directory (typically `node_modules/`)
 * was checked out into the baseline worktree, so name that cause explicitly and
 * point at the fix instead of surfacing the raw `spawnSync git ENOBUFS` string.
 */
export function gitSpawnErrorMessage(
  command: string,
  err: unknown,
  cwd: string
): string {
  const e = err as NodeJS.ErrnoException;
  const raw = err instanceof Error ? e.message : String(err);
  const isEnobufs = e?.code === 'ENOBUFS' || /ENOBUFS/.test(raw);
  if (isEnobufs) {
    let hasNodeModules = false;
    try {
      hasNodeModules = existsSync(join(cwd, 'node_modules'));
    } catch {
      // Best-effort detection only.
    }
    const cause = hasNodeModules
      ? 'a tracked node_modules/ directory was checked out into the baseline worktree'
      : 'a very large tracked directory was checked out into the baseline worktree';
    return (
      `git ${command} produced more output than git could buffer — ${cause}. ` +
      'Add "node_modules/" to your .gitignore, untrack it with ' +
      '"git rm -r --cached node_modules", then commit and retry.'
    );
  }
  return `git ${command} failed: ${raw}`;
}

/** The pages of a manifest by the files that their pictures can have. */
type FileOwners = Map<string, FileOwner[]>;
interface FileOwner {
  page: string;
  sha256: string;
}

function fileOwners(manifest: BaselineManifest | null): FileOwners {
  const owners: FileOwners = new Map();
  for (const { route: page, viewport, browser, mode, sha256 } of shotsFromManifest(manifest)) {
    for (const path of baselineStoragePaths(page, viewport, browser as BrowserEngine, mode)) owners.set(path, [...(owners.get(path) ?? []), { page, sha256 }]);
  }
  return owners;
}

const isSamePage = (page: string, route: string): boolean => page === route || slashForms(readableName(route)).includes(page);

/** The other page that `picture` belongs to, by the manifest. Names such as `/v1.2` and `/v1_2` give one file. */
function ownerOfOther(sharing: FileOwner[] | undefined, route: string, picture: Buffer): string | undefined {
  const others = (sharing ?? []).filter(({ page }) => !isSamePage(page, route));
  if (others.length === 0) return undefined;
  const own = sharing!.filter(({ page }) => isSamePage(page, route));
  const sha256 = createHash('sha256').update(picture).digest('hex');
  return own.some((mine) => mine.sha256 === sha256) ? undefined : others.find((other) => other.sha256 === sha256 || (own.length === 0 && other.sha256 === ''))?.page;
}

/** The repositories whose remote did not answer in this process, and those with a hint about another remote. */
const couldNotRefresh = new Set<string>();
const toldElsewhere = new Set<string>();

export type GitOrphanStorageMode = 'compare' | 'update';

export interface GitOrphanStorageOptions {
  branch?: string;
  mode?: GitOrphanStorageMode;
  /**
   * Do not fetch. `frontguard review` goes on from the baselines that the last fetch
   * or clone brought. It asks the remote only when this clone cannot know whether there are some.
   */
  offline?: boolean;
  /**
   * In CI, a branch that was never pushed normally stops the run. With this it
   * counts as empty, so every page is new. A monitored site gets its first
   * pictures that way.
   */
  mayBeEmpty?: boolean;
  /** `project` of the config. These baselines get a folder and a manifest of their own. */
  project?: string;
}

function gitErrorOutput(err: unknown): string {
  const error = err as { message?: string; stderr?: string | Buffer };
  const stderr = Buffer.isBuffer(error.stderr) ? error.stderr.toString('utf8') : error.stderr;
  return [error.message, stderr].filter(Boolean).join('\n');
}

/** The manifest in a checked-out baseline branch, or an empty one. */
function manifestOnDisk(path: string): BaselineManifest {
  if (!existsSync(path)) return emptyBaselineManifest();
  return parseBaselineManifest(readFileSync(path, 'utf8')) ?? emptyBaselineManifest();
}

/**
 * Git orphan branch baseline storage implementation.
 *
 * Stores baseline images and a manifest in a dedicated orphan branch.
 * Uses `git show` for reads (no checkout needed) and a temporary worktree
 * for writes (safe against concurrent working-tree changes).
 *
 * Error handling:
 * - Not a git repo → clear error "frontguard requires a git repository"
 * - Permission denied → error with fix instructions
 * - Concurrent updates → detect, warn, retry on top of the newer commit
 * - Branch missing → create only in explicit update mode
 */
export class GitOrphanStorage implements BaselineStorage {
  private readonly repoDir: string;
  private readonly branch: string;
  private readonly mode: GitOrphanStorageMode;
  private readonly offline: boolean;
  private readonly mayBeEmpty: boolean;
  private readonly prefix: string;
  private readRef: string | null;
  private initialized = false;
  /** The pages by the files of their pictures, at `ref`. */
  private owners: { ref: string; files: FileOwners } | undefined;

  constructor(
    repoDir: string,
    options: GitOrphanStorageOptions = {},
  ) {
    this.repoDir = repoDir;
    this.branch = options.branch ?? 'frontguard-baselines';
    this.mode = options.mode ?? 'compare';
    this.offline = options.offline === true;
    this.mayBeEmpty = options.mayBeEmpty === true;
    this.prefix = projectPrefix(options.project);
    this.readRef = null;
  }

  // ---------------------------------------------------------------------------
  // Safe git command helpers (shell-injection-proof)
  // ---------------------------------------------------------------------------

  /**
   * Executes a git command synchronously using execFileSync (no shell).
   * Arguments are passed as an array, preventing shell injection.
   * Runs in this.repoDir by default.
   */
  private git(...args: string[]): string {
    return this.gitIn(this.repoDir, ...args);
  }

  /**
   * Executes a git command in a specific directory, without the person's hooks.
   */
  private gitIn(cwd: string, ...args: string[]): string {
    try {
      return execFileSync('git', [...BASELINE_GIT_ARGS, ...args], {
        cwd,
        encoding: 'utf-8',
        // Without this, git's stderr goes straight to the user's terminal. It is still in the thrown error.
        stdio: ['pipe', 'pipe', 'pipe'],
        timeout: GIT_TIMEOUT,
        maxBuffer: GIT_MAX_BUFFER,
        env: gitEnv(),
      }).trim();
    } catch (err: unknown) {
      throw new Error(gitSpawnErrorMessage(args[0] ?? 'command', err, cwd));
    }
  }

  /**
   * Executes a git command and returns the raw Buffer stdout.
   * Used for reading binary blobs (PNG files) from the tree.
   * A missing blob is normal (a new page), so git's "fatal: path does not exist" must not be printed.
   */
  private gitBuffer(...args: string[]): Buffer {
    return execFileSync('git', args, {
      cwd: this.repoDir,
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: GIT_TIMEOUT,
      maxBuffer: GIT_MAX_BUFFER,
      env: gitEnv(),
    });
  }

  /**
   * Checks whether a git command succeeds (exit code 0).
   */
  private gitCheck(...args: string[]): boolean {
    try {
      execFileSync('git', args, {
        cwd: this.repoDir,
        stdio: ['pipe', 'pipe', 'pipe'],
        timeout: 10_000,
        maxBuffer: GIT_MAX_BUFFER,
        env: gitEnv(),
      });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Checks whether a git command succeeds in a specific directory.
   */
  private gitCheckIn(cwd: string, ...args: string[]): boolean {
    try {
      execFileSync('git', args, {
        cwd,
        stdio: ['pipe', 'pipe', 'pipe'],
        timeout: 10_000,
        maxBuffer: GIT_MAX_BUFFER,
        env: gitEnv(),
      });
      return true;
    } catch {
      return false;
    }
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  /**
   * Initialise the orphan branch storage.
   *
   * 1. Verify we're inside a git repository.
   * 2. Fetch the baseline branch from the remote when it exists remotely.
   * 3. Pin comparisons to an immutable commit without changing local state.
   * 4. Create a missing branch only for explicit baseline updates.
   *
   * With `create: false` step 4 is left out. That finds out whether baselines
   * can be saved at all, before a run takes the screenshots for them.
   */
  async init({ create = true }: { create?: boolean } = {}): Promise<void> {
    // Re-initialization must not leave stale state readable after a failed refresh.
    this.initialized = false;
    this.readRef = null;

    // Verify git repo
    if (!this.gitCheck('rev-parse', '--is-inside-work-tree')) {
      throw new SetupError(
        'frontguard requires a git repository. ' +
          'Run "git init" or clone your project first.'
      );
    }

    // A stale or missing local ref silently turns accepted screenshots into CHANGED or NEW results.
    const found = baselineBranch(this.repoDir, { branch: this.branch, ask: this.offline ? 'if-needed' : 'always' });
    const strictCIComparison = isCi() && this.mode === 'compare' && !this.offline;
    const hint = elsewhereHint(found, this.branch);
    if (hint && !toldElsewhere.has(this.repoDir)) {
      toldElsewhere.add(this.repoDir);
      logger.warn(hint.replace('\n', '\n    '));
    }
    if (strictCIComparison && !found.hasRemote) {
      throw new SetupError(
        `This checkout has no remote with the name origin, so the baselines on ${this.branch} cannot be read.\n` +
          'Check the repository out from where it is hosted, or add it first:\n' +
          'git remote add origin <address of the repository>',
      );
    }
    if (found.problem) {
      // Local development can continue offline with an existing baseline.
      // CI must fail closed rather than compare against stale screenshots.
      if (found.state === 'unknown' || (isCi() && !this.offline)) throw new UnknownBaselinesError(this.branch, found.name, found.problem);
      // A command opens the storage more than once. Saying this once is enough.
      if (!couldNotRefresh.has(this.repoDir)) {
        logger.warn(
          found.local || found.remote
            ? `Could not refresh ${found.name}/${this.branch}; using the baselines that are here already: ${found.problem}`
            : `Could not check ${found.name}/${this.branch}, and the last fetch found no baselines, so new ones are the first: ${found.problem}`,
        );
      }
      couldNotRefresh.add(this.repoDir);
    } else if (found.note && !couldNotRefresh.has(this.repoDir)) {
      logger.warn(found.note);
      couldNotRefresh.add(this.repoDir);
    }
    if (this.mode === 'update') this.openForUpdate(found);
    else this.readRef = this.comparisonReadRef(found, strictCIComparison);

    // Comparison mode is read-only. A missing branch means every capture is
    // new, but must not create or commit baseline state.
    if (this.mode === 'update' && !this.branchExists()) {
      if (!create) return;
      logger.info(`Creating orphan branch "${this.branch}" for baseline storage`);
      this.createOrphanBranch();
      this.readRef = this.branch;
    }

    this.initialized = true;
    logger.debug(`Git orphan storage initialized on branch "${this.branch}"`);
  }

  /**
   * Read a baseline image from the orphan branch without checkout.
   * Uses `git show <branch>:<path>` for zero-impact reads.
   *
   * @returns Buffer containing the PNG data, or null if not found
   */
  async readBaseline(
    route: string,
    viewport: number,
    browser: BrowserEngine,
    mode?: string,
  ): Promise<Buffer | null> {
    this.ensureInitialized();
    return (await this.find(route, viewport, browser, mode))?.picture ?? null;
  }

  /** The picture of a page and where it is. One that belongs to another page with the same file name is not it. */
  private async find(route: string, viewport: number, browser: BrowserEngine, mode?: string): Promise<{ path: string; picture: Buffer } | null> {
    if (this.readRef === null) return null;
    const owners = await this.ownersNow(this.readRef);
    const [current, ...older] = baselineStoragePaths(route, viewport, browser, mode);
    for (const path of [current!, ...older]) {
      const sharing = owners.get(path);
      if (path !== current && !sharing?.some((owner) => isSamePage(owner.page, route))) continue;
      const picture = this.readPicture(this.prefix + path);
      if (picture && !ownerOfOther(sharing, route, picture)) return { path, picture };
    }
    return null;
  }

  private readPicture(path: string): Buffer | null {
    try {
      return this.gitBuffer('show', `${this.readRef}:${path}`);
    } catch (err) {
      const output = gitErrorOutput(err);
      if (/fatal:\s+path ['"].+['"] does not exist in/i.test(output)) return null;
      if (/exists on disk, but not in/i.test(output)) return null;
      throw new Error(
        `Could not read baseline "${path}" from "${this.readRef}": ` +
          gitSpawnErrorMessage('show', err, this.repoDir),
      );
    }
  }

  /**
   * Read or write a text file beside the PNG. Omit `body` to read.
   * A missing read returns null. `body` may be an empty string.
   */
  async textFile(
    route: string,
    viewport: number,
    browser: BrowserEngine,
    suffix: string,
    body?: string,
    mode?: string,
  ): Promise<string | null> {
    this.ensureInitialized();
    if (!/^\.(aria\.txt|json|md)$/.test(suffix)) throw new Error('Unknown text snapshot');
    const own = baselineStoragePath(route, viewport, browser, mode);
    let path = this.prefix + own.replace(/\.png$/, suffix);
    if (body === undefined) {
      if (this.readRef === null) return null;
      const isShared = (await this.ownersNow(this.readRef)).get(own)?.some(({ page }) => !isSamePage(page, route));
      if (isShared || baselineStoragePaths(route, viewport, browser, mode).length > 1) path = this.prefix + ((await this.find(route, viewport, browser, mode))?.path ?? own).replace(/\.png$/, suffix);
      try {
        return this.gitBuffer('show', `${this.readRef}:${path}`).toString('utf8');
      } catch (err) {
        const output = gitErrorOutput(err);
        if (/does not exist in|exists on disk, but not in/i.test(output)) return null;
        throw err;
      }
    }
    this.ensureWritable();
    await this.writeToOrphanBranch((dir) => {
      const full = join(dir, path);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, body);
    }, `text ${sanitizeRoutePath(route)}`);
    return null;
  }

  /**
   * Write a baseline image to the orphan branch.
   *
   * Uses a temporary git worktree to safely modify the orphan branch
   * without touching the user's working directory. Includes retry
   * logic for concurrent update detection.
   */
  async writeBaseline(
    route: string,
    viewport: number,
    browser: BrowserEngine,
    buffer: Buffer,
    mode?: string,
  ): Promise<void> {
    this.ensureInitialized();
    this.ensureWritable();

    await this.writeToOrphanBranch(
      (wt) => {
        const fullPath = this.placeFor(wt, fileOwners(manifestOnDisk(join(wt, this.prefix, 'manifest.json'))), { route, viewport, browser, mode });
        if (existsSync(fullPath)) {
          try {
            if (readFileSync(fullPath).equals(buffer)) {
              return;
            }
          } catch {
            // Proceed with write on read failure
          }
        }
        mkdirSync(dirname(fullPath), { recursive: true });
        writeFileSync(fullPath, buffer);
      },
      `Update baseline: ${sanitizeRoutePath(route)} @ ${viewport}px [${browser}]`,
    );
  }

  /**
   * Write multiple baseline images, optional sibling text snapshots, and an
   * optional manifest in a single worktree transaction and single commit.
   *
   * Pass the manifest as a function to add to the one that is on the branch at the
   * moment of writing. Another update may have saved its own entries since this
   * one started, and a manifest worked out earlier would drop them.
   */
  async writeBaselines(
    entries: Array<{
      route: string;
      viewport: number;
      browser?: BrowserEngine;
      mode?: string;
      buffer: Buffer;
    }>,
    manifest?: BaselineManifest | ((current: BaselineManifest) => BaselineManifest),
    textFiles?: Array<{
      route: string;
      viewport: number;
      browser?: BrowserEngine;
      mode?: string;
      suffix: string;
      body: string;
    }>,
  ): Promise<void> {
    this.ensureInitialized();
    this.ensureWritable();
    const texts = textFiles ?? [];
    for (const item of texts) {
      if (!/^\.(aria\.txt|json|md)$/.test(item.suffix)) {
        throw new Error('Unknown text snapshot');
      }
    }
    if (entries.length === 0 && texts.length === 0 && !manifest) return;

    await this.writeToOrphanBranch(
      (wt) => {
        const owners = fileOwners(manifestOnDisk(join(wt, this.prefix, 'manifest.json')));
        // All before the first one is written, because they can share a file.
        const places = entries.map((entry) => this.placeFor(wt, owners, { ...entry, browser: entry.browser ?? 'chromium' }));
        for (const [i, entry] of entries.entries()) {
          const fullPath = places[i]!;
          if (existsSync(fullPath)) {
            try {
              if (readFileSync(fullPath).equals(entry.buffer)) {
                continue;
              }
            } catch {
              // Proceed with write on read failure
            }
          }
          mkdirSync(dirname(fullPath), { recursive: true });
          writeFileSync(fullPath, entry.buffer);
        }
        for (const item of texts) {
          const browser = item.browser ?? 'chromium';
          const path = this.prefix + baselineStoragePath(item.route, item.viewport, browser, item.mode).replace(/\.png$/, item.suffix);
          const fullPath = join(wt, path);
          mkdirSync(dirname(fullPath), { recursive: true });
          writeFileSync(fullPath, item.body);
        }
        if (manifest) {
          const manifestPath = join(wt, this.prefix, 'manifest.json');
          mkdirSync(dirname(manifestPath), { recursive: true });
          const next = typeof manifest === 'function' ? manifest(manifestOnDisk(manifestPath)) : manifest;
          writeFileSync(manifestPath, JSON.stringify(next, null, 2) + '\n');
        }
      },
      `Update ${entries.length} baseline(s)`,
    );
  }

  /**
   * Read the baseline manifest from the orphan branch.
   * Uses `git show` — no checkout required.
   *
   * @returns Parsed BaselineManifest or null if not found/invalid
   */
  async readManifest(): Promise<BaselineManifest | null> {
    this.ensureInitialized();
    if (this.readRef === null) return null;

    try {
      const raw = this.git('show', `${this.readRef}:${this.prefix}manifest.json`);
      return parseBaselineManifest(raw);
    } catch {
      return null;
    }
  }

  /**
   * Write the baseline manifest to the orphan branch.
   */
  async writeManifest(manifest: BaselineManifest): Promise<void> {
    this.ensureInitialized();
    this.ensureWritable();

    await this.writeToOrphanBranch(
      (wt) => {
        const manifestPath = join(wt, this.prefix, 'manifest.json');
        mkdirSync(dirname(manifestPath), { recursive: true });
        writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
      },
      'Update baseline manifest'
    );
  }

  /**
   * Check whether any baselines exist (orphan branch exists and has files).
   */
  async hasBaselines(): Promise<boolean> {
    this.ensureInitialized();
    if (this.readRef === null) return false;

    try {
      // Check if the branch has any baselines/ entries
      // Without `--full-tree`, git lists only the part of the current folder.
      return this.git('ls-tree', '--full-tree', '--name-only', this.readRef, `${this.prefix}baselines`) !== '';
    } catch {
      return false;
    }
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  private async ownersNow(ref: string): Promise<FileOwners> {
    if (this.owners?.ref !== ref) this.owners = { ref, files: fileOwners(await this.readManifest()) };
    return this.owners.files;
  }

  /** Where to write a picture. Its file under an older name goes, and the picture of another page is never replaced. */
  private placeFor(wt: string, owners: FileOwners, shot: { route: string; viewport: number; browser: BrowserEngine; mode?: string }): string {
    const [current, ...older] = baselineStoragePaths(shot.route, shot.viewport, shot.browser, shot.mode);
    const at = (path: string): string => join(wt, this.prefix, path);
    const full = at(current!);
    const other = existsSync(full) ? ownerOfOther(owners.get(current!), shot.route, readFileSync(full)) : undefined;
    if (other !== undefined) {
      throw new SetupError(
        `${shot.route} and ${other} would share one baseline file (${current}), and it has the picture of ${other}. Nothing was saved.\n` +
          `If ${other} is gone, remove its baseline first with \`${CLI_COMMAND} prune-baselines --apply\`. Otherwise leave one of the two out.`,
      );
    }
    for (const path of older) {
      const sharing = owners.get(path);
      if (!sharing || !sharing.every(({ page }) => isSamePage(page, shot.route))) continue;
      for (const suffix of ['.png', '.aria.txt', '.json', '.md']) rmSync(at(path).replace(/\.png$/, suffix), { force: true });
    }
    return full;
  }

  /**
   * Checks if the orphan branch exists locally.
   */
  private branchExists(): boolean {
    return this.gitCheck('rev-parse', '--verify', this.branch);
  }

  /** Chooses an immutable comparison ref while preserving unpublished local work. Nothing means that every page is new. */
  private comparisonReadRef({ state, local, remote, name, isFetched }: BaselineBranch, strictCIComparison: boolean): string | null {
    // A local branch may be stale, so CI compares with what was pushed or with nothing.
    if (strictCIComparison && !remote) {
      if (this.mayBeEmpty) return null;
      throw new MissingBaselinesError(this.branch, name);
    }
    if (remote && !isFetched) throw new UnfetchedBaselinesError(this.branch, name);
    if (state === 'only-remote' || state === 'same' || state === 'behind') return remote!;
    if (strictCIComparison && (state === 'ahead' || state === 'pruned')) {
      throw new Error(
        `Local baseline branch "${this.branch}" is ahead of ${name}/${this.branch}. ` +
          'CI comparison refuses unpublished baseline commits.',
      );
    }
    if (state === 'diverged') {
      const error = new DivergedBaselinesError(this.branch, name);
      if (strictCIComparison || this.offline) throw error;
      logger.warn(`${error.message.replace(/\n/g, '\n    ')}\n    This run compares with yours.`);
    }
    return local ?? null;
  }

  /** Adopts or fast-forwards the local branch for an explicit update. */
  private openForUpdate({ state, local, remote, name, isFetched }: BaselineBranch): void {
    if (remote && !isFetched) throw new UnfetchedBaselinesError(this.branch, name);
    // The remote would refuse what is saved now.
    if (state === 'diverged') throw new DivergedBaselinesError(this.branch, name);
    if (state === 'only-remote') {
      // `git branch --track` rejects explicitly fetched refs in single-branch
      // shallow clones, so create the branch directly and configure tracking.
      this.git('branch', this.branch, remote!);
      this.git('config', `branch.${this.branch}.remote`, name);
      this.git('config', `branch.${this.branch}.merge`, `refs/heads/${this.branch}`);
      logger.debug(`Adopted baseline branch from ${name}/${this.branch}`);
    } else if (state === 'behind') {
      this.git('branch', '--force', this.branch, remote!);
      logger.debug(`Fast-forwarded baseline branch from ${name}/${this.branch}`);
    } else if (!local) {
      return;
    }
    this.readRef = this.branch;
  }

  /** Creates the branch with an empty manifest. It only adds git objects, so it touches no file, and it needs no commit in the project. */
  private createOrphanBranch(): void {
    const write = (input: string, ...args: string[]): string => {
      try {
        return execFileSync('git', args, { cwd: this.repoDir, encoding: 'utf8', input, env: gitEnv() }).trim();
      } catch (err) {
        throw new Error(gitSpawnErrorMessage(args[0]!, err, this.repoDir), { cause: err });
      }
    };
    const manifest = write(JSON.stringify(emptyBaselineManifest(), null, 2) + '\n', 'hash-object', '-w', '--stdin');
    const tree = write(`100644 blob ${manifest}\tmanifest.json\n`, 'mktree');
    const commit = this.git('-c', 'user.name=Frontguard', '-c', 'user.email=frontguard@local', '-c', 'commit.gpgsign=false', 'commit-tree', tree, '-m', 'Initialize frontguard baselines');
    try {
      this.git('update-ref', `refs/heads/${this.branch}`, commit, '');
    } catch (err) {
      // Another command was faster.
      if (!this.branchExists()) throw err;
    }
  }

  private cleanupWorktree(scratch: string, wt: string): void {
    try {
      this.git('worktree', 'remove', wt, '--force');
    } catch {
      if (existsSync(wt)) {
        try {
          rmSync(wt, { recursive: true, force: true });
        } catch {
          // Best-effort cleanup
        }
      }
      try {
        this.git('worktree', 'prune');
      } catch {
        // Non-fatal
      }
    }
    try {
      rmSync(scratch, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup
    }
  }

  /**
   * Performs a write operation on the orphan branch using a temporary worktree.
   *
   * This is the safest approach: the user's working tree is never touched.
   * Includes retry logic for concurrent update detection.
   *
   * @param writeFn - Callback that receives the worktree directory to write files into
   * @param commitMessage - Commit message for the change
   */
  private async writeToOrphanBranch(
    writeFn: (wt: string) => void,
    commitMessage: string
  ): Promise<void> {
    const maxAttempts = 6;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const scratch = mkdtempSync(join(tmpdir(), 'frontguard-wt-'));
      chmodSync(scratch, 0o700);
      const wt = join(scratch, 'wt');
      let cleaned = false;
      const cleanup = (): void => {
        if (cleaned) return;
        cleaned = true;
        this.cleanupWorktree(scratch, wt);
      };
      const onSignal = (sig: NodeJS.Signals): void => {
        cleanup();
        process.kill(process.pid, sig);
      };
      process.once('SIGINT', onSignal);
      process.once('SIGTERM', onSignal);

      try {
        const expectedTip = this.git('rev-parse', `refs/heads/${this.branch}`);

        // Detached worktree inside private 0700 dir: no /tmp TOCTOU and never locks the branch ref
        this.git('worktree', 'add', '--detach', wt, expectedTip);

        // Apply the write operation
        writeFn(wt);

        // Stage and commit from the worktree. Callers decide when to push the branch.
        // An ignore file of the project or the person, such as `build/`, says nothing about baselines.
        this.gitIn(wt, 'add', '-A', '--force');

        // Check if there are changes to commit
        if (this.gitCheckIn(wt, 'diff', '--cached', '--quiet')) {
          logger.debug('No changes to commit to baseline branch');
          return;
        }

        this.gitIn(
          wt,
          '-c',
          'user.name=Frontguard',
          '-c',
          'user.email=frontguard@local',
          '-c',
          'commit.gpgsign=false',
          'commit',
          '-m',
          commitMessage,
        );
        const nextTip = this.gitIn(wt, 'rev-parse', 'HEAD');

        // Atomic compare-and-swap update so concurrent writes retry instead of colliding
        this.git('update-ref', `refs/heads/${this.branch}`, nextTip, expectedTip);
        this.owners = undefined;
        logger.debug(`Committed to ${this.branch}: ${commitMessage}`);
        return;
      } catch (err) {
        if (err instanceof SetupError) throw err;
        const msg = err instanceof Error ? err.message : String(err);

        // Detect concurrent update / CAS conflicts
        if (/No space left|ENOSPC/.test(msg)) throw new Error(`Failed to write baseline: ${msg}`);
        if (
          msg.includes('lock') ||
          msg.includes('index.lock') ||
          msg.includes('cannot lock') ||
          msg.includes('but expected')
        ) {
          if (attempt < maxAttempts) {
            logger.warn(
              `Concurrent update detected on "${this.branch}", retrying (attempt ${attempt}/${maxAttempts})...`
            );
            // The random part keeps updates that collided once from colliding again.
            await new Promise((resolve) => setTimeout(resolve, (0.5 + Math.random()) * 250 * attempt));
            continue;
          }
        }

        // Permission denied
        if (msg.includes('Permission denied') || msg.includes('EACCES')) {
          throw new Error(
            `Permission denied writing to git orphan branch "${this.branch}". ` +
              `Ensure the repository directory is writable: chmod -R u+w "${this.repoDir}"`
          );
        }

        throw new Error(`Failed to write baseline: ${msg}`);
      } finally {
        process.removeListener('SIGINT', onSignal);
        process.removeListener('SIGTERM', onSignal);
        cleanup();
      }
    }
  }

  /**
   * Guards against using storage before init() is called.
   */
  private ensureInitialized(): void {
    if (!this.initialized) {
      throw new Error(
        'GitOrphanStorage not initialized. Call init() before reading or writing baselines.'
      );
    }
  }

  private ensureWritable(): void {
    if (this.mode !== 'update') {
      throw new Error('Baseline writes require explicit update mode.');
    }
  }
}

export { baselineStoragePath, sanitizeRoutePath };
