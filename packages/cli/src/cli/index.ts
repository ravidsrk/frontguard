/**
 * Frontguard CLI entry point.
 *
 * Commands:
 *   run               Run visual regression tests (default)
 *   init              Generate a starter config file
 *   update-baselines  Accept current screenshots as new baselines
 *   review            Accept failing and new shots one at a time
 *   prune-baselines   Remove undeclared shots and unreachable baseline history
 *   ignores           List aged ignore rules and the shots they cover
 *   doctor            Diagnose environment readiness
 *
 * @module cli/index
 */

import chalk from 'chalk';
import { Command, CommanderError, Option } from 'commander';
import { isHttpUrl } from '../discovery/story-url.js';
import { configError, configSchema, duplicateBaselineKeyMessage, loadConfig, loadConfigOr } from '../core/config.js';
import { runPipeline, runJudgePipeline, updateBaselines } from '../core/pipeline.js';
import { SetupError } from '../core/pipeline-errors.js';
import {
  installPlugin,
  uninstallPlugin,
  listInstalledPlugins,
  resolvePackageName,
  detectPackageManager,
  PLUGIN_PREFIX,
} from '../core/plugin-registry.js';
import { loadDoctor } from './load-doctor.js';
import { loadPruneBaselines } from './load-prune.js';
import { collectAgedIgnores, formatAgedIgnores } from './aged-ignores.js';
import { loadInit } from './load-init.js';
import { loadGuide } from './load-guide.js';
import { maybeRunInDocker } from './run.js';
import { comparisonExitCode } from './exit-code.js';
import { baselineWriteBlockReason } from './baseline-confirm.js';
import { loadReview } from './load-review.js';
import { stoppable } from './stop.js';
import { parseThresholdRatio } from './threshold.js';
import { sendTelemetry, isTelemetryEnabled, type TelemetryEvent } from '../utils/telemetry.js';
import { ConsoleReporter } from '../report/console.js';
import { HTMLReporter } from '../report/html.js';
import { comparedAddress, comparedRunner } from '../discovery/capture-runner.js';
import { entriesNamed, routeNames } from '../discovery/page-names.js';
import { atAddress, inPreview } from '../core/pipeline-plugins.js';
import { createReporter, reportFailure } from '../report/factory.js';
import { cutPagesNote, resultExitCode, sharedError, verdict } from '../report/verdict.js';
import { logger, setLogLevel, setVerbose } from '../utils/logger.js';
import { knowLogins } from '../utils/known-logins.js';
import { redact } from '../utils/redact.js';
import { approveInCiUrl, fromAnotherSystem, isCi } from '../utils/approve.js';
import { CLI_COMMAND, closest, plural, withoutLogs, rule } from '../utils/text.js';
import { arePushedByAction, beforePush, pushCommand } from '../storage/baseline-state.js';
import { FixPatternDB } from '../storage/fix-patterns.js';
import {
  applyAlertThreshold,
  createMonitorPlugin,
  createPollingController,
  runPollingLoop,
  readRecentHistory,
  formatHistoryTable,
  resolveMonitorRoutes,
} from '../plugins/monitor.js';
import type { FrontguardConfig, BrowserEngine, RouteEntry } from '../core/types.js';
import { realpathSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { failureBefore, unfinishedHook } from '../core/plugins.js';
import { CLI_VERSION as VERSION } from '../version.js';

// Global error handlers (operational/uncaught errors exit 2, never 1)
process.on('unhandledRejection', (reason) => {
  const msg = reason instanceof Error ? reason.message : String(reason);
  console.error('[frontguard] Unhandled promise rejection:', withoutLogs(redact(msg)));
  process.exitCode = 2;
});

// `frontguard run | head` stops reading. The run goes on, and its exit code still counts.
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EPIPE') throw error;
  });
}

process.on('uncaughtException', (error) => {
  console.error('[frontguard] Uncaught exception:', withoutLogs(redact(error.message)));
  process.exit(2);
});

// ---------------------------------------------------------------------------
// What a signal prints
// ---------------------------------------------------------------------------

const STOPPED = 'Stopped before the end.';
const STOPPED_RUN = `${STOPPED} The last report stays as it was.`;
const STOPPED_SAVE = `${STOPPED} If no line above says that baselines were saved, none were.`;

// ---------------------------------------------------------------------------
// Config Builder (merges CLI opts with config file)
// ---------------------------------------------------------------------------

function oneOf(flag: string, value: unknown, allowed: readonly string[]): void {
  if (value === undefined || allowed.includes(value as string)) return;
  const names = allowed.map((name) => `"${name}"`).join(' or ');
  throw new SetupError(`Invalid ${flag} value "${String(value)}": expected ${names}`);
}

function wholeNumber(flag: string, value: unknown, min = 1): number | undefined {
  if (value === undefined) return undefined;
  if (/^\d+$/.test(String(value).trim()) && Number(value) >= min) return Number(value);
  throw new SetupError(`Invalid ${flag} value "${String(value)}": expected a whole number of ${min} or more`);
}

/** The ratio of `--threshold`, with a warning when somebody may have meant a percentage. */
function thresholdOf(raw: string, unless = ''): number {
  const { ratio, legacyPercentage } = parseThresholdRatio(raw);
  if (legacyPercentage) logger.warn(`Threshold percentage syntax (${raw}) is deprecated; use the ratio ${ratio}.`);
  // Its help said "percentage (0-100)" in version 0.2.2.
  else if (ratio >= 0.5) logger.warn(`--threshold ${raw} lets ${Number((ratio * 100).toPrecision(6))}% of a page change${unless}. For ${ratio}%, write ${Number((ratio / 100).toPrecision(6))}.`);
  return ratio;
}

export async function buildConfig(
  opts: Record<string, unknown>,
): Promise<FrontguardConfig> {
  // A misspelled choice must not run something else.
  oneOf('--mode', opts.mode, ['compare', 'judge']);
  oneOf('--output', opts.output, ['console', 'json']);

  // The config is not to blame for these. There may be none.
  if (opts.url && !isHttpUrl(String(opts.url))) {
    throw new SetupError(`Invalid --url value "${String(opts.url)}": expected a full address, such as https://example.com`);
  }
  for (const browser of opts.browsers ? String(opts.browsers).replace(/,\s*$/, '').split(',') : []) {
    oneOf('--browsers', browser.trim(), ['chromium', 'firefox', 'webkit']);
  }

  // Load base config from file (or defaults). A finished report can replace an absent one too.
  let config = await loadConfigOr(opts.config as string | undefined, ((opts.url || opts.previewUrl) as string | undefined) || (opts.hasReport ? 'http://localhost:3000' : undefined));

  // Merge CLI overrides

  const pages = typeof opts.routes === 'string' && opts.routes
    ? opts.routes.split(',').map((r) => r.trim()).filter(Boolean)
    : undefined;
  const previewUrl = typeof opts.previewUrl === 'string' ? opts.previewUrl : '';
  const url = typeof opts.url === 'string' && opts.url ? opts.url : previewUrl;
  if (url && (url === opts.url || !comparedRunner(pages ? { ...config, routes: pages } : config))) {
    // Unlike --url, a preview is another copy of the app in the config, so the page is at the same place in it.
    config = atAddress(config, url === opts.url ? url : inPreview(url, config.baseUrl));
    config.explicitBaseUrl = true;
  } else if (url) {
    logger.info(`Not using the preview at ${url}: your config compares stories, and those are at ${comparedAddress(config)}`);
  }

  if (pages) {
    const listed = config.routes ?? [];
    const picked = pages.flatMap((page): { entry: RouteEntry; name?: string }[] => {
      // The settings of a page belong to its baseline, so picking the page keeps them.
      const entries = entriesNamed(listed, page, config.baseUrl);
      return entries.length > 0 ? entries : [{ entry: page }];
    });
    config.routes = picked.map(({ entry }) => entry);
    config.somePages = true;
    config.unlisted = picked.flatMap(({ entry, name }) => (name === undefined && typeof entry === 'string' ? [entry] : []));
    const wrong = config.unlisted.find((entry) => !entry.startsWith('/'));
    if (wrong) throw new SetupError(`Invalid --routes value "${wrong}": expected a path, such as /pricing`);
    const names = routeNames(config.routes, config.baseUrl);
    if (picked.some(({ name }, i) => name !== undefined && name !== names[i])) {
      throw new SetupError('Only a token tells some of these pages apart, so --routes cannot pick one of them. List all of them.');
    }
  }

  // Stories have an address of their own, which wins over baseUrl.
  const runner = config.explicitBaseUrl ? comparedRunner(config) : null;
  if (runner && config[runner]?.url) config[runner].url = config.baseUrl;

  if (opts.viewports && typeof opts.viewports === 'string') {
    const rawViewports = opts.viewports
      .split(',')
      .map((v: string) => v.trim())
      .filter(Boolean);
    const parsedViewports = rawViewports.map((v: string) => (/^\d+$/.test(v) ? Number(v) : NaN));
    if (parsedViewports.length === 0 || parsedViewports.some((v: number) => !Number.isInteger(v) || v <= 0)) {
      throw new SetupError(`Invalid --viewports value "${opts.viewports}": expected comma-separated positive integers`);
    }
    config.viewports = parsedViewports;
  }

  if (opts.browsers && typeof opts.browsers === 'string') {
    config.browsers = opts.browsers
      .split(',')
      .map((b: string) => b.trim())
      .filter(Boolean) as BrowserEngine[];
  }

  if (opts.threshold && typeof opts.threshold === 'string') {
    config.threshold = thresholdOf(opts.threshold, ', unless the change is packed into one spot');
  }

  if (opts.generateFixes) {
    config.generateFixes = true;
  }

  if (opts.verifyFixes) {
    config.generateFixes = true; // verification implies generation
    config.verifyFixes = true;
  }
  // A save makes no fixes, so there a setting in the config says nothing.
  if ((opts.generateFixes || opts.verifyFixes || (opts.isRun && (config.generateFixes || config.verifyFixes))) && !config.ai) {
    logger.warn('No fixes: they need a model. Add ai with a provider to your config, such as ai: { provider: "anthropic" }.');
  }

  if (opts.fixSandbox !== undefined) {
    if (opts.fixSandbox !== 'local' && opts.fixSandbox !== 'daytona') {
      throw new SetupError(`Invalid --fix-sandbox value "${String(opts.fixSandbox)}": expected "local" or "daytona"`);
    }
    config.fixSandbox = opts.fixSandbox;
  }

  if (opts.redactSensitive === true) {
    // Selectors in the config come on top of what is found without them.
    config.redactSensitive ||= true;
  }

  if (opts.waitForStability === true) {
    config.waitForStability ||= true;
  }

  if (opts.colorScheme !== undefined) {
    if (opts.colorScheme !== 'light' && opts.colorScheme !== 'dark') {
      throw new SetupError(`Invalid --color-scheme value "${String(opts.colorScheme)}": expected "light" or "dark"`);
    }
    config.colorScheme = opts.colorScheme;
    if (Object.values(config.modes ?? {}).some((mode) => mode.colorScheme)) {
      logger.warn(`--color-scheme ${opts.colorScheme} changes nothing where a mode of your config sets a color scheme.`);
    }
  }

  if (opts.freezeTime !== undefined && opts.freezeTime !== false) {
    if (opts.freezeTime === true || typeof opts.freezeTime === 'number') {
      config.freezeTime = opts.freezeTime;
    } else if (typeof opts.freezeTime === 'string') {
      const trimmed = opts.freezeTime.trim();
      const isNumber = /^\d+$/.test(trimmed);
      if (!isNumber && Number.isNaN(Date.parse(trimmed))) {
        throw new SetupError(`Invalid --freeze-time value "${opts.freezeTime}": expected a date, such as 2025-01-01, or milliseconds since 1970`);
      }
      config.freezeTime = isNumber ? Number(trimmed) : trimmed;
    }
  }

  if (opts.seedRandom !== undefined && opts.seedRandom !== false) {
    if (opts.seedRandom === true || typeof opts.seedRandom === 'number') {
      config.seedRandom = opts.seedRandom;
    } else if (typeof opts.seedRandom === 'string') {
      const num = Number(opts.seedRandom.trim());
      if (Number.isNaN(num)) logger.warn(`--seed-random "${opts.seedRandom}" is not a number. The default seed is used.`);
      config.seedRandom = Number.isNaN(num) ? true : num;
    }
  }

  if (opts.onlyChanged === true) config.onlyChanged = true;
  if (opts.allRoutes === true) config.includeAllRoutes = true;

  if (opts.blockUrls !== undefined) {
    if (Array.isArray(opts.blockUrls)) {
      config.blockUrls = (opts.blockUrls as string[])
        .flatMap((s) => String(s).split(','))
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (typeof opts.blockUrls === 'string') {
      config.blockUrls = opts.blockUrls
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }

  // Validate baseUrl is set
  if (!config.baseUrl) {
    throw new SetupError(
      'No base URL. Set baseUrl in your config, or pass it with --url http://localhost:3000',
    );
  }

  // Re-validate the merged config (catches invalid CLI overrides like --browsers, --url, --routes)
  const validated = configSchema.safeParse(config);
  if (!validated.success) throw configError(validated.error);
  config = validated.data as FrontguardConfig;

  // Schema validation ran on the file. Overrides can still collide.
  const collision = duplicateBaselineKeyMessage(config);
  if (collision) {
    throw new SetupError(`Invalid Frontguard config: ${collision}`);
  }

  return config;
}

// ---------------------------------------------------------------------------
// Error Handling
// ---------------------------------------------------------------------------

async function undoBaselines(configPath?: string): Promise<void> {
  const config = await loadConfig(configPath).catch((err: unknown) => {
    // Without a config there is no `project` either.
    if (!configPath && err instanceof Error && err.message.startsWith('No Frontguard config found.')) return undefined;
    throw err;
  });
  const { undoLastBaselines } = await loadPruneBaselines();
  const undone = await undoLastBaselines(process.cwd(), undefined, config?.project);
  if (!undone) {
    logger.info('There is no saved baseline to take back.');
    return;
  }
  const shown = undone.files.filter((file) => file.endsWith('.png'));
  const gone = new Set(undone.removed);
  const removed = shown.filter((file) => gone.has(file)).length;
  const what = [
    removed < shown.length && `${plural(shown.length - removed, 'screenshot')} changed back`,
    removed > 0 && `${plural(removed, 'screenshot')} removed, because that save had added ${removed === 1 ? 'it' : 'them'}`,
  ].filter(Boolean).join(', ');
  logger.info(`Took back “${undone.subject}” of ${undone.date}${what ? `. ${what}:` : '.'}`);
  for (const file of shown.slice(0, 10)) logger.info(`  ${file}${gone.has(file) ? ' (removed)' : ''}`);
  if (shown.length > 10) logger.info(`  and ${shown.length - 10} more`);
  logger.info(`${beforePush(undefined, '  ')}If you had shared them, share this too: ${pushCommand()}`);
}

function formatFatalError(err: unknown): string {
  const error = err instanceof Error ? err : new Error(String(err));
  const debug = process.env.FRONTGUARD_DEBUG === '1' || process.env.DEBUG;
  const lines = redact(debug ? error.message : withoutLogs(error.message)).split('\n');
  if (debug) {
    lines.push('', ...redact(error.stack ?? '(no stack)').split('\n'));
    for (let { cause } = error; cause instanceof Error; { cause } = cause) lines.push(...redact(`Caused by ${cause.stack ?? cause.message}`).split('\n'));
  } else if (!('isSetup' in error)) {
    lines.push('Set FRONTGUARD_DEBUG=1 for the full stack trace.');
  }
  return lines.join('\n    ');
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

export async function main(argv?: string[]): Promise<number> {
  // --docker short-circuit: when present, re-execute the CLI inside the
  // pinned render image and skip the entire local code path. Done before
  // commander parses so we don't pay for config loading or plugin init.
  const dockerExit = await maybeRunInDocker(argv ?? process.argv);
  if (dockerExit !== null) {
    return dockerExit;
  }

  // See https://no-color.org. Chalk knows the option by itself, but not the variable.
  if (process.env.NO_COLOR || argv?.includes('--no-color')) chalk.level = 0;

  // Set before the commands are added, because they copy it.
  const program = new Command().exitOverride();

  program
    .name('frontguard')
    .description('Local visual regression testing with reviewed git baselines and optional model-assisted analysis')
    .version(VERSION)
    .option('--no-telemetry', 'Disable anonymous usage telemetry')
    .option('--no-color', 'Print without colors, as NO_COLOR=1 does')
    .hook('preAction', (_program, command) => {
      // Without the value, something else would be checked than what was asked for.
      const empty = command.options.find((option) => [command.getOptionValue(option.attributeName())].flat().includes(''));
      if (!empty) return;
      const reason = `${empty.long} is empty. If its value comes from a variable, that one is not set.`;
      // A run has to say so on the pull request too.
      if (command.name() !== 'run') command.error(reason);
      process.env.FRONTGUARD_REFUSED = reason;
    });

  /** Reads `telemetry` from config if present; fails closed to `false` on unreadable config. */
  const readTelemetryConfig = async (configPath?: string): Promise<boolean | undefined> => {
    try {
      return (await loadConfig(configPath)).telemetry;
    } catch (err) {
      if (!configPath && err instanceof Error && err.message.startsWith('No Frontguard config found.')) {
        return undefined;
      }
      return false;
    }
  };

  /** Helper: emit a telemetry event, honoring --no-telemetry and config. */
  const emitTelemetry = async (
    event: TelemetryEvent,
    configEnabled?: boolean,
  ): Promise<void> => {
    // Commander stores --no-telemetry as opts.telemetry === false.
    const optOutFlag = program.opts().telemetry === false;
    if (!isTelemetryEnabled({ optOutFlag, configEnabled })) return;
    await sendTelemetry(event, { enabled: true });
  };

  // Track the exit code from command actions
  let exitCode = 0;

  // ---------------------------------------------------------------------------
  // Command: run (default)
  // ---------------------------------------------------------------------------

  program
    .command('run', { isDefault: true })
    .description('Run visual regression tests')
    .option('-u, --url <url>', 'Base URL to test')
    .option('-r, --routes <routes>', 'Comma-separated routes')
    .option('-v, --viewports <vp>', 'Comma-separated viewport widths')
    .option('-b, --browsers <br>', 'Comma-separated browsers')
    .option('-c, --config <path>', 'Config file path')
    .option('-o, --output <format>', 'Output format: console, json', 'console')
    .option('-t, --threshold <ratio>', 'Changed-pixel ratio from 0 to 1 (0.01 = 1%)')
    .option('--verbose', 'Also print what each stage is doing')
    .option('--debug', 'Debug output')
    .option('--update-baselines', 'Accept current screenshots as new baselines')
    .addOption(new Option('--preview-url <url>', 'Address of a preview of the app. Unlike --url, it does not replace the address of stories').hideHelp())
    .option('--only-changed', 'Skip pages that your changed files do not seem to reach. Faster, but it can miss a change')
    .option('--all-routes', 'Check every page. This is the default, and wins over --only-changed and onlyChanged')
    .option(
      '--confirm-baselines',
      'Needed with --update-baselines: you have looked at the changes and want to keep them. An agent must not set this by itself.',
    )
    .option('--generate-fixes', 'Generate AI-powered CSS fixes for regressions (requires AI)')
    .option('--verify-fixes', 'Verify generated fixes in a sandbox (implies --generate-fixes)')
    .option('--fix-sandbox <kind>', 'Sandbox for fix verification: local or daytona')
    .option('--mode <mode>', 'Run mode: compare (baseline diff) or judge (AI design eval, beta)', 'compare')
    .option('--experimental', 'Enable experimental features (required for --mode judge)')
    .option('--redact-sensitive', 'Mask password/credit-card/sensitive inputs before screenshot capture')
    .option('--wait-for-stability', 'Wait for consecutive frames to converge before screenshot capture')
    .option('--color-scheme <scheme>', 'Emulate light or dark. Same baseline file; warns if the stored scheme differs')
    .option('--freeze-time [timestamp]', 'Freeze browser clock (Date/Date.now) to a fixed timestamp or ISO date')
    .option('--seed-random [seed]', 'Seed Math.random() with a deterministic PRNG (default seed: 42)')
    .option('--block-urls <patterns...>', 'Block noisy third-party URLs (glob or substring patterns)')
    .option(
      '--docker',
      'Run inside the repository-source renderer image (not published; build recipe: https://frontguard.dev/docs/cross-os-rendering)',
    )
    .action(async (opts) => {
      const writeBlock = baselineWriteBlockReason({
        writing: opts.updateBaselines === true,
        confirmBaselines: opts.confirmBaselines === true,
        judgeMode: opts.mode === 'judge',
        command: 'run --update-baselines',
      });
      if (writeBlock) {
        logger.error(writeBlock);
        exitCode = 2;
        return;
      }

      // Failure telemetry stays disabled until a config has validated. This
      // prevents an unreadable `telemetry: false` config from leaking an event.
      let telemetryConfig: boolean | undefined = false;
      try {
        // The Action refused one of its inputs, or an option is empty. The run ends here, so that the pull request hears of it.
        if (process.env.FRONTGUARD_REFUSED) throw new SetupError(process.env.FRONTGUARD_REFUSED);

        // Set log level
        if (opts.debug) {
          setLogLevel('debug');
        } else if (opts.verbose) {
          setVerbose(true);
        }

        const rp = await createReporter(opts.output);
        // Standard output is only the JSON, also when the config or a plugin prints something.
        if (opts.output === 'json') console.log = console.info = console.error;

        // Load and merge config
        const config = await buildConfig({ ...opts, isRun: !opts.updateBaselines });
        telemetryConfig = config.telemetry;

        // Update baselines mode
        if (opts.updateBaselines) {
          await stoppable(STOPPED_SAVE, () => updateBaselines(config, new HTMLReporter(rp)));
          if (opts.output === 'json') {
            logger.info(`Baselines saved. ${arePushedByAction() ? 'The Action pushes them next.' : `${beforePush(undefined, '  ')}Share them with CI: ${pushCommand()}`}`);
          }
          exitCode = 0;
          return;
        }

        // Model-as-judge mode (Task 8.4, experimental)
        if (opts.mode === 'judge') {
          if (!opts.experimental) {
            logger.error(
              '⚠️  Judge mode is experimental. Re-run with --experimental to enable it:\n' +
                `    ${CLI_COMMAND} run --mode judge --experimental`,
            );
            exitCode = 2;
            return;
          }
          if (!config.ai) {
            logger.error(
              'Judge mode requires AI configuration. Add an `ai` block to your config ' +
                '(provider + model) and set the matching API key env var.',
            );
            exitCode = 2;
            return;
          }
          logger.warn(
            'Judge mode (experimental): model notes are advisory and do not change the exit code. ' +
              'Pixel comparison is the only pass/fail path. This mode does not read baselines.',
          );
          const judgeResult = await stoppable(STOPPED, () => runJudgePipeline(config, rp));
          const js = judgeResult.summary;
          const judgements = judgeResult.judgements ?? [];
          const withNotes = judgements.filter(
            (judgement) => !judgement.error && !judgement.skipped && judgement.issues.length > 0,
          ).length;
          const withoutNotes = judgements.filter(
            (judgement) => !judgement.error && !judgement.skipped && judgement.issues.length === 0,
          ).length;
          const skipped = judgements.filter((judgement) => judgement.skipped).length;
          logger.info('');
          logger.info(rule());
          logger.info(
            `Judge notes: ${js.total} reviewed, ${withoutNotes} without notes, ` +
              `${withNotes} with notes, ${js.errors} errors` +
              (skipped > 0 ? `, ${skipped} skipped (ai.maxCalls)` : ''),
          );
          logger.info(rule());
          exitCode = comparisonExitCode(js);
          if (exitCode === 2) {
            logger.error('Design evaluation could not complete');
          } else {
            logger.info('Model notes are advisory and do not change the exit code.');
          }
          return;
        }

        // Run the pipeline
        logger.info(`Running Frontguard against ${comparedAddress(config)}`);
        const result = await stoppable(STOPPED_RUN, () => runPipeline(config, new HTMLReporter(rp)));

        const { summary } = result;
        // The console reporter has already printed the results. With JSON on
        // stdout, a person reading the log only has stderr, so say it there.
        const summarise = opts.output === 'json';
        if (summarise) {
          logger.info(
            `Results: ${summary.total} tested, ` +
              `${summary.passed} passed, ` +
              `${summary.regressions} regressions, ` +
              `${summary.warnings} warnings, ` +
              `${summary.newPages} new, ` +
              `${summary.errors} errors in ${result.timing.total}ms`,
          );
          logger.info(`Report: ${config.outputDir}/report.html`);
          const cut = cutPagesNote(result);
          if (cut) logger.warn(cut);
        }

        // Exit code
        exitCode = resultExitCode(result);
        if (result.fingerprintCheck?.strictFailure) {
          logger.error(`${verdict(result)}. Your config has fingerprint: 'strict', so this run does not count.`);
        } else if (result.accessibilityFailure && summary.errors === 0) {
          logger.error(result.accessibilityFailure);
        } else if (exitCode === 2) {
          const reason = summarise ? sharedError(result) : undefined;
          logger.error(reason?.replace(/\n/g, '\n    ') ?? 'Visual comparison could not complete');
        } else if (summary.regressions + summary.newPages > 0) {
          if (summarise) {
            logger.error(`${verdict(result)}. Compare each one in the report.`);
            const how = isCi() || fromAnotherSystem(result) ? approveInCiUrl(result) : `${CLI_COMMAND} review --confirm-baselines`;
            logger.info(`If a change is right, save it as the baseline: ${how}`);
          }
        } else if (result.perfBudgetFailed) {
          logger.error('Performance budget(s) exceeded');
        } else if (summarise) {
          logger.info('No regressions detected');
        }

        // Anonymous telemetry (opt-in).
        await emitTelemetry(
          {
            command: 'run',
            version: VERSION,
            routes: new Set(result.diffs.map((d) => d.route.path)).size,
            regressions: summary.regressions,
            aiProvider: config.ai?.provider ?? 'none',
            antiFlake: (config.antiFlakeRenders ?? 1) > 1,
            durationMs: result.timing.total,
          },
          config.telemetry,
        );
      } catch (err) {
        logger.error(formatFatalError(err));
        exitCode = 2;
        if (opts.mode !== 'judge' && !(err as { isReported?: boolean }).isReported) await reportFailure(formatFatalError(err).replace(/\n {4}/g, '\n'));
        await emitTelemetry(
          {
            command: 'run',
            version: VERSION,
            errorType: err instanceof Error ? err.name : 'UnknownError',
          },
          telemetryConfig,
        );
      }
    });

  // ---------------------------------------------------------------------------
  // Command: init
  // ---------------------------------------------------------------------------

  program
    .command('init')
    .description('Generate a starter Frontguard config file')
    .option('--format <format>', 'Config format: ts, js, json', 'ts')
    .option('-y, --yes', 'Skip prompts and use defaults (CI-friendly)')
    .option('--ci', 'Also generate a GitHub Actions workflow in .github/workflows')
    .option('--storybook', 'Force-emit a Storybook-aware config (auto-detected when .storybook/main.* exists)')
    .option('--no-storybook', 'Skip Storybook scaffolding even when .storybook/main.* is present')
    .option('--storybook-url <url>', 'Address of your Storybook, also when it is not found. Without it, the port in your storybook script, or else 6006')
    .action(async (opts) => {
      try {
        oneOf('--format', opts.format, ['ts', 'js', 'json']);
        const { runInit } = await loadInit();
        const result = await runInit({
          cwd: process.cwd(),
          format: opts.format as 'ts' | 'js' | 'json',
          yes: opts.yes as boolean | undefined,
          ci: opts.ci as boolean | undefined,
          storybook: opts.storybook as boolean | undefined,
          noStorybook: opts.storybook === false ? true : undefined,
          storybookUrl: opts.storybookUrl as string | undefined,
        });
        if (result.exitCode !== 0) {
          exitCode = result.exitCode;
          return;
        }
        await emitTelemetry({ command: 'init', version: VERSION }, await readTelemetryConfig());
      } catch (err) {
        logger.error(formatFatalError(err));
        exitCode = 2;
      }
    });

  // ---------------------------------------------------------------------------
  // Command: update-baselines
  // ---------------------------------------------------------------------------

  program
    .command('update-baselines')
    .description('Accept current screenshots as new baselines')
    .option(
      '--confirm-baselines',
      'Needed to save: you have looked at the pages and want to keep them. An agent must not set this by itself.',
    )
    .option('--undo', 'Take back the last save. Run it again to go one save further back.')
    .option('--mode <mode>', 'Run mode. judge cannot be combined with a baseline write.')
    .option('-u, --url <url>', 'Base URL to test')
    .option('-r, --routes <routes>', 'Comma-separated routes')
    .option('-v, --viewports <vp>', 'Comma-separated viewport widths')
    .option('-b, --browsers <br>', 'Comma-separated browsers')
    .option('-c, --config <path>', 'Config file path')
    .option('--all-routes', 'Save every page. This is always so')
    .option('--docker', 'Run inside the repository-source renderer image')
    .option('--redact-sensitive', 'Mask password/credit-card/sensitive inputs before screenshot capture')
    .option('--wait-for-stability', 'Wait for consecutive frames to converge before screenshot capture')
    .option('--color-scheme <scheme>', 'Emulate light or dark. Same baseline file; warns if the stored scheme differs')
    .option('--freeze-time [timestamp]', 'Freeze browser clock (Date/Date.now) to a fixed timestamp or ISO date')
    .option('--seed-random [seed]', 'Seed Math.random() with a deterministic PRNG (default seed: 42)')
    .option('--block-urls <patterns...>', 'Block noisy third-party URLs (glob or substring patterns)')
    .option('--verbose', 'Also print what each stage is doing')
    .option('--debug', 'Debug output')
    .action(async (opts) => {
      const part = opts.undo && ['routes', 'viewports', 'browsers'].find((name) => opts[name]);
      const writeBlock = !part && baselineWriteBlockReason({
        writing: true,
        confirmBaselines: opts.confirmBaselines === true,
        judgeMode: opts.mode === 'judge',
        command: opts.undo ? 'update-baselines --undo' : 'update-baselines',
      });
      if (writeBlock) {
        logger.error(writeBlock);
        exitCode = 2;
        return;
      }

      try {
        if (opts.debug) {
          setLogLevel('debug');
        } else if (opts.verbose) {
          setVerbose(true);
        }

        if (opts.undo) {
          if (part) throw new SetupError(`--undo takes back the whole last save. It does not work with --${part}`);
          await undoBaselines(opts.config);
          exitCode = 0;
          return;
        }

        const config = await buildConfig(opts);
        // Write the report too, so there is a way to look at what was just accepted.
        await stoppable(STOPPED_SAVE, () => updateBaselines(config, new HTMLReporter(new ConsoleReporter())));
        exitCode = 0;
      } catch (err) {
        logger.error(formatFatalError(err));
        exitCode = 2;
      }
    });

  // ---------------------------------------------------------------------------
  // Command: review
  // ---------------------------------------------------------------------------

  program
    .command('review')
    .description('Save changes from the last report as the new baselines, one at a time')
    .option('--confirm-baselines', 'Required. It says that a person looked at the screenshots')
    .option('--filter <routes>', 'Save only these pages, comma separated, without asking')
    .option('--all', 'Save everything in the report, without asking')
    .option('--from <dir>', 'Use a report from CI. Works only with the same system and browser as CI')
    .option('--mode <mode>', 'Run mode. judge cannot be combined with a baseline write.')
    .option('-c, --config <path>', 'Config file path')
    .action(async (opts) => {
      try {
        const { reviewCli } = await loadReview();
        exitCode = await reviewCli(opts, buildConfig);
      } catch (err) {
        logger.error(formatFatalError(err));
        exitCode = 2;
      }
    });

  // ---------------------------------------------------------------------------
  // Command: prune-baselines
  // ---------------------------------------------------------------------------

  program
    .command('prune-baselines')
    .description(
      'Remove baseline shots the full config no longer declares, or whose pages answer 404, and drop orphan history that is not a merge-base ancestor. Dry run unless --apply is set.',
    )
    .option('--apply', 'Rewrite frontguard-baselines. The default prints the plan and writes nothing.')
    .option('-c, --config <path>', 'Config file path')
    .option('--confirm-gone', 'A person checked that the pages are gone on purpose. Needed without routes in the config when most pages are gone, and when it is not known whether they are of another branch')
    .option('-u, --url <url>', 'Address of your app. Without routes in the config, it is asked which pages are gone')
    .option('-r, --routes <routes>', 'Refused. A route filter does not see every baseline.')
    .option('--shard <shard>', 'Refused. A shard does not see every baseline.')
    .action(async (opts: { apply?: boolean; confirmGone?: boolean; config?: string; url?: string; routes?: string; shard?: string }) => {
      try {
        const { runPruneBaselines } = await loadPruneBaselines();
        exitCode = await runPruneBaselines({
          cwd: process.cwd(),
          apply: opts.apply === true,
          confirmGone: opts.confirmGone === true,
          configPath: opts.config,
          ...(opts.url ? { url: opts.url } : {}),
          routesFlag: opts.routes,
          shardFlag: opts.shard,
        });
      } catch (err) {
        logger.error(formatFatalError(err));
        exitCode = 2;
      }
    });

  // ---------------------------------------------------------------------------
  // Command: ignores
  // ---------------------------------------------------------------------------

  program
    .command('ignores')
    .description(
      'List ignore rules older than --older-than days, and the shots they cover. Does not remove a rule.',
    )
    .option('--older-than <days>', 'List rules strictly older than this many days', '90')
    .option('-c, --config <path>', 'Config file path')
    .action(async (opts: { olderThan: string; config?: string }) => {
      const rawDays = opts.olderThan.trim();
      if (!/^\d+$/.test(rawDays)) {
        logger.error('--older-than must be a whole number of days');
        exitCode = 2;
        return;
      }
      const days = Number(rawDays);
      try {
        const config = await loadConfig(opts.config);
        const text = formatAgedIgnores(collectAgedIgnores(config, days, new Date()), days);
        logger.info(text);
        exitCode = 0;
      } catch (err) {
        logger.error(formatFatalError(err));
        exitCode = 2;
      }
    });

  // ---------------------------------------------------------------------------
  // Command: doctor
  // ---------------------------------------------------------------------------

  program
    .command('doctor')
    .description('Diagnose environment readiness (Node, Playwright, browsers, config, git)')
    .action(async () => {
      try {
        const { runDoctor } = await loadDoctor();
        exitCode = await runDoctor(process.cwd());
        await emitTelemetry({ command: 'doctor', version: VERSION }, await readTelemetryConfig());
      } catch (err) {
        logger.error(formatFatalError(err));
        exitCode = 2;
      }
    });

  // ---------------------------------------------------------------------------
  // Command: monitor (Task 7.3) — run checks against live production URLs
  // ---------------------------------------------------------------------------

  program
    .command('monitor')
    .description('Monitor live production URLs for visual regressions')
    .option('-u, --url <urls>', 'Comma-separated URLs to monitor (overrides config)')
    .option('-c, --config <path>', 'Config file path')
    .option('-t, --threshold <ratio>', 'Alert threshold ratio from 0 to 1 (default: 0.05, or the threshold of the --config file)')
    .option('--webhook <url>', 'Address that receives alerts as JSON. Slack needs an adapter')
    .option('--history-dir <dir>', 'Directory to store run history', '.frontguard/monitor-history')
    .option('--interval <minutes>', 'Run repeatedly every N minutes (daemon mode)')
    .option('--watch', 'Continuously poll (local dev). Use --interval to set the period (default 1m)')
    .option('--history', 'Show recent stored monitoring history and exit (no checks run)')
    .option('--limit <n>', 'Number of history rows to show with --history', '20')
    .option('--once', 'Run a single check and exit (default)')
    .option('--verbose', 'Also print what each stage is doing')
    .option('--debug', 'Debug output')
    .action(async (opts) => {
      try {
        if (opts.debug) setLogLevel('debug');
        else if (opts.verbose) setVerbose(true);

        const limit = wholeNumber('--limit', opts.limit) ?? 20;
        let telemetryConfig: boolean | undefined;

        // ----- --history: print stored history and exit (no checks) -----
        if (opts.history) {
          const historyDir = opts.historyDir as string;
          const records = readRecentHistory(historyDir, limit);
          logger.info(`Recent monitoring history (${historyDir}):`);
          // Print the table to stdout so it can be piped/captured cleanly.
          console.log(formatHistoryTable(records));
          telemetryConfig = await readTelemetryConfig(opts.config as string | undefined);
          await emitTelemetry({ command: 'monitor', version: VERSION }, telemetryConfig);
          exitCode = 0;
          return;
        }

        const intervalMin = wholeNumber('--interval', opts.interval, 0) || undefined; // 0 runs once
        const urls = typeof opts.url === 'string'
          ? opts.url.split(',').map((u: string) => u.trim()).filter(Boolean)
          : undefined;

        if (opts.webhook && !isHttpUrl(opts.webhook as string)) {
          throw new SetupError('Invalid --webhook value: expected a full address, such as https://example.com/alerts');
        }
        const ownThreshold = typeof opts.threshold === 'string' ? thresholdOf(opts.threshold) : undefined;

        const runOnce = async (): Promise<number> => {
          const config = await buildConfig({ ...opts, threshold: undefined, url: urls?.[0] ?? opts.url });
          telemetryConfig = config.telemetry;
          // A config that is passed by name brings its own limit.
          const alertThreshold = ownThreshold ?? (opts.config ? config.threshold : 0.05);
          const ownLimits = ownThreshold === undefined && Boolean(opts.config);
          const monitorUrls = urls ?? resolveMonitorRoutes(config.routes, config.baseUrl).map((entry) =>
            typeof entry === 'string' || ownLimits ? entry : { ...entry, threshold: undefined });

          const monitorPlugin = createMonitorPlugin({
            urls: monitorUrls,
            alertThreshold,
            alerts: opts.webhook ? { webhook: opts.webhook as string } : undefined,
            historyDir: opts.historyDir as string,
          });
          config.threshold = alertThreshold;
          // A page can break without a change in this project.
          config.includeAllRoutes = true;
          config.plugins = [
            ...(config.plugins ?? []),
            monitorPlugin,
            { name: 'alert-threshold', afterCompare: (diffs) => applyAlertThreshold(diffs, alertThreshold) },
          ];

          // `review` reads the report, and is how a monitored page gets its first baseline.
          const rp = new HTMLReporter(new ConsoleReporter());
          logger.info(`Monitoring ${plural(monitorUrls.length, 'URL')}…`);
          const result = await stoppable(`${STOPPED_RUN} No alert was sent.`, () => runPipeline(config, rp));
          const monitorExit = resultExitCode(result);
          if (monitorExit === 2) {
            logger.error(result.accessibilityFailure ?? 'Monitoring comparison could not complete');
          } else if (monitorExit === 0 && result.diffs.some(({ status, design }) => status === 'changed' && !design)) {
            logger.info('No alert: every change is within the limit.');
          }
          return monitorExit;
        };

        // --watch enters a continuous polling loop. When --interval is also
        // given it sets the watch period; otherwise default to 1 minute.
        const isLoop = intervalMin !== undefined || Boolean(opts.watch);

        if (isLoop) {
          const periodMin = intervalMin ?? 1;
          const intervalMs = periodMin * 60_000;
          const mode = opts.watch ? 'watch' : 'daemon';
          logger.info(
            `Starting monitor ${mode} (every ${periodMin}m). Press Ctrl+C to stop.`,
          );

          const ct = createPollingController();
          let isChecking = false;

          // ----- Graceful shutdown on SIGINT/SIGTERM -----
          const onSignal = (signal: NodeJS.Signals): void => {
            // During a check, the check ends the process.
            if (isChecking) return;
            logger.newline();
            logger.debug(`Received ${signal}`);
            ct.stop();
          };
          const sigintHandler = (): void => onSignal('SIGINT');
          const sigtermHandler = (): void => onSignal('SIGTERM');
          process.on('SIGINT', sigintHandler);
          process.on('SIGTERM', sigtermHandler);

          try {
            await runPollingLoop(ct, {
              intervalMs,
              iterate: async () => {
                isChecking = true;
                await runOnce().finally(() => { isChecking = false; });
              },
              onError: (err) =>
                logger.error(
                  `Monitor run failed: ${err instanceof Error ? err.message : String(err)}`,
                ),
            });
          } finally {
            process.removeListener('SIGINT', sigintHandler);
            process.removeListener('SIGTERM', sigtermHandler);
          }

          logger.info('Monitor stopped.');
          exitCode = 0;
        } else {
          exitCode = await runOnce();
        }

        await emitTelemetry({ command: 'monitor', version: VERSION }, telemetryConfig);
      } catch (err) {
        logger.error(formatFatalError(err));
        exitCode = 2;
      }
    });

  // ---------------------------------------------------------------------------
  // Commands: accept-fix / reject-fix / export-patterns (Task 4.4)
  // ---------------------------------------------------------------------------

  const withPatternDB = async (fn: (db: FixPatternDB) => number): Promise<void> => {
    const db = new FixPatternDB();
    const ok = await db.open();
    if (!ok) {
      logger.error(
        'Fix-pattern database is unavailable. Install the optional dependency: npm install better-sqlite3',
      );
      exitCode = 2;
      return;
    }
    try {
      exitCode = fn(db);
    } finally {
      db.close();
    }
  };

  const judgeFix = (id: string, accepted: boolean): Promise<void> =>
    withPatternDB((db) => {
      const ids = db.matchIds(id);
      if (ids.length !== 1) {
        logger.error(
          ids.length > 1
            ? `More than one suggested fix starts with ${id}. Type more of its name.`
            : `There is no suggested fix ${id}. The report names each one, and export-patterns lists them all.`,
        );
        return 1;
      }
      db.setAccepted(ids[0]!, accepted);
      logger.info(`Recorded fix ${id} as ${accepted ? 'good' : 'bad'}.`);
      return 0;
    });

  program
    .command('accept-fix <id>')
    .description('Record a suggested fix as good. The report shows the id')
    .action((id: string) => judgeFix(id, true));

  program
    .command('reject-fix <id>')
    .description('Record a suggested fix as bad. The report shows the id')
    .action((id: string) => judgeFix(id, false));

  program
    .command('export-patterns')
    .description('Export the local fix-pattern database as JSON (shareable)')
    .option('-o, --output <path>', 'Write JSON to a file instead of stdout')
    .action(async (opts: { output?: string }) => {
      await withPatternDB((db) => {
        const patterns = db.exportAll();
        const json = JSON.stringify({ version: 1, patterns }, null, 2);
        if (opts.output) {
          writeFileSync(opts.output, json, 'utf8');
          logger.info(`Exported ${patterns.length} pattern(s) to ${opts.output}`);
        } else {
          process.stdout.write(json + '\n');
        }
        return 0;
      });
    });

  // ---------------------------------------------------------------------------
  // Command: plugin (Task 8.5) — install / list / uninstall marketplace plugins
  // ---------------------------------------------------------------------------

  const pluginCmd = program
    .command('plugin')
    .description('Manage Frontguard plugins from the npm registry');

  pluginCmd
    .command('install <name>')
    .alias('add')
    .description('Install a Frontguard plugin (e.g. "slack" → frontguard-plugin-slack)')
    .action(async (name: string) => {
      try {
        const pm = detectPackageManager();
        const target = resolvePackageName(name);
        logger.info(`Installing ${target} with ${pm}…`);
        const { packageName } = await installPlugin(name, { pm });
        logger.info(`Installed ${packageName}`);
        logger.info(
          `Add it to your config:\n` +
            `  import plugin from '${packageName}';\n` +
            `  export default { plugins: [plugin()] };`,
        );
        exitCode = 0;
        await emitTelemetry(
          { command: 'plugin-install', version: VERSION },
          await readTelemetryConfig(),
        );
      } catch (err) {
        logger.error(formatFatalError(err));
        exitCode = 2;
      }
    });

  pluginCmd
    .command('uninstall <name>')
    .alias('remove')
    .description('Uninstall a Frontguard plugin')
    .action(async (name: string) => {
      try {
        const { packageName } = await uninstallPlugin(name);
        logger.info(`Uninstalled ${packageName}`);
        exitCode = 0;
      } catch (err) {
        logger.error(formatFatalError(err));
        exitCode = 2;
      }
    });

  pluginCmd
    .command('list')
    .alias('ls')
    .description('List installed Frontguard plugins')
    .action(async () => {
      try {
        const installed = listInstalledPlugins();
        if (installed.length === 0) {
          logger.info('No Frontguard plugins installed.');
          logger.info('Browse plugins on npm: https://www.npmjs.com/search?q=frontguard-plugin');
          exitCode = 0;
          return;
        }
        logger.info(`Installed plugins (${installed.length}):`);
        for (const p of installed) {
          const ver = p.version ? `@${p.version}` : '';
          const desc = p.description ? ` — ${p.description}` : '';
          logger.info(`  • ${p.packageName.replace(PLUGIN_PREFIX, '')} (${p.packageName}${ver})${desc}`);
        }
        exitCode = 0;
      } catch (err) {
        logger.error(formatFatalError(err));
        exitCode = 2;
      }
    });

  // ---------------------------------------------------------------------------
  // Command: guide — Built-in offline documentation for humans and AI agents
  // ---------------------------------------------------------------------------

  program
    .command('guide [topic]')
    .description(
      'Print built-in reference guides (topics: setup, diffing, mcp, playwright, ci)',
    )
    .option('--json', 'Output structured JSON for automated coding agents')
    .action(async (topic?: string, opts?: { json?: boolean }) => {
      try {
        const { GUIDE_TOPICS, getGuideTopic, formatGuideIndex } = await loadGuide();
        if (!topic) {
          if (opts?.json) {
            process.stdout.write(
              JSON.stringify(
                {
                  topics: GUIDE_TOPICS.map(({ id, title, summary }) => ({
                    id,
                    title,
                    summary,
                  })),
                },
                null,
                2,
              ) + '\n',
            );
          } else {
            process.stdout.write(formatGuideIndex() + '\n');
          }
          exitCode = 0;
          return;
        }

        const entry = getGuideTopic(topic);
        if (!entry) {
          const validIds = GUIDE_TOPICS.map((t) => t.id).join(', ');
          logger.error(
            `Unknown guide topic "${topic}". Available topics: ${validIds}`,
          );
          exitCode = 2;
          return;
        }

        if (opts?.json) {
          process.stdout.write(JSON.stringify(entry, null, 2) + '\n');
        } else {
          process.stdout.write(entry.content + '\n');
        }
        exitCode = 0;
      } catch (err) {
        logger.error(formatFatalError(err));
        exitCode = 2;
      }
    });

  // ---------------------------------------------------------------------------
  // Parse & Execute
  // ---------------------------------------------------------------------------

  const { log, info } = console;
  // `--url` can have several, with a comma between them. The preview of a deployment comes from the environment.
  knowLogins([...(argv ?? process.argv), ...Object.entries(process.env).flatMap(([name, value = '']) => (/^FRONTGUARD_|URL$/.test(name) ? [value] : []))]
    .flatMap((text) => [text.replace(/^--[\w-]+=/, ''), ...text.replace(/^--[\w-]+=/, '').split(',')]));
  for (const command of program.commands) command.addOption(new Option('--no-color').hideHelp());
  const args = (argv ?? process.argv).slice(2);
  // Options in front belong to `run`. One with a value ends the search, because its value is not a command.
  const flags = [...program.options, ...program.commands[0]!.options].filter(({ required, optional }) => !required && !optional).map(({ long }) => long);
  const word = args.find((arg) => !flags.includes(arg));
  const names = program.commands.map((command) => command.name());
  if (word && /^[a-z]/i.test(word) && ![...names, 'help'].includes(word)) {
    // Without this, it is an argument too many for `run`, the default.
    const meant = closest(word.toLowerCase(), names);
    logger.error(`There is no command ${word}.${meant ? ` Did you mean ${meant}?` : ''} See all with \`${CLI_COMMAND} --help\`.`);
    return 2;
  }
  try {
    await program.parseAsync(argv ?? process.argv);
  } catch (err) {
    if (!(err instanceof CommanderError)) throw err;
    // Commander exits 1 for a misspelled option, and here 1 means that something regressed.
    return err.exitCode === 0 ? 0 : 2;
  } finally {
    console.log = log;
    console.info = info;
  }
  return exitCode;
}

// ---------------------------------------------------------------------------
// Auto-run when executed directly (not imported)
// ---------------------------------------------------------------------------

function isDirectExecution(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return resolve(entry) === resolve(fileURLToPath(import.meta.url));
  }
}

/**
 * Ends the process once the output is written. On macOS and Windows a pipe
 * takes it in the background, and `process.exit` alone would cut long JSON off.
 */
export async function exitWhenWritten(
  code: number,
  streams: readonly NodeJS.WritableStream[] = [process.stdout, process.stderr],
  exit: (code: number) => void = process.exit,
): Promise<void> {
  await Promise.all(
    streams.map((stream) => new Promise<void>((done) => {
      if (!stream.writable) done();
      // An empty write is answered after everything before it, or when the reader is gone.
      else stream.write('', () => done());
    })),
  );
  exit(code);
}

if (isDirectExecution()) {
  // Node ends when nothing is left that can go on, with 0 unless somebody says otherwise.
  process.once('beforeExit', () => {
    process.exitCode = 2;
    const hook = unfinishedHook();
    if (failureBefore()) console.error(`[frontguard] ${formatFatalError(failureBefore())}`);
    console.error(`[frontguard] Stopped before it was done, because ${hook ? `${hook} never finished` : 'something it waits for never finished'}.`);
  });
  main(process.argv).then((code) => exitWhenWritten(code)).catch((err) => {
    console.error('[frontguard] Fatal:', redact(err instanceof Error ? err.message : String(err)));
    process.exit(2);
  });
}
