# Frontguard

<a href="https://frontguard.dev"><img src="./apps/web/public/og-image.png" alt="Catch the regression, not the noise. A checkout page split down the middle: the Pay button is blue in the approved half and white on white in the half that changed." width="840"></a>

Frontguard takes screenshots of your app and compares them with the ones you approved. When a page looks different, the check fails and a report shows you what changed. It runs on your machine and in CI, without an account. Pixels decide the result. Notes from an AI model are optional.

[Website](https://frontguard.dev) · [Docs](https://frontguard.dev/docs) · [Quick start](https://frontguard.dev/docs/quick-start) · [Try a sample report](https://frontguard.dev/sample-report/)

[![CI](https://github.com/ravidsrk/frontguard/actions/workflows/ci.yml/badge.svg)](https://github.com/ravidsrk/frontguard/actions/workflows/ci.yml)
[![npm: @frontguard/cli](https://img.shields.io/npm/v/@frontguard/cli?label=%40frontguard%2Fcli)](https://www.npmjs.com/package/@frontguard/cli)
[![npm: @frontguard/playwright](https://img.shields.io/npm/v/@frontguard/playwright?label=%40frontguard%2Fplaywright)](https://www.npmjs.com/package/@frontguard/playwright)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

> **npm still has version 0.2.2.** This page describes 0.3.0, which is not published yet, and some commands below work differently in 0.2.2. [See what is different](https://frontguard.dev/docs/installation#if-you-use-the-npm-version).

## Three ways to use it

| You want to | Package | Baselines live in |
| :--- | :--- | :--- |
| Check whole pages, on your machine and on every pull request | [`@frontguard/cli`](https://www.npmjs.com/package/@frontguard/cli) takes the routes you list or finds them, also from Storybook, Ladle or Histoire | The `frontguard-baselines` git branch, away from your code |
| Check one component inside a Playwright test | [`@frontguard/playwright`](https://www.npmjs.com/package/@frontguard/playwright) adds `await visualTest(page, name)` for after a login, a click or a mocked response | The `__visual_baselines__/` folder |
| Let a coding agent look at the result | [`@frontguard/mcp`](https://www.npmjs.com/package/@frontguard/mcp) lets Claude Code, Cursor or another MCP client read which elements changed | Nowhere: it reads `./frontguard-report/report.json`, without a cloud key |

## Quick Start

**Prerequisites:** [Node.js](https://nodejs.org/) 22+, a git repository, and an `origin` remote if CI should compare against published baselines. Frontguard stores screenshots on the `frontguard-baselines` orphan branch.

### 1. Install the browser and write a config

```bash
# Once per machine: the Chromium build that this package needs.
# --with-deps adds Linux system packages. On macOS, ignore its warning.
npx -p @frontguard/cli playwright install --with-deps chromium

# Write frontguard.config.ts, then check that everything is in place.
npx -p @frontguard/cli frontguard init --yes
npx -p @frontguard/cli frontguard doctor

# Commit what init wrote. Version 0.2.2 cannot save baselines before that.
git add frontguard.config.ts .gitignore && git commit -m "Add Frontguard"
```

Check the `routes` in `frontguard.config.ts` before you go on. Without a framework it knows, `init` writes only `/`, so add the pages that matter. A page that answers with an error is never saved as a baseline. If you listed it, `update-baselines` stops and names it.

`--ci` is optional. `frontguard init --ci` also writes a GitHub workflow that checks every pull request, now or later. It needs a `package.json` with a start script, and one lockfile. With more than one, set `packageManager` in `package.json`. For an app in a folder of the repository, run it in that folder. Each app gets a workflow of its own.

### 2. Start your app

Leave your dev server running until the `baseUrl` in `frontguard.config.ts` responds (a static folder via `npx serve` works too):

```bash
npm run dev
```

### 3. Save baselines, then compare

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

`run` exits `0` when pages match, `1` on a regression or a new page without a baseline, and `2` on a tool error. `update-baselines` and `run --update-baselines` exit `2` and write nothing unless a person passes `--confirm-baselines`.

### 4. Look at what changed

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

<a href="https://frontguard.dev/sample-report/"><img src="./apps/web/src/assets/sample/report.webp" alt="The report for that run. It shows the checkout page before and after, with a red outline around the Pay button, and asks: Did you mean to change this?" width="840"></a>

> **Full documentation:** [frontguard.dev/docs](https://frontguard.dev/docs) · [Quick Start](https://frontguard.dev/docs/quick-start) · [CLI Configuration](https://frontguard.dev/docs/cli/configuration) · [Playwright API](https://frontguard.dev/docs/playwright/api) · [MCP Server](https://frontguard.dev/docs/integrations/mcp)

## How it decides

On the default compare path, pixel comparison is the pass/fail signal. A screenshot fails when more than 10% of its pixels changed (`threshold: 0.1`), for the whole app or with a limit of its own per page. It also fails when a smaller change is packed into one spot, like a button that lost its color: more than 64 of the 256 pixels in any 16×16 square. Scattered speckle below that passes.

A pixel counts as changed when its color moved by more than `0.1` on a scale where 1 is black against white. Playwright's own default is `0.2`. In a large even area a much smaller step counts too, from 4 of the 255 levels of a color, such as white to `#fafafa`. Soft shadows, thin lines and icons with a slightly different color are listed as changed, and do not fail the run. A page over the limit is also only listed when the shapes are the same and no color changed clearly, such as a soft gradient that moved by a few levels.

Model classification is optional, advisory and unmeasured. With your own API key, Frontguard can ask a model to describe each change, and the answer never changes the result. Experimental `frontguard run --mode judge --experimental` is a separate opt-in whose notes are advisory too: [docs/judge-protocol.md](docs/judge-protocol.md).

The first [validation run](./validation/results-v0.2.md) completed 39 of 43 route rechecks across 2 of 5 fixture repositories on one macOS host, with AI disabled. It is not an AI-accuracy or cross-OS benchmark.

## Recipes

### 1. Stop flaky screenshots

Lock down time-dependent UI, random charts/IDs, and third-party analytics/chat widgets in `frontguard.config.ts`:

```typescript
// frontguard.config.ts
export default {
  version: 1,
  baseUrl: 'http://localhost:3000',
  routes: ['/', '/pricing', '/dashboard'],
  viewports: [375, 768, 1440],
  browsers: ['chromium'],
  colorScheme: 'dark',

  // Deterministic stabilization controls:
  waitForStability: true,               // Poll consecutive frames until pixel variance < 0.05%
  redactSensitive: true,                // Mask password, credit-card, OTP & [data-frontguard-redact] inputs and scrub DOM snapshots
  freezeTime: '2026-01-01T00:00:00Z',   // Lock page.clock and Date.now() (boolean | epoch ms | ISO string)
  seedRandom: 42,                       // Override Math.random() with deterministic Mulberry32 PRNG
  blockUrls: [                          // Abort flaky third-party network requests during render
    '*google-analytics.com*',
    '*googletagmanager.com*',
    '*intercom.io*',
  ],

  // Hide dynamic elements that still vary:
  ignore: [
    { selector: '.live-latency-ticker' },
  ],

  threshold: 0.01, // 0.01 = 1% changed-pixel ratio
}
```

### 2. Open a dialog or fill in a form first

Execute Playwright UI actions per route before Frontguard checks frame stability and captures the PNG:

```typescript
// frontguard.config.ts
export default {
  version: 1,
  baseUrl: 'http://localhost:3000',
  routes: [
    '/',
    {
      path: '/pricing',
      threshold: 0.005, // Stricter 0.5% threshold on pricing
      actions: [
        { type: 'waitForSelector', selector: '[data-ready]' },
        { type: 'click', selector: '[data-billing="annual"]' },
      ],
    },
    {
      path: '/settings',
      actions: [
        { type: 'fill', selector: 'input[name="filter"]', value: 'security' },
        { type: 'click', selector: '[data-testid="open-token-modal"]' },
        { type: 'waitForSelector', selector: '[role="dialog"]' },
      ],
    },
  ],
}
```

### 3. Check one component inside a Playwright test

Use `visualTest(page, name, options)` inside your existing `@playwright/test` suites to test specific components, inspect 8-connected spatial diff clusters (`result.clusters` with `targetSelector`), and capture ARIA snapshots:

```typescript
import { test, expect } from '@playwright/test';
import { visualTest } from '@frontguard/playwright';

test('pricing tier card remains visually stable', async ({ page }) => {
  await page.goto('http://localhost:3000/pricing');
  await page.getByRole('tab', { name: 'Annual' }).click();

  const result = await visualTest(page, 'pricing-annual-card', {
    selector: '[data-testid="pro-tier-card"]',
    threshold: 0.01,
    waitForStable: true,
    freezeTime: '2026-01-01T00:00:00Z',
    seedRandom: 42,
    blockUrls: ['*intercom.io*'],
    redactSensitive: true,
    captureAriaSnapshot: true,
  });

  if (!result.passed && result.clusters?.length) {
    console.error(
      'Regressed DOM selectors:',
      result.clusters.map((c) => `${c.targetSelector} (${c.bbox.width}x${c.bbox.height})`),
    );
  }

  expect(result.passed).toBe(true);
});
```

`captureAriaSnapshot` stores that tree beside the PNG and diffs it as text. A text mismatch does not change `passed`. axe-core remains the accessibility plugin.

### 4. Add notes from an AI model, with your own key

AI analysis is optional. When configured, Frontguard sends screenshot evidence to your selected provider and returns an advisory classification (`regression`, `intentional`, `content_update`), confidence score, and explanation:

```typescript
// frontguard.config.ts
export default {
  version: 1,
  baseUrl: 'http://localhost:3000',
  redactSensitive: true,
  ai: {
    provider: 'openai', // default model: 'gpt-6-luna' (env: FRONTGUARD_OPENAI_KEY)
    // Or provider: 'anthropic' — default 'claude-sonnet-5-5' (env: FRONTGUARD_ANTHROPIC_KEY)
    // Or provider: 'gemini' — default 'gemini-3.5-flash-lite' (env: FRONTGUARD_GEMINI_KEY)
    // model: '…',            // any model your provider serves
    // baseUrl: 'http://localhost:11434/v1', // OpenRouter, Ollama, vLLM, LiteLLM
    // maxCalls: 50,          // cap model calls per run; skipped calls are reported
    // maxOutputTokens: 8192, // per call, including reasoning/thinking tokens
    // timeoutMs: 120000,     // per HTTP attempt
  },
}
```

Requests to the providers' own APIs ask for schema-constrained JSON. Custom `baseUrl` endpoints get the same prompt without a schema. Each run's JSON report includes `aiUsage`: one record per model call (tokens, latency, attempts, outcome). Set `FRONTGUARD_DEBUG_AI=1` to write each request (images replaced by size and hash) and raw response to `.frontguard-debug/ai/`. Compare a model with the current default before switching to it with `npm run eval:ai --workspace=packages/cli -- --provider <name> --compare <id>`. [AGENT_PLATFORM.md](AGENT_PLATFORM.md) says how the models were chosen.

### 5. Let a coding agent read the report

Generate the local JSON report from your project directory (JSON goes to stdout):

```bash
mkdir -p frontguard-report
npx -p @frontguard/cli frontguard run --output json > frontguard-report/report.json
```

Refresh this file after each comparison. Exit 1 can still produce a regression report; investigate exit 2 before using the report.

Add `@frontguard/mcp` to `.mcp.json` (Claude Code) or `.cursor/mcp.json` (Cursor). Another MCP client has a file of its own. In local report mode, it reads `./frontguard-report/report.json` directly with zero Cloud API setup:

```json
{
  "mcpServers": {
    "frontguard": {
      "command": "npx",
      "args": ["-y", "@frontguard/mcp"],
      "env": {
        "FRONTGUARD_LOCAL_REPORT": "./frontguard-report/report.json"
      }
    }
  }
}
```

The agent gets six tools that only read: `list_regressions`, `inspect_diff_cluster_dom`, `get_suggested_fix`, `verify_css_patch`, `recent_runs`, and `list_horizontal_overflow`. Horizontal overflow is a report. It does not change the exit code.

Two more, `promote_baseline` and `accept_baseline`, are registered only when `FRONTGUARD_MCP_WRITES=1`. With a local report they still refuse to write to `frontguard-baselines`: a person does that with `frontguard review --confirm-baselines`. Judge mode cannot supply that flag, and an agent setting `confirm_reviewed: true` on itself is not a human review. Cloud `approveRun` is not a production path.

### 6. Check accessibility, speed and third-party scripts

Frontguard ships a 9-hook plugin pipeline (`setup`, `beforeDiscover`, `afterDiscover`, `beforeRender`, `afterRender`, `afterCompare`, `afterRun`, `onError`, `teardown`) and built-in plugins for accessibility, performance budgets and third-party scripts. Your config imports them, so add the CLI to your project first with `npm install -D @frontguard/cli`. The accessibility plugin audits route/viewport pairs after screenshot capture. Its Chromium page uses the same storage state, color scheme, viewport height, wait, and route actions as the capture:

```typescript
// frontguard.config.ts
import {
  createAccessibilityPlugin,
  createPerfBudgetPlugin,
  createThirdPartyScriptPlugin,
} from '@frontguard/cli/plugins';

export default {
  version: 1,
  baseUrl: 'http://localhost:3000',
  routes: ['/', '/pricing', '/checkout'],
  plugins: [
    createAccessibilityPlugin({ impact: 'serious', failOnViolation: true }),
    createPerfBudgetPlugin({ budgets: { lcp: 2500, cls: 0.1 } }),
    createThirdPartyScriptPlugin(),
  ],
};
```

`failOnViolation: true` makes the run exit with 2 when a violation is at or above `impact`. It also refuses `frontguard update-baselines` and `frontguard review` then, including when the pixel status is not a regression, and when an audit does not complete. The report lists those violations beside the pixel result, says the baselines were not written, and does not call them accepted. It does not change the pixel status. A clean audit leaves a pixel regression as a regression.

### 7. Use it in a merge queue

Register the pull request check and the merge queue on one workflow, with the same job name. GitHub waits for that name on the queue:

```yaml
on: [pull_request, merge_group]

jobs:
  visual-regression:
    runs-on: ubuntu-latest
```

A workflow-level `paths:` filter on that required check skips the job when the queue commit does not touch those paths, and the queue stays pending. Do not put `paths:` on a required Frontguard check.

Queue runs compare against the shared latest `frontguard-baselines` branch. They do not auto-pass. `update-baselines: true` on `merge_group` exits 2 and pushes nothing, even if `allow-baseline-writes` is `true`.

Capture the PR head SHA (`github.event.pull_request.head.sha` on pull requests, `github.event.merge_group.head_sha` in the queue). Check out with `fetch-depth: 0`. A run needs the history to tell a page of an unmerged branch from a page that is gone, and `onlyChanged` needs the base commit; `fetch-depth: 1` includes neither. On `merge_group` the Action passes `--all-routes` and, when the payload has one, sets `FRONTGUARD_DIFF_BASE` from `github.event.merge_group.base_sha`.

## CLI Commands & Flags Reference

| Command                              | Description                                                                             |
| ------------------------------------ | --------------------------------------------------------------------------------------- |
| `frontguard run`                     | Run visual regression tests (default command)                                           |
| `frontguard init [--ci] [--yes]`     | Generate a starter config; `--ci` also writes a GitHub Actions workflow                 |
| `frontguard doctor`                  | Diagnose environment readiness (Node, Playwright, browsers, config, git)                |
| `frontguard guide [topic] [--json]`  | Print offline reference guides (`setup`, `diffing`, `mcp`, `playwright`, `ci`)          |
| `frontguard update-baselines --confirm-baselines` | Accept current screenshots as new baselines. Exits 2 and writes nothing without the flag. |
| `frontguard update-baselines --undo --confirm-baselines` | Take back the last save. It adds a commit; run it again to go one save further back. |
| `frontguard review --confirm-baselines` | Accept failing, new, and missing shots one at a time. `--from` copies a CI report byte for byte and exits 2 when this machine has another system or browser than CI. |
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

- `--url <url>` — Override `baseUrl` from `frontguard.config.ts` (for preview or staging deployments), or the address of your stories when the config compares those
- `--threshold <ratio>` — Changed-pixel ratio threshold on a `0–1` scale (`0.01` = 1%)
- `--wait-for-stability` — Wait for consecutive animation frames to converge before capturing
- `--redact-sensitive` — Redact password, payment, and `[data-frontguard-redact]` inputs and scrub DOM snapshots before capture
- `--color-scheme <scheme>` — Emulate `light` or `dark` `prefers-color-scheme`. Compares against the same baseline file as the default scheme unless named capture modes (`modes` in `frontguard.config.ts`) are configured, and warns when the stored scheme differs. The warning does not change the exit code.
- `--freeze-time [timestamp]` — Freeze `Date.now()` / `new Date()` (epoch ms or an ISO 8601 date; January 1, 2024 without a value)
- `--seed-random [seed]` — Seed `Math.random()` with a deterministic PRNG (a number; 42 without a value)
- `--block-urls <patterns...>` — Abort matching third-party / analytics / ad request URLs during render
- `--output <console|json>` — Emit human-readable console report or structured JSON to stdout
- `--only-changed` — Skip pages that your changed files do not seem to reach. Faster, but it can miss a change.
- `--all-routes` — Check every page, also when the config has `onlyChanged`. The merge-queue Action passes it on `merge_group`.

## Built in the Open

The MIT-licensed repository contains the CLI, optional AI pipeline, cloud API source, integrations, MCP server, and Docker renderer source. The local CLI is the supported product path. The MCP server needs 0.3.0. The hosted API, the GitHub App, and Docker Compose onboarding remain pre-release; see the [August 2026 launch audit](./docs/archive/launch-audit-2026-08.md) for the acceptance work it left open.

AI is optional; without it, the CLI performs local pixel comparison and writes local reports. Cloud source and the [self-host guide](https://frontguard.dev/docs/self-host) are available for evaluation, not as a verified production quick start.

## How Frontguard Compares

| | Frontguard | Percy | Chromatic | BackstopJS | Lost Pixel | Argos |
|---|:---:|:---:|:---:|:---:|:---:|:---:|
| Open source | ✅ MIT | ❌ | ◐ | ✅ | ◐ (read-only) | ✅ MIT |
| CLI-first | ✅ | ❌ | ❌ | ✅ | ✅ | ✅ |
| **AI change classification** | ✅ optional | ✅ paid plans | ❌ | ❌ | ❌ | ❌ |
| AI fix verification | ◐ experimental | ◐ beta | ◐ beta | ❌ | ❌ | ❌ |
| Multi-render consensus | ◐ configurable | ◐ | ◐ | ❌ | ❌ | ◐ |
| MCP server for coding agents | ◐ pre-release | ✅ | ✅ beta | ❌ | ❌ | ✅ |
| Runs without a hosted service | ✅ | ❌ | ❌ | ✅ | ◐ | ◐ unsupported |
| Free tier | Forever (CLI) | 5k screenshots/mo | 5k snapshots/mo | Free | Sunset | 5k screenshots/mo |
| Hosted entry | Waitlist | $199/mo | $179/mo | n/a | n/a | $100/mo |
| Project status | Active | Active | Active | Low activity observed | Sunset; team joined Figma | Active |

> Migrating? See the [BackstopJS](https://frontguard.dev/docs/guides/migrate-from-backstopjs), [Lost Pixel](https://frontguard.dev/docs/guides/migrate-from-lost-pixel), and [Argos](https://frontguard.dev/docs/comparisons/frontguard-vs-argos) guides. Comparisons: [Percy](https://frontguard.dev/docs/comparisons/frontguard-vs-percy) · [Chromatic](https://frontguard.dev/docs/comparisons/frontguard-vs-chromatic) · [Argos](https://frontguard.dev/docs/comparisons/frontguard-vs-argos).

## What is in this repository

```
packages/
├── cli/src/          # @frontguard/cli — discover → render → diff → report
│   ├── cli/          # Commander entry (run, init, update-baselines, doctor, guide, monitor)
│   ├── core/         # Pipeline orchestrator, types, config, 9-hook plugin system
│   ├── discovery/    # Route discovery (crawler + filesystem + optional Storybook, Ladle, Histoire indexes)
│   ├── render/       # Playwright rendering engine + deterministic anti-flake gates
│   ├── diff/         # Pixelmatch + SSIM / Chroma-SSIM / CW-SSIM + DOM cluster attribution
│   ├── storage/      # Git orphan branch baselines (frontguard-baselines)
│   ├── report/       # Console, JSON, HTML review report, GitHub PR reporters
│   ├── plugins/      # Accessibility, perf budgets, third-party scripts, Figma, monitor, text-snapshot
│   └── utils/        # Redaction, logging, retry
├── playwright/       # @frontguard/playwright — in-test visualTest() assertion helper
├── mcp/              # @frontguard/mcp — 8-tool MCP server (6 read + 2 opt-in write; local report + Cloud API)
├── cloud-api/        # Cloudflare Workers + D1 + R2 (/v1/runs, /v1/baselines, /v1/cas)
└── create-frontguard-plugin/
apps/
├── web/              # Documentation & product site (frontguard.dev)
└── demo/             # Next.js regression fixture app
```

## Telemetry

Anonymous usage telemetry is **off by default**. Nothing is sent unless you do two things: opt in with `FRONTGUARD_TELEMETRY=1` or `telemetry: true` in config, and set `FRONTGUARD_TELEMETRY_ENDPOINT` to a collector of your own. There is no default collector.

Opt out with any of `--no-telemetry`, `FRONTGUARD_TELEMETRY=0`, `DO_NOT_TRACK=1`, or `telemetry: false`.

With both, `run`, `init`, `doctor`, `monitor` and `plugin install` each POST one JSON event to your collector. Fields: `command`, `version`, `routes`, `regressions`, `aiProvider`, `antiFlake`, `ci`, `durationMs`, `errorType`, `ts`. No URLs, paths, screenshots, or keys. The collector can see the source IP.

Full schema: [docs/telemetry.md](./docs/telemetry.md).

Capture and compare traces are separate from those events. They are sent only when `OTEL_EXPORTER_OTLP_ENDPOINT` is set, as OTLP/HTTP JSON to that collector. Spans record counts only — screenshots, and for model calls the number of calls, errors, skips and tokens — and no URL, path, prompt, or image.

## Environment Variables

```bash
# AI Analysis (optional, BYOK — bring your own key, pick one)
FRONTGUARD_OPENAI_KEY=sk-...
FRONTGUARD_ANTHROPIC_KEY=...
FRONTGUARD_GEMINI_KEY=AIza...
FRONTGUARD_OPENAI_BASE_URL=https://openrouter.ai/api/v1 # optional OpenAI-compatible endpoint
FRONTGUARD_DEBUG_AI=1 # optional: dump each model request/response to .frontguard-debug/ai/

# Local Report Mode for @frontguard/mcp (explicit opt-in; required to read a local JSON report)
FRONTGUARD_LOCAL_REPORT=./frontguard-report/report.json

# Opt-in usage events, sent to a collector of your own (nothing is sent without both)
FRONTGUARD_TELEMETRY=1
FRONTGUARD_TELEMETRY_ENDPOINT=https://my-collector.example.com/events
# Turns them off again, whatever else is set
DO_NOT_TRACK=1

# Optional OTLP traces (off unless set; counts only, no screenshots)
OTEL_EXPORTER_OTLP_ENDPOINT=https://otel.example.com
OTEL_EXPORTER_OTLP_HEADERS=api-key=replace-me
```

## Documentation & Internal References

- **Interactive Developer Docs:** [frontguard.dev/docs](https://frontguard.dev/docs)
- [Architecture](./docs/ARCHITECTURE.md) — Package map, module tables and design decisions
- [Docs index](./docs/README.md) — Every maintained doc, plus the archive of dated plans and logs
- [Research](./docs/research.md) — Competitive landscape and pricing citations
- [Validation results](./validation/results-v0.2.md) — Recorded local harness run
- [Telemetry schema](./docs/telemetry.md) — Opt-in anonymous event contract

## Contributing & License

Contributions welcome! See [CONTRIBUTING.md](./CONTRIBUTING.md) for development setup and guidelines, and [AGENTS.md](./AGENTS.md) for the verify and test commands coding agents should run. Released under the [MIT License](./LICENSE).
