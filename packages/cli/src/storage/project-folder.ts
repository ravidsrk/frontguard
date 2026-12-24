/**
 * Which folder of the repository a baseline was saved from. Two apps without a `project`
 * share one set of baselines, so one app must not replace the pictures of the other.
 *
 * @module storage/project-folder
 */

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { BaselineManifest, FrontguardConfig } from '../core/types.js';
import { SetupError } from '../core/pipeline-errors.js';
import { isHttpUrl } from '../discovery/story-url.js';
import { gitEnv } from '../utils/git.js';

export class ProjectFolder {
  private constructor(
    /** Relative to the top of the repository. `.` is the top. */
    readonly path: string,
    private readonly top: string,
    private readonly project: string | undefined,
  ) {}

  /** The folder of the config file, or `cwd` when the file is outside the repository. */
  static of(config: Pick<FrontguardConfig, 'configDir' | 'project'>, cwd = process.cwd()): ProjectFolder | undefined {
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
        return new ProjectFolder(git('--show-prefix').replace(/\/$/, '') || '.', git('--show-toplevel'), config.project);
      } catch {
        // Not in a repository.
      }
    }
    return undefined;
  }

  /** True when `folder` is another app's. A folder that is gone was renamed, so it owns nothing. */
  isElsewhere(folder: string | undefined): folder is string {
    return Boolean(folder) && folder !== this.path && existsSync(join(this.top, folder!));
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
      return `The baseline of ${route} was saved from ${folderName(owner)}, and this is ${folderName(this.path)}. ${what}.`;
    }
    return undefined;
  }

  /** Refuses to replace what another folder saved. */
  assertMine(manifest: BaselineManifest | null, routes: Iterable<string>): void {
    const conflict = this.conflict(manifest, routes);
    if (conflict) throw new SetupError(`${conflict}\nNothing was saved.`);
  }

  /** `next` with this folder on the routes that were saved from it. */
  stamp(next: BaselineManifest, routes: Iterable<string>): BaselineManifest {
    const stamped = { ...next.routes };
    for (const route of routes) {
      const entry = stamped[route];
      if (entry && !isHttpUrl(route)) stamped[route] = { ...entry, folder: this.path };
    }
    return { ...next, routes: stamped };
  }
}

function folderName(path: string): string {
  return path === '.' ? 'the top folder of the repository' : path;
}
