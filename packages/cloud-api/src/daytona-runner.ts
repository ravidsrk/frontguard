import { Daytona } from '@daytona/sdk';
import type { SuggestedFix } from './types.js';
import { redact } from './cli/utils/redact.js';
import { orphanBaselinePath } from './storage/screenshots.js';
import { BASELINE_GONE, BASELINE_NOT_RESTORED, NO_IMAGE_STORAGE } from './expected-pages.js';
import { withRetry } from './retry.js';
import { SandboxError, stepError } from './sandbox-error.js';
import { MASK_SCRIPT } from './mask-script.js';
import { assertSafeRoutePaths } from './security/render-target.js';

/** Image for a sandbox without the snapshot, and base of the snapshot itself. */
export const SANDBOX_IMAGE = 'node:26-bookworm';

/** Pinned CLI release — constant so Workers/Docker bundles do not depend on relative fs reads. */
export const FRONTGUARD_CLI_VERSION = '0.3.0'; // allow-version-drift

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Minimal R2 surface {@link restoreBaselines} needs to fetch baseline bytes. */
export interface BaselineBucket {
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
}

/** A single prior baseline screenshot to restore into the sandbox. */
export interface BaselineToRestore {
  route: string;
  viewport: number;
  browser: string;
  /** R2 object key holding the baseline PNG bytes. */
  r2Key: string;
  /** The run in which somebody accepted this look of the page. */
  acceptedIn?: string;
}

/**
 * Prior baselines to seed into the sandbox before `frontguard run`. The caller
 * (the `/v1/run` handler) resolves the project's approved-baseline run and its
 * screenshot records — the route metadata lives in D1, not recoverable from the
 * R2 key slug — and hands them here with the R2 bucket to read the bytes from.
 */
export interface BaselineRestore {
  /** Without one, there are no `baselines`. */
  bucket?: BaselineBucket;
  baselines: BaselineToRestore[];
  /** Pages that should have a baseline, but there is none to restore. */
  missing?: MissingBaseline[];
}

/** A page that is not compared because its baseline is not there, and why. */
export interface MissingBaseline {
  route: string;
  viewport: number;
  browser: string;
  reason: string;
}

export interface RunRequest {
  url: string;
  /** `path` is the name of the page. `opens` is what the CLI is given, which can have a secret in it. */
  routes: Array<{ path: string; opens?: string }>;
  viewports: number[];
  browsers: string[];
  /** Maximum changed-pixel ratio from 0 to 1. */
  threshold: number;
  maxHeight?: number;
  viewportHeight?: number;
  ai?: { provider: string; model?: string };
  openaiKey?: string;
  anthropicKey?: string;
  /** Daytona API key — Workers must pass it explicitly (no Node env). */
  daytonaApiKey?: string;
  /**
   * Prior baselines to restore before the run (cloud-1). When absent (first run
   * for a project, or no R2 binding), the run proceeds with no baselines and
   * every screenshot is a new baseline — the previous, regression-blind
   * behaviour.
   */
  baselineRestore?: BaselineRestore;
  /** Saved regions to leave out of the comparison. */
  masks?: MaskRegion[];
  /**
   * Stores the images while the sandbox is there, so that they need not be in memory all at once. Without it they come
   * with the result. One that cannot be read is not stored, and `judgeResults` lets no first picture pass that was not.
   */
  onImages?: (images: SandboxScreenshot[]) => Promise<void>;
}

/** A rectangle of one page at one width, in image pixels. */
export interface MaskRegion {
  route: string;
  viewport: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

type ReadImage = () => Promise<Uint8Array>;
/** How long one image may take, in seconds. The SDK would wait for half an hour. */
const IMAGE_TIMEOUT_S = 30;
/** How long all images of a run may take together. Then the others count as not read, so that a sandbox that stalls cannot use up the time of the Worker. */
const ALL_IMAGES_TIMEOUT_MS = 5 * 60_000;

/** A screenshot PNG in the sandbox, awaiting persistence. */
export interface SandboxScreenshot {
  /** Reporter image basename, e.g. `home_1440_chromium_0_baseline`. */
  name: string;
  type: 'baseline' | 'current' | 'diff';
  /** Read from the sandbox, or how to do that while it is there. */
  bytes: Uint8Array | ReadImage;
  /** The page it shows, when the name could be matched to a result. */
  route?: string;
}

export interface RunResult {
  results: Array<{
    route: string;
    viewport: number;
    browser: string;
    status: string;
    /** Changed pixels in percentage points from 0 to 100. */
    diffPercentage: number;
    classification?: string;
    explanation?: string;
    timestamp: string;
    /** Set when the CLI diffed this route against a baseline image. */
    comparisonMethod?: 'byte-identical' | 'pixelmatch';
    /** Another site that a page without a baseline led to. */
    landed?: string;
    truncatedHeight?: number;
    hiddenBelow?: number;
    /** Why the page was not captured or not compared. */
    error?: string;
    /** AI-generated fix emitted by the CLI report, when present. */
    suggestedFix?: SuggestedFix;
  }>;
  reportHtml: string;
  /** Milliseconds from the sandbox's start to its last use, installation included, but not the time in which images were stored. */
  duration: number;
  /** Screenshot PNGs of `{outputDir}/images/` (may be empty). */
  screenshots: SandboxScreenshot[];
  /** Baselines that did not get into the sandbox. */
  notRestored?: MissingBaseline[];
  /** Pages that the CLI left out, and why. */
  notChecked?: string[];
  notCheckedReasons?: Record<string, string>;
}

// ---------------------------------------------------------------------------
// Snapshot: a sandbox image with the CLI and its browsers already installed
// ---------------------------------------------------------------------------

/** The CLI version is part of the name, so a new version never uses old browsers. */
export const FRONTGUARD_SNAPSHOT = `frontguard-cli-${FRONTGUARD_CLI_VERSION.replaceAll('.', '-')}`;

/** Command that installs the CLI. */
export const INSTALL_CLI_COMMAND = `npm install -g @frontguard/cli@${FRONTGUARD_CLI_VERSION}`;

/** Installs browsers with the CLI's own Playwright, because each release needs its own builds. */
export function installBrowsersCommand(browsers: readonly string[]): string {
  return `npm exec --yes --package=@frontguard/cli@${FRONTGUARD_CLI_VERSION} -- playwright install --with-deps ${browsers.join(' ')}`;
}

/**
 * CLI invocation for a sandbox run.
 *
 * `frontguard run` accepts `--output console|json` and has no `--reporter`
 * flag. `--output json` prints the run document on stdout; the HTML reporter
 * always writes `report.html` under `config.outputDir`. Passing `--reporter`
 * or a directory to `--output` makes the CLI exit before it compares.
 */
export function sandboxRunCommand(configPath: string): string {
  return `frontguard run --config ${configPath} --output json`;
}

function commandOutput(execResult: unknown): string {
  if (typeof execResult === 'string') return execResult;
  if (execResult && typeof execResult === 'object' && 'result' in execResult) {
    const result = (execResult as { result?: unknown }).result;
    return typeof result === 'string' ? result : '';
  }
  return '';
}

/** Runs a setup command and fails with its output when it does not succeed. */
async function runStep(
  sandbox: BaselineExecSandbox,
  what: string,
  command: string,
  cwd: string | undefined,
  timeoutSeconds: number,
): Promise<void> {
  const result = await sandbox.process.executeCommand(command, cwd, undefined, timeoutSeconds);
  const exitCode = commandExitCode(result);
  if (exitCode !== 0) throw stepError(what, exitCode, outputTail(result));
}

function commandExitCode(execResult: unknown): number {
  const code = (execResult as { exitCode?: unknown } | null)?.exitCode;
  return typeof code === 'number' ? code : 0;
}

/** The end of a command's output, where the reason for a failure is. */
function outputTail(execResult: unknown): string {
  const output = commandOutput(execResult).trim();
  return output ? `: ${output.slice(-500)}` : '';
}

function comparisonMethodOf(value: unknown): 'byte-identical' | 'pixelmatch' | undefined {
  return value === 'pixelmatch' || value === 'byte-identical' ? value : undefined;
}

function suggestedFixOf(value: unknown): SuggestedFix | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const fix = value as Record<string, unknown>;
  if (typeof fix.fixType !== 'string' || typeof fix.patch !== 'string') return undefined;
  return {
    fixType: fix.fixType,
    category: typeof fix.category === 'string' ? fix.category : '',
    patch: fix.patch,
    confidence: typeof fix.confidence === 'number' ? fix.confidence : 0,
    explanation: typeof fix.explanation === 'string' ? fix.explanation : '',
    ...(typeof fix.target === 'string' ? { target: fix.target } : {}),
  };
}

function resultFromRecord(row: Record<string, unknown>): RunResult['results'][number] | null {
  if (typeof row.route !== 'string' || typeof row.viewport !== 'number') return null;
  const ai = row.aiAnalysis;
  const aiClassification =
    ai && typeof ai === 'object' && typeof (ai as { classification?: unknown }).classification === 'string'
      ? (ai as { classification: string }).classification
      : undefined;
  const aiExplanation =
    ai && typeof ai === 'object' && typeof (ai as { explanation?: unknown }).explanation === 'string'
      ? (ai as { explanation: string }).explanation
      : undefined;
  const comparisonMethod = comparisonMethodOf(row.comparisonMethod);
  const suggestedFix = suggestedFixOf(row.suggestedFix);
  return {
    route: row.route,
    viewport: row.viewport,
    browser: typeof row.browser === 'string' ? row.browser : 'chromium',
    status: typeof row.status === 'string' ? row.status : 'error',
    diffPercentage: typeof row.diffPercentage === 'number' ? row.diffPercentage : 0,
    ...(typeof row.classification === 'string'
      ? { classification: row.classification }
      : aiClassification
        ? { classification: aiClassification }
        : {}),
    ...(typeof row.explanation === 'string'
      ? { explanation: row.explanation }
      : aiExplanation
        ? { explanation: aiExplanation }
        : {}),
    timestamp: typeof row.timestamp === 'string' ? row.timestamp : new Date().toISOString(),
    ...(comparisonMethod ? { comparisonMethod } : {}),
    ...(typeof row.landed === 'string' ? { landed: row.landed } : {}),
    ...(typeof row.truncatedHeight === 'number' ? { truncatedHeight: row.truncatedHeight } : {}),
    ...(typeof row.hiddenBelow === 'number' ? { hiddenBelow: row.hiddenBelow } : {}),
    ...(typeof row.error === 'string' ? { error: row.error } : {}),
    ...(suggestedFix ? { suggestedFix } : {}),
  };
}

/** What the CLI printed as JSON, after anything else it printed. */
function parseCliJson(text: string): unknown {
  const trimmed = text.trim();
  const start = trimmed.search(/[[{]/);
  if (start === -1) return undefined;
  try {
    return JSON.parse(trimmed.slice(start));
  } catch {
    return undefined;
  }
}

/** Which pages the CLI says that it left out. */
function notCheckedOf(text: string, asked: readonly string[]): Pick<RunResult, 'notChecked' | 'notCheckedReasons'> {
  const nameOf = (page: string) => (asked.includes(page) ? page : (asked.find((name) => redact(name) === page) ?? page));
  const { notChecked, notCheckedReasons } = (parseCliJson(text) ?? {}) as Record<string, unknown>;
  if (!Array.isArray(notChecked)) return {};
  const reasons = Object.entries(notCheckedReasons ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string');
  return {
    notChecked: notChecked.filter((page) => typeof page === 'string').map(nameOf),
    notCheckedReasons: Object.fromEntries(reasons.map(([page, reason]) => [nameOf(page), reason])),
  };
}

/**
 * Gives each result the name of the page that was asked for. The CLI hides a secret in its output that the name
 * still has. When several names look alike then, their results come in the order of the pages.
 */
export function namedAsAsked(results: RunResult['results'], names: readonly string[]): RunResult['results'] {
  const known = new Set(names);
  const seen = new Map<string, number>();
  return results.map((row) => {
    if (known.has(row.route)) return row;
    const shot = JSON.stringify([row.route, row.viewport, row.browser]);
    const before = seen.get(shot) ?? 0;
    seen.set(shot, before + 1);
    const route = names.filter((name) => name !== row.route && redact(name) === row.route)[before];
    return route === undefined ? row : { ...row, route };
  });
}

/**
 * Parses either a legacy JSON array of result rows or the CLI `--output json`
 * document (`{ diffs: [...] }`). Returns an empty list when the text is not a
 * run payload — callers must not treat that as a successful comparison.
 */
export function parseSandboxCliOutput(text: string): RunResult['results'] {
  const parsed = parseCliJson(text);
  const rows = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { diffs?: unknown }).diffs)
      ? (parsed as { diffs: unknown[] }).diffs
      : [];
  const results: RunResult['results'] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const mapped = resultFromRecord(row as Record<string, unknown>);
    if (mapped) results.push(mapped);
  }
  return results;
}

// ---------------------------------------------------------------------------
// Execute a Frontguard run inside a Daytona sandbox
// ---------------------------------------------------------------------------

export async function executeInSandbox(request: RunRequest): Promise<RunResult> {
  // Defense-in-depth: guarantee every route path is origin-bound relative to request.url
  // before spinning up or configuring a sandbox.
  assertSafeRoutePaths(request.url, request.routes.map(({ path, opens = path }) => opens));

  // The SDK falls back to a DAYTONA_API_KEY shell variable on Node, but
  // Workers has no Node env — the caller must pass the key from the
  // Worker env binding.
  const daytona = new Daytona(request.daytonaApiKey ? { apiKey: request.daytonaApiKey } : undefined).v0;

  const envVars: Record<string, string> = request.ai
    ? {
        ...(request.openaiKey
          ? { FRONTGUARD_OPENAI_KEY: request.openaiKey, OPENAI_API_KEY: request.openaiKey }
          : {}),
        ...(request.anthropicKey
          ? { FRONTGUARD_ANTHROPIC_KEY: request.anthropicKey, ANTHROPIC_API_KEY: request.anthropicKey }
          : {}),
      }
    : {};

  /** From the snapshot, or else from the image, which needs the CLI and the browsers. */
  const start = async () => {
    try {
      const sandbox = await daytona.create(
        {
          snapshot: FRONTGUARD_SNAPSHOT,
          language: 'typescript',
          envVars,
          autoStopInterval: 5, // 5 min idle auto-stop
          autoDeleteInterval: 10, // 10 min auto-delete safety net
          ephemeral: true,
          labels: { service: 'frontguard', type: 'run' },
        },
        { timeout: 30 },
      );
      return { sandbox, needsInstall: false };
    } catch {
      // Snapshot doesn't exist yet — create from base image
      const sandbox = await daytona.create(
        {
          image: SANDBOX_IMAGE,
          resources: {
            cpu: 2,
            memory: 4, // 4 GiB for Chromium
            disk: 10,
          },
          language: 'typescript',
          envVars,
          autoStopInterval: 5,
          autoDeleteInterval: 10,
          ephemeral: true,
          labels: { service: 'frontguard', type: 'run' },
        },
        { timeout: 120 },
      );
      return { sandbox, needsInstall: true };
    }
  };
  // One that does not start gets a second try: often there was only no room for a moment.
  const { sandbox, needsInstall } = await start().catch((err: unknown) => {
    console.warn('[runs] the sandbox did not start, so this is tried again', err);
    return start();
  });

  const startTime = Date.now();
  try {
    const homeDir = (await sandbox.getUserHomeDir()) ?? '/home/daytona';

    if (needsInstall) {
      await runStep(sandbox, 'Installing the Frontguard CLI', INSTALL_CLI_COMMAND, undefined, 120);
      await runStep(
        sandbox,
        'Installing the browsers',
        installBrowsersCommand(request.browsers),
        undefined,
        300,
      );
    }

    const configPath = `${homeDir}/frontguard.config.json`;
    const outputDir = `${homeDir}/output`;

    // Build frontguard config. outputDir is where the HTML reporter writes
    // report.html and images. `--output` on the CLI is the stdout format.
    const config = {
      baseUrl: request.url,
      routes: routesWithMasks(request),
      viewports: request.viewports,
      browsers: request.browsers || ['chromium'],
      threshold: request.threshold ?? 0.01,
      ...(request.maxHeight ? { maxHeight: request.maxHeight } : {}),
      ...(request.viewportHeight ? { viewportHeight: request.viewportHeight } : {}),
      outputDir,
      ...(request.ai ? { ai: request.ai } : {}),
    };

    // Put prior baselines where the CLI reads them (cloud-1). The page of one that did not get
    // there counts as not compared. A failing command stops the run: without baselines it would
    // only look as if there were none.
    await initRepository(sandbox, homeDir);
    const { restored, notRestored } = await restoreBaselines(sandbox, request.baselineRestore, homeDir);
    if (restored.length > 0) {
      await maskBaselines(sandbox, restored, request.masks ?? [], homeDir);
      await seedBaselineOrphanBranch(sandbox, homeDir);
    }

    // Write config to sandbox filesystem
    await sandbox.fs.uploadFile(
      Buffer.from(JSON.stringify(config, null, 2)),
      configPath,
    );

    // Run frontguard inside the sandbox. cwd is pinned to homeDir so the CLI's
    // GitOrphanStorage(process.cwd()) resolves the repo we seeded above.
    const execResult = await sandbox.process.executeCommand(
      sandboxRunCommand(configPath),
      homeDir,
      undefined,
      300, // 5 min max
    );

    // Prefer a results file when one exists. The current CLI writes the run
    // document to stdout (`--output json`) and does not create results.json;
    // an empty file must not hide that stdout payload.
    let output = '';
    let results: RunResult['results'] = [];
    try {
      output = (await sandbox.fs.downloadFile(`${outputDir}/results.json`)).toString();
      results = parseSandboxCliOutput(output);
    } catch {
      results = [];
    }
    if (results.length === 0) {
      output = commandOutput(execResult);
      results = parseSandboxCliOutput(output);
    }
    const asked = request.routes.map(({ path }) => path);
    results = namedAsAsked(results, asked);
    // Exit code 1 with results only means that something changed.
    const exitCode = commandExitCode(execResult);
    if (results.length === 0 && exitCode !== 0) {
      throw stepError('frontguard run', exitCode, outputTail(execResult));
    }

    // Read HTML report from sandbox
    let reportHtml = '<p>No report generated</p>';
    try {
      const htmlBuffer = await sandbox.fs.downloadFile(`${outputDir}/report.html`);
      reportHtml = htmlBuffer.toString();
    } catch {
      // Report not generated
    }

    // The PNGs that the reporter wrote under output/images/.
    let readingMs = 0;
    const images = (await imagesIn(sandbox, `${outputDir}/images`)).map(({ bytes, ...image }) => ({
      ...image,
      route: routeOfImage(image.name, results),
      bytes: async () => {
        if (readingMs > ALL_IMAGES_TIMEOUT_MS) throw new Error('The sandbox took too long to send the images');
        const start = Date.now();
        return bytes().finally(() => (readingMs += Date.now() - start));
      },
    }));
    const screenshots: SandboxScreenshot[] = request.onImages ? images : await readAll(images);
    let duration = Date.now() - startTime;
    if (request.onImages && images.length > 0) {
      await request.onImages(images);
      duration += readingMs;
    }

    return { results, reportHtml, duration, screenshots, notRestored, ...notCheckedOf(output, asked) };
  } catch (err) {
    throw new SandboxError(err instanceof Error ? err.message : String(err), Date.now() - startTime);
  } finally {
    // Always destroy the sandbox — best-effort cleanup
    try {
      await daytona.delete(sandbox);
    } catch {
      // Sandbox may already be deleted via ephemeral + autoDeleteInterval
    }
  }
}

// ---------------------------------------------------------------------------
// Baseline restore (cloud-1)
// ---------------------------------------------------------------------------

/** Minimal sandbox surface {@link restoreBaselines} uploads through. */
interface BaselineUploadSandbox {
  fs: { uploadFile(content: Buffer | Uint8Array, remotePath: string): Promise<unknown> };
}

/** Minimal sandbox surface {@link seedBaselineOrphanBranch} runs commands on. */
interface BaselineExecSandbox {
  process: {
    executeCommand(
      command: string,
      cwd?: string,
      env?: Record<string, string>,
      timeout?: number,
    ): Promise<unknown>;
  };
}

/**
 * Download each prior baseline PNG from R2 and upload it into the sandbox at
 * the CLI's git-orphan baseline path (`baselines/<route>/<viewport>/<browser>.png`).
 * Exported for testing. One that is not there or cannot be copied does not stop the
 * others: it is in `notRestored` with the reason, so that its page counts as not compared.
 */
export async function restoreBaselines(
  sandbox: BaselineUploadSandbox,
  restore: BaselineRestore | undefined,
  workDir: string,
): Promise<{ restored: BaselineToRestore[]; notRestored: MissingBaseline[] }> {
  const restored: BaselineToRestore[] = [];
  const notRestored: MissingBaseline[] = [];
  const { bucket, baselines = [] } = restore ?? {};
  for (const b of baselines) {
    const failed = (reason: string) => notRestored.push({ route: b.route, viewport: b.viewport, browser: b.browser, reason });
    if (!bucket) {
      failed(NO_IMAGE_STORAGE);
      continue;
    }
    try {
      const bytes = await withRetry(async () => {
        const obj = await bucket.get(b.r2Key);
        return obj && Buffer.from(await obj.arrayBuffer());
      });
      if (!bytes) {
        failed(BASELINE_GONE);
        continue;
      }
      const remotePath = `${workDir}/${orphanBaselinePath(b.route, b.viewport, b.browser)}`;
      await withRetry(() => sandbox.fs.uploadFile(bytes, remotePath));
      restored.push(b);
    } catch (err) {
      console.error(`[runs] baseline ${b.r2Key} was not restored`, err);
      failed(`${BASELINE_NOT_RESTORED} (${err instanceof Error ? err.message : String(err)})`);
    }
  }
  return { restored, notRestored };
}

/** Runs git in {@link workDir}. Identity is set inline, so a sandbox with no git config can still commit. */
const git = (sandbox: BaselineExecSandbox, workDir: string, args: string) =>
  runStep(
    sandbox,
    'Preparing the baselines',
    `git -c user.email=ci@frontguard.local -c user.name="Frontguard CI" ${args}`,
    workDir,
    60,
  );

/** The CLI keeps baselines in git and stops outside a repository, also on a first run without any. */
const initRepository = (sandbox: BaselineExecSandbox, workDir: string) => git(sandbox, workDir, 'init -q');

/** Commit the staged `baselines/` tree into the `frontguard-baselines` orphan branch the CLI reads from. */
async function seedBaselineOrphanBranch(
  sandbox: BaselineExecSandbox,
  workDir: string,
): Promise<void> {
  await git(sandbox, workDir, 'checkout -q --orphan frontguard-baselines');
  // Only the images: the home directory also holds caches and credentials files.
  await git(sandbox, workDir, 'add baselines');
  await git(sandbox, workDir, 'commit -q -m "Restore baselines"');
}

// ---------------------------------------------------------------------------
// Ignored regions
// ---------------------------------------------------------------------------

const maskRect = ({ x, y, width, height }: MaskRegion) => ({ x, y, width, height });

/**
 * The CLI ignores regions per route, not per width, so a route with a region at
 * one width is listed once per width.
 */
export function routesWithMasks(
  request: Pick<RunRequest, 'routes' | 'viewports' | 'masks'>,
): Array<Record<string, unknown>> {
  return request.routes.flatMap<Record<string, unknown>>(({ opens, ...named }) => {
    const masks = request.masks?.filter((m) => m.route === named.path) ?? [];
    const route = { ...named, path: opens ?? named.path };
    if (!masks.some((m) => request.viewports.includes(m.viewport))) return [{ ...route }];
    return request.viewports.map((viewport) => {
      const ignore = masks.filter((m) => m.viewport === viewport).map((m) => ({ rect: maskRect(m) }));
      return { ...route, viewport: [viewport], ...(ignore.length > 0 ? { ignore } : {}) };
    });
  });
}

async function maskBaselines(
  sandbox: BaselineUploadSandbox & BaselineExecSandbox,
  baselines: BaselineRestore['baselines'],
  masks: MaskRegion[],
  workDir: string,
): Promise<void> {
  const masked = baselines
    .map((b) => ({
      file: orphanBaselinePath(b.route, b.viewport, b.browser),
      rects: masks.filter((m) => m.route === b.route && m.viewport === b.viewport).map(maskRect),
    }))
    .filter((entry) => entry.rects.length > 0);
  if (masked.length === 0) return;
  await sandbox.fs.uploadFile(Buffer.from(JSON.stringify(masked)), `${workDir}/masks.json`);
  await sandbox.fs.uploadFile(Buffer.from(MASK_SCRIPT), `${workDir}/mask-baselines.cjs`);
  await runStep(
    sandbox,
    'Masking the ignored regions',
    'node mask-baselines.cjs "$(npm root -g)"',
    workDir,
    60,
  );
}

// ---------------------------------------------------------------------------
// Screenshot download
// ---------------------------------------------------------------------------

/** A minimal structural view of the Daytona sandbox filesystem we rely on. */
interface SandboxFs {
  fs: {
    listFiles(path: string): Promise<Array<{ name: string }>>;
    downloadFile(remotePath: string, timeout?: number): Promise<Buffer>;
  };
}

/** Maps a reporter image basename to its screenshot type. */
function screenshotTypeFromName(name: string): SandboxScreenshot['type'] | null {
  if (name.endsWith('_baseline')) return 'baseline';
  if (name.endsWith('_current')) return 'current';
  if (name.endsWith('_diff')) return 'diff';
  return null;
}

/** Filename-safe form of a route in the HTML report's image names. */
function routeFragment(route: string): string {
  return route.replace(/[^a-zA-Z0-9]/g, '_').replace(/^_+/, '').slice(0, 60) || '_root';
}

/** Image names start with the position of the route among the results, `2_about_1440_chromium_0_diff`. */
function routeOfImage(name: string, results: RunResult['results']): string | undefined {
  const index = /^\d+(?=_)/.exec(name)?.[0];
  if (!index) return undefined;
  const route = [...new Set(results.map((r) => r.route))][Number(index)];
  return route && name.startsWith(`${index}_${routeFragment(route)}_`) ? route : undefined;
}

/** The images with their bytes, without those that cannot be read. */
async function readAll(images: Array<SandboxScreenshot & { bytes: ReadImage }>): Promise<SandboxScreenshot[]> {
  const read: SandboxScreenshot[] = [];
  for (const image of images) {
    try {
      read.push({ ...image, bytes: await image.bytes() });
    } catch (err) {
      console.error(`[runs] image ${image.name} was not read from the sandbox`, err);
    }
  }
  return read;
}

/** Every `*.png` that the HTML reporter wrote under `imagesDir`, unread. None when the directory is missing. */
async function imagesIn(sandbox: SandboxFs, imagesDir: string): Promise<Array<SandboxScreenshot & { bytes: ReadImage }>> {
  let entries: Array<{ name: string }>;
  try {
    entries = await sandbox.fs.listFiles(imagesDir);
  } catch {
    return [];
  }
  return entries.flatMap((entry) => {
    const name = entry.name.slice(0, -4);
    const type = entry.name.endsWith('.png') && screenshotTypeFromName(name);
    if (!type) return [];
    return { name, type, bytes: async () => new Uint8Array(await withRetry(() => sandbox.fs.downloadFile(`${imagesDir}/${entry.name}`, IMAGE_TIMEOUT_S))) };
  });
}
