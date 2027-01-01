/**
 * Core type definitions for Frontguard visual regression testing.
 *
 * All interfaces, types, and contracts used across the pipeline are
 * defined and exported from this single module.
 *
 * @module core/types
 */

import type { AICallRecord } from '../diff/ai-provider.js';
import type { FrontguardPlugin } from './plugins.js';
import type { BoundingBox, DiffCluster } from '../diff/regions.js';
import type { DOMElementBox, ClusteredDOMElement } from '../render/dom-elements.js';

export type { BoundingBox, DiffCluster, DOMElementBox, ClusteredDOMElement };

// ---------------------------------------------------------------------------
// Scalar Types
// ---------------------------------------------------------------------------

/** Browser engine supported by Playwright. */
export type BrowserEngine = 'chromium' | 'firefox' | 'webkit';

/** Preferred color scheme for browser emulation. */
export type ColorScheme = 'light' | 'dark';

/** Preferred reduced-motion emulation. */
export type ReducedMotion = 'reduce' | 'no-preference';

/** Forced-colors emulation. */
export type ForcedColors = 'active' | 'none';

/** Contrast preference emulation. */
export type Contrast = 'more' | 'less' | 'no-preference';

/** Named capture mode bundle applied to a fresh Playwright browser context. */
export interface CaptureModeConfig {
  /** Preferred color scheme (`'light'` or `'dark'`). */
  colorScheme?: ColorScheme;
  /** Emulate `prefers-reduced-motion` (`'reduce'` or `'no-preference'`). */
  reducedMotion?: ReducedMotion;
  /** Emulate `forced-colors` (`'active'` or `'none'`). */
  forcedColors?: ForcedColors;
  /** Emulate `prefers-contrast` (`'more'`, `'less'`, or `'no-preference'`). */
  contrast?: Contrast;
  /** BCP-47 locale tag passed to `browser.newContext({ locale })` (e.g. `'fr-FR'`). */
  locale?: string;
  /** IANA timezone identifier passed to `browser.newContext({ timezoneId })` (e.g. `'Europe/Paris'`). */
  timezoneId?: string;
}

/** Declarative pre-capture interaction step executed on a route before screenshotting. */
export type RouteAction =
  | { type: 'click'; selector: string }
  | { type: 'hover'; selector: string }
  | { type: 'fill'; selector: string; value: string }
  | { type: 'press'; selector?: string; key: string }
  | { type: 'waitForSelector'; selector: string; state?: 'visible' | 'attached' | 'hidden' }
  | { type: 'wait'; ms: number };

/** Configuration for two-frame visual stability convergence before capture. */
export interface StabilityConfig {
  /** Maximum number of frames to capture while waiting for convergence (default: 4, min: 2). */
  maxAttempts?: number;
  /** Delay in milliseconds between consecutive frame captures (default: 120). */
  intervalMs?: number;
  /** Per-pixel YIQ color threshold (0–1) passed to pixelmatch (default: 0.1). */
  pixelThreshold?: number;
  /** Maximum fraction of pixels (0–1) allowed to differ between two consecutive frames (default: 0.0005). */
  maxUnstableRatio?: number;
}

/** Severity of a visual regression. */
export type Severity = 'critical' | 'warning' | 'info';

/** Status of a diff comparison. */
export type DiffStatus = 'pass' | 'changed' | 'regression' | 'new' | 'error' | 'flaky';

/** AI classification of a visual change. */
export type ChangeClassification = 'regression' | 'intentional' | 'content_update';

/** Category of an AI-generated fix. */
export type FixCategory =
  | 'overflow-fix'
  | 'spacing-fix'
  | 'font-fix'
  | 'responsive-fix'
  | 'z-index-fix'
  | 'other';

/** Kind of patch an AI fix produces. */
export type FixType = 'css' | 'html' | 'config';

/**
 * A structured, AI-generated fix for a regression.
 *
 * Produced by `generateFix()`. Carries a minimal patch (not a full file
 * rewrite), a confidence score, and a human-readable explanation.
 */
export interface SuggestedFix {
  /** Whether the fix is CSS, HTML, or config. */
  fixType: FixType;
  /** Fine-grained category for pattern matching and reporting. */
  category: FixCategory;
  /** The minimal patch (e.g. a CSS snippet), not a full file. */
  patch: string;
  /** Confidence the fix resolves the regression (0–1). */
  confidence: number;
  /** Human-readable explanation of what the fix does and why. */
  explanation: string;
  /** Optional CSS selector or file hint the patch targets. */
  target?: string;
  /** Optional FixPatternDB identifier recorded for `accept-fix` / `reject-fix`. */
  patternId?: string;
}

/**
 * A stored fix pattern (Task 4.4) — the local data moat.
 *
 * Every generated fix that's accepted or rejected is recorded so future
 * suggestions can be improved (and cheap repeat-fixes can skip the AI call).
 */
export interface FixPattern {
  /** Stable id (hash-derived). */
  id: string;
  /** Fix category. */
  category: FixCategory;
  /** The CSS patch. */
  cssPatch: string;
  /** Hash of the visual/route context this fix applied to. */
  contextHash: string;
  /** Whether this pattern was accepted (true) or rejected (false). */
  accepted: boolean;
  /** True while nobody has accepted or rejected the pattern yet. */
  pending?: boolean;
  /** How often the pattern was accepted. */
  acceptCount?: number;
  /** Confidence of the originating fix. */
  confidence: number;
  /** ISO timestamp. */
  createdAt: string;
  /** Route path the fix was for. */
  route?: string;
  /** Viewport width. */
  viewport?: number;
}

/** Result of verifying a fix in a sandbox (Task 4.2). */
export interface FixVerification {
  /** Whether the patch applied cleanly. */
  fixApplied: boolean;
  /** Diff percentage after applying the fix (vs baseline). */
  diffPercentage: number;
  /** Whether the fix brought the page back within threshold. */
  verified: boolean;
  /** Error message when verification failed. */
  error?: string;
}

/** Pipeline stage identifier for progress reporting. */
export type PipelineStage =
  | 'init'
  | 'discover'
  | 'filter'
  | 'render'
  | 'compare'
  | 'analyze'
  | 'fix'
  | 'report';

// ---------------------------------------------------------------------------
// Configuration Interfaces
// ---------------------------------------------------------------------------

/**
 * Options controlling automatic route discovery via crawling.
 *
 * Pages are looked for only when `FrontguardConfig.routes` is not set.
 */
export interface DiscoverOptions {
  /** Starting URL for the crawler (e.g. the homepage). With it, the pages are found by links and not by the files of the project. */
  startUrl?: string;
  /** Maximum link depth to follow from the start URL. */
  maxDepth: number;
  /** Maximum number of routes to discover before stopping. */
  maxRoutes: number;
  /** Patterns (globs or regex strings) of pages that are not checked, however they are found. Not for `routes` and stories. */
  exclude: string[];
}

/** Supported AI vision providers. */
export type AIProvider = 'openai' | 'anthropic' | 'gemini';

/**
 * AI provider configuration (Bring Your Own Key).
 *
 * API keys should be supplied via environment variables
 * (`FRONTGUARD_OPENAI_KEY` / `FRONTGUARD_ANTHROPIC_KEY` / `FRONTGUARD_GEMINI_KEY`),
 * **not** hard-coded in the config file.
 */
export interface AIConfig {
  /** AI provider to use for diff analysis. */
  provider: AIProvider;
  /** Model identifier. Defaults to `DEFAULT_AI_MODELS[provider]`. */
  model?: string;
  /**
   * Optional custom API base URL (e.g. OpenRouter, LiteLLM, vLLM, or custom Gemini proxy).
   * Custom endpoints get the prompt-only JSON contract; structured outputs are
   * requested from the providers' own APIs only.
   */
  baseUrl?: string;
  /** Output-token cap per call, including reasoning/thinking tokens. Default 8192. */
  maxOutputTokens?: number;
  /** Wall-clock limit per HTTP attempt in milliseconds. Default 120000, max 300000. */
  timeoutMs?: number;
  /**
   * Maximum model calls per run (analysis, fix generation and judge combined).
   * Calls past the cap are skipped and reported; pixel results do not change.
   * Defaults to 50 when omitted. Explicit 0 skips all model calls.
   */
  maxCalls?: number;
  /** Opt in to Anthropic server-side fallback beta header. Default false. */
  allowFallback?: boolean;
}

export type { AICallRecord, AIErrorKind } from '../diff/ai-provider.js';

/** Model-call accounting for one run (`RunResult.aiUsage`). */
export interface AIUsageSummary {
  /** One record per logical model call (all attempts). */
  calls: AICallRecord[];
  totals: {
    calls: number;
    ok: number;
    errors: number;
    attempts: number;
    inputTokens: number;
    outputTokens: number;
    latencyMs: number;
  };
  /** Calls not made because `ai.maxCalls` was reached. */
  skipped: { budget: number };
  /** The configured cap, when one was set. */
  maxCalls?: number;
}

/**
 * Rule describing a DOM region to ignore during visual comparison.
 *
 * Useful for masking dynamic content (ads, timestamps, avatars) that
 * would otherwise cause false-positive regressions.
 */
export interface IgnoreRule {
  /** CSS selector matching elements to mask/ignore. */
  selector?: string;
  /** Pixel rectangle to mask (x, y, width, height). */
  rect?: { x: number; y: number; width: number; height: number };
  /** Optional human-readable description of why this rule exists. */
  description?: string;
  /**
   * YYYY-MM-DD date the rule was added. `frontguard ignores` uses it to list
   * aged rules. The command does not remove the rule.
   */
  since?: string;
}

/**
 * Authentication configuration for accessing protected pages.
 *
 * Leverages Playwright's storage-state mechanism to inject cookies,
 * localStorage, and session data.
 */
export interface AuthConfig {
  /** Path to a Playwright storage-state JSON file. */
  storageState?: string;
}

/** Image-upload provider backends. */
export type ImageUploadProvider = 'r2' | 's3' | 'github-artifacts' | 'local';

/**
 * Configuration for the screenshot image-upload layer.
 *
 * Used to host baseline/current/diff PNGs at public URLs so they can be
 * embedded in PR comments. Credentials may be supplied via env vars
 * (`FRONTGUARD_S3_ACCESS_KEY` / `FRONTGUARD_S3_SECRET_KEY`) instead of inline.
 */
export interface ImageUploadConfig {
  /** Which backend to use. */
  provider: ImageUploadProvider;
  /** Bucket name (R2/S3). */
  bucket?: string;
  /** Region (S3; R2 uses `auto`). */
  region?: string;
  /** Custom endpoint (R2: `https://<account>.r2.cloudflarestorage.com`). */
  endpoint?: string;
  /** Put the bucket in the path (`https://host/bucket`), not in front of the host. Many MinIO servers need it. */
  forcePathStyle?: boolean;
  /** Access key id (or env `FRONTGUARD_S3_ACCESS_KEY`). */
  accessKeyId?: string;
  /** Secret access key (or env `FRONTGUARD_S3_SECRET_KEY`). */
  secretAccessKey?: string;
  /** Public URL prefix for custom domains / R2 public buckets. */
  publicUrlPrefix?: string;
  /** Output directory for the `local` provider (defaults to config.outputDir). */
  outputDir?: string;
  /** Project namespace used in object keys (defaults to the `project` of the config, then `frontguard`). */
  project?: string;
}

/**
 * Per-route configuration object.
 *
 * Allows overriding the global `threshold`, adding route-specific `ignore`
 * rules (merged with global rules), and restricting `viewport` widths for a
 * single route. Used in the `routes` array alongside plain strings.
 *
 * @example
 * routes: [
 *   '/',                                   // string form — uses global config
 *   { path: '/checkout', threshold: 0.01 }, // strict threshold for checkout
 *   { path: '/blog', threshold: 0.05, ignore: [{ selector: '.timestamp' }] },
 * ]
 */
export interface RouteConfig {
  /** URL path relative to `baseUrl` (e.g. `'/checkout'`). */
  path: string;
  /** Per-route pixel-diff threshold (fraction 0–1). Overrides global `threshold`. */
  threshold?: number;
  /** Per-route ignore rules. Merged with (not replacing) global ignore rules. */
  ignore?: IgnoreRule[];
  /** Restrict this route to specific viewport widths. Defaults to global `viewports`. */
  viewport?: number[];
  /** Optional human-readable label for reports. */
  label?: string;
  /** Optional CSS selector to wait for before capturing the screenshot. */
  waitForSelector?: string;
  /** Optional color scheme override (`'light'` or `'dark'`) for this route. */
  colorScheme?: ColorScheme;
  /** Optional declarative pre-capture interaction steps (click, hover, fill, press, waitForSelector, wait). */
  actions?: RouteAction[];
  /** Per-route Date/clock freeze override (`true`, unix timestamp ms, or ISO-8601 date string). */
  freezeTime?: boolean | number | string;
  /** Per-route deterministic PRNG seed override (`true` defaults to seed 42, or an explicit numeric seed). */
  seedRandom?: boolean | number;
  /** Per-route URL substring or wildcard patterns (`*`) to abort before capture. */
  blockUrls?: string[];
  /** Named capture mode(s) to run on this route, or `false` to opt out of global modes. */
  modes?: string[] | false | Record<string, CaptureModeConfig>;
  /** Single named capture mode for this route entry. */
  mode?: string;
  /** The HTTP status that this page answers with on purpose, such as `404` for your "not found" page. */
  status?: number;
}

/**
 * A route entry in config — either a plain path string or a {@link RouteConfig}.
 */
export type RouteEntry = string | RouteConfig;

/**
 * Main Frontguard configuration.
 *
 * Validated at load time via a Zod schema defined in `config.ts`.
 * All numeric viewport values represent widths in pixels; height is
 * determined at capture time by the page content (up to `maxHeight`).
 */
export interface FrontguardConfig {
  /** Config schema version (currently `1`). */
  version: number;
  /** Base URL of the application under test (e.g. `'http://localhost:3000'`). */
  baseUrl: string;
  /**
   * Explicit list of routes to test. Each entry is either a path string
   * (e.g. `'/about'`) or a {@link RouteConfig} object with per-route
   * threshold/ignore/viewport overrides. Mixed arrays are allowed.
   */
  routes?: RouteEntry[];
  /** How to look for pages. Not used when `routes` is set. */
  discover?: DiscoverOptions;
  /** Viewport widths (in px) to capture at (default `[375, 768, 1440]`). */
  viewports: number[];
  /** Browser engines to test with (default `['chromium']`). */
  browsers: BrowserEngine[];
  /**
   * Maximum allowed pixel diff as a FRACTION (0.0 to 1.0).
   * Example: 0.01 = 1% of pixels can differ before flagging.
   * Note: `diffPercentage` in DiffResult is 0-100 (percent).
   * Conversion: `diffPercentage / 100 > threshold` means failure.
   */
  threshold: number;
  /** Optional AI analysis configuration. */
  ai?: AIConfig;
  /** CSS-selector ignore rules applied globally to every route. */
  ignore: IgnoreRule[];
  /** Authentication configuration for protected routes. */
  auth?: AuthConfig;
  /** Freezes CSS animations and waits for web fonts before a screenshot (default `true`). */
  smartRender: boolean;
  /**
   * Skips pages that the changed files do not seem to reach (default `false`). Set by `--only-changed`.
   * It reads code to tell, and cannot see everything, so a change can go unnoticed.
   */
  onlyChanged?: boolean;
  /** Check every page, also with `onlyChanged`. Set by `--all-routes`. */
  includeAllRoutes?: boolean;
  /** True when `baseUrl` was passed explicitly via CLI `--url` (prevents preview-URL env overrides). */
  explicitBaseUrl?: boolean;
  /** Set when no config file was found, so advice about a setting has to say where it goes. */
  noConfigFile?: boolean;
  /** Set by `--routes`, because then a run does not see every page. */
  somePages?: boolean;
  /** Those pages of `--routes` that the config does not list. A person typed the name of a page there, not its address. */
  unlisted?: string[];
  /** Folder of the file passed with `--config`. Set by the loader, not by people. */
  configDir?: string;
  /** The file that the config came from. Set by the loader, not by people. */
  configFile?: string;
  /**
   * Gives this app baselines of its own. Set it when two apps in one repository have the
   * same pages. Lowercase letters, digits, dots, dashes and underscores.
   */
  project?: string;
  /** Pages open at the same time. The default follows the machine, from 4 to 8 (see `defaultWorkers`). */
  workers: number;
  /** Page navigation timeout in milliseconds (default `30 000`). */
  pageTimeout: number;
  /** Maximum screenshot height in pixels (default `5 000`). */
  maxHeight: number;
  /** Output directory for the HTML report and diff artefacts. */
  outputDir: string;
  /** Viewport height in pixels (default `720`). */
  viewportHeight?: number;
  /** Plugins to register for the pipeline run. */
  plugins?: FrontguardPlugin[];
  /** Enable SSIM perceptual diff fallback for borderline results (default: true). */
  ssimFallback?: boolean;
  /** SSIM threshold — images above this are considered identical (default: 0.98). */
  ssimThreshold?: number;
  /** Number of renders per page for anti-flake (default: 1, recommended: 2-3) */
  antiFlakeRenders?: number;
  /** Freeze Date.now(), new Date(), and page.clock to a fixed timestamp (`true`, ms, or ISO date string) during render */
  freezeTime?: boolean | number | string;
  /** Seed Math.random() with a deterministic Mulberry32 PRNG (`true` -> 42, or numeric seed) during render */
  seedRandom?: boolean | number;
  /** URL substrings or wildcard patterns (`*`) to block via context.route before capture */
  blockUrls?: string[];
  /** Per-page render retry count on failure (default: 0) */
  renderRetries?: number;
  /** Screenshot image-upload configuration (for PR comment thumbnails). */
  imageUpload?: ImageUploadConfig;
  /** Anonymous usage telemetry (default: false). Set true to opt in. */
  telemetry?: boolean;
  /** Generate AI-powered CSS fixes for regressions (requires `ai`). */
  generateFixes?: boolean;
  /** Verify generated fixes in a sandbox before presenting them (opt-in). */
  verifyFixes?: boolean;
  /** Sandbox backend for fix verification (default: 'local'). */
  fixSandbox?: 'local' | 'daytona';
  /** Model-as-judge (zero-baseline) configuration (Task 8.4). */
  judge?: JudgeConfig;
  /**
   * Storybook integration. When set, routes are enumerated from the running
   * Storybook server's `/index.json` (Storybook 8, 9, 10, and 11 share
   * this entries index) or `/stories.json` (Storybook 7) and rendered via
   * `/iframe.html?id=<story_id>&viewMode=story`, with the renderer awaiting
   * each story's `play()` function before capture.
   */
  storybook?: StorybookIntegrationConfig;
  /**
   * Ladle integration. Off unless `url` or `dir` is set. Stories come from
   * Ladle's `meta.json` and render at `/?story=<id>&mode=preview`.
   */
  ladle?: LadleIntegrationConfig;
  /**
   * Histoire integration. Off unless `url` or `dir` is set. Variants come
   * from the build's `histoire.json` and render at
   * `/__sandbox.html?storyId=&variantId=`.
   */
  histoire?: HistoireIntegrationConfig;
  /**
   * Runner that produced the baselines about to be compared. When it differs
   * from the runner selected above, discovery logs that those baselines are
   * not comparable. This does not change pass/fail.
   */
  captureRunner?: CaptureRunnerName;
  /** Global browser color scheme emulation (`'light'` or `'dark'`). */
  colorScheme?: ColorScheme;
  /** Named capture modes (`colorScheme`, `reducedMotion`, `forcedColors`, `contrast`, `locale`, `timezoneId`). */
  modes?: Record<string, CaptureModeConfig>;
  /**
   * Automatically redact sensitive input fields (`input[type="password"]`,
   * credit-card autocomplete fields, `[data-frontguard-redact]`, plus any
   * custom selectors) in screenshots and DOM snapshots.
   */
  redactSensitive?: boolean | string[];
  /**
   * Wait for two consecutive frames to visually converge within tolerance
   * before accepting a screenshot, and attribute residual motion to spatial
   * bounding boxes if the page does not settle.
   */
  waitForStability?: boolean | StabilityConfig;
  /**
   * What to do when the baseline renderer fingerprint differs from this run.
   * `warn` (default) logs each differing field. `strict` exits 2 because the
   * comparison is untrusted, not because pixels failed. A baseline with no
   * fingerprint warns once and does not fail strict mode.
   */
  fingerprint?: 'warn' | 'strict';
}

/**
 * Storybook integration configuration.
 *
 * See {@link discovery/storybook!StorybookConfig} for the full shape. This
 * mirror is declared here so {@link FrontguardConfig} can be consumed
 * without dragging the discovery module into every type-only import site.
 */
export interface StorybookIntegrationConfig {
  /** Base URL of the running Storybook server (e.g. `http://localhost:6006`). */
  url: string;
  /**
   * Optional include filter. Each entry is either a glob (`Button/*`),
   * a story id (`button--primary`), or a story title prefix
   * (`Forms/Input`). When omitted, all stories are tested.
   */
  stories?: string[];
  /** Optional exclude filter — same matching rules as `stories`. */
  exclude?: string[];
  /** Optional fetch timeout for the index request, in milliseconds. */
  fetchTimeoutMs?: number;
  /** Root directory of the Storybook project (for `importPath` resolution). */
  projectRoot?: string;
}

/** Story runner that can produce a set of baselines. */
export type CaptureRunnerName = 'storybook' | 'ladle' | 'histoire';

/**
 * Ladle integration configuration.
 *
 * Absent, or present with neither `url` nor `dir`, leaves discovery off.
 * `dir` reads `meta.json` from a local build. `url` fetches it from a server.
 */
export interface LadleIntegrationConfig {
  /** Base URL of a running Ladle server (e.g. `http://localhost:61000`). */
  url?: string;
  /** Directory that contains Ladle's built `meta.json` (default build folder is `build`). */
  dir?: string;
  /** Optional include filter. Same matching rules as Storybook `stories`. */
  stories?: string[];
  /** Optional exclude filter. Same matching rules as `stories`. */
  exclude?: string[];
  /** Optional fetch timeout for `url` index requests, in milliseconds. */
  fetchTimeoutMs?: number;
}

/**
 * Histoire integration configuration.
 *
 * Absent, or present with neither `url` nor `dir`, leaves discovery off.
 * `dir` reads `histoire.json` from a local build. `url` fetches it.
 */
export interface HistoireIntegrationConfig {
  /** Base URL serving a Histoire build. */
  url?: string;
  /** Directory that contains `histoire.json` (default build folder is `.histoire/dist`). */
  dir?: string;
  /** Optional include filter. Same matching rules as Storybook `stories`. */
  stories?: string[];
  /** Optional exclude filter. Same matching rules as `stories`. */
  exclude?: string[];
  /** Optional fetch timeout for `url` index requests, in milliseconds. */
  fetchTimeoutMs?: number;
}

/**
 * Configuration for model-as-judge (zero-baseline) mode (Task 8.4).
 *
 * When `judge` mode is active, screenshots are evaluated against design intent
 * by an AI model rather than compared against baselines.
 */
export interface JudgeConfig {
  /**
   * Optional Figma file key. When set (with a `FIGMA_ACCESS_TOKEN` and a
   * `pages` mapping), the judge compares each screenshot against its Figma
   * frame for design compliance. Without it, heuristic evaluation is used.
   */
  figmaFileKey?: string;
  /** Map of route path → Figma node id, used to fetch design references. */
  figmaPages?: Record<string, string>;
  /** Figma export scale factor (default 2). */
  figmaScale?: number;
}

// ---------------------------------------------------------------------------
// Runtime Data Interfaces
// ---------------------------------------------------------------------------

/**
 * A single discovered or configured route.
 *
 * Carries metadata about *how* it was found so the pipeline can
 * prioritise and de-duplicate routes from multiple sources.
 */
export interface Route {
  /** URL path relative to `baseUrl` (e.g. `'/about'`, `'/dashboard'`). */
  path: string;
  /** What to open, when `path` leaves out a secret such as `?token=`. Never print or save it. */
  address?: string;
  /** Whether to open it with a last slash, when that differs from `path`, the name of its baseline. */
  lastSlash?: boolean;
  /** Set when no link says whether `path` has a last slash. The other form is opened when the app does not have this one. */
  eitherSlash?: true;
  /** Optional human-readable label for reports. */
  label?: string;
  /** Whether this route requires authentication. */
  auth?: boolean;
  /** How this route was discovered. */
  discoveredVia?: 'crawl' | 'filesystem' | 'config' | 'sitemap' | 'storybook' | 'ladle' | 'histoire' | 'monitor';
  /** Per-route pixel-diff threshold (fraction 0–1). Overrides global `threshold` when set. */
  threshold?: number;
  /** Per-route ignore rules, merged with global rules during comparison. */
  ignore?: IgnoreRule[];
  /** Per-route viewport widths. Restricts capture to these widths when set. */
  viewport?: number[];
  /** Optional CSS selector to wait for before capturing the screenshot. */
  waitForSelector?: string;
  /** Optional color scheme override (`'light'` or `'dark'`) for this route. */
  colorScheme?: ColorScheme;
  /** Optional declarative pre-capture interaction steps. */
  actions?: RouteAction[];
  /** Per-route Date/clock freeze override (`true`, unix timestamp ms, or ISO-8601 date string). */
  freezeTime?: boolean | number | string;
  /** Per-route deterministic PRNG seed override (`true` defaults to seed 42, or an explicit numeric seed). */
  seedRandom?: boolean | number;
  /** Per-route URL substring or wildcard patterns (`*`) to abort before capture. */
  blockUrls?: string[];
  /** Named capture mode(s) to run on this route, or `false` to opt out of global modes. */
  modes?: string[] | false | Record<string, CaptureModeConfig>;
  /** Single named capture mode for this route entry. */
  mode?: string;
  /** The HTTP status that this page answers with on purpose, such as `404` for your "not found" page. */
  status?: number;
  /** Resolved capture mode settings for this route. */
  modeConfig?: CaptureModeConfig;
}

/**
 * Result of capturing a single screenshot.
 *
 * Contains the raw image buffer, DOM snapshot, and timing data needed
 * by downstream comparison and analysis stages.
 */
export interface ScreenshotResult {
  /** The route that was captured. */
  route: Route;
  /** Viewport width (in px) used for the capture. */
  viewport: number;
  /** Browser engine used for the capture. */
  browser: BrowserEngine;
  /** Raw PNG image data. */
  buffer: Buffer;
  /** Full-page DOM snapshot (serialised HTML). */
  domSnapshot: string;
  /** Console errors captured during page load. */
  consoleErrors: string[];
  /** UNIX epoch timestamp (ms) when capture completed. */
  timestamp: number;
  /** Capture duration in milliseconds. */
  duration: number;
  /** Number of sensitive DOM elements redacted prior to capture, when `redactSensitive` is enabled. */
  redactedCount?: number;
  /** Frame stability convergence telemetry, when `waitForStability` is enabled. */
  stability?: {
    settled: boolean;
    attempts: number;
    unstableRatio: number;
    motionClusters?: DiffCluster[];
  };
  /** Visible DOM element bounding boxes and computed styles extracted from the page. */
  domElements?: DOMElementBox[];
  /**
   * Horizontal overflow measured on this page immediately after the screenshot.
   * Absent when the page could not be evaluated. Not a pixel result.
   */
  horizontalOverflow?: HorizontalOverflowMeasure;
  /**
   * Height of the whole page in px, when it is taller than `maxHeight`. The image ends at
   * `maxHeight`, so a change below that is not seen. Absent when the image shows the whole page.
   */
  truncatedHeight?: number;
  /** Pixels below what shows of a part of the page that scrolls for itself. They are not in the screenshot. */
  hiddenBelow?: number;
  /** Number of network requests aborted via `blockUrls` rules during capture. */
  blockedRequestsCount?: number;
  /** Named capture mode used for this screenshot, when non-default. */
  mode?: string;
  /** Resolved capture mode settings used for this screenshot. */
  modeConfig?: CaptureModeConfig;
  /** Set when the page answered with a status that it should not have. The picture is not of the page then. */
  httpStatus?: number;
  /** The page itself answered as it should. Its `actions` opened the one with `httpStatus`. */
  openedByActions?: true;
  /** The address that the app showed in the end, when it is another page than the one that was opened. */
  landed?: string;
  /** Performance metrics collected directly from `page.evaluate`, immune to DOM spoofing. */
  perfMetrics?: {
    resources: number;
    pageWeight: number;
    ttfb: number;
    domContentLoaded: number;
    lcp?: number;
    cls?: number;
  };
}

/** Severity/impact level of an accessibility violation (axe-core scale). */
export type AccessibilityImpact = 'minor' | 'moderate' | 'serious' | 'critical';

/** A single accessibility violation node. */
export interface AccessibilityViolationNode {
  /** CSS selector(s) targeting the offending element. */
  target: string[];
  /** Short failure summary for this node. */
  failureSummary?: string;
  /** Truncated outer HTML of the element. */
  html?: string;
}

/** A single accessibility violation (one axe rule). */
export interface AccessibilityViolation {
  /** Axe rule id (e.g. `color-contrast`). */
  id: string;
  /** Impact level. */
  impact: AccessibilityImpact;
  /** Human-readable description. */
  description: string;
  /** Help text describing how to fix. */
  help: string;
  /** URL to detailed remediation guidance. */
  helpUrl: string;
  /** Affected element nodes. */
  nodes: AccessibilityViolationNode[];
}

/** Accessibility audit result for a single route × viewport. */
export interface AccessibilityResult {
  /** Route path audited. */
  route: string;
  /** Viewport width. */
  viewport: number;
  /** Capture mode, when it is a named one. */
  mode?: string;
  /** Violations found. */
  violations: AccessibilityViolation[];
  /** Number of passing checks. */
  passes: number;
  /** Number of incomplete (needs-review) checks. */
  incomplete: number;
}

/**
 * Result of comparing a screenshot against its baseline.
 *
 * Contains pixel-level diff data plus optional AI analysis.
 */
export interface DiffResult {
  /** The route that was compared. */
  route: Route;
  /** Viewport width used for this comparison. */
  viewport: number;
  /** Browser engine used for this comparison. */
  browser: BrowserEngine;
  /** Overall comparison status. */
  status: DiffStatus;
  /**
   * Set when a plugin compared the shot with a design instead of its baseline. Then `baselineImage` is the design, and
   * nothing saves this as a baseline, fails the run for it or sends it to a model. `tolerance` is the limit, from 0 to 1.
   */
  design?: { tolerance: number };
  /** Another site that a page without a baseline led to, such as a login. */
  landed?: string;
  /** Percentage of pixels that differ (0-100 scale, NOT 0-1). */
  diffPercentage: number;
  /**
   * Largest differing-pixel count in any 16×16 window.
   * Present when that count is over 64, which fails even under the ratio.
   */
  windowMax?: number;
  /** PNG image highlighting pixel-level differences. */
  diffImage?: Buffer;
  /** The baseline image used for comparison. */
  baselineImage?: Buffer;
  /** The current (new) screenshot image. */
  currentImage?: Buffer;
  /** AI-powered analysis of the visual change, if available. */
  aiAnalysis?: AIAnalysis;
  /** Set when AI analysis was skipped because `ai.maxCalls` was reached. Pixel status is unchanged. */
  aiSkipped?: 'budget';
  /** Non-blocking advisory AI error message; pixel status stays unchanged. */
  aiError?: string;
  /** Non-error notice when baseline and current dimensions differed and were padded. */
  dimensionNote?: string;
  /** Error message when `status` is `'error'`. */
  error?: string;
  /** SSIM score when SSIM fallback was computed (0–1). */
  ssim?: number;
  /** The pixels are over the limit, but every changed spot looks the same, so the page does not fail. */
  ssimOverride?: boolean;
  /** Every changed spot looks the same, but for the color of thin strokes or a small color step. Unlike `ssimOverride`, also set when the page is within the limit. */
  looksSame?: boolean;
  /**
   * How the pixel engine compared images. Survives buffer disposal in the
   * pipeline so JSON output can prove the recheck pass ran pixelmatch (val-5).
   */
  comparisonMethod?: 'byte-identical' | 'pixelmatch';
  /**
   * Whether a non-empty baseline buffer was supplied at compare time. Persisted
   * separately from `baselineImage` because passing diffs dispose image buffers
   * before JSON serialization.
   */
  comparedAgainstBaseline?: boolean;
  /** Public URL of the uploaded baseline image (set by the upload stage). */
  baselineImageUrl?: string;
  /** Public URL of the uploaded current image (set by the upload stage). */
  currentImageUrl?: string;
  /** Public URL of the uploaded diff image (set by the upload stage). */
  diffImageUrl?: string;
  /** Structured AI-generated fix (Task 4.1), if available. */
  suggestedFix?: SuggestedFix;
  /** Sandbox verification result for the suggested fix (Task 4.2). */
  fixVerification?: FixVerification;
  /** Extracted spatial diff clusters with region-scoped perceptual similarity metrics. */
  clusters?: DiffCluster[];
  /** Frame stability convergence telemetry from capture, when `waitForStability` is enabled. */
  stability?: ScreenshotResult['stability'];
  /** Number of sensitive DOM elements redacted prior to capture, when `redactSensitive` is enabled. */
  redactedCount?: number;
  /**
   * Height of the whole page in px, when it is taller than `maxHeight`. The image ends at
   * `maxHeight`, so a change below that is not seen. Absent when the image shows the whole page.
   */
  truncatedHeight?: number;
  /** Pixels below what shows of a part of the page that scrolls for itself. They are not in the screenshot. */
  hiddenBelow?: number;
  /** Number of network requests aborted via `blockUrls` rules during capture. */
  blockedRequestsCount?: number;
  /** Named capture mode used for this screenshot, when non-default. */
  mode?: string;
  /** Resolved capture mode settings used for this screenshot. */
  modeConfig?: CaptureModeConfig;
}

/**
 * AI-powered analysis of a visual diff.
 *
 * Produced by sending baseline + current screenshots to an LLM
 * with a structured prompt.
 */
export interface AIAnalysis {
  /** AI's classification of the change. */
  classification: ChangeClassification;
  /** Human-readable explanation of what changed and why. */
  explanation: string;
  /** Severity assessment of the detected change. */
  severity: Severity;
  /** Confidence score (`0–1`) in the classification. */
  confidence: number;
  /** Suggested fix or action to resolve the regression. */
  suggestedFix?: string;
  /** Raw LLM response for debugging / audit. */
  rawResponse?: string;
}

// ---------------------------------------------------------------------------
// Model-as-Judge Interfaces (Task 8.4)
// ---------------------------------------------------------------------------

/** Category of a judge-detected issue. */
export type JudgeIssueCategory =
  | 'alignment'
  | 'contrast'
  | 'overflow'
  | 'spacing'
  | 'typography'
  | 'responsive'
  | 'color'
  | 'design-deviation'
  | 'accessibility'
  | 'other';

/** A single issue raised by the model judge. */
export interface JudgeIssue {
  /** Category of the issue. */
  category: JudgeIssueCategory;
  /** Severity of the issue. */
  severity: Severity;
  /** Human-readable description of what's wrong. */
  description: string;
  /** Optional element/region hint (selector or rough location). */
  location?: string;
  /** Optional remediation suggestion. */
  suggestion?: string;
}

/**
 * Verdict from the model-as-judge evaluation of a single screenshot.
 *
 * Unlike {@link AIAnalysis} (which compares against a baseline), a judge
 * evaluates a screenshot against design intent — Figma frames or general UI
 * heuristics — with no baseline required.
 */
export interface JudgeResult {
  /** The route that was judged. */
  route: Route;
  /** Viewport width used for the judgement. */
  viewport: number;
  /** Browser engine used for the judgement. */
  browser: BrowserEngine;
  /** Named capture mode, when non-default. */
  mode?: string;
  /** Set when the page was too tall to send whole: the model saw only its top. */
  cropped?: { shownHeight: number; pageHeight: number };
  /** Whether the screenshot passes the quality bar. */
  pass: boolean;
  /** Issues found during evaluation. */
  issues: JudgeIssue[];
  /** Overall confidence in the verdict (`0–1`). */
  confidence: number;
  /** Whether a Figma design reference informed the judgement. */
  withDesignReference: boolean;
  /** Raw LLM response for debugging / audit. */
  rawResponse?: string;
  /** Error message if the judgement failed. */
  error?: string;
  /** Set when the judgement was skipped because `ai.maxCalls` was reached. */
  skipped?: 'budget';
}

// ---------------------------------------------------------------------------
// Run Result Interfaces
// ---------------------------------------------------------------------------

/**
 * Timing breakdown of a complete pipeline run.
 *
 * All values are in milliseconds.
 */
export interface RunTiming {
  /** Time spent discovering routes. */
  discovery: number;
  /** Time spent rendering screenshots. */
  render: number;
  /** Time spent running pixel comparisons. */
  compare: number;
  /** Time spent on AI analysis. */
  ai: number;
  /** Time spent generating (and optionally verifying) fixes. */
  fix?: number;
  /** Total wall-clock time for the entire run. */
  total: number;
}

/**
 * Complete result of a Frontguard pipeline run.
 *
 * Includes aggregate summary, per-route diffs, timing, and the config
 * that was used so reports can reproduce the run.
 */
/**
 * A single performance budget result for one route × viewport, surfaced onto
 * the {@link RunResult} so reporters can correlate budget violations with the
 * visual diff for the same route. Mirrors the perf-budgets plugin's internal
 * `BudgetCheckResult` without coupling core types to the plugin module.
 */
export interface PerfReport {
  /** Route path. */
  route: string;
  /** Viewport width in px. */
  viewport: number;
  /** Browser the metrics come from. */
  browser?: BrowserEngine;
  /** Named capture mode, when non-default. */
  mode?: string;
  /** Collected metrics for this screenshot. */
  metrics: {
    lcp?: number;
    cls?: number;
    ttfb?: number;
    /** Total page weight in bytes. */
    pageWeight?: number;
    /** Number of resource requests. */
    resources?: number;
  };
  /** Budget violations (empty when the route is within all budgets). */
  violations: Array<{
    metric: string;
    actual: number;
    budget: number;
    unit: string;
  }>;
  /**
   * Metrics that degraded beyond the configured threshold **since the previous
   * run** (run-over-run regression), if delta tracking is enabled. Empty/omitted
   * when there is no prior run or nothing regressed.
   */
  regressions?: Array<{
    metric: string;
    /** Value on the previous run. */
    previous: number;
    /** Value on this run. */
    current: number;
    /** Relative change as a fraction (0.33 = 33% worse), or null when the previous value was 0. */
    deltaPct: number | null;
    unit: string;
  }>;
}

/** One visible element whose border box passes the viewport's right edge. */
export interface HorizontalOverflowElement {
  selector: string;
  /** Pixels by which the border box passes `innerWidth`. */
  overflowPx: number;
}

/**
 * Page measurement taken in the screenshot's document.
 * `scrollWidth > innerWidth` is recorded even when nothing is flagged.
 */
export interface HorizontalOverflowMeasure {
  innerWidth: number;
  scrollWidth: number;
  elements: HorizontalOverflowElement[];
}

/**
 * One route's horizontal overflow. `flagged` is true only when `elements`
 * is non-empty. Reporters and the exit code must not treat an unflagged
 * row, or any row, as a pixel failure.
 */
export interface HorizontalOverflowReport extends HorizontalOverflowMeasure {
  route: string;
  viewport: number;
  browser: BrowserEngine;
  mode?: string;
  flagged: boolean;
}

export interface TextSnapshotReport {
  route: string;
  viewport: number;
  browser: BrowserEngine;
  kind: 'aria' | 'json' | 'markdown';
  /** `new` and `replaced` are saved when this is a baseline update. */
  status: 'match' | 'mismatch' | 'new' | 'replaced' | 'error';
  mode?: string;
  /** Short mismatch preview. It does not change the pixel result. */
  excerpt?: string;
  /** What `frontguard review` saves when a person accepts the page. Only `review.json` has it. */
  body?: string;
  /** The saved text that `body` was compared with, null when there was none. Also only in `review.json`. */
  before?: string | null;
}

export interface RunResult {
  /**
   * True when this result records a baseline update that wrote baselines.
   * Absent when the write was refused.
   */
  baselineUpdate?: boolean;
  /**
   * Set when a baseline update was refused. Reporters show this text and do
   * not describe the screenshots as accepted. Pixel status stays unchanged.
   */
  baselineRefusal?: string;
  /** Aggregate summary counts. */
  summary: {
    /** Total number of route × viewport × browser combinations tested. */
    total: number;
    /** Combinations that passed (within threshold). */
    passed: number;
    /** Combinations flagged as regressions. */
    regressions: number;
    /** Combinations that changed but below regression threshold. */
    warnings: number;
    /** Routes with no existing baseline (first capture). */
    newPages: number;
    /** Combinations that errored during capture or comparison. */
    errors: number;
  };
  /** Per-combination diff results. */
  diffs: DiffResult[];
  /** Timing breakdown of the run. */
  timing: RunTiming;
  /** Configuration used for this run. */
  config: FrontguardConfig;
  /** Pages that this run did not check: with `onlyChanged`, the ones that no change seemed to reach. */
  notChecked?: string[];
  /** Why a page in `notChecked` was not checked, when `onlyChanged` is not the reason. */
  notCheckedReasons?: Record<string, string>;
  /** What an update did to the shots: `saved` had no baseline before, `replaced` looks different now. */
  savedBaselines?: { saved: number; replaced: number; unchanged: number };
  /** The same for text snapshots, when there are any. */
  savedTexts?: { saved: number; replaced: number; unchanged: number };
  /**
   * Renderer fingerprint check against the baseline.
   * `strictFailure` means the comparison is untrusted (exit 2), not that pixels failed.
   * A missing fingerprint sets `missing` and leaves `strictFailure` false.
   */
  fingerprintCheck?: FingerprintCheck;
  /** What to say about pages in whose place the app showed another one, such as its login. */
  otherPages?: string[];
  /** Accessibility audit results (Task 5.1), if the a11y plugin ran. */
  accessibility?: AccessibilityResult[];
  /**
   * Pages whose accessibility audit did not finish. Nothing is known about their
   * violations. This does not change the exit code of a comparison.
   */
  accessibilityIncomplete?: { route: string; viewport: number; mode?: string; error: string }[];
  /**
   * Optional ARIA, JSON, or Markdown snapshots beside the PNG.
   * A mismatch is reported here and does not change pixel status or exit code.
   * axe-core remains the accessibility plugin.
   */
  textSnapshots?: TextSnapshotReport[];
  /**
   * Horizontal overflow from the capture page. A flagged row lists visible
   * unclipped boxes past the right edge. It does not change pixel status
   * or the exit code.
   */
  horizontalOverflow?: HorizontalOverflowReport[];
  /**
   * Why the accessibility plugin fails this run: `failOnViolation` is on, and a page has
   * violations or could not be checked. The exit code is 2.
   */
  accessibilityFailure?: string;
  /** Performance budget results, if the perf-budgets plugin ran. */
  perf?: PerfReport[];
  /** True when perf-budgets violated a budget with `failOnBudgetExceeded: true`. */
  perfBudgetFailed?: boolean;
  /** Third-party script inventory changes, if the third-party-scripts plugin ran. */
  thirdPartyScripts?: ThirdPartyScriptResult[];
  /** Model-as-judge verdicts (Task 8.4), if judge mode ran. */
  judgements?: JudgeResult[];
  /** Model-call accounting (calls, tokens, latency, budget skips), when AI is configured. */
  aiUsage?: AIUsageSummary;
}

/**
 * Third-party script inventory change for one route × viewport, surfaced onto
 * the {@link RunResult} by the third-party-scripts plugin. Reports script
 * origins that appeared or disappeared since the previous run.
 */
export interface ThirdPartyScriptResult {
  /** Route path. */
  route: string;
  /** Viewport width in px. */
  viewport: number;
  /** Third-party origins newly present this run. */
  added: string[];
  /** Third-party origins no longer present this run. */
  removed: string[];
  /** Full third-party origin list observed this run. */
  current: string[];
}

// ---------------------------------------------------------------------------
// Baseline Interfaces
// ---------------------------------------------------------------------------

/**
 * What rendered and compared a baseline snapshot.
 * Written on schema 2 manifests. Absent on schema 1.
 */
export interface RendererFingerprint {
  /** Frontguard CLI version (`CLI_VERSION`). */
  frontguard: string;
  /** Installed `playwright` package version. */
  playwright: string;
  /** Browser Playwright actually launched. Version and channel come from Playwright, not a guessed build id. */
  browser: {
    name: string;
    /** `browserVersion` from Playwright's browser registry, when published. */
    version?: string;
    /** Playwright's registry title (for example Chrome Headless Shell or Chrome for Testing). */
    channel?: string;
  };
  /** `FRONTGUARD_IMAGE_DIGEST` when set. Omitted otherwise. */
  imageDigest?: string;
  os: NodeJS.Platform;
  arch: string;
  /** Device scale factor used for the capture. */
  deviceScaleFactor: number;
  pixelmatch: {
    version: string;
    /** Color options passed to pixelmatch for the whole-image count. */
    options: { threshold: number; includeAA: boolean };
  };
  /** Screenshot options passed to the capture call. */
  screenshot: { fullPage: boolean; type: string };
  /**
   * Capture runner when the caller knows it (`storybook`, `ladle`, `histoire`, `routes`).
   * Preserved when already stored. Ladle and Histoire are not discovered here.
   */
  captureRunner?: string;
  /** Per-mode settings fingerprint recorded for named capture modes. */
  mode?: {
    name: string;
    settings: CaptureModeConfig;
  };
}

/** The work that a baseline was first saved from. */
export interface SavedFrom {
  commit: string;
  branch?: string;
  /** Set when some files were not committed yet, so `commit` does not have all of that work. */
  uncommitted?: true;
  /** Set when the app had baselines of other pages already. The pages of a first set are often much older than it. */
  addedLater?: true;
}

/** One viewport × browser baseline inside a route entry. */
export interface BaselineSnapshot {
  sha256: string;
  updatedAt: string;
  /** Where the page had its first baseline of this size. Saving it again does not change it. Absent in old manifests. */
  savedFrom?: SavedFrom;
  /** The address of the page has a secret that its name leaves out. Another page can have the same name later. */
  hasSecret?: true;
  fingerprint?: RendererFingerprint;
  /**
   * Color scheme this snapshot was captured with.
   * Absent on snapshots written before the field existed.
   * Not part of the baseline path until named modes exist.
   */
  colorScheme?: ColorScheme;
}

/** Result of comparing a baseline fingerprint with the current runtime. */
export interface FingerprintCheck {
  /** Field paths that differ, such as `browser.version`. */
  fields: string[];
  /** One human-readable line per differing field. */
  lines: string[];
  /** At least one compared baseline had no fingerprint. */
  missing: boolean;
  /** Strict mode and a real field mismatch. Never set only because a fingerprint is missing. */
  strictFailure: boolean;
}

/**
 * Manifest tracking all stored baselines.
 *
 * Persisted in the Git orphan branch (`frontguard-baselines`) alongside
 * the PNG baseline images. Schema 1 manifests omit fingerprints and still load.
 * New writes use schema 2.
 */
export interface BaselineManifest {
  /** Schema version for forward-compatible manifest evolution. */
  schemaVersion: number;
  /** Frontguard version string that created this manifest. */
  createdBy: string;
  /** ISO-8601 timestamp of the last manifest update. */
  updatedAt: string;
  /** Source commit SHA when baselines were captured. */
  sourceCommitSha?: string;
  /** Source branch name when baselines were captured. */
  sourceBranch?: string;
  /** Configs with a name that Frontguard does not look for, which saved baselines here. Paths from the top of the repository. */
  configs?: string[];
  /** Route-keyed map of baseline metadata. */
  routes: Record<string, BaselineRouteInfo>;
}

/**
 * Metadata about a single route's baseline images.
 */
export interface BaselineRouteInfo {
  /** Viewport widths that have baselines stored. */
  viewports: number[];
  /** Browser engines that have baselines stored. */
  browsers: BrowserEngine[];
  /** Whether the page was opened with a last slash, when that differs from its name. */
  lastSlash?: boolean;
  /** ISO-8601 timestamp of the last baseline update for this route. */
  lastUpdated: string;
  /** Content-addressable SHA-256 hex digest of the latest baseline PNG buffer. */
  sha256?: string;
  /** Folder the baselines were saved from, relative to the top of the repository (`.` is the top). */
  folder?: string;
  /** Per-combination (`<viewport>/<browser>`) SHA-256, timestamp, and renderer fingerprint. */
  snapshots?: Record<string, BaselineSnapshot>;
}

/** Alias for a single entry in the baseline manifest's `routes` map. */
export type BaselineManifestEntry = BaselineRouteInfo;

// ---------------------------------------------------------------------------
// Contract Interfaces (Reporters & Storage)
// ---------------------------------------------------------------------------

/**
 * Reporter interface — all output reporters implement this contract.
 *
 * Reporters receive lifecycle callbacks throughout the pipeline and are
 * responsible for presenting progress and final results to the user
 * (terminal, HTML file, CI comment, etc.).
 */
export interface Reporter {
  /**
   * True when someone other than the person at the terminal reads the result,
   * such as a script or the people on a pull request. A run that cannot start
   * then still ends with a result, and not only with an error message.
   */
  readonly needsResult?: boolean;
  /** Called when a pipeline stage begins. */
  onStageStart(stage: PipelineStage, detail?: string): void;
  /** Called periodically during a stage with progress numbers. */
  onStageProgress(stage: PipelineStage, current: number, total: number, detail?: string): void;
  /** Called when a pipeline stage completes successfully. */
  onStageComplete(stage: PipelineStage, detail?: string): void;
  /** Called once after the entire pipeline finishes. */
  onComplete(result: RunResult): void | Promise<void>;
  /** Called on a fatal, unrecoverable pipeline error. */
  onError(error: Error): void;
}

/**
 * Baseline storage interface.
 *
 * Abstracts where baseline images live — could be a Git orphan branch,
 * a local directory, or a remote object store.
 */
export interface BaselineStorage {
  /** Initialise the storage backend (create dirs, checkout branch, etc.). */
  init(): Promise<void>;
  /** Read a baseline image. Returns `null` if no baseline exists yet. */
  readBaseline(route: string, viewport: number, browser: BrowserEngine, mode?: string): Promise<Buffer | null>;
  /** Write (or overwrite) a baseline image. */
  writeBaseline(route: string, viewport: number, browser: BrowserEngine, buffer: Buffer, mode?: string): Promise<void>;
  /** Write multiple baseline images (and optional manifest / sibling text files) in a single transaction. */
  writeBaselines?(
    entries: Array<{ route: string; viewport: number; browser?: BrowserEngine; mode?: string; buffer: Buffer }>,
    manifest?: BaselineManifest,
    textFiles?: Array<{ route: string; viewport: number; browser?: BrowserEngine; mode?: string; suffix: string; body: string }>,
  ): Promise<void>;
  /** Read the baseline manifest. Returns `null` if none exists. */
  readManifest(): Promise<BaselineManifest | null>;
  /** Write (or overwrite) the baseline manifest. */
  writeManifest(manifest: BaselineManifest): Promise<void>;
  /** Check whether any baselines have been stored yet. */
  hasBaselines(): Promise<boolean>;
}
