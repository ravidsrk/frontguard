/**
 * Plugin system for Frontguard.
 *
 * Plugins hook into pipeline lifecycle events to extend functionality
 * (e.g. Figma design compliance, Slack notifications, custom reporters).
 *
 * @module core/plugins
 */

import type {
  FrontguardConfig,
  ScreenshotResult,
  DiffResult,
  RunResult,
  Route,
} from './types.js';
import { logger as defaultLogger } from '../utils/logger.js';
import { causeOf } from '../utils/text.js';

// ---------------------------------------------------------------------------
// Plugin Context
// ---------------------------------------------------------------------------

/**
 * Context object passed to plugin setup.
 *
 * Provides access to the resolved configuration, a logger, and a shared
 * metadata store that plugins can use to pass data between hooks.
 */
export interface PluginContext {
  /** The resolved Frontguard configuration for this run. */
  config: FrontguardConfig;

  /** Logger instance for plugin output. */
  logger: typeof defaultLogger;

  /**
   * Shared key-value metadata store.
   *
   * Plugins can attach arbitrary data here (e.g. Figma images keyed by
   * route path) and read it back in later hooks.
   */
  metadata: Map<string, unknown>;
}

// ---------------------------------------------------------------------------
// Plugin Interface
// ---------------------------------------------------------------------------

/**
 * Frontguard plugin interface.
 *
 * Plugins implement one or more lifecycle hooks. All hooks are optional
 * except `name`, which must be a unique identifier for the plugin.
 *
 * `update-baselines` calls the same hooks as a run, so that a baseline shows the pages a run
 * captures. It compares nothing, so it skips `afterCompare`, and `afterRun` gets a result
 * with `baselineUpdate: true`. It reports its errors to `onError`, but always fails with them.
 *
 * Hook signatures are kept flexible: the pipeline passes the relevant
 * data array and config directly. For richer context, use the `setup`
 * hook which receives the full `PluginContext`.
 */
export interface FrontguardPlugin {
  /** Unique plugin identifier (e.g. `'figma'`, `'slack'`). */
  name: string;

  /**
   * Called once before the pipeline starts.
   * Use for validation, authentication checks, and one-time setup.
   */
  setup?(ctx: PluginContext): Promise<void> | void;

  /**
   * Called before route discovery — can modify config.
   */
  beforeDiscover?(config: FrontguardConfig): FrontguardConfig | Promise<FrontguardConfig>;

  /**
   * Called after route discovery — can modify discovered routes.
   */
  afterDiscover?(routes: Route[], config: FrontguardConfig): Route[] | Promise<Route[]>;

  /**
   * Called before rendering — can modify routes or config.
   */
  beforeRender?(input: { routes: Route[]; config: FrontguardConfig }): { routes: Route[]; config: FrontguardConfig } | Promise<{ routes: Route[]; config: FrontguardConfig }>;

  /**
   * Called after all screenshots have been captured.
   *
   * Receives the full array of screenshot results and the plugin context.
   * Plugins may return a modified array or void (original is used).
   */
  afterRender?(
    screenshots: ScreenshotResult[],
    ctx: PluginContext,
  ): ScreenshotResult[] | Promise<ScreenshotResult[]> | void | Promise<void>;

  /**
   * Called after all pixel comparisons have completed.
   *
   * Receives the full array of diff results and the plugin context.
   * Plugins may return a modified array or void.
   */
  afterCompare?(
    diffs: DiffResult[],
    ctx: PluginContext,
  ): DiffResult[] | Promise<DiffResult[]> | void | Promise<void>;

  /**
   * Called after the entire pipeline run completes, before reporting.
   *
   * Receives the final RunResult and the plugin context.
   */
  afterRun?(result: RunResult, ctx: PluginContext): Promise<void> | void;

  /**
   * Called on pipeline error — can inspect or suppress errors.
   * Return `true` to suppress the error.
   */
  onError?(error: Error, stage: string): boolean | Promise<boolean> | void | Promise<void>;

  /**
   * Called once after the pipeline finishes (success or failure).
   * Use for cleanup (temp files, open connections, etc.).
   */
  teardown?(): Promise<void> | void;
}

// ---------------------------------------------------------------------------
// Plugin Manager
// ---------------------------------------------------------------------------

/** The hook that somebody waits for. A promise that never settles lets Node end, and then this says why. */
let waitsFor: string | undefined;
export const unfinishedHook = (): string | undefined => waitsFor;
/** What the plugins were told has gone wrong. A cleaning up that never ends would keep it from being shown. */
let failure: unknown;
export const failureBefore = (): unknown => failure;

const LIST_HOOKS = ['afterDiscover', 'afterRender', 'afterCompare'];

/** Calls a hook. When it fails, the error says which plugin and which hook. */
export async function callHook<T>(plugin: FrontguardPlugin, hook: string, call: () => T | Promise<T>): Promise<T> {
  const before = waitsFor;
  waitsFor = `${hook} of the plugin "${plugin.name}"`;
  try {
    const result = await call();
    if (LIST_HOOKS.includes(hook) && (result ?? undefined) !== undefined && !Array.isArray(result)) {
      throw new Error(`it has to return a list or nothing, and returned a value of the type ${typeof result}.`);
    }
    const config = result as Partial<FrontguardConfig> | null | undefined;
    if (hook === 'beforeDiscover' && (config ?? undefined) !== undefined && !(config!.baseUrl && config!.viewports && config!.browsers)) {
      throw new Error('it has to return the whole config or nothing, for example { ...config, threshold: 0.05 }.');
    }
    return result;
  } catch (err) {
    const cause = causeOf(err);
    const message = `${err instanceof Error ? err.message : String(err)}${cause && err instanceof TypeError ? ` (${cause})` : ''}`;
    // The run goes on after this one, and shows the message as it is.
    if (message.startsWith('Accessibility check failed:')) throw err;
    const named = `The plugin "${plugin.name}" failed in ${hook}: ${message}`;
    // Not every error can be changed: that of a request that timed out has a message that cannot be set.
    throw new Error(named, { cause: err });
  } finally {
    waitsFor = before;
  }
}

/**
 * Manages plugin registration and lifecycle hook execution.
 *
 * Wraps the pipeline's raw calls into the plugin interface, maintaining
 * a shared PluginContext for each plugin that supports it.
 */
export class PluginManager {
  private plugins: FrontguardPlugin[] = [];
  private context: PluginContext | null = null;
  private setupPlugins: FrontguardPlugin[] | null = null;
  private teardownStarted = false;

  /** Number of registered plugins. */
  get count(): number {
    return this.plugins.length;
  }

  /** Names of all registered plugins in registration order. */
  get names(): string[] {
    return this.plugins.map((p) => p.name);
  }

  /**
   * Register a plugin. Plugins are called in registration order.
   * Throws if a plugin with the same name is already registered.
   */
  register(plugin: FrontguardPlugin): void {
    if (this.plugins.some((p) => p.name === plugin.name)) {
      throw new Error(`Plugin "${plugin.name}" is already registered`);
    }
    this.plugins.push(plugin);
  }

  /**
   * Run the setup hook for all registered plugins.
   *
   * @param ctx - The PluginContext to pass to each plugin's setup hook
   */
  async setup(ctx: PluginContext): Promise<void> {
    this.context = ctx;
    this.setupPlugins = [];
    this.teardownStarted = false;

    for (const plugin of this.plugins) {
      // Include the currently setting-up plugin so partial setup can clean up.
      this.setupPlugins.push(plugin);
      if (plugin.setup) {
        await callHook(plugin, 'setup', () => plugin.setup!(ctx));
      }
    }
  }

  /**
   * Run a named hook on all registered plugins, sequentially.
   *
   * The return value of each hook replaces the first positional argument
   * for the next plugin in the chain — this enables value transforms like
   * route filtering, diff modification, etc.
   *
   * If no hook returns a value, the original first argument is returned
   * unchanged (pass-through).
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async runHook(hook: string, ...args: unknown[]): Promise<any> {
    if (hook === 'onError') {
      let handled = false;
      failure = args[0];
      for (const plugin of this.plugins) {
        const hookFn = (plugin as unknown as Record<string, unknown>)[hook];
        if (typeof hookFn === 'function') {
          try {
            if ((await callHook(plugin, hook, () => hookFn.call(plugin, ...args))) === true) handled = true;
          } catch (err) {
            // The error that the plugins were told about stays the one that ends the run.
            (this.context?.logger ?? defaultLogger).warn((err as Error).message);
          }
        }
      }
      if (handled) failure = undefined;
      return handled ? true : args[0];
    }

    const currentArgs = [...args];

    for (const plugin of this.plugins) {
      const hookFn = (plugin as unknown as Record<string, unknown>)[hook];
      if (typeof hookFn === 'function') {
        const result = await callHook(plugin, hook, () => hookFn.call(plugin, ...currentArgs));
        if (result !== undefined && result !== null) {
          currentArgs[0] = result;
        }
      }
    }

    return currentArgs[0];
  }

  /**
   * Run the teardown hook for all registered plugins in **reverse** order.
   *
   * Reverse order ensures that plugins cleaned up in LIFO fashion —
   * the last plugin set up is the first to be torn down.
   */
  async teardown(): Promise<void> {
    if (this.teardownStarted) return;
    this.teardownStarted = true;

    const reversed = [...(this.setupPlugins ?? this.plugins)].reverse();
    for (const plugin of reversed) {
      if (plugin.teardown) {
        try {
          await callHook(plugin, 'teardown', () => plugin.teardown!());
        } catch (err) {
          (this.context?.logger ?? defaultLogger).warn((err as Error).message);
        }
      }
    }
    this.setupPlugins = [];
  }

  /** Get the shared plugin context (available after setup). */
  getContext(): PluginContext | null {
    return this.context;
  }

  /** Get all registered plugins. */
  getPlugins(): readonly FrontguardPlugin[] {
    return this.plugins;
  }
}
