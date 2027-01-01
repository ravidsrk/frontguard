# @frontguard/mcp

> Model Context Protocol server for [Frontguard](https://frontguard.dev). Lets in-IDE agents — Claude Code, Cursor, GitHub Copilot, and anything else that speaks MCP — answer questions like _"what regressed on PR 42?"_ or _"give me the suggested fix for diff D5"_ without leaving the editor.

[![npm](https://img.shields.io/npm/v/@frontguard/mcp.svg)](https://www.npmjs.com/package/@frontguard/mcp)

## Why

Frontguard runs your visual-regression checks locally or in CI. The expensive part of that loop isn't the screenshots — it's the agent context-switch between "agent sees diff" and "agent inspects the report, DOM cluster, and suggested fix." This MCP server collapses that loop with **six read tools** across **Local Report Mode** (zero Cloud API key required) and **Cloud API Mode**: the agent calls `list_regressions`, inspects spatial diff clusters and their recorded selectors with `inspect_diff_cluster_dom`, retrieves stored patches via `get_suggested_fix`, and statically checks candidate CSS via `verify_css_patch`. Two write tools that approve a run in a Cloud API are registered only with `FRONTGUARD_MCP_WRITES=1`. Local screenshot baselines are updated through the CLI review workflow.

It speaks the `2025-11-25` and `2026-07-28` versions of the protocol. `server.json` is ready for the MCP Registry; it is submitted with the 0.3.0 release.

## Install

```bash
npm install -g @frontguard/mcp
# or run on-demand
npx -y @frontguard/mcp
```

The server speaks JSON-RPC over **stdio** — your MCP client (the editor) launches it as a subprocess.

## Configure your editor

### Local Report Mode (Zero Cloud API Key Required)

When `FRONTGUARD_LOCAL_REPORT` is explicitly set (pointing at a regular JSON report file or a report directory containing `report.json` or `results.json`; symlinks are refused), `@frontguard/mcp` reads your local CLI report in read-only mode without needing an API server or key. It never auto-loads reports from arbitrary working directories and cannot modify report files or promote local baselines. Generate the file first from your project directory:

```bash
mkdir -p frontguard-report
npx -p @frontguard/cli frontguard run --output json > frontguard-report/report.json
```

Refresh it after each comparison. Exit 1 can produce a regression report; investigate exit 2 before using the report. Configure the editor to read that file:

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

### Claude Code (Cloud API Mode)

Add an entry to `.mcp.json` in your project, or to `~/.claude.json` for all your projects:

```json
{
  "mcpServers": {
    "frontguard": {
      "command": "npx",
      "args": ["-y", "@frontguard/mcp"],
      "env": {
        "FRONTGUARD_API_KEY": "<frontguard-api-key>",
        "FRONTGUARD_API_URL": "https://your-frontguard-api.example.com"
      }
    }
  }
}
```

### Cursor

`~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "frontguard": {
      "command": "npx",
      "args": ["-y", "@frontguard/mcp"],
      "env": {
        "FRONTGUARD_LOCAL_REPORT": "./frontguard-report/report.json",
        "FRONTGUARD_API_KEY": "<frontguard-api-key>",
        "FRONTGUARD_API_URL": "https://your-frontguard-api.example.com"
      }
    }
  }
}
```

### GitHub Copilot (VS Code)

`.vscode/mcp.json`:

```json
{
  "servers": {
    "frontguard": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@frontguard/mcp"],
      "env": {
        "FRONTGUARD_LOCAL_REPORT": "./frontguard-report/report.json",
        "FRONTGUARD_API_KEY": "${env:FRONTGUARD_API_KEY}",
        "FRONTGUARD_API_URL": "${env:FRONTGUARD_API_URL}"
      }
    }
  }
}
```

## Tools

Six read tools are always registered. `promote_baseline` and `accept_baseline` exist only when the server starts with `FRONTGUARD_MCP_WRITES=1`.

| Tool | Input | Returns |
|------|-------|---------|
| `list_regressions` | `pr_id` (PR number, run ID from `recent_runs`, or `"latest"` for the newest run, which in local-report mode is the report's run), optional `repo`, `limit` (default 25, max 200), `cursor` | rows, worst first, with stable `diffId`s, a `status`, a `clusterCount` and a `diffPercentage` each (in percent: `0.15` means 0.15% of the pixels, while `threshold` in the config is a ratio, so `0.1` there is 10%); `regressionsCount` (over the limit, fails), `changedCount` (under it, passes) and `errorsCount` (not compared, fails); a row with `design` was compared with a Figma design, so it never fails the run, can be over `design.tolerance`, counts in `changedCount` and has no baseline to approve; `notChecked` with the count and names of the pages that the run left out, and `reasons` for those that `onlyChanged` did not leave out; run fields (`runId`, `status`, `reportUrl`, PR, repo, commit) once at the top level, and a `warning` when the run is unfinished, failed, or did not compare everything |
| `inspect_diff_cluster_dom` | `diff_id` from `list_regressions`, optional `cluster_id` | connected-component diff bounding boxes with recorded `targetSelector`s, plus the diff's classification, explanation, and suggested fix |
| `get_suggested_fix` | `diff_id` from `list_regressions` | AI-generated patch (`fixType`, `patch`, `confidence`, `explanation`), or `fix: null` with a reason; fixes exist only when the run had an `ai` provider and `generateFixes: true` |
| `verify_css_patch` | `diff_id`, `css_patch`, `target_selector` | a static check of CSS syntax, a deny list, and whether `target_selector` matches a selector recorded for the diff. It renders nothing: `staticCheck` is `pass` or `fail`, `rendered` is always `false`, and `nextStep` says what to do next |
| `promote_baseline` | `run_id`, `confirm_reviewed: true`, optional `routes` | approves the whole run in a Cloud API (`POST /v1/baselines/:runId/approve`) and makes its screenshots that API's baselines, except of pages that were not compared, that another reviewer rejected or whose new screenshot was not stored, which `notSaved` names. It never changes the `frontguard-baselines` git branch. Needs an explicit `run_id`, not a PR number; `routes` must include every changed route. Returns `approvalRecorded`, `screenshotsPromoted`, `reviewedRoutes` and, when pictures were left out, `notSaved`. Refused with a local report |
| `accept_baseline` | `run_id`, `confirm_all_regressions_reviewed: true` | the same approval, without a list of pages. Refused with a local report |
| `recent_runs` | optional `repo`, `branch`, `limit` | newest-first run summaries from the Cloud API or local report, with `regressionsCount`, `changedCount`, `errorsCount` and, when pages were left out, `notCheckedCount` |
| `list_horizontal_overflow` | optional `run_id`, `flagged_only` (default true), `limit` (default 25, max 200), `cursor` | visible unclipped boxes past the right edge, largest `overflowPx` first, plus `scrollWidth` and `innerWidth`. It does not change the pixel result |

Every tool returns `structuredContent` and the same object as compact JSON in the MCP `text` content channel; agents parse either directly. The two list tools return at most `limit` rows with `total`, `count`, and `nextCursor`; pass `nextCursor` back as `cursor` until it is `null`. Cloud API errors name the method and path, add a hint for the status code, and keep at most 300 characters of the response body.

Tool `annotations` (`title`, `readOnlyHint`, `destructiveHint`, `openWorldHint`) are untrusted hints and do not enforce anything. An untrusted server can lie. When writes are enabled, `promote_baseline` and `accept_baseline` also set `_meta["anthropic/requiresUserInteraction"]` so Claude Code prompts a person; that flag is a hint too. The control is [#287](https://github.com/ravidsrk/frontguard/issues/287).

## Baseline writes stay with a human

The default server is read-only. `promote_baseline` and `accept_baseline` are not registered unless `FRONTGUARD_MCP_WRITES=1`. Reads (`list_regressions`, `inspect_diff_cluster_dom`, `get_suggested_fix`, `verify_css_patch`, `recent_runs`, `list_horizontal_overflow`) work without that variable. When writes are enabled, those two tools keep the destructive annotations and the `requiresUserInteraction` flag above. Annotations still do not enforce anything.

MCP promotion is refused in local-report mode. It does not write the `frontguard-baselines` branch. The local write is the CLI, and only with an explicit human flag:

```bash
npx -p @frontguard/cli frontguard update-baselines --confirm-baselines
```

`run --update-baselines` needs the same `--confirm-baselines` flag. Without it the CLI exits 2 and writes nothing. `--mode judge` cannot supply the flag, even if `--confirm-baselines` is also present, and an advisory caption cannot set it. `confirm_reviewed: true` is UX only. An agent setting `confirm_reviewed: true` on itself is not a human review.

Approving in a Cloud API makes the screenshots of that run the baselines of that API. It never changes the `frontguard-baselines` git branch that the CLI compares with. There is no hosted default.

## Example agent prompts

- _"What regressed in my latest local run?"_ → calls `list_regressions` with `{"pr_id": "latest"}`.
- _"What regressed on PR 42 in acme/shop?"_ → calls `list_regressions` with `{"pr_id": 42, "repo": "acme/shop"}`.
- _"Inspect the DOM around the first diff cluster and show the suggested fix."_ → calls `inspect_diff_cluster_dom` with `{"diff_id": "run_local:/pricing:1440:chromium"}`, then `get_suggested_fix` with the same `diff_id`.
- _"Check this candidate CSS patch against the diff cluster."_ → calls `verify_css_patch` with `{"diff_id": "run_local:/pricing:1440:chromium", "target_selector": ".pricing-card", "css_patch": ".pricing-card { min-width: 0; }"}`. A static `pass` is not a visual fix; re-run `npx -p @frontguard/cli frontguard run` with the same options as before to confirm the pixels, and write the report file again if you read one.
- _"Record approval for the reviewed cloud run."_ → an agent should not do this. With writes enabled (`FRONTGUARD_MCP_WRITES=1`), `promote_baseline` and `accept_baseline` change the baselines of the Cloud API, and refuse to work with a local report. A human uses the CLI `npx -p @frontguard/cli frontguard update-baselines --confirm-baselines` workflow for local baseline writes.

## Modes: Local Report Mode vs Cloud API Mode

### 1. Local Report Mode (`FRONTGUARD_LOCAL_REPORT`)

Run `@frontguard/mcp` with zero cloud dependencies by explicitly pointing `FRONTGUARD_LOCAL_REPORT` at a JSON report file or directory generated by `@frontguard/cli`:

```bash
mkdir -p frontguard-report
npx -p @frontguard/cli frontguard run --output json > frontguard-report/report.json
export FRONTGUARD_LOCAL_REPORT=./frontguard-report/report.json
npx -y @frontguard/mcp
```

### 2. Local / Self-Hosted Cloud API Mode (`FRONTGUARD_API_URL` + `FRONTGUARD_API_KEY`)

Point the server at a local `wrangler dev` (`http://localhost:8787`) or self-hosted `https://` instance of `@frontguard/cloud-api`:

```bash
export FRONTGUARD_API_URL=http://localhost:8787
export FRONTGUARD_API_KEY=fg_your_key_here
npx -y @frontguard/mcp
```

The dashboard of your Cloud API makes a key. [Local dev](../cloud-api/README.md#local-dev) says what it needs to start.

The cloud client requires `https://` (allowing `http://` only for loopback hosts), rejects redirects so `FRONTGUARD_API_KEY` is never forwarded cross-origin, strips trailing slashes, and validates that `FRONTGUARD_API_KEY` is non-empty on cloud tool calls.

## Authentication & Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `FRONTGUARD_LOCAL_REPORT` | no (explicit opt-in) | Path to a local JSON report file or report directory for read-only zero-key mode |
| `FRONTGUARD_API_KEY` | yes (in Cloud API mode) | Bearer key validated on cloud API tool calls |
| `FRONTGUARD_API_URL` | yes (in Cloud API mode) | Self-hosted `https://` `cloud-api` base URL (or `http://localhost:8787` for local dev) |
| `FRONTGUARD_MCP_WRITES` | no (default unset) | Set to `1` to register opt-in write tools (`promote_baseline`, `accept_baseline`). Default is read-only (6 tools). |

There is no hosted default. The server starts on stdio even when credentials are
missing (so `tools/list` works); set `FRONTGUARD_LOCAL_REPORT` explicitly to use local report mode.

On launch the binary writes `frontguard-mcp v<version> starting on stdio` to
stderr. If your editor shows no tools and no stderr line, check that `npx` can
resolve the bin (symlink/realpath issues) and file an issue with `which npx` and
your cwd.

### Local JSON-RPC smoke test (after `npm run build`)

```bash
mkdir -p /tmp/mcp-test
cat > /tmp/mcp-test/init.jsonl <<'EOF'
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"local-test","version":"0"}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}
EOF
cd /tmp/mcp-test && cat init.jsonl | node /path/to/frontguard/packages/mcp/dist/index.js
```

Stdout should contain JSON-RPC `result` frames (the six read tools; `promote_baseline` and `accept_baseline` only when `FRONTGUARD_MCP_WRITES=1`). Stderr
should show `frontguard-mcp v… starting on stdio`. Published `npx -y
@frontguard/mcp@0.2.0` is the known before-state (empty stdout); verify against
your local `dist/index.js` build instead.

## License

MIT © Ravindra Kumar
