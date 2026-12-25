/**
 * Structured logger for Frontguard.
 * Supports log levels, respects --verbose/--debug flags, and redacts secrets.
 */

import chalk from 'chalk';
import { redact } from './redact.js';
import { withoutColors, withoutLogs } from './text.js';

/** Log levels in order of verbosity */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LOG_LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

interface LoggerState {
  level: LogLevel;
  /** `--verbose` keeps info lines between the live stages. */
  verbose: boolean;
  /**
   * The console reporter sets this while it shows a stage live. Info lines from
   * that stage mostly repeat it, so they wait for `--verbose`.
   */
  stageShown: boolean;
  /** Warnings that a command says once, although it loads the config several times and in more than one bundle. */
  said: Set<string>;
}

/** Global logger configuration. Parts of the CLI load from bundles of their own, and all of them share it. */
const SHARED = Symbol.for('frontguard.logger');
const state: LoggerState = ((globalThis as { [SHARED]?: LoggerState })[SHARED] ??= {
  level: 'info',
  verbose: false,
  stageShown: false,
  said: new Set(),
});

/** True for the first call with a text in this process. */
export function isFirstTime(text: string): boolean {
  if (state.said.has(text)) return false;
  state.said.add(text);
  return true;
}

/**
 * Sets the global log level.
 * @param level - Minimum log level to display
 */
export function setLogLevel(level: LogLevel): void {
  state.level = level;
}

/**
 * Gets the current log level.
 */
export function getLogLevel(): LogLevel {
  return state.level;
}

export function setVerbose(on: boolean): void {
  state.verbose = on;
}

export function setStageShown(shown: boolean): void {
  state.stageShown = shown;
}

/**
 * Checks if a given level would produce output at the current setting.
 */
function shouldLog(level: LogLevel): boolean {
  return LOG_LEVEL_PRIORITY[level] >= LOG_LEVEL_PRIORITY[state.level];
}

/**
 * Formats and redacts a log message.
 */
function formatMessage(parts: unknown[]): string {
  return redact(
    parts
      .map((p) => {
        if (typeof p === 'string') return p;
        if (p instanceof Error) return p.stack || p.message;
        try {
          return JSON.stringify(p, null, 2);
        } catch {
          return String(p);
        }
      })
      .join(' ')
  );
}

/** `--debug` and FRONTGUARD_DEBUG keep everything that Playwright has to say about an error. */
function forPeople(message: string): string {
  const all = shouldLog('debug') || process.env.FRONTGUARD_DEBUG === '1' || Boolean(process.env.DEBUG);
  return withoutColors(all ? message : withoutLogs(message));
}

/** Logger instance with level-based methods */
export const logger = {
  /**
   * Debug-level log — only shown with --debug flag.
   * Use for internal state, timing details, and troubleshooting.
   */
  debug(...args: unknown[]): void {
    if (!shouldLog('debug')) return;
    const msg = formatMessage(args);
    console.error(chalk.gray(`  ${chalk.dim('[debug]')} ${msg}`));
  },

  /**
   * Info-level log — shown by default.
   * Use for progress updates, stage transitions, and key events.
   */
  info(...args: unknown[]): void {
    if (!shouldLog('info')) return;
    if (state.stageShown && !state.verbose && !shouldLog('debug')) return;
    const msg = formatMessage(args);
    console.error(chalk.blue(`  ℹ ${msg}`));
  },

  /** What a person should know about this run, also while a stage is shown. */
  note(...args: unknown[]): void {
    if (!shouldLog('info')) return;
    console.error(chalk.blue(`  ℹ ${formatMessage(args)}`));
  },

  /**
   * Warning-level log — always shown unless errors-only.
   * Use for non-fatal issues, degraded functionality, and suggestions.
   */
  warn(...args: unknown[]): void {
    if (!shouldLog('warn')) return;
    const msg = forPeople(formatMessage(args));
    console.error(chalk.yellow(`  ⚠ ${msg}`));
  },

  /**
   * Error-level log — always shown.
   * Use for failures, exceptions, and fatal issues.
   */
  error(...args: unknown[]): void {
    if (!shouldLog('error')) return;
    const msg = forPeople(formatMessage(args));
    console.error(chalk.red(`  ✘ ${msg}`));
  },

  /**
   * A line without an icon, shown whenever info lines are.
   * Use for steps and commands, so that a copied line works in a shell.
   */
  plain(...args: unknown[]): void {
    if (!shouldLog('info')) return;
    console.error(`  ${formatMessage(args)}`);
  },

  /**
   * Blank line for visual separation in output.
   */
  newline(): void {
    if (!shouldLog('info')) return;
    console.error('');
  },
};
