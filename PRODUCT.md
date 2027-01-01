# Product

What Frontguard is, who uses it and what must keep working. Written on 24 December 2026 from the
running code; where a doc and the code disagreed, the code won. **[A]** marks an assumption.

## What it does

Frontguard takes screenshots of a web app and compares each one with the version a person approved.
A page that visibly changed fails the check, and a report shows both versions so someone can say
whether the change is right. It runs on the user's machine and in their CI. There is no account.

Three rules hold the product together:

1. **Pixels decide.** A shot fails above its threshold (10% by default), or when more than 64 of the
   256 pixels in any 16×16 square changed. AI never changes a result.
2. **A person approves.** Baselines change only with `--confirm-baselines`. An agent cannot approve
   for a person.
3. **Say what was not tested.** The website lists its own gaps. Claims need a source.

## Who uses it

| User | Comes to | Judges it by |
| --- | --- | --- |
| Frontend developer on a small team | find out what a CSS change broke | minutes to a first comparison, false alarms |
| Reviewer of a pull request | decide whether a visual change was meant | how fast the report answers "what changed?" |
| Engineer who owns CI | gate merges without a hosted service | exit codes, stable renders, setup size |
| Coding agent, through MCP | check its own work | structured results that name the element |
| Plugin author | add a check to the same run | typed hooks **[A: few of these today]** |

## Journeys

1. **First comparison:** install the browser, `init`, start the app, `update-baselines
   --confirm-baselines`, change something, `run`, open the report.
2. **Review a change:** report opens on the first shot that needs a decision, compare, decide, copy
   the `frontguard review` command from the last page, run it.
3. **Pull request:** `init --ci` writes a workflow. It compares with the `frontguard-baselines`
   branch, uploads the report and comments on the pull request.
4. **One component in a Playwright test:** `visualTest()` or `expectVisual()`, baselines beside the test.
5. **Coding agent:** `frontguard run --output json`, then `@frontguard/mcp` reads that file.
6. **Live site:** `frontguard monitor` on a schedule, with a webhook when a page drifts.
7. **Evaluate the tool:** website, sample report, comparisons, docs, quick start.
8. **Hosted dashboard (not deployed):** sign in with GitHub, add a monitor, get an alert, review a run.

## Features

| Area | What exists | State |
| --- | --- | --- |
| CLI | `init`, `run`, `review`, `update-baselines`, `prune-baselines`, `ignores`, `doctor`, `monitor`, `accept-fix`, `reject-fix`, `export-patterns`, `plugin`, `guide`, and the `frontguard-render` bin | 0.3.0 in the repo, 0.2.2 on npm |
| Discovery | listed routes, crawl, framework routes, Storybook, Ladle, Histoire | shipped |
| Stable capture | animation stop, `waitForStability`, `freezeTime`, `seedRandom`, `blockUrls`, `ignore`, `antiFlakeRenders`, redaction | shipped |
| Comparison | pixelmatch, 16×16 window guard, SSIM, changed regions with a selector | shipped |
| Baselines | git orphan branch with manifest and fingerprints | shipped |
| Reports | terminal, HTML review tool, JSON, pull request comment | shipped |
| Plugins | accessibility, performance budgets, third-party scripts, text snapshot, Figma, monitor; 9 hooks | shipped |
| AI notes | OpenAI, Anthropic, Gemini or a compatible endpoint, user's own key | optional, advisory |
| AI fixes | CSS suggestion re-rendered in a sandbox | experimental |
| Judge mode | `--mode judge --experimental` | experimental, advisory |
| MCP server | 8 tools; the 2 that write are off by default | shipped with 0.3.0 |
| GitHub Action | `action.yml` | works in this repo, not tried outside it |
| Cloud API, GitHub App, Slack, Vercel | Workers source | not deployed |
| Netlify plugin | Build plugin that needs a cloud API | published |

## Architecture

npm workspaces. `packages/cli` is the engine. `packages/playwright` bundles its AI module.
`packages/mcp` reads its JSON report. `packages/cloud-api` (Hono, D1, R2, Stripe, Daytona) runs a
pinned CLI release in a sandbox. `apps/web` is TanStack Start on Cloudflare Workers.
Details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Brand

- Name: **Frontguard** in a sentence, `frontguard` in the logo and in commands.
- Logo: a shield split down the middle. One half is the page you approved, the other the page as it
  is now, and the seam is where Frontguard looks. Amber `#E8862E`. The logo and name stay.
- Voice: plain, exact, honest about limits. Numbers over adjectives. No "magic" or "autonomous".
- Look: [DESIGN.md](DESIGN.md).

## What must keep working

- Exit codes: 0 pass, 1 regression or new page, 2 tool error.
- Config format, JSON report schema, baseline branch layout and manifest.
- `--confirm-baselines` as the only way to write baselines.
- Library entry points `@frontguard/cli`, `@frontguard/cli/plugins`, `@frontguard/playwright`.
- MCP tool names, inputs and outputs, for clients on the 2025 and 2026 protocol versions.
- Every website URL, the sample report, `llms.txt`, `agents.md`, `openapi.json`.
- The report as one folder that opens from disk, offline, and without JavaScript.
- No screenshot leaves the machine unless the user turns on AI or image upload.
