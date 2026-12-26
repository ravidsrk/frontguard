# @frontguard/cli

<a href="https://frontguard.dev"><img src="https://raw.githubusercontent.com/ravidsrk/frontguard/main/apps/web/public/og-image.png" alt="Catch the regression, not the noise. A checkout page split down the middle: the Pay button is blue in the approved half and white on white in the half that changed." width="840"></a>

Frontguard takes screenshots of your app and compares them with the ones you approved. When a page looks different, the check fails and a report shows you what changed. It runs on your machine and in CI, without an account.

[Website](https://frontguard.dev) · [Docs](https://frontguard.dev/docs) · [Quick start](https://frontguard.dev/docs/quick-start) · [Try a sample report](https://frontguard.dev/sample-report/)

[![CI](https://github.com/ravidsrk/frontguard/actions/workflows/ci.yml/badge.svg)](https://github.com/ravidsrk/frontguard/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@frontguard/cli)](https://www.npmjs.com/package/@frontguard/cli)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

## Install

The npm package is **`@frontguard/cli`**; the command it installs is **`frontguard`**. This page describes version 0.3.0, and the [changelog](https://github.com/ravidsrk/frontguard/blob/main/CHANGELOG.md) says what is new.

```bash
npm install -D @frontguard/cli
```

Or run it without installing. `npx` needs the package name (`-p @frontguard/cli`), because the command has another name:

```bash
npx -p @frontguard/cli frontguard run --url http://localhost:3000
```

## Quick Start

**Prerequisites:** Node.js 22+, a git repository, and an `origin` remote if CI should compare against published baselines.

```bash
# Once per machine: the Chromium build that this package needs.
# --with-deps adds Linux system packages. On macOS, ignore its warning.
npx -p @frontguard/cli playwright install --with-deps chromium

# Write frontguard.config.ts, then check that everything is in place.
npx -p @frontguard/cli frontguard init --yes
npx -p @frontguard/cli frontguard doctor

# Commit what init wrote.
git add frontguard.config.ts .gitignore && git commit -m "Add Frontguard"
```

Check the `routes` in `frontguard.config.ts` before you go on. Without a framework it knows, `init` writes only `/`, so add the pages that matter. A page that answers with an error is never saved as a baseline. If you listed it, `update-baselines` stops and names it.

`--ci` is optional. `frontguard init --ci` also writes a GitHub workflow that checks every pull request, now or later. It needs a `package.json` with a start script, and one lockfile. With more than one, set `packageManager` in `package.json`. For an app in a folder of the repository, run it in that folder. Each app gets a workflow of its own.

Start your app and leave it running until the `baseUrl` in `frontguard.config.ts` responds. A static folder works too (`npx serve`):

```bash
npm run dev
```

In a second terminal, look over the running app in your browser and save its screenshots with `update-baselines`. Then change something and compare with `run`. On your machine this needs no `origin` remote:

```bash
npx -p @frontguard/cli frontguard update-baselines --confirm-baselines
npx -p @frontguard/cli frontguard run
```

CI compares with the branch you publish:

```bash
git push origin frontguard-baselines
```

On a Mac or Windows, [make the baselines in CI](https://frontguard.dev/docs/ci-cd/index#approve-a-change) instead. It usually runs Linux, where text looks a little different, so your own could fail there although nothing changed.

`run` exits `0` when pages match, `1` on a regression or a new page without a baseline, and `2` on a tool error. `update-baselines` and `run --update-baselines` exit `2` and write nothing unless a person passes `--confirm-baselines`. Judge mode cannot supply that flag, and an agent setting `confirm_reviewed: true` on itself is not a human review.

Once `@frontguard/cli` is a dependency of your project, your npm scripts can call `frontguard run` without the `npx -p @frontguard/cli` prefix.

## What a failing run looks like

This is a real run on a small sample shop, where a CSS change made the Pay button white on white:

```text
  Route                          390px    1280px
  ────────────────────────────────────────────────
  /                                ✓        ✓
  /checkout                        ✘        ✘
  /delivery                        ✓        ✓
  /gift-cards                      ★        ★

  ✘ REGRESSIONS (2)

    /checkout @ 390px
    3.86% of pixels changed (limit 10%)
    Within the limit, but packed into one spot: 256 of 256 pixels in a 16×16 square (limit 64)
    button.pay 314×55px at (38, 851)
    Similarity: SSIM 96.8% · Chroma SSIM 3.0% · CW-SSIM 0.0%

    /checkout @ 1280px
    1.51% of pixels changed (limit 10%)
    Within the limit, but packed into one spot: 256 of 256 pixels in a 16×16 square (limit 64)
    button.pay 316×56px at (804, 399)
    Similarity: SSIM 98.8% · Chroma SSIM 3.0% · CW-SSIM 0.0%

  ★ NEW PAGES (2) — no baseline to compare with yet

    /gift-cards @ 390px, 1280px

  2 regressions · 4 passed · 2 new
  Report: ./frontguard-report/report.html

  Next: open the report to compare each one.
  If a change is right, save it as the baseline:
    npx -p @frontguard/cli frontguard review --confirm-baselines
```

The report opens on the first change, with the approved screenshot and the new one next to each other. Say whether each change is right, and it gives you the command to run.

<a href="https://frontguard.dev/sample-report/"><img src="https://raw.githubusercontent.com/ravidsrk/frontguard/main/apps/web/src/assets/sample/report.webp" alt="The report for that run. It shows the checkout page before and after, with a red outline around the Pay button, and asks: Did you mean to change this?" width="840"></a>

## What counts as a change

A screenshot fails when more than 10% of its pixels changed (`threshold: 0.1`), for the whole app or with a limit of its own per page. It also fails when a smaller change is packed into one spot, like a button that lost its color: more than 64 of the 256 pixels in any 16×16 square. Scattered speckle below that passes.

A pixel counts as changed when its color moved by more than `0.1` on a scale where 1 is black against white. Playwright's own default is `0.2`. In a large even area a much smaller step counts too, from 4 of the 255 levels of a color, such as white to `#fafafa`. Soft shadows, thin lines and icons with a slightly different color are listed as changed, and do not fail the run. A page over the limit is also only listed when the shapes are the same and no color changed clearly, such as a soft gradient that moved by a few levels.

## Commands Reference

| Command                              | Description                                                                             |
| ------------------------------------ | --------------------------------------------------------------------------------------- |
| `frontguard run`                     | Run visual regression tests (default command)                                           |
| `frontguard init [--ci] [--yes]`     | Generate a starter config; `--ci` also writes a GitHub Actions workflow                 |
| `frontguard doctor`                  | Diagnose environment readiness (Node, Playwright, browsers, config, git)                |
| `frontguard guide [topic] [--json]`  | Print offline reference guides (`setup`, `diffing`, `mcp`, `playwright`, `ci`)          |
| `frontguard update-baselines --confirm-baselines` | Accept current screenshots as new baselines. Refuses, exit 2, without the flag. |
| `frontguard update-baselines --undo --confirm-baselines` | Take back the last save. It adds a commit; run it again to go one save further back. |
| `frontguard review --confirm-baselines` | Accept failing, new, and missing shots one at a time (`--from` imports a CI report, on the same system and browser as CI) |
| `frontguard prune-baselines`         | List baselines your config no longer uses, or whose pages are gone; add `--apply` to remove them, and `--confirm-gone` when most pages are gone on purpose and the config has no `routes` |
| `frontguard ignores`                 | Audit configured ignore rules and flag stale entries past `--older-than <days>`          |
| `frontguard monitor`                 | Monitor live production URLs for visual regressions                                     |
| `frontguard accept-fix <id>`         | Mark a suggested fix as accepted (improves future suggestions)                          |
| `frontguard reject-fix <id>`         | Mark a suggested fix as rejected (negative training signal)                             |
| `frontguard export-patterns`         | Export the local fix-pattern database as JSON                                           |
| `frontguard plugin install <name>`   | Install a Frontguard plugin from npm                                                    |
| `frontguard plugin uninstall <name>` | Uninstall a Frontguard plugin                                                           |
| `frontguard plugin list`             | List installed plugins                                                                  |

### Key `frontguard run` Flags

- `--url <url>` — Override `baseUrl` from `frontguard.config.ts`, or the address of your stories when the config compares those
- `--threshold <ratio>` — Changed-pixel ratio threshold (`0–1` scale; `0.01` = 1%)
- `--wait-for-stability` — Wait for consecutive animation frames to converge before capturing
- `--redact-sensitive` — Redact password, payment, and `[data-frontguard-redact]` inputs and scrub DOM snapshots before capture
- `--color-scheme <scheme>` — Emulate `light` or `dark` `prefers-color-scheme`. Compares against the same baseline file as the default scheme unless named capture modes (`modes` in `frontguard.config.ts`) are configured, and warns when the stored scheme differs. The warning does not change the exit code.
- `--freeze-time [timestamp]` — Freeze `Date.now()` / `new Date()` (epoch ms or an ISO 8601 date; January 1, 2024 without a value)
- `--seed-random [seed]` — Seed `Math.random()` with a deterministic PRNG (a number; 42 without a value)
- `--block-urls <patterns...>` — Abort matching third-party / analytics / ad request URLs during render
- `--output <console|json>` — Emit console summary or structured JSON to stdout. The JSON says why a run failed when no page did: `perfBudgetFailed`, `accessibilityFailure`, and `fingerprintCheck` with `strictFailure: true`. `accessibilityIncomplete` lists pages that the accessibility check could not finish. They do not fail the run.
- `--docker` — Run in the renderer image. `localhost` in your config or `FRONTGUARD_URL` still means your own computer.
- `--only-changed` — Skip pages that your changed files do not seem to reach. Faster, but it can miss a change.
- `--all-routes` — Check every page, also when the config has `onlyChanged`.
- `--update-baselines` — Accept current screenshots as new baselines. Requires `--confirm-baselines`.
- `--confirm-baselines` — Human confirmation for a baseline write. `--mode judge` and an advisory caption cannot set it.

A value that a flag does not know, such as `--output xml`, exits `2`. A setting that the config does not know is ignored with a warning that names the likely one.

### Which pages a run checks

A run checks every page. With `onlyChanged: true` or `--only-changed` it skips pages that your changes do not seem to reach: everything since the branch point with the pull request's target (or the default branch), and everything not committed yet. It does this for Next.js, Nuxt, SvelteKit, Astro, Remix and React Router with `flatRoutes()`. On the default branch, with Tailwind or a similar tool, with localized routes, or after a change to a file it does not know, it still checks every page. It can miss a change, so the report names the pages that were not checked. `FRONTGUARD_DIFF_BASE` sets another commit to compare with.

## Recipes

### 1. Stop flaky screenshots, and click before one is taken

```typescript
// frontguard.config.ts
export default {
  version: 1,
  baseUrl: "http://localhost:3000",

  // Explicit routes with per-route UI interactions & custom thresholds
  routes: [
    "/",
    {
      path: "/pricing",
      threshold: 0.005,
      actions: [
        { type: "waitForSelector", selector: "[data-ready]" },
        { type: "click", selector: "[data-billing='annual']" },
      ],
    },
  ],

  viewports: [375, 768, 1440],
  browsers: ["chromium"],
  colorScheme: "dark",
  waitForStability: true,
  redactSensitive: true,
  freezeTime: "2026-01-01T00:00:00Z", // boolean | number | ISO date string
  seedRandom: 42,                     // boolean | number
  blockUrls: ["*google-analytics.com*", "*intercom.io*"],
  threshold: 0.01, // changed-pixel ratio: 0.01 = 1%

  // AI analysis (optional, BYOK: 'openai' | 'anthropic' | 'gemini', plus optional custom baseUrl)
  ai: {
    provider: "openai", // default model "gpt-6-luna"; set model to use another
    // baseUrl: "https://openrouter.ai/api/v1", // OpenRouter, Ollama, or vLLM
    // maxCalls: 50, // cap model calls per run; skipped calls are reported in aiUsage
  },

  // Ignore dynamic content. `since` is the date the rule was added.
  ignore: [{ selector: ".dynamic-timestamp", since: "2026-01-01" }],
};
```

`frontguard ignores --older-than <days>` lists rules whose `since` date is strictly older than that, and the shots they cover. Without the option it is 90 days. The command does not remove a rule. Add `since` as `YYYY-MM-DD` for a rule to be counted. Shot coverage comes from configured `routes` only. When `routes` is omitted, the command says coverage is unavailable and does not discover Storybook, crawl, or filesystem routes.

### 2. Check accessibility, speed and third-party scripts

Frontguard executes plugins across 9 ordered lifecycle hooks (`setup`, `beforeDiscover`, `afterDiscover`, `beforeRender`, `afterRender`, `afterCompare`, `afterRun`, `onError`, `teardown`). A config that imports plugins needs the CLI in your project: `npm install -D @frontguard/cli`.

```typescript
import {
  createAccessibilityPlugin,
  createPerfBudgetPlugin,
  createThirdPartyScriptPlugin,
} from "@frontguard/cli/plugins";

export default {
  version: 1,
  baseUrl: "http://localhost:3000",
  routes: ["/", "/pricing", "/checkout"],
  plugins: [
    createAccessibilityPlugin({ impact: "serious", failOnViolation: true }),
    createPerfBudgetPlugin({ budgets: { lcp: 2500, cls: 0.1 } }),
    createThirdPartyScriptPlugin(),
  ],
};
```

`failOnViolation: true` makes the run exit with 2 when a violation is at or above `impact`. It also refuses `frontguard update-baselines` and `frontguard review` then, including when the pixel status is not a regression, and when an audit does not complete. The audit uses the same page URL, storage state, color scheme, viewport height, wait, and route actions as the capture. A Ladle or Histoire preview hosted under a directory is audited at that preview, not at the site root. The report lists those violations beside the pixel result, says the baselines were not written, and does not call them accepted. It does not change the pixel status. A clean audit leaves a pixel regression as a regression.

Optional text snapshots use `createTextSnapshotPlugin({ aria: true, json: "#payload", markdown: "article" })`. Each enabled kind writes a sibling of the PNG (`.aria.txt`, `.json`, or `.md`) and diffs it as text. A mismatch is reported on its own, with a short excerpt. It does not change `comparisonMethod` from pixelmatch and does not pass or fail a pixel regression. axe-core remains the accessibility plugin. Text diff is not a gate.

The capture page also records horizontal overflow: `scrollWidth` against `innerWidth`, and visible elements whose border box passes the right edge with no clipping ancestor. Clipped and transparent overflow is not flagged. The HTML report, JSON output, and MCP `list_horizontal_overflow` show the finding. It does not change the exit code. Precision for the fixture set is in `validation/results-overflow.md`.

In `createPerfBudgetPlugin`, `fid` is deprecated and not checked. Interaction to Next Paint replaced it, and a page load without a visitor has neither.

### 3. Run more than one job on a pull request

Jobs share one comment, and the last one to finish writes it. Give each job a name of its own to keep them apart: `comment-key: mobile` in the GitHub Action, or `FRONTGUARD_COMMENT_KEY=mobile`. The Action's report artifact is then called `frontguard-report-mobile`.

Two apps in one repository also need baselines of their own: set `project: "shop"` in the config of each, with a different name, and save their baselines again.

## Story discovery

Story discovery is off unless you set it. Default route discovery stays the crawler and the filesystem scan. Explicit `routes` still win. When a story runner is set, Frontguard uses one of them, in this order: Storybook, then Ladle, then Histoire. Discovered stories are ordinary routes on the same pixelmatch path. A 1px difference is not auto-approved.

Storybook 7 is read from `/stories.json`. Storybook 8, 9, 10, and 11 serve the same `/index.json` entries index, so they share one parser. Point `storybook.url` at the running server. Each story is captured at `/iframe.html?id=<story>&viewMode=story`.

Ladle is read from its own `meta.json`: a `stories` object keyed by story id, with `name`, `levels`, `locStart`, `locEnd`, `filePath`, and `meta`. Set `ladle.dir` to a local build (Ladle's default output folder is `build`) or `ladle.url` to a server such as `http://localhost:61000`. With `ladle.dir`, serve that folder and set `baseUrl` to its address: only the list of stories is read from it. Each story opens at `/?story=<id>&mode=preview` and the capture waits for `[data-storyloaded]`. `meta.frontguard` is a Frontguard annotation inside Ladle's `meta` object and accepts the same overrides as Storybook `parameters.frontguard`.

Histoire is read from `histoire.json` while its native visual testing is still unreleased. The file has a `stories` array. Each story has `id`, `title`, and `variants` of `{ id, title }`, plus optional `group` and `docsOnly`. Set `histoire.dir` to a local build (Histoire's default output folder is `.histoire/dist`) or `histoire.url` to that build. Each variant opens at `/__sandbox.html?storyId=<id>&variantId=<id>`. Docs-only stories are skipped.

`FRONTGUARD_CAPTURE_RUNNER` or config `captureRunner` records which runner produced the baselines. If that name differs from the runner selected above, Frontguard logs that baselines from the previous runner are not comparable. An Argos maintainer reported that a Storybook runner switch made 16 of 22 shots 1px wider or taller (https://x.com/gregberge_/status/2110303101538451874). That figure is a vendor measurement, not a Frontguard statistic. Pixelmatch stays the pass/fail gate. Which runner wrote each baseline file is tracked separately.

## Current CLI Scope

The supported path is the local CLI. The MCP server needs 0.3.0. The hosted API, the GitHub App, and Docker Compose onboarding remain pre-release:

- **Spatial diff clusters & DOM selector attribution** — Connected-component diff clusters report Chroma-SSIM, CW-SSIM, and `cluster.targetSelector` (the element that overlaps the changed area most).
- **Optional AI analysis** — Multi-provider BYOK (`openai`, `anthropic`, `gemini`, plus custom OpenAI-compatible `baseUrl` for OpenRouter / Ollama / vLLM) can classify a pixel change on the default compare path; it does not change pass/fail and has no published accuracy benchmark. Experimental `frontguard run --mode judge --experimental` prints advisory notes only. A failing note does not set exit code 1, and a note of "no change" does not pass a pixel comparison. Exit 2 means the judge run could not complete. There is no published accuracy figure for this mode. `docs/archive/roadmap-2026-12-19.md` records the external studies (WUICC-bench, arXiv:2607.01728; LLMShot, arXiv:2507.10062, whose semantic-diff scalar splits about 0.921 versus 0.079 across model sizes). Those figures are not Frontguard detection accuracy, and a scalar is not a threshold. The advisory protocol, including what this repo has not measured, is `docs/judge-protocol.md`.
- **Experimental AI fixes** — `--generate-fixes` and `--verify-fixes` are separate opt-ins; unverified suggestions remain labeled for review. The local sandbox takes the screenshot as the run did, with the same mode, sign-in and route actions. When a fix could not be verified, the result says why.
- **Fix-pattern database** — `accept-fix` / `reject-fix` / `export-patterns` train and share a local pattern store that the pipeline reuses before calling the AI.
- **`frontguard doctor`** — environment diagnostics for sources of non-determinism (Node, Playwright/Chromium, browsers, config, git).
- **`frontguard monitor`** — live production-URL monitoring with daemon polling, history, and webhook alerts. An unreachable webhook is a warning and does not stop the monitor.
- **Accessibility + performance-budget plugins** — axe-core audits captured route/viewport pairs in Chromium pages that use the same page URL, storage state, color scheme, viewport height, wait, and route actions as the capture; performance budgets report LCP/CLS/TTFB evidence alongside visual diffs. Optional ARIA, JSON, and Markdown text snapshots are a separate plugin and do not replace axe-core or the pixel gate.
- **Inspectable artifacts** — HTML reports retain baseline/current/diff images; remote thumbnails require an explicit image-upload backend.

See the [full CHANGELOG](https://github.com/ravidsrk/frontguard/blob/main/CHANGELOG.md), [interactive documentation](https://frontguard.dev/docs), and [validation results](https://github.com/ravidsrk/frontguard/tree/main/validation). The published run used AI-disabled local comparisons and is not an AI-accuracy or cross-OS benchmark.

## Telemetry

Anonymous usage telemetry is **off by default**. Nothing is sent unless you do two things: opt in with `FRONTGUARD_TELEMETRY=1` or `telemetry: true` in config, and set `FRONTGUARD_TELEMETRY_ENDPOINT` to a collector of your own. There is no default collector.

Opt out with any of `--no-telemetry`, `FRONTGUARD_TELEMETRY=0`, `DO_NOT_TRACK=1`, or `telemetry: false`.

With both, `run`, `init`, `doctor`, `monitor` and `plugin install` each POST one JSON event to your collector. Fields: `command`, `version`, `routes`, `regressions`, `aiProvider`, `antiFlake`, `ci`, `durationMs`, `errorType`, `ts`. No URLs, paths, screenshots, or keys. The collector can see the source IP.

Full schema: [telemetry.md](https://github.com/ravidsrk/frontguard/blob/main/docs/telemetry.md).

Capture and compare traces are separate from those events. They are sent only when `OTEL_EXPORTER_OTLP_ENDPOINT` is set, as OTLP/HTTP JSON to that collector. Spans record counts only — screenshots, and for model calls the number of calls, errors, skips and tokens — and no URL, path, prompt, or image.

## License

MIT
