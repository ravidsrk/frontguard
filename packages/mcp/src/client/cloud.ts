/**
 * Thin client for the Frontguard Cloud API and local CLI report adapter.
 *
 * Only the surface the MCP tools need: list runs, fetch a run by id,
 * approve baselines. The whole package intentionally avoids depending on
 * `@frontguard/cli` at runtime — it carries Playwright and Daytona, both
 * of which are huge and not needed inside a stdio MCP server.
 *
 * `FRONTGUARD_API_URL` sets the endpoint; point it at a self-hosted cloud-api
 * (`https://`) or local `wrangler dev` (`http://localhost:...`).
 *
 * @module client/cloud
 */

import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { validateCloudApiUrl, type FrontguardAuth } from '../auth.js';

// ---------------------------------------------------------------------------
// Wire-format types (kept loose — the cloud-api owns the source of truth).
// ---------------------------------------------------------------------------

export interface CloudDiffCluster {
  id?: number;
  bbox?: { x: number; y: number; width: number; height: number };
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  targetSelector?: string;
}

export interface CloudRunResult {
  route: string;
  viewport: number;
  /** Browser engine (chromium/firefox/webkit). Disambiguates multi-browser runs. */
  browser?: string;
  /** Capture mode, such as `dark`, when the page was captured in more than one. */
  mode?: string;
  status: string;
  /** Only in a local report: the shot was compared with a design, and `tolerance` is the limit from 0 to 1. */
  design?: { tolerance: number };
  diffPercentage: number;
  classification?: string;
  explanation?: string;
  timestamp: string;
  suggestedFix?: CloudSuggestedFix;
  /** Stable id assigned by the cloud-api when present; we synthesize one otherwise. */
  diffId?: string;
  clusters?: CloudDiffCluster[];
  /** Only in a local report: height of the whole page, when only its top was captured. */
  truncatedHeight?: number;
  /** Only in a local report: pixels that a part of the page hides, because it scrolls for itself. */
  hiddenBelow?: number;
}

export interface CloudSuggestedFix {
  fixType: 'css' | 'html' | 'config';
  category: string;
  patch: string;
  confidence: number;
  explanation: string;
  target?: string;
  verified?: boolean;
}

export interface CloudHorizontalOverflow {
  route: string;
  viewport: number;
  browser?: string;
  mode?: string;
  innerWidth: number;
  scrollWidth: number;
  /** True only when a visible unclipped box passes the right edge. */
  flagged: boolean;
  elements: Array<{ selector: string; overflowPx: number }>;
}

export interface CloudRun {
  id: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  url: string;
  routes?: Array<{ path: string }>;
  viewports?: number[];
  browsers?: string[];
  threshold?: number;
  createdAt: string;
  completedAt?: string;
  duration?: number;
  results: CloudRunResult[] | null;
  reportUrl: string | null;
  baselinesApproved?: boolean;
  /** Present on CLI JSON reports. Does not change pixel status. */
  horizontalOverflow?: CloudHorizontalOverflow[];
  /** Only in a local report: why the accessibility check fails the run. */
  accessibilityFailure?: string;
  /** Only in a local report: this run saved baselines, so its `new` results have one now. */
  baselineUpdate?: boolean;
  /** Only in a local report: the run compared no pages, because it captured none or judged them instead. */
  nothingCompared?: 'no-shots' | 'judged';
  /** Only in a local report: how the setup differs from the baselines, when that fails the run. */
  setupMismatch?: string[];
  /** Only in a local report: a page over its performance budget fails the run. */
  perfBudgetFailed?: boolean;
  /** Only in a local report: pages are captured up to this many pixels. */
  maxHeight?: number;
  /** Only in a local report: pages that the run left out. */
  notChecked?: string[];
  /** Why it left a page out, when `onlyChanged` is not the reason. */
  notCheckedReasons?: Record<string, string>;
  projectId?: string;
  error?: string;
  github?: {
    owner: string;
    repo: string;
    prNumber?: number;
    commitSha?: string;
  };
}

export interface CloudListRunsResponse {
  runs: CloudRun[];
  total: number;
}

export interface CloudApproveResponse {
  approved: boolean;
  runId: string;
  /** Present when the cloud-api explicitly reports whether screenshots were promoted. */
  screenshotsPromoted?: boolean;
  /** Pictures that are no baselines after this approval, because their pages were not compared, another reviewer rejected them or their new screenshots were not stored. */
  notSaved?: NotSaved[];
}

export interface NotSaved {
  route: string;
  viewport: number;
  browser: string;
}

// ---------------------------------------------------------------------------
// Security constants, secret redaction, and runId validation
// ---------------------------------------------------------------------------

/** Strict allowlist for run IDs interpolated into REST paths (blocks `.`, `..`, `%2F`, `/`). */
export const RUN_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;

/** Default HTTP timeout for Cloud API requests (30 seconds). */
export const DEFAULT_CLOUD_TIMEOUT_MS = 30_000;

/** Default maximum HTTP response size accepted from Cloud API (10 MiB). */
export const MAX_CLOUD_RESPONSE_BYTES = 10 * 1024 * 1024;

/** Maximum local report JSON file size accepted in local-report mode (25 MiB). */
export const MAX_LOCAL_REPORT_BYTES = 25 * 1024 * 1024;

/** Cloud error bodies are cut to this many characters before they reach the agent (#379). */
export const ERROR_BODY_LIMIT = 300;

const MAX_ERROR_READ_BYTES = 64 * 1024;

// Same list as `packages/cli/src/utils/redact.ts`. A token never starts inside a
// word, so `/risk-assessment-…` and `.task-list-…` are left alone.
const TOKEN_PREFIXES = [
  'sk-(?:proj-|ant-)?[a-zA-Z0-9_-]{20,}',
  'sk_(?:live|test)_[a-zA-Z0-9]{20,}',
  'anthropic-[a-zA-Z0-9_-]{20,}',
  'AIza[0-9A-Za-z_-]{20,}',
  'fg_[a-zA-Z0-9_-]{8,}',
  'figd_[a-zA-Z0-9_-]{16,}',
  'github_pat_[a-zA-Z0-9_]{22,}',
  'gh[pousr]_[a-zA-Z0-9]{36,}',
  'glpat-[a-zA-Z0-9_-]{20,}',
  'xai-[a-zA-Z0-9]{20,}',
  '(?:AKIA|ASIA)[0-9A-Z]{16}',
  'xox[bpors]-[a-zA-Z0-9-]{10,}',
  'vercel_[a-zA-Z0-9_-]{24,}',
];
const SECRET_PATTERNS: readonly RegExp[] = [
  new RegExp(`(?<![a-zA-Z0-9])(?:${TOKEN_PREFIXES.join('|')})`, 'g'),
  /\b(?:Bearer|Basic)\s+[a-zA-Z0-9_\-/.+=]{12,}/gi,
];

const KV_SECRET_RE =
  /((?:x-api-key|x-goog-api-key|authorization|api[_-]?key|token|secret|password)["']?\s*[:=]\s*["']?)[a-zA-Z0-9_\-/.+=]{12,}(["']?)/gi;

/** `acme.com`, `localhost:3000`, and text after it. Then no login begins here. */
const HOST = String.raw`(?:(?:[\p{L}\p{N}_-]+\.)+[\p{L}\p{N}_-]+|localhost)(?::\d{1,5})?[,;|&\\?#]|[\w-]+:\d{1,5}[?#]`;

/** Some `signs`, also with an `@` between them when no host follows it. */
const withAt = (signs: string): string => `${signs}(?:@(?!${HOST})${signs})*`;

/**
 * The login of an address, such as `https://user:pass@host`. It is followed by free text in a snapshot, as in
 * `"url":"https://acme.com","email":"hi@acme.com"`. So a name alone ends where a word does, and only a password
 * can have other signs, but never a quote or a bracket. A password can have an `@` too.
 * This is a copy from `packages/cli/src/utils/redact.ts`.
 */
const URL_USERINFO_RE = new RegExp(
  String.raw`\b([a-z][a-z0-9+.-]{0,30}:\/\/)(?!${HOST})(?:${withAt(String.raw`[^\s/?#"'\x60<>()[\]{},;|&\\:@]*`)}:` +
    String.raw`${withAt(String.raw`[^\s/"'\x60<>()[\]{}@]*`)}|[\p{L}\p{N}._~%+=!$-]+)@`,
  'giu',
);
const URL_QUERY_SECRET_RE = /([?&](?:key|api_key|apikey|token|access_token|secret)=)[^&\s"'<>]+/gi;

/** Redact tokens, API keys, URL userinfo, and an optional literal secret from text. */
export function redactSecrets(text: string, literalSecret?: string): string {
  if (!text) return text;
  let out = text;
  if (literalSecret && literalSecret.length >= 4) {
    out = out.replaceAll(literalSecret, '[REDACTED]');
  }
  out = out.replace(URL_USERINFO_RE, '$1REDACTED@');
  out = out.replace(URL_QUERY_SECRET_RE, '$1REDACTED');
  out = out.replace(KV_SECRET_RE, '$1[REDACTED]$2');
  for (const re of SECRET_PATTERNS) {
    re.lastIndex = 0;
    out = out.replace(re, '[REDACTED]');
  }
  return out;
}

/** True when `runId` satisfies {@link RUN_ID_PATTERN}. */
export function isValidRunId(runId: string): boolean {
  return typeof runId === 'string' && RUN_ID_PATTERN.test(runId);
}

/** Validate `runId` against {@link RUN_ID_PATTERN} or throw an error. */
export function assertValidRunId(runId: string): string {
  if (!isValidRunId(runId)) {
    throw new Error(
      'Invalid run_id format — must match /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/ (no path separators or traversal segments).',
    );
  }
  return runId;
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

export type CloudClientMode = 'local-report' | 'cloud-api';

export interface CloudClientOptions {
  /** Override the global `fetch` (used by tests). */
  fetch?: typeof fetch;
  /** Execution mode of this client instance. */
  mode?: CloudClientMode;
  /** Request timeout in milliseconds (default: 30s). */
  timeoutMs?: number;
  /** Maximum response body size in bytes (default: 10 MiB). */
  maxResponseBytes?: number;
}

/**
 * Turn a raw cloud-api error body into one short, secret-redacted line: drop
 * scripts, styles and tags (proxies answer 502 with whole HTML pages), collapse
 * whitespace, and cap the result at `limit` characters.
 */
export function summarizeErrorBody(
  body: string,
  limit: number = ERROR_BODY_LIMIT,
  literalSecret?: string,
): string {
  const looksLikeHtml = /<!doctype|<\/?[a-z][a-z0-9]*(?:\s[^>]*)?\/?>/i.test(body);
  const plain = looksLikeHtml
    ? body
        .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
        .replace(/<!--[\s\S]*?-->/g, ' ')
        .replace(/<[^>]*>/g, ' ')
        .replace(/<[^>]*$/, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, "'")
        .replace(/&amp;/gi, '&')
    : body;
  const text = redactSecrets(plain, literalSecret).replace(/\s+/g, ' ').trim();
  return text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text;
}

/**
 * What an agent (or its user) should check for a given status. A local
 * report has no API key or URL, so only its 404 gets a hint, and that hint
 * points at the report instead of FRONTGUARD_API_URL.
 */
export function cloudApiErrorHint(
  status: number,
  mode: CloudClientMode = 'cloud-api',
): string | null {
  if (mode === 'local-report') {
    return status === 404
      ? 'Check the run id. A local report holds one run; list_regressions with pr_id "latest" returns its diffIds.'
      : null;
  }
  if (status === 401 || status === 403) return 'Check FRONTGUARD_API_KEY.';
  if (status === 404) return 'Check the run id and FRONTGUARD_API_URL.';
  if (status === 429 || status >= 500) {
    return 'The cloud-api is unavailable. Retry later or check FRONTGUARD_API_URL.';
  }
  if (status >= 200 && status < 300) {
    return 'The response was not JSON. Check that FRONTGUARD_API_URL points at a Frontguard cloud-api.';
  }
  return null;
}

export class CloudApiError extends Error {
  /** {@link body} without markup and with secrets redacted, capped at {@link ERROR_BODY_LIMIT} characters. */
  public readonly summary: string;

  constructor(
    public status: number,
    public method: string,
    public path: string,
    public body: string,
    /** Which client failed: the cloud-api or the local report adapter. */
    public mode: CloudClientMode = 'cloud-api',
    literalSecret?: string,
  ) {
    const summary = summarizeErrorBody(body, ERROR_BODY_LIMIT, literalSecret);
    super(
      `Frontguard ${mode === 'local-report' ? 'local report' : 'cloud-api'} ${method} ${path} failed: ${status} ${summary}`,
    );
    this.name = 'CloudApiError';
    this.summary = summary;
  }
}

function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return (err as { name?: string } | null)?.name === 'AbortError';
}

function isRedirectError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { message?: unknown; cause?: unknown };
  const msg = typeof e.message === 'string' ? e.message : '';
  const causeMsg =
    e.cause && typeof e.cause === 'object' && typeof (e.cause as { message?: unknown }).message === 'string'
      ? (e.cause as { message: string }).message
      : '';
  return /redirect/i.test(msg) || /redirect/i.test(causeMsg);
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(new DOMException('The operation was aborted', 'AbortError'));
  }
  return new Promise<T>((resolvePromise, rejectPromise) => {
    const onAbort = () => rejectPromise(new DOMException('The operation was aborted', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolvePromise(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        rejectPromise(err);
      },
    );
  });
}

async function readResponseTextBounded(
  res: Response,
  maxBytes: number,
  signal: AbortSignal,
  truncateOnLimit: boolean,
): Promise<string> {
  const contentLengthRaw =
    res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-length') : null;
  if (!truncateOnLimit && contentLengthRaw !== null) {
    const len = Number(contentLengthRaw);
    if (Number.isFinite(len) && len > maxBytes) {
      await res.body?.cancel?.().catch(() => {});
      throw new Error(`Response exceeded ${maxBytes}-byte size limit.`);
    }
  }

  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    const onAbort = () => {
      void reader.cancel().catch(() => {});
    };
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      for (;;) {
        const { done, value } = await raceWithAbort(reader.read(), signal);
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        if (total + value.byteLength > maxBytes) {
          if (truncateOnLimit) {
            const remaining = Math.max(0, maxBytes - total);
            if (remaining > 0) chunks.push(value.subarray(0, remaining));
            await reader.cancel().catch(() => {});
            break;
          }
          await reader.cancel().catch(() => {});
          throw new Error(`Response exceeded ${maxBytes}-byte size limit.`);
        }
        chunks.push(value);
        total += value.byteLength;
      }
    } finally {
      signal.removeEventListener('abort', onAbort);
      reader.releaseLock();
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  const text = await raceWithAbort(res.text(), signal);
  const byteLen = Buffer.byteLength(text, 'utf8');
  if (byteLen > maxBytes) {
    if (truncateOnLimit) {
      return Buffer.from(text, 'utf8').subarray(0, maxBytes).toString('utf8');
    }
    throw new Error(`Response exceeded ${maxBytes}-byte size limit.`);
  }
  return text;
}

export class CloudClient {
  private readonly fetchImpl: typeof fetch;
  private readonly apiUrl: string;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;
  public readonly mode: CloudClientMode;

  constructor(
    private readonly auth: FrontguardAuth,
    opts: CloudClientOptions = {},
  ) {
    this.fetchImpl = opts.fetch ?? globalThis.fetch;
    this.mode = opts.mode ?? 'cloud-api';
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_CLOUD_TIMEOUT_MS;
    this.maxResponseBytes = opts.maxResponseBytes ?? MAX_CLOUD_RESPONSE_BYTES;
    if (!this.fetchImpl) {
      throw new Error('Global fetch is not available — Node 18+ is required');
    }
    this.apiUrl =
      this.mode === 'local-report' ? auth.apiUrl.replace(/\/+$/, '') : validateCloudApiUrl(auth.apiUrl);
  }

  /** GET /v1/runs — list runs the API key has access to. */
  async listRuns(): Promise<CloudListRunsResponse> {
    return this.request<CloudListRunsResponse>('GET', '/v1/runs');
  }

  /** GET /v1/runs/:id — fetch a single run. */
  async getRun(runId: string): Promise<CloudRun> {
    const safeId = assertValidRunId(runId);
    return this.request<CloudRun>('GET', `/v1/runs/${encodeURIComponent(safeId)}`);
  }

  /** POST /v1/baselines/:runId/approve — record whole-run approval and promote cloud baselines. */
  async approveBaseline(runId: string): Promise<CloudApproveResponse> {
    const safeId = assertValidRunId(runId);
    return this.request<CloudApproveResponse>(
      'POST',
      `/v1/baselines/${encodeURIComponent(safeId)}/approve`,
    );
  }

  /** Alias for {@link approveBaseline} used by `promote_baseline`. */
  async approveRun(runId: string): Promise<CloudApproveResponse> {
    return this.approveBaseline(runId);
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const url = `${this.apiUrl}${path}`;
    const secret = this.mode === 'cloud-api' ? this.auth.apiKey : undefined;
    const ct = new AbortController();
    const timer = setTimeout(() => ct.abort(), this.timeoutMs);
    try {
      let res: Response;
      try {
        res = await this.fetchImpl(url, {
          method,
          headers: {
            Authorization: `Bearer ${this.auth.apiKey}`,
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal: ct.signal,
          redirect: 'error',
        });
      } catch (err) {
        if (isAbortError(err, ct.signal)) {
          throw new Error(
            `Frontguard cloud-api ${method} ${path} timed out after ${Math.round(this.timeoutMs / 1000)}s.`,
          );
        }
        if (isRedirectError(err)) {
          throw new Error(
            `Frontguard cloud-api ${method} ${path} refused a redirect to protect FRONTGUARD_API_KEY.`,
          );
        }
        const msg = redactSecrets(err instanceof Error ? err.message : String(err), secret);
        if (this.mode === 'local-report') throw new Error(msg);
        throw new Error(`Frontguard cloud-api ${method} ${path} failed: ${msg}`);
      }

      if (!res.ok) {
        const errText = await readResponseTextBounded(
          res,
          Math.min(this.maxResponseBytes, MAX_ERROR_READ_BYTES),
          ct.signal,
          true,
        ).catch(() => '');
        throw new CloudApiError(
          res.status,
          method,
          path,
          errText || res.statusText,
          this.mode,
          secret,
        );
      }

      let text: string;
      try {
        text = await readResponseTextBounded(res, this.maxResponseBytes, ct.signal, false);
      } catch (err) {
        if (isAbortError(err, ct.signal)) {
          throw new Error(
            `Frontguard cloud-api ${method} ${path} timed out while reading response body.`,
          );
        }
        throw err;
      }

      if (!text) return undefined as T;
      try {
        return JSON.parse(text) as T;
      } catch {
        throw new CloudApiError(
          res.status,
          method,
          path,
          `non-JSON body: ${text}`,
          this.mode,
          secret,
        );
      }
    } finally {
      clearTimeout(timer);
    }
  }
}

// ---------------------------------------------------------------------------
// Local CLI report resolution & read-only adapter
// ---------------------------------------------------------------------------

const HOW_TO_WRITE =
  'Write it from your project directory with `mkdir -p frontguard-report` and `npx -p @frontguard/cli frontguard run --output json > frontguard-report/report.json`, and set FRONTGUARD_LOCAL_REPORT to that file.';

function resolveReportFileFromPath(candidatePath: string): string {
  let st;
  try {
    st = lstatSync(candidatePath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') {
      throw new Error(`Local Frontguard report not found at "${candidatePath}". ${HOW_TO_WRITE}`);
    }
    throw err;
  }

  if (st.isSymbolicLink()) {
    throw new Error(
      `Refusing to read local Frontguard report from symlink "${candidatePath}". Point FRONTGUARD_LOCAL_REPORT at a regular file or directory.`,
    );
  }

  if (st.isDirectory()) {
    for (const name of ['report.json', 'results.json']) {
      const child = join(candidatePath, name);
      let childStat;
      try {
        childStat = lstatSync(child);
      } catch {
        continue;
      }
      if (childStat.isSymbolicLink()) {
        throw new Error(
          `Refusing to read local Frontguard report symlink "${child}".`,
        );
      }
      if (childStat.isFile()) {
        return child;
      }
    }
    throw new Error(
      `No report.json or results.json regular file found in local report directory "${candidatePath}". ${HOW_TO_WRITE}`,
    );
  }

  if (!st.isFile()) {
    throw new Error(
      `Local Frontguard report path "${candidatePath}" is not a regular file.`,
    );
  }

  return candidatePath;
}

/**
 * Resolves a local CLI report path ONLY when `FRONTGUARD_LOCAL_REPORT` is
 * explicitly set. Never silently auto-loads `./frontguard-report/report.json`
 * from arbitrary cloned repositories. Supports either a regular JSON file or
 * a directory containing `report.json` / `results.json`, and refuses symlinks.
 */
export function resolveLocalReportPath(
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): string | null {
  const explicit = env.FRONTGUARD_LOCAL_REPORT?.trim();
  if (!explicit) return null;
  return resolveReportFileFromPath(resolve(cwd, explicit));
}

function readLocalReportTextSafe(reportPath: string, maxBytes: number): { filePath: string; text: string } {
  const filePath = resolveReportFileFromPath(reportPath);
  const openFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
  let fd: number;
  try {
    fd = openSync(filePath, openFlags);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ELOOP') {
      throw new Error(`Refusing to follow symlink for local Frontguard report "${filePath}".`);
    }
    throw err;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) {
      throw new Error(`Local Frontguard report "${filePath}" is not a regular file.`);
    }
    if (stat.size > maxBytes) {
      throw new Error(
        `Local Frontguard report "${filePath}" (${stat.size} bytes) exceeds the ${maxBytes}-byte limit.`,
      );
    }
    const bytes = readFileSync(fd);
    // `>` in Windows PowerShell 5 writes UTF-16.
    const text = new TextDecoder(bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : 'utf-8').decode(bytes);
    return { filePath, text };
  } finally {
    closeSync(fd);
  }
}

/** `verification` is the CLI's `fixVerification`, stored next to the fix. */
function normalizeLocalSuggestedFix(
  raw: unknown,
  verification?: unknown,
): CloudSuggestedFix | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.patch !== 'string') return undefined;
  const verified = isPlainRecord(verification) ? verification.verified : obj.verified;
  const fixType =
    obj.fixType === 'css' || obj.fixType === 'html' || obj.fixType === 'config'
      ? obj.fixType
      : 'css';
  return {
    fixType,
    category: typeof obj.category === 'string' ? obj.category : 'other',
    patch: obj.patch,
    confidence: typeof obj.confidence === 'number' && Number.isFinite(obj.confidence) ? obj.confidence : 0,
    explanation: typeof obj.explanation === 'string' ? obj.explanation : '',
    ...(typeof obj.target === 'string' ? { target: obj.target } : {}),
    ...(typeof verified === 'boolean' ? { verified } : {}),
  };
}

function normalizeLocalClusters(raw: unknown): CloudDiffCluster[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const clusters: CloudDiffCluster[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    clusters.push(item as CloudDiffCluster);
  }
  return clusters;
}

function normalizeLocalDiffItem(
  item: Record<string, unknown>,
  fallbackTimestamp: string,
): CloudRunResult {
  const rawRoute = item.route;
  const route =
    typeof rawRoute === 'string'
      ? rawRoute
      : rawRoute && typeof rawRoute === 'object' && typeof (rawRoute as { path?: unknown }).path === 'string'
        ? (rawRoute as { path: string }).path
        : '/';
  const aiAnalysis =
    item.aiAnalysis && typeof item.aiAnalysis === 'object' && !Array.isArray(item.aiAnalysis)
      ? (item.aiAnalysis as Record<string, unknown>)
      : undefined;
  const classification =
    typeof item.classification === 'string'
      ? item.classification
      : typeof aiAnalysis?.classification === 'string'
        ? aiAnalysis.classification
        : undefined;

  const explanation =
    typeof item.explanation === 'string'
      ? item.explanation
      : typeof aiAnalysis?.explanation === 'string'
        ? aiAnalysis.explanation
        : undefined;
  const clusters =
    normalizeLocalClusters(item.clusters) ?? normalizeLocalClusters(aiAnalysis?.clusters);
  const suggestedFix = normalizeLocalSuggestedFix(item.suggestedFix, item.fixVerification);

  return {
    route,
    viewport: Number(item.viewport ?? 1440),
    ...(item.browser ? { browser: String(item.browser) } : {}),
    ...(typeof item.mode === 'string' && item.mode ? { mode: item.mode } : {}),
    status: String(item.status ?? 'unchanged'),
    ...(isPlainRecord(item.design) ? { design: { tolerance: Number(item.design.tolerance) || 0 } } : {}),
    diffPercentage: Number(item.diffPercentage ?? 0),
    ...(classification ? { classification } : {}),
    ...(explanation ? { explanation } : {}),
    timestamp: String(item.timestamp ?? fallbackTimestamp),
    ...(suggestedFix ? { suggestedFix } : {}),
    ...(item.diffId ? { diffId: String(item.diffId) } : {}),
    ...(clusters ? { clusters } : {}),
    ...(typeof item.truncatedHeight === 'number' ? { truncatedHeight: item.truncatedHeight } : {}),
    ...(typeof item.hiddenBelow === 'number' ? { hiddenBelow: item.hiddenBelow } : {}),
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Reads a local `@frontguard/cli` JSON report file (or directory) and normalizes it into a {@link CloudRun}. */
export function loadLocalReportAsRun(
  reportPath: string,
  opts: { maxBytes?: number } = {},
): CloudRun {
  const maxBytes = opts.maxBytes ?? MAX_LOCAL_REPORT_BYTES;
  const { filePath, text: rawText } = readLocalReportTextSafe(reportPath, maxBytes);
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    if (/^\s*[^\s{[]/.test(rawText)) {
      throw new Error(`The Frontguard report "${filePath}" has other text before the report, such as the lines that npm prints. Write it again with npx, or with npm run --silent.`);
    }
    throw new Error(
      `The Frontguard report "${filePath}" is ${rawText.trim() ? 'not complete' : 'empty'}. A run may still be writing it, or it stopped with an error. Write it again.`,
    );
  }
  const now = new Date().toISOString();

  if (Array.isArray(parsed)) {
    const results: CloudRunResult[] = parsed
      .filter(isPlainRecord)
      .map((item) => normalizeLocalDiffItem(item, now));
    return {
      id: 'run_local',
      status: 'completed',
      url: 'http://localhost',
      createdAt: results[0]?.timestamp ?? now,
      results,
      reportUrl: filePath,
    };
  }

  if (!isPlainRecord(parsed)) {
    throw new Error(`Local Frontguard report "${filePath}" must contain a JSON object or array.`);
  }

  const obj = parsed;
  const configObj = isPlainRecord(obj.config) ? obj.config : undefined;
  const fallbackTs = String(obj.createdAt ?? obj.timestamp ?? now);
  const rawResults = Array.isArray(obj.results)
    ? obj.results
    : Array.isArray(obj.diffs)
      ? obj.diffs
      : [];
  const results: CloudRunResult[] = rawResults
    .filter(isPlainRecord)
    .map((item) => normalizeLocalDiffItem(item, fallbackTs));

  const resolvedUrl =
    typeof obj.url === 'string'
      ? obj.url
      : typeof obj.baseUrl === 'string'
        ? obj.baseUrl
        : typeof configObj?.baseUrl === 'string'
          ? configObj.baseUrl
          : 'http://localhost';
  const judged = Array.isArray(obj.judgements) && obj.judgements.length > 0;
  const fingerprint = isPlainRecord(obj.fingerprintCheck) ? obj.fingerprintCheck : undefined;
  const horizontalOverflow = readHorizontalOverflow(obj.horizontalOverflow);

  const rawId = typeof obj.id === 'string' && isValidRunId(obj.id) ? obj.id : 'run_local';

  return {
    id: rawId,
    status: 'completed',
    url: resolvedUrl,
    ...(Array.isArray(configObj?.viewports)
      ? { viewports: (configObj.viewports as unknown[]).map(Number) }
      : {}),
    ...(Array.isArray(configObj?.browsers)
      ? { browsers: (configObj.browsers as unknown[]).map(String) }
      : {}),
    ...(typeof configObj?.threshold === 'number' ? { threshold: configObj.threshold } : {}),
    createdAt:
      typeof obj.createdAt === 'string'
        ? obj.createdAt
        : typeof obj.timestamp === 'string'
          ? obj.timestamp
          : now,
    ...(isPlainRecord(obj.timing) && typeof obj.timing.total === 'number' ? { duration: obj.timing.total } : {}),
    results,
    reportUrl: typeof obj.reportUrl === 'string' ? obj.reportUrl : filePath,
    ...(typeof obj.baselinesApproved === 'boolean'
      ? { baselinesApproved: obj.baselinesApproved }
      : {}),
    ...(isPlainRecord(obj.github) ? { github: obj.github as CloudRun['github'] } : {}),
    ...(horizontalOverflow ? { horizontalOverflow } : {}),
    ...(typeof obj.accessibilityFailure === 'string' ? { accessibilityFailure: obj.accessibilityFailure } : {}),
    ...(obj.baselineUpdate === true ? { baselineUpdate: true } : {}),
    ...(results.length === 0 ? { nothingCompared: judged ? 'judged' : 'no-shots' } : {}),
    ...(fingerprint?.strictFailure === true
      ? { setupMismatch: Array.isArray(fingerprint.lines) ? fingerprint.lines.map(String) : [] }
      : {}),
    ...(obj.perfBudgetFailed === true ? { perfBudgetFailed: true } : {}),
    ...(typeof configObj?.maxHeight === 'number' ? { maxHeight: configObj.maxHeight } : {}),
    ...(Array.isArray(obj.notChecked) && obj.notChecked.length > 0 ? { notChecked: obj.notChecked.map(String) } : {}),
    ...(isPlainRecord(obj.notCheckedReasons)
      ? { notCheckedReasons: Object.fromEntries(Object.entries(obj.notCheckedReasons).map(([page, why]) => [page, String(why)])) }
      : {}),
  };
}

function readHorizontalOverflow(raw: unknown): CloudHorizontalOverflow[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const rows: CloudHorizontalOverflow[] = [];
  for (const item of raw) {
    if (!isPlainRecord(item)) continue;
    if (typeof item.route !== 'string') continue;
    const elements = Array.isArray(item.elements)
      ? item.elements.flatMap((el) => {
          if (!isPlainRecord(el)) return [];
          if (typeof el.selector !== 'string' || typeof el.overflowPx !== 'number') return [];
          return [{ selector: el.selector, overflowPx: el.overflowPx }];
        })
      : [];
    rows.push({
      route: item.route,
      viewport: Number(item.viewport ?? 0),
      ...(typeof item.browser === 'string' ? { browser: item.browser } : {}),
      ...(typeof item.mode === 'string' ? { mode: item.mode } : {}),
      innerWidth: Number(item.innerWidth ?? 0),
      scrollWidth: Number(item.scrollWidth ?? 0),
      flagged: item.flagged === true,
      elements,
    });
  }
  return rows.length > 0 ? rows : undefined;
}

/** Creates a read-only {@link CloudClient}-compatible adapter backed by a local CLI report file or directory. */
export function createLocalReportClient(reportPath: string): CloudClient {
  const runNotFound = (requestedId: string, runId: string): Response =>
    new Response(
      JSON.stringify({
        error: `Run ${requestedId} is not in the local report. The report's run id is ${runId}.`,
      }),
      { status: 404 },
    );

  const localFetch: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    const method = (init?.method ?? 'GET').toUpperCase();
    const run = loadLocalReportAsRun(reportPath);

    if (method === 'GET' && url.pathname === '/v1/runs') {
      return new Response(JSON.stringify({ runs: [run], total: 1 }), { status: 200 });
    }
    if (method === 'GET' && url.pathname.startsWith('/v1/runs/')) {
      const requestedId = decodeURIComponent(url.pathname.slice('/v1/runs/'.length));
      if (requestedId === run.id || requestedId === 'run_local' || requestedId === 'local') {
        return new Response(JSON.stringify(run), { status: 200 });
      }
      return runNotFound(requestedId, run.id);
    }
    if (method === 'POST' && /^\/v1\/baselines\/[^/]+\/approve$/.test(url.pathname)) {
      return new Response(
        JSON.stringify({
          error:
            'Local report mode is read-only and never modifies report files or baselines. Run `npx -p @frontguard/cli frontguard update-baselines --confirm-baselines` to update local baselines.',
        }),
        { status: 405 },
      );
    }
    return new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
  };

  return new CloudClient(
    { apiKey: 'local', apiUrl: 'http://frontguard.local' },
    { fetch: localFetch, mode: 'local-report' },
  );
}

/** Marks the capture mode in a diff id. Cannot be mistaken for a route, viewport or browser. */
const MODE_SEGMENT = ':mode=';
/** Ends the id of a shot that was compared with a design. The same shot is there without it, compared with its baseline. */
const DESIGN_SEGMENT = ':with=design';

/** What a diff id points at. */
export interface DiffRef {
  runId: string;
  route: string;
  viewport: number;
  browser?: string;
  mode?: string;
  design?: true;
}

/**
 * Stable id for a diff inside a run: `<runId>:<route>:<viewport>`, then
 * `:<browser>` and `:mode=<mode>` when known. A page is compared once per
 * browser and capture mode, so both must be in the id (mcp-9).
 */
export function diffIdFor(
  runId: string,
  result: Pick<CloudRunResult, 'route' | 'viewport' | 'browser' | 'mode' | 'design'>,
): string {
  return [
    `${runId}:${result.route}:${result.viewport}`,
    ...(result.browser ? [`:${result.browser}`] : []),
    ...(result.mode ? [`${MODE_SEGMENT}${encodeURIComponent(result.mode)}`] : []),
    ...(result.design ? [DESIGN_SEGMENT] : []),
  ].join('');
}

function decodeMode(raw: string): string | null {
  try {
    return decodeURIComponent(raw) || null;
  } catch {
    return null;
  }
}

/**
 * Parse a {@link diffIdFor} string back into its parts. `@` is accepted in
 * place of `:` before the viewport and browser.
 *
 * Routes can contain colons, so the id is read from the right: the mode, then
 * a browser (never a number), then the viewport. The run id ends at the first colon.
 */
export function parseDiffId(diffId: string): DiffRef | null {
  if (typeof diffId !== 'string') return null;
  if (diffId.endsWith(DESIGN_SEGMENT)) {
    const shot = parseDiffId(diffId.slice(0, -DESIGN_SEGMENT.length));
    return shot && { ...shot, design: true };
  }
  const modeAt = diffId.lastIndexOf(MODE_SEGMENT);
  const mode = modeAt === -1 ? undefined : decodeMode(diffId.slice(modeAt + MODE_SEGMENT.length));
  if (mode === null) return null;

  const match = /^([^:]+):(.+)[:@](\d+)(?:[:@]([^:@]*[^:@\d][^:@]*))?$/s.exec(
    modeAt === -1 ? diffId : diffId.slice(0, modeAt),
  );
  if (!match) return null;
  const [, runId, route, rawViewport, browser] = match;
  const viewport = Number(rawViewport);
  if (!isValidRunId(runId) || viewport <= 0 || viewport > 100_000) return null;
  return { runId, route, viewport, ...(browser ? { browser } : {}), ...(mode ? { mode } : {}) };
}

/**
 * The result a diff id points at. An id from before browsers or modes were part
 * of it has neither, and then matches the first result of that page and width.
 */
export function findDiff(run: CloudRun, ref: DiffRef): CloudRunResult | undefined {
  return (run.results ?? []).find(
    (r) =>
      r.route === ref.route &&
      r.viewport === ref.viewport &&
      Boolean(r.design) === Boolean(ref.design) &&
      (ref.browser === undefined || r.browser === ref.browser) &&
      (ref.mode === undefined || r.mode === ref.mode),
  );
}
