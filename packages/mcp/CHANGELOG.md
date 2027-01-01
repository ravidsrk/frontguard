# @frontguard/mcp

## 0.3.0

### Breaking Changes

- `promote_baseline` and `accept_baseline` exist only with `FRONTGUARD_MCP_WRITES=1`.

### Minor Changes

- Raise minimum supported Node.js from 20 to 22 (`engines.node: ">=22"`).
- Support both `2025-11-25` and `2026-07-28` MCP protocol versions, MCP Registry `server.json`, tool annotations, and opt-in write tools (`FRONTGUARD_MCP_WRITES=1`).
- Bound `list_regressions` and `list_horizontal_overflow` with `limit`/`cursor`/`total`/`count`/`nextCursor`, accept `pr_id: "latest"`, and return `staticCheck`/`rendered: false`/`nextStep` on `verify_css_patch` and `approvalRecorded`/`screenshotsPromoted`/`reviewedRoutes` on `promote_baseline`.

### Patch Changes

- Add `verified?: boolean` to `get_suggested_fix` cloud output schema, include `LICENSE`, fix `npx -p @frontguard/cli frontguard update-baselines --confirm-baselines` hints, and normalize package metadata.

## 0.2.2

### Patch Changes

- 3ef6b88: Production-close remediation release (0.2.1). Republishes npm artifacts with fixes from adversarial-fresh remediation PRs #73–#104 — config loader, MCP, Storybook, supply chain, docs hygiene, marketing claims. Patch semver; no breaking API changes.
- Upgrade the entire dependency stack to latest (majors included): TypeScript 6, ESLint 10, Zod 4, better-sqlite3 12, commander 15, jsdom 29, @types/node 26, React 19, Playwright 1.61, plus the minor/dev group and a security sweep (0 npm-audit advisories). No breaking change to the packages' public APIs; internal dependency bumps only.
