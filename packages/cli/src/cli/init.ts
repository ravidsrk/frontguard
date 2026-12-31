/**
 * `frontguard init` command implementation.
 *
 * Generates a starter config file. When a `.storybook/main.{ts,js,mjs,cjs}`
 * file is present in the project, the emitted config additionally includes
 * a `storybook` block so baseline updates capture every story.
 *
 * Extracted from `cli/index.ts` so it can be unit tested without spawning
 * the CLI process.
 *
 * @module cli/init
 */

import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import chalk from 'chalk';
import { detectFramework, generateDefaultConfig, loadConfigFrom } from '../core/config.js';
import { browserInstallCommand } from '../core/pipeline-errors.js';
import type { CaptureRunnerName } from '../core/types.js';
import { comparedAddress, comparedRunner } from '../discovery/capture-runner.js';
import {
  generateGitHubActionsWorkflow,
  workflowKey,
  type PackageManager,
} from '../templates/github-actions.js';
import { getFrameworkInfo } from '../templates/index.js';
import { APPROVE_ON_GITHUB, differsFromCi, MAKE_THEM_IN_CI } from '../utils/approve.js';
import { beforePush, pushCommand } from '../storage/baseline-state.js';
import { isOwnFile } from '../storage/own-files.js';
import { gitIn } from '../storage/saved-from.js';
import { gitEnv } from '../utils/git.js';
import { SetupError } from '../core/pipeline-errors.js';
import { isLocalHost } from '../utils/local-https.js';
import { logger } from '../utils/logger.js';
import { CLI_COMMAND, errorText, parseJson } from '../utils/text.js';
import { foundByItself } from '../storage/other-configs.js';

/** Storybook config filenames init looks for, in order. */
const STORYBOOK_CONFIG_FILES = [
  '.storybook/main.ts',
  '.storybook/main.mts',
  '.storybook/main.js',
  '.storybook/main.mjs',
  '.storybook/main.cjs',
] as const;

/** Default Storybook dev-server URL — the canonical SB default. */
export const DEFAULT_STORYBOOK_URL = 'http://localhost:6006';

const PACKAGE_MANAGER_LOCKFILES: Record<PackageManager, readonly string[]> = {
  npm: ['package-lock.json'],
  pnpm: ['pnpm-lock.yaml'],
  yarn: ['yarn.lock'],
  bun: ['bun.lock', 'bun.lockb'],
};

/** What a project compares: its app, or the stories of one runner. */
type Target = CaptureRunnerName | 'app';

/** How each story runner is started, and where it answers when nothing says otherwise. */
const STORY_SERVERS: Record<
  CaptureRunnerName,
  { label: string; scripts: string[]; command: RegExp; build: RegExp; port: number; example: string }
> = {
  storybook: { label: 'Storybook', scripts: ['storybook'], command: /\bstorybook dev\b|\bstart-storybook\b/, build: /\bstorybook build\b|\bbuild-storybook\b/, port: 6006, example: 'storybook dev -p 6006' },
  ladle: { label: 'Ladle', scripts: ['ladle'], command: /\bladle (?:serve|dev)\b/, build: /\bladle build\b/, port: 61000, example: 'ladle serve' },
  histoire: { label: 'Histoire', scripts: ['histoire', 'story:dev'], command: /\bhistoire dev\b/, build: /\bhistoire build\b|\bstory build\b/, port: 6006, example: 'histoire dev' },
};

interface CiWorkflowConfig {
  packageManager: PackageManager;
  lockfile: string;
  lockfileFolder: string;
  /** The script that starts what is compared. Empty when `serveFolder` is all there is to start. */
  devScript: string;
  /** The port on which that script answers, when the script or a config names it. */
  scriptPort?: number;
  /** The port that the script sets as Windows does, which Linux ignores. */
  windowsPort?: number;
  /** One of the programs that the script starts gets its port as Windows sets it. */
  needsCrossEnv?: boolean;
  /** A script to run first: the one that builds the stories or the app. */
  buildScript?: string;
  /** Built stories that nothing serves yet. */
  serveFolder?: string;
}

/** Where a project is in its repository. GitHub only reads workflows at the top. */
interface Place {
  /** The way up from the project to the top, such as `../../`. Empty at the top and outside a repository. */
  up: string;
  /** The project from the top, such as `apps/shop`. */
  folder: string;
}

type CiWorkflowResolution =
  | { config: CiWorkflowConfig }
  | { error: string; /** The script that starts the app, when only the lockfile is unclear. */ devScript?: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function formatScriptList(scripts: readonly string[]): string {
  const quoted = scripts.map((script) => `"${script}"`);
  if (quoted.length <= 1) return quoted[0] ?? '';
  return `${quoted.slice(0, -1).join(', ')} or ${quoted.at(-1)}`;
}

function placeInRepository(cwd: string): Place {
  try {
    const [up, prefix] = execFileSync('git', ['rev-parse', '--show-cdup', '--show-prefix'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      env: gitEnv(),
    }).split(/\r?\n/);
    return { up, folder: prefix.replace(/\/$/, '') };
  } catch {
    return { up: '', folder: '' };
  }
}

/** The project's folder and those above it, up to the top of the repository. */
function foldersUpToTop({ folder }: Place): string[] {
  const parts = folder ? folder.split('/') : [];
  return Array.from({ length: parts.length + 1 }, (_, i) => parts.slice(0, parts.length - i).join('/'));
}

/** What `packageManager` of a package.json names, if it is one of ours. */
function packageManagerIn(dir: string): PackageManager | undefined {
  try {
    const { packageManager } = parseJson(readFileSync(join(dir, 'package.json'), 'utf-8')) as { packageManager?: unknown };
    return /^(npm|pnpm|yarn|bun)(?:@|$)/.exec(String(packageManager))?.[1] as PackageManager | undefined;
  } catch {
    return undefined;
  }
}

/** What a workflow has to run before the pages answer. */
type Start = Pick<CiWorkflowConfig, 'devScript' | 'scriptPort' | 'windowsPort' | 'needsCrossEnv' | 'buildScript' | 'serveFolder'>;

/** Dev servers without a template of their own, with the port that they use when nobody names one. Their builds are no servers. */
const OTHER_SERVERS: ReadonlyArray<[RegExp, number]> = [
  [/\beleventy\b.*\s--serve\b/, 8080],
  [/\bvuepress(?:-\w+)? (?:dev|serve)\b/, 8080],
  [/\bvitepress(?:\s+dev\b|\s+-|\s*(?:$|&&))/, 5173],
  [/\bhexo (?:server|s)\b/, 4000],
];

/** Ports of commands that say none. Those of dev servers are in the templates of the frameworks. */
const USUAL_PORTS: ReadonlyArray<[RegExp, number]> = [
  // Before `serve`, a server of its own that some of these have as an option.
  ...OTHER_SERVERS,
  [/\b(?:vite|vitepress) preview\b|\bvitepress serve\b/, 4173],
  [/\bastro preview\b/, 4321],
  [/\b(?:next start|nuxt preview|nuxi preview|remix-serve|react-router-serve|serve)\b/, 3000],
  [/\bhttp-server\b/, 8080],
];

const usualPort = (command: string, servers: typeof USUAL_PORTS): number | undefined =>
  /(?:^|\s)(?:-p|--port)\b|\bPORT=/.test(command) ? undefined : servers.find(([server]) => server.test(command))?.[1];

/** Servers whose usual port is in the template of their framework. */
const APP_SERVERS = /(?:^|\s)(?:next|nuxt|nuxi|astro|vite|remix|react-router|react-scripts|ng)(?!\s+(?:build|preview|test|lint|check|export)\b)(?:\s|$)/;

/** What a command such as `run-p dev:*` or `concurrently "vite" "npm:api"` starts, as commands. */
const STARTS_OTHERS = /\b(?:run-p|run-s|npm-run-all2?|concurrently)\b/;

function startedBy(command: string, scripts: readonly string[], commandOf: (name: string) => string, depth = 0): string[] {
  const isConcurrently = /\bconcurrently\b/.test(command);
  const parts = isConcurrently
    ? [...command.matchAll(/"([^"]+)"|'([^']+)'|(\S+)/g)].map((match) => match[1] ?? match[2] ?? match[3]!)
    : command.replace(/["']/g, '').split(/\s+/);
  return parts.flatMap((part) => {
    const [, env = '', name = isConcurrently ? undefined : part, more = ''] = /^((?:cross-env\s+)?(?:\w+=\S+\s+)*)(?:(?:npm|pnpm|yarn|bun|node):|(?:npm|pnpm|yarn|bun) (?:run )?)(\S+)(.*)/.exec(part) ?? [];
    if (name === undefined) return part.includes(' ') || APP_SERVERS.test(part) || OTHER_SERVERS.some(([server]) => server.test(part)) ? [part] : [];
    const pattern = new RegExp(`^${name.split('*').map((text) => text.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
    const names = scripts.filter((script) => pattern.test(script));
    // `yarn vite` starts a command when no script has that name.
    if (names.length === 0) return [env + name + more];
    // These can start others in turn.
    return names.flatMap((script) =>
      STARTS_OTHERS.test(commandOf(script)) && depth < 5
        ? startedBy(commandOf(script), scripts, commandOf, depth + 1).map((one) => env + one)
        : [env + commandOf(script) + more],
    );
  });
}

/** A server for what a build made. */
const SERVES_BUILD = /\bpreview\b|\bnext start\b|\b(?:remix|react-router)-serve\b|(?:^|\s)(?:serve|http-server)\b/;

function findStart(cwd: string, framework: string | null, { target, address, dir }: Compared): Start | { error: string } {
  const packagePath = join(cwd, 'package.json');
  if (!existsSync(packagePath)) {
    return { error: 'Cannot generate CI workflow: package.json was not found.' };
  }

  let pkg: Record<string, unknown>;
  try {
    const parsed = parseJson(readFileSync(packagePath, 'utf-8'));
    if (!isRecord(parsed)) throw new Error('package.json must contain an object');
    pkg = parsed;
  } catch {
    return { error: 'Cannot generate CI workflow: package.json is not valid JSON.' };
  }

  const scripts = isRecord(pkg.scripts) ? pkg.scripts : {};
  const commandOf = (name: string): string => (typeof scripts[name] === 'string' ? scripts[name].trim() : '');
  const wanted = localPort(address);
  /** What a script does in the end, when it only runs another one: `npm run serve -- --port 4000`. */
  const followed = (command: string): string => {
    for (let i = 0; i < 5; i++) {
      const [, env = '', name = '', more = ''] = /^((?:.*&&\s*)?(?:cross-env\s+)?(?:\w+=\S+\s+)*)(?:npm|pnpm|yarn|bun) (?:run )?(?:-\S+ )*([^\s&|;]+)((?:\s[^&|;]*)?)$/.exec(command) ?? [];
      if (!commandOf(name)) break;
      command = env + commandOf(name) + more.replace(/^\s+--(?=\s)/, '');
    }
    return command;
  };
  /** `run-p dev:*` starts other scripts. The one with the app is the server to wait for, or else one that is known. */
  const partsOf = (command: string): string[] =>
    STARTS_OTHERS.test(command) ? startedBy(command, Object.keys(scripts), (name) => followed(commandOf(name))).map(followed) : [];
  const startedPort = (command: string): number | undefined => {
    const parts = partsOf(command);
    const apps = parts.filter((part) => APP_SERVERS.test(part));
    const app = apps.find((part) => part.split(/\s+/).includes(getFrameworkInfo(framework).devCommand.split(' ')[0]!)) ?? apps[0];
    if (app) return portOf(app);
    const known = parts.map((part) => ({ part, server: OTHER_SERVERS.find(([server]) => server.test(part)) })).find(({ server }) => server);
    return known && (portOf(known.part) ?? known.server![1]);
  };
  if (target === 'app') {
    const expectedScripts = getFrameworkInfo(framework).ciScripts;
    const devScript = expectedScripts.find(commandOf) ?? Object.keys(scripts).find((name) => OTHER_SERVERS.some(([server]) => server.test(commandOf(name))));
    const command = devScript && followed(commandOf(devScript));
    const devPort = command && (portOf(command) ?? usualPort(command, OTHER_SERVERS) ?? startedPort(command) ?? (/\bnext\b/.test(command) ? undefined : portInConfig(cwd) ?? (/\bremix vite:dev\b/.test(command) ? 5173 : undefined)));
    // `vite preview` answers on a port of its own, and a config that names that port means the built app.
    const other =
      wanted !== undefined && wanted !== (devPort || getFrameworkInfo(framework).defaultPort)
        ? Object.keys(scripts).find((name) => {
            const command = commandOf(name);
            return (portOf(command) ?? usualPort(command, USUAL_PORTS)) === wanted;
          })
        : undefined;
    if (other) {
      const needsBuild = SERVES_BUILD.test(commandOf(other)) && !/\bbuild\b/.test(commandOf(other));
      return { devScript: other, scriptPort: wanted, ...windowsPort(commandOf(other), partsOf), ...(needsBuild && commandOf('build') ? { buildScript: 'build' } : {}) };
    }
    if (devScript) return { devScript, ...(devPort ? { scriptPort: devPort } : {}), ...windowsPort(command!, partsOf) };
    return {
      error:
        `Cannot generate CI workflow: package.json needs a non-empty ` +
        `${formatScriptList(expectedScripts)} script to start ${framework ?? 'this project'}.`,
    };
  }

  const { label, scripts: usual, command, build, example } = STORY_SERVERS[target];
  if (dir !== undefined) {
    const buildScript = Object.keys(scripts).find((name) => build.test(commandOf(name)));
    if (!buildScript && !isInGit(cwd, dir)) {
      return {
        error:
          `Cannot generate CI workflow: your config reads the built stories of ${label} from ${dir}, and package.json has no script that builds them. ` +
          `Add one, for example "${target}:build": "${target} build".`,
      };
    }
    return { devScript: '', serveFolder: dir, ...(buildScript ? { buildScript } : {}) };
  }
  const devScript =
    usual.find((name) => commandOf(name) && !/\bbuild\b/.test(commandOf(name))) ??
    Object.keys(scripts).find((name) => command.test(commandOf(name)));
  if (!devScript) {
    return {
      error:
        `Cannot generate CI workflow: your config compares the stories of ${label}, and package.json has no script that starts it. ` +
        `Add one, for example "${usual[0]}": "${example}".`,
    };
  }
  return { devScript, scriptPort: portOf(commandOf(devScript)), ...windowsPort(commandOf(devScript), partsOf) };
}

/** `set PORT=4000`, which does nothing on Linux. */
const WINDOWS_PORT = /\bset "?PORT=(\d+)/i;

/** The workflow runs on Linux, so it has to name the port. Not when several programs start, because all of them would get it. */
function windowsPort(command: string, partsOf: (command: string) => string[]): Pick<CiWorkflowConfig, 'windowsPort' | 'needsCrossEnv'> {
  const parts = partsOf(command);
  if (parts.length > 1) return parts.some((part) => WINDOWS_PORT.test(part)) ? { needsCrossEnv: true } : {};
  const port = WINDOWS_PORT.exec(parts[0] ?? command);
  return port ? { windowsPort: Number(port[1]) } : {};
}

/** True when git has files in `dir`, so a checkout brings them along. */
function isInGit(cwd: string, dir: string): boolean {
  try {
    return execFileSync('git', ['ls-files', '--', dir], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: gitEnv() }) !== '';
  } catch {
    return false;
  }
}

function resolveCiWorkflowConfig(
  cwd: string,
  place: Place,
  framework: string | null,
  compared: Compared,
): CiWorkflowResolution {
  const start = findStart(cwd, framework, compared);
  if ('error' in start) return start;

  // In a workspace the lockfile is above the app.
  const detectedManagers = foldersUpToTop(place)
    .map((lockfileFolder) =>
      (Object.keys(PACKAGE_MANAGER_LOCKFILES) as PackageManager[]).flatMap((packageManager) => {
        const lockfile = PACKAGE_MANAGER_LOCKFILES[packageManager].find((candidate) =>
          existsSync(join(cwd, place.up, lockfileFolder, candidate)),
        );
        return lockfile ? [{ packageManager, lockfile, lockfileFolder }] : [];
      }),
    )
    .find((found) => found.length > 0) ?? [];

  if (detectedManagers.length === 0) {
    return {
      devScript: start.devScript,
      error:
        'Cannot generate CI workflow: no supported lockfile found ' +
        '(package-lock.json, pnpm-lock.yaml, yarn.lock, bun.lock, or bun.lockb).',
    };
  }

  const packageManagerHint =
    packageManagerIn(cwd) ?? packageManagerIn(join(cwd, place.up, detectedManagers[0].lockfileFolder));
  const selected = packageManagerHint
    ? detectedManagers.find(({ packageManager }) => packageManager === packageManagerHint)
    : detectedManagers.length === 1
      ? detectedManagers[0]
      : undefined;

  if (!selected) {
    return {
      error:
        'Cannot generate CI workflow: multiple package-manager lockfiles found. ' +
        'Remove stale lockfiles or set package.json "packageManager" to select one.',
    };
  }

  return { config: { ...selected, ...start } };
}

/** The port in a command such as `next dev -p 4000`. A command that starts several programs does not say whose port it is. */
function portOf(script: string): number | undefined {
  // As in cmd.exe.
  const command = script.replace(/\bset "(\w+=[^"]*)"/gi, 'set $1');
  if (/["'|]|\bconcurrently\b|\brun-p\b|(?<!&)&(?!&)/.test(command)) return undefined;
  // What runs before the app, such as Docker or wait-on, has ports of its own.
  const steps = command.split(/&&|;/);
  const app = steps.reverse().find((step) => APP_SERVERS.test(step)) ?? steps[0]!;
  const port = /(?:^|\s)(?:-p[ =]?|--port[ =])(\d+)\b/.exec(app) ?? /\bPORT=(\d+)\b/.exec(app) ?? /\b(?:export|set) PORT=(\d+)\b/i.exec(command);
  return port ? Number(port[1]) : undefined;
}

/** The port that a config sets for the dev server: `server: { port: 8080 }` of Vite and Astro, `devServer` of Nuxt. */
function portInConfig(cwd: string): number | undefined {
  for (const name of ['nuxt', 'astro', 'vite', 'svelte'].flatMap((tool) => ['ts', 'js', 'mjs', 'mts', 'cjs'].map((ext) => `${tool}.config.${ext}`))) {
    const file = join(cwd, name);
    if (!existsSync(file)) continue;
    const code = readFileSync(file, 'utf-8').replace(/\/\*[\s\S]*?\*\/|(?<![:'"`])\/\/[^\n]*/g, '');
    const start = (name.startsWith('nuxt') ? /\bdevServer\s*:\s*\{/ : /\bserver\s*:\s*\{/).exec(code);
    if (!start) continue;
    // Only what is directly in this block: a proxy in it can have a port too.
    let own = '';
    for (let at = start.index + start[0].length, depth = 1; depth > 0 && at < code.length; at++) {
      if (code[at] === '{') depth++;
      else if (code[at] === '}') depth--;
      else if (depth === 1) own += code[at];
    }
    const port = /\bport\s*:\s*(\d+)\s*(?:,|$)/.exec(own.trim());
    if (port) return Number(port[1]);
  }
  return undefined;
}

/** What Node looks at to read a `.js` file: `type` in the nearest package.json. */
function isEsModuleProject(cwd: string): boolean {
  for (let dir = cwd; ; dir = dirname(dir)) {
    const path = join(dir, 'package.json');
    if (existsSync(path)) {
      try {
        return (parseJson(readFileSync(path, 'utf-8')) as { type?: unknown } | null)?.type === 'module';
      } catch {
        return false;
      }
    }
    if (dir === dirname(dir)) return false;
  }
}

/** What a config says about the pages to compare. */
interface Compared {
  target: Target;
  /** The address that a run would open. */
  address?: string;
  /** The folder with the built stories, when the config names no server for them. */
  dir?: string;
}

/** The settings of a machine that a config can need to load at all. */
const KEPT_IN_CI = /^(?:PATH|PATHEXT|HOME|HOMEDRIVE|HOMEPATH|USER|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMFILES.*|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|SHELL|TMP|TEMP|TMPDIR|LANG|LC_.*|TZ|PWD|NODE_(?!ENV$).*|TSX_.*)$/i;

/** Runs `load` with the variables that a job on GitHub has. `PREVIEW_URL` on this machine is not there. */
async function asInCi<T>(load: () => Promise<T>): Promise<T> {
  const before = { ...process.env };
  for (const name of Object.keys(before)) {
    if (!KEPT_IN_CI.test(name)) delete process.env[name];
  }
  Object.assign(process.env, { CI: 'true', GITHUB_ACTIONS: 'true' });
  try {
    return await load();
  } finally {
    for (const name of Object.keys(process.env)) {
      if (!(name in before)) delete process.env[name];
    }
    Object.assign(process.env, before);
  }
}

/** Reads the config the way `run` does. Its text has to do when it does not load, for example before an install. */
async function readCompared(cwd: string, configFile: string): Promise<Compared & { outputDir?: string; problem?: string; needsInstall?: boolean }> {
  try {
    const config = await asInCi(() => loadConfigFrom(cwd));
    const target = comparedRunner(config) ?? 'app';
    const stories = target === 'ladle' || target === 'histoire' ? config[target] : undefined;
    return { target, outputDir: config.outputDir, address: comparedAddress(config), ...(stories?.dir && !stories.url ? { dir: stories.dir } : {}) };
  } catch (err) {
    const written = readFileSync(join(cwd, configFile), 'utf-8');
    const source = (configFile === 'package.json' ? JSON.stringify((parseJson(written) as { frontguard?: unknown }).frontguard) : written).replace(/^\s*(?:\/\/.*$|\/\*[\s\S]*?\*\/)/gm, '');
    const has = (key: string): boolean => new RegExp(`\\b${key}['"]?\\s*:`).test(source);
    const target = has('routes') ? 'app' : ((['storybook', 'ladle', 'histoire'] as const).find(has) ?? 'app');
    const setting = (key: string, value: string): string | undefined =>
      new RegExp(`\\b${target}['"]?\\s*:\\s*\\{[^}]*?\\b${key}['"]?\\s*:\\s*['"\`](${value}[^'"\`]+)`).exec(source)?.[1];
    const stories = target === 'app' ? undefined : setting('url', 'https?:\\/\\/');
    const dir = target === 'app' || stories ? undefined : setting('dir', '');
    const baseUrl = /\bbaseUrl['"]?\s*:\s*['"`](https?:\/\/[^'"`]+)/.exec(source)?.[1];
    const outputDir = /\boutputDir['"]?\s*:\s*['"`]([^'"`$]+)/.exec(source)?.[1];
    return {
      target,
      ...(outputDir ? { outputDir } : {}),
      address: stories ?? (target === 'app' || dir ? baseUrl : undefined),
      ...(dir ? { dir } : {}),
      problem: errorText(err instanceof Error ? err.message : String(err)).trim(),
      needsInstall: /\bCannot find (?:module|package)\b|\bERR_MODULE_NOT_FOUND\b/.test(String(err)),
    };
  }
}

/** Adds the folder of the reports to `.gitignore`, unless git ignores it already or it has files of the project. */
function ignoreReports(cwd: string, outputDir = ''): string | undefined {
  const path = relative(cwd, resolve(cwd, outputDir)).replaceAll('\\', '/');
  if (!path || path === 'frontguard-report' || /^(?:\.\.(?:\/|$)|\/|[a-z]:)/i.test(path)) return undefined;
  const git = gitIn(cwd);
  if (git('check-ignore', '-q', `${path}/report.html`) !== undefined) return undefined;
  const folder = join(cwd, path);
  const files = existsSync(folder) ? readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => !entry.isDirectory()) : [];
  if (git('ls-files', '--', `:(literal)${path}`) || files.some((file) => !isOwnFile(folder, relative(folder, join(file.parentPath, file.name)).replaceAll('\\', '/')))) return undefined;
  const entry = `/${path.replace(/[\\*?[\]]/g, '\\$&')}/`;
  const file = join(cwd, '.gitignore');
  const before = existsSync(file) ? readFileSync(file, 'utf-8') : '';
  if (before.split('\n').some((line) => line.trim() === entry)) return undefined;
  appendFileSync(file, `${before === '' || before.endsWith('\n') ? '' : '\n'}\n# Frontguard\n${entry}\n`, 'utf-8');
  return entry;
}

/**
 * The server that a workflow has to wait for. `url` is what the run needs besides the config: nothing when the
 * config names a server on the runner itself, or else the same page on that server.
 */
function serverFor({ target, address, dir }: Compared, framework: string | null, scriptPort?: number): { address: string; url?: string } {
  const named = address && URL.canParse(address) ? new URL(address) : undefined;
  const isLocal = named !== undefined && isLocalHost(named.hostname);
  // The server for a folder knows no https and no address in a folder.
  const fits = dir === undefined || (named?.protocol === 'http:' && named.pathname === '/');
  if (isLocal && named.port && fits) return { address: `${named.protocol}//localhost:${named.port}` };
  const port = scriptPort ?? (target === 'app' ? getFrameworkInfo(framework).defaultPort : STORY_SERVERS[target].port);
  // `https://shop.localhost` goes through a proxy on this machine, which a job does not have.
  const server = `${isLocal && fits && !named.hostname.endsWith('.localhost') ? named.protocol : 'http:'}//localhost:${port}`;
  // A published Storybook can be in a folder. The one that a script starts is not.
  const path = target === 'app' ? (named?.pathname.replace(/\/+$/, '') ?? '') : '';
  return { address: server, url: `${server}${/^[\w./~-]*$/.test(path) ? path : ''}` };
}

/** The port of an address on this machine. */
function localPort(address: string | undefined): number | undefined {
  if (!address || !URL.canParse(address)) return undefined;
  const { hostname, port } = new URL(address);
  return isLocalHost(hostname) && port ? Number(port) : undefined;
}

/**
 * Detects whether the directory `cwd` looks like a Storybook project.
 *
 * Heuristic: presence of any of {@link STORYBOOK_CONFIG_FILES}. Returns the
 * relative path of the first match (so the CLI can name it in user output)
 * or `null` when none exists.
 */
export function detectStorybook(cwd: string): string | null {
  for (const rel of STORYBOOK_CONFIG_FILES) {
    if (existsSync(join(cwd, rel))) return rel;
  }
  return null;
}

/**
 * Inject a `storybook: { url, stories: ['**'] }` block into a generated
 * config string. Operates on the *string* output of {@link generateDefaultConfig}
 * to keep the scaffolding fully declarative — no runtime evaluation of the
 * template needed.
 *
 * The block is inserted before the closing `}` of the config object. Falls
 * back to returning the original string unchanged if the structure is
 * unrecognised (e.g. the user picked `json` format — handled separately).
 */
export function injectStorybookBlock(
  configSource: string,
  format: 'ts' | 'js' | 'json',
  storybookUrl: string,
): string {
  if (format === 'json') {
    try {
      const parsed = JSON.parse(configSource) as Record<string, unknown>;
      parsed.storybook = { url: storybookUrl, stories: ['**'] };
      // When using Storybook the rendered URL IS the Storybook URL.
      parsed.baseUrl = storybookUrl;
      // Drop `routes` — Storybook discovery owns route enumeration.
      delete parsed.routes;
      return JSON.stringify(parsed, null, 2) + '\n';
    } catch {
      return configSource;
    }
  }

  // For TS/JS: replace the literal route list with a `storybook` block and
  // re-point baseUrl to the Storybook server.
  let next = configSource.replace(
    /baseUrl:\s*['"`][^'"`]*['"`],/,
    `baseUrl: '${storybookUrl}',`,
  );

  // Remove the existing routes line (string or commented hint) — Storybook
  // discovery replaces it.
  next = next.replace(/\n\s*\/\/\s*routes:[^\n]*\n/, '\n');
  next = next.replace(/\n\s*routes:\s*\[[^\]]*\],?\n/, '\n');

  const storybookSnippet =
    `  storybook: {\n` +
    `    url: '${storybookUrl}',\n` +
    `    stories: ['**'], // enumerate every story; narrow with globs if needed\n` +
    `  },\n`;

  // Insert before the closing brace + optional `satisfies`.
  const closingMatch = next.match(/\n\}(?:\s+satisfies\s+\w+)?\s*;?\s*$/);
  if (!closingMatch) return next;
  const insertAt = closingMatch.index!;
  return next.slice(0, insertAt) + '\n' + storybookSnippet + next.slice(insertAt);
}

/**
 * Options accepted by {@link runInit}. Mirrors the CLI flags so the same
 * implementation runs from both contexts.
 */
export interface InitOptions {
  /** Working directory to scaffold into. Defaults to `process.cwd()`. */
  cwd?: string;
  /** Output format. */
  format?: 'ts' | 'js' | 'json';
  /** Force Storybook scaffolding even if `.storybook/main.*` is absent. */
  storybook?: boolean;
  /** Skip Storybook scaffolding even when `.storybook/main.*` is present. */
  noStorybook?: boolean;
  /** Skip interactive prompts and use defaults (CI-friendly). */
  yes?: boolean;
  /** Also generate a workflow in `.github/workflows` of the repository. */
  ci?: boolean;
  /** Override the Storybook URL (default: `http://localhost:6006`). */
  storybookUrl?: string;
}

/**
 * Result returned by {@link runInit}. `exitCode` is non-zero on user-visible
 * failures (existing config, etc.) so the CLI driver can propagate it.
 */
export interface InitResult {
  exitCode: number;
  /** Absolute path of the config file written, when one was created. */
  configPath?: string;
  /** Detected framework label or `null`. */
  framework: string | null;
  /** Relative path of the detected Storybook config, or `null`. */
  storybookConfig: string | null;
  /** Whether the emitted config includes a Storybook block. */
  storybookScaffolded: boolean;
}

/** Says what this command did. */
function done(text: string): void {
  logger.plain(`${chalk.green('✓')} ${text}`);
}

/** Prints commands to run, under a line that says what they are for. */
function printCommands(purpose: string, commands: string[]): void {
  logger.newline();
  logger.plain(chalk.bold(purpose));
  for (const command of commands) logger.plain(`  ${chalk.cyan(command)}`);
}

/**
 * Run the init flow. Pure I/O — does not exit the process; callers translate
 * the returned `exitCode` into `process.exitCode`.
 *
 * Behaviour:
 *   1. Detect framework (Next, Remix, etc.) via package.json.
 *   2. Detect Storybook (`.storybook/main.*`).
 *   3. Generate the base config and, when Storybook is present (or `--storybook`
 *      is passed), splice in a `storybook:` block + flip `baseUrl` to the SB URL.
 *   4. Optionally write a GitHub Actions workflow, also when there is a config already.
 *   5. Append Frontguard entries to `.gitignore` if not already there.
 */
export async function runInit(opts: InitOptions = {}): Promise<InitResult> {
  const cwd = resolve(opts.cwd ?? process.cwd());
  const format: 'ts' | 'js' | 'json' = opts.format ?? 'ts';
  // The config refuses anything else.
  if (opts.storybookUrl !== undefined && !(URL.canParse(opts.storybookUrl) && /^https?:\/\//i.test(opts.storybookUrl))) {
    throw new SetupError(`Invalid --storybook-url value "${opts.storybookUrl}": expected an address such as ${DEFAULT_STORYBOOK_URL}`);
  }

  // --- Detect framework + Storybook -----------------------------------------
  const framework = detectFramework(cwd);
  const storybookConfig = detectStorybook(cwd);
  // Storybook scaffolding fires when EITHER `.storybook/main.*` exists OR
  // the user explicitly opts in via `--storybook` or names its address, and isn't explicitly
  // opted out via `--no-storybook`.
  const useStorybook = !opts.noStorybook && (opts.storybook || opts.storybookUrl !== undefined || storybookConfig !== null);

  // A script that names a port answers there, so the config and the workflow have to say the same.
  const target: Target = useStorybook ? 'storybook' : 'app';
  const begin = findStart(cwd, framework, { target });
  const scriptPort = 'error' in begin ? undefined : begin.scriptPort;
  const storybookUrl = opts.storybookUrl ?? (scriptPort && useStorybook ? `http://localhost:${scriptPort}` : DEFAULT_STORYBOOK_URL);
  const appUrl = `http://localhost:${scriptPort ?? getFrameworkInfo(framework).defaultPort}`;
  const planned: Compared = { target, address: useStorybook ? storybookUrl : appUrl };

  // --- Resolve target filename ---------------------------------------------
  const fileName =
    format === 'js' ? 'frontguard.config.js'
    : format === 'json' ? 'frontguard.config.json'
    : 'frontguard.config.ts';
  const filePath = join(cwd, fileName);

  // An app in a folder gets a file of its own, because another app may use frontguard.yml.
  const place = placeInRepository(cwd);
  const workflowName = place.folder ? `frontguard-${workflowKey(place.folder)}.yml` : 'frontguard.yml';
  const workflowFile = `${place.up}.github/workflows/${workflowName}`;
  const workflowPath = join(cwd, workflowFile);
  const writeWorkflow = ({ scriptPort, ...config }: CiWorkflowConfig, compared: Compared) => {
    const server = serverFor(compared, framework, scriptPort);
    const wanted = localPort(compared.address);
    const usual = scriptPort ?? (compared.target !== 'app' ? STORY_SERVERS[compared.target].port : framework ? getFrameworkInfo(framework).defaultPort : undefined);
    if (!config.serveFolder && wanted !== undefined && usual !== undefined && wanted !== usual) {
      logger.warn(
        `The script "${config.devScript}" seems to answer on port ${usual}, but the config compares ${compared.address}. ` +
          'Make them the same, or the workflow waits for a server that does not come.',
      );
    }
    if (config.needsCrossEnv) {
      logger.warn(
        `The script "${config.devScript}" sets a port with "set PORT=…", which works only on Windows. The workflow runs on Linux and would wait for a server that does not come. ` +
          'Install cross-env and write "cross-env PORT=…" there.',
      );
    }
    mkdirSync(dirname(workflowPath), { recursive: true });
    writeFileSync(workflowPath, generateGitHubActionsWorkflow({ ...config, folder: place.folder, ...server }), 'utf-8');
    done(`Created ${workflowFile}`);
    return server.address;
  };
  const printPush = (purpose: string, commitCommand: string) => {
    printCommands(`${beforePush(cwd, '  ')}${purpose}, commit and push these files, then push your baselines`, [
      commitCommand,
      pushCommand(cwd),
    ]);
    if (differsFromCi()) printCommands(MAKE_THEM_IN_CI, [APPROVE_ON_GITHUB]);
  };
  const addWorkflow = () => {
    // `--ci` reads there how the app starts.
    if (existsSync(join(cwd, 'package.json'))) printCommands('To check every pull request on GitHub, add the workflow', [`${CLI_COMMAND} init --ci`]);
    else logger.info(`To check every pull request on GitHub, write a workflow yourself: https://frontguard.dev/docs/guides/github-actions#write-it-yourself`);
  };

  const existingConfig = foundByItself(cwd);
  if (existingConfig) {
    const stopped = { exitCode: 1, framework, storybookConfig, storybookScaffolded: false };
    const { problem, needsInstall, outputDir, ...compared } = await readCompared(cwd, existingConfig);
    const ignored = ignoreReports(cwd, outputDir);
    if (ignored) done(`Added to .gitignore: ${ignored}`);
    const nothing = ignored ? 'nothing else' : 'nothing';
    if (!opts.ci) {
      logger.warn(
        existingConfig === 'package.json'
          ? `package.json has settings under "frontguard" already, so ${nothing} was written. Take them out first to start over.`
          : `${existingConfig} already exists, so ${nothing} was written. Delete it first to start over.`,
      );
      if (!existsSync(workflowPath)) addWorkflow();
      logger.newline();
      return stopped;
    }
    if (existsSync(workflowPath)) {
      logger.warn(
        existingConfig === 'package.json'
          ? `package.json has settings under "frontguard", and ${workflowFile} already exists, so ${nothing} was written. Delete the workflow to write it again.`
          : `${existingConfig} and ${workflowFile} already exist, so ${nothing} was written. Delete the one you want to write again.`,
      );
      return stopped;
    }

    // The project is set up already and only misses the workflow.
    const resolution = resolveCiWorkflowConfig(cwd, place, framework, compared);
    if ('error' in resolution) {
      logger.error(resolution.error);
      return stopped;
    }
    const address = writeWorkflow(resolution.config, compared);
    if (problem) {
      const { devScript, serveFolder } = resolution.config;
      logger.warn(
        `Could not load ${existingConfig}:\n${problem}\n` +
          `The workflow ${serveFolder ? `serves ${serveFolder}` : `runs "${devScript}"`} and waits for ${address}. Check that this is right, or ` +
          `${needsInstall ? 'install your dependencies' : 'correct the config'}, delete the workflow and run this again.`,
      );
    }
    done(`Kept ${existingConfig} as it is`);
    // The config may not be committed yet. Adding a file that has not changed does nothing.
    const files = [existingConfig, '.gitignore', workflowFile].filter((name) => existsSync(join(cwd, name)));
    printPush('To turn it on', `git add ${files.join(' ')} && git commit -m "Check pull requests with Frontguard"`);
    logger.newline();
    return { ...stopped, exitCode: 0 };
  }

  let ciWorkflowConfig: CiWorkflowConfig | null = null;
  if (opts.ci && !existsSync(workflowPath)) {
    const resolution = resolveCiWorkflowConfig(cwd, place, framework, planned);
    if ('error' in resolution) {
      logger.error(resolution.error);
      return { exitCode: 1, framework, storybookConfig, storybookScaffolded: false };
    }
    ciWorkflowConfig = resolution.config;
  }

  // --- Generate config ------------------------------------------------------
  let content = generateDefaultConfig({ framework, format, baseUrl: appUrl, esModule: isEsModuleProject(cwd) });
  if (useStorybook) {
    content = injectStorybookBlock(content, format, storybookUrl);
  }
  writeFileSync(filePath, content, 'utf-8');
  const madeFor = useStorybook ? `your Storybook at ${storybookUrl}` : framework;
  done(`Created ${fileName}${madeFor ? ` for ${madeFor}` : ''}`);

  // --- Optional CI workflow -------------------------------------------------
  if (opts.ci) {
    if (existsSync(workflowPath)) {
      logger.warn(`${workflowFile} already exists, so it was left as it is.`);
    } else if (ciWorkflowConfig) {
      writeWorkflow(ciWorkflowConfig, planned);
    }
  }

  // --- .gitignore -----------------------------------------------------------
  const gitignorePath = join(cwd, '.gitignore');
  // `node_modules/` is critical (install-2): without it a natural
  // `git init && npm install && frontguard init && git commit -am init`
  // drags node_modules into the repo, and the orphan-baseline worktree
  // checkout then explodes with ENOBUFS on first run. `.env`/`.env.*`
  // keep secrets out of git (leak-hygiene policy); `auth.json` holds
  // captured login state and must never be committed.
  const entriesToAdd = [
    'node_modules/',
    'auth.json',
    '.env',
    '.env.*',
    '.frontguard/',
    '.frontguard-debug/',
    'frontguard-report/',
  ];
  let gitignoreContent = '';
  if (existsSync(gitignorePath)) {
    gitignoreContent = readFileSync(gitignorePath, 'utf-8');
  }
  const existingLines = new Set(gitignoreContent.split('\n').map((line) => line.trim()));
  const newEntries = entriesToAdd.filter((entry) => !existingLines.has(entry));
  // The example holds no secrets and belongs in git.
  if (newEntries.includes('.env.*')) newEntries.splice(newEntries.indexOf('.env.*') + 1, 0, '!.env.example');
  if (newEntries.length > 0) {
    const addition =
      (gitignoreContent.endsWith('\n') || gitignoreContent === '' ? '' : '\n') +
      '\n# Frontguard\n' +
      newEntries.join('\n') +
      '\n';
    appendFileSync(gitignorePath, addition, 'utf-8');
    done(`Added to .gitignore: ${newEntries.join(', ')}`);
  }

  // --- Next steps -----------------------------------------------------------
  const commitPaths = [fileName, '.gitignore'];
  if (opts.ci && existsSync(workflowPath)) {
    commitPaths.push(workflowFile);
  }
  const found = resolveCiWorkflowConfig(cwd, place, framework, planned);
  const script = 'config' in found ? found.config : found.devScript ? { packageManager: 'npm', devScript: found.devScript } : null;
  const startScript = script ? `: ${script.packageManager} run ${script.devScript}` : useStorybook ? ', for example with npm run storybook' : '';
  const isPublished = useStorybook && !isLocalHost(new URL(storybookUrl).hostname);
  const start: Array<[text: string, command?: string]> = isPublished ? [] : useStorybook
    ? [[`Start your Storybook in another terminal${startScript}. It should answer at ${storybookUrl}`]]
    : [
        [`Check baseUrl and routes in ${fileName}`],
        [`Start your app in another terminal${startScript}`],
      ];
  const steps: typeof start = [
    ...start,
    ['Install the browser that takes the screenshots', browserInstallCommand(['chromium'])],
    ['Save the first screenshots as your baselines', `${CLI_COMMAND} update-baselines --confirm-baselines`],
    ['Change something in your app, then compare', `${CLI_COMMAND} run`],
  ];
  logger.newline();
  logger.plain(chalk.bold('Next steps'));
  steps.forEach(([text, command], i) => {
    logger.plain(`  ${i + 1}. ${text}`);
    if (command) logger.plain(`     ${chalk.cyan(command)}`);
  });
  if (useStorybook) {
    logger.newline();
    logger.plain('To give one story its own widths, limit or ignore rules, add `parameters.frontguard` to it.');
  }
  if (opts.ci && existsSync(workflowPath)) {
    logger.newline();
    const own = serverFor(planned, framework, scriptPort);
    if (isPublished) logger.plain(`${workflowFile} does not use ${storybookUrl}. It starts the Storybook of the pull request and compares ${own.address}.`);
    else logger.plain(`${workflowFile} waits for the same address as ${fileName}. If you change the address later, delete the workflow and run ${CLI_COMMAND} init --ci again.`);
  }
  printPush('To compare in CI', `git add ${commitPaths.join(' ')} && git commit -m "Add Frontguard"`);
  if (!opts.ci) addWorkflow();
  logger.newline();

  return {
    exitCode: 0,
    configPath: filePath,
    framework,
    storybookConfig,
    storybookScaffolded: useStorybook,
  };
}

// Re-export for callers that need the framework helper at the init layer
// (avoids a circular import via cli/index.ts).
export { detectFramework };
