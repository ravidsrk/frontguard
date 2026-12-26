/**
 * Accept failing and new shots without re-rendering.
 *
 * It offers what the report shows. A baseline that the run left out is no news:
 * `--routes`, the smart filter and a shard all check only a part of the pages.
 *
 * `--from` copies CI PNG bytes as they are. A renderer fingerprint that does
 * not match this process exits 2 and writes nothing. The command does not
 * fetch origin.
 *
 * @module cli/review-command
 */

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { readFileSync, readdirSync, existsSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { stdin, stdout } from 'node:process';
import { baselineWriteBlockReason } from './baseline-confirm.js';
import {
  baselineSnapshotKey,
  captureRunnerForWrite,
  currentFingerprint,
  emptyBaselineManifest,
  fingerprintDiffs,
  isNamedMode,
  stampBaselineManifest,
} from '../core/fingerprint.js';
import { PluginManager } from '../core/plugins.js';
import type {
  AccessibilityResult,
  BrowserEngine,
  CaptureModeConfig,
  ColorScheme,
  DiffStatus,
  FrontguardConfig,
  RendererFingerprint,
  Route,
  RunResult,
  SavedFrom,
  ScreenshotResult,
} from '../core/types.js';
import { resolveMonitorRoutes } from '../plugins/monitor.js';
import { entriesNamed, nameRoutes } from '../discovery/page-names.js';
import { hasPngMagicBytes } from '../diff/png-safe.js';
import { beforePush, pushCommand } from '../storage/baseline-state.js';
import { GitOrphanStorage } from '../storage/git-orphan.js';
import { readableName, slashForms } from '../discovery/story-url.js';
import { approveInCiUrl } from '../utils/approve.js';
import { gitEnv } from '../utils/git.js';
import { textSuffix, type TextFile } from '../storage/text-files.js';
import { ProjectFolder } from '../storage/project-folder.js';
import { currentSource } from '../storage/saved-from.js';
import { logger } from '../utils/logger.js';
import { redact, redactDeep } from '../utils/redact.js';
import { CLI_COMMAND, oneLineError, plural } from '../utils/text.js';

const REVIEWABLE = new Set<string>(['regression', 'new', 'error']);
/** `update-baselines` saves changes within the limit too, but it cannot save a monitored page. */
const isReviewable = (shot: ReviewShot): boolean =>
  REVIEWABLE.has(shot.status) || (shot.status === 'changed' && shot.discoveredVia === 'monitor');
const BROWSERS = new Set<string>(['chromium', 'firefox', 'webkit']);
const SAFE_MODE_RE = /^[a-zA-Z0-9_-]+$/;

export interface ReviewShot {
  route: string;
  viewport: number;
  browser: BrowserEngine;
  mode?: string;
  modeConfig?: CaptureModeConfig;
  status: DiffStatus;
  /** Why there is no picture. */
  error?: string;
  current?: string;
  baseline?: string;
  diff?: string;
  fingerprint?: RendererFingerprint;
  /** The address of the page has a secret that its name leaves out. */
  hasSecret?: true;
  /** How the page was opened, when its name does not say it. */
  lastSlash?: boolean;
  discoveredVia?: Route['discoveredVia'];
  /** Text snapshots that are new or differ. */
  texts?: (Pick<TextFile, 'suffix' | 'body'> & { before?: string | null })[];
  /** Effective scheme at capture. Stamped onto the baseline when present. */
  colorScheme?: ColorScheme;
}

export interface ReviewRequest {
  cwd: string;
  reportDir: string;
  from?: boolean;
  filter?: string;
  all?: boolean;
  confirmBaselines: boolean;
  judgeMode?: boolean;
  config: FrontguardConfig;
  ask?: AskReviewer;
  interactive?: boolean;
}

/** `quit` saves what was accepted so far, `stop` saves nothing. `position` is such as `2 of 7`. */
export type AskReviewer = (shot: ReviewShot, paths: ShotPaths, position: string) => Promise<'accept' | 'skip' | 'quit' | 'stop'>;

export interface ShotPaths {
  baseline: string;
  current: string;
  diff: string;
}

export interface ReviewOutcome {
  exitCode: 0 | 2 | 130;
  message?: string;
  audits: string[];
  written: string[];
}

export async function runReview(request: ReviewRequest): Promise<ReviewOutcome> {
  const blocked = baselineWriteBlockReason({
    writing: true,
    confirmBaselines: request.confirmBaselines,
    judgeMode: request.judgeMode === true,
    command: 'review',
  });
  if (blocked) return { exitCode: 2, message: blocked, audits: [], written: [] };

  const manifest = readReviewManifest(request.reportDir);
  if (!manifest) {
    return {
      exitCode: 2,
      message: existsSync(resolve(request.reportDir, 'review.json'))
        ? `Review manifest at ${request.reportDir}/review.json is invalid. Nothing was written.`
        : `There is no finished run to review in ${request.reportDir}. Run \`${CLI_COMMAND} run\` first.`,
      audits: [],
      written: [],
    };
  }

  // A fresh clone has no baselines branch yet. Get it from origin's, so that the
  // push after this command works even when there was nothing to save.
  const project = request.config.project ? { project: request.config.project } : {};
  const storage = new GitOrphanStorage(request.cwd, { mode: 'update', offline: true, ...project });
  await storage.init({ create: false });
  const reader = new GitOrphanStorage(request.cwd, { mode: 'compare', offline: true, ...project });
  await reader.init();
  const existing = (await reader.readManifest()) ?? emptyBaselineManifest();
  const candidates = manifest.shots.filter(isReviewable);
  const textOnly = manifest.shots.filter((shot) => shot.texts && !isReviewable(shot)).length;
  if (candidates.length === 0) {
    const message = textOnly > 0
      ? `Nothing to review. The text snapshots of ${plural(textOnly, 'shot')} changed, but the pictures match. To save the texts, run \`${CLI_COMMAND} update-baselines --confirm-baselines\`.`
      : 'Nothing to review.';
    return { exitCode: 0, message, audits: [], written: [] };
  }

  const refused = 'Nothing was written.';
  const isAsking = Boolean(request.ask) || !(request.all || request.filter);
  const current = isAsking ? await withoutNewer(reader, request.reportDir, candidates) : candidates;
  if (current.length === 0) return { exitCode: 2, message: refused, audits: [], written: [] };
  const open = isAsking && !request.from ? await withoutSaved(reader, request.reportDir, current) : current;
  if (open.length === 0) return { exitCode: 0, message: `Every shot of this report is saved already. If CI does not have them yet, push them:\n    ${pushCommand(request.cwd)}`, audits: [], written: [] };
  for (const line of manifest.otherPages) logger.warn(line);
  const selected = await selectShots(request, open);
  if (selected.exitCode) {
    return { exitCode: selected.exitCode, message: selected.message, audits: [], written: [] };
  }
  if (selected.accepted.length === 0) {
    return { exitCode: 0, message: 'No shots accepted.', audits: [], written: [] };
  }

  const refusal = await accessibilityRefusal(
    request.config,
    selected.accepted,
    request.from === true,
    manifest.accessibility,
  );
  if (refusal) return { exitCode: 2, message: refusal, audits: [], written: [] };

  const prepared = prepareWrites(request.reportDir, selected.accepted, existing);
  if (prepared.error) return { exitCode: 2, message: prepared.error, audits: [], written: [] };

  if (request.from) {
    const mismatch = fingerprintRefusal(prepared.ready);
    if (mismatch) return { exitCode: 2, message: mismatch, audits: [], written: [] };
  }

  const folder = ProjectFolder.of(request.config, request.cwd);
  folder?.assertMine(existing, prepared.ready.map((row) => row.shot.route));

  await storage.init();
  // Somebody can have saved others while the questions were answered.
  const stillOpen = new Set(await withoutNewer(storage, request.reportDir, selected.accepted));
  const ready = prepared.ready.filter((row) => stillOpen.has(row.shot));
  if (ready.length === 0) return { exitCode: 2, message: refused, audits: [], written: [] };
  const paths = ready.map((row) => row.shot.route);

  const texts: TextFile[] = ready.flatMap(({ shot: { route, viewport, browser, mode, texts = [] } }) =>
    texts.map(({ suffix, body }) => ({ route, viewport, browser, ...(isNamedMode(mode) ? { mode } : {}), suffix, body })),
  );
  await storage.writeBaselines(
    ready.map((row) => ({
      route: row.shot.route,
      viewport: row.shot.viewport,
      browser: row.shot.browser,
      ...(isNamedMode(row.shot.mode) ? { mode: row.shot.mode } : {}),
      buffer: row.bytes,
    })),
    (current) => {
      folder?.assertMine(current, paths);
      const next = stampBaselineManifest(
        current,
        ready.map((row) => row.screenshot),
        request.config.colorScheme,
        // The report can come from CI, or from a branch that was left since.
        manifest.source ?? currentSource(request.cwd),
        folder?.path,
      );
      return folder?.stamp(next, paths) ?? next;
    },
    texts,
  );

  const user = gitUser(request.cwd);
  const time = new Date().toISOString();
  const audits = ready.map((row) => auditLine(row, user, time));
  // For the log of a script. A person at a terminal has just answered for each shot.
  if (!process.stdout.isTTY) for (const line of audits) console.log(redact(line));
  return {
    exitCode: 0,
    message: `Accepted ${plural(audits.length, 'shot')}${texts.length > 0 ? ` with ${plural(texts.length, 'text snapshot')}` : ''}.`,
    audits,
    written: ready.map((row) => row.shot.route),
  };
}

/**
 * Leaves out the shots whose saved baseline is another one than the report shows. A person
 * looked at the change from the old one, and would remove the newer one without seeing it.
 */
async function withoutNewer(storage: GitOrphanStorage, reportDir: string, shots: readonly ReviewShot[]): Promise<ReviewShot[]> {
  const read = (file?: string): Buffer | null => readReportFile(reportDir, file);
  const newer = new Set<ReviewShot>();
  const lost = new Set<ReviewShot>();
  for (const shot of shots) {
    const { route, viewport, browser, mode, texts = [] } = shot;
    if ([shot.baseline, shot.current].some((file) => file && !read(file))) {
      lost.add(shot);
      continue;
    }
    const saved = shot.current ? await storage.readBaseline(route, viewport, browser, mode) : null;
    if (saved && ![shot.baseline, shot.current].some((file) => read(file)?.equals(saved))) newer.add(shot);
    for (const { suffix, body, before } of texts) {
      const text = await storage.textFile(route, viewport, browser, suffix, undefined, mode);
      if (text !== null && ![body, before].includes(redact(text))) newer.add(shot);
    }
  }
  if (lost.size > 0) {
    logger.warn(`Not saved, because the pictures are missing from the report folder:\n${[...lost].map((shot) => `    ${label(shot)}`).join('\n')}\n  Get the whole folder, with its images.`);
  }
  if (newer.size > 0) {
    logger.warn(`Not saved, because this report does not show the baselines that are saved now:\n${[...newer].map((shot) => `    ${label(shot)}`).join('\n')}\n  Run the check again and review its new report.`);
  }
  return shots.filter((shot) => !newer.has(shot) && !lost.has(shot));
}

/** Leaves out the shots that an earlier review of the same report has saved, so that nobody is asked twice. */
async function withoutSaved(storage: GitOrphanStorage, reportDir: string, shots: readonly ReviewShot[]): Promise<ReviewShot[]> {
  const open: ReviewShot[] = [];
  for (const shot of shots) {
    const { route, viewport, browser, mode, texts = [] } = shot;
    const saved = await storage.readBaseline(route, viewport, browser, mode);
    let isSaved = saved !== null && readReportFile(reportDir, shot.current)?.equals(saved) === true;
    for (const { suffix, body } of texts) {
      const text = isSaved ? await storage.textFile(route, viewport, browser, suffix, undefined, mode) : null;
      isSaved &&= text !== null && redact(text) === body;
    }
    if (!isSaved) open.push(shot);
  }
  if (open.length > 0 && open.length < shots.length) logger.info(`${plural(shots.length - open.length, 'shot')} of this report ${shots.length - open.length === 1 ? 'is' : 'are'} saved already.`);
  return open;
}

function readReportFile(reportDir: string, file?: string): Buffer | null {
  const path = file ? readableInside(reportDir, file) : null;
  return path ? readFileSync(path) : null;
}

interface Prepared {
  shot: ReviewShot;
  bytes: Buffer;
  oldSha: string;
  screenshot: ScreenshotResult;
}

function prepareWrites(
  reportDir: string,
  shots: readonly ReviewShot[],
  manifest: ReturnType<typeof emptyBaselineManifest>,
): { ready: Prepared[]; error?: string } {
  const ready: Prepared[] = [];
  for (const shot of shots) {
    const current = shot.current ? readableInside(reportDir, shot.current) : null;
    if (!current) {
      return { ready: [], error: `No current image for ${label(shot)}. Nothing was written.` };
    }
    const bytes = readFileSync(current);
    if (!hasPngMagicBytes(bytes)) {
      return {
        ready: [],
        error: `Current image for ${label(shot)} is not a valid PNG file. Nothing was written.`,
      };
    }
    const mode = isNamedMode(shot.mode) ? shot.mode.trim() : undefined;
    ready.push({
      shot,
      bytes,
      oldSha: oldShaFromManifest(manifest, shot),
      screenshot: {
        route: {
          path: shot.route,
          discoveredVia: shot.discoveredVia,
          // The report does not have the secret, only that there is one.
          ...(shot.hasSecret ? { address: shot.route } : {}),
          ...(shot.lastSlash === undefined ? {} : { lastSlash: shot.lastSlash }),
          ...(shot.colorScheme ? { colorScheme: shot.colorScheme } : {}),
          ...(mode ? { mode } : {}),
          ...(shot.modeConfig ? { modeConfig: shot.modeConfig } : {}),
        },
        viewport: shot.viewport,
        browser: shot.browser,
        ...(mode ? { mode } : {}),
        ...(shot.modeConfig ? { modeConfig: shot.modeConfig } : {}),
        buffer: bytes,
        domSnapshot: '',
        consoleErrors: [],
        timestamp: Date.now(),
        duration: 0,
      },
    });
  }
  return { ready };
}

/** A baseline has to come from the setup that later runs compare with it. */
function fingerprintRefusal(rows: readonly Prepared[]): string | null {
  const next = `Nothing was written. Here is how to save it as the baseline in CI: ${approveInCiUrl()}`;
  for (const row of rows) {
    const recorded = row.shot.fingerprint;
    if (!recorded) {
      return `The report does not say which setup made ${label(row.shot)}, so it cannot become a baseline here.\n    ${next}`;
    }
    const modeArg = isNamedMode(row.shot.mode)
      ? {
          name: row.shot.mode.trim(),
          settings: row.shot.modeConfig ?? recorded.mode?.settings ?? {},
        }
      : undefined;
    const current = currentFingerprint(
      row.shot.browser,
      captureRunnerForWrite(
        { discoveredVia: row.shot.discoveredVia },
        recorded.captureRunner,
      ),
      modeArg,
    );
    const diffs = fingerprintDiffs(recorded, current);
    if (diffs.length > 0) {
      const fields = diffs.map((diff) => diff.field).join(', ');
      return `${label(row.shot)} was made with another setup (different ${fields}), so it cannot become a baseline here.\n    ${next}`;
    }
  }
  return null;
}

async function accessibilityRefusal(
  config: FrontguardConfig,
  shots: readonly ReviewShot[],
  offline = false,
  offlineResults?: readonly AccessibilityResult[],
): Promise<string | null> {
  const plugin = config.plugins?.find((item) => item.name === 'accessibility');
  if (!plugin) return null;
  const manager = new PluginManager();
  manager.register(plugin);
  const metadata = new Map<string, unknown>();
  metadata.set('accessibility:require-complete', true);
  if (offline) {
    metadata.set('accessibility:offline', true);
    if (offlineResults) metadata.set('accessibility:offline-results', offlineResults);
  }
  const ctx = { config, logger, metadata };
  const routeOpts = new Map<string, Exclude<NonNullable<FrontguardConfig['routes']>[number], string>>();
  const entries = config.routes ?? [];
  // `monitor` calls a page by its whole address.
  const isMonitored = shots.some((shot) => shot.discoveredVia === 'monitor') && entries.length > 0;
  const [paths, addresses] = [entries, isMonitored ? resolveMonitorRoutes(entries, config.baseUrl) : []].map((list) =>
    nameRoutes(list.map((entry) => ({ path: typeof entry === 'string' ? entry : entry.path, discoveredVia: 'config' })), config.baseUrl));
  const listed = [...paths!, ...addresses!];
  const addressOf = (page: string): string | undefined => listed.find(({ path }) => path === page)?.address;
  const unknown = offline ? undefined : shots.find((shot) => shot.hasSecret && addressOf(shot.route) === undefined);
  if (unknown) {
    const isAlert = unknown.discoveredVia === 'monitor';
    const where = isAlert ? `Set baseUrl to ${new URL(unknown.route).origin}, add the path with its whole query to routes` : 'Add the whole address to routes';
    return `The accessibility of ${unknown.route} cannot be checked again, because its address has a secret and is not in routes. Nothing was written. ${where}, and then run ${isAlert ? '`monitor`' : '`run`'} and this again.`;
  }
  for (const [i, { path }] of listed.entries()) {
    const entry = entries[i % entries.length]!;
    if (typeof entry !== 'string' && !routeOpts.has(path)) routeOpts.set(path, entry);
  }
  const screenshots: ScreenshotResult[] = shots.map((shot) => {
    const cfgRoute = slashForms(shot.route).map((name) => routeOpts.get(name)).find(Boolean);
    return {
      route: {
        path: shot.route,
        ...(shot.hasSecret ? { address: addressOf(shot.route) } : {}),
        ...(shot.lastSlash === undefined ? {} : { lastSlash: shot.lastSlash }),
        discoveredVia: shot.discoveredVia,
        ...(cfgRoute?.waitForSelector ? { waitForSelector: cfgRoute.waitForSelector } : {}),
        ...(cfgRoute?.actions ? { actions: cfgRoute.actions } : {}),
        ...(shot.colorScheme ?? cfgRoute?.colorScheme
          ? { colorScheme: shot.colorScheme ?? cfgRoute?.colorScheme }
          : {}),
        ...(isNamedMode(shot.mode) ? { mode: shot.mode.trim() } : {}),
        ...(shot.modeConfig ? { modeConfig: shot.modeConfig } : {}),
      },
      viewport: shot.viewport,
      browser: shot.browser,
      ...(isNamedMode(shot.mode) ? { mode: shot.mode.trim() } : {}),
      ...(shot.modeConfig ? { modeConfig: shot.modeConfig } : {}),
      buffer: Buffer.alloc(0),
      domSnapshot: '',
      consoleErrors: [],
      timestamp: Date.now(),
      duration: 0,
    };
  });
  try {
    await manager.setup(ctx);
    await manager.runHook('afterRender', screenshots, ctx);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!message.startsWith('Accessibility check failed:')) throw err;
    return message.includes('Baselines were not written.')
      ? message
      : `${message} Baselines were not written.`;
  } finally {
    await manager.teardown();
  }
  return null;
}

async function selectShots(
  request: ReviewRequest,
  candidates: readonly ReviewShot[],
): Promise<{ exitCode?: 2 | 130; message?: string; audits?: string[]; accepted: ReviewShot[] }> {
  if (request.filter) {
    const listed = request.config.routes ?? [];
    const parts = request.filter.split(',').map((part) => part.trim()).filter(Boolean);
    // A page can be asked for by its path in the config too, which can differ from the name in the report.
    const wanted = new Set(
      parts.flatMap((part) => [...slashForms(part), ...slashForms(readableName(part)), ...entriesNamed(listed, part, request.config.baseUrl).map(({ name }) => name)]),
    );
    const matched = candidates.filter((shot) => wanted.has(shot.route));
    if (matched.length === 0) {
      return { exitCode: 2, message: 'Filter matched no reviewable shots. Nothing was written.', accepted: [] };
    }
    const accepted = matched.filter((shot) => Boolean(shot.current));
    if (accepted.length === 0) {
      return {
        exitCode: 2,
        message: 'Filter matched no shots with a current image. Nothing was written.',
        accepted: [],
      };
    }
    return { accepted };
  }
  const isTerminal = !request.ask && request.interactive !== false && Boolean(request.interactive || stdin.isTTY);
  if (!request.all && !request.ask && !isTerminal) {
    return {
      exitCode: 2,
      message: 'Bulk acceptance needs a filter or --all. Nothing was written.',
      accepted: [],
    };
  }
  const withPicture = candidates.filter((shot) => Boolean(shot.current));
  const without = candidates.filter((shot) => !shot.current);
  if (without.length > 0) {
    const lines = without.map((shot) => `    ${label(shot)}: ${oneLineError(shot.error ?? 'no picture')}`);
    logger.warn(`Without a picture, so there is nothing to save:\n${lines.join('\n')}`);
  }
  if (request.all) return { accepted: withPicture };

  const terminal = isTerminal ? openTerminal() : undefined;
  const ask = request.ask ?? terminal!.ask;
  const accepted: ReviewShot[] = [];
  try {
    for (const [i, shot] of withPicture.entries()) {
      const choice = await ask(shot, displayPaths(request.reportDir, shot), `${i + 1} of ${withPicture.length}`);
      if (choice === 'stop') return { exitCode: 130, message: 'Stopped. Nothing was saved.', accepted: [] };
      if (choice === 'quit') break;
      if (choice === 'accept') accepted.push(shot);
    }
  } finally {
    terminal?.close();
  }
  return { accepted };
}

const ANSWERS: Record<string, 'accept' | 'skip' | 'quit'> = {
  a: 'accept', accept: 'accept', y: 'accept', yes: 'accept',
  s: 'skip', skip: 'skip', n: 'skip', no: 'skip',
  q: 'quit', quit: 'quit',
};

/** Asks at the terminal. Ctrl+C and Ctrl+D end it. */
export function openTerminal(input: Readable = stdin, output: Writable = stdout): { ask: AskReviewer; close(): void } {
  const rl = createInterface({ input, output });
  const typed: string[] = [];
  let isClosed = false;
  let wake = (): void => {};
  rl.on('line', (line) => {
    typed.push(line);
    wake();
  });
  rl.on('SIGINT', () => rl.close());
  rl.on('close', () => {
    isClosed = true;
    wake();
  });
  const nextLine = async (question: string): Promise<string | undefined> => {
    rl.setPrompt(question);
    if (!isClosed) rl.prompt();
    while (typed.length === 0 && !isClosed) await new Promise<void>((done) => { wake = done; });
    return typed.shift();
  };
  return {
    ask: async (shot, paths, position) => {
      output.write(
        redact(`\n${position}: ${label(shot)} ${shot.status}\n  baseline: ${paths.baseline}\n  current: ${paths.current}\n  diff: ${paths.diff}\n`),
      );
      for (let question = 'accept (a), skip (s), or quit and save (q)? '; ; question = 'Type a to accept, s to skip, or q to quit and save: ') {
        const line = await nextLine(question);
        if (line === undefined) {
          output.write('\n');
          return 'stop';
        }
        const answer = ANSWERS[line.trim().toLowerCase()];
        if (answer) return answer;
      }
    },
    close: () => rl.close(),
  };
}

function readReviewManifest(
  reportDir: string,
): { shots: ReviewShot[]; accessibility?: AccessibilityResult[]; source?: SavedFrom; otherPages: string[] } | null {
  const path = resolve(reportDir, 'review.json');
  if (!existsSync(path)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as { shots?: unknown }).shots)) {
    return null;
  }
  const shots: ReviewShot[] = [];
  for (const item of (parsed as { shots: unknown[] }).shots) {
    const shot = parseShot(item);
    if (!shot) return null;
    shots.push(shot);
  }
  const { commit, branch, uncommitted } = ((parsed as { source?: unknown }).source ?? {}) as Partial<SavedFrom>;
  const { otherPages } = parsed as { otherPages?: unknown };
  const rawA11y = (parsed as { accessibility?: unknown }).accessibility;
  return {
    shots,
    otherPages: Array.isArray(otherPages) ? otherPages.map(String) : [],
    ...(typeof commit === 'string' && /^[0-9a-f]{40,64}$/.test(commit)
      ? { source: { commit, ...(typeof branch === 'string' ? { branch } : {}), ...(uncommitted === true ? { uncommitted } : {}) } }
      : {}),
    ...(Array.isArray(rawA11y) ? { accessibility: rawA11y as AccessibilityResult[] } : {}),
  };
}

function parseShot(item: unknown): ReviewShot | null {
  if (!item || typeof item !== 'object') return null;
  const row = item as Record<string, unknown>;
  if (typeof row.route !== 'string' || !Number.isFinite(row.viewport)) return null;
  if (typeof row.browser !== 'string' || !BROWSERS.has(row.browser)) return null;
  if (typeof row.status !== 'string') return null;
  let mode: string | undefined;
  if (row.mode !== undefined) {
    if (typeof row.mode !== 'string' || !SAFE_MODE_RE.test(row.mode.trim())) return null;
    mode = isNamedMode(row.mode) ? row.mode.trim() : undefined;
  }
  const texts = (Array.isArray(row.texts) ? row.texts : []).filter(
    (text): text is { suffix: string; body: string; before?: unknown } => /^\.(aria\.txt|json|md)$/.test(String(text?.suffix)) && typeof text.body === 'string',
  );
  const modeConfig =
    row.modeConfig && typeof row.modeConfig === 'object' && !Array.isArray(row.modeConfig)
      ? (row.modeConfig as CaptureModeConfig)
      : undefined;
  return {
    // A report from an earlier version can have the codes of the letters.
    route: readableName(row.route),
    viewport: Number(row.viewport),
    browser: row.browser as BrowserEngine,
    ...(mode ? { mode } : {}),
    ...(modeConfig ? { modeConfig } : {}),
    status: row.status as ReviewShot['status'],
    error: typeof row.error === 'string' ? row.error : undefined,
    current: typeof row.current === 'string' ? row.current : undefined,
    baseline: typeof row.baseline === 'string' ? row.baseline : undefined,
    diff: typeof row.diff === 'string' ? row.diff : undefined,
    fingerprint:
      row.fingerprint && typeof row.fingerprint === 'object'
        ? (row.fingerprint as RendererFingerprint)
        : undefined,
    ...(row.hasSecret === true ? { hasSecret: true } : {}),
    ...(typeof row.lastSlash === 'boolean' ? { lastSlash: row.lastSlash } : {}),
    discoveredVia:
      typeof row.discoveredVia === 'string' ? (row.discoveredVia as Route['discoveredVia']) : undefined,
    ...(texts.length > 0 ? { texts: texts.map(({ suffix, body, before }) => ({ suffix, body: redact(body), ...(typeof before === 'string' || before === null ? { before } : {}) })) } : {}),
    colorScheme: row.colorScheme === 'light' || row.colorScheme === 'dark' ? row.colorScheme : undefined,
  };
}

function safePath(root: string, rel: string): string | null {
  if (isAbsolute(rel)) return null;
  const full = resolve(root, rel);
  const base = resolve(root);
  const fromBase = relative(base, full);
  if (fromBase.startsWith(`..${sep}`) || fromBase === '..') return null;
  return full;
}

/** Resolved file, or null when the path is missing or its real path leaves root. */
function readableInside(root: string, rel: string): string | null {
  const full = safePath(root, rel);
  if (!full || !existsSync(full)) return null;
  let realFile: string;
  let realRoot: string;
  try {
    realFile = realpathSync(full);
    realRoot = realpathSync(resolve(root));
  } catch {
    return null;
  }
  const fromRoot = relative(realRoot, realFile);
  if (fromRoot.startsWith(`..${sep}`) || fromRoot === '..' || isAbsolute(fromRoot)) return null;
  return realFile;
}

function displayPaths(reportDir: string, shot: ReviewShot): ShotPaths {
  const show = (rel: string | undefined): string => {
    if (!rel) return '(missing)';
    const full = safePath(reportDir, rel);
    return full ?? '(missing)';
  };
  return { baseline: show(shot.baseline), current: show(shot.current), diff: show(shot.diff) };
}

function label(shot: Pick<ReviewShot, 'route' | 'viewport' | 'browser' | 'mode'>): string {
  const modeTag = isNamedMode(shot.mode) ? ` (${shot.mode.trim()})` : '';
  return `${shot.route} @ ${shot.viewport}px${modeTag} [${shot.browser}]`;
}

function auditLine(row: Prepared, user: string, time: string): string {
  const next = createHash('sha256').update(row.bytes).digest('hex');
  const modeField = isNamedMode(row.shot.mode) ? ` mode=${row.shot.mode.trim()}` : '';
  return `audit route=${row.shot.route} viewport=${row.shot.viewport}${modeField} browser=${row.shot.browser} old=${row.oldSha} new=${next} user=${user} time=${time}`;
}

function gitUser(cwd: string): string {
  try {
    const name = execFileSync('git', ['config', 'user.name'], {
      cwd,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      env: gitEnv(),
    }).trim();
    if (name) return name;
  } catch {
    // A repo without user.name still records an acceptance.
  }
  return process.env.USER || process.env.USERNAME || 'unknown';
}

/**
 * CLI entry for `frontguard review`. The bin calls this so the option
 * strings stay small enough for the published bundle ceiling.
 */
export async function reviewCli(
  opts: Record<string, unknown>,
  load: (opts: Record<string, unknown>) => Promise<FrontguardConfig>,
): Promise<number> {
  const confirmBaselines = opts.confirmBaselines === true;
  const judgeMode = opts.mode === 'judge';
  const blocked = baselineWriteBlockReason({
    writing: true,
    confirmBaselines,
    judgeMode,
    command: 'review',
  });
  if (blocked) {
    logger.error(blocked);
    return 2;
  }
  const fromDir = typeof opts.from === 'string' ? opts.from : undefined;
  // `monitor` works without a config, so its report has to be enough here too.
  const hasReport = existsSync(join(fromDir ?? 'frontguard-report', 'review.json'));
  const config = await load({ ...opts, hasReport });
  const out = await runReview({
    cwd: process.cwd(),
    reportDir: fromDir ?? config.outputDir,
    from: fromDir !== undefined,
    filter: typeof opts.filter === 'string' ? opts.filter : undefined,
    all: opts.all === true,
    confirmBaselines,
    judgeMode,
    config,
  });
  if (out.exitCode === 130) logger.warn(out.message);
  else if (out.exitCode !== 0) logger.error(out.message);
  else if (out.written.length === 0) logger.info(out.message);
  else {
    const them = out.written.length === 1 ? 'it' : 'them';
    logger.info(`${out.message} ${beforePush(undefined, '  ')}Share ${them} with CI:\n    ${pushCommand()}`);
  }
  return out.exitCode;
}

/**
 * Sidecar next to `report.html`. Image names match the HTML report.
 * A failure here must not fail the report.
 */
export function writeReviewManifest(result: RunResult, outputDir: string): void {
  const routes = [...new Set(result.diffs.map((diff) => diff.route.path))];
  const shots = routes.flatMap((path, index) => {
    const diffs = result.diffs.filter((diff) => diff.route.path === path);
    const fragment = filenameFragment(path);
    return diffs.flatMap((diff, diffIdx) => {
      // Its left picture is a design, so there is nothing to approve. The names of the pictures count it.
      if (diff.design) return [];
      const prefix = `${index}_${fragment}_${diff.viewport}_${diff.browser}_${diffIdx}`;
      const file = (buf: Buffer | undefined, kind: string): string | undefined =>
        buf && buf.length > 0 ? `images/${prefix}_${kind}.png` : undefined;
      const mode = isNamedMode(diff.mode ?? diff.route.mode)
        ? (diff.mode ?? diff.route.mode)!.trim()
        : undefined;
      const modeConfig = diff.modeConfig ?? diff.route.modeConfig;
      const texts = (result.baselineUpdate ? [] : result.textSnapshots ?? []).flatMap((row) =>
        row.body !== undefined && row.route === path && row.viewport === diff.viewport && row.browser === diff.browser && row.mode === mode
          ? [{ suffix: textSuffix(row.kind), body: row.body, before: row.before }]
          : [],
      );
      return {
        route: path,
        viewport: diff.viewport,
        browser: diff.browser,
        ...(mode ? { mode } : {}),
        ...(modeConfig ? { modeConfig } : {}),
        status: diff.status,
        ...(diff.status === 'error' && diff.error ? { error: redact(diff.error) } : {}),
        ...(diff.route.address === undefined ? {} : { hasSecret: true }),
        ...(diff.route.lastSlash === undefined ? {} : { lastSlash: diff.route.lastSlash }),
        discoveredVia: diff.route.discoveredVia,
        colorScheme: diff.route.colorScheme ?? result.config.colorScheme ?? 'light',
        current: file(diff.currentImage, 'current'),
        baseline: file(diff.baselineImage, 'baseline'),
        diff: file(diff.diffImage, 'diff'),
        ...(texts.length > 0 ? { texts } : {}),
        fingerprint: currentFingerprint(
          diff.browser,
          captureRunnerForWrite(diff.route),
          mode ? { name: mode, settings: modeConfig ?? {} } : undefined,
        ),
      };
    });
  });
  const source = currentSource();
  const payload = {
    shots,
    ...(source ? { source } : {}),
    ...(result.otherPages ? { otherPages: result.otherPages } : {}),
    ...(result.accessibility?.length ? { accessibility: redactDeep(result.accessibility) } : {}),
  };
  try {
    writeFileSync(join(outputDir, 'review.json'), `${JSON.stringify(payload)}\n`);
  } catch (err) {
    logger.debug(
      `Could not write review.json: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  try {
    removeOldImages(outputDir, JSON.stringify(payload));
  } catch (err) {
    logger.debug(`Could not remove old report images: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * Removes screenshots of earlier runs that neither `report.html` nor `review.json` shows.
 * Only names that a report gives its images are touched. `outputDir` can hold other files.
 */
function removeOldImages(outputDir: string, review: string): void {
  const used = readFileSync(join(outputDir, 'report.html'), 'utf8') + review;
  for (const name of readdirSync(join(outputDir, 'images'))) {
    if (/^\d+_.+_\d+_(baseline|current|diff)\.png$/.test(name) && !used.includes(`images/${name}`)) {
      rmSync(join(outputDir, 'images', name));
    }
  }
}

/** Same fragment as the HTML report's image names. */
function filenameFragment(route: string): string {
  return route.replace(/[^a-zA-Z0-9]/g, '_').replace(/^_+/, '').slice(0, 60) || '_root';
}

export function oldShaFromManifest(
  manifest: ReturnType<typeof emptyBaselineManifest>,
  shot: ReviewShot,
): string {
  const key = baselineSnapshotKey(shot.viewport, shot.browser, shot.mode);
  return manifest.routes?.[shot.route]?.snapshots?.[key]?.sha256 ?? 'absent';
}
