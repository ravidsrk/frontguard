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
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import chalk from 'chalk';
import { CONFIG_FILES, detectFramework, generateDefaultConfig, loadConfigFrom } from '../core/config.js';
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
import { gitEnv } from '../utils/git.js';
import { logger } from '../utils/logger.js';
import { CLI_COMMAND, errorText } from '../utils/text.js';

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
const STORY_SERVERS: Record<CaptureRunnerName, { label: string; scripts: string[]; command: RegExp; port: number; example: string }> = {
  storybook: { label: 'Storybook', scripts: ['storybook'], command: /\bstorybook dev\b|\bstart-storybook\b/, port: 6006, example: 'storybook dev -p 6006' },
  ladle: { label: 'Ladle', scripts: ['ladle'], command: /\bladle (?:serve|dev)\b/, port: 61000, example: 'ladle serve' },
  histoire: { label: 'Histoire', scripts: ['histoire', 'story:dev'], command: /\bhistoire dev\b/, port: 6006, example: 'histoire dev' },
};

interface CiWorkflowConfig {
  packageManager: PackageManager;
  lockfile: string;
  lockfileFolder: string;
  devScript: string;
  /** The port that the script itself names. */
  scriptPort?: number;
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
    const { packageManager } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf-8')) as { packageManager?: unknown };
    return /^(npm|pnpm|yarn|bun)(?:@|$)/.exec(String(packageManager))?.[1] as PackageManager | undefined;
  } catch {
    return undefined;
  }
}

function resolveCiWorkflowConfig(
  cwd: string,
  place: Place,
  framework: string | null,
  target: Target,
): CiWorkflowResolution {
  const packagePath = join(cwd, 'package.json');
  if (!existsSync(packagePath)) {
    return {
      error: 'Cannot generate CI workflow: package.json was not found.',
    };
  }

  let pkg: Record<string, unknown>;
  try {
    const parsed = JSON.parse(readFileSync(packagePath, 'utf-8')) as unknown;
    if (!isRecord(parsed)) throw new Error('package.json must contain an object');
    pkg = parsed;
  } catch {
    return {
      error: 'Cannot generate CI workflow: package.json is not valid JSON.',
    };
  }

  const scripts = isRecord(pkg.scripts) ? pkg.scripts : {};
  const commandOf = (name: string): string => (typeof scripts[name] === 'string' ? scripts[name].trim() : '');
  let devScript: string | undefined;
  if (target === 'app') {
    const expectedScripts = getFrameworkInfo(framework).ciScripts;
    devScript = expectedScripts.find(commandOf);
    if (!devScript) {
      return {
        error:
          `Cannot generate CI workflow: package.json needs a non-empty ` +
          `${formatScriptList(expectedScripts)} script to start ${framework ?? 'this project'}.`,
      };
    }
  } else {
    const { label, scripts: usual, command, example } = STORY_SERVERS[target];
    devScript =
      usual.find((name) => commandOf(name) && !/\bbuild\b/.test(commandOf(name))) ??
      Object.keys(scripts).find((name) => command.test(commandOf(name)));
    if (!devScript) {
      return {
        error:
          `Cannot generate CI workflow: your config compares the stories of ${label}, and package.json has no script that starts it. ` +
          `Add one, for example "${usual[0]}": "${example}".`,
      };
    }
  }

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
      devScript,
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

  return { config: { ...selected, devScript, scriptPort: portOf(commandOf(devScript)) } };
}

/** The port in a command such as `next dev -p 4000`. A command that starts several programs does not say whose port it is. */
function portOf(command: string): number | undefined {
  if (/["'|]|\bconcurrently\b|\brun-p\b|(?<!&)&(?!&)/.test(command)) return undefined;
  const port = /(?:^|\s)(?:-p|--port)[ =](\d+)\b/.exec(command) ?? /\bPORT=(\d+)\b/.exec(command);
  return port ? Number(port[1]) : undefined;
}

/** What Node looks at to read a `.js` file: `type` in the nearest package.json. */
function isEsModuleProject(cwd: string): boolean {
  for (let dir = cwd; ; dir = dirname(dir)) {
    const path = join(dir, 'package.json');
    if (existsSync(path)) {
      try {
        return (JSON.parse(readFileSync(path, 'utf-8')) as { type?: unknown } | null)?.type === 'module';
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
async function readCompared(cwd: string, configFile: string): Promise<Compared & { problem?: string }> {
  try {
    const config = await asInCi(() => loadConfigFrom(cwd));
    const target = comparedRunner(config) ?? 'app';
    if (target !== 'app' && target !== 'storybook' && config[target]?.dir && !config[target].url) {
      const { label } = STORY_SERVERS[target];
      logger.warn(
        `${configFile} reads the stories of ${label} from ${config[target].dir}. ` +
          `Add a step to the workflow that builds that folder, or set ${target}.url instead.`,
      );
    }
    return { target, address: comparedAddress(config) };
  } catch (err) {
    const source = readFileSync(join(cwd, configFile), 'utf-8').replace(/^\s*(?:\/\/.*$|\/\*[\s\S]*?\*\/)/gm, '');
    const has = (key: string): boolean => new RegExp(`\\b${key}['"]?\\s*:`).test(source);
    const target = has('routes') ? 'app' : ((['storybook', 'ladle', 'histoire'] as const).find(has) ?? 'app');
    const address =
      target === 'app'
        ? /\bbaseUrl['"]?\s*:\s*['"`](https?:\/\/[^'"`]+)/
        : new RegExp(`\\b${target}['"]?\\s*:\\s*\\{[^}]*?\\burl['"]?\\s*:\\s*['"\`](https?:\\/\\/[^'"\`]+)`);
    return { target, address: address.exec(source)?.[1], problem: errorText(err instanceof Error ? err.message : String(err)).split('\n')[0] };
  }
}

/**
 * The server that a workflow has to wait for. `url` is what the run needs besides the config: nothing when the
 * config names a server on the runner itself, or else the same page on that server.
 */
function serverFor({ target, address }: Compared, framework: string | null, scriptPort?: number): { address: string; url?: string } {
  const named = address && URL.canParse(address) ? new URL(address) : undefined;
  const isLocal = named !== undefined && ['localhost', '127.0.0.1', '[::1]', '0.0.0.0'].includes(named.hostname);
  if (isLocal && named.port) return { address: `${named.protocol}//localhost:${named.port}` };
  const port = scriptPort ?? (target === 'app' ? getFrameworkInfo(framework).defaultPort : STORY_SERVERS[target].port);
  const server = `${isLocal ? named.protocol : 'http:'}//localhost:${port}`;
  // A published Storybook can be in a folder. The one that a script starts is not.
  const path = target === 'app' ? (named?.pathname.replace(/\/+$/, '') ?? '') : '';
  return { address: server, url: `${server}${/^[\w./~-]*$/.test(path) ? path : ''}` };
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
  const storybookUrl = opts.storybookUrl ?? DEFAULT_STORYBOOK_URL;

  // --- Detect framework + Storybook -----------------------------------------
  const framework = detectFramework(cwd);
  const storybookConfig = detectStorybook(cwd);
  // Storybook scaffolding fires when EITHER `.storybook/main.*` exists OR
  // the user explicitly opts in via `--storybook`, and isn't explicitly
  // opted out via `--no-storybook`.
  const useStorybook = !opts.noStorybook && (opts.storybook || storybookConfig !== null);

  const target: Target = useStorybook ? 'storybook' : 'app';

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
    mkdirSync(dirname(workflowPath), { recursive: true });
    writeFileSync(workflowPath, generateGitHubActionsWorkflow({ ...config, folder: place.folder, ...server }), 'utf-8');
    done(`Created ${workflowFile}`);
    return server.address;
  };
  const printPush = (purpose: string, commitCommand: string) => {
    printCommands(`${purpose}, commit and push these files, then push your baselines`, [
      commitCommand,
      'git push origin frontguard-baselines',
    ]);
    if (differsFromCi()) printCommands(MAKE_THEM_IN_CI, [APPROVE_ON_GITHUB]);
  };
  const addWorkflow = () =>
    printCommands('To check every pull request on GitHub, add the workflow', [`${CLI_COMMAND} init --ci`]);

  const existingConfig = CONFIG_FILES.find((name) => existsSync(join(cwd, name)));
  if (existingConfig) {
    const stopped = { exitCode: 1, framework, storybookConfig, storybookScaffolded: false };
    if (!opts.ci) {
      logger.warn(`${existingConfig} already exists, so nothing was written. Delete it first to start over.`);
      if (!existsSync(workflowPath)) addWorkflow();
      logger.newline();
      return stopped;
    }
    if (existsSync(workflowPath)) {
      logger.warn(
        `${existingConfig} and ${workflowFile} already exist, so nothing was written. ` +
          'Delete the one you want to write again.',
      );
      return stopped;
    }

    // The project is set up already and only misses the workflow.
    const { problem, ...compared } = await readCompared(cwd, existingConfig);
    const resolution = resolveCiWorkflowConfig(cwd, place, framework, compared.target);
    if ('error' in resolution) {
      logger.error(resolution.error);
      return stopped;
    }
    const address = writeWorkflow(resolution.config, compared);
    if (problem) {
      logger.warn(
        `Could not load ${existingConfig} (${problem}). The workflow runs "${resolution.config.devScript}" and waits for ${address}. ` +
          'Check that this is right, or install your dependencies, delete the workflow and run this again.',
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
    const resolution = resolveCiWorkflowConfig(cwd, place, framework, target);
    if ('error' in resolution) {
      logger.error(resolution.error);
      return { exitCode: 1, framework, storybookConfig, storybookScaffolded: false };
    }
    ciWorkflowConfig = resolution.config;
  }

  // --- Generate config ------------------------------------------------------
  let content = generateDefaultConfig({ framework, format, esModule: isEsModuleProject(cwd) });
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
      const appUrl = `http://localhost:${getFrameworkInfo(framework).defaultPort}`;
      writeWorkflow(ciWorkflowConfig, { target, address: useStorybook ? storybookUrl : appUrl });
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
  const found = resolveCiWorkflowConfig(cwd, place, framework, target);
  const script = 'config' in found ? found.config : found.devScript ? { packageManager: 'npm', devScript: found.devScript } : null;
  const startScript = script ? `: ${script.packageManager} run ${script.devScript}` : useStorybook ? ', for example with npm run storybook' : '';
  const start: Array<[text: string, command?: string]> = useStorybook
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
