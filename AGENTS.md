# AGENTS.md

Instructions for coding agents working in this repository. People can use them too.
[CONTRIBUTING.md](CONTRIBUTING.md) covers setup and the pull-request checklist.

## Verify

Run `npm run verify` before you call work done. It runs the build, static checks and tests that
CI gates on, and stops at the first failure. A full run took about 106 s: build 16 s,
typecheck 18 s, lint 6 s, tests 67 s.

- `npm run verify` runs `npm run build`, then `npm run verify:static`, then `npm test`.
- `npm run verify:static` checks version sync, OpenAPI sync, design tokens, lint, typecheck and doc links.
  CI's `lint` job runs exactly this.
- CI also runs tests on Node 22, 24 and 26, the CLI e2e suite, the website in a real browser,
  bundle-size budgets and `npm audit`.
  See `.github/workflows/ci.yml`.
- CLI tests launch Chromium. Install it once with `npx playwright install --with-deps chromium`.

## Tests

- `npm test --workspace=packages/cli` runs the CLI suite plus `scripts/test/`, which checks repo
  structure, workflows and docs. Its coverage floors apply to full runs only.
- Every other workspace except `apps/demo` has a `test` script too, for example
  `npm test --workspace=apps/web` or `npm test --workspace=packages/cloud-api`.
- One file, from inside its package: `cd packages/cli && npx vitest run test/diff/pixel.test.ts`.
- Watch mode: `cd packages/cli && npx vitest`, or `npm run test:watch --workspace=apps/web`.
- CLI e2e needs a build first: `npm run build`, then `npm run test:e2e --workspace=packages/cli`.
- Website in a browser: `npm run build:web`, then `npm run test:browser --workspace=apps/web` (every
  page in both themes: accessibility, console errors, overflow; 30 s) and
  `npm run test:lighthouse --workspace=apps/web`. Both start the site themselves.
- Do not run `npx vitest` from the repository root. It skips each workspace's config and fails.
- `apps/web` tests import `src/routeTree.gen.ts`, which the web build generates. In a fresh clone,
  run `npm run build:web` before running them on their own.

## Where things are

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): package map, run flow and module tables.
- [DECISIONS.md](DECISIONS.md) and [docs/decisions/](docs/decisions/): decision logs and design records.
- [docs/README.md](docs/README.md): index of every maintained doc.

## MCP servers

`.mcp.json` offers two, with pinned versions. Your client asks before it starts them.

- `playwright`: a real browser, to look at the website, the report or the dashboard.
- `frontguard`: our own server, reading `frontguard-report/report.json`. Run `npm run build` first.

## Synced files

- `VERSION` is the release version. After changing it, run `npm run sync-version`.
  `npm run sync-version:check` fails on drift.
- `apps/web/public/openapi.json` is the API contract. `node scripts/sync-openapi.mjs` copies it
  to `packages/cloud-api/src/openapi.json`, and `npm run build` does the same.
  `npm run check:openapi` fails on drift.
- cloud-api tests cannot reach other computers. Stub `fetch`.
- After a change to runs, monitors or baselines in cloud-api, run `test/faults.test.ts` (every database, storage
  and sandbox call fails in turn), `test/liveness.test.ts` and `test/known-pages.test.ts` there.
  `test/integrations.test.ts` runs the four integrations against the real Worker.
- Colors, type and spacing are in `branding/tokens.css`. After changing it, run `npm run sync:tokens`.
  `npm run check:tokens` fails on drift, and on a color or spacing written by hand in a stylesheet
  that has a copy. [DESIGN.md](DESIGN.md) says how to use them.
- The GitHub Action is generated. Edit `packages/cli/action.template.yml` and
  `packages/cli/action-run.sh`, then run `node packages/cli/scripts/sync-root-action.mjs`.
- `packages/cloud-api/src/cli/` has copies of `utils/redact.ts`, `discovery/story-url.ts` and `discovery/page-names.ts`
  from `packages/cli/src`. Change them there and copy them. `test/page-addresses.test.ts` in cloud-api fails when they
  differ and prints the command.
- Model calls live in one file, `packages/cli/src/diff/ai-provider.ts` (default models, request
  shapes, schemas, retries). `@frontguard/playwright` bundles that file, so change it there, not in
  the plugin. After an AI change, run `npm run eval:ai --workspace=packages/cli -- --mock` (no key
  needed); with a provider key, drop `--mock` for a live score.

## Do not edit casually

- `docs/archive/` holds dated plans, logs and audits. Read it as history, never as current guidance.
- Change `scripts/release.sh` and `.github/workflows/release.yml` only as part of a release.
- `.agent/` is the maintainer's vendored design skill. Leave it as it is.

## Search

The root `.ignore` file hides `.agent/`, `docs/archive/`, the website's generated sample report and
old validation outputs from ripgrep and fd. Pass `--no-ignore` to search them.
