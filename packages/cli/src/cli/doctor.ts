/**
 * `frontguard doctor` — environment diagnostic command.
 *
 * Runs a series of independent checks to verify that the local environment
 * is ready to run Frontguard, and prints an actionable report. Critical
 * checks failing cause a non-zero exit code; advisory checks (e.g. missing
 * AI keys) only warn.
 *
 * Checks performed:
 *   1. Node.js version >= 22
 *   2. Playwright installed (resolvable)
 *   3. Every configured Playwright browser available (executable present)
 *   4. Config file found and parseable
 *   5. AI keys present (advisory — warn only)
 *   6. Git repository present
 *   7. Baseline branch exists (advisory — seeded by update-baselines)
 *
 * @module cli/doctor
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import chalk from 'chalk';
import { loadConfigFrom } from '../core/config.js';
import { browserInstallCommand } from '../core/pipeline-errors.js';
import { comparedAddress, selectedCaptureRunner } from '../discovery/capture-runner.js';
import { discoverRoutesFromFilesystem } from '../discovery/filesystem.js';
import { PATTERN_ADVICE, uselessPatterns } from '../discovery/left-out.js';
import { DivergedBaselinesError } from '../core/pipeline-errors.js';
import { BASELINE_BRANCH, baselineBranch, elsewhereHint } from '../storage/baseline-state.js';
import { GitOrphanStorage } from '../storage/git-orphan.js';
import { getLogLevel, setLogLevel } from '../utils/logger.js';
import { GIT_TIMEOUT, gitEnv } from '../utils/git.js';
import { PROVIDER_ENV, resolveApiKey, type AIProviderName } from '../diff/ai-provider.js';
import type { AIConfig, BrowserEngine, FrontguardConfig } from '../core/types.js';
import { CLI_COMMAND, oneLineError } from '../utils/text.js';
import { launchBrowser, sandboxOffReason } from '../render/launch.js';
import { redact } from '../utils/redact.js';

/** Status of a single diagnostic check. */
export type CheckStatus = 'pass' | 'fail' | 'warn';

/** Result of running a single diagnostic check. */
export interface CheckResult {
  /** Human-readable name of the check. */
  name: string;
  /** Outcome of the check. */
  status: CheckStatus;
  /** Short message describing what was found. */
  message: string;
  /** Actionable suggestion shown when the check did not pass. */
  fix?: string;
  /**
   * Whether this check is critical. A failing critical check causes a
   * non-zero exit code. Advisory checks only inform the user.
   */
  critical: boolean;
}

/** Minimum supported Node.js major version. */
const MIN_NODE_MAJOR = 22;

/** Browser used when no config can be loaded. Mirrors the config schema default. */
const DEFAULT_BROWSERS: BrowserEngine[] = ['chromium'];

/** Default baseline branch name (matches git-orphan storage default). */
const DEFAULT_BASELINE_BRANCH = BASELINE_BRANCH;

// ---------------------------------------------------------------------------
// Individual checks
// ---------------------------------------------------------------------------

/** Checks that the running Node.js version meets the minimum requirement. */
export function checkNodeVersion(version: string = process.version): CheckResult {
  const match = /^v?(\d+)\./.exec(version);
  const major = match ? parseInt(match[1], 10) : NaN;

  if (!Number.isNaN(major) && major >= MIN_NODE_MAJOR) {
    return {
      name: 'Node.js version',
      status: 'pass',
      message: `${version} (>= ${MIN_NODE_MAJOR} required)`,
      critical: true,
    };
  }

  return {
    name: 'Node.js version',
    status: 'fail',
    message: `${version} is below the minimum supported version`,
    fix: `Install Node.js ${MIN_NODE_MAJOR} or newer (https://nodejs.org).`,
    critical: true,
  };
}

/**
 * Checks that the `playwright` package is installed and resolvable.
 *
 * Uses a dynamic import so the check works regardless of build target.
 */
export async function checkPlaywrightInstalled(): Promise<CheckResult> {
  try {
    await import('playwright');
    return {
      name: 'Playwright installed',
      status: 'pass',
      message: 'playwright package is resolvable',
      critical: true,
    };
  } catch {
    return {
      name: 'Playwright installed',
      status: 'fail',
      message: 'playwright package could not be loaded',
      fix: 'Install Playwright: npm install playwright',
      critical: true,
    };
  }
}

/**
 * Checks that every required Playwright browser is installed by resolving
 * each engine's executable path and verifying the file exists on disk.
 */
export async function checkBrowsersAvailable(
  requiredBrowsers: BrowserEngine[] = DEFAULT_BROWSERS,
  isAvailable?: (browser: BrowserEngine) => boolean,
): Promise<CheckResult> {
  let browserAvailable = isAvailable;
  /** Browser folders that are there, but belong to another version of Playwright. */
  const outdated: string[] = [];
  if (!browserAvailable) {
    let pw: typeof import('playwright');
    try {
      pw = await import('playwright');
    } catch {
      return {
        name: 'Browser binaries',
        status: 'fail',
        message: 'cannot check browsers — Playwright is not installed',
        fix: 'Install Playwright first: npm install playwright',
        critical: true,
      };
    }
    const customBrowsersPath = process.env.PLAYWRIGHT_BROWSERS_PATH;
    browserAvailable = (browser) => {
      const execPath = pw[browser].executablePath();
      if (!execPath) return false;
      if (!customBrowsersPath || customBrowsersPath === '0') return existsSync(execPath);
      // Playwright starts only the revision it was made for, such as `chromium-1254`.
      const folder = new RegExp(`[\\\\/](${browser}[^\\\\/]*-\\d+)[\\\\/]`).exec(execPath)?.[1];
      if (!folder || !existsSync(customBrowsersPath)) return false;
      const entries = readdirSync(customBrowsersPath);
      const shell = folder.replace(/^chromium-/, 'chromium_headless_shell-');
      if (entries.includes(folder) || entries.includes(shell)) return true;
      const others = entries.filter((entry) => entry.startsWith(`${browser}-`));
      if (others.length > 0) outdated.push(`${others.join(', ')} is there, Playwright needs ${folder}`);
      return false;
    };
  }

  const required = [...new Set(requiredBrowsers)];
  const missing = required.filter((browser) => {
    try {
      return !browserAvailable(browser);
    } catch {
      return true;
    }
  });

  if (missing.length === 0) {
    return {
      name: 'Browser binaries',
      status: 'pass',
      message: `all required browsers available: ${required.join(', ')}`,
      critical: true,
    };
  }

  return {
    name: 'Browser binaries',
    status: 'fail',
    message:
      `missing required browser binaries: ${missing.join(', ')}` +
      (outdated.length > 0 ? ` (${outdated.join('; ')})` : ''),
    fix: `Install required browsers: ${browserInstallCommand(missing)}`,
    critical: true,
  };
}

export { checkBrowsersAvailable as checkPlaywrightBrowsers };

/** Says whether Chromium runs in its sandbox here. It starts either way. */
export async function checkSandbox(): Promise<CheckResult> {
  const name = 'Chromium sandbox';
  if (sandboxOffReason() === undefined) {
    try {
      const { chromium } = await import('playwright');
      await (await launchBrowser(chromium, 'chromium')).close();
    } catch (err) {
      return { name, status: 'warn', message: `Chromium does not start: ${oneLineError(err instanceof Error ? err.message : String(err))}`, critical: false };
    }
  }
  const reason = sandboxOffReason();
  if (reason === undefined) return { name, status: 'pass', message: 'on', critical: false };
  return {
    name,
    status: 'warn',
    message: `off, because ${reason}`,
    fix: 'Without it, a page that breaks out of the browser reaches this machine. Only check pages you trust.',
    critical: false,
  };
}

/** Return configured browsers, or schema defaults when no valid config loads. */
export async function getRequiredBrowsers(cwd: string = process.cwd()): Promise<BrowserEngine[]> {
  try {
    return (await loadConfigFrom(cwd)).browsers;
  } catch {
    return [...DEFAULT_BROWSERS];
  }
}

/** The pages with a baseline, as a run sees them. Nothing when they cannot be read: another check says what is wrong with git. */
async function savedPages(config: FrontguardConfig, cwd: string): Promise<string[] | undefined> {
  const level = getLogLevel();
  setLogLevel('error');
  try {
    const storage = new GitOrphanStorage(cwd, config.project ? { project: config.project } : {});
    await storage.init();
    const manifest = await storage.readManifest();
    if (!manifest && (await storage.hasBaselines())) return undefined;
    return Object.keys(manifest?.routes ?? {});
  } catch {
    return undefined;
  } finally {
    setLogLevel(level);
  }
}

/** What is in `discover.exclude` for nothing. Only a run knows the pages that a crawl finds, and it says the same about them. */
async function uselessExclude(config: FrontguardConfig, cwd: string): Promise<{ message: string; fix: string } | undefined> {
  if (!config.discover?.exclude.length) return undefined;
  if (config.routes?.length) {
    return { message: 'discover.exclude has no effect, because the config lists its pages under routes', fix: 'Take the pages that should not be checked out of routes.' };
  }
  if (config.discover.startUrl) return undefined;
  const runner = selectedCaptureRunner(config);
  if (runner) return { message: 'discover.exclude does not leave out stories', fix: `Use ${runner}.exclude.` };
  const files = discoverRoutesFromFilesystem(cwd)?.map(({ path }) => path);
  if (!files?.length || uselessPatterns(files, config).length === 0) return undefined;
  const saved = await savedPages(config, cwd);
  const useless = saved ? uselessPatterns([...files, ...saved], config) : [];
  if (useless.length === 0) return undefined;
  return { message: `discover.exclude has ${useless.map((pattern) => `"${pattern}"`).join(', ')}, but no page of this project is called that`, fix: PATTERN_ADVICE };
}

/**
 * Checks that a config file is found and parseable. If no config is found
 * but the project is otherwise valid, this is advisory (not critical) since
 * `frontguard run --url` works without a config file.
 */
export async function checkConfig(cwd: string = process.cwd()): Promise<CheckResult> {
  try {
    const config = await loadConfigFrom(cwd);
    const address = comparedAddress(config);
    const useless = await uselessExclude(config, cwd);
    if (useless) return { name: 'Configuration', status: 'warn', ...useless, critical: false };
    return {
      name: 'Configuration',
      status: 'pass',
      message: `loaded config (${address === config.baseUrl ? 'baseUrl' : 'stories'}: ${address})`,
      critical: false,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);

    // Distinguish "no config file" from "config file is broken".
    const isMissing =
      !/cannot find module/i.test(message) &&
      (/config file.*not found/i.test(message) || /no .*config/i.test(message));

    if (isMissing) {
      return {
        name: 'Configuration',
        status: 'warn',
        message: 'no config file found',
        fix: `Run ${CLI_COMMAND} init to create one, or pass --url at runtime.`,
        critical: false,
      };
    }

    return {
      name: 'Configuration',
      status: 'fail',
      message: `config file is invalid: ${message}`,
      fix: `Fix the config errors above, or make a new one with ${CLI_COMMAND} init.`,
      critical: true,
    };
  }
}

/**
 * Checks whether AI provider keys are present in the environment.
 * Advisory only — Frontguard runs pixel/SSIM diffing without AI.
 *
 * Reads the variables listed in `diff/ai-provider.ts`, which a run reads too,
 * so doctor and a run never disagree about whether AI is configured.
 */
export function checkAiKeys(env: NodeJS.ProcessEnv = process.env, ai?: Pick<AIConfig, 'provider' | 'baseUrl'>): CheckResult {
  const names = { openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Gemini' } as const;
  const present = (Object.keys(names) as AIProviderName[])
    .filter((id) => env[PROVIDER_ENV[id].key] || env[PROVIDER_ENV[id].fallbackKey])
    .map((id) => names[id]);

  if (present.length > 0) {
    return {
      name: 'AI provider keys',
      status: 'pass',
      message: `found: ${present.join(', ')}`,
      critical: false,
    };
  }

  if (ai && isKeyless(ai, env)) {
    return { name: 'AI provider keys', status: 'pass', message: 'not needed, the model runs on this computer', critical: false };
  }

  return {
    name: 'AI provider keys',
    status: 'warn',
    message: 'no AI keys found (AI classification disabled)',
    fix: 'Set FRONTGUARD_OPENAI_KEY, FRONTGUARD_ANTHROPIC_KEY, or FRONTGUARD_GEMINI_KEY, and add ai with a provider to your config, to enable AI analysis.',
    critical: false,
  };
}

function isKeyless(ai: Pick<AIConfig, 'provider' | 'baseUrl'>, env: NodeJS.ProcessEnv): boolean {
  try {
    return resolveApiKey(ai.provider, env, ai.baseUrl) !== '';
  } catch {
    return false;
  }
}

/** Runs a git command, returning trimmed stdout or null on failure. */
function git(cwd: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
      env: gitEnv(),
      timeout: GIT_TIMEOUT,
    }).trim();
  } catch {
    return null;
  }
}

/** Checks that the current directory is inside a Git repository. */
export function checkGitRepo(cwd: string = process.cwd()): CheckResult {
  const inside = git(cwd, ['rev-parse', '--is-inside-work-tree']);
  if (inside === 'true') {
    return {
      name: 'Git repository',
      status: 'pass',
      message: 'inside a git work tree',
      critical: true,
    };
  }

  return {
    name: 'Git repository',
    status: 'fail',
    message: 'not a git repository',
    fix: 'Frontguard stores baselines in git. Run `git init` first.',
    critical: true,
  };
}

/**
 * Checks whether the baseline branch exists (locally or on the remote).
 * Advisory only — `frontguard update-baselines` creates and populates it.
 */
export function checkBaselineBranch(
  cwd: string = process.cwd(),
  branch: string = DEFAULT_BASELINE_BRANCH,
): CheckResult {
  // Skip cleanly if we're not in a git repo at all.
  if (git(cwd, ['rev-parse', '--is-inside-work-tree']) !== 'true') {
    return {
      name: 'Baseline branch',
      status: 'warn',
      message: 'skipped (not a git repository)',
      critical: false,
    };
  }

  const found = baselineBranch(cwd, { branch });
  const { state, name, hasRemote, problem, note } = found;
  const say = (status: 'pass' | 'warn', message: string, fix?: string): CheckResult => ({ name: 'Baseline branch', status, message, ...(fix ? { fix } : {}), critical: false });
  const old = problem ? `. Could not refresh it from ${name}: ${problem}` : note ? `. ${note}` : '';
  switch (state) {
    case 'none':
      return say('warn', `'${branch}' not found`, `Save the first baselines with ${CLI_COMMAND} update-baselines --confirm-baselines, then push the branch for CI.${found.elsewhere ? `\n${elsewhereHint(found, branch)}` : ''}`);
    case 'unknown':
      return say('warn', `it is not known whether '${branch}' exists: ${problem}`, `Check your connection and your access to ${name}.`);
    case 'diverged':
      return say('warn', `your '${branch}' and that of ${name} have diverged${old}`, new DivergedBaselinesError(branch, name).message.split('\n').slice(1).join('\n'));
    case 'only-remote':
      return say('pass', `'${branch}' exists (${name})${old}`);
    case 'behind':
      return say('pass', `'${branch}' exists (local, and ${name} has newer ones, which a run uses)${old}`);
    case 'ahead':
    case 'pruned':
      return say('pass', `'${branch}' exists (local${hasRemote && !problem ? ', with changes that are not pushed' : ''})${old}`);
    default:
      return say('pass', `'${branch}' exists (local)${old}`);
  }
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

/** Runs every diagnostic check and returns the collected results. */
export async function runChecks(cwd: string = process.cwd()): Promise<CheckResult[]> {
  const requiredBrowsers = await getRequiredBrowsers(cwd);
  const browsers = await checkBrowsersAvailable(requiredBrowsers);
  return [
    checkNodeVersion(),
    await checkPlaywrightInstalled(),
    browsers,
    ...(browsers.status === 'pass' && requiredBrowsers.includes('chromium') ? [await checkSandbox()] : []),
    await checkConfig(cwd),
    checkAiKeys(process.env, await loadConfigFrom(cwd).then((config) => config.ai, () => undefined)),
    checkGitRepo(cwd),
    checkBaselineBranch(cwd),
  ];
}

/** The marks that `run` prints too. */
function statusIcon(status: CheckStatus): string {
  switch (status) {
    case 'pass':
      return chalk.green('✓');
    case 'warn':
      return chalk.yellow('⚠');
    case 'fail':
      return chalk.red('✘');
  }
}

/**
 * Formats the check results into a printable report string.
 *
 * @param results - The collected check results.
 * @returns A multi-line report suitable for stdout.
 */
export function formatReport(results: CheckResult[]): string {
  const lines: string[] = [];
  lines.push('');
  lines.push('Frontguard Doctor');
  lines.push('─'.repeat(60));

  for (const r of results) {
    lines.push(`${statusIcon(r.status)} ${r.name}: ${r.message}`);
    if (r.status !== 'pass' && r.fix) {
      lines.push(`   → ${r.fix.replaceAll('\n', '\n     ')}`);
    }
  }

  lines.push('─'.repeat(60));

  const criticalFailures = results.filter((r) => r.critical && r.status === 'fail');
  const warnings = results.filter((r) => r.status === 'warn');

  if (criticalFailures.length === 0) {
    lines.push(
      warnings.length > 0
        ? `${statusIcon('pass')} All critical checks passed (${warnings.length} advisory warning(s)).`
        : `${statusIcon('pass')} All checks passed. You are ready to run Frontguard.`,
    );
  } else {
    lines.push(
      `${statusIcon('fail')} ${criticalFailures.length} critical check(s) failed. Fix the issues above and run ${CLI_COMMAND} doctor again.`,
    );
  }
  lines.push('');

  return lines.join('\n');
}

/**
 * Executes the doctor command: runs all checks, prints the report, and
 * returns the appropriate exit code.
 *
 * @param cwd - Working directory to inspect (defaults to `process.cwd()`).
 * @returns `0` if all critical checks pass, `1` otherwise.
 */
export async function runDoctor(cwd: string = process.cwd()): Promise<number> {
  const results = await runChecks(cwd);
  // Doctor output is the primary product of the command — write to stdout.
  process.stdout.write(redact(formatReport(results)) + '\n');

  const hasCriticalFailure = results.some((r) => r.critical && r.status === 'fail');
  return hasCriticalFailure ? 1 : 0;
}
