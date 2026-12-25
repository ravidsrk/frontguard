/**
 * Request and fan-out caps for POST /v1/run (COST-1).
 *
 * @module limits
 */

/** Maximum routes per run submission. */
export const MAX_ROUTES = 50;

/** Maximum viewports per run submission. */
export const MAX_VIEWPORTS = 6;

/** Maximum browsers per run submission. */
export const MAX_BROWSERS = 3;

/** Maximum screenshots per run (routes × viewports × browsers). */
export const MAX_FAN_OUT = 100;

/** The cron trigger runs every 15 minutes, so checks cannot be more frequent. */
export const MIN_MONITOR_INTERVAL_MINUTES = 15;

/** Maximum email recipients configured per monitor (prevents Resend relay abuse). */
export const MAX_ALERT_EMAILS = 10;

/** Maximum size in bytes of a single dashboard run attachment (10 MB). */
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

/**
 * These lists are read whole, so they need an end. The numbers are far above normal
 * use. Keys, team members and invitations are limited by their own rules.
 */
export const MAX_PROJECTS_PER_TEAM = 500;
export const MAX_MONITORS_PER_USER = 500;
export const MAX_MASKS_PER_USER = 500;

/** Maximum attachments stored on a single run. */
export const MAX_ATTACHMENTS_PER_RUN = 50;

/** Longer than a queue consumer may run (15 minutes), so a run this old was cut off. */
export const MAX_RUNNING_MINUTES = 20;

/** So long after an erasure no Worker that began before it can still store an image. */
export const SWEEP_AFTER_MINUTES = MAX_RUNNING_MINUTES + 10;

/** Default and maximum page size for list endpoints. */
export const DEFAULT_LIST_LIMIT = 50;
export const MAX_LIST_LIMIT = 200;

/** Clamps a user-supplied `limit` query parameter to `[1, max]`. */
export function clampLimit(
  raw: string | number | undefined | null,
  defaultLimit = DEFAULT_LIST_LIMIT,
  max = MAX_LIST_LIMIT,
): number {
  if (raw === undefined || raw === null || raw === '') return defaultLimit;
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return defaultLimit;
  if (n < 1) return 1;
  return Math.min(Math.floor(n), max);
}

/** Reads a user-supplied `offset`. The database refuses numbers that it cannot count to. */
export function clampOffset(raw: string | number | undefined): number {
  const n = Number(raw ?? 0);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), Number.MAX_SAFE_INTEGER) : 0;
}

/** The fields of a JSON body. None when it is no object, for example `null`. */
export async function jsonFields(req: { json(): Promise<unknown> }): Promise<Record<string, unknown>> {
  const body = await req.json().catch(() => undefined);
  return body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
}

/** Planned screenshot count for a run config. */
export function plannedScreenshotCount(
  routes: unknown[],
  viewports: unknown[],
  browsers: unknown[],
): number {
  return routes.length * viewports.length * browsers.length;
}

/**
 * How much JSON or HTML goes into one value of the database. D1 refuses a value, and a row, of
 * more than 2 MB, and what is next to it in the row needs room too.
 */
export const MAX_VALUE_BYTES = 1_000_000;

/** The size of a text as the database counts it. */
export const byteLength = (text: string): number => new TextEncoder().encode(text).length;

/** Pauses between looks for what the same request, sent twice at the same moment, is storing right now. */
export const WAIT_FOR_SAME_REQUEST_MS = [0, 250, 750];
