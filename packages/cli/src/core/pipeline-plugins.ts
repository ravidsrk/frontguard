/**
 * What a normal run and a baseline update do before and around the capture.
 * Both use this class, so a baseline shows the same pages, at the same address and
 * with the same settings, as the run that is compared with it later.
 */

import type { DiffResult, FrontguardConfig, Route, RunResult, ScreenshotResult } from './types.js';
import { callHook, PluginManager, type FrontguardPlugin, type PluginContext } from './plugins.js';
import { baseFolder, hashRoute, isHttpUrl, isInFolder, startPage, startUrl } from '../discovery/story-url.js';
import { reachableUrl } from '../utils/docker-host.js';
import { comparedRunner } from '../discovery/capture-runner.js';
import { loadSibling } from '../cli/load-sibling.js';
import type * as PreviewUrl from '../utils/preview-url.js';
import { logger } from '../utils/logger.js';
import { named } from './pipeline-discover.js';

/** URL patterns that indicate no real base URL has been configured. */
const DEFAULT_URL_PATTERNS = [
  'http://localhost',
  'https://localhost',
  'http://127.0.0.1',
  'https://127.0.0.1',
];

export class PipelinePlugins {
  private readonly manager = new PluginManager();
  private readonly ctx: PluginContext;
  /** Why the accessibility plugin fails the run, when it does. */
  accessibilityFailure: string | undefined;

  constructor(config: FrontguardConfig, metadata: Record<string, unknown> = {}) {
    this.ctx = { config, logger, metadata: new Map(Object.entries(metadata)) };
    for (const plugin of config.plugins ?? []) this.manager.register(plugin);
  }

  /** The base URL and the settings can still change until the capture. Plugins see the same object. */
  get config(): FrontguardConfig {
    return this.ctx.config;
  }

  get metadata(): Map<string, unknown> {
    return this.ctx.metadata;
  }

  has(hook: keyof FrontguardPlugin): boolean {
    return this.manager.getPlugins().some((plugin) => plugin[hook]);
  }

  /** `setup`, then the address of a preview deployment, then `beforeDiscover`. */
  async start(): Promise<void> {
    await this.manager.setup(this.ctx);
    this.ctx.config = await withPreviewUrl(this.config);
    this.ctx.config = await this.manager.runHook('beforeDiscover', this.config);
  }

  async afterDiscover(routes: Route[]): Promise<Route[]> {
    return this.withNames(routes, await this.manager.runHook('afterDiscover', routes, this.config));
  }

  async beforeRender(routes: Route[]): Promise<Route[]> {
    const input = await this.manager.runHook('beforeRender', { routes, config: this.config });
    if (input?.config) this.ctx.config = input.config;
    return this.withNames(routes, input?.routes ?? routes);
  }

  /** The routes of a plugin get their names like all others, so that no secret in an address gets into git. */
  private withNames(before: readonly Route[], after: Route[]): Route[] {
    const paths = new Map(before.map(({ address, path }) => [address, path]));
    const forms = new Map(before.map(({ path, lastSlash, eitherSlash }) => [path, { lastSlash, eitherSlash }]));
    const routes = after.map((given) => {
      // A plugin that makes new objects does not know how the page has to be opened.
      const isNew = given.lastSlash === undefined && given.eitherSlash === undefined;
      const route = isNew ? { ...given, ...forms.get(given.path) } : given;
      // The address belongs to the path that the route had.
      if (!route.address || !paths.has(route.address) || paths.get(route.address) === route.path) return route;
      const { address: _old, ...rest } = route;
      return rest;
    });
    return named(routes, this.config);
  }

  /**
   * A page that fails the accessibility check still gets compared and reported, so
   * that failure is kept in {@link accessibilityFailure}. Any other error ends the run.
   */
  async afterRender(shots: ScreenshotResult[]): Promise<ScreenshotResult[]> {
    for (const plugin of this.manager.getPlugins()) {
      try {
        if (plugin.afterRender) shots = (await callHook(plugin, 'afterRender', () => plugin.afterRender!(shots, this.ctx))) ?? shots;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (!message.startsWith('Accessibility check failed:')) throw err;
        this.accessibilityFailure = message;
      }
    }
    return shots;
  }

  async afterCompare(diffs: DiffResult[]): Promise<DiffResult[]> {
    return this.manager.runHook('afterCompare', diffs, this.ctx);
  }

  /** Puts what the plugins found on the result, then calls `afterRun`. */
  async finish(result: RunResult): Promise<void> {
    const list = (key: string): never[] | undefined => {
      const value = this.metadata.get(key);
      return Array.isArray(value) && value.length > 0 ? (value as never[]) : undefined;
    };
    result.accessibility = list('accessibility:results') ?? result.accessibility;
    result.accessibilityIncomplete = list('accessibility:incomplete') ?? result.accessibilityIncomplete;
    if (this.accessibilityFailure && !result.baselineRefusal) {
      result.accessibilityFailure = this.accessibilityFailure;
    }
    await this.manager.runHook('afterRun', result, this.ctx);
  }

  /** True when a plugin asks to carry on. */
  async suppresses(error: unknown): Promise<boolean> {
    return error instanceof Error && (await this.manager.runHook('onError', error, 'pipeline')) === true;
  }

  async teardown(): Promise<void> {
    await this.manager.teardown();
  }
}

/**
 * Where the app of `baseUrl` is in a preview deployment. An app under `/shop` is there in the preview too, and
 * so is the page that `baseUrl` leads to. An address of a preview that names a place of its own stays.
 */
export function inPreview(preview: string, baseUrl: string | undefined): string {
  if (!isHttpUrl(preview) || !baseUrl || !isHttpUrl(baseUrl)) return preview;
  const isBare = (url: string): boolean => new URL(startUrl(url)).pathname === '/' && startPage(url) === '/';
  if (baseFolder(preview) || isBare(baseUrl) || !(baseFolder(baseUrl) || isBare(preview))) return preview;
  const { pathname, search, hash } = new URL(startUrl(baseUrl));
  // A token of the preview, such as `?x-vercel-protection-bypass=`, has to stay.
  const own = new URL(preview).search;
  return new URL(pathname + (search && own ? `${search}&${own.slice(1)}` : search || own) + hash, preview).href;
}

/** Another address for the app. A `discover.startUrl` in full that named the app at the old one goes with it. */
export function atAddress(config: FrontguardConfig, baseUrl: string): FrontguardConfig {
  const start = config.discover?.startUrl;
  if (!start || !isHttpUrl(start) || !config.baseUrl || !isHttpUrl(baseUrl)) return { ...config, baseUrl };
  const at = new URL(start);
  const isOfApp = [at.href, reachableUrl(at.href)].some((url) => new URL(url).origin === new URL(config.baseUrl).origin);
  if (!isOfApp) return { ...config, baseUrl };
  // The new address can have the app in another folder. A path is below that one.
  const folder = baseFolder(config.baseUrl);
  const path = isInFolder(at.pathname, folder) ? at.pathname.slice(folder.length) || '/' : at.pathname;
  return { ...config, baseUrl, discover: { ...config.discover!, startUrl: path + at.search + hashRoute(at) } };
}

/** The config with the address of the preview deployment, when it names no address of its own. */
export async function withPreviewUrl(config: FrontguardConfig): Promise<FrontguardConfig> {
  const isDefaultUrl =
    !config.explicitBaseUrl &&
    (!config.baseUrl ||
      DEFAULT_URL_PATTERNS.some((pattern) => config.baseUrl.startsWith(reachableUrl(pattern))));
  if (!isDefaultUrl) return config;

  const { detectPreviewUrl, waitForUrl } = await loadSibling<typeof PreviewUrl>('preview-url', 'utils/preview-url');
  // The preview is of the app. Only a person can say that it is of the stories.
  const detected = detectPreviewUrl(comparedRunner(config) !== null);
  const previewUrl = detected && inPreview(detected, config.baseUrl);
  if (!previewUrl) {
    logger.debug('No preview URL detected — using configured baseUrl');
    return config;
  }
  logger.info(`Using preview URL: ${previewUrl}`);
  // Wait for the deployment to be ready before proceeding
  const isReady = await waitForUrl(previewUrl, { maxAttempts: 10, intervalMs: 15_000 });
  if (!isReady) {
    logger.warn(
      `Preview URL ${previewUrl} is not responding — proceeding anyway (may fail during render)`,
    );
  }
  return atAddress(config, previewUrl);
}
