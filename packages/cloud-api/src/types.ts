export interface Run {
  id: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  url: string;
  routes: Array<{ path: string }>;
  viewports: number[];
  browsers: string[];
  /** Maximum changed-pixel ratio from 0 to 1. */
  threshold: number;
  /** Without a `model`, the CLI uses its default for the provider. */
  ai: { provider: string; model?: string } | null;
  /** How much of a page is checked, and how tall the window is. Without them, the CLI uses its defaults. */
  maxHeight?: number;
  viewportHeight?: number;
  createdAt: string;
  completedAt?: string;
  duration?: number;
  results: RunResult[] | null;
  reportUrl: string | null;
  reportHtml?: string;
  baselinesApproved?: boolean;
  projectId?: string;
  error?: string;
  /** Set when there was a baseline for a page of this run, also if it could not be read. Without one it is a first run. */
  hasBaseline?: boolean;
  /** Pages that the CLI did not check, by their names, and why. */
  notChecked?: string[];
  notCheckedReasons?: Record<string, string>;
  /** CI linkage forwarded by the GitHub/Vercel integrations (Tasks 7.1/7.2). */
  github?: {
    owner: string;
    repo: string;
    prNumber?: number;
    commitSha?: string;
    /** Of GitHub. It stays when the repository is renamed. */
    repositoryId?: number;
  };
  checkRunId?: number;
  installationId?: number;
}

/** An address and its pages with the secrets that their names leave out, such as `?token=`. Never show or log it. */
export interface Opens {
  url: string;
  /** One for each route, in the same order. */
  paths: string[];
}

/**
 * What a run reserved and who waits for it. Stored with the run so that another
 * Worker invocation can do the work or refund it. Never returned by the API.
 */
export interface RunJob {
  /** Set when the run counts against a paid team's pool instead of the user's quota. */
  teamId?: string;
  /** Month (`YYYY-MM`) the quota was taken from. */
  month: string;
  screenshots: number;
  aiCalls: number;
  allowAi: boolean;
  opens?: Opens;
  checkRunId?: number;
  installationId?: number;
}

/** Where a run came from, stored beside it. Never returned by the API. */
export interface RunOrigin {
  /** The monitor that made it. Such runs are deleted with their monitor. */
  monitorId?: string;
  /** Chosen by the client. Its user has at most one run with it. */
  idempotencyKey?: string;
}

/** A stored run with its owner and job. */
export interface StoredRun {
  run: Run;
  userId: string;
  /** Missing on runs created before jobs were stored. */
  job?: RunJob;
  /** Its GitHub check still waits for the result. */
  isCheckDue?: true;
}

/**
 * An AI-generated fix for a single visual regression.
 *
 * Mirrors the shape the CLI's JSON reporter emits
 * (`packages/cli/src/report/json.ts`) so it survives the
 * sandbox → processor → D1 → MCP round-trip unchanged. The MCP
 * `get_suggested_fix` tool returns this object verbatim.
 */
export interface SuggestedFix {
  /** Whether the fix is CSS, HTML, or config. */
  fixType: string;
  /** Fine-grained category for pattern matching and reporting. */
  category: string;
  /** The minimal patch (e.g. a CSS snippet), not a full file. */
  patch: string;
  /** Confidence the fix resolves the regression (0–1). */
  confidence: number;
  /** Human-readable explanation of what the fix does and why. */
  explanation: string;
  /** Optional CSS selector or file hint the patch targets. */
  target?: string;
}

export interface RunResult {
  route: string;
  viewport: number;
  /** Browser engine this result was captured in (chromium/firefox/webkit). */
  browser?: string;
  status: string;
  /** Changed pixels in percentage points from 0 to 100. */
  diffPercentage: number;
  classification?: string;
  timestamp: string;
  /** The height of a page that goes on below its screenshot. */
  truncatedHeight?: number;
  /** How many pixels a part of the page that scrolls by itself has below what the screenshot shows. */
  hiddenBelow?: number;
  /** Why the page was not captured or not compared. */
  error?: string;
  /** AI-generated fix for this diff, when an `ai` provider produced one. */
  suggestedFix?: SuggestedFix;
}
