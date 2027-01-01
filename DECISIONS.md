# DECISIONS — Frontguard design adoption (TanStack)

Coordinator log for the autonomous design-adoption run. Append-only rationale.

## Setup facts (verified, not assumed)

- Repo: `/Users/ravindra/projects/frontguard`; coordinator runs in Orca worktree `completion` on branch `ravidsrk/completion`.
- Orca runtime: ready. Orchestration: working (stale Praxis tasks present, left untouched — no reset).
- GitHub: authenticated as `ravidsrk`, repo `github.com/ravidsrk/frontguard`.
- Worker CLIs present: `grok`, `codex`, `claude`.
- Design source: `DesignSync` built-in tool (NOT a `claude_design` MCP connector — that does not exist here). Project `1672c1a0-ad29-455b-8025-5d38a1d1728e` = "Frontguard branding project", type `PROJECT_TYPE_PROJECT`, owner Ravindra Kumar. Read access works after `/design-login` + account alignment.

## Directive corrections (the templated command was wrong about several things)

1. `__SOURCE_PATH__`/`__PRODUCT_NAME__`/`__POSITIONING__` arrived as literal unfilled placeholders. Resolved: source=`/Users/ravindra/projects/frontguard`, product=`frontguard`, positioning="AI-powered frontend visual regression testing for web teams" (from README; user did not override).
2. Directive assumed a `claude_design` MCP connector; reality is the built-in `DesignSync` tool. Design was initially 404 (wrong account); resolved by user.

## User-confirmed decisions (via AskUserQuestion)

- ADOPTION APPROACH: **Adopt the TanStack build.** Replace `apps/landing` (React/Vite SPA) and `apps/docs` (Next.js) with the design's TanStack Start + Cloudflare Workers implementation (`tanstack/` in the design project). Matches the design 1:1 and the user's CF/Workers stack defaults.
- MERGE POLICY: **Auto-merge to main.** Each PR that passes Codex review auto-merges to `main` (merge commit, commits preserved, branch deleted, worktree cleaned). User explicitly confirmed, satisfying the standing "confirm once before main" rule.
- DIRECTION (re-confirmed after probe): **Full TanStack migration.** Probe surfaced that the product already matches the design visually (landing is already amber/Space Grotesk/JetBrains Mono/shield/terminal) and the design build is content-LIGHTER than the product (12 design docs vs 37 real MDX articles; no tests/SEO in the design). User was shown this and still chose full migration: rebuild the site as the design's TanStack Start app on Cloudflare Workers, replacing apps/landing + apps/docs, PORTING the entire content floor (all 37 docs, 15 landing tests re-created, SEO/JSON-LD/sitemap/llms.txt, live GitHub stars, real marketing content) so nothing is lost. Aligns with the user's Workers-over-Pages stack default (current deploy is CF Pages; design moves to Workers).

## Coordinator execution decisions (autonomous, logged)

- DESIGN EXTRACTION: pull the design's `tanstack/` source verbatim via `DesignSync get_file` into the product as the new web app, rather than asking a worker to reimplement from a spec. Maximizes visual+feature fidelity and de-risks the relay.
- DECOMPOSITION: adoption target is ONE cohesive TanStack app, not 6 independent screens. Forcing per-screen parallel worktrees would just create merge conflicts in one app. So the build is structured as a small number of dependency-ordered, coherent PRs (foundation/app-scaffold first, then real-content fidelity per area, then old-app removal + CI/deploy), not artificial per-screen parallelism. Genuinely independent work (e.g. product probe vs design import) still runs in parallel.
- CONTENT FLOOR ("nothing lost"): the design's content is partly placeholder. Real product content (docs articles from `apps/docs`, changelog from `CHANGELOG.md`, pricing, comparisons, validation numbers) must be carried over so no existing capability/content is dropped.
- RELAY: @grok codes, @codex reviews the PR build-blind, @claude (coordinator) ships+merges+cleans. Reassign to coordinator only if a worker circuit-breaks (3 failures), as the directive permits.
- REVIEW MECHANISM: codex runs as `codex exec -s read-only -c approval_policy=never -c model_reasoning_effort=high` (sandboxed; the `--dangerously-bypass-approvals-and-sandbox` form was correctly blocked by the auto-mode classifier as unauthorized). Coordinator feeds codex the PR diff (lockfile excluded) + reference docs, codex returns a verdict, coordinator posts the `gh pr review`. Keeps cross-model independence without disabling the sandbox.

## Review adjudication log

- PR#64 (T-FOUNDATION), codex round-1 = FAIL. Sole blocking claim: `apps/web/src/router.tsx` exports `getRouter()` instead of the design extract's `createRouter()`, allegedly breaking the TanStack Start server-entry. INVESTIGATED and found to be a FALSE POSITIVE (build-blind reviewer reasoned from the stale 1.131 extract):
  1. Installed `@tanstack/react-start` is 1.168.26, not the extract's 1.131.7.
  2. Context7 (current official `react-start` docs) confirms the CURRENT convention IS `export function getRouter()` wrapping `createRouter` from `@tanstack/react-router` — exactly what grok wrote. `export function createRouter()` is the OLD 1.131 form.
  3. Runtime proof: coordinator ran `npm run dev`; workerd served SSR at HTTP 200 with the correct title, fonts, amber shield mark, nav, footer, and TanStack Start hydration markers. SSR via server-entry + getRouter works.
  Action: re-reviewed (round 2) with corrected facts + runtime evidence rather than bouncing correct code to grok (which would have broken the build against 1.168). Codex's valid secondary note (smoke test doesn't exercise the server-entry) is logged as a follow-up; coordinator's runtime SSR check compensates for foundation.

---

# DECISIONS — Adversarial production review (FRESH RUN, 2026-06-19)

New, independent coordinator run. Separate from the design-adoption log above; that log is not edited.

## Self-orientation (verified)

- REPO_ROOT: `/Users/ravindra/orca/workspaces/frontguard/frontguard` (Orca-managed worktree on branch `ravidsrk/frontguard`, HEAD `de1cd2f`). This is where the coordinator lives.
- Product: **frontguard** — AI-powered frontend visual regression testing. TS npm-workspaces monorepo. Real surfaces: `packages/cli` (CLI + AI vision pipeline), `packages/cloud-api` (Cloudflare Workers + D1 + R2), `packages/mcp`, `packages/playwright`, `packages/create-frontguard-plugin`, `apps/web` (CF Workers site), `apps/demo`, `integrations/{github-app,netlify,slack-app,vercel}`, `action.yml` (GitHub Action), `validation/` (external-repo harness). Node ≥18, changesets, husky + lint-staged + eslint.
- MAINTAINER (commit authorship for every worker commit): `Ravindra Kumar <ravidsrk@gmail.com>` (from repo git config).
- BASE for this run: NEW branch `ravidsrk/adversarial-fresh` cut from `origin/main` at HEAD (`de1cd2f`), pushed to origin. Per-finding branches `ravidsrk/<slug>` cut from and PR'd into BASE. BASE→main is a human meta-PR (out of scope).
- Infra: orca runtime ready; `gh` authed as `ravidsrk` (ssh, repo scope); `gitleaks` at `/opt/homebrew/bin/gitleaks`; orchestration RPC works.
- Other worktrees present (DO NOT disturb): `/Users/ravindra/projects/frontguard [main]`, `.../completion`, `.../new-landing`. Live worker terminals from MarketIntell are running — out of scope, untouched.

## FRESH-RUN handling

- Prior review docs (`docs/archive/adversarial-review.md`, `docs/archive/adversarial-v020-postship.md`, etc.) are OUT OF SCOPE: not read, not cited, not reused, not overwritten. This run's review reads the CODE from scratch → `docs/archive/adversarial-review-fresh.md`; ledger → `docs/arch-build-progress.md` (new). Orchestration global task queue holds stale Praxis/MarketIntell tasks — left untouched, NO reset. State is tracked by THIS run's task IDs + the ledger file, not the global queue.

## Launch flags / roles (autonomous defaults, recorded)

- Roles. PHASE 0: @claude REVIEWER (code-grounded findings) → @codex SKEPTIC (narrow/refute vs code) → freeze. PHASE 1: @grok codes fixes; @codex fresh build-blind reviews each PR; @claude integrator opens + merges. No agent reviews its own work.
- Worker launch: Codex `codex --full-auto`; Claude `claude` (auto/skip-permissions); Grok `grok` (auto). Effort: max/highest tier. Coordinator mode: manual orchestration loop (not `orchestration run`).
- Concurrency: machine already runs ~4 MarketIntell workers, so this run stays measured — Phase 0 sequential (1 reviewer, then 1 skeptic); Phase 1 starts at 1–2 parallel fix tasks across non-colliding files, scaled per wave. One in-flight task per hot file (review's collision map).
- Merges: real GitHub PRs into `ravidsrk/adversarial-fresh` via `gh pr merge --merge --delete-branch` (commits preserved, never squash). Merge ≠ deploy. Safety rails unconditional: testnet/staging/fixtures only; no real keys/prod/`terraform apply`/`wrangler deploy`/live env. Infra edits are code; applying them is OPS (recorded in docs/archive/arch-ops-actions.md, not executed).

## Worker-launch reality (CLI drift + classifier — adapted, recorded)

The directive's `codex --full-auto` does NOT exist in the installed codex (codex-cli 0.141.0); it errors `unexpected argument '--full-auto'`. The autonomous-equivalent forms (`--dangerously-bypass-approvals-and-sandbox`, `-s danger-full-access -a never`) are BLOCKED by the Claude Code auto-mode classifier that governs the coordinator's own actions (it refuses to launch/drive a no-sandbox/no-approval interactive agent). Same wall the prior design-adoption run hit. Resolution (proven pattern):
- @codex roles (P0-SKEPTIC, Phase-1 PR reviews) run via `codex exec -C <worktree> -s read-only -c approval_policy=never -c model_reasoning_effort=high -o <file>` invoked by the coordinator. Codex stays the INDEPENDENT model (cross-model adversarial check); it reads code + the diff and emits a verdict; the coordinator integrates the verdict (writes doc / posts `gh pr review`) and does git. read-only + approval-never is classifier-approved.
- @claude reviewer (P0-REVIEW) ran fine via orca `--agent claude` — fully autonomous, no coordinator keystroke-driving needed.
- @grok (Phase-1 coder) will run via orca `--agent grok` worker terminals (autonomous like the claude reviewer); coordinator only dispatches the task + does integration.
- @claude INTEGRATOR = the coordinator: opens PRs, merges, applies codex verdicts, does git/gh. Does not author fixes (grok) or judge them (codex). Roles preserved.
- This is an environment adaptation, not a scope change: the review/skeptic/fix/independent-review structure is intact.

## Review adjudication log (2026-06-19 adversarial-fresh)

- PR#80 (DM-2/DM-3), codex round-1: "migration FAIL — diff shows no migrate() runner change to apply MIGRATIONS via db.batch()". FALSE POSITIVE (build-blind): the migrate() runner already applies registered MIGRATIONS via `db.batch()` + ledger insert (landed in DM-1/PR#74, on BASE, so not in this diff); the datamodel diff registers `migration002CascadeTeamUsage` in `MIGRATIONS` (migrations/index.ts:242). Verified by reading BASE migrate.ts (batch at :81) + the diff. Not bounced. DM-3 + atomicity PASSED. Only the real DM-2 defect (deleteTeam leaks R2 prefixes for the team's runs) was sent to round 2.

- PR#84 (OPS-3) round-2, codex: "run-awaited FAIL — no executionCtx.waitUntil wrapper shown; processRun detached" + "durability-test FAIL". FALSE POSITIVE (build-blind), verified against source: `index.ts` builds `const processing = processRun(...).catch(...).finally(async () => { ... await recordDeadLetter(store, {...}) ... })` (:465-:474) and passes `processing` to `c.executionCtx.waitUntil(processing)` (:488). The waitUntil wrapper landed in REL-1/PR#73 (on BASE, hence not in this diff). Per spec, `.finally()` with an async callback delays `processing`'s resolution until the awaited `recordDeadLetter` settles, so the isolate stays alive until the dead-letter insert completes — durable. scheduler-awaited + no-regression PASSED. Not bounced (round 3 would risk breaking a correct fix); merged with the adjudication recorded. Pattern matches the DM-1 migration-runner and design-run getRouter build-blind false positives.

---

# DECISIONS — Production close run, 2026-06-20

New coordinator run to close out the remaining production-pending work. Separate from the
logs above; those are not edited. This run **transcribes** the frozen inventory
(`docs/archive/production-pending.md`) into a working ledger + Orca task DAG, then fixes in waves.
The ingest worker (this section's author) does inventory + ledger + task creation only — it
does **not** implement product fixes.

## Resolved setup facts (verified, not assumed)

- **REPO_ROOT (coordinator):** `/Users/ravindra/orca/workspaces/frontguard/pipefish` (Orca worktree on `ravidsrk/self-orientation-discovery`). The ingest worker runs in the sibling worktree `/Users/ravindra/orca/workspaces/frontguard/production-close-ingest` on branch `ravidsrk/production-close-ingest`. Both are linked worktrees of the same repo (`git@github.com:ravidsrk/frontguard.git`).
- **Orca repo selector for worker spawns:** `id:3c75b17b-a8ab-4eb4-a181-fb6cffa606bc` (registered repo path `/Users/ravindra/projects/frontguard`; the invoked Orca worktrees above are checkouts of it).
- **PRODUCT:** Frontguard — npm-distributed visual-regression CLI plus Cloudflare Workers cloud-api (D1, R2, Daytona renderer), MCP server, GitHub/Slack/Netlify/Vercel integrations; npm workspace monorepo.
- **STACK/commands:** `npm ci && npm run build && npm test` at root (fans out via `--workspaces --if-present`). Per-workspace scripts recorded from manifests:
  - `@frontguard/cli` — build `tsup`; test `vitest run --pool=forks --exclude='test/e2e/**'`; lint `eslint src/`
  - `@frontguard/cloud-api` — build `tsup src/index.ts --format esm --dts`; test `vitest run`; lint `eslint src/`
  - `@frontguard/mcp` — build `tsup`; test `vitest run`
  - `@frontguard/playwright` — build `tsup`; test `vitest run`
  - `create-frontguard-plugin` — build `tsc`; test `vitest run`
  - `frontguard-web` (`apps/web`) — build `vite build`; test `vitest run`; lint `eslint .`
  - `frontguard-demo` (`apps/demo`) — build `next build`
  - integrations (`github-app`, `netlify`, `slack-app`, `vercel`) — test `vitest run`
- **MAINTAINER for every commit:** `ravidsrk <ravidsrk@gmail.com>` (from repo git config; verified).
- **BASE:** `ravidsrk/production-close` at `fb8b599b0419ab83b2a901b24faf730b8f6b5217` — confirmed present locally and on origin (`git ls-remote --heads origin` matches). This run's ledger PR targets BASE; per-finding fix PRs (FIXING phase) cut from and merge into BASE. BASE→main is a human meta-PR (out of scope).
- **REVIEW_DOC:** `docs/archive/production-pending.md` (635 lines, compiled 2026-06-17 against `origin/main` @ `b472457`). Single canonical inventory; not re-audited.
- **Auxiliary acceptance specs:** `/Users/ravindra/orca/workspaces/frontguard/tang/.frontguard-audit/cluster-specs.json` (304 KB; `.frontguard-audit` absent from this worktree, this absolute path is the located copy). Provides `closes`/`touches`/`ops_needed`/`spec_markdown`/`verifier` per cluster.
- **Infra:** orchestration RPC works; `gh` authed as `ravidsrk`. **`gitleaks` is NOT installed** → use grep-based staged-diff secret scan before every commit and push.
- **Worker-launch policy (FIXING phase, recorded for the coordinator — not executed by ingest):** requested grok/codex/claude agents are installed. User requested `codex --full-auto`; installed codex reported as `0.140.0` (the prior 2026-06-19 run observed `0.141.0` and found `--full-auto` rejected by the auto-mode classifier). Policy: first prefer `codex --full-auto` for review terminals; if rejected, record the adaptation and fall back to `codex exec -s read-only -c approval_policy=never` for review. @grok codes; @codex reviews build-blind; @claude integrates/merges. No agent reviews its own work.
- **Existing dirty state:** `package-lock.json` was modified in the coordinator worktree before this run — left untouched / not reverted, and explicitly excluded from this run's commits.

## Safety rails (unconditional this run)

No `wrangler deploy`; no `migrate()` against staging/prod D1; no DNS edit; no `docker push`; no `scripts/release.sh` / `npm publish`; no `git tag v0` or `v0.2.1` push; no live Worker secrets; no marketplace submission. All such OPS actions are **appended to `docs/archive/arch-ops-actions.md`** (human-owned, NOT executed) — never run. Merges are GitHub PRs via `gh pr merge --merge --delete-branch` (commits preserved, never squash). Merge ≠ deploy.

## Ingest findings (transcription, not re-scope)

- **REVIEW_DOC ↔ cluster-specs cross-map (authoritative `closes`):** C1=[install-1,sb-2], C2=[docs-1,ci-3,install-7,docs-10], C3=[claim-4,dist-3,docs-2,install-6,claim-6,install-9], C4=[install-4,docker-1,docker-3,docs-3], C8=[int-3,docs-5,docs-6], C10=[sb-1,sb-3], C11=[supply-2,supply-6,install-13], C12=[mcp-3,mcp-6,mcp-8,mcp-10], C14=[claim-5,claim-7,claim-9,dist-11], C15=[docs-4,docs-7,docs-8,docs-9], C16=[val-5]. cluster-specs `sequence`: wave-1 parallel = C2,C4,C7,C16; wave-2 = C8,C14,C15; C1/C3/C10/C11/C12 in `needs_revision`.
- **LAYOUT DRIFT (must flag to fixers, NOT resolve here):** cluster-specs `touches` were authored against an `apps/landing/**` + `apps/docs/content/docs/**.mdx` (fumadocs) layout. Current BASE has **`apps/web/**` only** (single TanStack app; `apps/landing` and `apps/docs/content` do NOT exist in this worktree — the design-adoption migration replaced them). Live docs content is in `apps/web/src/lib/` + `apps/web/src/routes/`; `apps/web/src/routes/pricing.tsx` is the live pricing CTA. Stray `npx frontguard` snippets (A2/C2) live in `docs/*.md`, `CONTRIBUTING.md`, `docs/launch/*`, `docs/design-extract/tanstack/**`, and test fixtures — NOT in `apps/docs/content`. Fix workers must locate live equivalents; REVIEW_DOC acceptance (A2/A5 `rg 'npx frontguard[^/]'` → zero non-historical matches) still governs.
- **CLOSED / do-not-refix (per REVIEW_DOC "What already landed"):** not touched, not re-scoped, not ledgered as OPEN. Includes install-2, claim-5, cloud-1/4, sec-1/2, int-1, docker-3, cloud-9, ci-3, mcp-1/2/7, install-7. Where a CLOSED finding shares a cluster with OPEN ones (e.g. C2 carries CLOSED ci-3/install-7), the cluster task only re-verifies them.

## Decisions

- **One PR per cluster** (cluster-specs `estimated_pr_count` is 1 for every cluster in scope). MCP A3 (`mcp-3`) and A6 (`mcp-6`) merge into a single C12 PR (same cluster, same `packages/mcp/**` serialization) — matches "cluster if the doc/spec says so."
- **Hot-file serialization:** one in-flight task per hot file. Hot files = CLI config (C1), docs snippet sweep (C2), Storybook/render (C10), MCP (C12), cloud/API integration docs (C3), docs hygiene (C15), root README/marketing (C14), supply-chain/root manifests (C11), validation (C16). `apps/docs/.../cross-os-rendering.mdx` is shared by C4 and C15 → C4 first, C15 picks up leftovers (per cluster-specs wave order). int-7 (Slack-local SSRF, C8 residual) is independent of the integration-docs hot file.
- **OPS vs code split:** every Wave-B OPS / VERIFY_AT_SCALE item is human-owned and seeded into the ledger's OPS queue (and remains in `docs/archive/arch-ops-actions.md`), NOT created as a dispatchable fix task. Only code/doc tasks become Orca tasks this run.
- **Ledger:** `docs/archive/production-close-progress.md` (created this run) is the live coordinator ledger; `PHASE=FIXING` after this transcription commit. Orca task IDs are written into each ledger row's NOTE.

---

# Full product upgrade, 24 December 2026

Branch `claude/focused-darwin-4xg32e`. Issue numbers refer to [ISSUES.md](ISSUES.md).

## Versions held back or handled with care

| Item | Decision | Why |
|---|---|---|
| TypeScript 7 | Stay on 6.0.3 | typescript-eslint 8.77 supports TypeScript below 6.1 only. Forcing it would break linting |
| `@cloudflare/vite-plugin` 2 | Stay on 1.72 | Tried 2.2.3 with its codemod: build and dry-run deploy passed. It replaces the Wrangler config and deploy command with the new `cf` tool, which cannot be proved without the Cloudflare account, and `vite preview` still fails |
| Daytona SDK 2 | Upgraded, through its `v0` client | The old calls for snapshots, files and commands live there. No key to test the new ones. `DAYTONA_API_URL` no longer has any effect |
| Storybook | `~11.1`, not `^11` | The story reader is imported from an internal path that can move in a minor version |
| Hono 5, Playwright 1.66, jest-dom 8, openapi-parser 12 | Upgraded | No behaviour change found by the tests |
| Dependency overrides | All removed | A lock file resolved from nothing has one React and 0 known vulnerabilities |
| Node | CI and development on 26 (LTS); 22 and 24 still tested | `engines` stays at 22 or later so nobody is cut off |
| `release.yml` | Not touched | The repository rules allow changes only as part of a release |

## AI and MCP

- **No agent framework.** [AGENT_PLATFORM.md](AGENT_PLATFORM.md) has the comparison.
- **The Anthropic default stays `claude-sonnet-5-5` for now.** `claude-sonnet-5-6` is supported, but a default may change
  only when the eval shows it is as good, and that needs a provider key.
- **Effort is always sent**, at the level each default model used before, so quality does not change by surprise.
- **Gemini is told not to store requests.** New projects keep them by default, and they hold screenshots.
- **MCP moved to the 2026-07-28 protocol** with the official v2 SDK. Older clients still connect.

## Product

- **Telemetry sends nothing** unless someone opts in *and* sets `FRONTGUARD_TELEMETRY_ENDPOINT`. The old default address
  belonged to a service that does not exist.
- **0.3.0 keeps its date in the changelog**, with a note that it is not on npm, because the release script rejects a
  heading without one.
- **The unused `images/docs` folder (12.9 MB) was deleted.** Nothing linked to it. It is in git history.
- **Approvals per pull request (F-05) went to the roadmap.** The helper exists, but using it safely needs the branch
  and commit on every saved baseline, a promotion step and approval records. Half of that would pick wrong baselines.
- **The judge reads the top of a very tall page and says so** (`cropped`), instead of reporting it as an issue. A score
  should not drop because of our size limit.

## Design

- **Direction: the proofing booth.** Three were compared in [DESIGN.md](DESIGN.md). This one comes from the product:
  a photographer marks changes on a proof sheet with a red grease pencil. That ring is the one memorable element.
- **One token file** (`branding/tokens.css`), copied into the site, the report and the dashboard by a script, because
  they are served separately. A check fails on drift and on colors written by hand.
- **Archivo and JetBrains Mono, served by us.** One variable file covers every width and weight. The report carries a
  27 KB subset inside it, since it must open from a folder and load nothing from the internet.
- **Light and dark follow the system, with a switch on the site.** The report only follows the system: it is opened
  for minutes, and has no place to keep a setting.
- **The report's keys changed**: flip is `3`, fade moved to `4`, changed pixels to `5`, in the order of the buttons.
- **Tests that named old colours, fonts or wording were changed to the new ones.** None was removed or loosened.
- **Unused logo files were deleted.** They are in git history.
- **Competitor facts were checked again in December 2026** and corrected, with dates.

### The cloud dashboard uses the same design, and answers differently in four places

- **One look.** The dashboard and the hosted report take their colors from `branding/tokens.css` like the site and the CLI report. The font is served by the Worker itself, so no page asks Google for one.
- **"Meant to look like this?"** The run page and the page of one change ask the same question as the CLI report, in the same place.
- **No form that cannot work.** On a plan without monitoring, the "add a monitor" form is replaced by the reason and a link to the plans. It used to be shown and then refused.
- **A wrong alert limit is refused.** It used to become 0.05 without a word. Saving something else than what a person typed is worse than an error.
- **A first run can be accepted in the browser.** It has no differences to select, so the page offers to save the whole run. Before, only the API could.

### What the re-audit changed in the cloud code

- **Which run belongs to which baselines:** the named project, else the GitHub repository, else the address of the site.
  The last two never cross accounts. Previews that get a new address each time need a project id, and the READMEs say so.
- **A monitor never compares with a regression.** It uses the last check a person accepted, else the last one that passed.
- **A monitor's baseline is chosen per page:** approved first, then the newest check that passed with a picture of that page,
  then a check in which only other pages could not be compared. Checks compared with something rejected later do not count.
  This also goes for baselines of the monitor's project.
- **An installation of the Vercel integration that arrives without a `state` asks the person first**, because nothing else
  shows that they started it.
- **A member on the Free plan uses their own quota until they name a team** or one of its projects. The dashboard figure follows
  the same rule, and a refused run names the teams that can be used.
- **A monitor without a project counts on the best paid team its owner owns,** then the oldest, else on the owner. It never
  counts on a team the owner merely belongs to: that team did not ask for it, and the monitor would stop when their pool is empty.
- **Which picture is a monitor's baseline is recorded, not derived.** Working it out from reviews gave a new bug in three
  audits in a row, because reviews disappear with runs and reviewers. Each picture stores what it was compared with and
  the last answer about it. A picture is out while its answer is no, or while it has none and the one it was compared with
  is out, so an answer can be changed. A randomized test compares both stores with a simple model.
- **The step that can fail comes first.** Images go before rows, an alert before its usage is counted, and a reservation is
  undone on failure. The price is that a deletion can answer 503 and has to be repeated.
- **After a no, a page of a monitor needs a yes until it looks as before.** A small bug shows again at the next check,
  passes under the limit and would become the baseline by itself, so the no lasted one interval. Alert limits do not
  change. Taking an approval back counts as a no. These pages have a table of their own, because a check without a
  difference leaves no picture, and history can be deleted.
- **A refused page without another baseline is not compared until somebody saves a picture,** and the dashboard says so.
  Taking one by itself would make the refused picture the baseline.
- **The review gate comes before an answer is saved,** so a yes that cannot count is never stored.
- **With several previews for one commit, the first is tested and the check names the setting.** Guessing the right project
  would be wrong without a word.
- **Answers to single pictures are the source of truth for reviews.** An answer to a whole run is stored as an answer to
  each difference, and a review only records an act on the whole run.
- **Only the newest check of a commit waits for a preview.** Before a worker starts or ends a waiting check it asks GitHub
  for its state, because the key-value store can be a minute behind. A new base branch starts a check again only while it
  waits.
- **Without a project or repository, a page is its whole path.** With one, the folder is part of the address, because
  previews live in folders that change, such as `/pr-7/`.
- **The API says how a run ended, and the integrations show it.** Each of them used to work it out, and they disagreed.
- **A subscription that arrives after its team is gone is cancelled only if this installation started it.** A random id in
  the database says so, and it stays when the address changes. Another installation may use the same Stripe account.
  Refunds are made by hand.
- **A hash that starts with `#/` or `#!/` is part of the page.** Any other hash is a place in the page and is dropped.
  Older baselines stay with the page they show.
- **A page with a baseline is checked until someone prunes it.** Discovery can add pages and never remove them. Only
  `discover.exclude` and `prune-baselines` can. A page that vanished used to make a run pass.
- **An error page becomes a baseline only by an explicit `status` on its route.** Pruning trusts a 404 or 410, never a
  failure to load, and removes nothing when every page answers 404.
- **`/` stands for the address that was given**, with its file name, its query and a page behind the hash. Its baseline is
  named after what the address has below its folder, so two addresses never share one. Other paths are used as they are
  written. The command line and the service follow one table of cases (`page-addresses.json`). A path that is too long
  for the name of its baseline is refused, because it could never be compared.
- **A secret in an address is only used to open the page.** It never becomes part of a name, because names of baselines are
  committed to git. The service has to store it for its monitors and runs.
- **The service uses the command line's own code for page names and secrets.** It has copies, because its container image is
  built from one package. A test fails when they differ.
- **Two pages are open per core, from 4 to 8, and fewer when memory is short.** Measured on 4 cores: 13 to 38% faster than
  always 4, no clear gain on a busy machine, and no pixel differed in any run. The fixed wait of 500 ms for a quiet
  network stays, because a shorter one could make shots flaky.
- **A run counts as started only when everything it needs has been read.** Before that a retry is safe. After it, the
  clean-up fails and refunds the run, because a second try would pay for the sandbox twice.
- **A deletion goes: images, subscription, records.** If Stripe fails, the images are gone, the team stays, and the request
  can be sent again.
- **An unknown `projectId` is refused.** Guessing would hide a typo.
- **Only people who may review a run now can block it.** Someone who left the team could otherwise block it for good.
- **Monitor runs are deleted after the shortest retention of any plan**, once the history no longer lists them.
- **One test runs the real command line in an empty folder.** Every other test replaces the sandbox, and that hid that the
  first run could not work at all.
- **Ignored regions belong to a project or a site.** Old ones keep working on every site of their owner, so nobody loses one.
- **A Netlify check that runs out of time stays pending**, with a link, instead of being an error. It waits 10 minutes, not 2.
- **A last failed payment sets the plan to Free but keeps the subscription id**, because the subscription may still exist at
  Stripe and a second one would charge the team twice.
- **Use per member starts at migration 011.** Earlier runs of the month are not guessed.
- **Tests that asserted these bugs were changed** (personal use for a paid team, a small change shown as "No visual changes").

### What it changed in the report and on the website

- **Single-letter keys can be switched off**, in the list of keys, because speech input can press them by accident.
- **The report scrolls as a page when there is little height** (a phone on its side, 200% zoom). A fixed frame left 16 px for
  the picture.
- **An answer belongs to one picture.** The report used to remember it for any picture with the same numbers.

### What it changed in the command line

- **The second look keeps a page from failing, but never hides the change.** It used to turn a small difference into "matches
  its baseline". Limits were tried first: judging every spot instead of the average of the page still let 11 of 1350 changed
  digits pass, because a 6 that becomes an 8 in 13 px text is one pixel, the same as noise. So a page that is a little over
  the limit and looks the same is now listed as a small change. It does not fail, as before.
- **Only the comparison decides whether a page fails.** It says so with `looksSame`. Code after it must not work that out again
  from the percentage. The pipeline did, and that undid the rule above.
- **Edits that pixelmatch takes for smoothed edges are listed too.** Of 900 one-character edits, 62 showed as 0% changed.
  Where the shape changed they count like any other pixel, and otherwise they are listed and never fail. The price is that
  text drawn a fraction of a pixel to the side is listed. It was before in 448 of 462 cases.
- **`init --ci` writes one workflow per app at the top of the repository**, named after the folder of the app, because GitHub
  reads workflows only there.
- **`--docker` mounts the whole repository**, because the baselines are in its `.git` folder.
- **`project` is a setting, not a guess from the folder.** A guess would have moved everybody's baselines. Saving over another
  folder's baselines stops instead.
- **A failed accessibility check finishes the run**, because one broken label should not hide every visual change.
- **A page that is cut at `maxHeight` is named, and does not fail the run.** Failing would break projects that set the limit
  on purpose.
- **Letters with colored edges are judged channel by channel.** Ubuntu smooths letters by the red, green and blue part of a pixel. One
  share for all three missed every recolored link there. Text that moves by a part of a pixel also changes two or three times as many pixels,
  so when red and blue moved both ways and no color was replaced, the limit for one spot is counted on brightness. Turning colored edges off
  in the browser would have been simpler, but it would have changed every saved baseline, and the Playwright plugin does not start the browser.
- **Tests run without `CI`.** GitHub sets it, and Frontguard is stricter then. A test about that sets it itself.
- **A color step in a flat area is a change.** The tolerance of pixelmatch is for smoothed edges, and flat areas have none.
  It fails a page only when no image encoder makes one like it: 16 levels or more, or a sharp border and at least 1000
  pixels in one color. Smaller steps and thin strokes are listed. Four Chromium builds drew the same page with identical
  bytes, and text moved by up to 0.3 px gave no recolored pixel. A corner radius that grows on a pale card is still not
  seen: a rule for it would also list harmless differences of rendering.
- **Skipping pages is opt-in (`onlyChanged`).** Seven audits each found a way for a changed page to be skipped, such as
  classes that Tailwind collects from other files, or addresses made at run time. Reading code cannot prove that a page is
  unaffected, and a visual test that passes a broken page is worse than a slow one. This changes the default on purpose:
  `smartRender: true` is not read as a wish to skip, because `init` wrote it for everybody. For those who opt in, only
  what is harmless in every framework is listed, and everything else checks every page.
- **A path in `baseUrl` is where the app lives.** A route is joined to it, and one that already starts with it stays.
- **Lazy images load through `loading="eager"`, not a scroll,** because a scroll starts things on the page.
- **Parts that fade in when a visitor scrolls to them are shown without a scroll.** They were blank in the picture, and a
  change in them passed. The first try scrolled to them. That started counters and loaded content, so healthy pages failed
  at random, it closed menus that `actions` had opened, and it took 10 s on a long list. Now an animation of the browser
  shows each of them, which leaves the page and its styles alone (one with `!important` is overruled for the picture). Nothing
  says which parts a scroll shows. Guesses from their styles left cards with a hover style and texts over a picture blank. So
  it is measured: a part is shown unless it would cover more than half of a text or picture that a visitor sees, or of a part
  before it. That leaves out menus, dialogs and other slides. Also not shown: what is in something `fixed`, and what a style
  shows under the pointer, with the focus or in a state such as ticked, selected or open, nor a mark in a control: a shown tick
  would say what is not so. Hidden texts that keep their room, such as an empty error line, can show. They
  do in every picture, so nothing changes at random.
- **The answer of the cloud sandbox is judged in one place, `expected-pages.ts`, against what was asked for.** Code before it may
  fail without reporting it. A lost baseline is never replaced by itself, because the page can be broken by then.
- **A cloud run that fails as a whole blocks the pull request once the project has baselines.** GitHub lets a required check pass
  on `neutral`, so an outage would have let any change through. A first run stays `neutral`.
- **Each baseline stores the commit it was first saved from.** All branches share one set of baselines, so a page that is new in
  one pull request is not there in the others. A 404 is excused only with proof that an unmerged branch added the page: a page
  file that is new there, in an app whose file names are its addresses, saved later than the first set, from a clean tree, on a
  branch that is not the default one, with no commit here touching the files of that branch. Every doubt is an error with a note,
  because a false error costs a look and a false pass hides a lost page.
- **Names of pages never contain a login.** Old names with one are not read any more, so that the password does not stay in use.
- **An accessibility audit that did not finish only warns, also with `failOnViolation`.** This is how the option is documented, and
  failing would break the CI of projects with slow pages. The terminal and `report.json` say that the audit is missing.
- **Prune does not trust an app that lost most of its pages.** Another project can answer at the same address, so a person confirms.
- **Chromium falls back to no sandbox instead of failing**, because Docker and Ubuntu 23.10 and later often forbid it.
- **A rejected page without an approved picture fails its monitor**, because a check that passes hides that nobody watches the page.
- **When the GitHub App cannot start a run, the check says `action_required`**, which blocks a required check. Two cases stay
  `neutral`: the App has no key yet, and no preview was reported, because a change to the docs often has none.
- **An approval saves only what the person chose.** A picture that was compared with nothing needs its own yes, because
  accepting a difference elsewhere says nothing about it.
- **The GitHub App checks the config of a pull request but never uses its settings**, so a pull request cannot loosen its own check.
- **An approval does not turn the GitHub check green.** The person runs it again, which compares with the new baselines.
- **A page is new once.** Whether a page is new was worked out from the baselines that happened to exist, so every way to lose one
  let a broken page pass. The Cloud API now keeps a list of known pages, and one function decides. The cost: a page that was removed
  and comes back needs a yes.
- **The data of a project belongs to its team.** When an owner or member erases their account, it goes to the other owner who joined
  first. Nobody starts to pay by this: a monitor of a team on the free plan is turned off, and its
  channels hear why.
- **Alert state is kept for each channel**, because one record for a monitor cannot say who was told. An incident is recorded before
  it is opened, so that it can always be closed.
- **A Stripe event says when to look, not what is true.** The Worker reads the subscription and saves that. No answer means 503, and
  Stripe sends the event again. A key that may not read subscriptions falls back to the order of the event times, which can still
  end on the wrong plan after "cancel and buy again". With two paid subscriptions the older one counts, and the log names the other.
- **A refused run says what it is about.** Only a problem with the settings is told to the author of a pull request. A problem with
  the account goes to the log of the integration, because checks are public.
- **Media queries are in `em`**, because larger browser text needs the same room as a smaller screen. In px, the wide layout stayed
  and cut its text.
- **Free text wins over a login where both are possible.** A login is recognised only where an address can have one. Before a port or
  a host name with a dot the text stays, after `user:` the secret goes. A redaction that is too greedy hid real changes of a text.
- **Pages of routers in code are never excused by themselves**, because code cannot prove that a dynamic route or a CMS did not serve
  the page before. The ways out are `routes`, `discover.exclude` and `--confirm-gone`.
- **A check that failed as a whole is identified by its step**, not by its text or exit code, because logs hold times, ids and paths.
  Failures without a step count as one problem: a missed change of the cause is better than an alert at every check.
- **Incidents of stopped monitors are closed by the cron tick too**, because no check of such a monitor would try again.
- **A subscription that takes the place of one that ended brings its own plan.**
- **One function decides by a page's name whether `discover.exclude` leaves it out**, for crawls, route files, missing pages, prune and
  advice. A page that a run compares is never called left out and never pruned for that reason. A pattern with signs of a regular
  expression is one, any other with `*` is a glob, and what was left out before stays left out.
- **`discover.exclude` alone does not change how pages are found.** Only `startUrl` starts a crawl. It never applies to pages listed under
  `routes`, because somebody chose those one by one.
- **A comparison with a design is a result of its own kind.** It never fails a run, is never a baseline and never goes to an AI model.
- **Logins of known addresses are removed as literal text.** Very short or common passwords only as part of the address, because
  removing a word such as "test" everywhere would hide real output.
- **A team that has paid is deleted only when Stripe shows its subscriptions.** A deletion that has to be tried again is better than a
  charge that nobody can stop.
- **An alert about the stop of a monitor is marked as such**, because no later check can end it.
- **A refusal about the account can name a `setting`**, for a problem that the author of the settings can also solve.
- **A fixed picture for monitors is a setting, off by default.** Today a check that passes with a small change becomes what the next
  check is compared with, so slow drift never alerts. `FRONTGUARD_MONITOR_FIXED_BASELINE=1` compares with the last accepted picture, or
  else with the oldest one kept. Pages that change on purpose then ask for a yes more often, so the owner of the installation decides.
  History clean-up keeps the picture that the active setting compares with.
- **Prune treats stories like pages**: what the config leaves out for good loses its baseline, with the reason in the dry run. Stories with
  `frontguard.skip` keep theirs, because a skip is often meant for a while.
- **What a role may destroy is never more than what it may decide.** Deleting a project needs an admin or owner, and deleting the run
  behind baselines needs the right to review them. No setting brings the old behaviour back, because it let a member remove what only a
  reviewer may change.
- **An admin may still cancel the subscription of the team.** Admins manage billing, as the API says, and subscribing again undoes it.
  Deleting the team, which nothing undoes, stays with the owner.
- **What the channels have to hear is saved with the result.** One outbox for checks and stops, delivered by the cron tick with 8 tries in
  about 21 hours, so no failure after a check can lose an alert. Only the newest message is kept, because a late one about an old state is
  worse than none. Resend knows its key for 24 hours, so no email comes twice. Slack has no such key and can get a message twice when only
  the answer is lost.
- **One function stops a monitor.** `stopMonitor` changes the monitor, its history and the message to send in one batch, and the cron tick
  sends the message, so no failure in between leaves a monitor off in silence. The end of a plan is told too, once, and has no setting:
  somebody who thinks that a page is watched has to know when it is not. That monitor stays on and goes on by itself when the plan is
  back. The first cron tick after a plan ends notes it, and the next one tells the channels. A monitor whose next check (last check, change or
  resume, plus interval) was due more than two days before that first tick gets no message, so that a deploy does not write to people who left long ago.
- **A check may speak only while it has its lease.** A stop, a pause and a resume take the lease, so one rule holds for every late result.
  A stop ends with a pause, or with a check that began after the plan came back or after a resume. Such a monitor is due at the next tick.
- **A config removes only baselines of the kind that it compares.** Prune reads the other configs in the folder. What they name (their
  `routes`, or stories that only they compare) stays, even with `--confirm-gone`. What they could only find by themselves goes with it. Stories that no config there compares need `--confirm-gone`, because the config that saved them may have a
  name that Frontguard does not know. Reading another config runs its code, as `--config` does.
- **One function names the state of the baselines branch** (`packages/cli/src/storage/baseline-state.ts`), and every command uses it: one
  answer to "is origin newer, older, different, unknown?" in full, shallow and one-branch clones.
- **One function names the remote of the baselines**: `origin`, else the only remote, else the one that the baselines branch
  follows, else the one with the newest baselines and commits of this project, else the one that main follows, else that of the current branch. The current branch comes last,
  because it can follow a fork without baselines, and the answer must not change with the branch. Another remote with
  baselines is a hint and never a refusal, because it can belong to another project (a template, a design system).
- **Frontguard knows its own files by name and content**, so a report in a folder that git does not ignore is not taken for unsaved work, and
  no other config has to be read for that.
- **A new address is a new site for its monitor.** Its own pictures, known pages and open problems belong to the old one. Pictures approved
  for the project still count, because a person decided on them. An address that differs only in a secret is the same site.
- **A resume is followed by a check at once**, because a pause closed the incident and nobody knows how the page looks by now.
- **"Not checked" is not a result.** The pages of the dashboard and `notChecked` in the API say when the stored result is out of date.
- **A setting that cannot be read is not a missing setting.** An integration tries again a little and then starts no run. Only a real "not
  found" means the defaults.
- **Without a check on GitHub no run starts.** A missing required check blocks the merge, which is safer than a result that nobody sees. The
  app tries again every 5 minutes for 24 hours, while the pull request is open on the same commit.
- **A monitor skipped for minutes is due as soon as there are minutes**, like one whose plan is back. While they are used up it has one entry
  in its history per interval, not one per tick.
- **One cron tick stays below 1,000 D1 queries**, a tenth of what Workers Paid allows by default (December 2026). Its four jobs share one invocation, so nothing may send a query for
  each monitor or account, and work for each item has a limit per tick. `test/tick-queries.test.ts` checks the total. The service
  still needs Workers Paid, because the free plan gives a scheduled round only 10 ms of CPU time.
- **A begun GitHub check is written down first and removed last.** The sweep goes on with the same id, so repeating it is safe.
- **Screenshots on a run page stay lazy.** Browsers do not wait for pictures when they print, so the paper names what is missing, and not
  every picture is loaded on every visit.
- **A report can only replace the baseline that it shows.** Anything else needs a new run, because nobody has compared the two.
- **A crawled page is called and opened as the app links it.** `/docs` and `/docs/` are one page with one baseline file, so the name of an
  existing baseline stays, and the page is still opened as linked. Nothing is guessed from what the other address answers.
- **We count each statement of a D1 batch** against our ceiling of 1,000 for one call, although D1 counts a batch as one query. The worst
  cron tick is at about 920, so another job in it needs a budget of its own.
- **Deleting a project or team hides it at once, and the cron removes its runs.** The request must not grow with the number of runs.
- **One lost monitor check is tried again quietly, the second in a row is an error.** A Worker also ends when Cloudflare updates it.
- **A verified GitHub address belongs to the account that showed it last**, so invitations and warnings reach the right person. Addresses
  that somebody typed into a monitor's alerts stay as they are.
- **A deleted run blocks the change when there is, or may be, a baseline.** Otherwise anybody who may delete a run could get around a
  required check.
- **An erasure keeps the GitHub checks that still wait for a result**, for at most 24 hours: repository, commit, installation and result,
  and nothing about the person.
- **`former_names` is kept only so that an erasure can find earlier addresses and logins.** It goes with the account.
- **`neutral` never replaces a result.** GitHub looks only at the newest check, so a check without a comparison blocks when the commit
  already has a result or a block. The earlier checks are read from GitHub, not from KV. If they cannot be read, the check stays open.
- **In a merge queue the GitHub App carries results over and does not test.** Queue commits usually have no preview. The check covers
  every pull request ahead in the queue, because GitHub can merge them as one group. Anything unknown blocks.
- **A 404 from Stripe is not an ended subscription.** Stripe also says 404 for the wrong mode or account.
- **An erasure looks for images a second time after 30 minutes.** A lock cannot stop a Worker that dies between storing an image and
  checking the lock.
- **`/docs` and `/docs/` are one page in every command.** They share one baseline file, so anything that compares names compares both forms.
  A page that no link leads to any more is opened in the other form when the app answers 404 for its name.
- **A page of more than 50,000 px is captured only down to `maxHeight`.** All other pages are captured whole and cropped, as before, so no
  existing baseline changes.
- **The manifest keeps how a page was opened (`lastSlash`), when its name does not say it.** `--routes` gets a name from a report, and some
  servers answer the wrong form with their start page and 200. So for a page that no link and no config gives, Frontguard reads the start
  page and both forms, and opens the other form when only that one is a page of its own. An earlier version refused to save when the picture
  equalled the saved start page. That missed a changed start page, and refused pages that are meant to look like it.
- **A test compares the limits in `openapi.json` with the zod schemas.** Limits were kept in both by hand, and 6 of 13 requests differed.
- **An erasure that has not ended after an hour counts as given up.** The account can store results again, because a Worker that died, or a
  database that was away at that moment, would have left it closed for good. No erasure takes that long.
- **An account erasure asks Stripe before it deletes images.** It stops when a subscription cannot be cancelled, as far as Stripe tells
  without cancelling it.
- **A run deleted while running is not judged.** Its images were not stored, so its results say nothing. It blocks only when there is, or
  may be, a baseline, like a queued run.
- **Of two checks of a commit, the one that ends last looks at the other.** So the order in which they end does not decide whether a
  failure is seen.
- **Answers to single changes are saved together, once each change has one.** A no to one page is about that page, and a no to the run is
  about all of it. Approving a whole run leaves out what another reviewer rejected, and says so.
- **Every review answer is about one page.** An answer to a whole run is stored as an answer to each of its pages. The newest answer of each
  person counts, only while they may review. Any no that counts rejects the page; without one, a yes accepts it. Run-level reviews are a
  record for people and no rule reads them: two lists that had to be merged gave a new bug in several audits.
- **A yes replaces the person's own no, also when another reviewer's no still blocks the page.** It is stored as a yes. Otherwise two people
  who rejected the same page would wait for each other for good. The team activity records it as `baseline.rejection_withdrawn`.
- **A yes to several pages counts for those that nobody else rejects.** The dashboard refused it as a whole, so two people could block each other.
- **A change whose new screenshot was not stored needs no answer and cannot be accepted.** Only a new run can help. A no to it is kept.
- **Alerts link to the run**, because only its owner may open a monitor.
- **Requests for monitors and teams refuse fields that do not exist; `POST /v1/run` ignores them.** People type the first, and a mistyped
  alert channel means no alert. Integrations send the second, and one that is older or newer than the API must not block every check.
- **The name of a page has its letters, and the file of its baseline has their codes.** People read names in reports and write them in the config, so `/製品` is
  better there than `/%E8%A3%BD…`. Signs that cannot be seen stay encoded. Files need names that every system takes and that differ. Older files are
  found through the manifest and move with the next save, so nobody has to save everything again.
- **Page names in the cloud database are not rewritten.** The Worker brings them into one spelling when it reads them, because SQL cannot decode them and an
  older Worker can still write the other spelling during a deploy.
- **Two names with one file: the manifest decides whose picture it is, and a save is refused.** A hash in every file name would have moved every baseline of every project.
- **Paper always shows a shot side by side.** A slider on paper hides half of the new screenshot.
- **The result of a page says what it is. Its stored pictures only say what can be shown and saved.** Before, a missing difference picture turned a change into a new
  page. `picturesOfRun` decides this in one place for the API, the run page, the viewer and the answers.
- **A saved page stays saved until somebody rejects it**, also when whoever accepted it leaves. Before it is saved, their yes stops counting,
  like their no.
- **When a monitor stops, lost access to its project is named before a missing plan**, because a new plan would not bring that monitor back.
- **A config that compares stories never falls back to the pages of the app.** When the list of stories cannot be read, or is empty, the run
  and the save stop with exit 2. Before, the pages of the app were checked in their place, and could pass while no story was opened.
- **Every page typed in `--routes` that the config does not list can be opened with or without a last slash**, whatever its baseline is
  called and also before it has one. A report shows only the name, so people type either form.
- **A page listed in `routes` is opened as listed. When it is not there, and its baseline shows the page with the other form, that form is
  opened.** "Not there" means 404, 410 or the start page. If both forms are pages of their own, the listed one counts.
- **A model on this computer needs no key.** Its server ignores the key, and asking for `FRONTGUARD_OPENAI_KEY` looks like a request for a paid one.
- **A redaction that fails saves nothing**, and a selector in `redactSensitive` that the browser cannot read is an error. Both were passed over without a word, and a
  secret in a saved text stays in the history of git.
- **The page of a run shows what was compared, not what is saved now.** A baseline with the key of the new picture is the copy that an approval made.
- **A run stops when the search for pages fails.** It went on with `/` and the pages that have a baseline, so it could pass while new pages were
  never opened. `update-baselines` already stopped there. A server that fails on its start page also stops the run now, with the reason.
- **The crawl waits for a quiet page before it reads links**: half a second without requests on the start page, a tenth on others, with a limit of `pageTimeout` and 10 seconds. An address that kept a page loading gets two seconds on the next pages, and none after three such pages. Apps can have one address for all of their data, so an address that answers counts as slow once. It makes
  a crawl of 50 pages about 5 seconds longer. Reading at once was faster, but missed menus that a script draws. A site whose only page is the start page gets a line that says so.
- **Dashboard pages are not stored by the browser, but a page that answers a form is**: Back then shows the refused form with what was typed, and never sends it again. An approval that
  counts for a part of the pages now leads to the page of the run instead of answering the form itself.
- **Pictures are stored with their width and height** (two empty columns in migration 011): the run page then keeps the exact room for each one. Frames of one height were tried and left short screenshots in a large black box.
- **Frontguard waits after the `actions` of a route** until the page has loaded what they started, up to `pageTimeout`. If the last step waits, only pictures and frames are waited for after it, so configs that already say what to wait for keep their speed. An error page they lead to
  fails the check, like an error on the first load. Asking people to add a wait step was not enough: without it, a change passed unseen.
- **A run or check that got no sandbox costs nothing.** A server without a key for sandboxes still counts its runs, so that limits also hold there.
- **A route that names a mode the config does not have stops the run** with a config error. It was compared without any settings, so a dark mode with a typo showed light pages and passed. A single `mode` can be a new name on purpose, because it keeps two entries of one path apart, so only a name that is nearly one of the config is refused there.
- **The size budget of the library entry is 250,000 bytes**, 5,000 more than before. It is there to notice a dependency that gets bundled, and none was: the entry grew to 245,583 bytes by checks and messages.
- **Changed pages are compared on up to four threads.** 24 changed pages took 10.7 s instead of 39.3 s on 4 cores. Skipping the slow steps for pages far over their limit was the other way, but reports would then show fewer details. The first three run on the main thread, and all of them do when no thread can start.
- **The runs of a GitHub repository are kept under the name of its first run**, found by GitHub's id of the repository (table `repositories`, migration 011). Moving all rows to a new name at a rename event was the other way, but an event can get lost, and a new repository can take the old name.
- **With a saved login (`auth.storageState`), the search for pages does not open links that log out**, such as `/logout`. The server ends the session, so every picture after that shows the login page, and saving them made the next run pass. Names alone are not enough, so the first four pages are opened twice more at that time, as a new visitor with the saved login and as one without, and once more with the saved login after the search. After the search a visitor without the login opens the page at the same time. What counts is what only the login has: its address, its links and a way to log out, which are the same in every language. When one of them is left, the login works. When none is, the page has no link that the visitor does not get, and something of the visitor's page came, it has ended; the address of the login page or a password field that came says so too. Not when the visitor stays on the page and is offered a login there, and this page offers none: then the last link of its own went by itself, such as that of an unread message. A page that visitors can open too may draw its menu from what the app saved in the browser, so after such a page the check goes on to the first one that they cannot open. The first four and the last four pages are kept for this, and of those between the first one that only the login has a link to. When the server itself sends a way to log out, a page that is closed now or leads to an ordinary one is no sign, such as that of another team or a checkout without a cart. It has to be so three times in a row. Words such as "Sign in" only decide for pages on which the login has no links of its own, because a title such as "Fix login on Safari" has them too. An app that keeps its address and its menu, and only says that the session has ended, is not noticed. Addresses count without their language. All looks at a page wait equally long, or a slow app would seem to have lost its login. That costs about ten page loads beside the search, and up to 28 where the login changes nothing. Names of links and login fields were tried first and failed both ways: a welcome page with a button was missed, and a list of last visited pages stopped a good run. `sign-off` is not in the list, because it often is an approval. Pages in `routes` are always opened.
- **The search for pages does not follow links that delete by their name**, such as `/items/7/delete`. Older apps act on a link, and a run emptied a list. Without a login, an address needs an id or a query for this, because `/docs/api/delete` is a page of docs. Articles such as `/blog/2024/delete-old-files` are followed. In doubt a link is not, because the run names it then, and nothing brings back what it deletes. A page that has a baseline is still checked. Links with other effects cannot be told apart, so the docs say to exclude them.
- **A hosted run counts a page without a baseline that led to another site as not compared**, such as a preview behind the login of its host. A monitor took that login as its first baseline and passed for ever. `www`, `https`, and the same path at a new domain are the same site. Once somebody has said yes to such a picture, it is compared like any other.
- **Several Netlify sites or Vercel projects of one repository need a `projectId` each**, as the apps of the GitHub App do. Taking the site name into the identity would have moved the baselines of everybody who has one site, and renaming a site would lose them.

### What audit 69 changed

- The covers of `ignore` rectangles and `maskRegions` become popovers when a dialog or popover is open. Only the browser's top layer is above a dialog. On other pages they stay plain boxes, so their pictures do not change. The popover is in a shadow root, because a page's own styles for `[popover]` made it smaller or see-through.
- The plugin waits up to 5 seconds for web fonts before it measures an element it cuts out itself. Playwright waits for them too, but after the measuring.
- A history that cannot be written is a warning of `frontguard monitor`, not an error: the alert matters more than the record.
- The monitor page shows the partly checked pages under its heading. There, on the run page and in the short report three are named and the others open on a click. A check on GitHub names ten.

### What audit 68 changed in the hosted service

- A page that was checked only in part does not fail a run, but the verdict, the run page, the monitor page, the report and the messages name it. For a few hours `POST /v1/run` and the GitHub App also took `maxHeight` and `viewportHeight`. That is gone again: a monitor of the same project compares with the baselines of its runs, so a picture of another height would fail every check, and approving one side breaks the other. It needs a setting of the project that runs and monitors share.
- Joining a team closes the person's other invitations up to the role they now have. One with a higher role stays, because the first may have been a mistake. Closed invitations count as accepted and are no longer deleted, so that a member who opens one hears that they are in the team.

### What audit 68 changed in the Playwright plugin

On a page that is wider than the screen of a phone, or that grows to the left, the plugin cuts an element from a picture of the whole page. For that picture Chromium makes its window as large as the page, so dialogs, tab bars and other parts that stay on the screen move. They, and right-to-left windows that have one, are now taken from what the screen shows:

- On phones that is Playwright's own picture of the window, cut to the element.
- On right-to-left pages Playwright's picture misses a part, so the plugin asks Chromium directly. That picture has one pixel for each of the page, also on sharp screens. Asking for more made Chromium lose the size of the phone.
- What is larger than the screen is compared only where it shows, and a warning says so.

