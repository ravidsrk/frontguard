/**
 * The other configs of a folder. Two configs without a `project`, such as one for pages and one for stories, share one set
 * of baselines, so what this config does not check can be what another one compares.
 *
 * @module storage/other-configs
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { CONFIG_FILES, loadConfig, resolveRouteModes } from '../core/config.js';
import type { BaselineManifest, CaptureRunnerName, FrontguardConfig } from '../core/types.js';
import { comparedAddress, comparedRunner } from '../discovery/capture-runner.js';
import { isLeftOut } from '../discovery/left-out.js';
import { routeNames } from '../discovery/page-names.js';
import { getLogLevel, setLogLevel } from '../utils/logger.js';
import { declaredTargetKeys, targetKey, type PruneShot } from './prune-baselines.js';
import { gitIn, lines } from './saved-from.js';

/** What a config compares: the stories of a runner, or pages. */
export const kindOf = (config: FrontguardConfig): CaptureRunnerName | 'routes' => comparedRunner(config) ?? 'routes';

/** The shots of the pages that a config lists. */
export function listedKeys(config: FrontguardConfig): { keys: Set<string>; complete: boolean } {
  const routes = config.routes ?? [];
  // The names that runs save the baselines under, not the paths in the config.
  const names = routeNames(routes, config.baseUrl);
  return declaredTargetKeys({
    routes: routes.map((entry, i) => (typeof entry === 'string' ? names[i]! : { ...entry, path: names[i]! })),
    viewports: config.viewports,
    browsers: config.browsers,
    modes: config.modes,
  });
}

interface Other {
  file: string;
  /** Nothing when the file could not be read. */
  config?: FrontguardConfig;
}

const DATA = /\.(?:[cm]?[jt]s|json)$/;
/** Files of other tools can have a `baseUrl` too. */
const OTHER_TOOLS = /^(?:tsconfig|jsconfig|package(?:-lock)?\b|playwright|cypress|vite|vitest|next|webpack|jest)/;

/** Whether a file is a config by its name or its text. Only such a file is opened as one, because that runs its code. */
function looksLikeConfig(path: string): boolean {
  const name = basename(path);
  if (!DATA.test(name) || /\.(?:d|test|spec)\.\w+$/.test(name)) return false;
  if (/^\.?frontguard\b.*\bconfig\b/i.test(name)) return true;
  if (!/config/i.test(name) || OTHER_TOOLS.test(name)) return false;
  try {
    return statSync(path).size < 200_000 && /\bbaseUrl["']?\s*[:,}]|@frontguard\/cli|\/frontguard[\w.-]*config/.test(readFileSync(path, 'utf8'));
  } catch {
    return false;
  }
}

/** The config that Frontguard would find in a folder by itself. */
function foundByItself(folder: string): string | undefined {
  const file = CONFIG_FILES.find((name) => existsSync(join(folder, name)));
  if (file) return file;
  try {
    return (JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as { frontguard?: unknown }).frontguard ? 'package.json' : undefined;
  } catch {
    return undefined;
  }
}

async function loadQuietly(folder: string, file: string): Promise<FrontguardConfig | undefined> {
  const home = process.cwd();
  const level = getLogLevel();
  const { warn } = console;
  setLogLevel('error');
  console.warn = () => {};
  try {
    process.chdir(folder);
    return await loadConfig(file === 'package.json' ? undefined : file);
  } catch {
    return undefined;
  } finally {
    process.chdir(home);
    setLogLevel(level);
    console.warn = warn;
  }
}

export class OtherConfigs {
  private constructor(
    private readonly mine: FrontguardConfig,
    private readonly others: readonly Other[],
    /** Files that saved baselines, and that nothing is known about here. */
    private readonly missing: readonly string[],
  ) {}

  static async of(config: FrontguardConfig, cwd: string, manifest: BaselineManifest | null): Promise<OtherConfigs> {
    const folder = config.configDir ?? cwd;
    const self = config.configFile ? resolve(cwd, config.configFile) : undefined;
    const files = new Set(readdirSync(folder).map((name) => join(folder, name)).filter(looksLikeConfig));
    const byItself = foundByItself(folder);
    if (byItself) files.add(join(folder, byItself));

    const git = gitIn(cwd);
    const top = git('rev-parse', '--show-toplevel');
    const missing: string[] = [];
    for (const name of top && Array.isArray(manifest?.configs) ? manifest.configs : []) {
      if (typeof name !== 'string') continue;
      // The top is a path without links, and the folder can be one with them.
      const inFolder = join(folder, basename(name));
      const file = join(top!, name);
      if (existsSync(file)) files.add(existsSync(inFolder) && statSync(inFolder).ino === statSync(file).ino ? inFolder : file);
      // One that was here once was removed or renamed on purpose. Otherwise it can be on another branch.
      else if (lines(git('log', '-1', '--format=%H', '--diff-filter=DR', 'HEAD', '--', `:(top,literal)${name}`)).length === 0) missing.push(name);
    }
    if (self) files.delete(self);

    const others: Other[] = [];
    for (const path of files) {
      const other = await loadQuietly(dirname(path), basename(path));
      const file = dirname(path) === folder ? basename(path) : path;
      if (other ? (other.project ?? '') === (config.project ?? '') : /frontguard/i.test(file) || manifest?.configs?.some((name) => basename(name) === file)) {
        others.push({ file, ...(other ? { config: other } : {}) });
      }
    }
    return new OtherConfigs(config, others, missing);
  }

  /**
   * Why another config still needs this shot. `kind` is what took it. `isGone` is set when the app was asked and does not
   * have the page any more. Then a config that looks for its pages at the same address cannot find it either.
   */
  needs(shot: PruneShot, kind: string, isGone: boolean): string | undefined {
    for (const { file, config } of this.others) {
      if (!config) continue;
      const theirs = kindOf(config);
      if (config.routes?.length && listedKeys(config).keys.has(targetKey(shot))) {
        return `${file} lists ${theirs === 'routes' ? 'the page' : 'the story'}. Take it out there too, or give one of the two configs a project of its own`;
      }
      if (theirs !== kind || (isGone && comparedAddress(config) === comparedAddress(this.mine))) continue;
      if (theirs !== 'routes') {
        if (!config.routes?.length) return `${file} compares the stories. Prune them with --config ${file}`;
        continue;
      }
      const canFind = !config.routes?.length || config.plugins?.some((plugin) => plugin.beforeDiscover ?? plugin.afterDiscover ?? plugin.beforeRender);
      const hasSize = config.plugins?.length || (config.viewports.includes(shot.viewport) && config.browsers.some((name) => name === shot.browser) &&
        resolveRouteModes(shot.route, config.modes).some(({ name }) => (name ?? '') === (shot.mode ?? '')));
      if (canFind && hasSize && !isLeftOut(shot.route, config)) return `${file} looks for pages by itself and can compare them. Prune with --config ${file}, or give one of the two configs a project of its own`;
    }
    return undefined;
  }

  /** Why it is not known whether another config needs what this one does not check. */
  get unknown(): string | undefined {
    const unread = this.others.find(({ config }) => !config);
    if (unread) return `${unread.file} could not be read, and can compare them. If it does not, add --confirm-gone`;
    return this.missing[0] && `${this.missing[0]} saved baselines too, is not on this branch, and can compare them. If nobody uses it any more, add --confirm-gone`;
  }
}
