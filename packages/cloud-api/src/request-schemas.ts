/**
 * What `POST /v1/run` and an approval accept. `test/openapi-limits.test.ts` compares them with the contract.
 *
 * @module request-schemas
 */
import { z } from "zod";
import { MAX_BROWSERS, MAX_CHECKED_HEIGHT, MAX_ROUTES, MAX_VIEWPORTS, MAX_WINDOW_HEIGHT } from "./limits.js";
import { distinct } from "./page-selection.js";

/**
 * What is wrong with a request, by field. A name that the API does not know counts as a field too, because
 * a mistyped one would otherwise change nothing and say nothing.
 */
export function fieldErrorsOf(error: z.ZodError): Record<string, string[] | undefined> {
  const unknown = error.issues.flatMap((issue) => (issue.code === "unrecognized_keys" && issue.path.length === 0 ? issue.keys : []));
  return { ...z.flattenError(error).fieldErrors, ...Object.fromEntries(unknown.map((name) => [name, ["There is no such field"]])) };
}

/** Unknown fields are ignored here: an older or newer integration may send more, and refusing that would block every check. */
export const runRequestSchema = z.object({
  url: z.url("url must be a valid URL"),
  routes: z
    .array(
      z.object({
        path: z.string().min(1),
        name: z.string().optional(),
      }),
    )
    .min(1)
    .max(MAX_ROUTES)
    .transform((routes) =>
      routes.filter(({ path }, i) => routes.findIndex((route) => route.path === path) === i),
    )
    .optional(),
  viewports: z
    .array(z.number().int().min(320).max(3840))
    .min(1)
    .max(MAX_VIEWPORTS)
    .transform(distinct)
    .optional(),
  browsers: z
    .array(z.enum(["chromium", "firefox", "webkit"]))
    .min(1)
    .max(MAX_BROWSERS)
    .transform(distinct)
    .optional(),
  threshold: z.number().min(0).max(1).optional(),
  maxHeight: z.number().int().min(1).max(MAX_CHECKED_HEIGHT).optional(),
  viewportHeight: z.number().int().min(1).max(MAX_WINDOW_HEIGHT).optional(),
  ai: z
    .object({
      // Another name would use up AI quota without a key to call it with.
      provider: z
        .string()
        .transform((name) => name.toLowerCase())
        .pipe(z.enum(["openai", "anthropic"])),
      model: z.string().trim().min(1).optional(),
    })
    .nullable()
    .optional(),
  projectId: z.string().optional(),
  // CI linkage (Tasks 7.1/7.2): forwarded by the integrations. It names the site
  // of a run, and the Check Run that the GitHub App completes afterwards.
  github: z
    .object({
      owner: z.string(),
      repo: z.string(),
      prNumber: z.number().int().optional(),
      commitSha: z.string().optional(),
      repositoryId: z.number().int().min(1).optional(),
    })
    .optional(),
  checkRunId: z.number().int().optional(),
  installationId: z.number().int().optional(),
});

export const approveBaselineOptionsSchema = z.strictObject({
  actorKind: z.enum(["human", "agent", "model"]).optional(),
  confirmHumanReview: z.boolean().optional(),
  judgeMode: z.boolean().optional(),
  axeBlocked: z.boolean().optional(),
  axeViolationSummary: z.string().max(500).optional(),
  saveNotCompared: z.boolean().optional(),
});
