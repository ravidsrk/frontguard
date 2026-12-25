/**
 * Optional ARIA, JSON, and Markdown snapshots stored beside each PNG.
 *
 * A text mismatch is reported on its own. It does not change `comparisonMethod`
 * and it does not pass or fail a pixel comparison. axe-core remains the
 * accessibility plugin; this file does not audit WCAG rules.
 *
 * @module plugins/text-snapshot
 */

import type { Browser, Page } from 'playwright';
import { isNamedMode } from '../core/fingerprint.js';
import type { FrontguardPlugin, PluginContext } from '../core/plugins.js';
import type { BrowserEngine, ScreenshotResult, TextSnapshotReport } from '../core/types.js';
import { routeUrl } from '../discovery/story-url.js';
import { STORYBOOK_READY_SCRIPT } from '../discovery/storybook.js';
import { matchesBlockedUrl } from '../render/chromium-args.js';
import { launchBrowser } from '../render/launch.js';
import { freezeTimeBeforeLoad, seedRandomBeforeLoad } from '../render/page-scripts.js';
import {
  applySensitiveRedactionInPage,
  resolveRedactSelectors,
  scrubRedactedDomInPage,
} from '../render/redaction.js';
import { executeRouteActions } from '../render/route-actions.js';
import { GitOrphanStorage } from '../storage/git-orphan.js';
import { certificateOptions } from '../utils/local-https.js';
import { textSuffix, type TextFile } from '../storage/text-files.js';
import { logger } from '../utils/logger.js';
import { redact } from '../utils/redact.js';
import { elementText, firstLine } from './page-text.js';

export interface TextSnapshotConfig {
  /** Write the page ARIA snapshot. */
  aria?: boolean;
  /** CSS selector whose text is the JSON blob. A page without the element has no such text. */
  json?: string;
  /** CSS selector whose text is the Markdown blob. A page without the element has no such text. */
  markdown?: string;
}

export type PendingTextSnapshot = TextFile;

const WRITE_KEY = 'tw';
export const TEXT_SNAPSHOT_BATCH_KEY = 'text-snapshot:batch-writes';
export const TEXT_SNAPSHOT_PENDING_KEY = 'text-snapshot:pending';

/** The text goes into git, so it has no secret, such as one in the address of a link. One newline at the end and CRLF do not count. */
export function normalizeTextSnapshot(text: string): string {
  return redact(text).replace(/\r\n/g, '\n').replace(/\n$/, '');
}

function clipText(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > 80 ? `${flat.slice(0, 77)}...` : flat;
}

function textExcerpt(baseline: string, current: string): string {
  return `was ${clipText(baseline)} now ${clipText(current)}`;
}

type Captured =
  | { kind: TextSnapshotReport['kind']; body: string; isMissing?: true }
  | { kind: TextSnapshotReport['kind']; error: string };

type PlaywrightEngines = Partial<Record<BrowserEngine, { launch?: (opts: { headless: boolean; args?: string[] }) => Promise<Browser> }>>;

/**
 * Creates the text-snapshot plugin. Off unless `aria`, `json`, or `markdown` is set.
 */
export function createTextSnapshotPlugin(config: TextSnapshotConfig = {}): FrontguardPlugin {
  let reports: TextSnapshotReport[] = [];
  const kinds: Array<{ kind: TextSnapshotReport['kind']; selector?: string }> = [];
  if (config.aria) kinds.push({ kind: 'aria' });
  if (config.json) kinds.push({ kind: 'json', selector: config.json });
  if (config.markdown) kinds.push({ kind: 'markdown', selector: config.markdown });

  return {
    name: 'text-snapshot',

    async afterRender(shots: ScreenshotResult[], ctx: PluginContext): Promise<void> {
      reports = [];
      if (kinds.length === 0) return;
      const writing = ctx.metadata.get(WRITE_KEY) === true;
      const batchWrites = writing && ctx.metadata.get(TEXT_SNAPSHOT_BATCH_KEY) === true;
      const pw = await import('playwright').catch(() => null);
      if (!pw) {
        const message = 'Text snapshots need playwright installed.';
        if (writing) throw new Error(message);
        logger.warn(message);
        return;
      }
      let storage: GitOrphanStorage | null = null;
      if (!batchWrites) {
        storage = new GitOrphanStorage(process.cwd(), {
          mode: writing ? 'update' : 'compare',
          ...(ctx.config.project ? { project: ctx.config.project } : {}),
        });
        await storage.init();
      }
      const pending: Array<{
        shot: ScreenshotResult;
        kind: TextSnapshotReport['kind'];
        suffix: string;
        body: string;
        isMissing?: true;
        mode?: string;
      }> = [];
      /** The selectors that every page was asked for, until one has the element. */
      const unseen = new Map(kinds.map(({ kind, selector }) => [kind, selector]));
      const groups = new Map<BrowserEngine, ScreenshotResult[]>();
      for (const shot of shots) {
        const list = groups.get(shot.browser);
        if (list) list.push(shot);
        else groups.set(shot.browser, [shot]);
      }
      const markFailed = (shot: ScreenshotResult, kind: TextSnapshotReport['kind'], why: string): void => {
        unseen.delete(kind);
        reports.push({ ...shotKey(shot), kind, status: 'error', excerpt: redact(why) });
      };
      for (const [name, groupedShots] of groups) {
        let browser: Browser;
        try {
          browser = await launchEngine(pw as PlaywrightEngines, name);
        } catch (err) {
          if (writing) throw err;
          for (const shot of groupedShots) for (const { kind } of kinds) markFailed(shot, kind, firstLine(err));
          continue;
        }
        try {
          for (const shot of groupedShots) {
            const rawMode = shot.mode ?? shot.route.mode;
            const shotMode = isNamedMode(rawMode) ? rawMode.trim() : undefined;
            let captured: Captured[];
            try {
              captured = await captureShot(browser, shot, ctx, config);
            } catch (err) {
              if (writing) throw new Error(couldNotRead(shot, firstLine(err)), { cause: err });
              for (const { kind } of kinds) markFailed(shot, kind, firstLine(err));
              continue;
            }
            for (const item of captured) {
              const suffix = textSuffix(item.kind);
              if ('error' in item) {
                if (writing) throw new Error(couldNotRead(shot, item.error));
                markFailed(shot, item.kind, item.error);
                continue;
              }
              const { isMissing } = item;
              if (!isMissing) unseen.delete(item.kind);
              const body = normalizeTextSnapshot(item.body);
              if (writing) {
                pending.push({ shot, kind: item.kind, suffix, body, ...(isMissing ? { isMissing } : {}), mode: shotMode });
                continue;
              }
              // One of an older version can still have a secret.
              const saved = await storage!.textFile(
                shot.route.path,
                shot.viewport,
                shot.browser,
                suffix,
                undefined,
                shotMode,
              );
              const previous = saved === null ? null : redact(saved);
              if (isMissing && previous === null) continue;
              const status = previous === null ? 'new' : previous === body ? 'match' : 'mismatch';
              reports.push({
                ...shotKey(shot),
                kind: item.kind,
                status,
                ...(status === 'match' ? {} : { body }),
                ...(status === 'mismatch' && previous !== null ? { excerpt: isMissing ? `was ${clipText(previous)} now nothing, because the page has no ${kinds.find(({ kind }) => kind === item.kind)!.selector}` : textExcerpt(previous, body) } : {}),
              });
            }
          }
        } finally {
          await browser.close();
        }
      }
      for (const selector of shots.length > 0 ? unseen.values() : []) {
        if (selector) logger.warn(`None of the checked pages has an element for the text snapshot selector ${selector}. Look for a typing mistake in it.`);
      }
      if (batchWrites) {
        const staged: PendingTextSnapshot[] = pending.map((item) => ({
          route: item.shot.route.path,
          viewport: item.shot.viewport,
          browser: item.shot.browser,
          ...(item.mode ? { mode: item.mode } : {}),
          suffix: item.suffix,
          body: item.body,
          ...(item.isMissing ? { isMissing: true as const } : {}),
        }));
        ctx.metadata.set(TEXT_SNAPSHOT_PENDING_KEY, staged);
        for (const item of pending) {
          reports.push({ ...shotKey(item.shot), kind: item.kind, status: 'new' });
        }
      } else {
        for (const item of pending) {
          const { route, viewport, browser: name } = item.shot;
          if (item.isMissing && (await storage!.textFile(route.path, viewport, name, item.suffix, undefined, item.mode)) === null) continue;
          await storage!.textFile(
            item.shot.route.path,
            item.shot.viewport,
            item.shot.browser,
            item.suffix,
            item.body,
            item.mode,
          );
          reports.push({ ...shotKey(item.shot), kind: item.kind, status: 'new' });
        }
      }
      ctx.metadata.set('text-snapshot:reports', reports);
    },

    afterRun(result): void {
      if (reports.length > 0) result.textSnapshots = reports;
    },
  };
}

function shotKey(shot: ScreenshotResult): Pick<TextSnapshotReport, 'route' | 'viewport' | 'browser' | 'mode'> {
  const mode = shot.mode ?? shot.route.mode;
  return { route: shot.route.path, viewport: shot.viewport, browser: shot.browser, ...(isNamedMode(mode) ? { mode: mode.trim() } : {}) };
}

function couldNotRead(shot: ScreenshotResult, why: string): string {
  return redact(`The text of ${shot.route.path} at ${shot.viewport} px in ${shot.browser} could not be read. ${why}`);
}

async function launchEngine(pw: PlaywrightEngines, name: BrowserEngine): Promise<Browser> {
  const engine = pw[name];
  if (!engine || typeof engine.launch !== 'function') throw new Error(`Browser "${name}" is not available`);
  return launchBrowser(engine as never, name);
}

async function captureShot(
  browser: Browser,
  shot: ScreenshotResult,
  ctx: PluginContext,
  config: TextSnapshotConfig,
): Promise<Captured[]> {
  const timeoutMs = ctx.config.pageTimeout ?? 30_000;
  const modeCfg = shot.modeConfig ?? shot.route.modeConfig;
  const colorScheme = modeCfg?.colorScheme ?? shot.route.colorScheme ?? ctx.config.colorScheme;
  const contextOptions: Record<string, unknown> = {
    viewport: { width: shot.viewport, height: ctx.config.viewportHeight ?? 720 },
    ...certificateOptions(ctx.config.baseUrl),
    ...(ctx.config.auth?.storageState ? { storageState: ctx.config.auth.storageState } : {}),
    ...(colorScheme ? { colorScheme } : {}),
    ...(modeCfg?.reducedMotion ? { reducedMotion: modeCfg.reducedMotion } : {}),
    ...(modeCfg?.forcedColors ? { forcedColors: modeCfg.forcedColors } : {}),
    ...(modeCfg?.contrast ? { contrast: modeCfg.contrast } : {}),
    ...(modeCfg?.locale ? { locale: modeCfg.locale } : {}),
    ...(modeCfg?.timezoneId ? { timezoneId: modeCfg.timezoneId } : {}),
  };
  const context = await browser.newContext(contextOptions);
  try {
    const blockUrls = [...(ctx.config.blockUrls ?? []), ...(shot.route.blockUrls ?? [])];
    if (blockUrls.length > 0 && typeof context.route === 'function') {
      await context.route('**/*', async (route) => {
        try {
          if (matchesBlockedUrl(route.request().url(), blockUrls)) {
            await route.abort('blockedbyclient');
          } else {
            await route.continue();
          }
        } catch {
          // Ignore errors when context closes mid-flight
        }
      });
    }
    const page = await context.newPage();
    await freezeTimeBeforeLoad(page, shot.route.freezeTime ?? ctx.config.freezeTime);
    await seedRandomBeforeLoad(page, shot.route.seedRandom ?? ctx.config.seedRandom);
    const url = routeUrl(ctx.config.baseUrl, shot.route);
    await page.goto(url, { waitUntil: 'networkidle', timeout: timeoutMs });
    if (shot.route.waitForSelector) {
      await page.waitForSelector(shot.route.waitForSelector, { state: 'visible', timeout: timeoutMs });
    }
    if (shot.route.actions && shot.route.actions.length > 0) {
      await executeRouteActions(page, shot.route.actions, timeoutMs);
    }
    if (shot.route.discoveredVia === 'storybook') await waitForStorybook(page, shot, timeoutMs);
    const redactSelectors = resolveRedactSelectors(ctx.config.redactSensitive);
    if (redactSelectors.length > 0 && typeof page.evaluate === 'function') {
      await page.evaluate(applySensitiveRedactionInPage, redactSelectors).catch(() => {});
      await page.evaluate(scrubRedactedDomInPage, redactSelectors).catch(() => {});
    }
    const out: Captured[] = [];
    if (config.aria) out.push(await readAria(page));
    const texts = await Promise.all([
      ...(config.json ? [readText(page, 'json', config.json)] : []),
      ...(config.markdown ? [readText(page, 'markdown', config.markdown)] : []),
    ]);
    return [...out, ...texts];
  } finally {
    await context.close();
  }
}

async function waitForStorybook(page: Page, shot: ScreenshotResult, timeoutMs: number): Promise<void> {
  try {
    const sbTimeout = Math.min(timeoutMs, 30_000);
    await page.evaluate(`(${STORYBOOK_READY_SCRIPT})(${sbTimeout})`);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))));
    await page.waitForTimeout(50);
  } catch (err) {
    logger.warn(
      `Storybook ready-wait failed for ${shot.route.path}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

async function readAria(page: Page): Promise<Captured> {
  try {
    const raw = page.locator('body');
    const target = typeof raw.first === 'function' ? raw.first() : raw;
    if (typeof target.ariaSnapshot !== 'function') return { kind: 'aria', error: 'ARIA snapshot is unavailable' };
    return { kind: 'aria', body: await target.ariaSnapshot() };
  } catch (err) {
    return { kind: 'aria', error: err instanceof Error ? err.message : String(err) };
  }
}

async function readText(page: Page, kind: 'json' | 'markdown', selector: string): Promise<Captured> {
  try {
    const body = await elementText(page, selector);
    return body === undefined ? { kind, body: '', isMissing: true } : { kind, body };
  } catch (err) {
    return { kind, error: `${selector}: ${firstLine(err)}` };
  }
}
