/**
 * `get_suggested_fix` — return the AI-generated patch for a single diff,
 * keyed by the synthetic `diffId` returned by `list_regressions`.
 *
 * @module tools/get-suggested-fix
 */

import { z } from 'zod';
import type { CloudClient, CloudSuggestedFix } from '../client/cloud.js';
import { diffIdFor, parseDiffId } from '../client/cloud.js';
import {
  capSingleLine,
  MAX_DIFF_ID_LENGTH,
  MAX_LABEL_LENGTH,
  MAX_ROUTE_LENGTH,
  sanitizeSuggestedFix,
} from './_sanitize.js';

export const getSuggestedFixInputSchema = {
  diff_id: z
    .string()
    .min(3)
    .max(MAX_DIFF_ID_LENGTH)
    .describe(
      'A diff id from `list_regressions` — encodes the run id, route, and viewport (e.g. `run_abc:/pricing:1280`).',
    ),
} as const;

export type GetSuggestedFixInput = { diff_id: string };

/** Fixes exist only when the run had an `ai` provider and fix generation on. */
export const NO_FIX_REASON =
  'No AI fix available for this diff. Fixes need an `ai` provider and `generateFixes: true` (or `--generate-fixes`) on the run that produced the report; re-run with both to generate suggestions.';

export interface SuggestedFixResult {
  diffId: string;
  runId: string;
  route: string;
  viewport: number;
  /** Browser the matched diff was captured in, when the run records it (mcp-9). */
  browser?: string;
  fix: CloudSuggestedFix | null;
  /** Set when the diff exists but no AI-generated fix is available. */
  reason?: string;
}

const cloudSuggestedFixOutputSchema = z.object({
  fixType: z.enum(['css', 'html', 'config']),
  category: z.string(),
  patch: z.string(),
  confidence: z.number(),
  explanation: z.string(),
  target: z.string().optional(),
  verified: z.boolean().optional(),
});

export const getSuggestedFixOutputSchema = z.object({
  diffId: z.string(),
  runId: z.string(),
  route: z.string(),
  viewport: z.number(),
  browser: z.string().optional(),
  fix: cloudSuggestedFixOutputSchema.nullable(),
  reason: z.string().optional(),
});

export async function getSuggestedFix(
  client: CloudClient,
  input: GetSuggestedFixInput,
): Promise<SuggestedFixResult> {
  const parsed = parseDiffId(input.diff_id);
  if (!parsed) {
    return {
      diffId: input.diff_id,
      runId: '',
      route: '',
      viewport: 0,
      fix: null,
      reason: 'Invalid diff_id format — expected `<runId>:<route>:<viewport>`.',
    };
  }

  const { runId, route, viewport, browser } = parsed;
  const run = await client.getRun(runId);
  // When the diff_id carries a browser (multi-browser runs), match it exactly
  // so two browsers regressing the same route+viewport don't resolve to the
  // wrong fix. Legacy 3-segment ids have no browser, so they fall back to the
  // route+viewport match (first result) and keep working (mcp-9).
  const match = (run.results ?? []).find(
    (r) =>
      r.route === route &&
      r.viewport === viewport &&
      (browser === undefined || r.browser === browser),
  );

  if (!match) {
    return {
      diffId: input.diff_id,
      runId,
      route,
      viewport,
      fix: null,
      reason: `Diff not found in run ${runId} — route=${route} viewport=${viewport}.`,
    };
  }

  if (!match.suggestedFix) {
    return {
      diffId: capSingleLine(diffIdFor(runId, match), MAX_DIFF_ID_LENGTH),
      runId: capSingleLine(runId, MAX_LABEL_LENGTH),
      route: capSingleLine(route, MAX_ROUTE_LENGTH),
      viewport,
      ...(match.browser ? { browser: capSingleLine(match.browser, MAX_LABEL_LENGTH) } : {}),
      fix: null,
      reason: NO_FIX_REASON,
    };
  }

  return {
    diffId: capSingleLine(diffIdFor(runId, match), MAX_DIFF_ID_LENGTH),
    runId: capSingleLine(runId, MAX_LABEL_LENGTH),
    route: capSingleLine(route, MAX_ROUTE_LENGTH),
    viewport,
    ...(match.browser ? { browser: capSingleLine(match.browser, MAX_LABEL_LENGTH) } : {}),
    fix: sanitizeSuggestedFix(match.suggestedFix),
  };
}
