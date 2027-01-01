/**
 * Configuration loader and validator for Frontguard.
 *
 * Searches for config files in priority order, validates the raw object
 * against a Zod schema, applies sensible defaults, and exposes helpers
 * for `frontguard init` scaffolding and framework detection.
 *
 * @module core/config
 */

import { z } from "zod";
import { baselineStoragePath } from "../storage/baseline-path.js";
import { SetupError } from "./pipeline-errors.js";
import { DEFAULT_AI_MODELS } from "../diff/ai-provider.js";
import {
  isHttpUrl,
  isOriginBoundPath,
  isSafeAiBaseUrl,
} from "../discovery/story-url.js";
import { reachableUrl } from "../utils/docker-host.js";
import { defaultWorkers } from "./default-workers.js";
import { closestName, parseJson } from "../utils/text.js";
import { isFirstTime, logger } from "../utils/logger.js";
import { knowLogins, loginOf } from "../utils/known-logins.js";
import { containsSecret } from "../utils/redact.js";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { tsImport } from "tsx/esm/api";
import type { CaptureModeConfig, FrontguardConfig } from "./types.js";
import {
  getFrameworkInfo,
} from "../templates/index.js";

// ---------------------------------------------------------------------------
// Zod Sub-Schemas
// ---------------------------------------------------------------------------

/**
 * Builds a Zod v4 `error` callback that customizes ONLY the `invalid_type`
 * issue, mirroring Zod v3's `invalid_type_error`. Returning `undefined` for
 * any other issue (e.g. `.int()`, `.min()`, `.max()`) lets Zod fall back to its
 * default message, exactly as `invalid_type_error` did in v3.
 */
const invalidTypeError =
  (message: string) =>
  (issue: z.core.$ZodRawIssue): string | undefined =>
    issue.code === "invalid_type" ? message : undefined;

/**
 * Optional Ladle or Histoire block. An empty object stays off. Filters or a
 * timeout without `url` or `dir` are a config error. Storybook stays on its
 * own schema, which still requires `url`.
 */
function storyIndexSchema(name: "ladle" | "histoire") {
  return z
    .object({
      url: z
        .url({
          error: `Config error at \`${name}.url\`: expected a valid URL`,
        })
        .refine(isHttpUrl, {
          message: `Config error at \`${name}.url\`: only http:// and https:// URLs are allowed`,
        })
        .optional(),
      dir: z.string().min(1).optional(),
      stories: z.array(z.string().min(1)).optional(),
      exclude: z.array(z.string().min(1)).optional(),
      fetchTimeoutMs: z.number().int().positive().optional(),
    })
    .superRefine((value, ctx) => {
      const hasTarget = Boolean(value.url || value.dir);
      const hasNotes =
        value.stories !== undefined ||
        value.exclude !== undefined ||
        value.fetchTimeoutMs !== undefined;
      if (!hasTarget && hasNotes) {
        ctx.addIssue(`Config error at \`${name}\`: url or dir is required`);
      }
    });
}

/** A width or browser that is listed twice is one. */
const once = <T>(list: T[]): T[] => [...new Set(list)];

/** Zod schema for route-discovery options. */
function whyNoPlugin(plugin: unknown): string | undefined {
  // `isCi && createX()` leaves a plugin out on purpose.
  if (plugin === false) return undefined;
  if (typeof plugin === "function") return `is a function, not a plugin. Call it: ${plugin.name || "createMyPlugin"}()`;
  // An unset variable: `process.env.CI && createX()`.
  if (plugin == null || plugin === "") return "is empty. To leave a plugin out, write false, such as Boolean(process.env.CI) && createMyPlugin()";
  if (typeof plugin === "string") return `is the text "${plugin}", not a plugin. Import the plugin in frontguard.config.ts and call it, such as createAccessibilityPlugin()`;
  if (typeof (plugin as { then?: unknown }).then === "function") return "is a promise, not a plugin. Write await before the call";
  const name = (plugin as { name?: unknown }).name;
  return typeof name === "string" && name.trim() ? undefined : "is not a plugin: it has no name";
}

const discoverSchema = z.object({
  startUrl: z
    .string()
    .min(1, "discover.startUrl must not be empty")
    .refine((u) => isOriginBoundPath(u) || isHttpUrl(u), {
      message: "discover.startUrl must be an origin-bound path or http(s) URL",
    })
    .optional(),
  maxDepth: z.number().int().positive().default(3),
  maxRoutes: z.number().int().positive().default(50),
  exclude: z
    .array(
      z.string().superRefine((pattern, ctx) => {
        // No address has these signs, so it can only be meant as a regular expression. Others also work as plain text.
        if (!/^\^|\\/.test(pattern)) return;
        try {
          new RegExp(pattern);
        } catch (err) {
          ctx.addIssue(`"${pattern}" is not a valid regular expression (${(err as Error).message.split(": ").pop()}). For everything below /admin, write "/admin/*" or "^/admin/.*"`);
        }
      }),
    )
    .default([]),
});

/**
 * Default AI model identifiers per provider when omitted in configuration.
 * Defined once in `diff/ai-provider.ts`, which the Playwright plugin shares.
 */
export { DEFAULT_AI_MODELS };

/** Zod schema for AI configuration. */
const aiConfigSchema = z
  .object({
    provider: z.enum(["openai", "anthropic", "gemini"]),
    model: z.string().min(1, "AI model must not be empty").optional(),
    baseUrl: z
      .string()
      .url()
      .refine(isSafeAiBaseUrl, {
        message: "ai.baseUrl must use https:// (or http:// only for localhost/127.0.0.1/[::1])",
      })
      .optional(),
    maxOutputTokens: z.number().int().positive().optional(),
    timeoutMs: z.number().int().positive().max(300_000).optional(),
    maxCalls: z.number().int().nonnegative().default(50),
    allowFallback: z.boolean().optional(),
  })
  .transform((val) => ({
    provider: val.provider,
    model: val.model ?? DEFAULT_AI_MODELS[val.provider],
    ...(val.baseUrl !== undefined ? { baseUrl: val.baseUrl } : {}),
    ...(val.maxOutputTokens !== undefined ? { maxOutputTokens: val.maxOutputTokens } : {}),
    ...(val.timeoutMs !== undefined ? { timeoutMs: val.timeoutMs } : {}),
    maxCalls: val.maxCalls,
    ...(val.allowFallback !== undefined ? { allowFallback: val.allowFallback } : {}),
  }));

/** Zod schema for an ignore rule. */
const ignoreRuleSchema = z
  .object({
    selector: z
      .string()
      .min(1, "ignore rule selector must not be empty")
      .optional(),
    rect: z
      .object({
        x: z.number(),
        y: z.number(),
        width: z.number(),
        height: z.number(),
      })
      .optional(),
    description: z.string().optional(),
    since: z.iso.date().optional(),
  })
  .refine((r) => r.selector || r.rect, {
    message: "IgnoreRule must have selector or rect",
  });

/** Zod schema for auth configuration. */
const authConfigSchema = z.object({
  storageState: z.string().min(1, "auth.storageState is empty, so pages would be checked signed out. Leave auth out if that is what you want").optional(),
});

/** Zod schema for image-upload configuration. */
const imageUploadSchema = z
  .object({
    provider: z.enum(["r2", "s3", "github-artifacts", "local"]),
    bucket: z.string().optional(),
    region: z.string().optional(),
    endpoint: z.string().optional(),
    forcePathStyle: z.boolean().optional(),
    accessKeyId: z.string().optional(),
    secretAccessKey: z.string().optional(),
    publicUrlPrefix: z.string().optional(),
    outputDir: z.string().optional(),
    project: z.string().optional(),
  })
  .refine(
    (c) => {
      // R2/S3 require a bucket (credentials may come from env, so not enforced here).
      if (c.provider === "r2" || c.provider === "s3") return Boolean(c.bucket);
      return true;
    },
    { message: 'imageUpload.bucket is required when provider is "r2" or "s3"' },
  );

/** Browser engine enum. */
const browserEngineSchema = z.enum(["chromium", "firefox", "webkit"]);

/** Color scheme enum. */
const colorSchemeSchema = z.enum(["light", "dark"]);

/** Named capture mode schema. */
export const captureModeSchema = z.object({
  colorScheme: colorSchemeSchema.optional(),
  reducedMotion: z.enum(["reduce", "no-preference"]).optional(),
  forcedColors: z.enum(["active", "none"]).optional(),
  contrast: z.enum(["more", "less", "no-preference"]).optional(),
  locale: z.string().min(1).optional(),
  timezoneId: z.string().min(1).optional(),
});

/** Declarative pre-capture route action schema. */
const routeActionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("click"),
    selector: z.string().min(1, "click action selector must not be empty"),
  }),
  z.object({
    type: z.literal("hover"),
    selector: z.string().min(1, "hover action selector must not be empty"),
  }),
  z.object({
    type: z.literal("fill"),
    selector: z.string().min(1, "fill action selector must not be empty"),
    value: z.string(),
  }),
  z.object({
    type: z.literal("press"),
    selector: z.string().min(1).optional(),
    key: z.string().min(1, "press action key must not be empty"),
  }),
  z.object({
    type: z.literal("waitForSelector"),
    selector: z.string().min(1, "waitForSelector action selector must not be empty"),
    state: z.enum(["visible", "attached", "hidden"]).optional(),
  }),
  z.object({
    type: z.literal("wait"),
    ms: z.number().int().nonnegative(),
  }),
], { error: 'must be "click", "hover", "fill", "press", "waitForSelector" or "wait"' });

/** Stability convergence schema. */
const stabilityConfigSchema = z.object({
  maxAttempts: z.number().int().min(2).max(10).optional(),
  intervalMs: z.number().int().nonnegative().max(5_000).optional(),
  pixelThreshold: z.number().min(0).max(1).optional(),
  maxUnstableRatio: z.number().min(0).max(1).optional(),
});

/** Freeze time schema accepting boolean, numeric timestamp, or valid ISO date string. */
const freezeTimeSchema = z.union([
  z.boolean(),
  z.number(),
  z
    .string()
    .min(1)
    .refine((val) => !Number.isNaN(Date.parse(val)), {
      message: "Invalid ISO date string for freezeTime",
    }),
]);

/** Origin-bound relative path starting with `/` (rejects protocol-relative, full URLs, backslashes, control chars). */
const routePathSchema = z
  .string()
  .min(1, "route.path must not be empty")
  .refine((p) => isOriginBoundPath(p), {
    message: "route.path must start with '/' and stay within baseUrl origin",
  });

/** Valid named capture mode identifier (matches review/prune safe-mode contract). */
const modeNameSchema = z
  .string()
  .regex(/^[a-zA-Z0-9_-]+$/, 'Mode names must match /^[a-zA-Z0-9_-]+$/')
  .refine((value) => value !== 'default', 'Mode name "default" is reserved');

/**
 * Zod schema for a per-route configuration object.
 * Allows overriding threshold / ignore / viewport / actions / colorScheme per route.
 */
const routeConfigSchema = z.object({
  path: routePathSchema,
  threshold: z
    .number()
    .min(0, "route.threshold must be >= 0")
    .max(1, "route.threshold must be <= 1")
    .optional(),
  ignore: z.array(ignoreRuleSchema).optional(),
  viewport: z.array(z.number().int().positive()).overwrite(once).optional(),
  label: z.string().optional(),
  waitForSelector: z.string().min(1).optional(),
  colorScheme: colorSchemeSchema.optional(),
  actions: z.array(routeActionSchema).optional(),
  freezeTime: freezeTimeSchema.optional(),
  seedRandom: z.union([z.boolean(), z.number()]).optional(),
  blockUrls: z.array(z.string().min(1)).optional(),
  mode: modeNameSchema.optional(),
  status: z.number().int().min(100).max(599).optional(),
  modes: z
    .union([
      z.literal(false),
      z.array(modeNameSchema),
      z.record(modeNameSchema, captureModeSchema),
    ])
    .optional(),
});

/** A route entry — either a plain string path or a {@link routeConfigSchema}. */
const routeEntrySchema = z.union([routePathSchema, routeConfigSchema], { error: 'must be a path such as "/pricing", or an object with a path' });

export interface ResolvedRouteMode {
  name?: string;
  settings?: CaptureModeConfig;
}

/**
 * Whether a word is `name` with letters in another order or case, or with one missing or doubled. Short names are near many other
 * words, such as `flight` and `right` near `light`, so only in a long one another letter, or one more, is a mistake too.
 */
function isMisspelled(word: string, name: string): boolean {
  const [a, b] = [word.toLowerCase(), name.toLowerCase()];
  const without = (text: string, i: number): string => text.slice(0, i) + text.slice(i + 1);
  const sorted = (text: string): string => [...text].sort().join("");
  const isLong = b.length > 5;
  return (
    sorted(a) === sorted(b) ||
    [...b].some((_, i) => sorted(without(b, i)) === sorted(a) || (isLong && a.length === b.length && without(a, i) === without(b, i))) ||
    [...a].some((letter, i) => (isLong ? /\p{L}/u.test(letter) : letter === a[i - 1]) && without(a, i) === b)
  );
}

function lookupModeSettings(
  name: string,
  globalModes?: Record<string, CaptureModeConfig>,
): CaptureModeConfig {
  if (globalModes && globalModes[name]) return { ...globalModes[name] };
  if (name === "light" || name === "dark") return { colorScheme: name };
  return {};
}

/**
 * Resolves the effective capture modes for a route entry or runtime route.
 *
 * - `modes: false` or `modes: []` opts out of global modes and captures the default mode.
 * - `modes: ['light', 'dark']` selects named modes from `globalModes` (with `'light'`/`'dark'` fallback).
 * - `modes: { highContrast: { contrast: 'more' } }` uses inline named modes on the route.
 * - `mode: 'dark'` selects a single named mode.
 * - Otherwise, when `globalModes` is non-empty, all global modes apply.
 * - When no modes are configured, returns a single default mode `{ name: undefined }`.
 */
export function resolveRouteModes(
  entry:
    | string
    | {
        mode?: string;
        modes?: string[] | false | Record<string, CaptureModeConfig>;
        modeConfig?: CaptureModeConfig;
      },
  globalModes?: Record<string, CaptureModeConfig>,
): ResolvedRouteMode[] {
  if (typeof entry !== "string") {
    if (entry.modes === false || (Array.isArray(entry.modes) && entry.modes.length === 0)) {
      return [
        {
          name: entry.mode,
          settings: entry.mode ? entry.modeConfig ?? lookupModeSettings(entry.mode, globalModes) : entry.modeConfig,
        },
      ];
    }
    if (Array.isArray(entry.modes)) {
      return entry.modes.map((name) => ({
        name,
        settings: lookupModeSettings(name, globalModes),
      }));
    }
    if (entry.modes && typeof entry.modes === "object") {
      const entries = Object.entries(entry.modes);
      if (entries.length === 0) return [{ name: undefined }];
      return entries.map(([name, settings]) => ({
        name,
        settings: { ...lookupModeSettings(name, globalModes), ...settings },
      }));
    }
    if (entry.mode) {
      return [
        {
          name: entry.mode,
          settings: entry.modeConfig ?? lookupModeSettings(entry.mode, globalModes),
        },
      ];
    }
  }
  if (globalModes && Object.keys(globalModes).length > 0) {
    return Object.entries(globalModes).map(([name, settings]) => ({
      name,
      settings: { ...settings },
    }));
  }
  return [{ name: undefined }];
}

/**
 * Computes the projected number of screenshot captures for a route list and config.
 */
export function projectedCaptureCount(
  routes: ReadonlyArray<
    | string
    | {
        viewport?: number[];
        mode?: string;
        modes?: string[] | false | Record<string, CaptureModeConfig>;
        modeConfig?: CaptureModeConfig;
      }
  >,
  config: Pick<FrontguardConfig, "viewports" | "browsers" | "modes">,
): number {
  let count = 0;
  for (const route of routes) {
    const viewports =
      typeof route === "string" || !route.viewport || route.viewport.length === 0
        ? config.viewports
        : route.viewport;
    const modes = resolveRouteModes(route, config.modes);
    count += viewports.length * modes.length * config.browsers.length;
  }
  return count;
}

type BaselineKeyEntry =
  | string
  | {
      path: string;
      viewport?: number[];
      colorScheme?: string;
      label?: string;
      mode?: string;
      modes?: string[] | false | Record<string, CaptureModeConfig>;
    };

function expandBaselineKeyFiles(
  index: number,
  entry: BaselineKeyEntry,
  config: {
    viewports: number[];
    browsers: Array<"chromium" | "firefox" | "webkit">;
    modes?: Record<string, CaptureModeConfig>;
  },
): { description: string; files: string[] } {
  const path = typeof entry === "string" ? entry : entry.path;
  const viewports =
    typeof entry === "string" || !entry.viewport?.length
      ? config.viewports
      : entry.viewport;
  const modes = resolveRouteModes(entry, config.modes);
  let description = `routes[${index}] "${path}"`;
  if (typeof entry !== "string") {
    const modeNote = entry.mode
      ? `mode=${entry.mode}`
      : Array.isArray(entry.modes) && entry.modes.length > 0
        ? `modes=${entry.modes.join("+")}`
        : "";
    const details = [
      modeNote,
      entry.colorScheme ? `colorScheme=${entry.colorScheme}` : "",
      entry.label ? `label=${entry.label}` : "",
    ].filter(Boolean);
    if (details.length > 0) {
      description = `${description} (${details.join(", ")})`;
    }
  }
  const files: string[] = [];
  for (const viewport of viewports) {
    for (const mode of modes) {
      for (const browser of config.browsers) {
        files.push(baselineStoragePath(path, viewport, browser, mode.name));
      }
    }
  }
  return { description, files };
}

/**
 * Names two route entries that would write the same baseline file.
 * The file key is path + viewport + mode + browser. Routes that differ by
 * `modes` (or `mode`) write distinct baseline files and do not collide.
 */
export function duplicateBaselineKeyMessage(config: {
  routes?: BaselineKeyEntry[];
  viewports: number[];
  browsers: Array<"chromium" | "firefox" | "webkit">;
  modes?: Record<string, CaptureModeConfig>;
}): string | null {
  const seen = new Map<string, string>();
  for (const [index, entry] of (config.routes ?? []).entries()) {
    const { description, files } = expandBaselineKeyFiles(index, entry, config);
    for (const file of files) {
      const previous = seen.get(file);
      if (previous) {
        return (
          `${previous} and ${description} share baseline file ${file}. ` +
          "Color scheme, label, and actions do not get their own file yet, " +
          "so give the entries different paths, viewports, or modes."
        );
      }
      seen.set(file, description);
    }
  }
  return null;
}

/**
 * Two routes of a run with different paths but one baseline file, such as `/v1.2` and `/v1_2`.
 * The config check above cannot see routes that a crawl, a framework or a plugin found.
 * With `ignoreCase`, `/Shop` and `/shop` count as one file too.
 */
export function sharedBaselineFile(
  routes: readonly BaselineKeyEntry[],
  config: Pick<FrontguardConfig, "viewports" | "browsers" | "modes">,
  ignoreCase = false,
): { paths: [string, string]; file: string } | undefined {
  const seen = new Map<string, string>();
  for (const [index, route] of routes.entries()) {
    const path = typeof route === "string" ? route : route.path;
    for (const file of expandBaselineKeyFiles(index, route, config).files) {
      const key = ignoreCase ? file.toLowerCase() : file;
      const previous = seen.get(key);
      if (previous !== undefined && previous !== path) return { paths: [previous, path], file };
      seen.set(key, path);
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Main Config Schema
// ---------------------------------------------------------------------------

/** Part of a path on the baselines branch. One case only: macOS and Windows see `Shop` and `shop` as one folder. */
const PROJECT_NAME_RE = /^[a-z0-9]([a-z0-9._-]{0,62}[a-z0-9])?$/;

/**
 * Zod schema for the complete Frontguard configuration.
 *
 * Every field that has a default is optional in user-supplied config —
 * Zod will fill in the value.  `baseUrl` is the only truly required
 * field.
 */
export const configSchema = z.object({
  version: z
    .number({
      error: invalidTypeError("Config error at `version`: expected number"),
    })
    .int()
    .positive()
    .default(1),

  baseUrl: z
    .url({
      error: (issue) =>
        issue.input === undefined
          ? "Config error at `baseUrl`: this field is required"
          : "Config error at `baseUrl`: expected a valid URL",
    })
    .refine(isHttpUrl, {
      message: "Config error at `baseUrl`: only http:// and https:// URLs are allowed",
    }),

  routes: z.array(routeEntrySchema).optional(),

  discover: discoverSchema.optional(),

  viewports: z
    .array(
      z
        .number({
          error: invalidTypeError(
            "Config error at `viewports`: expected array of numbers",
          ),
        })
        .int()
        .positive(),
    )
    .min(1, "Config error at `viewports`: must contain at least one viewport")
    .overwrite(once)
    .default([375, 768, 1440]),

  browsers: z
    .array(browserEngineSchema)
    .min(1, "Config error at `browsers`: must contain at least one browser")
    .overwrite(once)
    .default(["chromium"]),

  /**
   * Pixel-diff threshold as a fraction `0–1` (e.g. `0.1` = 10%).
   * Represents the fraction of changed pixels needed to flag a diff.
   * The pipeline converts to percentage (`threshold * 100`) when comparing
   * against `DiffResult.diffPercentage` which is `0–100`.
   */
  threshold: z
    .number({
      error: invalidTypeError(
        "Config error at `threshold`: expected number, got string",
      ),
    })
    .min(0, "Config error at `threshold`: must be >= 0")
    .max(1, "Config error at `threshold`: must be <= 1")
    .default(0.1),

  ai: aiConfigSchema.optional(),

  ignore: z.array(ignoreRuleSchema).default([]),

  auth: authConfigSchema.optional(),

  smartRender: z
    .boolean({
      error: invalidTypeError(
        "Config error at `smartRender`: expected boolean",
      ),
    })
    .default(true),

  onlyChanged: z
    .boolean({
      error: invalidTypeError(
        "Config error at `onlyChanged`: expected boolean",
      ),
    })
    .default(false),

  includeAllRoutes: z.boolean().optional(),
  explicitBaseUrl: z.boolean().optional(),
  /** Set by the CLI, not by people: there is no config file. */
  noConfigFile: z.boolean().optional(),
  /** Set by the CLI: `--routes` picked these pages. */
  somePages: z.boolean().optional(),
  unlisted: z.array(z.string()).optional(),
  configDir: z.string().optional(),
  configFile: z.string().optional(),

  /** Gives this app baselines of its own. Needed when two apps in one repository have the same pages. */
  project: z
    .string()
    .regex(
      PROJECT_NAME_RE,
      "Config error at `project`: use 1 to 64 lowercase letters, digits, dots, dashes or underscores, and start and end with a letter or digit",
    )
    .refine((name) => !name.includes(".."), "Config error at `project`: two dots in a row are not allowed")
    .optional(),

  workers: z
    .number({
      error: invalidTypeError("Config error at `workers`: expected number"),
    })
    .int()
    .positive()
    .max(16)
    .default(() => defaultWorkers()),

  pageTimeout: z
    .number({
      error: invalidTypeError("Config error at `pageTimeout`: expected number"),
    })
    .int()
    .positive()
    .default(30_000),

  maxHeight: z
    .number({
      error: invalidTypeError("Config error at `maxHeight`: expected number"),
    })
    .int()
    .positive()
    .max(50_000)
    .default(5_000),

  outputDir: z.string().default("./frontguard-report"),

  viewportHeight: z
    .number({
      error: invalidTypeError(
        "Config error at `viewportHeight`: expected number",
      ),
    })
    .int()
    .positive()
    .max(10_000)
    .optional(),

  /** Objects with functions, so only their form is looked at. One that is no plugin would leave its check out without a word. */
  plugins: z.array(z.any().superRefine((plugin: unknown, ctx) => {
    const wrong = whyNoPlugin(plugin);
    if (wrong) ctx.addIssue(wrong);
  })).transform((plugins) => plugins.filter((plugin) => plugin !== false)).optional(),

  /** Enable SSIM perceptual diff fallback for borderline results. */
  ssimFallback: z.boolean().optional().default(true),

  /** SSIM threshold — images above this are considered perceptually identical. */
  ssimThreshold: z.number().min(0).max(1).optional().default(0.98),

  /** Number of renders per page for anti-flake (default: 1, recommended: 2-3). */
  antiFlakeRenders: z.number().int().min(1).max(5).optional(),

  /** Freeze Date.now(), new Date(), and page.clock to a fixed timestamp during render. */
  freezeTime: freezeTimeSchema.optional(),

  /** Seed Math.random() with a deterministic Mulberry32 PRNG during render. */
  seedRandom: z.union([z.boolean(), z.number()]).optional(),

  /** URL substrings or wildcard patterns (*) to block before capture. */
  blockUrls: z.array(z.string().min(1)).optional(),

  /** Per-page render retry count on failure (default: 0). */
  renderRetries: z.number().int().min(0).max(3).optional(),

  /** Screenshot image-upload configuration (for PR comment thumbnails). */
  imageUpload: imageUploadSchema.optional(),

  /** Anonymous usage telemetry (default: false). Set true to opt in. */
  telemetry: z.boolean().optional(),

  /** Generate AI-powered CSS fixes for regressions (requires `ai`). */
  generateFixes: z.boolean().optional(),

  /** Verify generated fixes in a sandbox before presenting them (opt-in). */
  verifyFixes: z.boolean().optional(),

  /** Sandbox backend for fix verification (default: 'local'). */
  fixSandbox: z.enum(["local", "daytona"]).optional(),

  /** Storybook integration — enumerate routes from a running Storybook server. */
  storybook: z
    .object({
      url: z
        .url({
          error: (issue) =>
            issue.input === undefined
              ? "Config error at `storybook.url`: this field is required"
              : "Config error at `storybook.url`: expected a valid URL",
        })
        .refine(isHttpUrl, {
          message: "Config error at `storybook.url`: only http:// and https:// URLs are allowed",
        }),
      stories: z.array(z.string().min(1)).optional(),
      exclude: z.array(z.string().min(1)).optional(),
      fetchTimeoutMs: z.number().int().positive().optional(),
      projectRoot: z.string().min(1).optional(),
    })
    .optional(),

  /** Ladle integration. Off unless `url` or `dir` is set. */
  ladle: storyIndexSchema("ladle").optional(),

  /** Histoire integration. Off unless `url` or `dir` is set. */
  histoire: storyIndexSchema("histoire").optional(),

  /**
   * Runner recorded for the baselines under comparison. A mismatch with the
   * selected story runner logs a warning and does not approve any pixels.
   */
  captureRunner: z.enum(["storybook", "ladle", "histoire"]).optional(),

  /** Judge mode configuration (optional Figma design references). */
  judge: z
    .object({
      figmaFileKey: z.string().optional(),
      figmaPages: z.record(z.string(), z.string()).optional(),
      figmaScale: z.number().positive().optional(),
    })
    .optional(),

  /** Global browser color scheme emulation ('light' or 'dark'). */
  colorScheme: colorSchemeSchema.optional(),

  /** Named capture mode bundles ('light', 'dark', reducedMotion, forcedColors, contrast, locale, timezoneId). */
  modes: z.record(modeNameSchema, captureModeSchema).optional(),

  /** Redact sensitive inputs (password, cc-*, [data-frontguard-redact]) in screenshots and DOM snapshots. */
  redactSensitive: z
    .union([z.boolean(), z.array(z.string().min(1))])
    .optional(),

  /** Wait for two consecutive frames to visually converge before accepting a screenshot. */
  waitForStability: z
    .union([z.boolean(), stabilityConfigSchema])
    .optional(),
  /**
   * Renderer fingerprint mismatch policy. `warn` logs differing fields.
   * `strict` exits 2 (untrusted comparison), never because pixels failed.
   */
  fingerprint: z.enum(["warn", "strict"]).default("warn"),
}).superRefine((config, ctx) => {
  for (const [i, entry] of (config.routes ?? []).entries()) {
    const p = typeof entry === "string" ? entry : entry.path;
    if (!isOriginBoundPath(p, config.baseUrl)) {
      ctx.addIssue({
        code: "custom",
        message: `Route "${p}" escapes baseUrl origin`,
        path: ["routes", i],
      });
    }
  }
  const known = [...new Set([...Object.keys(config.modes ?? {}), "light", "dark"])];
  for (const [i, entry] of (config.routes ?? []).entries()) {
    if (typeof entry === "string") continue;
    // `mode` can also be a new name, such as cart beside dark, which keeps two entries of one path apart.
    const wrong = Array.isArray(entry.modes)
      ? entry.modes.find((name) => !known.includes(name))
      : entry.mode !== undefined && entry.modes === undefined && !known.includes(entry.mode) && known.some((name) => isMisspelled(entry.mode!, name)) ? entry.mode : undefined;
    if (wrong === undefined) continue;
    const meant = closestName(wrong, known);
    ctx.addIssue({
      code: "custom",
      message: `${entry.path} asks for the mode "${wrong}", which is not under modes in the config.${meant ? ` Did you mean "${meant}"?` : ` It has ${known.join(", ")}.`}`,
      path: ["routes", i, Array.isArray(entry.modes) ? "modes" : "mode"],
    });
  }
  const message = duplicateBaselineKeyMessage(config);
  if (!message) return;
  ctx.addIssue({ code: "custom", message, path: ["routes"] });
});

/** Inferred Zod output type — should match `FrontguardConfig`. */
export type ConfigSchemaOutput = z.output<typeof configSchema>;

/**
 * User-facing config type — every field with a schema default is optional.
 *
 * This is the input shape `defineConfig` accepts: only `baseUrl` is required,
 * and any field the user omits is filled in by the Zod schema at load time.
 * Use it as the static type for `frontguard.config.ts`.
 */
export type UserFrontguardConfig = z.input<typeof configSchema>;

/**
 * Identity helper that gives `frontguard.config.ts` files static typing and
 * IDE autocomplete without forcing the user to import the (more strict)
 * `FrontguardConfig` interface.
 *
 * @example
 * ```ts
 * import { defineConfig } from '@frontguard/cli';
 *
 * export default defineConfig({
 *   baseUrl: 'http://localhost:3000',
 *   routes: ['/'],
 * });
 * ```
 */
export function defineConfig(
  config: UserFrontguardConfig,
): UserFrontguardConfig {
  return config;
}

/**
 * Merges a base configuration with an override configuration, deep-merging
 * nested `ai` and `judge` blocks.
 */
export function mergeConfigs(
  base: FrontguardConfig,
  override: Partial<FrontguardConfig>,
): FrontguardConfig {
  return {
    ...base,
    ...override,
    ai: override.ai ? { ...base.ai, ...override.ai } : base.ai,
    judge: override.judge ? { ...base.judge, ...override.judge } : base.judge,
  };
}

// ---------------------------------------------------------------------------
// Config File Search
// ---------------------------------------------------------------------------

/** Config file names to search for, in priority order. */
export const CONFIG_FILES = [
  "frontguard.config.ts",
  "frontguard.config.js",
  "frontguard.config.mjs",
  "frontguard.config.cjs",
  "frontguard.config.mts",
  "frontguard.config.cts",
  "frontguard.config.json",
] as const;

// ---------------------------------------------------------------------------
// Secret Detection
// ---------------------------------------------------------------------------

/**
 * Recursively scans all string values in a configuration object for
 * patterns that look like hardcoded API keys or tokens, guarding against
 * circular object graphs.
 *
 * Issues `console.warn` for every match found so the user can migrate
 * to environment variables. A command that loads the config twice says it once.
 */
export function detectSecrets(
  obj: unknown,
  path = "config",
  seen = new WeakSet<object>(),
): void {
  if (typeof obj === "string") {
    if ((containsSecret(obj) || loginOf(obj)) && isFirstTime(`secret at ${path}`)) {
      console.warn(
        `⚠  Possible API key detected at \`${path}\`. ` +
          "Use environment variables instead of hardcoding secrets in config files.",
      );
    }
    return;
  }

  if (obj === null || typeof obj !== "object") return;
  if (seen.has(obj)) return;
  seen.add(obj);

  if (Array.isArray(obj)) {
    obj.forEach((item, i) => detectSecrets(item, `${path}[${i}]`, seen));
    return;
  }

  for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
    detectSecrets(value, `${path}.${key}`, seen);
  }
}

// ---------------------------------------------------------------------------
// File Loaders
// ---------------------------------------------------------------------------

/**
 * Unwraps nested ESM default exports (tsx may double-wrap `export default`).
 */
function resolveModuleExport(mod: unknown): unknown {
  let current = mod;
  while (
    current !== null &&
    typeof current === "object" &&
    "default" in current &&
    (current as { default?: unknown }).default !== undefined
  ) {
    const next = (current as { default: unknown }).default;
    if (next === current) break;
    current = next;
  }
  return current;
}

/**
 * Dynamically imports a JS/TS/MJS config file and returns its default
 * export (or the module itself if there is no default).
 */
async function loadConfigFile(filePath: string): Promise<unknown> {
  const resolved = resolve(filePath);
  if (/\.[mc]?ts$/.test(resolved)) {
    const mod = await tsImport(resolved, import.meta.url);
    return resolveModuleExport(mod);
  }
  const fileUrl = pathToFileURL(resolved).href;
  const mod = await import(fileUrl);
  return resolveModuleExport(mod);
}

/** Reads a config in JSON. `name` is what an error calls the file. */
function readJsonConfig(raw: string, name: string): unknown {
  try {
    return parseJson(raw);
  } catch (err) {
    throw new SetupError(`${name} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * Attempts to read config from the `"frontguard"` key in a
 * `package.json` file.
 *
 * @returns The parsed config object, or `null` if no key exists.
 */
async function loadFromPackageJson(dir: string): Promise<unknown | null> {
  const pkgPath = join(dir, "package.json");
  if (!existsSync(pkgPath)) return null;

  const raw = await readFile(pkgPath, "utf-8");
  // A broken file without our key is not for us to report.
  if (!raw.includes('"frontguard"')) return null;
  return (readJsonConfig(raw, "package.json") as Record<string, unknown> | null)?.frontguard ?? null;
}

/**
 * A value that can have several forms only says "Invalid input". The form it comes closest to says what is wrong inside it:
 * the only one with a problem deeper than the value itself.
 */
function closestProblems(issue: z.core.$ZodIssue): Pick<z.core.$ZodIssue, 'path' | 'message'>[] {
  if (issue.code !== 'invalid_union') return [issue];
  const inside = issue.errors.filter((problems) => problems.length > 0 && problems.every(({ path }) => path.length > 0));
  if (inside.length !== 1) return [issue];
  return inside[0]!.flatMap((problem) => closestProblems({ ...problem, path: [...issue.path, ...problem.path] }));
}

/** One line per setting, with the first thing wrong with it. */
export function configError(error: z.ZodError): SetupError {
  const problems = new Map<string, string>();
  for (const { path, message } of error.issues.flatMap(closestProblems)) {
    const setting = path.length > 0 ? path.join(".") : "(root)";
    // Schema messages name the setting too, for people who call the schema themselves.
    if (!problems.has(setting)) problems.set(setting, message.replace(/^Config error at `[^`]+`: /, ""));
  }
  // What is wrong inside a setting says more than that the setting is wrong.
  const settings = [...problems.keys()];
  const lines = [...problems].filter(([setting]) => !settings.some((other) => other.startsWith(`${setting}.`))).map(([setting, message]) => `  ${setting}: ${message}`);
  return new SetupError(`Invalid Frontguard config:\n${lines.join("\n")}`);
}

// ---------------------------------------------------------------------------
// loadConfig
// ---------------------------------------------------------------------------

/**
 * Loads and validates the Frontguard configuration.
 *
 * **Search order** (first match wins):
 * 1. Explicit `configPath` argument (e.g. from `--config` CLI flag).
 * 2. `frontguard.config.ts`
 * 3. `frontguard.config.js`
 * 4. `frontguard.config.mjs`, `.cjs`, `.mts` and `.cts`
 * 5. `frontguard.config.json`
 * 6. `package.json` → `"frontguard"` key.
 *
 * @param configPath - Optional explicit path to a config file.
 * @returns Validated `FrontguardConfig` with all defaults applied.
 * @throws {Error} If no config is found or validation fails.
 */
export async function loadConfig(
  configPath?: string,
): Promise<FrontguardConfig> {
  let rawConfig: unknown = null;
  const cwd = process.cwd();
  let configFile = resolve(cwd, configPath ?? "package.json");

  // 1. Explicit path ---------------------------------------------------
  if (configPath) {
    const fullPath = resolve(cwd, configPath);
    if (!existsSync(fullPath)) {
      throw new SetupError(`Config file not found: ${configPath}`);
    }

    if (fullPath.endsWith(".json")) {
      rawConfig = readJsonConfig(await readFile(fullPath, "utf-8"), configPath);
    } else {
      rawConfig = await loadConfigFile(fullPath);
    }
  }

  // 2. Auto-discover config files -------------------------------------
  if (rawConfig === null) {
    for (const filename of CONFIG_FILES) {
      const fullPath = join(cwd, filename);
      if (existsSync(fullPath)) {
        if (filename.endsWith(".json")) {
          rawConfig = readJsonConfig(await readFile(fullPath, "utf-8"), filename);
        } else {
          rawConfig = await loadConfigFile(fullPath);
        }
        configFile = fullPath;
        break;
      }
    }
  }

  // 3. package.json "frontguard" key ----------------------------------
  if (rawConfig === null) {
    rawConfig = await loadFromPackageJson(cwd);
  }

  // 4. No config found ------------------------------------------------
  if (rawConfig === null) {
    throw new SetupError(
      "No Frontguard config found. Create one with:\nnpx -p @frontguard/cli frontguard init",
    );
  }

  // From here on, errors and warnings can show these addresses.
  knowLogins(rawConfig);
  // Warn about hardcoded secrets before validation
  detectSecrets(rawConfig);

  // Validate with Zod
  const result = configSchema.safeParse(rawConfig);

  if (!result.success) throw configError(result.error);
  warnAboutUnknownKeys(rawConfig);

  const config = result.data as FrontguardConfig;
  if (configPath) config.configDir = dirname(configFile);
  config.configFile = configFile;
  config.baseUrl = reachableUrl(config.baseUrl);
  for (const runner of [config.storybook, config.ladle, config.histoire]) {
    if (runner?.url) runner.url = reachableUrl(runner.url);
  }
  return config;
}

/** Loads the config. Without a file, `url` is enough. It never hides a config that exists and is not valid. */
export async function loadConfigOr(configPath: string | undefined, url: string | undefined): Promise<FrontguardConfig> {
  try {
    return await loadConfig(configPath);
  } catch (err) {
    const isMissing = !configPath && err instanceof Error && err.message.startsWith("No Frontguard config found.");
    if (!url || !isMissing) throw err;
  }
  return {
    version: 1,
    baseUrl: url,
    viewports: [375, 768, 1440],
    browsers: ["chromium"],
    threshold: 0.1,
    ignore: [],
    smartRender: true,
    workers: defaultWorkers(),
    pageTimeout: 30_000,
    maxHeight: 5_000,
    outputDir: "./frontguard-report",
    noConfigFile: true,
  };
}

/** Loads the config of a project in another folder. */
export async function loadConfigFrom(cwd: string): Promise<FrontguardConfig> {
  const originalCwd = process.cwd();
  const needsChdir = cwd !== originalCwd;
  if (needsChdir) process.chdir(cwd);
  try {
    return await loadConfig();
  } finally {
    if (needsChdir) process.chdir(originalCwd);
  }
}

/** Settings that the GitHub App reads from the same file. */
const APP_SETTINGS = ["projectId", "previewMatch"];

/** The schema that a value has inside of an optional one, a default, a list of choices and so on. */
function schemaFor(schema: z.ZodType, value: unknown): z.ZodType {
  const def = (schema as unknown as { def: { innerType?: z.ZodType; in?: z.ZodType; options?: z.ZodType[] } }).def;
  const inner = def.innerType ?? def.in ?? def.options?.find((option) => option.safeParse(value).success);
  return inner ? schemaFor(inner, value) : schema;
}

/** A misspelled setting has no effect, so say that it is there, at every depth. */
function warnAboutUnknownKeys(raw: unknown, schema: z.ZodType = configSchema, of = ""): void {
  if (typeof raw !== "object" || raw === null) return;
  const { def } = schemaFor(schema, raw) as unknown as { def: { shape?: Record<string, z.ZodType>; element?: z.ZodType; valueType?: z.ZodType } };
  const nested = def.element ?? def.valueType;
  if (nested) {
    for (const [key, value] of Object.entries(raw)) {
      const path = (value as { path?: unknown } | null)?.path;
      warnAboutUnknownKeys(value, nested, of === "routes" && typeof path === "string" ? path : def.valueType ? `${of}.${key}` : of);
    }
  }
  if (!def.shape) return;
  const known = Object.keys(def.shape);
  for (const [key, value] of Object.entries(raw)) {
    if (known.includes(key)) {
      warnAboutUnknownKeys(value, def.shape[key]!, of ? `${of}.${key}` : key);
      continue;
    }
    // `$schema` helps an editor. Names with an underscore are private notes.
    if ((!of && APP_SETTINGS.includes(key)) || /^[$_]/.test(key)) continue;
    const meant = closestName(key, known);
    const text = `Unknown setting "${key}"${of && ` of ${of}`} in the Frontguard config is ignored.${meant ? ` Did you mean "${meant}"?` : ""}`;
    if (isFirstTime(text)) logger.warn(text);
  }
}

// ---------------------------------------------------------------------------
// Framework Detection
// ---------------------------------------------------------------------------

export { detectFramework } from "./framework.js";

// ---------------------------------------------------------------------------
// Default Config Generator
// ---------------------------------------------------------------------------

/**
 * Options accepted by {@link generateDefaultConfig}.
 */
export interface GenerateConfigOptions {
  /** Base URL to pre-fill (e.g. `'http://localhost:3000'`). */
  baseUrl?: string;
  /** Detected or user-supplied framework name. */
  framework?: string | null;
  /** File format to generate. */
  format?: "ts" | "js" | "json";
  /** True when Node reads a `.js` file of this project as an ES module. */
  esModule?: boolean;
}

/**
 * Generates a starter configuration file string for `frontguard init`.
 *
 * The output is a ready-to-write string in the requested format
 * (TypeScript by default).  Framework-specific comments and route
 * suggestions are included when a framework is detected.
 *
 * @param options - Generation options.
 * @returns The config file contents as a string.
 */
export function generateDefaultConfig(
  options: GenerateConfigOptions = {},
): string {
  const { framework = null, format = "ts" } = options;

  // Resolve framework metadata (port, typical routes, note).
  const info = getFrameworkInfo(framework);

  // baseUrl: prefer explicit option, else framework default port.
  const baseUrl = options.baseUrl ?? `http://localhost:${info.defaultPort}`;

  // Build framework-specific hints.
  const frameworkComment = framework ? `// Detected: ${info.note}\n` : "";
  const routesArrayLiteral = `[${info.typicalRoutes.map((r) => `'${r}'`).join(", ")}]`;
  // A guess such as /about may not exist, and then the first save would stop there.
  const routeHint = info.fileSystemRouting
    ? `// routes: ['/', '/about'],  // Without this, ${info.followsLinks ? 'Frontguard follows the links of your start page' : 'your route files say which pages there are'}`
    : `routes: ${routesArrayLiteral},`;

  // JSON format
  if (format === "json") {
    const config = {
      version: 1,
      baseUrl,
      ...(info.fileSystemRouting ? {} : { routes: info.typicalRoutes }),
      viewports: [375, 768, 1440],
      browsers: ["chromium"],
      threshold: 0.1,
      ignore: [],
      smartRender: true,
      pageTimeout: 30000,
      maxHeight: 5000,
      outputDir: "./frontguard-report",
    };
    return JSON.stringify(config, null, 2) + "\n";
  }

  // JS / TS format — keep the scaffold self-contained so the CLI can load it
  // without importing @frontguard/cli (that would cycle back into this module).
  const exportKeyword = format === "ts" || options.esModule ? "export default" : "module.exports =";

  return `${frameworkComment}${exportKeyword} {
  version: 1,
  baseUrl: '${baseUrl}',
  ${routeHint}
  viewports: [375, 768, 1440],
  browsers: ['chromium'],
  threshold: 0.1, // Changed-pixel ratio: 0.1 = 10%
  ignore: [],
  smartRender: true,
  pageTimeout: 30000,
  maxHeight: 5000,
  outputDir: './frontguard-report',
};
`;
}
