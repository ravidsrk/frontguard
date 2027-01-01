/**
 * Which folder of the repository a baseline was saved from. Two apps without a `project`
 * share one set of baselines, so one app must not replace the pictures of the other.
 *
 * @module storage/project-folder
 */

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import { CONFIG_FILES } from '../core/config.js';
import type { BaselineManifest, FrontguardConfig } from '../core/types.js';
import { SetupError } from '../core/pipeline-errors.js';
import { isHttpUrl } from '../discovery/story-url.js';
import { gitEnv } from '../utils/git.js';
import { baselineRemote } from './saved-from.js';

export class ProjectFolder {
  private readonly others = new Map<string, boolean>();

  private constructor(
    /** Relative to the top of the repository. `.` is the top. */
    readonly path: string,
    private readonly top: string,
    private readonly project: string | undefined,
    /** Relative to the top. Only for a file with a name that nobody would look for. */
    private readonly configFile: string | undefined,
  ) {}

  /** The folder of the config file, or `cwd` when the file is outside the repository. */
  static of(config: Pick<FrontguardConfig, 'configDir' | 'configFile' | 'project'>, cwd = process.cwd()): ProjectFolder | undefined {
    for (const dir of [config.configDir, cwd]) {
      if (!dir) continue;
      try {
        const git = (arg: string): string =>
          execFileSync('git', ['rev-parse', arg], {
            cwd: dir,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
            env: gitEnv(),
          }).replace(/\r?\n$/, '');
        const path = git('--show-prefix').replace(/\/$/, '') || '.';
        const file = dir === config.configDir && config.configFile ? basename(config.configFile) : undefined;
        const isKnown = !file || (CONFIG_FILES as readonly string[]).includes(file);
        return new ProjectFolder(path, git('--show-toplevel'), config.project, isKnown ? undefined : path === '.' ? file : `${path}/${file}`);
      } catch {
        // Not in a repository.
      }
    }
    return undefined;
  }

  /** True when `folder` is another app's. When this app was moved out of it, it owns nothing. */
  isElsewhere(folder: string | undefined): folder is string {
    if (!folder || folder === this.path) return false;
    let other = this.others.get(folder);
    if (other === undefined) {
      other = this.isAnotherApp(folder);
      this.others.set(folder, other);
    }
    return other;
  }

  private isAnotherApp(folder: string): boolean {
    if (existsSync(join(this.top, folder))) {
      // The old folder can still be there: the top always is, and `node_modules` stays behind.
      return this.hasConfig(folder) || !this.wasMovedFrom(folder);
    }
    if (this.isLeftOut([folder])) return true;
    // It can be on the default branch only. If it was there when this branch began, it was
    // renamed or removed here. If that branch no longer has this app, it was moved there.
    const remote = baselineRemote((...args) => this.git(...args)) ?? 'origin';
    return [`${remote}/HEAD`, `${remote}/main`, `${remote}/master`, 'main', 'master'].some((branch) => {
      if (!this.has(branch, folder)) return false;
      const start = this.git('merge-base', 'HEAD', branch);
      return !start || !(this.has(start, folder) || this.leftBetween(start, branch));
    });
  }

  /** True when one commit, or the work that is not committed yet, took the config from `folder` to here. */
  private wasMovedFrom(folder: string): boolean {
    const old = configsIn(folder);
    const mine = configsIn(this.path);
    const isIn = (commit: string, files: string[]): boolean => files.some((file) => this.has(commit, file));
    if (isIn('HEAD', old)) return this.hasConfig(this.path) && !isIn('HEAD', mine);
    const removal = this.git('log', '-1', '--format=%H', '--diff-filter=D', 'HEAD', '--', ...old);
    return Boolean(removal) && isIn(removal!, mine) && !isIn(`${removal}^`, mine);
  }

  /** True when this app was here at `start` and is not at `end`. */
  private leftBetween(start: string, end: string): boolean {
    const configs = configsIn(this.path).filter((file) => this.has(start, file));
    const signs = configs.length > 0 || this.path === '.' ? configs : [this.path];
    return signs.some((file) => this.has(start, file)) && !signs.some((file) => this.has(end, file));
  }

  private hasConfig(folder: string): boolean {
    const files = configsIn(folder);
    return files.some((file) => existsSync(join(this.top, file))) || this.isLeftOut(files);
  }

  /** True for files of this branch that a sparse checkout keeps off the disk. */
  private isLeftOut(paths: string[]): boolean {
    return /^S /m.test(this.git('ls-files', '-t', '--', ...paths) ?? '');
  }

  private has(commit: string, path: string): boolean {
    return this.git('cat-file', '-e', `${commit}:${path}`) !== undefined;
  }

  /** What git prints, or nothing when it fails. */
  private git(...args: string[]): string | undefined {
    try {
      return execFileSync('git', ['--literal-pathspecs', ...args], {
        cwd: this.top,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        env: gitEnv(),
        maxBuffer: 256 * 1024 * 1024,
        // A long history of a partial clone is fetched on the way. Without an answer, nothing is replaced.
        timeout: 30_000,
      }).trim();
    } catch {
      return undefined;
    }
  }

  /** Why these routes are not from this folder, or nothing when they are. */
  conflict(manifest: BaselineManifest | null, routes: Iterable<string>): string | undefined {
    for (const route of routes) {
      const owner = manifest?.routes?.[route]?.folder;
      // A whole URL is the same page from every folder.
      if (isHttpUrl(route) || !this.isElsewhere(owner)) continue;
      const name = basename(this.path).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'my-app';
      const what = this.project
        ? `Both use project: "${this.project}". Give this app another name`
        : `If these are two apps, set project: "${name}" in the config of this one`;
      const moved = this.project ? '' : ' The same works if you moved the app here: it then starts with new baselines.';
      return `The baseline of ${route} was saved from ${folderName(owner)}, and this is ${folderName(this.path)}. ${what}.${moved}`;
    }
    return undefined;
  }

  /** Refuses to replace what another folder saved. */
  assertMine(manifest: BaselineManifest | null, routes: Iterable<string>): void {
    const conflict = this.conflict(manifest, routes);
    if (conflict) throw new SetupError(`${conflict}\nNothing was saved.`);
  }

  /** `next` with this folder on the routes that were saved from it, and with the name of this config. */
  stamp(next: BaselineManifest, routes: Iterable<string>): BaselineManifest {
    const stamped = { ...next.routes };
    for (const route of routes) {
      const entry = stamped[route];
      if (entry && entry.folder !== this.path && !isHttpUrl(route)) stamped[route] = { ...entry, folder: this.path };
    }
    const { configFile } = this;
    const configs = Array.isArray(next.configs) ? next.configs : [];
    return { ...next, routes: stamped, ...(configFile && !configs.includes(configFile) ? { configs: [...configs, configFile] } : {}) };
  }
}

/** Where Frontguard finds a config by itself. */
function configsIn(folder: string): string[] {
  return CONFIG_FILES.map((name) => (folder === '.' ? name : `${folder}/${name}`));
}

function folderName(path: string): string {
  return path === '.' ? 'the top folder of the repository' : path;
}
