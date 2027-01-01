# @frontguard/playwright

## 0.3.0

### Breaking Changes

- Baselines have new names, with the test file, the test and the operating system in them, and those from 0.2.2 do not count. Before you upgrade, check that your tests pass. Then run them once with `FRONTGUARD_UPDATE=1` on each system that runs them, and delete the old files. A test that finds only an old file fails and says so. A missing baseline fails in CI.

### Minor Changes

- Raise minimum supported Node.js from 20 to 22 (`engines.node: ">=22"`).
- Adopt the CLI's unified AI transport, prompt, schema, taxonomy, `confidence`, `aiError` reporting, `allowFallback`, and diff overlay cropping/downscaling.
- Upgrade to `pixelmatch` 8 with 16×16 localized window guard (`windowMax`), CLI-parity `ssimOverride`, CI fail-closed missing-baseline handling (`missingBaseline`), and optional ARIA/JSON/Markdown text snapshots.
- Add `restoreAfter`, which puts the clock and `Math.random` back after a screenshot.

### Patch Changes

- `Date()` and `instanceof Date` work while the clock is frozen, masks stay in place on a scrolled page, blocked URLs leave the test's own mocks alone, and text snapshots with CRLF match.
- Prevent double-wrapping `FrozenDate` when `page.clock` is absent and tighten `waitForStable` frame-convergence tolerance.
- Normalize package metadata (`exports`, `repository`, `engines`).

## 0.2.2

### Patch Changes

- 3ef6b88: Production-close remediation release (0.2.1). Republishes npm artifacts with fixes from adversarial-fresh remediation PRs #73–#104 — config loader, MCP, Storybook, supply chain, docs hygiene, marketing claims. Patch semver; no breaking API changes.
- Upgrade the entire dependency stack to latest (majors included): TypeScript 6, ESLint 10, Zod 4, better-sqlite3 12, commander 15, jsdom 29, @types/node 26, React 19, Playwright 1.61, plus the minor/dev group and a security sweep (0 npm-audit advisories). No breaking change to the packages' public APIs; internal dependency bumps only.
