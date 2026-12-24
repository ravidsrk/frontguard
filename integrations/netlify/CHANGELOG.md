# @frontguard/netlify-plugin

## Unreleased

- `failBuild` never stopped a deploy, because the plugin runs when the deploy is already live. It now
  fails the plugin and sets the commit status `frontguard/netlify` on GitHub, which a branch protection
  rule can require. `GITHUB_TOKEN` needs permission to write commit statuses.
- A `changed` result, a difference under the threshold, is a warning and no longer a regression.
- Links open the run in the dashboard. The report link of the API needs an API key.

## 0.3.0

### Minor Changes

- Raise minimum supported Node.js from 20 to 22 (`engines.node: ">=22"`).
- Support `projectId` / `FRONTGUARD_PROJECT_ID` and forward `github` PR metadata to `POST /v1/run`.

### Patch Changes

- Count `'error'`, `'pass'`, and `'unchanged'` statuses accurately in summaries and resolve relative `reportUrl` links against `apiUrl`.
- Normalize package metadata (`repository`).

## 0.2.2

### Patch Changes

- 3ef6b88: Production-close remediation release (0.2.1). Republishes npm artifacts with fixes from adversarial-fresh remediation PRs #73–#104 — config loader, MCP, Storybook, supply chain, docs hygiene, marketing claims. Patch semver; no breaking API changes.
- Upgrade the entire dependency stack to latest (majors included): TypeScript 6, ESLint 10, Zod 4, better-sqlite3 12, commander 15, jsdom 29, @types/node 26, React 19, Playwright 1.61, plus the minor/dev group and a security sweep (0 npm-audit advisories). No breaking change to the packages' public APIs; internal dependency bumps only.
