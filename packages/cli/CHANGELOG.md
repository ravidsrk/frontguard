# Changelog

## 0.3.0

### Breaking Changes

- `update-baselines` and `run --update-baselines` need `--confirm-baselines`. Without it they end with exit code 2 and save nothing.
- `--threshold` takes a ratio, as the config does: write `--threshold 0.01` for 1%. Values above 1 still count as percentages, with a warning. `--threshold 1` is 100%, as it was in 0.2.2, although its help said "percentage". A run warns from 0.5 on.
- A page without a baseline fails the run with exit code 1. Save the baselines before the first run in CI.

### Minor Changes

- Raise minimum supported Node.js from 20 to 22 (`engines.node: ">=22"`).
- Add named capture modes (`modes` in `frontguard.config.ts`) with mode-keyed baselines and full propagation across reporters, uploads, accessibility audits, and aged-ignore reporting.
- Add `frontguard review`, `frontguard prune-baselines`, `frontguard ignores`, `frontguard guide`, optional text snapshots, horizontal overflow reporting, and CLI OTLP tracing.
- Add `ai.maxCalls` / `maxOutputTokens` / `timeoutMs`, `aiUsage`, `FRONTGUARD_DEBUG_AI=1`, `eval:ai`, unified BYOK AI transport (`gpt-6-luna` / `claude-sonnet-5-5` / `gemini-3.5-flash-lite`), and opt-in `allowFallback`.
- Add `-v/--viewports`, `-b/--browsers`, `--all-routes`, and `--docker` to `frontguard update-baselines`, and collect LCP & CLS in the performance budgets plugin.
- Add the Action input `comment-key` (`FRONTGUARD_COMMENT_KEY`) for several jobs on one pull request, and `perfBudgetFailed`, `fingerprintCheck` and `accessibilityIncomplete` in the JSON report.

### Patch Changes

- Smart filter: find pages in route groups, behind parameters and under nested layouts, compare with the pull request's target branch, and check every page when a change cannot be traced.
- Discovery: keep folders such as `docs/api`, read Remix and SvelteKit names as the framework does, and skip linked pages that answer 400 or higher. New pages that a run now finds need a baseline.
- Baselines: no git hooks, any git language, and safe parallel updates.
- Fix verification captures the page as the run did, and says why a fix could not be verified.
- `--docker` reaches `localhost` of the host from the config file. Misspelled flag values exit 2, and unknown settings are named. `doctor` checks the browser revision and accepts `OPENAI_API_KEY` and `ANTHROPIC_API_KEY`.
- Remove the images of earlier runs from the report folder.
- Upgrade to `pixelmatch` 8 (with 16×16 localized window guard), pin Playwright to `1.66.1`, update `@daytona/sdk` to `2.19` and `better-sqlite3` to `13.2`, clearing all npm audit advisories.
- Fix `frontguard monitor` URL validation and abortable polling, `perf-budgets` DCL calculation, `fingerprint` Ladle/Histoire runner tracking, `PluginManager.runHook('onError')`, SQLite `fix-patterns` candidate recording, `doctor` broken-config diagnostics, strict CLI/config validation, lazy `guide` chunking, and GitHub Action / Dockerfiles.

## 0.2.3 (unreleased — superseded by 0.3.0)

### Patch Changes

- Correct the accessibility and performance plugin recipes; warn when obsolete
  or unknown accessibility options would otherwise be silently ignored.
- Harden baseline lifecycle, exit semantics, Action integration, reporter
  composition, telemetry privacy, and public documentation for the next OSS
  beta release.
- Pin the renderer to Playwright `1.64.1` and align the Docker and Daytona
  browser images. Review baseline changes when adopting a new renderer.
- Fix Daytona sandbox cleanup and CSS uploads using the SDK's typed API.
- Update the optional native SQLite driver to `13.0.3`; verify existing fix
  pattern files remain readable and writable after the upgrade.

## 0.2.2

### Patch Changes

- 3ef6b88: Production-close remediation release (0.2.1). Republishes npm artifacts with fixes from adversarial-fresh remediation PRs #73–#104 — config loader, MCP, Storybook, supply chain, docs hygiene, marketing claims. Patch semver; no breaking API changes.
- Upgrade the entire dependency stack to latest (majors included): TypeScript 6, ESLint 10, Zod 4, better-sqlite3 12, commander 15, jsdom 29, @types/node 26, React 19, Playwright 1.61, plus the minor/dev group and a security sweep (0 npm-audit advisories). No breaking change to the packages' public APIs; internal dependency bumps only.

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-01-01

### Added

- **CLI** — `frontguard init` and `frontguard run` commands with proper flow control (no `process.exit()`, return exit codes)
- **Route discovery** — auto-crawl, filesystem detection (Next.js, Nuxt, SvelteKit, Astro, Remix), and manual configuration
- **Multi-browser capture** — Chromium, Firefox, and WebKit via Playwright with configurable viewport height
- **Visual comparison** — pixel-level diffing via pixelmatch with configurable thresholds, standardized 0–100 diff percentage
- **AI analysis** — BYOK support for OpenAI and Anthropic vision models with unified 0–1 confidence scale
- **Smart rendering** — dependency graph for selective page re-rendering with batched `Promise.allSettled` concurrency
- **Git baselines** — orphan branch storage for baseline screenshots with worktree-based implementation
- **GitHub Action** — `frontguard@v1` for CI integration
- **Preview URL detection** — auto-detect Vercel, Netlify, Cloudflare Pages, Railway, and Render
- **PR comments** — automatic diff reports posted to pull requests (broken image placeholders fixed)
- **Multiple viewports** — responsive regression testing at configurable sizes
- **Animation handling** — automatic CSS injection to disable transitions
- **Auth support** — cookie-based and header-based authentication for protected pages
- **Ignore regions** — mask dynamic content via CSS selectors or pixel coordinates
- **Plugin architecture** — 6 lifecycle hooks (`beforeDiscover`, `afterDiscover`, `afterRender`, `afterCompare`, `afterRun`, `onError`) with error isolation and ordering
- **Figma plugin** — design-to-code comparison with Figma API integration, design token extraction
- **Performance budgets plugin** — bundle size checks, LCP/FID/CLS thresholds, budget violation reporting
- **Monitoring plugin** — production visual monitoring with uptime checks, latency tracking, alerting
- **Validation framework** — synthetic (10 cases) and real-world PR validation scripts for AI accuracy benchmarking
- **Documentation site** — VitePress with 10 pages covering setup, configuration, plugins, and API

### Security

- **Shell injection prevention** — all `execSync`/`execFile` calls use parameterized arguments, no string interpolation
- **Path traversal guards** — route paths and filenames sanitized before filesystem access
- **API key redaction** — `redact()` utility strips keys from logs, URLs, and nested objects (12 tests)
- **XSS protection** — `escapeHtml()` applied consistently to all user content in HTML reports
- **No module-level side effects** — CLI wrapped in `main()` function, `program.parseAsync()` called from bin entry only

### Performance & Memory

- **Injectable storage** — `BaselineStorage` accepted via config parameter for pipeline stage isolation
- **Concurrent comparison** — batched `Promise.allSettled` with configurable concurrency for pixel diff stage
- **Concurrent AI analysis** — `Promise.allSettled` with concurrency limit (3) for AI analysis stage
- **Buffer release** — screenshot buffers released after HTML report writes, not held for pipeline lifetime
- **Browser pool reuse** — cached Playwright browser launches across rendering calls
- **Playwright lazy import** — module-level cache variable for crawler's Playwright import
- **AI image downscaling** — `downscaleForAI()` resizes screenshots to ≤800px wide before API calls

### Testing

- **395 tests** across 26 test files covering 27 source files
- **AI vision tests** — 31 tests with mocked fetch for API calls, retries, JSON parsing, error handling
- **Crawler tests** — 27 tests for BFS crawl, canonicalization, depth/route limits, filtering
- **Playwright tests** — 20 tests for screenshot capture, viewport handling, ignore rules
- **Plugin tests** — 62 tests across 3 plugins (perf-budgets 19, figma 17, monitor 11, core 15)
- **Reporter tests** — 48 tests across 4 reporters (console 15, html 12, github-pr 12, json 9)
- **Storage tests** — 17 tests for git-orphan init, read/write, worktree cleanup, sanitization
- **Utility tests** — 43 tests across 4 utils (redact 12, preview-url 12, logger 12, retry 7)
- **E2E pipeline tests** — 5 integration tests for full discover → render → diff → report pipeline

### Fixed

- **Dirty working tree guard** — `git status --porcelain` check before orphan branch creation
- **Worktree implementation** — `createOrphanViaWorktree()` rewritten to use `git worktree add/remove` properly
- **Dead code removal** — dead `reflog` try/catch removed from git-orphan
- **Config schema** — `discover.startUrl` changed to `z.string().min(1)` to accept paths
- **Remote existence check** — `git remote get-url origin` fast-check before diff operations
- **Route deduplication** — extracted `discoverOrFallback()` shared function
- **HTML report images** — eliminated base64 embedding, images written as separate PNGs with relative refs
