# Issues

Every issue found in the December 2026 audit. Evidence was collected at commit 4d3dadf. The cloud API
and the GitHub App, Slack and Vercel integrations are not deployed, so their severity means "if
deployed as it is".

Status is **Open**, **Fixed** or **Blocked** (with the step needed).

## Visuals and UX

| ID | Where | Problem | Evidence | Severity | Status |
| --- | --- | --- | --- | --- | --- |
| V-01 | apps/web/src/styles.css :root; packages/cli/src/report/assets/report.css | Near-black with one amber accent on every screen. The generic look the brief rules out | before screenshots, all 49 routes | high | Fixed |
| V-02 | all pages | Sections share one rhythm: heading left, thin rules, much empty space. Nothing marks the most important thing on a page | home, pricing, comparisons at 1440 | high | Fixed |
| V-03 | home | The page never shows a whole run. Eight real screenshots exist and one is used | home at 1440 | medium | Fixed |
| V-04 | home hero | No install command near the main action; it is one screen down | home at 375 and 1440 | medium | Fixed |
| V-05 | home at 375 | About 13,200 px tall | home at 375 | medium | Fixed |
| V-06 | all pages | One theme only. A light system theme is ignored | __root.tsx theme-color, color-scheme: dark | medium | Fixed |
| V-07 | Nav.tsx, CopyButton.tsx, .fg-link, summary, docs lists, report controls | Touch targets under 44 px on phones: 24, 32, 34, 36, 38 and 40 px | touch-target scan at 375, 48 routes | medium | Fixed |
| V-08 | home steps, dashboard bulk bar | Decorative step numbers and right-hand panels that differ in height, leaving holes beside step 3 | home at 1440 | low | Fixed |
| V-09 | comparisons | Yes/partly/no shown only as a full, half or empty shield; hard to scan and not explained until after the table | comparisons at 1440 | medium | Fixed |
| V-10 | report at 375 | Title, reason, modes and a slider take half of the first screen before the picture | sample report at 375 | medium | Fixed |
| V-11 | report rail | Shortcuts hidden in a closed details in the footer; no `?` key, no undo, no count of decided shots | report.js | medium | Fixed |
| V-12 | report .areas-layer b | Label contrast below 4.5:1 | axe on /sample-report | medium | Fixed |
| V-13 | report .notice (sample banner) | Content outside a landmark | axe on /sample-report | low | Fixed |
| V-14 | cloud-api/src/dashboard/render.ts | Shield emoji as logo, emoji and arrows as icons, inline styles, all-caps labels, different fonts from the site | dashboard source | medium | Fixed |
| V-15 | cloud-api/src/report-html.ts | A third visual style: blue-black, uppercase labels, emoji | report-html source | medium | Fixed |
| V-16 | cloud-api/src/dashboard/render.ts renderDiffViewer | Ignore regions can be painted only with a mouse: no touch, no keyboard | mousedown/mousemove handlers | medium | Fixed |
| V-17 | cloud-api/src/dashboard/render.ts | Delete monitor and delete mask act at once, without a question | form posts to /delete | medium | Fixed |
| V-18 | cloud-api/src/routes/dashboard.ts | Form errors are shown to people as raw JSON | c.json in form handlers | high | Fixed |
| V-19 | cloud-api/src/dashboard/render.ts | The create form is offered on plans that cannot create monitors; sending it answers 402 JSON | plan gate in POST /monitors | medium | Fixed |
| V-20 | web, report, dashboard | Tokens are copied by hand in three places and have drifted (muted text #a89f94, #8c847a) | three :root blocks | medium | Fixed |
| V-21 | apps/demo | Fixture app has its own unrelated look; check it is readable and has no console errors | apps/demo | low | Fixed |
| V-22 | apps/web/vite.config.ts | In a production build, dark sections on a light page had dark text: the build rewrote light-dark() | home page from the built site | high | Fixed |
| V-23 | report | The layout jumped while the script loaded (layout shift 0.67), and the first glide began before the pictures were there | Lighthouse on the sample report | medium | Fixed |

## Website and SEO

| ID | Where | Problem | Evidence | Severity | Status |
| --- | --- | --- | --- | --- | --- |
| W-01 | apps/web/src/routes/docs.tsx:53, docs/$.tsx:55 | Two canonical URLs and duplicate JSON-LD on all 37 docs pages | rendered HTML | high | Fixed |
| W-02 | apps/web/package.json preview | `npm run preview` answers 500 on every page: the Cloudflare plugin loads only for build | curl of vite preview | medium | Fixed |
| W-03 | __root.tsx | Fonts come from Google: a request to a third party on each visit, render-blocking, and a wider CSP | link tags, CSP | medium | Fixed |
| W-04 | generate-sitemap.mjs | Lists a redirect (/docs), omits /privacy /terms /status, one hardcoded date, fixed count of 37 | sitemap.xml | medium | Fixed |
| W-05 | /docs/ | Two 307 redirects in a row | curl | low | Fixed |
| W-06 | docs titles and descriptions | 11 descriptions over 160 characters, 5 thin, 'Overview' title says nothing | rendered HTML | low | Fixed |
| W-07 | lib/seo.ts | No alt text for the social image | source | low | Fixed |
| W-08 | apps/web/public/images/docs | 15 unused pictures, 12.9 MB, deployed; the reason in CONTRIBUTING.md is wrong | 0 references in the repo and in all published READMEs | medium | Fixed |
| W-09 | apps/web/public/logo-*.webp and others | Unused small files, 7.9 KB | 0 references | low | Fixed |
| W-10 | comparisons/-data.ts | 12 cells out of date (MCP at Argos, Percy, Chromatic; Argos $0.003; Percy $0.036; pictures in pull requests; BackstopJS --docker) | vendor pages, 24 Dec 2026 | high | Fixed |
| W-11 | README.md, llms-full.txt, docs/research.md | The same outdated competitor claims | vendor pages | medium | Fixed |
| W-12 | wrangler.jsonc | compatibility_date is June 2026 | file | low | Fixed |

## Docs and copy

| ID | Where | Problem | Evidence | Severity | Status |
| --- | --- | --- | --- | --- | --- |
| D-01 | agents.md, llms-full.txt, skills/mcp.md, docs-content.ts:1355,2235, mcp/README.md | Say cloud approval does not promote screenshots. It does | index.ts approve route | high | Fixed |
| D-02 | llms-full.txt:112,176,201 | CI recipe uploads a hidden folder, so the artifact is empty | upload-artifact README | high | Fixed |
| D-03 | docs-content.ts:1600-1605; perf-budgets.ts | `tbt` is a guess from domContentLoaded; lcp and cls are called estimates but are measured; `fid` is never checked | plugin source | high | Fixed |
| D-04 | docs-content.ts:1370, mcp/README.md:11 | Say the server is in the MCP Registry. It is not | registry search: 0 results | high | Fixed |
| D-05 | README.md:415, docs/telemetry.md | The default telemetry host does not exist | NXDOMAIN | medium | Fixed |
| D-06 | .env.example | Claims to be complete; 20+ variables missing; says to copy to .env, which nothing loads | env reads in source | medium | Fixed |
| D-07 | docs-content.ts:457 | `review` without --confirm-baselines does not ask, it exits 2 | review-command.ts | medium | Fixed |
| D-08 | docs-content.ts playwright/api, playwright/README.md | `expectVisual` is documented nowhere | src/index.ts:1 | medium | Fixed |
| D-09 | playwright/README.md:10 | Installs 0.2.2 and documents 0.3.0 | 0.2.2 index.d.ts | medium | Fixed |
| D-10 | docs-content.ts:847,894,895,917,952,968,995 | Text that goes stale at release is not behind NPM_IS_BEHIND | source | medium | Fixed |
| D-11 | docs | FRONTGUARD_AI_MAX_CALLS, FIGMA_ACCESS_TOKEN and the other variables have no page | source | medium | Fixed |
| D-12 | docs-content.ts:563+ | Per-page settings and four global settings are missing | core/config.ts:258-277 | medium | Fixed |
| D-13 | docs | Figma and text snapshot plugins have no page | plugins/index | medium | Fixed |
| D-14 | docs-content.ts:1019,1078,1090,1101 | `init --ci` requirements and branches are described wrongly | templates/ | medium | Fixed |
| D-15 | playwright/README.md:213, cli/README.md:248 | Selector choice described wrongly | visual-test.ts:710 | low | Fixed |
| D-16 | playwright/package.json:4 | Description claims AI decides | file | low | Fixed |
| D-17 | SECURITY.md | No 0.3.x row; puts an API in scope that is not deployed | file | medium | Fixed |
| D-18 | README.md:329,362, cli --help, skills/ci.md | `smartFilter` is not a setting; `smartRender` is | config.ts | medium | Fixed |
| D-19 | llms.txt, llms-full.txt | Drift from the docs in 7 places; nothing keeps them in step | file | medium | Fixed |
| D-20 | skills/frontguard, guide.ts | Options and deny list are behind the code | css-parser.ts:870 | low | Fixed |
| D-21 | docs/ROADMAP.md, README.md:327 | Contradict themselves about #293 and #306 | files | low | Fixed |
| D-22 | docs/telemetry.md:14,100, cli/README.md:269 | Trace list and version are old | pipeline-run.ts:636,774 | low | Fixed |
| D-23 | integrations/*/README.md | Say listings are in review; there are none | ROADMAP:265 | low | Fixed |
| D-24 | CHANGELOG.md:47 | Dates 0.3.0 and lists it as published; npm has 0.2.2 | npm view | medium | Fixed |
| D-25 | accessibility docs, cli/README.md:226 | Do not say that a violation also blocks review and update-baselines | README:311 | low | Fixed |
| D-26 | docs-content.ts:509-550 | Flags missing from the commands page | cli/index.ts | low | Fixed |
| D-27 | docs-content.ts:658 | 30 s cap of `wait` is not mentioned | route-actions.ts:44 | low | Fixed |
| D-28 | docs-content.ts:2092 | Which API endpoints are open is described wrongly | index.ts | low | Fixed |
| D-29 | .well-known/mcp.json, mcp/server.json | Example uses cloud placeholders; FRONTGUARD_MCP_WRITES missing | files | low | Fixed |
| D-30 | README.md:366 | Calls MCP pre-release and a main way to use the product | README:22 | low | Fixed |
| D-31 | docs examples | Action versions differ between pages and the generated workflow | files | low | Fixed |
| D-32 | docs/launch-readiness.md, launch-announcement.md:57 | Superseded file outside the archive; 'A 8-tweet' | files | low | Fixed |

## Cloud API and integrations

| ID | Where | Problem | Evidence | Severity | Status |
| --- | --- | --- | --- | --- | --- |
| C-01 | cloud-api/src/index.ts:716 | Runs execute in waitUntil, which ends after 30 s; runs stay queued for good | Cloudflare docs | high | Fixed |
| C-02 | alerts/index.ts:224 | Every Slack alert fails on Workers: redirect 'error' is not valid there | workerd test | high | Fixed |
| C-03 | scheduler.ts, alerts/index.ts | Alert de-duplication is never reset, so a second outage is silent | test: 1, 0, 0 alerts | high | Fixed |
| C-04 | github-callback.ts:30, scheduler.ts | Routes that errored count as success | test: 9 errors gives success | high | Fixed |
| C-05 | vercel/src/webhook.ts | Production deployments are tested: reads the wrong field | test and Vercel docs | high | Fixed |
| C-06 | integrations github, slack, vercel | Paid users cannot run: no team id is sent | test: 400 | high | Fixed |
| C-07 | github-app/src/handler.ts | Check stays in progress for ever when no run starts | code path | high | Fixed |
| C-08 | github-app, index.ts | Repository config is fetched, sent and dropped | test | high | Fixed |
| C-09 | netlify/index.js:66 | failBuild in onSuccess cannot fail a build; README says it does | netlify/build source | high | Fixed |
| C-10 | db/d1-store.ts applyStripeEvent, routes/billing.ts:190, routes/teams.ts:199 | Subscription identity ignored: wrong plan, double billing, charges after deletion | test | high | Fixed |
| C-11 | db/d1-store.ts:1223 | Float error skips due monitors | test: 6666 of 10000 | medium | Fixed |
| C-12 | scheduler.ts resolveMonitorBaseline | Baseline lost after 20 errors; a broken page becomes the baseline | test | medium | Fixed |
| C-13 | review-policy.ts:248 | A run can be approved before it finishes | test: 200 | medium | Fixed |
| C-14 | routes/dashboard.ts:636 | Accepting every diff one by one never promotes the baseline | code path | medium | Fixed |
| C-15 | teams/invite-email.ts:27 | Emailed invites cannot be accepted from the link | code path | medium | Fixed |
| C-16 | db/masks.ts | Ignore regions are stored and never applied | code path | medium | Fixed |
| C-17 | slack-app/src/handler.ts | Runs over 20 s never get their result posted | code path | medium | Fixed |
| C-18 | slack-app, vercel | All tenants spend the operator's API key | code path | medium | Fixed |
| C-19 | slack-app/manifest.yml | Missing scope app_mentions:read | Slack docs | medium | Fixed |
| C-20 | alerts/index.ts | PagerDuty and Slack size limits exceeded; errors titled as regressions; no resolve event | test: 1983 of 255 characters | medium | Fixed |
| C-21 | storage/screenshots.ts:55 | /a-b and /a/b share a key and overwrite each other | test | medium | Fixed |
| C-22 | github-callback.ts, report-html.ts | Report links need a bearer header; report pictures 404; Approve and Reject cannot run, and Reject only pretends | code path | medium | Fixed |
| C-23 | routes/teams.ts | Plan of a new owner is not synced; an owner cannot be removed | test | medium | Fixed |
| C-24 | index.ts /v1/reports/:id | A failed run answers 202 for ever | test | medium | Fixed |
| C-25 | routes/keys, teams, vercel, billing | Malformed JSON gives a 500; no app.onError | test | medium | Fixed |
| C-26 | docker-entrypoint.sh, db/migrate.ts | Upgrading a self-hosted image never migrates; monitors never run there | code path | medium | Fixed |
| C-27 | daytona-runner.ts:7 | Installs a CLI version that is not on npm; install exit code ignored | npm view | medium | Fixed |
| C-28 | processor.ts | Runs that time out are not metered | code path | medium | Fixed |
| C-29 | index.ts approve, routes/dashboard.ts | Approvals outside the team route leave no audit trail | code path | medium | Fixed |
| C-30 | dashboard/render.ts | Failed and queued runs shown as 'clean'; Failing ignores errors | test | medium | Fixed |
| C-31 | vercel/vercel.json | Deployment config cannot serve the handler | file layout | medium | Fixed |
| C-32 | slack-app/src/slack-api.ts | Escapes that Slack does not decode | Slack docs | low | Fixed |
| C-33 | db/schema.sql | Indexes missing on 9 looked-up columns | EXPLAIN: SCAN | low | Fixed |
| C-34 | db/d1-store.ts:1614 | Project baseline loads all runs without a limit | code path | low | Fixed |
| C-35 | openapi.json | 7 routes are missing | route list | low | Fixed |
| C-36 | routes/keys.ts | Any prefix of a key id revokes the first match | code path | low | Fixed |
| C-37 | github-app, vercel | Failed callbacks are swallowed without a log | code path | low | Fixed |
| C-38 | run request schema | ai.provider takes any string | schema | low | Fixed |
| C-39 | index.ts | Quota is not given back when createRun throws | code path | low | Fixed |
| C-40 | routes/teams.ts | Accepting an invite is not atomic and skips the member limit | code path | low | Fixed |
| C-41 | scheduler.ts | Three monitors per tick for the whole platform; disabled monitors are not announced | code path | low | Fixed |
| C-42 | stores | Unbounded lists and N+1 queries | code path | low | Fixed |
| C-43 | github-app manifest | 'Re-run' on GitHub does nothing | handler | low | Fixed |
| C-44 | github-app bootstrap | Scans every repository, first 100 only, inside the webhook request | code path | low | Fixed |
| C-45 | github-app/src/handler.ts | 55 duplicated lines; two events can start two runs | source | low | Fixed |
| C-46 | vercel/src/webhook.ts | Retries after 5 minutes are refused | source | low | Fixed |
| C-47 | daytona-runner.ts | Browser may not match the CLI; firefox and webkit accepted but not installed | source | low | Fixed |
| C-48 | daytona-runner.ts seedBaselineOrphanBranch | git add -A in the home folder, errors swallowed | source | low | Fixed |
| C-49 | eraseAccount | A failed batch can leave the account locked | source | low | Fixed |
| C-50 | billing/stripe.ts | No Stripe-Version, no Idempotency-Key on checkout | source | low | Fixed |
| C-51 | cloud-api/{dashboard,pricing,cloud-landing} | 1851 lines of pages that nothing serves | 0 references | low | Fixed |
| C-52 | routes/dashboard.ts, render.ts viewer | Missing run shows the login page; the viewer moves on even if accept or reject failed | source | medium | Fixed |
| C-53 | scheduler, otel, github-callback | Regressions counted in three ways | source | low | Fixed |
| C-54 | dashboard header | 'Account' only restarts the GitHub login | source | low | Fixed |

## AI and agents

| ID | Where | Problem | Evidence | Severity | Status |
| --- | --- | --- | --- | --- | --- |
| A-01 | packages/mcp/src/index.ts | Claims MCP 2026-07-28, but a client that requires it cannot connect | ERA_NEGOTIATION_FAILED | high | Fixed |
| A-02 | packages/mcp | SDK v1 is supported only until about 27 January 2027 | SDK README | high | Fixed |
| A-03 | ai-provider.ts | schema_enforcement_failed is not handled | Anthropic docs | medium | Fixed |
| A-04 | ai-provider.ts | Reasoning effort is left to each vendor's default, which changes between models | vendor docs | medium | Fixed |
| A-05 | ai-provider.ts | New Gemini projects store requests, so screenshots, unless told not to | Gemini changelog 26 Oct 2026 | high | Fixed |
| A-06 | ai-provider.ts maxImage* | Tall phone screenshots are sent at about half size and lose detail; what is cropped off is never looked at | vendor image limits | medium | Fixed |
| A-07 | ai-provider.ts DEFAULT_AI_MODELS | claude-sonnet-5-5 is superseded at the same price | Anthropic models page | low | Blocked: ready in code; tried without a key, only the mock eval can run. Run the --compare command in AGENT_PLATFORM.md with an Anthropic key, then change DEFAULT_AI_MODELS |
| A-08 | ai-provider.ts | Gemini schema field is the older form | v1beta discovery document | low | Blocked: the field in use is not marked deprecated and still documented for JavaScript; the newer one cannot be proved without a live call. With a Gemini key: replace responseMimeType and responseJsonSchema by responseFormat.text and run eval:ai --provider gemini |
| A-09 | AGENT_PLATFORM.md | No record of why there is no agent framework | missing | low | Fixed |

## CLI, Playwright plugin and MCP

Paths without a package are under packages/cli/src.

| ID | Where | Problem | Evidence | Severity | Status |
| --- | --- | --- | --- | --- | --- |
| K-01 | graph/resolver.ts getRouteCandidates | Smart filter skips pages whose own source changed: route groups, dynamic segments, nested layouts | CLI audit item 1 | high | Fixed |
| K-02 | graph/resolver.ts getChangedPaths | Changed-file set is incomplete: strategies are exclusive, only origin/main is tried, Sass files ignored | CLI audit item 2 | high | Fixed |
| K-03 | core/pipeline-run.ts | Plugins keep the old baseUrl after a preview URL or beforeDiscover changes it | CLI audit item 3 | medium | Fixed |
| K-04 | plugins/accessibility.ts | Audits that fail to finish are logged only at debug level | CLI audit item 4 | medium | Fixed |
| K-05 | storage/git-orphan.ts, prune-baselines.ts | The person's git hooks run on internal baseline commits and can block them | CLI audit item 5 | medium | Fixed |
| K-06 | storage/git-orphan.ts, prune-baselines.ts | English git messages are matched; a translated git changes the exit code | CLI audit item 6 | medium | Fixed |
| K-07 | core/pipeline-run.ts persistBufferToTemp | A long route crashes the run with ENAMETOOLONG | CLI audit item 7 | medium | Fixed |
| K-08 | plugins/monitor.ts | An unreachable webhook ends the monitor run before the report; no timeout | CLI audit item 8 | medium | Fixed |
| K-09 | utils/redact.ts, mcp cloud.ts, ai-provider.ts | Secret patterns mangle normal routes and selectors, and miss ghu_ and ghr_ tokens | CLI audit item 9 | medium | Fixed |
| K-10 | render/playwright.ts, plugins/text-snapshot.ts | freezeTime breaks Date() and instanceof Date | CLI audit item 10 | medium | Fixed |
| K-11 | sandbox/local.ts, verify-fix.ts | Fix verification ignores color scheme and the other capture settings | CLI audit item 11 | medium | Fixed |
| K-12 | action-run.sh, report/json.ts | An exceeded performance budget is reported as an Action crash | CLI audit item 12 | medium | Fixed |
| K-13 | mcp/src/tools/list-regressions.ts | An unfinished or failed run looks like a clean one | CLI audit item 13 | medium | Fixed |
| K-14 | mcp/src/client/cloud.ts | Capture modes are dropped, so the second mode of a page cannot be reached; verified never appears | CLI audit item 14 | medium | Fixed |
| K-15 | core/pipeline-update.ts, git-orphan.ts | Concurrent baseline updates lose manifest entries | CLI audit item 15 | medium | Fixed |
| K-16 | report/github-pr.ts, pr-comment.ts | Two Frontguard jobs on one pull request overwrite each other's comment | CLI audit item 16 | medium | Fixed |
| K-17 | render/playwright.ts, playwright/src/visual-test.ts | Rect masks land in the wrong place on a scrolled page | CLI audit item 17 | medium | Fixed |
| K-18 | core/pipeline-run.ts | A failed comparison is shown as "unknown @ 0px" | CLI audit item 18 | low | Fixed |
| K-19 | discovery/filesystem.ts | Route discovery misses pages under docs/api and components, Remix folder routes, trailing _ and +page@ | CLI audit item 19 | low | Fixed |
| K-20 | discovery/crawler.ts | A linked 404 page becomes a route; /docs/api/auth and /docs/webhooks are dropped | CLI audit item 20 | low | Fixed |
| K-21 | storage/image-upload.ts | Different routes can share an upload key, so a comment can show the wrong page | CLI audit item 21 | low | Fixed |
| K-22 | sandbox/css-sanitize.ts | Valid fixes are refused: overscroll-behavior, scroll-behavior, .data:hover | CLI audit item 22 | low | Fixed |
| K-23 | cli/index.ts | Bad --mode, --output and --interval values are accepted silently | CLI audit item 23 | low | Fixed |
| K-24 | core/config.ts | Unknown config keys are dropped silently | CLI audit item 24 | low | Fixed |
| K-25 | cli/index.ts --debug | Help promises Playwright traces that are never written | CLI audit item 25 | low | Fixed |
| K-26 | plugins/perf-budgets.ts | The fid budget is accepted and never checked | CLI audit item 26 | low | Fixed |
| K-27 | cli/doctor.ts | Says AI is off when only OPENAI_API_KEY is set; accepts a stale browser folder | CLI audit item 27 | low | Fixed |
| K-28 | playwright/src/text-snapshot.ts | A CRLF checkout reports a mismatch | CLI audit item 28 | low | Fixed |
| K-29 | playwright/src/visual-test.ts | freezeTime is never undone for the rest of the test | CLI audit item 29 | low | Fixed |
| K-30 | playwright/src/visual-test.ts | blockUrls bypasses the test's own page.route mocks | CLI audit item 30 | low | Fixed |
| K-31 | report images folder | Images of old pages are never removed from the report folder | CLI audit item 31 | low | Fixed |
| K-32 | render/docker.ts | run --docker cannot reach a localhost baseUrl from the config file; env allowlist incomplete | CLI audit item 32 | low | Fixed |
| K-33 | utils/preview-url.ts | A server that answers 404 or 405 to HEAD is waited on for about 150 s | CLI audit item 33 | low | Fixed |
| K-34 | report/pr-comment.ts | Backslashes are not escaped, so AI text can become a live link | CLI audit item 34 | low | Fixed |
| K-35 | diff/model-judge.ts, ai-provider.ts | Tall pages are cropped before the model sees them and nobody is told; no mode | CLI audit item 35 | low | Fixed |
| K-36 | diff/pixel.ts | A 1440x10000 comparison took 5.8 s and 817 MB | CLI audit item 36 | low | Fixed |
| K-37 | plugins/third-party-scripts.ts | A failed shot makes every script look removed | CLI audit item 37 | low | Fixed |
| K-38 | cli/index.ts | process.exit after large JSON can cut the output | CLI audit item 38 | low | Fixed |
| K-39 | mcp/src/index.ts | Read tools say openWorldHint: false although they return page text | CLI audit item 39 | low | Fixed |
| K-40 | storage/fix-patterns.ts | importAll turns pending patterns into rejected ones; hash ignores mode | CLI audit item 40 | low | Fixed |
| K-41 | cli report/json.ts, sandbox/local.ts, storage/s3-baseline-layout.ts | Dead branches, unused field, unused modules; tests leave temp folders | CLI audit item 41 | cosmetic | Fixed |
| K-42 | playwright/src | Own copies of cluster and SSIM loops, no PNG size limits, any types | CLI audit item 42 | low | Fixed |
| K-43 | cli/index.ts monitor | `monitor` ignores a failed performance budget: exit code 0 | runExitCode called without it | medium | Fixed |
| K-44 | graph/resolver.ts | A change to a content file (.md, .mdx, .json, .yml) that is read at runtime does not make the smart filter check every page | agent review | medium | Fixed |
| K-45 | ai fix sanitizer | Declarations after a nested block are not checked against the deny list | agent review | medium | Fixed |
| K-46 | action.template.yml | Two jobs without `comment-key` upload the report under the same name, and the second fails | upload-artifact rules | medium | Fixed |
| K-47 | mcp tools/promote-baseline.ts | The tool called `screenshotsPromoted` a result, but did not say what it means | docs audit | low | Fixed |

## Stack, tooling and tests

| ID | Where | Problem | Evidence | Severity | Status |
| --- | --- | --- | --- | --- | --- |
| S-01 | all package.json | 38 packages behind; six behind a major version | npm view | medium | Fixed |
| S-02 | CI, Dockerfiles, cloud-api/Dockerfile | Node 26 LTS is not tested or used | ci.yml matrix 22, 24 | medium | Fixed |
| S-03 | action pins | setup-node 7.2.0 and wrangler-action 4 are out | git ls-remote | low | Fixed |
| S-04 | @storybook/csf-tools | Ends at 8.6; moved into the storybook package | npm view | medium | Fixed |
| S-05 | package.json overrides | 27 overrides, many probably no longer needed | file | low | Fixed |
| S-06 | packages/playwright/test/ai.test.ts | Test of tall screenshots runs into its 5 s limit on a busy machine | baseline rerun | low | Fixed |
| S-07 | packages/playwright/test/visual-test.test.ts | Test of an unreadable file cannot pass as root | baseline rerun | low | Fixed |
| S-08 | CI | No browser test of the website: no axe, no console check, no Lighthouse | ci.yml | medium | Fixed |
| S-09 | packages/cli/docker/Dockerfile | Changed but never built here: this machine has no Docker | docker: not found | low | Blocked: no Docker on this machine. Tried: docker (not found); the entrypoint and every RUN step were checked by hand. Step: run 'docker build -f packages/cli/docker/Dockerfile packages/cli' and 'docker build packages/cloud-api' on a machine with Docker |

## Product gaps

| ID | Where | Problem | Evidence | Severity | Status |
| --- | --- | --- | --- | --- | --- |
| F-01 | report | The same change on many pages and widths must be decided one by one | competitor comparison | high | Fixed |
| F-02 | report | No quick way to flip between the two versions | competitor comparison | medium | Fixed |
| F-03 | report | Moved content looks the same as changed content | competitor comparison | high | Fixed |
| F-04 | report | No filter by status next to the search | competitor comparison | low | Fixed |
| F-05 | storage/baseline-selection.ts | Approvals per pull request (#306) written and tested but not used by a run | 0 imports. Decided: on the [roadmap](docs/ROADMAP.md), not built (DECISIONS.md) | medium | On the roadmap |
| F-06 | cli update-baselines | Approving a change by mistake can only be undone with git commands on the baselines branch | no undo command in `frontguard --help` | medium | Fixed |

## First re-audit, by reviewers who had not seen the work (24 December)

| ID | Where | Problem | Evidence | Severity | Status |
| --- | --- | --- | --- | --- | --- |
| R-01 | skills/frontguard/SKILL.md:3 | Description is not valid YAML, so a strict client cannot load the skill | yaml parse error | medium | Fixed |
| R-02 | cli/guide.ts:132 | `guide mcp` says cloud approval does not change baselines; it does | approve-run.ts | medium | Fixed |
| R-03 | docs, cli accept-fix | Documented `accept-fix 1` cannot work, and only the JSON report shows the real id | ran it | medium | Fixed |
| R-04 | CHANGELOG.md:108, packages/cli/CHANGELOG.md:22 | Name Playwright 1.65, daytona 0.242 and hono 4.13; the code has 1.66.1, 2.19 and 5.0 | package.json | medium | Fixed |
| R-05 | docs-content.ts:700 | `--debug` does not keep Playwright traces | no tracing code | low | Fixed |
| R-06 | CHANGELOG.md:13, ARCHITECTURE.md:109 | Call the report one file; its pictures are in a folder beside it | html.ts:142 | low | Fixed |
| R-07 | .env.example:64, llms-full.txt:215 | Wrong default for FRONTGUARD_DIFF_BASE | diff-base.ts | low | Fixed |
| R-08 | README.md:359 | `--seed-random` and `--freeze-time` do not take `true` | ran it | low | Fixed |
| R-09 | cli/guide.ts:122 | Command writes into a folder that may not exist | shell error | low | Fixed |
| R-10 | templates/github-actions.ts | `init --ci` says every pull request, but the workflow only runs for `main` and `master` | template | low | Fixed |
| R-11 | packages/cli/package.json:73 | `hono` is a dependency that nothing imports | grep | low | Fixed |
| R-12 | integrations/netlify | No LICENSE file in the package | npm pack | low | Fixed |
| R-13 | ISSUES.md, docs/README.md, CLI README | F-05 marked fixed; decision log and undo missing from two indexes | read | low | Fixed |
| R-14 | templates/github-actions.ts:140 | A browser cache hit skips the system libraries of Firefox and WebKit | template | low | Fixed |
| R-15 | templates, docs, skill, github-app | New workflows use actions/checkout@v4 beside v7 actions | grep | low | Fixed |
| R-16 | dashboard/render.ts:583 | A first run cannot be accepted in the dashboard, only through the API | ran it | high | Fixed |
| R-17 | integrations/slack-app/src/runs.ts | Slack checks never find a baseline, so they can never pass | two runs, first approved | high | Fixed |
| R-18 | db/d1-store.ts:1721 | Approving a run drops the baselines of pages it has no image for | three runs | medium | Fixed |
| R-19 | routes/dashboard.ts:188 | "Recent runs" leaves out runs of team projects | ran it | medium | Fixed |
| R-20 | routes/dashboard.ts:866 | Rejecting a change does not undo an approved run | ran it | medium | Fixed |
| R-21 | scheduler.ts resolveMonitorBaseline | A monitor's regression becomes its baseline at the next check | three checks | medium | Fixed |
| R-22 | scheduler.ts resolveMonitorBaseline | A monitor whose pages are not in the project's baseline fails for ever | three checks | medium | Fixed |
| R-23 | integrations/github-app/src/run.ts | One repository means one baseline, also for two apps | two runs | medium | Fixed |
| R-24 | routes/teams.ts:411 | A member cannot leave a team | 403 | low | Fixed |
| R-25 | integrations/netlify/lib/core.js | No way to name the team, and the API's reason is not shown | 400 | low | Fixed |
| R-26 | routes/dashboard.ts:1168 | Attachments with non-Latin names cannot be downloaded | 500 | low | Fixed |
| R-27 | docker-entrypoint.sh | Secrets are cut at # | ran wrangler | low | Fixed |
| R-28 | run-pipeline.ts failStaleRuns | One stale run of a deleted team stops the clean-up | foreign key error | low | Fixed |
| R-29 | db/d1-store.ts:1031 | A late subscription update is dropped after a failed payment | ran it | low | Fixed |
| R-30 | db/d1-store.ts:1794 | Usage per team member is always 0 | ran it | low | Fixed |
| R-31 | run-pipeline.ts masksForRun | Ignored regions apply by account and path, also to another site | ran it | low | Fixed |
| R-32 | billing/spend-cap.ts | A usage warning goes out once per member | ran it | low | Fixed |
| R-33 | routes/dashboard.ts:577 | Deleting a monitor keeps its runs and images, but says they are deleted | ran it | low | Fixed |
| R-34 | approve-run.ts:69 | A run is marked approved before its images are promoted | code path | low | Fixed |
| R-35 | scheduler.ts pruneForUser | Pruning deletes the approved run a monitor compares with | code path | low | Fixed |
| R-36 | billing, invoice.payment_failed | A last failed payment forgets a subscription that may still exist | code path | low | Fixed |
| R-37 | slack-app, vercel | A retry after a slow answer makes a second paid run | code path | low | Fixed |
| R-38 | github-app/src/state.ts takePending | Two events at once can start two runs | code path | low | Fixed |
| R-39 | netlify poll | Gives up after 120 s although a run may take longer | code path | low | Fixed |
| R-40 | scripts/build-daytona-snapshot.ts | Comments and help describe the wrong image | read | low | Fixed |
| R-41 | report.css | Report is unusable at 200% zoom and on a phone held sideways | r-640x400.png | high | Fixed |
| R-42 | cloud-api report-html.ts | The hosted report calls a regression, an error and a new page "No visual changes" | ran it | high | Fixed |
| R-43 | apps/web nav | Every page scrolls sideways at 320 to 341 px and cuts off "Menu" | scrollWidth | high | Fixed |
| R-44 | report.css, styles.css, dashboard | Forced colors hide what is selected | fc-*.png | medium | Fixed |
| R-45 | report.client.js | Focus is lost after the last decision and after choosing from the phone list | ran it | medium | Fixed |
| R-46 | report.client.js:62 | "All shots" stays marked as open after its list closes | ran it | medium | Fixed |
| R-47 | report.css:365 | The swipe slider has no visible focus at 640 px and below | r-640slider.png | medium | Fixed |
| R-48 | report, dashboard | Single-letter keys cannot be turned off (WCAG 2.1.4) | keys tried | medium | Fixed |
| R-49 | styles.css:415 | The home 1280 frame: the seam runs past the picture and a label is cut | w-frame390.png | medium | Fixed |
| R-50 | apps/web routing | Links inside the site leave focus behind | ran it | medium | Fixed |
| R-51 | dashboard/render.ts:667 | One text for every empty run, and a failed run gives no reason | failed-run png | medium | Fixed |
| R-52 | report.client.js:283 | "Copied" is not announced | DOM | medium | Fixed |
| R-53 | dashboard/render.ts:572 | A new page shows as a green tick with 0.00% | first-run png | low | Fixed |
| R-54 | dashboard/render.ts:194 | Status marks differ from DESIGN.md | png | low | Fixed |
| R-55 | dashboard/render.ts:755 | Run history has no "Sign out" | png | low | Fixed |
| R-56 | dashboard/render.ts:1062 | Decision buttons have no busy state | code | low | Fixed |
| R-57 | report.css:121 | The progress bar moves with reduced motion | prog0.png | low | Fixed |
| R-58 | report.css | Printing gives controls and only the current shot | rpdf | low | Fixed |
| R-59 | Compare.tsx:118 | The 1280 slider says 50 while the line is at 75% | first key jumps | low | Fixed |
| R-60 | styles.css:739 | The Frontguard column heading is lighter than its rivals | png | low | Fixed |
| R-61 | styles.css .fg-step | Terminal output is cut on a phone with no way to see the rest | png | low | Fixed |
| R-62 | HowItWorks.tsx:136 | "Click around in it" beside a still picture | read | low | Fixed |
| R-63 | docs-content.ts:343 | Quick start step is unclear | read | low | Fixed |
| R-64 | report.css:352 | Long routes are cut on a phone | r-long.png | low | Fixed |
| R-65 | __root.tsx:55 | Browser bar color ignores the theme chosen on the site | read | low | Fixed |
| R-66 | DESIGN.md:43 | Says a straight outline, the current change gets the drawn ring | png | low | Fixed |
| R-67 | apps/web without JavaScript | Tabs, copy, theme switch and rival choice show but do nothing | w-nojs png | low | Fixed |
| R-68 | cloud-api report-html.ts | The hosted report shows raw times and has no link back | ran it | low | Fixed |
| R-69 | utils/git.ts:14 | Saving baselines from a git hook rewrites the person's own commit and drops files from it | ran a pre-commit hook | critical | Fixed |
| R-70 | graph/parser.ts:99 | Smart filter ignores tsconfig `extends`, so a changed page is skipped and the run passes | ran it | high | Fixed |
| R-71 | diff/pixel.ts:240 | The SSIM second look passes visible text changes ($19 to $79) | ran it | high | Fixed |
| R-72 | sandbox/verify-fix.ts:38 | A fix that changes nothing is marked "Verified" | ran it | high | Fixed |
| R-73 | core/pipeline-update.ts:60 | `update-baselines` does not run plugin hooks, so it saves other pages than `run` checks | ran it | high | Fixed |
| R-74 | storage/git-orphan.ts:118 | Two apps in one repository overwrite each other's baselines | ran it | high | Fixed |
| R-75 | render/playwright.ts:732 | Pages over `maxHeight` are cut without a message | changed footer passes | medium | Fixed |
| R-76 | core/config.ts:452 | Two discovered pages can share one baseline file | /v1.2 and /v1_2 | medium | Fixed |
| R-77 | plugins/accessibility.ts:302 | `failOnViolation` stops the run without naming the violations or writing a report | ran it | medium | Fixed |
| R-78 | core/pipeline-run.ts:154 | `update-baselines` ignores the preview address that `run` uses | ran it | medium | Fixed |
| R-79 | plugins/monitor.ts:88 | `monitor` drops the settings of a route | ran it | medium | Fixed |
| R-80 | report/html.ts:359 | Old answers are applied to a new picture | same run id | medium | Fixed |
| R-81 | storage/git-orphan.ts | Saving baselines fails in a sparse checkout | ran it | medium | Fixed |
| R-82 | storage/prune-baselines.ts:373 | Prune lists monitor baselines as stale | dry run | medium | Fixed |
| R-83 | cli/review-command.ts:388 | `review` calls every baseline outside the last run missing | ran it | medium | Fixed |
| R-84 | core/config.ts:1091 | `init --format js` writes a config that cannot load in a module project | ran it | medium | Fixed |
| R-85 | mcp list-regressions.ts:78 | Says 0 without a warning when the run failed on new pages | ran it | low | Fixed |
| R-86 | report/pr-comment.ts:57 | A model's note can put a bare link in the comment | ran it | low | Fixed |
| R-87 | render/docker.ts:52 | `--docker` does not pass the S3, shard, Figma and Daytona variables | code path | low | Fixed |
| R-88 | plugins/monitor.ts afterCompare | History records a page without a baseline as passed | ran it | low | Fixed |
| R-89 | storage/undo-baselines.ts | After prune, undo in a fresh clone may find nothing | suspected | low | Fixed |
| R-90 | plugins/accessibility.ts | An unfinished audit in one mode can hide behind another | suspected | low | Fixed |
| R-91 | core/plugin-registry.ts | `plugin install` in a Bun project runs npm | suspected | low | Fixed |
| R-92 | diff/pixel.ts | Tiny text edits such as 3 to 8 at 14 px count as anti-aliasing, so they show as 0% changed | the fixing agent measured it | high | Fixed |
| R-93 | diff/pixel.ts | The second look judged only the 8 largest changed spots and skipped specks, so an edit in a ninth spot could pass | found while fixing R-92 | medium | Fixed |
| R-94 | create-frontguard-plugin/templates.ts | Scaffolded plugins print to standard output and break --output json | ran it, JSON.parse fails | medium | Fixed |
| R-95 | README.md, docs-content.ts, WhereItRuns.tsx | Docs say init --ci covers only main and master | the workflow has no branches key | medium | Fixed |
| R-96 | cli/index.ts | Usage errors exit 1, which means "something regressed" | ran run --thresold | medium | Fixed |
| R-97 | eval-ai.yml | The AI eval workflow passes when the eval fails, because a pipe hides the exit code | bash -e without pipefail | medium | Fixed |
| R-98 | cli/init.ts | init --format takes any value and writes TypeScript | ran --format yaml | low | Fixed |
| R-99 | create-frontguard-plugin/templates.ts | The scaffolder drops an npm scope without saying so | ran @acme/foo | low | Fixed |
| R-100 | package.json | Root scripts release and version-packages call a tool that is not installed | no changeset binary | low | Fixed |
| R-101 | apps/web/public/_headers | Website files with a hash in the name are never cached | curl shows max-age=0 | low | Fixed |
| R-102 | docs/ARCHITECTURE.md | Wrong list of workspaces that import another, and incomplete exit codes | compared with the code | low | Fixed |
| R-103 | storage baselines | Accepting the same report twice adds an empty save, and the next undo does nothing | ran it | low | Fixed |
| R-104 | README.md, cli/README.md | Says a 404 page is saved without a warning, but there is one | ran it | cosmetic | Fixed |
| R-105 | create-frontguard-plugin/templates.ts | The README of a generated plugin names the wrong hooks | read the output | cosmetic | Fixed |
| R-106 | docs-content.ts, cli/README.md | Two different ranges of Storybook versions | compared the texts | cosmetic | Fixed |
| R-107 | diff/pixel.ts | A changed digit in small text, such as $46 to $48, still passes in 11 of 1350 cases | reviewer ran it | high | Fixed |
| R-108 | cli/index.ts | --routes drops the settings of the route, such as ignore and waitForSelector | reviewer ran it | high | Fixed |
| R-109 | cli/prune-baselines.ts | prune-baselines --apply deletes baselines of pages that a plugin adds | reviewer ran it | medium | Fixed |
| R-110 | storage/project-folder.ts | The protection between two apps is off in a sparse checkout | reviewer ran it | medium | Fixed |
| R-111 | graph/parser.ts | The smart filter misses commented and same-line imports, composes, bare @import and bun.lock | reviewer ran it | medium | Fixed |
| R-112 | storage/project-folder.ts | An app that moves from the top folder to a subfolder can no longer save baselines | reviewer ran it | low | Fixed |
| R-113 | mcp/list-regressions.ts | list_regressions gives a clean answer for empty, untrusted and cut runs | reviewer ran it | low | Fixed |
| R-114 | packages/cli/test | No tests for --routes with settings, prune with plugins, sparse checkout with two apps | reviewer | low | Fixed |
| R-115 | cloud-api/daytona-runner.ts | The first run always fails because the sandbox has no git repository | reviewer ran the real CLI | critical | Fixed |
| R-116 | cloud-api/index.ts | A run with ai and no model always fails | reviewer ran it | high | Fixed |
| R-117 | cloud-api/scheduler.ts | Deleting the baseline run of a monitor breaks the monitor | reviewer ran it | medium | Fixed |
| R-118 | cloud-api/d1-store.ts | Taking back a monitor approval does nothing when a later check passed with a small difference | reviewer ran it | medium | Fixed |
| R-119 | cloud-api/review-policy.ts | A rejection by someone who left the team blocks the run for good | reviewer ran it | medium | Fixed |
| R-120 | cloud-api/dashboard | The alert form saves 0 for an empty limit, and refuses valid ones such as 0.005 | reviewer ran it | low | Fixed |
| R-121 | cloud-api/index.ts | Duplicate or clashing routes get a 202 and fail later | reviewer ran it | low | Fixed |
| R-122 | integrations/netlify, slack-app | A normal first run is reported as a failure without the next step | reviewer ran it | low | Fixed |
| R-123 | cloud-api/dashboard | Saving a first run as baselines cannot be taken back in the dashboard | reviewer ran it | low | Fixed |
| R-124 | cloud-api/scheduler.ts | Images of old monitor checks are kept for ever | code path | low | Fixed |
| R-125 | cloud-api/migrations | Migration 011 keeps default ports, so old approvals of such addresses are not found | reviewer ran it | cosmetic | Fixed |
| R-126 | cloud-api/dashboard | Screenshots count against the page limit, so a run with 34 changes shows broken images, then raw JSON | reviewer saw it | high | Fixed |
| R-127 | report.css | A printed report has no pictures where details are open | reviewer measured it | medium | Fixed |
| R-128 | report.css | A printed report rings the change only on the shot that was on screen | reviewer saw it | medium | Fixed |
| R-129 | report.css | On a phone the reason a shot failed is cut off, with no way to read it | reviewer measured it | medium | Fixed |
| R-130 | cloud-api/dashboard | The strip of a monitor hides the newest runs | reviewer measured it | medium | Fixed |
| R-131 | cloud-api/dashboard | Saving alerts gives no sign that it worked | reviewer saw it | medium | Fixed |
| R-132 | cloud-api/report-html.ts | On a phone the hosted report hides how much changed | reviewer measured it | medium | Fixed |
| R-133 | styles.css | On a phone the list of more features looks like headings, not links | reviewer measured it | medium | Fixed |
| R-134 | docs-content.ts | The docs name review without the flag it needs | reviewer ran it | low | Fixed |
| R-135 | styles.css | Docs scroll sideways with wider text spacing | reviewer measured it | low | Fixed |
| R-136 | styles.css | The focus ring of the docs search is cut off | reviewer saw it | low | Fixed |
| R-137 | report.css | At 320 px the swipe handle covers the change | reviewer measured it | low | Fixed |
| R-138 | report.css | The name label covers content next to the change | reviewer saw it | low | Fixed |
| R-139 | html-checks.ts | Only the first failing element of an accessibility rule is listed, without saying so | reviewer saw it | low | Fixed |
| R-140 | html-shot.ts | A failed AI call is shown as the analysis | reviewer saw it | low | Fixed |
| R-141 | cloud-api/styles.ts | The hosted report uses a fallback font | reviewer saw it | low | Fixed |
| R-142 | cloud-api/dashboard | Error messages use other names than the fields | reviewer read it | low | Fixed |
| R-143 | report.css | In contrast themes the shots that are not selected look marked | reviewer saw it | cosmetic | Fixed |
| R-144 | cloud-api/routes/teams.ts | Deleting a project or a team breaks its monitors for good | reviewer ran it | medium | Fixed |
| R-145 | cloud-api/db/d1-store.ts | The query for the baselines of a page gets slow with a long history (14 s for 43,200 rows) | reviewer measured it | medium | Fixed |
| R-146 | integrations/github-app | The GitHub check stays in progress for ever with a self-hosted Cloud API | reviewer ran it | medium | Fixed |
| R-147 | integrations/vercel | The integration cannot be installed from Vercel itself | reviewer ran it and read the docs of Vercel | medium | Fixed |
| R-148 | integrations/github-app | A first run on GitHub looks like a malfunction | reviewer ran it | low | Fixed |
| R-149 | integrations/netlify, slack-app | One dropped request is reported as a failed run | reviewer ran it | low | Fixed |
| R-150 | cloud-api/routes/billing.ts | Wrong usage figure after an upgrade | reviewer ran it | low | Fixed |
| R-151 | cloud-api/routes/auth.ts | Cancelling the GitHub sign-in shows raw JSON | reviewer ran it | cosmetic | Fixed |
| R-152 | report/assets/report.css | Report: the list of shots shrinks to nothing on an ordinary laptop | reviewer measured 0 px at 1366x650 | high | Fixed |
| R-153 | report/assets/report.client.js | Report: the list does not follow the shot you are on | reviewer measured it | medium | Fixed |
| R-154 | report/assets/report.client.js | Report on a phone: the width you are looking at is scrolled out of view | reviewer measured it | medium | Fixed |
| R-155 | report/html-shot.ts | Report, printed or without JavaScript: the sizes of one page cannot be told apart | reviewer's PDF | medium | Fixed |
| R-156 | cloud-api/dashboard/styles.ts | Run page: keyboard focus is hidden behind the sticky bar | reviewer measured it | medium | Fixed |
| R-157 | cloud-api/dashboard/render.ts | Checks that never started link to "Run not found", and the reason is not shown | reviewer ran it | medium | Fixed |
| R-158 | cloud-api/security/render-target.ts | Add a monitor: errors name a field that does not exist | reviewer ran it | medium | Fixed |
| R-159 | web/styles.css | Comparisons at 320 px: some rivals make the page scroll sideways | reviewer measured it | low | Fixed |
| R-160 | web/styles.css | Terminal picture at 320 px: the last column is cut off | reviewer measured it | low | Fixed |
| R-161 | report/assets/report.css | Next steps on a phone: a long route is cut off | reviewer measured it | low | Fixed |
| R-162 | report/assets/report.client.js | With Details open, the ways to compare do nothing you can see on small screens | reviewer's screenshot | low | Fixed |
| R-163 | report/assets/report.css | Light contrast theme: the answer you gave is the least visible button | reviewer's screenshot | low | Fixed |
| R-164 | report/assets/report.css | Report at 641 to 900 px: loose and misaligned header | reviewer's screenshot | low | Fixed |
| R-165 | report/assets/report.client.js | The "64 px added" label is cut in half on arrival | reviewer's screenshot | low | Fixed |
| R-166 | cloud-api/dashboard/render.ts | A run with regressions carries a green mark | reviewer's screenshot | low | Fixed |
| R-167 | web/docs-content.ts | Commands table: the explanation gets the narrowest column | reviewer measured it | low | Fixed |
| R-168 | cloud-api/dashboard/styles.ts | Recent runs at 320 px: the address breaks into four pieces | reviewer's screenshot | cosmetic | Fixed |
| R-169 | web/docs-content.ts | Validation results on a phone: no date, and two names for the page | reviewer saw it | cosmetic | Fixed |
| R-170 | report/assets/report.css | The list filter leaves an empty box on the right | reviewer's screenshot | cosmetic | Fixed |
| R-171 | packages/playwright, packages/cli | The packages cannot be imported in a project without "type": "module" | reviewer ran it: No "exports" main defined | high | Fixed |
| R-172 | packages/create-frontguard-plugin | `npm install` in a new plugin crashes with the npm of Node 22 | reviewer ran it | high | Fixed |
| R-173 | packages/cli/src/cli/init.ts | `init --ci` in a subfolder writes a workflow that GitHub never reads | reviewer ran it | medium | Fixed |
| R-174 | README.md, skills | Recipes that import from @frontguard/cli do not say to install it | reviewer ran it | low | Fixed |
| R-175 | web/public/llms-full.txt | Two summaries differ from the docs pages, and "Storybook 11 alpha" is out of date | reviewer compared them | low | Fixed |
| R-176 | web/public/openapi.json | Seven answers and parameters are missing | reviewer compared them with the routes | low | Fixed |
| R-177 | packages/mcp | `recent_runs` always says 0 routes for a local report | reviewer ran it | low | Fixed |
| R-178 | packages/mcp/README.md | Names a file that Claude Code does not read | reviewer checked the docs of Claude Code | low | Fixed |
| R-179 | web/routes/docs | Every page downloads the text of all docs articles | reviewer measured about 37 KB | low | Fixed |
| R-180 | cli/core/pipeline-run.ts | The second look no longer keeps a page from failing (since a8d4293) | reviewer ran it | high | Fixed |
| R-181 | cli/discovery/story-url.ts | A Storybook under a path saves 404 pages as baselines, then always passes | reviewer ran it | high | Fixed |
| R-182 | cli/render/playwright.ts | A mode with a common time zone, such as Asia/Kolkata, stops the run | reviewer ran it | medium | Fixed |
| R-183 | cli/discovery/storybook-parameters.ts | Storybook with automatic titles is slow to discover (24 s for 40 stories) | reviewer measured it | medium | Fixed |
| R-184 | cli/render/docker.ts | --docker sends the AI key and pictures to the vendor instead of the gateway you set | reviewer ran it with a stub | medium | Fixed |
| R-185 | cli/render/docker.ts | --docker cannot work from an app folder inside a repository | reviewer ran it with a stub | medium | Fixed |
| R-186 | cli/discovery/storybook-parameters.ts | Story settings that are partly computed are cut without a word | reviewer ran it | medium | Fixed |
| R-187 | cli/storage/image-upload.ts | S3-compatible storage: broken pictures in the pull request | reviewer ran it | medium | Fixed |
| R-188 | cli/discovery/storybook-parameters.ts | `skip: false` on a story does not undo the skip of its component | reviewer ran it | low | Fixed |
| R-189 | packages/playwright | --repeat-each compares nothing after the first repeat | reviewer ran it | low | Fixed |
| R-190 | cli/utils/redact.ts | Judge mode writes "route": "[Circular]" in the JSON | reviewer ran it | low | Fixed |
| R-191 | cli/report/console.ts | Judge mode says FAIL for a page that no model looked at | reviewer ran it | low | Fixed |
| R-192 | cli/core/pipeline-update.ts | The report after update-baselines does not name the capture mode | reviewer ran it | low | Fixed |
| R-193 | cli/plugins/monitor.ts | Alerts hold terminal color codes | reviewer ran it | cosmetic | Fixed |
| R-194 | cli/diff/pixel.ts, packages/playwright | Clear color changes, such as #2563eb to #4f46e5 or a white page to #e8e8e8, pass as "All pages match" | reviewer ran it | high | Fixed |
| R-195 | cli/discovery/story-url.ts, cli/core/pipeline-discover.ts | A `baseUrl` with a path tests the wrong site | reviewer ran it | high | Fixed |
| R-196 | cli/render/playwright.ts | Lazy images far down a page are captured blank, so changes to them pass | reviewer ran it | medium | Fixed |
| R-197 | cli/graph/resolver.ts | The smart filter never works in an app folder inside a repository | reviewer ran it | medium | Fixed |
| R-198 | cli/graph/resolver.ts | The smart filter skips Astro Markdown pages when their layout changes | reviewer ran it | medium | Fixed |
| R-199 | cli/graph/resolver.ts | The smart filter ignores content files named security, license and so on | reviewer ran it | medium | Fixed |
| R-200 | cli/storage/git-orphan.ts | Baselines are not saved when an ignore rule of the person matches the route | reviewer ran it | low | Fixed |
| R-201 | cloud-api/billing/usage.ts | A member of a paid team sees "Unlimited runs" while their runs are refused at the Free limit | reviewer ran it | low | Fixed |
| R-202 | cloud-api/routes/auth.ts | "Sign in with GitHub" after a failed sign-in never gives the API key | reviewer ran it | low | Fixed |
| R-203 | cloud-api/dashboard/render.ts | The history of a monitor links to runs that were deleted | reviewer ran it | cosmetic | Fixed |
| R-204 | integrations/slack-app | Slack shows raw JSON when the API refuses a run | reviewer ran it | cosmetic | Fixed |
| R-205 | packages/cloud-api/README.md | Promises a type check that does not exist | reviewer ran it | low | Fixed |
| R-206 | packages/cli/src/cli/init.ts | init tells people to run `npm run dev`, which their project may not have | reviewer ran it | low | Fixed |
| R-207 | web/docs-content.ts | Wrong rule for a verified fix | reviewer ran it | low | Fixed |
| R-208 | docs/ops-actions.md, DESIGN.md, skills | Wrong version from /health, old names of the ways to compare, one option missing | reviewer compared them | cosmetic | Fixed |
| R-209 | integrations/vercel | The install says nothing when previews will not be tested | reviewer ran it | medium | Fixed |
| R-210 | integrations/slack-app | A headline contradicts its own text when the installation was not saved | reviewer read it | low | Fixed |
| R-211 | cloud-api/dashboard/render.ts | A paused monitor promises a run that will not come | reviewer's screenshot | low | Fixed |
| R-212 | cloud-api/dashboard/styles.ts | The monitors table is squeezed between 761 and 900 px | reviewer's screenshot | low | Fixed |
| R-213 | cloud-api/dashboard/styles.ts | Ignored regions at 320 px: text in a very narrow column | reviewer's screenshot | low | Fixed |
| R-214 | cloud-api/dashboard/render.ts | Without JavaScript, the page of one change has dead buttons | reviewer clicked them | low | Fixed |
| R-215 | cloud-api/dashboard/styles.ts | Message pages of Slack and Vercel use a fallback font | reviewer's screenshot | cosmetic | Fixed |
| R-216 | report/assets/report.css | The previous and next buttons wrap to a row of their own | reviewer measured it | low | Fixed |
| R-217 | report/assets/report.client.js | On a low laptop window, the current shot is not visible when the report opens | reviewer measured it | low | Fixed |
| R-218 | report/assets/report.css | Printed report: the "64 px added" label cannot be read | reviewer's PDF | low | Fixed |
| R-219 | web/docs-content.ts | Names of API keys and types are split inside the word | reviewer's screenshot | low | Fixed |
| R-220 | web/routes/changelog, web/routes/privacy | Flags are split after the dashes | reviewer measured it | cosmetic | Fixed |
| R-221 | web/styles.css | Comparisons at 320 px breaks a row label inside the word | reviewer's screenshot | cosmetic | Fixed |
| R-222 | cloud-api/billing/usage.ts | A private monitor can use up the quota of a team its owner only belongs to | reviewer ran it | medium | Fixed |
| R-223 | cloud-api/db/d1-store.ts | Deleting a rejected run makes the regression pass | reviewer ran it | medium | Fixed |
| R-224 | cloud-api/routes/cas.ts | Direct image uploads without a team get a second quota | reviewer ran it | low | Fixed |
| R-225 | cli/init.ts, templates/github-actions.ts | The workflow of init --ci drops the path of baseUrl, so CI tests the wrong pages | reviewer ran it | high | Fixed |
| R-226 | cli/render/page-scripts.ts | A lazy frame on about:blank never counts as loaded, and with a paused clock the test hangs | reviewer ran it | medium | Fixed |
| R-227 | READMEs, guide.ts, skill, docs | Several texts say small color changes do not count | reviewer ran it | low | Fixed |
| R-228 | web/docs-content.ts | The docs name a checkbox that was renamed | reviewer read it | low | Fixed |
| R-229 | web/docs-content.ts | The hover tip fails for an image without a size | reviewer ran it | low | Fixed |
| R-230 | packages/cli/package.json | The shipped types need @types/pngjs, which is not a dependency | reviewer ran it | low | Fixed |
| R-231 | skills/frontguard/references/ci.md | The CI example can wait forever | reviewer ran it | low | Fixed |
| R-232 | report/assets/report.css | On a phone, the next shot looks as if it is already answered | reviewer's screenshot | medium | Fixed |
| R-233 | report/assets/report.css | On an upright tablet, the previous and next buttons wrap to a row of their own | reviewer measured it | low | Fixed |
| R-234 | report/assets/report.css | From 901 to 1007 px, "Details" drops alone to a second row | reviewer measured it | low | Fixed |
| R-235 | report/assets/report.client.js | "Same for 1 like this" does not say what it does | reviewer read it | low | Fixed |
| R-236 | report/html-shot.ts, html-checks.ts | Areas that scroll cannot be reached with the keyboard in Safari | axe | low | Fixed |
| R-237 | report/html.ts | In an empty report on a phone, "All shots" opens a blank page | reviewer's screenshot | low | Fixed |
| R-238 | cloud-api/dashboard/styles.ts | The page after a Vercel install scrolls sideways at 320 px | reviewer measured it | low | Fixed |
| R-239 | report/html-shot.ts | Long routes break inside a word | reviewer's screenshot | cosmetic | Fixed |
| R-240 | report/assets/report.css | Rows in the side list wrap raggedly when browser and mode are shown | reviewer's screenshot | cosmetic | Fixed |
| R-241 | report/assets/report.css | A line touches the code box above it | reviewer's screenshot | cosmetic | Fixed |
| R-242 | cli/graph/parser.ts, resolver.ts | The smart filter skips Astro pages whose content uses the changed component | reviewer ran it | high | Fixed |
| R-243 | cli/render/page-scripts.ts | Late frames are photographed before they are drawn, so unchanged pages fail at random | reviewer ran it | medium | Fixed |
| R-244 | cli/diff/recolor.ts | A new color on icons, outlines and dots is not even listed | reviewer ran it | medium | Fixed |
| R-245 | cloud-api/db/d1-store.ts | After a rejected run is deleted, approving a later check does nothing | reviewer ran it | medium | Fixed |
| R-246 | integrations/github-app/webhook.ts | Every pull request is ignored in a repository that is itself a fork | reviewer ran it | medium | Fixed |
| R-247 | cloud-api/github-callback.ts | One failed callback leaves the GitHub check in progress for ever | reviewer ran it | medium | Fixed |
| R-248 | cloud-api/routes/auth.ts, keys.ts | Someone who loses their API key cannot get another one | reviewer ran it | medium | Fixed |
| R-249 | integrations/github-app/run.ts | A storage error while a preview starts its run loses the run | reviewer ran it | low | Fixed |
| R-250 | integrations/slack-app/handler.ts | A Slack mention can still go unanswered when the store fails | reviewer ran it | low | Fixed |
| R-251 | cli/render, docs | Frames from another site are blank below the first screen, and nothing says so | agent said it, I confirmed it | low | Fixed |
| R-252 | cloud-api/routes/dashboard.ts | "No, it's a bug" on a small change in a monitor check does nothing, and the rejected picture becomes the baseline | reviewer ran it | medium | Fixed |
| R-253 | cloud-api/index.ts, storage/persist-screenshots.ts | Deleting a run in progress leaves its images in storage | reviewer ran it | low | Fixed |
| R-254 | cloud-api/routes/teams.ts | A failed team deletion says nothing was deleted, but the subscription is already cancelled | reviewer ran it | low | Fixed |
| R-255 | cloud-api/scheduler.ts | One brief database error after a check holds back its alert | reviewer ran it | low | Fixed |
| R-256 | cli/init.ts | `init --ci` with a deployed Storybook address writes a workflow that never tests the pull request | reviewer ran it | high | Fixed |
| R-257 | cli/init.ts | `init --ci` drops the port and path of a baseUrl with an environment variable or a constant | reviewer ran it | medium | Fixed |
| R-258 | cli/init.ts | `init --ci` starts the wrong server for routes plus Storybook, and for Ladle and Histoire | reviewer ran it | medium | Fixed |
| R-259 | playwright README, docs-content.ts | The docs promise that committed plugin baselines work in CI, but a Mac or Windows baseline is never found on Linux | reviewer ran it | medium | Fixed |
| R-260 | docs-content.ts, WhereItRuns.tsx | "next to your tests" is wrong for the plugin's baselines | reviewer ran it | low | Fixed |
| R-261 | cli/report/console.ts, docs | A page far over the limit can pass, and the terminal and the docs do not say why | reviewer ran it | low | Fixed |
| R-262 | docs/retention.md, privacy.tsx | Says that a failed image deletion does not stop the deletion of records | read against code | low | Fixed |
| R-263 | .env.example, integrations | FRONTGUARD_TEAM_ID is still called needed only with several paid teams | read | low | Fixed |
| R-264 | cli/init.ts | `init --ci` with an https localhost address waits for http and never starts | reviewer ran it | low | Fixed |
| R-265 | cli/graph/resolver.ts | The smart filter ignores a changed file of an unknown type (.env, submodule, patch), so a page that broke is skipped | reviewer ran it with the real CLI | high | Fixed |
| R-266 | cli/graph/shared-files.ts | The smart filter finds the entry file by a list of names and never reads index.html, so pages are skipped | reviewer ran it with the real CLI | high | Fixed |
| R-267 | cli/graph/route-files.ts | With localized addresses a route is tied to the wrong page file and skipped | reviewer ran it with real Next | medium | Fixed |
| R-268 | cli/discovery/filesystem.ts | A Next project with both app/ and pages/ gets only the app/ pages, without a word | reviewer ran it | medium | Fixed |
| R-269 | cli/discovery/filesystem.ts | React Router 7 gets routes from file names, not from app/routes.ts | reviewer ran it | low | Fixed |
| R-270 | cli/render/page-scripts.ts | A lazy frame that keeps a request open makes each shot wait the full 10 s | reviewer measured it | low | Fixed |
| R-271 | cli/graph | Imports with a dot in the name or TypeScript written as ./A.js do not resolve, so every page is always checked and the message blames something else | reviewer ran it | low | Fixed |
| R-272 | report.css, apps/web/styles.css | On a touch screen wider than 900 px, targets are below 44 px (report, docs sidebar) | reviewer measured it | low | Fixed |
| R-273 | cloud-api/dashboard | After a refused form the message can be below the edge of the window | reviewer measured it | low | Fixed |
| R-274 | cloud-api/dashboard/render.ts | On a very small phone "Copied" appears below the window after copying a new key | reviewer measured it | low | Fixed |
| R-275 | docs-content.ts | The Cloud API page describes the old way of deleting a run, and an example key of another form | reviewer read it | low | Fixed |
| R-276 | cli/report | The header of an empty report on a phone collapsed to 28 px | reviewer measured it | cosmetic | Fixed |
| R-277 | cli/report | A printed report still shows the Copy fix button | reviewer saw it | cosmetic | Fixed |
| R-278 | cloud-api/dashboard/render.ts | The page of a run in which everything matches says that its screenshots are gone | reviewer ran it | medium | Fixed |
| R-279 | integrations/github-app/handler.ts | With two projects in one repository the GitHub App tests whichever deploys first | reviewer ran it | medium | Fixed |
| R-280 | cloud-api/routes/dashboard.ts | A yes counts for the monitor although another reviewer's no blocks it | reviewer ran it | low | Fixed |
| R-281 | cloud-api/monitor-baselines.ts | After a no, a page without any baseline takes the refused picture again | reviewer ran it | low | Fixed |
| R-282 | integrations/github-app/preview-url.ts | A preview address template gives no preview for long branch names, and the reason is wrong | reviewer ran it | low | Fixed |
| R-283 | cloud-api/processor.ts | A page that cannot be loaded is reported as "First run" when the run also has a new page | reviewer ran it | medium | Fixed |
| R-284 | cloud-api/approve-run.ts, review-policy.ts | A no that a reviewer took back keeps blocking the others | reviewer ran it | low | Fixed |
| R-285 | integrations/github-app/run.ts | Two previews at the same moment make the check name the wrong one | reviewer ran it | low | Fixed |
| R-286 | integrations/github-app/state.ts | A second event for a waiting commit leaves the first check queued for ever | reviewer ran it | low | Fixed |
| R-287 | integrations/github-app/github-api.ts | A closed setup pull request is opened again when its branch was deleted | reviewer ran it | low | Fixed |
| R-288 | cli/init.ts | On a fresh project `init --ci` waits for the default port of the framework, not the port of the script it starts | reviewer ran it | medium | Fixed |
| R-289 | docs-content.ts | The guide for plugin baselines in CI leaves out two steps, so its reader stays stuck | reviewer checked it against GitHub's docs | medium | Fixed |
| R-290 | docs-content.ts, playwright README | Three wrong sentences about the files of the plugin (relative paths, "ends in", 0.2.2) | reviewer ran it | low | Fixed |
| R-291 | cli/graph/parser.ts | The smart filter skips a page that shows another page in a frame when the address is in a variable | reviewer ran it with the real CLI | low | Fixed |
| R-292 | docs-content.ts | The example for previewMatch is not valid YAML | reviewer ran it | low | Fixed |
| R-293 | cli/init.ts | `init --ci` with a built folder of Histoire or Ladle writes a workflow that cannot pass | reviewer ran it | low | Fixed |
| R-294 | cli/graph, cli/discovery | The default layout of Nuxt 4 (app/pages) is not known | reviewer ran it | low | Fixed |
| R-295 | docs-content.ts, llms-full.txt, CHANGELOG | The new message field is missing in the API page, and three texts still say "a little over the limit" | reviewer read it | cosmetic | Fixed |
| R-296 | apps/web/styles.css | In a contrast theme the current article cannot be read in the docs sidebar (1.6:1) | reviewer measured it | medium | Fixed |
| R-297 | cloud-api/dashboard/render.ts | The overview shows a monitor as healthy although some of its pages are not compared | reviewer saw it | medium | Fixed |
| R-298 | cloud-api/dashboard/render.ts | The notice about pages that are not compared names a step that is sometimes impossible | reviewer saw it | low | Fixed |
| R-299 | cli/report | A change of 33% that passes is called "Small change" | reviewer saw it | low | Fixed |
| R-300 | cli/report.css | The notice about a different setup is only 23 px high on touch screens | reviewer measured it | low | Fixed |
| R-301 | cli/report.css | In a printed report the first shot is torn apart | reviewer printed it | low | Fixed |
| R-302 | cloud-api/dashboard | No space between the note and the first shot on a run page | reviewer measured it | cosmetic | Fixed |
| R-303 | cloud-api/dashboard | The facts of a run do not line up on a phone | reviewer measured it | cosmetic | Fixed |
| R-304 | cloud-api/dashboard/report-html.ts | The hosted report does not say why a page was not compared | reviewer saw it | low | Fixed |
| R-305 | cli/graph/resolver.ts | On the default branch the smart filter compares with the last commit only, so a page broken one commit earlier is skipped | reviewer ran it with the real CLI | high | Fixed |
| R-306 | cli/graph/shared-files.ts | With Tailwind a page can lose its color because another page dropped the class, and it is skipped | reviewer ran it with real Next | high | Fixed |
| R-307 | cli/discovery/filesystem.ts | With app/ at the root, Next pages are also looked for in src/pages, and 404 pages become baselines | reviewer ran it with real Next | medium | Fixed |
| R-308 | cli/graph/harmless.ts | An API route in a folder called coverage counts as test output | reviewer ran it | medium | Fixed |
| R-309 | cli/graph/harmless.ts | Docs pages called claude, agents or readme count as harmless in every folder | reviewer ran it | medium | Fixed |
| R-310 | cli/graph/shared-files.ts | The default import of next/router is not followed | reviewer ran it | low | Fixed |
| R-311 | cli/init.ts | `init --ci` cuts off the reason when the config is invalid and gives the wrong advice | reviewer ran it | low | Fixed |
| R-312 | cli/init.ts | `init --ci` starts dev for a config that compares another server, without a word | reviewer read the file it made | low | Fixed |
| R-313 | slack-app, cloud-api | A run of a second page of a site, such as `status https://example.com/pricing`, is compared with the baseline of the home page | audit 8 ran it with the real CLI | medium | Fixed |
| R-314 | netlify/lib/core.js | A run with a page that did not load is still called a first run, without page or reason | audit 8 ran it | medium | Fixed |
| R-315 | cloud-api/dashboard | After a downgrade the dashboard says "Your site looks right" although monitoring has stopped | audit 8 ran it | low | Fixed |
| R-316 | cloud-api/billing | After paying, people return to an address that does not exist | audit 8 ran it | low | Fixed |
| R-317 | report.css | On a phone, a tablet or paper the report does not name the pages that were not checked | audit 8 design | medium | Fixed |
| R-318 | cli/report/verdict.ts | A long list of unchecked pages pushes the changes away, in the report and in the comment | audit 8 design, 644 px high | medium | Fixed |
| R-319 | cloud-api/dashboard | "Snooze alerts" gives no sign that it worked | audit 8 design, the banner is off the screen | medium | Fixed |
| R-320 | cli/report/console.ts | The results table in the terminal is misaligned with light and dark mode | audit 8 design | low | Fixed |
| R-321 | report.client.js | On small windows the report opens scrolled past its verdict and warnings | audit 8 design | low | Fixed |
| R-322 | apps/web/src/styles.css | With larger text on a phone "Menu" leaves the screen | audit 8 design, 56 px at 150% | low | Fixed |
| R-323 | cloud-api/dashboard | Long site names without spaces cause sideways scrolling | audit 8 design | low | Fixed |
| R-324 | cloud-api/dashboard | Without JavaScript "Accept selected" with nothing selected says nothing | audit 8 design | low | Fixed |
| R-325 | cli/report/pr-comment.ts | Underscores and asterisks in page names and errors become formatting in the comment | audit 8 design | low | Fixed |
| R-326 | cloud-api/teams | "The team already has all 1 members" on the page of a refused invitation | audit 8 design | cosmetic | Fixed |
| R-327 | docs-content.ts, llms-full.txt | Three places still say Frontguard needs your git history to see what changed | audit 8 docs | low | Fixed |
| R-328 | netlify/README.md | The Netlify README says a local build does nothing, but it can send a real run | audit 8 docs ran it | medium | Fixed |
| R-329 | netlify/README.md | The Netlify README says new baselines do not fail a run, but a first run fails | audit 8 docs ran it | low | Fixed |
| R-330 | netlify/README.md | The Netlify README names a log line that does not appear in that case | audit 8 docs | low | Fixed |
| R-331 | cli/utils/approve.ts | `frontguard monitor` in CI links to the section for your own computer | audit 8 docs | low | Fixed |
| R-332 | docs-content.ts, mcp | `notChecked` in the JSON report is not documented, and the MCP server does not show it | audit 8 docs | low | Fixed |
| R-333 | packages/mcp | `regressionsCount` and `list_regressions` include changes that did not fail | audit 8 docs ran it | low | Fixed |
| R-334 | netlify/README.md | A heading in the Netlify troubleshooting does not match the log | audit 8 docs | cosmetic | Fixed |
| R-335 | cli/discovery/filesystem.ts | Pages of a Next.js app without next.config are not found | audit 8 docs ran it | low | Fixed |
| R-336 | cloud-api/billing | A payment that takes days, such as SEPA, never activates the plan | suspicion of audit 8, confirmed with a stand-in for Stripe | medium | Fixed |
| R-337 | cloud-api/billing | Someone who pays after the team was deleted pays for nothing | suspicion of audit 8, confirmed with a stand-in for Stripe | medium | Fixed |
| R-338 | cloud-api/cas.ts | Two uploads of one new image at once count twice | suspicion of audit 8, confirmed | low | Fixed |
| R-339 | cloud-api/d1-store.ts | Erasing an account can delete the attachment rows of another one, because `_` in an id is a wildcard | suspicion of audit 8, confirmed | high | Fixed |
| R-340 | cloud-api/run-identity.ts | An address with a `#/…` route tests the first page instead, and names the other one as checked | audit 9 ran it | medium | Fixed |
| R-341 | github-app/github-api.ts | The workflow of the setup pull request cannot comment where the token of GitHub is read-only | audit 9 read the file it makes | low | Fixed |
| R-342 | cloud-api/queue | When the database fails right after a run starts, the retry does nothing and the run waits for the clean-up | audit 9 saw it | low | Fixed |
| R-343 | cli/story-url.ts | `frontguard run --url https://a.com/#/x` tests the first page instead | found while fixing R-340 | medium | Fixed |
| R-344 | cloud-api/monitors | A monitor of an address with a query, such as `/pricing?plan=pro`, tests the page without it | found while fixing R-340 | medium | Fixed |
| R-345 | cli/story-url.ts, cloud-api | An address of a file at the top of a site, such as `https://a.com/about.html`, tests `/`; and with a list of routes `/` drops the query of the address | found while fixing R-344 | medium | Fixed |
| R-346 | cli/pipeline-discover.ts, crawler.ts | A page that answers 404 or 500, or never loads, is left out of the run, and the run passes with "All pages match" | audit 9 ran it: page with a baseline, exit 0 | critical | Fixed |
| R-347 | cli/prune-baselines.ts | `prune-baselines --apply` deletes baselines in use when `/` is an exact address | audit 9 ran it | high | Fixed |
| R-348 | cli/index.ts | A preview that the Action detects drops the path of `baseUrl` | audit 9 ran it | medium | Fixed |
| R-349 | cli/templates | `init` uses port 3000 for Remix with Vite, which answers on 5173 | audit 9 ran init | low | Fixed |
| R-350 | cli/render | Ctrl+C counts as failed pages and overwrites the last report | audit 9 ran it | low | Fixed |
| R-351 | cli/render, crawler.ts | Errors of the browser fill the terminal with switches and escape codes | audit 9 ran it | low | Fixed |
| R-352 | cli/console.ts | `update-baselines` calls pages new that already had a baseline | audit 9 ran it | cosmetic | Fixed |
| R-353 | cloud-api/daytona-runner.ts | When a baseline image cannot be read once, a broken page counts as new and passes, and a monitor keeps the broken picture | audit 10 ran it with the real CLI | high | Fixed |
| R-354 | netlify/lib/core.js | Two Netlify sites of one repository overwrite each other's required commit status | audit 10 ran it | medium | Fixed |
| R-355 | cloud-api/index.ts | `POST /v1/run` accepts a path too long to be compared | audit 10 ran it | low | Fixed |
| R-356 | docs-content.ts, docs/baselines.md | The docs say `prune-baselines` keeps every shot with page discovery, but it asks the app and can remove them | audit 10 docs ran it | medium | Fixed |
| R-357 | docs-content.ts, ARCHITECTURE.md | The docs say that a failed AI call fails the run, but it does not | audit 10 docs ran it | medium | Fixed |
| R-358 | cli/render/playwright.ts | Chromium always runs without its sandbox, though the docs say it has one | audit 10 docs, launch line | medium | Fixed |
| R-359 | docs-content.ts | The plugin page says that four pages are checked at a time | audit 10 docs | low | Fixed |
| R-360 | docs-content.ts, README | A `dir` of Ladle or Histoire stories needs a server, and no doc says so | audit 10 docs ran it | low | Fixed |
| R-361 | docs-content.ts | The guides to approve a change have no step for a page that was removed on purpose | audit 10 docs ran it | low | Fixed |
| R-362 | llms-full.txt | The example commands fail on an app with a dark mode | audit 10 docs ran it | low | Fixed |
| R-363 | skills/mcp.md, packages/mcp | `diffPercentage` is a percentage and `threshold` a ratio, and nothing says so | audit 10 docs | low | Fixed |
| R-364 | cli/storage | Saving unchanged pictures adds a commit, so `--undo` may take back nothing | audit 10 docs, not run | low | Fixed |
| R-365 | slack-app and vercel README | Settings are missing in the tables, and the order of looking up a consent is wrong | audit 10 docs | low | Fixed |
| R-366 | cli/pipeline-run.ts | With `onlyChanged` a page with a baseline that answers 404 is skipped, and the run passes | audit 10 ran it | high | Fixed |
| R-367 | cli/pipeline-pages.ts | When `baseUrl` redirects out of its folder, pages that vanish are not noticed, and the run passes | audit 10 ran it | high | Fixed |
| R-368 | cli/pipeline-pages.ts | A page approved in one pull request makes every other branch fail, and the advice deletes its baseline | audit 10 ran it | high | Fixed |
| R-369 | cli/crawler.ts, prune | A page that `discover.exclude` names is saved when a redirect leads to it, and then pruned again | audit 10 ran it | medium | Fixed |
| R-370 | cli/prune-baselines.ts | `prune-baselines --apply` trusts any app that answers at the address, also that of another project | audit 10 ran it | medium | Fixed |
| R-371 | cli/pipeline-run.ts | A secret in the address of a page that a plugin adds goes into git | audit 10 ran it | medium | Fixed |
| R-372 | cli/prune-baselines.ts | `prune-baselines` prints the password of an address with login data, and says that nothing answers | audit 10 ran it | low | Fixed |
| R-373 | cli/pipeline-pages.ts | A story with a baseline that is gone is not mentioned | audit 10 ran it | low | Fixed |
| R-374 | cli/redact.ts, page-names.ts | Secrets inside another parameter, and a JWT under a neutral name, stay in the names of pages | audit 10 ran one, read the other | low | Fixed |
| R-375 | apps/web/src/styles.css | On phones, words with a hyphen in a command are printed over the word before, `npxp` instead of `npx -p` | audit 10 design, 20 pages | high | Fixed |
| R-376 | cli/report/pr-comment.ts | A command in the pull request comment has an invisible character and cannot be pasted | audit 10 design | medium | Fixed |
| R-377 | cli/report/report.css | With 200% text on a phone and a long page name, the picture disappears behind the questions | audit 10 design | medium | Fixed |
| R-378 | cli/review-command.ts | In the terminal, `review` takes `y` and typing errors as "skip" without a word, and does not say how many are left | audit 10 design | low | Fixed |
| R-379 | cli/review-command.ts | Ctrl+C in `review` looks like a crash and does not say that nothing was saved | audit 10 design | low | Fixed |
| R-380 | cli/report.client.js | Screen readers do not hear how many pages a search found | audit 10 design | low | Fixed |
| R-381 | cli/report/html.ts | The links in the list of shots do not name their page to screen readers | audit 10 design | low | Fixed |
| R-382 | cloud-api/dashboard/styles.ts | On an upright tablet the header of the dashboard breaks into two uneven rows | audit 10 design | low | Fixed |
| R-383 | cli/report/console.ts | The terminal says "baselines updated" when none changed | audit 10 design | cosmetic | Fixed |
| R-384 | cli/report/html-shot.ts | The report shows raw backticks around a command | audit 10 design | cosmetic | Fixed |
| R-385 | github-app/runs.ts | When the App could not start a run, a required check passed | found while fixing R-353, cloud | medium | Fixed |
| R-386 | cloud-api/dashboard/render.ts | A page without its baseline fails for ever, and the dashboard has no button to save the new picture | audit 11 cloud ran it | high | Fixed |
| R-387 | github-app/run.ts | A broken config on the main branch blocks every pull request, also the one that repairs it | audit 11 cloud ran it | medium | Fixed |
| R-388 | cloud-api/approve-run.ts | Accepting the change of one page also saves the picture of a page that was not compared | audit 11 cloud ran it | medium | Fixed |
| R-389 | cloud-api/expected-pages.ts | A new page with a date in its address counts as renamed when the address of the site holds a secret | audit 11 cloud ran it | medium | Fixed |
| R-390 | cloud-api/expected-pages.ts | A page with a JWT or `#token=` in its address can never pass | audit 11 cloud ran it | low | Fixed |
| R-391 | cloud-api/dashboard/render.ts | The page of a monitor does not say why a check failed | audit 11 cloud ran it | low | Fixed |
| R-392 | cloud-api/dashboard | After an approval the dashboard does not say that the GitHub check has to be run again | audit 11 cloud, read | low | Fixed |
| R-393 | docs-content.ts, GitHub Actions guide | The box to remove the baselines of deleted pages is in the wrong workflow, and without the history nothing is removed | audit 12 docs ran it, my edit in d38 | high | Fixed |
| R-394 | openapi.json | `saveNotCompared` is in the example of an error instead of the request | audit 12 docs | medium | Fixed |
| R-395 | packages/mcp, agent docs | The tools and docs for agents say that an approval saves the whole run, and hide what was left out | audit 12 docs | medium | Fixed |
| R-396 | llms-full.txt, README, skills, guides | Several places say that only `onlyChanged` needs the whole history | audit 12 docs | low | Fixed |
| R-397 | docs/baselines.md | It describes a field of the manifest that nothing writes | audit 12 docs | low | Fixed |
| R-398 | docs/ops-actions.md | It says the opposite of what a failed restore of baselines does | audit 12 docs | low | Fixed |
| R-399 | CHANGELOG.md | It promises that every secret in a path is left out, but only known formats are | audit 12 docs ran it | low | Fixed |
| R-400 | docs-content.ts | The sample output of `doctor` misses the line about the sandbox | audit 12 docs | low | Fixed |
| R-401 | .env.example | Two variables of GitHub are missing | audit 12 docs | cosmetic | Fixed |
| R-402 | docs-content.ts, run --help | `--no-telemetry` is not in the help of `run`, though the docs say so | audit 12 docs | cosmetic | Fixed |
| R-403 | cloud-api/approve-run.ts | Saying "it's a bug" to one change also drops the new pages saved in that run, and a later break of them passes | audit 12 cloud ran it | high | Fixed |
| R-404 | cloud-api/dashboard/render.ts | Enter on a checkbox of an accepted run takes back all its baselines | audit 12 cloud, browser | medium | Fixed |
| R-405 | cloud-api/db/d1-store.ts | When a member erases their account, the project of the team loses its baselines | audit 12 cloud ran it | medium | Fixed |
| R-406 | cloud-api/scheduler.ts | A page added to a monitor while another page fails gets no baseline, and a later break of it is adopted | audit 12 cloud ran it | medium | Fixed |
| R-407 | cloud-api/migrations/011 | Rolling the migration back turns pictures that nobody chose into baselines | audit 12 cloud ran it | low | Fixed |
| R-408 | cloud-api/scheduler.ts | Saving on the run of a first attempt that failed does nothing | audit 12 cloud ran it | low | Fixed |
| R-409 | github-app/run.ts | A pull request "repairs" the config although the API refuses its settings | audit 12 cloud ran it | low | Fixed |
| R-410 | cli/storage/saved-from.ts | A page that is gone passes, because its baseline seems to be from a branch that is not merged (untracked file, squash merge, baselines saved later on main) | audit 12 CLI ran four cases | high | Fixed |
| R-411 | cli/report, monitor, review | The password of an address with a login is in the report, and after `monitor` and `review` in the baseline branch | audit 12 CLI ran it | high | Fixed |
| R-412 | cli/utils/local-https.ts | `prune-baselines` says that nothing answers when a password has a bare `%` | audit 12 CLI ran it | medium | Fixed |
| R-413 | cli/core/pipeline-run.ts | A page that a plugin adds is listed as not checked although it was | audit 12 CLI ran it | low | Fixed |
| R-414 | cli/render/launch.ts | The fallback without the sandbox misses errors with another text | audit 12 CLI, simulated limits | low | Fixed |
| R-415 | cli/discovery | `prune-baselines` prints "found 0 stories" for a healthy Storybook or Ladle | audit 12 docs and CLI | cosmetic | Fixed |
| R-416 | report.css .rail-top | On a phone the opened list covers the header, the verdict and the progress | audit 12 design, S/list-full-390.png | medium | Fixed |
| R-417 | report.css .rail-foot | In low windows the footer hides the keyboard focus and half the list | audit 12 design, S/foc-320x256.png | medium | Fixed |
| R-418 | cloud-api/dashboard/render.ts | The heading of a run leaves out pages that were not compared | audit 12 design, S/e-mixed-1280.png | medium | Fixed |
| R-419 | cloud-api/dashboard/render.ts | "Not compared" repeats the reason for every page in one endless paragraph | audit 12 design, S/e-down-390.png | medium | Fixed |
| R-420 | cloud-api report and dashboard | "1 page not checked" stands for 21 pages | audit 12 design, S/y-run.png | low | Fixed |
| R-421 | cloud-api/dashboard/render.ts | A green "No regressions" on a run whose pages were not compared | audit 12 design | low | Fixed |
| R-422 | web/styles.css .fg-term-row | With larger text on a phone the results of the sample output are cut off | audit 12 design, S/term-24.png | low | Fixed |
| R-423 | web/styles.css .fg-tested | "Why 3 did not start" is too low to tap | audit 12 design, S/summary.png | low | Fixed |
| R-424 | cli/doctor.ts, guide.ts | `doctor` advises commands that need a global install | audit 12 design | low | Fixed |
| R-425 | cloud-api/dashboard/styles.ts | With a long address the checkbox stands alone above the title | audit 12 design, S/y-longhead.png | cosmetic | Fixed |
| R-426 | web/styles.css .fg-nowrap | A full stop alone at the start of a line after a command | audit 12 design, S/orphan.png | cosmetic | Fixed |
| R-427 | cli/review | `review` answers a person with a sentence about agents and does not name the command to type | audit 12 design | low | Fixed |
| R-428 | cloud-api/db/store.ts | When both owners of a team erase their accounts at the same moment, the team stays without members and its subscription goes on | found by the fixer while testing what the audit only read | medium | Fixed |
| R-429 | cli/core crawl and monitor | A run that searches for pages stops with "Invalid route path" when `monitor` has saved baselines too | found by the fixer in its own sweep | medium | Fixed |
| R-430 | cli and playwright text snapshots | Text snapshots save tokens from the addresses of links in git | found by the fixer in its own sweep | medium | Fixed |
| R-431 | cli/utils/redact.ts | In compact JSON everything from an address to the next `@` is taken for a login, so text snapshots hide real changes | audit 13 CLI ran it, came in with R-430 | medium | Fixed |
| R-432 | cli/prune-baselines.ts | A healthy branch fails for a page of another branch, and the command it is told to run never helps | audit 13 CLI ran it | medium | Fixed |
| R-433 | cli/storage/saved-from.ts | A pull request with a preview address fails for a page that main added later, with the wrong advice | audit 13 CLI ran it | low | Fixed |
| R-434 | cli/report/console.ts | "Baselines unchanged" although a text snapshot was saved | audit 13 CLI ran it | cosmetic | Fixed |
| R-435 | cli/review | `review` saves the picture but not the text snapshot of a page, so its mismatch stays | audit 13 CLI saw it | low | Fixed |
| R-436 | cli/render/launch.ts | When Chromium times out on its start, the second try doubles the wait | audit 13 CLI read it | low | Fixed |
| R-437 | cloud-api/alerts/index.ts | A regression that began before a monitor had an alert channel is never alerted, also after a channel is added | audit 13 cloud ran it | medium | Fixed |
| R-438 | cloud-api/db/d1-store.ts | A monitor handed over on an erasure can stay on with nobody to alert, and nobody is told | audit 13 cloud ran it | medium | Fixed |
| R-439 | github-app/run.ts | The check blames the configuration for refusals that have another reason, and names the teams of the key's owner | audit 13 cloud ran it, came in with R-409 | medium | Fixed |
| R-440 | cloud-api/billing | Two changes of a plan in one second, delivered in reverse, can leave the older plan; a second purchase processed before the first ends can leave a paying team on Free | audit 13 cloud, permutation test and reading | low | Fixed |
| R-441 | docs-content.ts, llms-full.txt | The docs say that AI gets only regressions, but pages with a small change under the limit are sent too | audit 13 docs ran it with a fake provider | medium | Fixed |
| R-442 | docs-content.ts | "What leaves your machine" misses the page's path, the size of the change, the accessibility rules and the second request | audit 13 docs ran it | low | Fixed |
| R-443 | .well-known/mcp.json | The command for the report fails in a new project, because its folder is missing | audit 13 docs ran it | low | Fixed |
| R-444 | integrations/vercel/manifest.yml | The listing promises a summary on the pull request that nothing posts | audit 13 docs | low | Fixed |
| R-445 | cloud-api/dashboard/styles.ts | With large text the question bar takes up to two thirds of a phone and hides the focus; an accepted run is partly covered at normal size too | audit 13 design, S/dk-320-568-partlysaved.png | medium | Fixed |
| R-446 | web/styles.css .fg-matrix | With 200% text on a desktop the comparison table leaves its sheet | audit 13 design, S/sx-comparisons-1280-32.png | medium | Fixed |
| R-447 | web/styles.css .fg-table thead | Hidden table headers make docs pages scroll sideways with larger text | audit 13 design, S/sx-docsinstallation-390-32.png | low | Fixed |
| R-448 | web/styles.css header, footer | "Menu" and the theme switch leave a 320 px screen with 200% text | audit 13 design, S/sx-docsquickstart-320-32.png | low | Fixed |
| R-449 | report.css .rail-top | The verdict runs under "All shots" with 200% text at 320 px | audit 13 design, S/f-full320list.png | low | Fixed |
| R-450 | cloud-api/dashboard/render.ts | A green "No regressions" remains when one page passes beside pages that are not compared | audit 13 design, S/d-run-new-again-390.png | low | Fixed |
| R-451 | web and dashboard styles | With 200% text on a phone words break in the middle or are cut | audit 13 design, S/webforced.png | cosmetic | Fixed |
| R-452 | cloud-api/dashboard/format.ts | Titles of runs separate a number from its words | audit 13 design, S/d-run-mixed-1920.png | cosmetic | Fixed |
| R-453 | cli/report/verdict.ts | "2 pages not checked, because it answered" | audit 13 design, pr.out | cosmetic | Fixed |
| R-454 | cli/report/console.ts | One long address makes the table wider than the terminal | audit 13 design, measured | low | Fixed |
| R-455 | cloud-api/alerts/index.ts:78 | A check that fails as a whole alerts again at every check, because its error text holds a changing log path | audit 14 hosted, p1.test.ts | medium | Fixed |
| R-456 | github-app/run.ts:379 | A pull request that repairs a config is told that the Cloud API gave no answer, although it refused because of the account | audit 14 hosted, g1.test.ts | cosmetic | Fixed |
| R-457 | cloud-api/billing | When one of two subscriptions ends while the other is unpaid, the team has no linked subscription, and a checkout could add one more | audit 14 hosted, 4 of 4000 histories | low | Fixed |
| R-458 | cloud-api/alerts | A PagerDuty incident stays open when its monitor is paused or its plan ends | audit 14 hosted, from reading | low | Fixed |
| R-459 | cloud-api/billing | Ten tests of the billing order gave the wrong plan on a machine under load | gate g10, logs/g10/t-cloud-api.txt | high | Fixed |
| R-460 | cli/plugins/figma.ts:366 | Results of the Figma plugin look like a second result of the page in terminal, report and comment, with the wrong limit | audit 14 docs, figma.png | medium | Fixed |
| R-461 | cli/core/pipeline-run.ts:629 | With AI on, the Figma design is sent to the provider as if it were a baseline, and the docs do not say so | audit 14 docs, fake provider | medium | Fixed |
| R-462 | create-frontguard-plugin/templates.ts:149 | The scaffold declares a ctx argument that four hooks never get, so using it stops the run | audit 14 docs, repro | medium | Fixed |
| R-463 | cli/cli/guide.ts:193 | `guide ci` does not ask for the whole history, and `guide diffing` describes old pruning | audit 14 docs | low | Fixed |
| R-464 | cli/cli/guide.ts:30 | The config of `guide setup` needs the package in the project, and the guide does not say so | audit 14 docs, repro | low | Fixed |
| R-465 | web/docs-content.ts:1675 | maxCalls counts requests, also for fixes, not pages | audit 14 docs | low | Fixed |
| R-466 | web/docs-content.ts:259 | The Playwright API page misses the status `replaced` | audit 14 docs | low | Fixed |
| R-467 | web/docs-content.ts:1943 | The text-snapshot page names only the command that saves every page, not `review` | audit 14 docs | cosmetic | Fixed |
| R-468 | web/docs-content.ts:965 | The settings table says that AI describes regressions only | audit 14 docs | cosmetic | Fixed |
| R-469 | cli/plugins/performance | With the Figma plugin before it, the performance plugin lists a page twice | audit 14 docs, terminal | cosmetic | Fixed |
| R-470 | web/docs-content.ts:1406 | The documented prune job cannot confirm that most pages are gone without an edit of the workflow | audit 14 docs | low | Fixed |
| R-471 | web/docs-content.ts:1854 | trackRegressions is described for every metric, but covers four | audit 14 docs | cosmetic | Fixed |
| R-472 | cli/storage/saved-from.ts wayOut | The advised `discover.exclude: ["/product"]` also leaves out `/products`, and prune then removes their baselines | audit 14 command line, folder X | high | Fixed |
| R-473 | cli/utils/redact.ts | A password with a bracket or quote in `baseUrl` is printed, and doctor no longer warns | audit 14 command line, folder R | medium | Fixed |
| R-474 | cli/utils/redact.ts PARAM_RE | A token with a pipe, such as of Laravel Sanctum, is cut at the pipe, and the secret part goes into git | audit 14 command line, folder Z | medium | Fixed |
| R-475 | cli/storage/saved-from.ts elsewhereNote | For an app that answers 200 for every page the advised prune command finds nothing | audit 14 command line, folder V | low | Fixed |
| R-476 | create-frontguard-plugin/tsconfig | The scaffold does not build with TypeScript 6, because `rootDir` is missing | audit 14 command line, TS5011 | low | Fixed |
| R-477 | cli/storage/saved-from.ts isBuiltElsewhere | A CI service name such as `http://web:3000` counts as a preview and gets the advice to merge main | audit 14 command line, from reading | low | Fixed |
| R-478 | cli/report/html.ts:351 | A shared reason with "it" goes into the report unescaped, so a branch name can run a script, and the notice ends in ". ." | audit 14 design, dot-1280.png and rep/inj | high | Fixed |
| R-479 | cloud-api/dashboard/styles.ts:126 | "2 pages not compared" covers the stability score between 601 and 900 px | audit 14 design, F-overlap-768.png | medium | Fixed |
| R-480 | web/styles.css:334 | The menu does not scroll, so its last link is out of reach in a low window | audit 14 design, F-menu-568x320.png | medium | Fixed |
| R-481 | web/styles.css:559 | "2 of 5" on the home page covers the sentence beside it with larger text on a wide screen | audit 14 design, F-2of5-1920-32.png | medium | Fixed |
| R-482 | cli/report.css .finding | With large text on a phone the reason a shot failed is cut | audit 14 design, err32-errors-390.png | low | Fixed |
| R-483 | cloud-api/dashboard/styles.ts .bar-end | "Sign out" stands between the logo and the navigation at 600 to 760 px | audit 14 design, F-header-640.png | low | Fixed |
| R-484 | cloud-api/dashboard/styles.ts | In print the question bar covers a notice, and buttons print | audit 14 design, F-print-1.png | low | Fixed |
| R-485 | cloud-api/dashboard/render.ts:363 | "Nobody is alerted" is 17 px high on touch screens | audit 14 design, d16-monitors-390.png | low | Fixed |
| R-486 | web/pricing | "See a real report" sticks out of its card at 320 px with text of twice the size | audit 14 design | low | Fixed |
| R-487 | web and dashboard | Words still break in the middle with text of twice the size: comparison table, links to the next article, captions | audit 14 design | low | Fixed |
| R-488 | web, report, dashboard | Fixed pixel sizes beside text that grows: report list, "64 px added", "40m ago", hero, "Copy article" | audit 14 design | cosmetic | Fixed |
| R-489 | cloud-api/dashboard/styles.ts | With large text the question bar covers part of the control with the focus | audit 14 design | cosmetic | Fixed |
| R-490 | cli/report | Text snapshots have three names in terminal, comment and report | audit 14 design | cosmetic | Fixed |
| R-491 | cli/discovery/crawler.ts isExcluded | `discover.exclude: ["^/admin/.*"]` leaves out nothing and says nothing, because a pattern with * is never a regular expression | audit 15 docs, p1 | medium | Fixed |
| R-492 | cli/core/config.ts discoverSchema | The advised `discover.exclude` alone is an invalid config, and with `startUrl` it switches a project to crawling | audit 15 docs, p2 | medium | Fixed |
| R-493 | mcp/README.md:116, skills mcp.md:33 | MCP docs do not explain results compared with a design | audit 15 docs | low | Fixed |
| R-494 | docs/launch | Launch drafts pin 0.2.2 and describe features of 0.3.0 | audit 15 docs, npm dist | low | Fixed |
| R-495 | create-frontguard-plugin/README.md:42 | The README lists 6 of the 9 hooks of the lifecycle template | audit 15 docs | cosmetic | Fixed |
| R-496 | cli/core/pipeline-pages.ts:180 | A page that every run compared can answer 404 and the run passes, when `discover.exclude` matches its name only with the last slash | audit 15 cli, pB | high | Fixed |
| R-497 | cli/cli/prune-baselines.ts:140 | `prune-baselines --apply` deletes the baseline of a page that every run uses: last slash (`["/docs/"]`) or start page (`["^/$"]`) | audit 15 cli, pB | high | Fixed |
| R-498 | cli/core/pipeline-discover.ts:88 | The advised exclude for two pages that share a baseline file has no effect when they end in a slash | audit 15 cli, pC | medium | Fixed |
| R-499 | cloud-api/billing/cancel.ts:42 | Deleting a team or account with two paid subscriptions cancels only one, and Stripe keeps charging the other | audit 15 hosted, d2 | medium | Fixed |
| R-500 | cloud-api/scheduler.ts:685 | The PagerDuty incident "monitor disabled" is closed by the next cron tick | audit 15 hosted, n2 | low | Fixed |
| R-501 | cli/utils/redact.ts:98 | A token with an unencoded pipe or in braces under `key`, `code`, `auth`, `pass` or `session` stays in the page name | audit 15 hosted, n2 w2 | low | Fixed |
| R-502 | cloud-api/scheduler.ts endStoppedIncidents | A hanging PagerDuty can delay all checks of a tick by minutes, because incidents are closed one after another first | audit 15 hosted, by reading | low | Fixed |
| R-503 | cloud-api repair check | A pull request that repairs the config but names a project of another team blames the account and stays neutral | audit 15 hosted, by reading | low | Fixed |
| R-504 | cli/report.css:392 | On narrow screens the focus ring of the size tabs is cut off, and a tab is not scrolled into view (also: ring of code boxes on the website) | audit 15 design, F-tabs-zoom | medium | Fixed |
| R-505 | cloud-api/dashboard/styles.ts:357 | The main links in dashboard lists are 16 px high on touch | audit 15 design | low | Fixed |
| R-506 | cloud-api/dashboard/styles.ts:315 | "Sign out" stands between logo and navigation or before the plan at 549-560 and 674-760 px | audit 15 design, F-header | low | Fixed |
| R-507 | cloud-api/dashboard/styles.ts:362 | Printed run page: pale captions, captions parted from pictures, texts about hidden controls | audit 15 design, F-print-1 | low | Fixed |
| R-508 | web/styles.css .fg-split | With large text the label "This change" is cut on phones | audit 15 design | cosmetic | Fixed |
| R-509 | cli/report/html.ts | `--all-routes` breaks over two lines in the notice | audit 15 design | cosmetic | Fixed |
| R-510 | web SiteHeader | Tab goes on behind the open menu of the website | audit 15 design, F-menu-568 | low | Fixed |
| R-511 | cli stories | A story with a baseline that `storybook.exclude` leaves out is not named as not checked | found while fixing R-496 | low | Fixed |
| R-512 | cli judge mode | Judge mode says nothing about a `discover.exclude` pattern that matches no page | found while fixing R-491 | low | Fixed |
| R-513 | docs-content.ts:636, docs/baselines.md:30 | The prune docs promise that listed routes with `discover` keep their baselines, but only `discover.startUrl` does that | audit 16 docs, F1 | medium | Fixed |
| R-514 | docs-content.ts:870 | The docs say a pattern with a plain * matches anywhere; it has to match the whole path | audit 16 docs, F2 | low | Fixed |
| R-515 | docs/ARCHITECTURE.md:59 | The architecture doc describes the old order of finding pages | audit 16 docs, F3 | low | Fixed |
| R-516 | cloud-api/routes/teams.ts:520 | Any plain team member can delete a project with every baseline, run and image, and the activity log does not say who did | audit 16 hosted, q1 | medium | Fixed |
| R-517 | cloud-api/alerts/index.ts:338 | The incident "monitor was turned off" is closed by the cron tick when the monitor also has another incident | audit 16 hosted, p1 | low | Fixed |
| R-518 | cloud-api/scheduler.ts runMonitor | If PagerDuty, Slack or email does not answer when a monitor is turned off, nobody ever hears about it | audit 16 hosted, p1 | low | Fixed |
| R-519 | cloud-api/index.ts:536 | A pull request that names another team's project stays neutral when the key has a teamId | audit 16 hosted, h1 | low | Fixed |
| R-520 | cloud-api/billing/cancel.ts, routes/billing.ts | Deleting a team may fail for ever on an abandoned first payment, and a late payment with an unknown price is not cancelled | audit 16 hosted, by reading | low | Fixed |
| R-521 | cli/cli/doctor.ts:229 | `doctor` calls a valid config invalid when the folder is not a git repository and `discover.exclude` is set | audit 16 cli, ng | low | Fixed |
| R-522 | cli/cli/doctor.ts:229 | `doctor` calls a pattern useless that is in use when the baselines are only on origin | audit 16 cli, p4c | low | Fixed |
| R-523 | cli advice texts | The run and `doctor` advise removing a pattern that guards against an expired login, and the advised new file holds a redacted login | audit 16 cli, remarks 2 and 3 | cosmetic | Fixed |
| R-524 | web Strip.tsx | A picture of the film strip that has the keyboard focus can stay mostly off screen | audit 16 design, F-strip-430 | low | Fixed |
| R-525 | web/styles.css @media print | Printed website pages have pale text where the screen shows dark film, and print buttons | audit 16 design, F-print-home | low | Fixed |
| R-526 | cli/report.css:346 | The focus ring of an expandable notice in the report has no top and bottom edge (also: docs menu of the website) | audit 16 design, F-notice-16 | cosmetic | Fixed |
| R-527 | cloud-api/dashboard/format.ts:57 | The hosted report counts changes differently from its table and the run page | audit 16 design, b4 a4 | cosmetic | Fixed |
| R-528 | cloud-api/dashboard/styles.ts:357 | The address on the monitor page is a 17 px high link on touch | audit 16 design | cosmetic | Fixed |
| R-529 | cloud-api hosted report footer | The hosted report names the version of the service, 0.2.1, as if it were the version of Frontguard | audit 16 design, suspicion | cosmetic | Fixed |
| R-530 | cli/cli/review | Terminal review prints a raw audit line for each accepted page | audit 16 design, suspicion | cosmetic | Fixed |
| R-531 | web Strip.tsx | A frame of the strip that got the focus before the scripts were loaded is scrolled away | complete check run g13 | low | Fixed |
| R-532 | cli/storage/git-orphan.ts init | `review` in a one-branch clone starts a second, unrelated baseline branch, and the documented steps never recover from it | audit 17 cli, b5 | medium | Fixed |
| R-533 | cli/cli/prune-baselines.ts | Without a config file the advised prune command cannot run | audit 17 cli, n1 | low | Fixed |
| R-534 | cli/storage/prune-baselines.ts | `prune-baselines --apply` succeeds on diverged baselines, and sharing the result overwrites newer ones | audit 17 cli, c2 | low | Fixed |
| R-535 | cli doctor, prune texts | `doctor` says there are no baselines when origin cannot be reached; prune does not name stories that `frontguard.skip` keeps; two time limits differ | audit 17 cli, suspicions | cosmetic | Fixed |
| R-536 | cloud-api/routes/teams.ts:462 | When a member is removed or leaves, the monitors of that person in the team's project stop, open incidents close, and nobody is told | audit 17 hosted, A1 I1 | medium | Fixed |
| R-537 | cloud-api/scheduler.ts:126 | One failed database call while a monitor is turned off leaves it off for good, and no channel is told | audit 17 hosted, A1 | low | Fixed |
| R-538 | cloud-api alerts, redact.ts | A stop email after a rename may count as refused; `redact` overflows the stack on very long queries | audit 17 hosted, suspicions | low | Fixed |
| R-539 | docs-content.ts:883 | The docs say an answer of 400 or more is always an error, but a page that answers so and looks like its baseline passes with a warning | audit 17 hosted, F1 | low | Fixed |
| R-540 | cli/cli/prune-baselines.ts | With one config for pages and one for stories in one folder, as the docs advise, pruning with the pages config deletes every story baseline without a question | audit 17 docs, lp | high | Fixed |
| R-541 | cli/cli/prune-baselines.ts:289 | Listed routes with a story runner in one config make prune remove nothing, with a wrong reason | audit 17 docs, sb | low | Fixed |
| R-542 | docs-content.ts:2114 | The docs say `onError` returning true carries on, but the run ends without a report | audit 17 docs, hk | low | Fixed |
| R-543 | docs-content.ts:1029 | The docs understate when usage events are sent | audit 17 docs, tel | low | Fixed |
| R-544 | web Strip.tsx:73 | Tapping a cut-off frame of the film strip often does nothing, because the strip scrolls while the finger is down | audit 17 design, F-tap; caused by R-524 | medium | Fixed |
| R-545 | web/styles.css @media print | Printed docs cut off long lines of code | audit 17 design, F-print-cut | low | Fixed |
| R-546 | web/styles.css @media print | The printed comparison table shows only one of the five other tools | audit 17 design, pp-cmp-1 | low | Fixed |
| R-547 | web/styles.css:649, cli/report.css:310 | Focus rings lose their sides in "On this page", in the list of shots and in tables | audit 17 design, F-rings | cosmetic | Fixed |
| R-548 | cloud-api/dashboard/format.ts:60 | The title of the hosted report can be read as "not enough to fail" for the whole run | audit 17 design, d16-mixrep | cosmetic | Fixed |
| R-549 | cli/report.css:95,155 | With very large text a button and a long branch name leave the report page | audit 17 design, F-diffbtn-32 | cosmetic | Fixed |
| R-550 | web/styles.css:756 | With very large text the status dots on /status stand above their text | audit 17 design, F-status | cosmetic | Fixed |
| R-551 | cli prune-baselines | `prune-baselines` shows a raw git error in a repository without a commit | audit 17 design, F8 | cosmetic | Fixed |
| R-552 | cloud-api/alerts/index.ts tellChannels | A check that is under way when the plan ends says "fine again", and the stop is told a second time | audit 18 hosted, H1 T1; new in audit 17 | medium | Fixed |
| R-553 | cloud-api/scheduler.ts, render.ts:537 | After the plan is back, the reason and the incident of the stop stay until the next check, up to 7 days | audit 18 hosted, H2 | low | Fixed |
| R-554 | cloud-api monitor page | A result saved after a stop shows "Passed" beside "turned off", and stops count as failed checks in the stability score | audit 18 hosted, suspicions | cosmetic | Fixed |
| R-555 | cli/storage/other-configs.ts:138 | Two configs that find their own pages at different addresses block each other's prune for good, also with `--confirm-gone` | audit 18 cli, p1 s2; new in audit 17 | medium | Fixed |
| R-556 | cli/storage/baseline-state.ts:64 | A clone whose remote is not called origin, or a fork without the branch, ignores existing baselines and starts a second branch | audit 18 cli, r1 | low | Fixed |
| R-557 | cli/plugins/text-snapshot.ts:140 | With the text snapshot config from the docs, one page without the element makes `update-baselines` save nothing, after 30 s for each page | audit 18 docs, tx | medium | Fixed |
| R-558 | cloud-api/README.md:72 | "More than two days ago" is not what decides whether the end of a plan is told | audit 18 docs, script | cosmetic | Fixed |
| R-559 | cli/report.css:263 | The report's "Undo" button leaves the screen on phones when the route is long, or with very large text | audit 18 design, F-undo-320 | medium | Fixed |
| R-560 | cloud-api/dashboard/render.ts:541 | A monitor that was resumed still says that it is disabled | audit 18 design, resume.png | low | Fixed |
| R-561 | cloud-api/dashboard/render.ts:553 | The notice about a stopped monitor speaks of its reader as somebody else and gives no next step | audit 18 design, B1 | cosmetic | Fixed |
| R-562 | cli/report.css:350 | The focus ring of a notice that opens cuts through its text | audit 18 design, Z-notice | cosmetic | Fixed |
| R-563 | cli/doctor.ts | `doctor` says "run the line below", but prints all on one line | audit 18 design, D5 | cosmetic | Fixed |
| R-564 | cli/review-command.ts:129 | `review` without an earlier run gives no next step | audit 18 design, D6 | cosmetic | Fixed |
| R-565 | cloud-api/scheduler.ts runMonitor, alerts/index.ts | One failed step while an alert is sent delays a real alert by a whole interval, up to 7 days, or skips metering | audit 19 hosted, F1 F2 F3 | medium | Fixed |
| R-566 | cloud-api/routes/monitors.ts PATCH | After its address or pages change, a monitor says "Passed" for something it never opened, up to 7 days | audit 19 hosted, P1 | medium | Fixed |
| R-567 | cloud-api/routes/monitors.ts shown | The API reports a monitor that is not checked because of its plan as on and passed | audit 19 hosted, P1 | low | Fixed |
| R-568 | cloud-api/stop-reasons.ts:16 | The notice about a stopped monitor advises a resume that does not help, and is wrong after an account deletion | audit 19 hosted, E1 F1 | cosmetic | Fixed |
| R-569 | cloud-api endAlertsAfterToggle, checkMonitor | A failed call during a pause leaves the record of a stop; a lease is cleared without looking whose it is | audit 19 hosted, suspicions | low | Fixed |
| R-570 | cli/storage/baseline-state.ts:115 | A project cannot save its first baselines when any other git remote has a `frontguard-baselines` branch, also of another project | audit 19 cli, p3 p10; new in audit 18 | medium | Fixed |
| R-571 | cli/storage/other-configs.ts:35 | Pruning without a login removes the baselines of pages that only the signed-in config of the same site can open | audit 19 cli, p1; new in audit 17 | medium | Fixed |
| R-572 | cli/storage/baseline-state.ts:96,119 | Without a remote called origin, newer baselines there go unnoticed, and an unreachable remote counts as "no baselines" | audit 19 cli, b5 p11 | low | Fixed |
| R-573 | cli/storage/baseline-state.ts:137 | The push command with a comment behind it fails in zsh | audit 19 cli; new in audit 18 | low | Fixed |
| R-574 | cli+playwright text-snapshot.ts | A text that comes back reads "was  now …"; late texts and partial runs get no or a wrong hint | audit 19 cli, p4 pw1 | cosmetic | Fixed |
| R-575 | cli/storage/saved-from.ts:65 | A custom `outputDir` counts as uncommitted work, so a page saved on a branch can fail other branches | audit 19 docs, t4 | medium | Fixed |
| R-576 | packages/playwright/README.md textSnapshot | The README of the Playwright plugin does not say what happens when the element of a text snapshot is not on the page | audit 19 docs, pwt | low | Fixed |
| R-577 | integrations/github-app/manifest.yml | The app manifest leads to a setup page that does not exist, and may list events that GitHub refuses there | audit 19 docs | low | Fixed |
| R-578 | cloud-api/dashboard/render.ts:228,249,893 | The dashboard still shows the stop of a monitor as an error in the result, the strip, the list and the history filter | audit 19 design, M1 M3 M4 M6 | low | Fixed |
| R-579 | cloud-api/dashboard/render.ts:568,929 | Stability differs between the list of monitors and the page of a monitor | audit 19 design, M6 M2 | cosmetic | Fixed |
| R-580 | cli/report/html.ts:345, pr-comment.ts:451, text-snapshot.ts:181 | Texts on changed text and on sharing read badly: a comment inside the command, an empty side, two explanations, "different" for texts not compared | audit 19 design, RC TX16 cm2 | cosmetic | Fixed |
| R-581 | cli/plugins/text-snapshot.ts:53 | A changed text snapshot shows the same words for "was" and "now" when the change comes after the first 77 characters | audit 20 docs, ar | medium | Fixed |
| R-582 | cli/core/plugin-registry.ts:68,159 | `plugin uninstall` says "Uninstalled" when it removed nothing, and `plugin list` prints a name that cannot be used for a scoped plugin | audit 20 docs, scaf | low | Fixed |
| R-583 | cli/core/plugin-registry.ts | With pnpm, a failed `plugin install` gives no reason | audit 20 docs | low | Fixed |
| R-584 | CHANGELOG.md:135 | A line still says that a new channel hears of a problem at the next check | audit 20 docs | cosmetic | Fixed |
| R-585 | docs/ARCHITECTURE.md:44,48 | The architecture page calls `branding/` unused, although the design tokens are there, and leaves out three scripts | audit 20 docs | cosmetic | Fixed |
| R-586 | cli/storage/saved-from.ts baselineRemote | With two remotes and none called origin, the remote of the baselines changes with the branch, so a run can use old baselines and pass | audit 20 cli, dev t1; new in audit 19 | high | Fixed |
| R-587 | cli/storage/git-orphan.ts:590 | The first baselines cannot be saved in a git repository with SHA-256 | audit 20 cli, g1 | low | Fixed |
| R-588 | cli/storage/own-files.ts | An empty `{}` in a file with the name of a report counts as a file of Frontguard | audit 20 cli, suspicion | cosmetic | Fixed: Checked, nothing to change: the plugins write an empty object themselves when a run measured nothing |
| R-589 | cloud-api/src/dashboard/render.ts:325 | After the first check could not start because the minutes were used up, the list says "Your site looks right" in the next month, about a site that was never opened | audit 20 design, F1 | low | Fixed |
| R-590 | cloud-api/src/dashboard/render.ts:341 | "No problems so far" when no watched site has been checked and another one is paused | audit 20 design, F2 | cosmetic | Fixed |
| R-591 | cli/report/assets/report.client.js:372 | The report and `init` offer a push that cannot work when the repository has no remote | audit 20 design, F4 | cosmetic | Fixed |
| R-592 | cli/review-command.ts:645 | Without a remote, `review` prints a line that falls out of the indent | audit 20 design | cosmetic | Fixed |
| R-593 | cloud-api/src/db/store.ts:1455 | With the store in memory, stability differs between list and page after a change of the address | audit 20 design, F3 | cosmetic | Fixed |
| R-594 | integrations/github-app/src/run.ts:558 | The GitHub App check passes a broken page when GitHub does not hand over the configuration: the run goes on with the defaults | audit 20 hosted, G1 and G2 | high | Fixed |
| R-595 | cloud-api/src/dashboard/render.ts:735 | Accepting a check of an earlier address says that it is saved, but it has no effect | audit 20 hosted, M2 and M3 | low | Fixed |
| R-596 | integrations/github-app/src/run.ts | When GitHub refuses to create the check once, the run goes on without one, and a required check never appears | audit 20 hosted, suspicion | low | Fixed |
| R-597 | apps/web/sample/build.mjs | The sample report on the website would say that the repository has no remote (new with R-591) | found while checking the rebuilt files | low | Fixed |
| R-598 | apps/web links to the sample report | Links to the sample report go through a redirect, which costs phones a round trip and puts its largest content at the limit of 2.5 s | own check, Lighthouse | low | Fixed |
| R-599 | cloud-api/src/index.ts:1008 | A reviewer who deletes a colleague's accepted run is told that only a reviewer can do it | audit 21 hosted, L1 | low | Fixed |
| R-600 | integrations/github-app/src/run.ts and state.ts | If the Worker dies right after a check was created or taken from the waiting list, the check stays open for ever | audit 21 hosted, fault simulation | low | Fixed |
| R-601 | cloud-api/src/scheduler.ts:806 | Many monitors that wait for minutes may reach the limit of D1 queries per tick (to be measured) | audit 21 hosted, suspicion | low | Fixed |
| R-602 | cli/utils/text-change.ts:9 | A changed text snapshot without spaces (Japanese, Chinese, a long address) still shows the same words for "was" and "now" | audit 21 docs, run with the command line | medium | Fixed |
| R-603 | integrations/github-app/README.md:104 | The README promises use with GitHub Enterprise Server and without internet, which the code cannot do | audit 21 docs | low | Fixed |
| R-604 | cli/init.ts:600 | In a repository without a remote, `init` prints a heading outside of the indent | audit 21 docs | cosmetic | Fixed |
| R-605 | integrations/vercel/README.md:194 | The list of what the Vercel integration imports is not complete | audit 21 docs | cosmetic | Fixed |
| R-606 | web docs-content.ts:2158 | The plugin guide leaves out bun | audit 21 docs | cosmetic | Fixed |
| R-607 | apps/demo/README.md:38 | The steps to run the published command line do not say that a browser has to be installed | audit 21 docs | cosmetic | Fixed |
| R-608 | cli/storage/saved-from.ts baselineRemote | With two remotes that both have baselines and none called origin, the current branch or the alphabet decides which ones are used, so a regression can pass | audit 21 cli, dev and ci4; rest of R-586 | high | Fixed |
| R-609 | cli/review-command.ts | `review` with an older report replaces newer approved baselines with an older picture without a word | audit 21 cli, cl | medium | Fixed |
| R-610 | cli/discovery/crawler.ts:75 | The crawler removes the last slash of links, so pages that answer only with it count as 404 and are not checked | audit 21 cli, slash.mjs | medium | Fixed |
| R-611 | cli capture and update-baselines | An expired login is saved as the baseline of every protected page without a warning | audit 21 cli, ex | low | Fixed |
| R-612 | cli/core/config.ts:1150 | The config that `init` writes for Astro says that route files name the pages, but links are followed | audit 21 cli | cosmetic | Fixed |
| R-613 | cli/core/plugin-registry.ts run() | With pnpm, a warning in the error output still hides why an install failed | audit 21 cli, suspicion | cosmetic | Fixed |
| R-614 | cloud-api/src/dashboard/render.ts:329 | The list of monitors says "not checked yet" in its summary and "Not checked" in the row of the same site, so the counts do not match the rows | audit 21 design, V1.png | cosmetic | Fixed |
| R-615 | cloud-api dashboard, printed run page | A printed run page can have empty places for screenshots that were not scrolled to (to be checked) | audit 21 design, suspicion, PR2.png | cosmetic | Fixed |
| R-616 | cloud-api/src/scheduler.ts:429 | A monitor whose checks begin but never finish shows "Passed" for ever, without an alert | audit 22 hosted F1, S1 | medium | Fixed |
| R-617 | cloud-api/src/storage/purge-team-blobs.ts:32 | A project, team or account with many runs can never be deleted, because each try starts again and goes past the query limit | audit 22 hosted F2 | medium | Fixed |
| R-618 | cloud-api/src/index.ts:994, routes/teams.ts:520 | Deleting a queued run or its project leaves its GitHub check open and does not give the quota back | audit 22 hosted F3, A2 | low | Fixed |
| R-619 | cloud-api/src/storage/persist-screenshots.ts:209 | Each saved picture costs four database queries, so a large run with many changes can end without a result | audit 22 hosted F4, P1 and P3 | medium | Fixed |
| R-620 | cloud-api/src/routes/auth.ts | A changed email address of GitHub is never taken over, so an invitation to it is refused | audit 22 hosted F5, F1.test.ts | low | Fixed |
| R-621 | cloud-api/README.md:173 and DECISIONS.md:403 | The limits of Cloudflare D1 in the docs may be out of date | audit 22 hosted F4 | low | Fixed |
| R-622 | cloud-api/src/runner/daytona-runner.ts:654 | All pictures of a run are in memory at once, which may exceed the memory of a Worker (to be measured) | audit 22 hosted, suspicion | low | Fixed |
| R-623 | web docs-content.ts:1948 and cli/report/console.ts:584 | The docs and the terminal say that `review` saves a changed text of a page whose picture changed within the limit, but it does not | audit 22 docs F1, run | low | Fixed |
| R-624 | integrations/github-app/README.md:169 | The README does not say which addresses of previews are accepted, so one on an own domain waits 30 minutes and ends neutral | audit 22 docs F2, run | low | Fixed |
| R-625 | cloud-api/README.md:109 and openapi.json:91 | The docs do not say that an Idempotency-Key with other routes answers 409 | audit 22 docs F3 | cosmetic | Fixed |
| R-626 | cli/core/pipeline-pages.ts:290 | The warning about an expired login is only in the terminal, not in the report or the comment, and a later run does not name the cause | audit 22 design D1, LG.png | low | Fixed |
| R-627 | apps/web/src/styles.css:223 | On phones the underline of the command in the sample terminal is broken | audit 22 design D2, t1c.png | cosmetic | Fixed |
| R-628 | cloud-api/src/dashboard/render.ts:380 | The list of monitors gives a "Last run" time for a turn that opened nothing | audit 22 design D3 | cosmetic | Fixed |
| R-629 | cloud-api/src/dashboard/render.ts sayMissing | The note on a printed run is wrong for a single screenshot | audit 22 design D4 | cosmetic | Fixed |
| R-630 | cli/discovery/crawler.ts nameFor | On a Vite dev server with several HTML pages, a page linked as `/nested/` is opened as `/nested`, which shows the home page, so a broken page passes | audit 22 cli, vmpa | high | Fixed |
| R-631 | cli/discovery/crawler.ts nameFor | A link with a last slash that a script redirects gets another name than before, so CI fails with new pages after an upgrade | audit 22 cli, o-spa | low | Fixed |
| R-632 | cli/core/pipeline-pages.ts | The warning about a login lists each page twice after a crawl | audit 22 cli, spa5505 | cosmetic | Fixed |
| R-633 | cli/render/playwright.ts landed | The warning about a login is wrong for pages whose actions log in | audit 22 cli, au | cosmetic | Fixed |
| R-634 | cli/storage/baseline-state.ts | When one of several remotes with baselines cannot be reached, nobody says that its baselines may be newer | audit 22 cli, suspicion | low | Fixed |
| R-635 | CHANGELOG.md:44 | Says that deleting a project or team answers 503 when images stay | audit 23 docs | low | Fixed |
| R-636 | CHANGELOG.md:230 | Says that a team's subscription ends after its images; it ends first | audit 23 docs | low | Fixed |
| R-637 | docs/ARCHITECTURE.md:136 | Names a removed module and not all jobs of the cron | audit 23 docs | cosmetic | Fixed |
| R-638 | apps/web/src/lib/docs-content.ts:1286 | The JSON field `otherPages` is not documented, and the row of `auth` says that only saving warns | audit 23 docs | cosmetic | Fixed |
| R-639 | cli/discovery/crawler.ts nameFor | The name of a crawled page can gain or lose its last slash between runs, then every command stops with exit 2, and the printed advice drops the page from the check | audit 23 cli 1 | high | Fixed |
| R-640 | cli/discovery/crawler.ts:236 | On Vite a broken page still passes when the crawl does not start at `/` and the titles are equal | audit 23 cli 2 | medium | Fixed |
| R-641 | cli/discovery/crawler.ts:377 | A crawl refuses to run when one link redirects to `/dash/` and another leads to `/dash/` | audit 23 cli 3 | medium | Fixed |
| R-642 | cli/storage/baseline-state.ts:69 | A second remote that does not answer fails CI, and the message blames the healthy one | audit 23 cli 4 | low | Fixed |
| R-643 | cloud-api/src/run-pipeline.ts cancelQueuedRun | Deleting a queued run turns a required GitHub check neutral, so the pull request can be merged with nothing compared | audit 23 hosted 1 | high | Fixed |
| R-644 | cloud-api/src/storage/persist-screenshots.ts:233 | One stalled image download holds up the other runs of the same person and the erasure of their account | audit 23 hosted 2 | medium | Fixed |
| R-645 | cloud-api/src/db/d1-store.ts eraseAccountUnlocked | Erasing an account leaves an earlier email address of the person, and alerts still go to it | audit 23 hosted 3 | low | Fixed |
| R-646 | cloud-api/src/index.ts DELETE /v1/account | When the GitHub App is down while an account is erased, the check of a queued run stays open, also beyond 100 queued runs | audit 23 hosted 4 | low | Fixed |
| R-647 | cloud-api/src/index.ts | JSON null to the approval form and `?offset=1e99` answer 500, and a payment between the end of the subscription and the deletion of its team stays active | audit 23 hosted, suspicions | low | Fixed |
| R-648 | cli/report/assets/report.css:349 | On phones several notices together squeeze the screenshot to 16 px and it lies over the question | audit 23 design 1 | medium | Fixed |
| R-649 | cloud-api/src/dashboard/render.ts:556 | "See the latest run" opens an older, passed run after a check that did not finish | audit 23 design 2 | low | Fixed |
| R-650 | apps/web/src/lib/docs-content.ts:1563 | In the table of MCP tools the explanation has the narrowest column | audit 23 design 3 | low | Fixed |
| R-651 | cloud-api/src/dashboard/render.ts:801 | No space between a sentence and the notice below it on a run without images | audit 23 design 4 | cosmetic | Fixed |
| R-652 | apps/web/src/styles.css | On phones a `$` stands alone on its line in the Slack article | audit 23 design 5 | cosmetic | Fixed |
| R-653 | cli/cli/index.ts | A mistyped command is not named as one | audit 23 design 6 | cosmetic | Fixed |
| R-654 | cli/cli/review-command.ts | The question of `review` does not say that the page showed a login | audit 23 design, suspicion 2 | low | Fixed |
| R-655 | cli/cli/prune-baselines.ts:169 | `prune-baselines` deletes a baseline that runs still use when the app now links the page with or without its last slash | audit 24 docs 1 | high | Fixed |
| R-656 | cli/core/fingerprint.ts:74 | A listed page in the other slash form gives a false warning that an older version saved its baseline | audit 24 docs 2 | low | Fixed |
| R-657 | cli/cli/index.ts:1113 | The suggested command is often not the one that was meant | audit 24 docs 3 | cosmetic | Fixed |
| R-658 | apps/web/src/lib/docs-content.ts:1286 | `otherPages` holds sentences, and the docs say page names | audit 24 docs 4 | cosmetic | Fixed |
| R-659 | docs/retention.md:5 | Old date | audit 24 docs 5 | cosmetic | Fixed |
| R-660 | cli/core/pipeline-pages.ts findLost | A page that no link leads to any more is opened only as its baseline is called, so a healthy one fails with 404 and the advice removes its baseline | audit 24 cli 1 | high | Fixed |
| R-661 | cli/cli/prune-baselines.ts | `prune-baselines` removes the baseline of a listed page when only the last slash differs | audit 24 cli 2 | medium | Fixed |
| R-662 | cli/render/crop.ts:22 | A page taller than 50,000 px cannot be compared, although only its first `maxHeight` px count | audit 24 cli 3 | medium | Fixed |
| R-663 | cli/render/docker.ts | `--docker` does not rewrite `-uhttp://localhost` | audit 24 cli 4 | cosmetic | Fixed |
| R-664 | integrations/github-app/src/run.ts | Testing a failed commit again after 7 days ends in a neutral check, so the regression can be merged | audit 24 cloud 1 | high | Fixed |
| R-665 | integrations/github-app/src/handler.ts:271 | With a merge queue the required check never appears | audit 24 cloud 2 | medium | Fixed |
| R-666 | apps/web/src/routes/docs/$.tsx:177 | "Copy article" puts every `$` alone on its own line | audit 24 design 1 | medium | Fixed |
| R-667 | cli/report/assets/report.css:350 | With several notices the picture is a thin strip on small phones and in low windows | audit 24 design 2 | low | Fixed |
| R-668 | cloud-api/src/scheduler.ts:89 | A paused monitor says that the check is tried again | audit 24 design 3 | cosmetic | Fixed |
| R-669 | cli/report/assets/report.css:499 | Print can separate the name of a page from its result | audit 24 design 4 | cosmetic | Fixed |
| R-670 | apps/web/src/styles.css:1028 | Print splits a row of a docs table across two sheets | audit 24 design 5 | cosmetic | Fixed |
| R-671 | cli/core/fingerprint.ts:416 | `monitor` with a slash at the end of the address looks up no fingerprint, so `strict` does nothing | audit 25 docs 1 | medium | Fixed: Open pages at one address everywhere |
| R-672 | web/public/openapi.json:488 | The contract does not say that approving needs `confirmHumanReview` | audit 25 docs 2 | low | Fixed: eca83e6 |
| R-673 | cli/report/verdict.ts:163 | "Raise maxHeight" at its maximum, and a wrong number for very wide pages | audit 25 docs 3 | low | Fixed: Open pages at one address everywhere |
| R-674 | cli/core/pipeline-pages.ts:283 | The 404 message names the saved form of the address, not the one it opened | audit 25 docs 4 | low | Fixed: Open pages at one address everywhere |
| R-675 | web/public/openapi.json:4497 | The contract allows an invitation as `owner` | audit 25 docs 5 | low | Fixed: eca83e6 |
| R-676 | web/public/openapi.json | The contract lacks limits of monitors and runs that the API enforces | audit 25 docs 6 | low | Fixed: eca83e6 |
| R-677 | skills/frontguard/references/ci.md | The workflow of the skill posts no comment and keeps no report | audit 25 docs 7 | low | Fixed: Open pages at one address everywhere |
| R-678 | cli/report/console.ts:586 | The hint for text snapshots gives a command that is refused | audit 25 docs 8 | low | Fixed: Open pages at one address everywhere |
| R-679 | web/public/openapi.json:3078 | One text about team members describes every 409 | audit 25 docs 9 | cosmetic | Fixed: eca83e6 |
| R-680 | cli/plugins/figma.ts:35 | A comment promises page names of Figma | audit 25 docs 10 | cosmetic | Fixed: Open pages at one address everywhere |
| R-681 | cloud-api/src/outcome.ts:16 | A comment stands above the wrong constant | audit 25 docs 11 | cosmetic | Fixed: eca83e6 |
| R-682 | cli/report/assets/report.css:350 | In low windows the box of notices ends right below the first one, so nothing says that there are more | audit 25 design 1 | low | Fixed: Open pages at one address everywhere |
| R-683 | cloud-api/src/dashboard/render.ts:702 | A new page shows its picture twice after it was saved or taken back | audit 25 design 2 | cosmetic | Fixed: eca83e6 |
| R-684 | cloud-api/src/dashboard/render.ts notes | A run still asks to save a picture that was just saved | audit 25 design 3 | cosmetic | Fixed: eca83e6 |
| R-685 | cli/report/assets/report.css:499; apps/web/src/styles.css:1031 | Print can separate a heading from its table, and h4 from its text | audit 25 design 4 | cosmetic | Fixed: Open pages at one address everywhere |
| R-686 | cli/render/playwright.ts:604 | Plugins open the 404 page of a page that a run found in the other slash form | audit 25 cli 1 | high | Fixed: Open pages at one address everywhere |
| R-687 | cli/cli/index.ts:128 | `--routes` with the name of the report opens another address than the run, and can save another page as its baseline | audit 25 cli 2 | high | Fixed: Open pages at one address everywhere |
| R-688 | cli/cli/review-command.ts:360 | `review` checks accessibility at the wrong address and without the settings of the page | audit 25 cli 3 | medium | Fixed: Open pages at one address everywhere |
| R-689 | cli/cli/index.ts:178 | `--generate-fixes` and `--verify-fixes` say nothing when the config has no `ai` | audit 25 cli 4 | low | Fixed: Open pages at one address everywhere |
| R-690 | playwright/src/visual-test.ts:687 | The plugin saves a picture of more than 50,000 px that it can never compare | audit 25 cli 5 | low | Fixed: Open pages at one address everywhere |
| R-691 | cli/core/pipeline-pages.ts:246 | A monitored page in the other slash form counts as taken out by a plugin | audit 25 cli 6 | cosmetic | Fixed: Open pages at one address everywhere |
| R-692 | cloud-api/src/billing/cancel.ts:67 | A team subscribed under another Stripe mode can never be deleted, the advice does not help, and an account's screenshots are deleted before that is found | audit 25 cloud 1 | medium | Fixed: 9b2fe03 |
| R-693 | cloud-api/src/expected-pages.ts:45 | A run deleted during its first check reports that storing failed, and the re-run then blocks | audit 25 cloud 2 | low | Fixed: 5b9e67d |
| R-694 | integrations/netlify/lib/core.js:287 | The Netlify plugin gives up on one 5xx answer | audit 25 cloud 3 | low | Fixed: 0859554 |
| R-695 | cloud-api/src/expected-pages.ts BASELINE_LOST | A page whose picture was not stored says to save it, without a form | audit 25 cloud 4 | cosmetic | Fixed: fd60c3c |
| R-696 | integrations/github-app/src/handler.ts | An older check that fails after a newer neutral one stays hidden behind it | audit 25 cloud, suspicion proven | medium | Fixed: 883214a |
| R-697 | apps/web/public/llms-full.txt:139 | The commands save baselines with other settings than they compare with, so a page with a date fails | audit 26 docs 1 | low | Fixed: docs and contract corrected, with tests |
| R-698 | apps/web/public/openapi.json | The 503 of two DELETE operations has the wrong body | audit 26 docs 2 | low | Fixed: docs and contract corrected, with tests |
| R-699 | README.md:267 | Cursor and Windsurf users are sent to the wrong MCP file | audit 26 docs 3 | low | Fixed: docs and contract corrected, with tests |
| R-700 | apps/web/src/lib/docs-content.ts:457 | The sample output of `doctor` has the old hint | audit 26 docs 4 | cosmetic | Fixed: docs and contract corrected, with tests |
| R-701 | cloud-api/src/approve-run.ts:208 | A yes to one change is dropped without a word when another change of the run gets a no, depending on the order of the answers | audit 26 cloud 1 | medium | Fixed: 2b50503 |
| R-702 | cloud-api/src/routes/teams.ts:206 | One database error after a team or role change leaves a person on a paid plan for good | audit 26 cloud 2 | medium | Fixed: 387f07e |
| R-703 | cloud-api/src/index.ts:696 | A run whose insert was committed but answered with an error is never queued, and is refunded twice | audit 26 cloud 3 | low | Fixed: 3e9c4fb |
| R-704 | cloud-api/src/routes/cas.ts:384 | An image uploaded while its team is deleted stays in storage | audit 26 cloud 4 | low | Fixed: ee29eac |
| R-705 | cli/storage/upload-stage.ts:41 | Two apps of one workflow upload pictures to the same address, so a comment can show those of the other app | audit 26 cli 1 | medium | Fixed: Open the page and not the start page |
| R-706 | cli/core/pipeline-update.ts:49 | `update-baselines --routes` can still save the start page for another page when the start page changed too | audit 26 cli 2 | medium | Fixed: Open the page and not the start page |
| R-707 | cli/cli/review-command.ts:368 | `review` checks accessibility at the wrong address when the address has a secret | audit 26 cli 3 | medium | Fixed: Open the page and not the start page |
| R-708 | cli/core/pipeline-update.ts:196 | A page that is meant to look like `/` cannot be saved with `--routes`, and the advice goes in a circle | audit 26 cli 4 | low | Fixed: Open the page and not the start page |
| R-709 | cli/report/verdict.ts:165 | Stray punctuation in the note about cut pages | audit 26 cli 5 | cosmetic | Fixed: Open the page and not the start page |
| R-710 | cli/core/pipeline-pages.ts:293 | "Your config opens" when the address came from `--routes` | audit 26 cli 6 | cosmetic | Fixed: Open the page and not the start page |
| R-711 | cli/core/pipeline-pages.ts | A plugin that rebuilds the pages loses the form of the address, and a healthy page fails | audit 26 cli, suspicion seen in a run | low | Fixed: Open the page and not the start page |
| R-712 | cli/report/assets/report.css:350 | "More below" covers the note that has keyboard focus | audit 26 design 1 | medium | Fixed: with tests |
| R-713 | cloud-api/src/report-html.ts:42 | On phones the hosted report scrolls sideways when a page has a long error | audit 26 design 2 | low | Fixed: 99d9dde |
| R-714 | cli/cli/doctor.ts:434 | `doctor` prints emoji instead of the marks of `run` | audit 26 design 3 | cosmetic | Fixed: with tests |
| R-715 | cloud-api/src/approve-run.ts | Two reviewers who reject the same page can never take it back | cloud agent, while fixing R-701 | medium | Fixed: 96b36e6 |
| R-716 | cloud-api/src/scheduler.ts | A monitor of a removed member can stop with the wrong reason | cloud agent, while fixing R-702 | cosmetic | Fixed: 366b252 |
| R-717 | cli/sandbox/daytona.ts:21, docs-content.ts:1764 | `fixSandbox: 'daytona'` needs more than a key and fails without a reason | audit 27 docs 1 | medium | Fixed: Audit 27, docs |
| R-718 | CONTRIBUTING.md:138 | The documented release steps fail when they are followed literally | audit 27 docs 2 | low | Fixed: Audit 27, docs |
| R-719 | packages/mcp, agents.md, llms-full.txt | The MCP and agent docs give the old meaning of `notSaved` | audit 27 docs 3 | low | Fixed: Audit 27, docs |
| R-720 | CHANGELOG.md:345 | Two items about rejected screenshots contradict each other | audit 27 docs 4 | low | Fixed: Audit 27, docs |
| R-721 | docs-content.ts:957 | `imageUpload` promises pictures that two of its providers never show | audit 27 docs 5 | low | Fixed: Audit 27, docs |
| R-722 | packages/mcp/README.md:166 | The local Cloud API cannot be used as documented | audit 27 docs 6 | low | Fixed: Audit 27, docs |
| R-723 | cli/discovery/storybook-parameters.ts | An ignored area (`rect`) in a story is dropped without a word | audit 27 docs 7 | low | Fixed: Audit 27, docs |
| R-724 | cli/core/types.ts | The published type of `imageUpload.project` names the old default | audit 27 docs 8 | cosmetic | Fixed: Audit 27, docs |
| R-725 | CHANGELOG.md | The item about the last slash promises too much | audit 27 docs 9 | cosmetic | Fixed: Audit 27, docs |
| R-726 | cloud-api/src/review-policy.ts:207 | A reviewer's no to one page stops counting once they accept another page of the run | audit 27 hosted 1 | medium | Fixed: cd7c914 |
| R-727 | cloud-api/src/approve-run.ts, db/d1-store.ts:1106 | Two reviewers who reject different saved pages at the same moment leave one of them as a baseline | audit 27 hosted 2 | low | Fixed: cd7c914 |
| R-728 | cloud-api/src/dashboard/render.ts:728 | "Accept it again to save it" never goes away when the picture was not stored | audit 27 hosted 3 | low | Fixed: cd7c914 |
| R-729 | cloud-api/src/approve-run.ts | A yes from somebody who has left the team can still become a baseline | audit 27 hosted, suspicion 1 | low | Fixed: cd7c914 |
| R-730 | cli/report/assets/report.css:423 | Flip cannot be operated by keyboard or screen reader in a narrow report | audit 27 design 1 | medium | Fixed: With tests |
| R-731 | apps/web/src/styles.css:691 | Tables on the Installation and AI analysis pages cut off their last column | audit 27 design 2 | low | Fixed: With tests |
| R-732 | cloud-api/src/dashboard/render.ts:1097 | The page of one change does not say that it already has an answer | audit 27 design 3 | low | Fixed: cd7c914 |
| R-733 | cloud-api/src/alerts/index.ts:157 | Alert emails and Slack messages have no link to the run or the monitor | audit 27 design 4 | low | Fixed: 3bf5c18 |
| R-734 | cloud-api/src/dashboard/styles.ts:361 | On paper the hosted report splits one page across two sheets | audit 27 design 5 | cosmetic | Fixed: b3c3c48 |
| R-735 | cli/cli/doctor.ts:218 | `doctor` prints the same config warning three times | audit 27 design 6 | cosmetic | Fixed: With tests |
| R-736 | cloud-api/src/teams/invite-email.ts:31 | Two emails are wider than a phone | audit 27 design 7 | cosmetic | Fixed: 3bf5c18 |
| R-737 | cli/cli/baseline-confirm.ts:31 | A line falls out of the indent when a save is refused | audit 27 design 8 | cosmetic | Fixed: With tests |
| R-738 | cloud-api/src/dashboard/styles.ts | In forced colors a wrapped heading of the hosted report loses the bottom of its letters | audit 27 design, suspicion | cosmetic | Fixed: b3c3c48 |
| R-739 | cli/core/pipeline-pages.ts:101 | `update-baselines --routes /docs` saves the start page as the baseline of `/docs/` | audit 27 command 1 | high | Fixed: With tests |
| R-740 | cli/core/pipeline-discover.ts:236 | A run for stories passes when the Storybook, Ladle or Histoire is down | audit 27 command 2 | medium | Fixed: With tests |
| R-741 | cli/cli/review-command.ts:364 | `review` cannot save a monitored page whose address has a secret, with the accessibility plugin | audit 27 command 3 | medium | Fixed: With tests |
| R-742 | cli/cli/aged-ignores.ts:108 | `frontguard ignores` prints an internal remark | audit 27 command 4 | cosmetic | Fixed: With tests |
| R-743 | cli/cli/aged-ignores.ts | `frontguard ignores` without options fails with a misleading message | audit 27 command 5 | cosmetic | Fixed: With tests |
| R-744 | cli/core/pipeline-run.ts:927 | A re-run of a job uploads its pictures to the addresses of the first try | audit 27 command, suspicion 1 | low | Fixed: With tests |
| R-745 | cloud-api/README.md:141 | The local Cloud API steps give a key that does not belong to your account | audit 28 docs 1 | medium | Fixed: c307f48 |
| R-746 | cloud-api/src/github-callback.ts:29, github-app/README.md | A GitHub check never ends without `GITHUB_APP_URL`, and nothing says so | audit 28 docs 2 | medium | Fixed: c307f48 |
| R-747 | docs-content.ts:1734 | "A verified fix counts as accepted by itself" is not true | audit 28 docs 3 | low | Fixed: c307f48 |
| R-748 | cli/diff/ai-provider.ts, docs-content.ts:1665 | The example for a local model needs a key that it does not have | audit 28 docs 4 | low | Fixed: c307f48 |
| R-749 | .env.example:1, docs-content.ts:1042 | The preview variables are missing from the lists of all variables | audit 28 docs 5 | low | Fixed: c307f48 |
| R-750 | docs-content.ts:2416 | The docs say that `/health` checks the database | audit 28 docs 6 | cosmetic | Fixed: c307f48 |
| R-751 | CONTRIBUTING.md:132 | The form of the package list in the release steps is wrong | audit 28 docs 7 | cosmetic | Fixed: c307f48 |
| R-752 | github-app/README.md:186 | A GitHub permission has a wrong reason | audit 28 docs 8 | cosmetic | Fixed: c307f48 |
| R-753 | cloud-api/src/approve-run.ts:148 | Two reviewers who each rejected another page block each other when both accept all | audit 28 hosted 1 | low | Fixed: 1ebec5c |
| R-754 | cloud-api/src/routes/teams.ts:594 | A no to a run that has not finished never counts | audit 28 hosted 2 | low | Fixed: 1ebec5c |
| R-755 | cloud-api/src/approve-run.ts:225 | The API says that everything was saved when a new screenshot is missing | audit 28 hosted 3 | low | Fixed: 1ebec5c |
| R-756 | cloud-api/src/approve-run.ts:277 | A page saved in the middle of a no to the whole run stays a baseline | audit 28 hosted 4 | low | Fixed: 1ebec5c |
| R-757 | cloud-api/src/alerts/index.ts | The monitor link of an alert is a 404 for team members who do not own it | audit 28 hosted 5 | cosmetic | Fixed: cb96a9b |
| R-758 | cloud-api/src/db/migrations 011 | A take-back becomes a no to the whole run when 011 is undone and applied again (suspicion) | audit 28 hosted, unproven | low | Fixed: 52f1fcc |
| R-759 | apps/web/src/styles.css:653 | Between 1200 and 1259 px the docs have no "On this page" at all | audit 28 design 1, C3.png | medium | Fixed: c2ad518 |
| R-760 | cloud-api/src/dashboard/render.ts:1117 | The page of a change whose new screenshot is missing does not say so | audit 28 design 2, B5.png | low | Fixed: 1ebec5c |
| R-761 | cli/src/report/assets/report.css:249 | A printed report cuts off long lines of a suggested fix | audit 28 design 3, P4.png | low | Fixed: c2ad518 |
| R-762 | cloud-api/src/alerts/index.ts:216 | The email about a failed check has a table with the wrong headings | audit 28 design 4, MAIL.png | cosmetic | Fixed: cb96a9b |
| R-763 | cli/src/core/pipeline-update.ts | `--undo` after the first save says "changed back" for files it removed (suspicion) | audit 28 design, unproven | cosmetic | Fixed: c2ad518 |
| R-764 | cli/src/core/pipeline-pages.ts:99 | A page saved with `--routes /docs` fails or is compared with the start page once `/docs` is in `routes` | audit 28 command 1 | medium | Fixed: c2ad518 |
| R-765 | cli/src/cli/review-command.ts:374 | The advice for a monitored page with a secret gives an invalid config | audit 28 command 2 | low | Fixed: c2ad518 |
| R-766 | cli/src/sandbox/verify-fix.ts | Daytona is started for addresses of a private network, which it cannot open | audit 28 command, suspicion | low | Fixed: c2ad518 |
| R-767 | cli/src/render/playwright.ts | A start page with a changing token is not recognised as the answer for a missing page | audit 28 command, suspicion | low | Fixed: c2ad518 |
| R-768 | packages/mcp/.vitest/json/output.json | A test result is committed | audit 28 command, note | cosmetic | Fixed: c2ad518 |
| R-769 | cli/src/report/assets/report.css | A printed report leaves out the details of a shot, with its fix, when they are closed on the screen | found by the new print test | low | Fixed: c2ad518 |
| R-770 | cli/src/cli/doctor.ts:310 | `doctor` says that AI is off when a local model works without a key | audit 29 docs 1 | low | Fixed: a3573f0 |
| R-771 | cloud-api/src/routes/monitors.ts:71 | A mistyped alert channel is dropped without a word, so the monitor alerts nobody | audit 29 docs 2 | low | Fixed: a3573f0 |
| R-772 | docs-content.ts:1602 | The MCP page leaves out one kind of page that `promote_baseline` does not save | audit 29 docs 3 | cosmetic | Fixed: a3573f0 |
| R-773 | cloud-api/src/run-pictures.ts | `notSaved` leaves out a new page whose screenshot was not stored | audit 29 hosted 2, N1 | low | Fixed: fb17f6a |
| R-774 | cloud-api/src/run-pictures.ts, dashboard/render.ts | A changed page whose difference picture was not stored is treated like a new page | audit 29 hosted 3, N5 | low | Fixed: fb17f6a |
| R-775 | cloud-api/src/dashboard | After a partial yes the title of the page says "Error" (suspicion) | audit 29 hosted, unproven | cosmetic | Fixed: fb17f6a |
| R-776 | cli/src/storage/baseline-path.ts:35 | A page passes, or replaces the baseline of another page, when both names give one file | audit 29 command 1, p11, p13, p14 | high | Fixed: 9322d20 |
| R-777 | cli/src/storage/baseline-path.ts:35, core/config.ts:468 | Two pages with names in Japanese, Russian and so on cannot be listed together | audit 29 command 2, p12 | medium | Fixed: 9322d20 |
| R-778 | cli/src/core/pipeline-pages.ts:100 | A page with a letter like ü or a space has two names, so its baseline is not found | audit 29 command 3, p10 | medium | Fixed: 9322d20 |
| R-779 | cli/src/core/pipeline-pages.ts:112 | A listed page that is gone passes because the other slash form is opened | audit 29 command 4, p2 | medium | Fixed: 9322d20 |
| R-780 | cli/src/cli/storage/s3-baseline-layout.ts:72, image-upload.ts:31 | Two pages with names in other scripts may get one picture in the bucket or the comment | audit 29 command, suspicion 2 | low | Fixed: 9322d20 (bucket layout); the pictures of a comment already got a mark of their own |
| R-781 | cli/src/storage/prune-baselines.ts | Pruning a page may delete a picture that another page uses | audit 29 command, suspicion 1 | low | Fixed: 9322d20 |
| R-782 | apps/web/src/styles.css:1008 | The comparison table is unreadable on phones without JavaScript | audit 29 design 1 | low | Fixed: 01161b3 |
| R-783 | packages/cloud-api/src/dashboard/render.ts:779 | After a saved yes the run page does not say that changes became baselines | audit 29 design 2 | low | Fixed: 1a39988 |
| R-784 | packages/cli/src/report/assets/report.css:508 | A printed report can leave the heading Capture alone at the end of a sheet | audit 29 design 3 | low | Fixed: 8b60a9f |
| R-785 | packages/cli/src/report/assets/report.css:482 | The shot on screen prints in the view that was used last, so half of a screenshot can be missing | audit 29 design 4 | low | Fixed: 8b60a9f |
| R-786 | dashboard/styles.ts:382, report.css:470 | In contrast themes the bar with the question has no edge | audit 29 design 5 | low | Fixed: 8b60a9f, 1a39988 |
| R-787 | cli/src/render/playwright.ts:503 | A start page with a clock is not always recognised, so a dev server can pass it off as another page | audit 29 command, suspicion 3; seen in the code: only what differs between two reads is ignored, and a clock can stand still for those | low | Fixed: 45eabff |
| R-788 | apps/web/src/styles.css:1013 | Without JavaScript the comparison table hides its first section heading | audit 30 design 1, A1.png | medium | Fixed: d23eafb |
| R-789 | cli/src/report/console.ts:345 | Page names in Japanese push the marks of the terminal table out of their columns | audit 30 design 2, A2.png | low | Fixed: d23eafb |
| R-790 | cloud-api/src/dashboard/render.ts:713, cli/src/report/verdict.ts:157 | A page name in Arabic scrambles the width beside it | audit 30 design 3, A3.png | low | Fixed: f8b1ebc |
| R-791 | cloud-api/src/dashboard/render.ts:732 | After a new page is saved as a baseline, nothing says that it is one | audit 30 design 4, A4.png | low | Fixed: f8b1ebc |
| R-792 | cloud-api/src/dashboard/render.ts:1092 | Swipe in the viewer of the dashboard shows no seam and no labels | audit 30 design 5, A5.png | low | Fixed: f8b1ebc |
| R-793 | cloud-api/src/page-selection.ts:19 | A page with a long name in another script is refused as longer than 255 characters | audit 30 hosted 1, S2, S3, G1 | medium | Fixed: 8052f7a |
| R-794 | cloud-api/src/dashboard | After a change is accepted whose old picture was missing, the run page may show the new picture as the old one | audit 30 design, suspicion | low | Fixed: f8b1ebc |
| R-795 | cli/src/plugins/text-snapshot.ts:254 | With a TypeScript config, redactSensitive does not redact text snapshots: passwords and card numbers are saved in git | audit 30 docs 1, real-ts | high | Fixed: c9ee646 |
| R-796 | cli/src/plugins/accessibility.ts:124 | The accessibility plugin puts redacted values into the JSON result and the report folder | audit 30 docs 2, real-mjs | medium | Fixed: c9ee646 |
| R-797 | packages/playwright/README.md | The README recommends freezeTime where it is too late for a date written while loading, and seedRandom has the same limit | audit 30 docs 3 | low | Fixed: c9ee646 |
| R-798 | apps/web/public/openapi.json CasCheckRequest | The contract closes a request that accepts unknown fields | audit 30 docs 4 | low | Fixed: 5efc356 |
| R-799 | docs, CHANGELOG | Undocumented fetchTimeoutMs/projectRoot of story sources; the ARIA text also saves form values; the changelog promises warnings for all unknown settings | audit 30 docs, borderline | low | Fixed: c9ee646 |
| R-800 | cli/src/report/console.ts:574, pr-comment.ts:456, html-checks.ts:66 | Changed text snapshots do not say which mode they belong to | audit 30 command 1 | low | Fixed: 87799a4 |
| R-801 | cli/src/storage/git-orphan.ts | After an upgrade --undo may take back only the move of files to their new names | audit 30 command, suspicion | low | Fixed: 87799a4 |
| R-802 | cli/src/core/config.ts, cli/src/cli/index.ts:758 | doctor prints a config warning twice in the built CLI | audit 31 docs 1 | low | Fixed: 82b8c10 |
| R-803 | docs-content.ts:719, guide.ts:95, index.ts:695, READMEs, CHANGELOG | Docs promise the --confirm-gone guard also when the config lists routes | audit 31 docs 2 | low | Fixed: 82b8c10 |
| R-804 | CHANGELOG.md:486 | Wrong height limit for AI pictures: 5,000 px instead of 2,400 | audit 31 docs 3 | low | Fixed: 82b8c10 |
| R-805 | packages/cli/README.md:159 | Says that only top-level unknown settings give a warning | audit 31 docs 4 | low | Fixed: 82b8c10 |
| R-806 | cloud-api/src/index.ts:879, routes/monitors.ts:225,368, routes/teams.ts:185 | A JSON body with a typing mistake counts as empty: an approval saves, a pause does nothing, "end the quiet time" becomes 24 hours of silence; approve also ignores unknown fields | audit 31 hosted 1, J1, J2 | medium | Fixed: One reader for all JSON bodies; test/broken-json.test.ts goes through every route |
| R-807 | cloud-api/src/alerts/index.ts:197,533 | Slack refuses every alert of a monitor with a very long address | audit 31 hosted 2, M1 | low | Fixed: Names and addresses are shortened, whole rows left out; tests in alerts.test.ts |
| R-808 | cloud-api/src/security/render-target.ts:475, index.ts:372, daytona-runner.ts:326 | A run with a long path in another alphabet is accepted, charged, and then fails | audit 31 hosted 3, L2 | low | Fixed: The length is measured as in an address, before the run is charged |
| R-809 | cloud-api/src/dashboard/render.ts:1442 | The keys A, R and I do nothing after a view is chosen with the mouse | audit 31 hosted 4 | low | Fixed: Only fields for text and numbers keep the letters |
| R-810 | cloud-api/src/dashboard/render.ts:1159, styles.ts:295 | When a page got shorter, the difference picture spills over everything below it in the viewer | audit 31 design 1 | medium | Fixed: One geometry for all ways to compare; test/viewer-browser.test.ts |
| R-811 | cloud-api/src/dashboard/render.ts:1250 | The viewer does not line pictures up when their widths differ | audit 31 design 2 | low | Fixed: One geometry for all ways to compare; test/viewer-browser.test.ts |
| R-812 | cli/src/report/assets/report.css:205 | The red ring is in the wrong place when the new screenshot is narrower than the old one | audit 31 design 3 | low | Fixed: Both versions are shown at one scale; measured in a browser with five pairs of sizes at 1280 and 390 px |
| R-813 | cloud-api/src/dashboard/styles.ts:310 | The swipe handle is hidden behind the question bar | audit 31 design 4 | low | Fixed: One geometry for all ways to compare; test/viewer-browser.test.ts |
| R-814 | cloud-api/src/dashboard/render.ts:1284 | Scrolling the viewer with a finger moves the seam | audit 31 design 5 | low | Fixed: One geometry for all ways to compare; test/viewer-browser.test.ts |
| R-815 | cloud-api/src/dashboard/render.ts:1155 | While pictures load, the viewer is empty and its answer buttons move | audit 31 design 6 | low | Fixed: One geometry for all ways to compare; test/viewer-browser.test.ts |
| R-816 | cli/src/report/html-shot.ts | An Arabic or Hebrew page name that wraps in the report seems to start with two slashes | audit 31 design 7 | low | Fixed: Page names are held together in the report, and in the plain-text note |
| R-817 | cloud-api/src/dashboard/styles.ts:254 | The sentence above the first change touches it | audit 31 design 8 | low | Fixed: Fixed in dashboard/styles.ts, contrast at least 4.5:1 in both themes |
| R-818 | cloud-api/src/dashboard/styles.ts:189 | Red buttons and black summaries do not react to hover or press | audit 31 design 9 | low | Fixed: Fixed in dashboard/styles.ts, contrast at least 4.5:1 in both themes |
| R-819 | cloud-api/src/dashboard/styles.ts:303 | The printed swipe has pale labels and a seam without amber | audit 31 design 10 | low | Fixed: Fixed in dashboard/styles.ts, contrast at least 4.5:1 in both themes |
| R-820 | packages/playwright/src/visual-test.ts:404 | The Playwright plugin saves field values, alt texts and labels inside of a redacted container | audit 31 command 1 | high | Fixed: The plugin uses the redaction of the CLI (render/redaction.ts); tests in both packages |
| R-821 | cli/src/render/redaction.ts, plugin | The address of a redacted link is saved in the text snapshot | audit 31 command 2 | high | Fixed: Addresses of redacted links are written over; browser test |
| R-822 | cli/src/render/redaction.ts maskElement | Redacted images and frames with a transparent background stay readable | audit 31 command 3 | medium | Fixed: A black box behind the picture; browser tests with a signature and a frame of another origin |
| R-823 | packages/playwright/src/visual-test.ts:300 | The screenshot of the plugin shows redacted SVG text, background images and frames | audit 31 command 4 | medium | Fixed: Same code as the CLI; browser tests |
| R-824 | cli/src/render/playwright.ts:762 | A page that renders again after the mask shows the secret in the screenshot | audit 31 command 5 | medium | Fixed: A stylesheet and an observer cover new elements before they are drawn; tested with a page that changes every 5 ms |
| R-825 | cli/src/render/playwright.ts addStyleTag | A page with a strict style-src cannot be captured with the default settings | audit 31 command 6 | medium | Fixed: Styles are added in a way that the policy allows; test/render/strict-policy.test.ts |
| R-826 | cli/src/cloud/upload-stage.ts | Two jobs of a matrix may upload pictures of /製品 and /会社 to one address | audit 31 command, suspicion | low | Fixed: The mark in the address depends on the page alone; test in upload-stage.test.ts |
| R-827 | packages/playwright/README.md:185 | The example that updates one baseline in a test makes another baseline and leaves the real one as it was | audit 32 docs 1 | medium | Fixed: The README shows the command for one test, tried with two tests |
| R-828 | packages/playwright/src/visual-test.ts:201 | seedRandom: 0 does nothing in the Playwright plugin | audit 32 docs 2 | low | Fixed: 0 is a seed; test in visual-test.test.ts |
| R-829 | cli monitor | A wrong --limit without --history is ignored | audit 32 docs, minor 1 | low | Fixed: Checked first; test in cli/index.test.ts |
| R-830 | docs | --history-dir, --limit and --storybook-url are in no document | audit 32 docs, minor 2 | low | Fixed: Added to the option tables of the website |
| R-831 | privacy.tsx:28, skills diffing.md | Two pages say less than redactSensitive hides | audit 32 docs, minor 3 | cosmetic | Fixed: Both say what is hidden now |
| R-832 | cloud-api/src/routes/monitors.ts:135 | A monitor with a long query in its address is saved, then every check fails | audit 32 hosted 1 | medium | Fixed: The page that the address leads to is not measured by its name; tried with the real CLI and tested |
| R-833 | cloud-api/src/security/render-target.ts:485 | The message about a path that is too long shows secrets of the address | audit 32 hosted 2 | low | Fixed: Messages show a path without secrets; test in compared-page.test.ts |
| R-834 | cli/src/core/pipeline-run.ts, discovery/crawler.ts | A run passes although the search for pages failed, and new pages are not mentioned | audit 32 command 1 | high | Fixed: The run stops with exit 2; an address in full follows --url and previews; the start page has pageTimeout. Tests in pipeline-unreachable and preview-url-path |
| R-835 | cli/src/render/redaction.ts:164 | The Playwright plugin removes redacted parts of the page when they hold a checkbox, radio, hidden or submit field | audit 32 command 2 | high | Fixed: Tests for 14 kinds of field in redaction-browser.test.ts |
| R-836 | cli/src/render/redaction.ts:311, playwright visual-test.ts:410 | Redacted and masked elements stay invisible after visualTest on pages with a strict policy for styles | audit 32 command 3 | medium | Fixed: The style is set before its attribute, in both places; test in redaction-browser.test.ts |
| R-837 | cli/src/render/page-scripts.ts:28 | Animations run again when a page replaces its adopted stylesheets | audit 32 command 4 | medium | Fixed: The page's own list keeps ours at its end; test in redaction-browser.test.ts |
| R-838 | cli/src/render/playwright.ts | With redactSensitive, overflow is measured after the texts were written over | audit 32 command 5 | low | Fixed: Measured before; boxes leave out words of redacted elements |
| R-839 | cli/src/plugins/perf-budgets.ts:150 | Performance budgets are not checked on pages with Trusted Types, without a word | audit 32 command 6 | low | Fixed: Tests in perf-budgets.test.ts |
| R-840 | cli/src/storage/git-orphan.ts | A full disk is reported as a concurrent update | audit 32 command 7 | low | Fixed: Test in git-orphan.test.ts |
| R-841 | cli/src/report/assets/report.css | A report printed at actual size cuts off most of the current screenshot | audit 32 design 1 | low | Fixed: One scale on paper; test in html-review.test.ts |
| R-842 | cloud-api/src/dashboard/styles.ts | A printed change puts its versions on different sheets | audit 32 design 2 | low | Fixed: Paper shows the versions side by side; test in dashboard-browser.test.ts |
| R-843 | apps/web/src/lib/docs-content.ts:635 | The Commands page loses the value of --older-than | audit 32 design 3 | low | Fixed: Test in docs.test.tsx for every article |
| R-844 | cli/src/report/assets/report.css | A printed report shows versions of different heights at different scales | audit 32 design 4 | low | Fixed: One scale on paper; test in html-review.test.ts |
| R-845 | cli report.css, apps/web styles.css | Buttons that are on, and summaries that open, do not react to hover or press | audit 32 design 5 | cosmetic | Fixed: Hover and press for buttons that are on and for the summaries |
| R-846 | CHANGELOG.md:52 | The changelog promises a command that a run in CI does not print | audit 33 docs 1 | low | Fixed: The changelog says what CI prints |
| R-847 | apps/web/src/lib/docs-content.ts:522 | "How a run works" says that the search goes on to the next source, but it stops | audit 33 docs 2 | low | Fixed: The page says that the run stops |
| R-848 | apps/web/src/lib/docs-content.ts:338 | The quick start does not say that the workflow has the address of the app written into it | audit 33 docs, weak 1 | low | Fixed: The quick start says it |
| R-849 | cli/src/core/pipeline-errors.ts | The error for a start page that times out has color codes in the JSON | audit 33 docs, weak 2 | cosmetic | Fixed: Taken out, with a test |
| R-850 | cli generateFixes | `generateFixes: true` without a model says nothing, unlike the option | audit 33 docs, weak 3 | low | Fixed: A run says it too; test in guide.test.ts |
| R-851 | apps/web/public/openapi.json:4097 | The API reference names a limit of 255 characters for a query, which no longer exists | audit 33 hosted 1 | cosmetic | Fixed: The sentence is gone |
| R-852 | cli/src/discovery/crawler.ts | A start page that sends the browser on by itself loses its links, and new pages pass unseen | audit 33 command 1 | high | Fixed: The crawl waits for the page it lands on; tried 3 times on the reviewer's site, tests in pipeline-unreachable.test.ts |
| R-853 | cli/src/discovery/crawler.ts | A start page that needs more than 10 s is found, but its links are not | audit 33 command 2 | high | Fixed: The page of the first check is used again; tried and tested |
| R-854 | cli/src/discovery/crawler.ts | The crawl reads links before an app with lazy routes has drawn them | audit 33 command 3 | medium | Fixed: Waits until the page is quiet; tried and tested |
| R-855 | cli/src/core/pipeline-plugins.ts | A full discover.startUrl does not follow --url into another folder | audit 33 command 4 | low | Fixed: Only the part below the folder goes along; test in preview-url-path.test.ts |
| R-856 | cloud-api/src/routes/dashboard.ts:137 | After an answer, the Back button shows the dashboard as it was before it | audit 33 design 1 | medium | Fixed: Dashboard pages are not kept by the browser and load again when it shows a kept page; browser test in dashboard-browser.test.ts |
| R-857 | cli/src/report/assets/report.css:285 | A long page name is cut off on the check pages, and shrinks a printed report | audit 33 design 2 | low | Fixed: The heading wraps; browser test in html-review.test.ts |
| R-858 | cloud-api/src/dashboard/styles.ts | A printed change is not in line with its title | audit 33 design 3 | cosmetic | Fixed: Same side padding as the title, and space above |
| R-859 | apps/web/src/styles.css | With wider text spacing the Menu button leaves the screen of common phones | audit 33 design 4 | cosmetic | Fixed: The name of a button takes two lines there; measured at 320 to 600 px |
| R-860 | cli/src/core/pipeline-run.ts:380 | In CI without a remote the same error is printed three times, without a next step | audit 33 design 5 | cosmetic | Fixed: One message with the command that adds the remote; test in git-orphan.test.ts |
| R-861 | cloud-api/src/dashboard/render.ts | A change and its printout do not say how much changed | audit 33 design, suspicion 2 | low | Fixed: The page of a change shows the result and the percentage; same browser test as R-856 |
| R-862 | cli/src/discovery/crawler.ts:514 | What the crawl leaves out, and that it found one page only, is printed with --verbose alone | audit 34 docs 1 | low | Fixed: Printed as a note, also while a stage is shown; test in crawler.test.ts |
| R-863 | apps/web docs, READMEs | The exit codes do not name a failed accessibility check (2) or an exceeded budget (1) | audit 34 docs 2 | low | Fixed: Exit codes named on the website, in llms files and both READMEs |
| R-864 | docs/ROADMAP.md:17,20 | Two rows plan work that is already done | audit 34 docs 3 | cosmetic | Fixed: Both rows say what is left |
| R-865 | cloud-api/src/routes/dashboard.ts:142, render.ts:707 | After Back, the ticks of saved new pages move to other pages, and the button saves those | audit 34 hosted 1 | high | Fixed: Ticks are kept by the name of the picture, never by position; browser test |
| R-866 | cloud-api/src/routes/dashboard.ts:142 | Back to a page that answered a form asks to send it again, and an approval sent again undoes a newer rejection | audit 34 hosted 2 | medium | Fixed: Only opened pages are not stored, and a partial approval leads to the run; browser test and approve-run.test.ts |
| R-867 | cloud-api/src/dashboard/render.ts:875 | After Back, the bar says 0 selected while boxes are ticked | audit 34 hosted 3 | low | Fixed: Counted when the page opens; browser test |
| R-868 | cloud-api/src/routes/dashboard.ts:142 | A browser that keeps the page loads it again after Back and loses the scroll position | audit 34 design 1 | medium | Fixed: Loads again only when something was sent since; browser test |
| R-869 | apps/web/src/styles.css:549, cli/src/report/assets/report.css:322 | The selected tab on phones and the pressed filter of the report show no focus | audit 34 design 3 | medium | Fixed: The ring has the other color there; browser test for the report |
| R-870 | cli/src/report/assets/report.client.js | A report without its images folder shows white pages and asks for an answer | audit 34 design 4 | medium | Fixed: A message in place of the picture; browser test |
| R-871 | cloud-api/src/dashboard/render.ts:731 | The run page jumps while its pictures load, and does not say that one is missing | audit 34 design 5 | low | Fixed: Room for each picture until it is loaded, and Not loaded; browser test |
| R-872 | cli/src/report/assets/report.css:292 | A long page name pushes the numbers out of the performance tables on phones | audit 34 design 6 | low | Fixed: Rows of their own on phones; browser test |
| R-873 | cli/src/report/assets/report.css:524 | Printed tables break short words in the middle | audit 34 design 7 | low | Fixed: Only code can break anywhere; browser test |
| R-874 | cli/src/report/assets/report.css:223 | On a very small phone the focused swipe handle is below the window | audit 34 design 8 | low | Fixed: Scrolled into view on focus; browser test |
| R-875 | cloud-api/src/dashboard/render.ts:1131 | The percentage of a change can stand alone on a line | audit 34 design 9 | cosmetic | Fixed: On one line; browser test |
| R-876 | cloud-api/src/dashboard/styles.ts:399 | On landscape paper the title of a change is not in line with its pictures | audit 34 design 10 | cosmetic | Fixed: Same padding on every sheet; browser test |
| R-877 | cloud-api/src/routes/dashboard.ts | The sign-in page does not mention the invitation that led to it | audit 34 design 11 | cosmetic | Fixed: Says that you are invited; browser test |
| R-878 | cloud-api/src/dashboard/render.ts | The message about missing pictures lists all three with "and" | audit 34 design 12 | cosmetic | Fixed: Short sentence; browser test |
| R-879 | cli/src/cli/review-command.ts | A second review of a report asks again about screenshots that it saved | audit 34 design, suspicion 2 | low | Fixed: Shots that are saved are not asked again; test in review.test.ts |
| R-880 | cli/src/discovery/crawler.ts | The crawl does not block the addresses of blockUrls, so a page that keeps loading takes 3 to 10 s each | audit 34 command 1 | medium | Fixed: blockUrls counts in the crawl, and an endless address costs one wait; test |
| R-881 | cli/src/discovery/crawler.ts | When the start page keeps loading for over 10 s, the crawl goes on without a word and misses pages | audit 34 command 2 | medium | Fixed: Waits as long as pageTimeout, then warns with the address; test |
| R-882 | cli/src/discovery/crawler.ts | The line about a single page is wrong when the links lead back, as with a missing sign-in | audit 34 command 3 | low | Fixed: Says that the links lead back; test |
| R-883 | cli/src/discovery/crawler.ts | A linked page that a script sends to another site is compared as a page of the app | audit 34 command, suspicion 1 | low | Fixed: Left out; test |
| R-884 | cli/src/discovery/crawler.ts | On a slow machine the crawl can read a page between a script and its next request | audit 34 command, suspicion 3 | low | Fixed: Waits until the scripts are idle; test |
| R-885 | cloud-api/src/dashboard/render.ts:900 | A change that was rejected is still selected after Back, and Accept selected makes it a baseline | audit 35 hosted 1 | high | Fixed: A tick is kept with the answer its page had, so a rejected change comes back without one; browser test |
| R-886 | cloud-api/src/dashboard/render.ts:902 | After a refused approval, a tick and then Back or reload shows Page not found | audit 35 hosted 2 | medium | Fixed: A page that answers a form gets no state of its own, and its address leads to the run; browser test |
| R-887 | cloud-api/src/dashboard/render.ts:918 | A picture that failed before the script ran says Loading for ever | audit 35 hosted 3 | low | Fixed: Says Not loaded at once, in the report too; browser test |
| R-888 | cloud-api/src/dashboard/styles.ts:278 | The run page still jumps, upwards, when screenshots are not tall | audit 35 hosted 4 | low | Fixed: The size of each picture is stored and stands on its element; browser tests, store and migration tests |
| R-889 | cli/src/cli/review-command.ts:161 | At a real terminal, a second review still asks about shots that are saved: the check runs only with an injected prompt | audit 35 docs 1 | medium | Fixed: Checked whenever a person is asked; test without an injected prompt, and tried at a real terminal |
| R-890 | cli/README.md:152, docs-content.ts:1293 | No doc names accessibilityFailure, the JSON field for a failed accessibility check | audit 35 docs 2 | low | Fixed: Named in the README and in Running in CI |
| R-891 | docs-content.ts:1293 | fingerprintCheck is in every report, the docs say only when something differs | audit 35 docs 3 | low | Fixed: The docs name fingerprintCheck.lines, which is empty when nothing differs |
| R-892 | cli/src/report/assets/report.css:330 | The chosen view button of the report shows no focus ring | audit 35 design 1 | medium | Fixed: The light ring is for the filters in the rail only; browser test |
| R-893 | cli/src/report/assets/report.client.js:168 | With one picture missing, the default view often hides the message | audit 35 design 2 | low | Fixed: One line above the pictures names what is missing, stays in view, and the other picture is shown whole; browser test |
| R-894 | cli/src/report/assets/report.css:202 | In Fade the message about a missing picture lies over the other screenshot | audit 35 design 3 | low | Fixed: One line above the pictures names what is missing, stays in view, and the other picture is shown whole; browser test |
| R-895 | cloud-api/src/dashboard/styles.ts:278 | The run page still jumps on phones when screenshots are wide | audit 35 design 4 | low | Fixed: Exact room from the size of the picture, also when it fails; browser test at 390 px |
| R-896 | cloud-api/src/dashboard/styles.ts:280 | Loading is covered by the background of the picture on the run page | audit 35 design 5 | low | Fixed: The word lies over the picture; browser test |
| R-897 | apps/web/src/styles.css:168 | Some links on lines of their own are under 44 px on touch | audit 35 design 6 | cosmetic | Fixed: 44 px on touch, also the links of the status page, changelog and docs; the browser check measures every link on a line of its own |
| R-898 | cli/src/discovery/crawler.ts | One slow request makes the search stop waiting for that address on every later page, so pages are not found | audit 35 command 1 | high | Fixed: A slow address gets two seconds on later pages, and counts as slow once when it answers; test, and tried on the reviewer's site |
| R-899 | cli/src/discovery/crawler.ts | The wait for idle scripts makes the search of client-rendered apps twice as slow | audit 35 command 2 | medium | Fixed: The wait for idle scripts ends after 100 ms; test, 18 s for the 40-page site |
| R-900 | cli/src/report/assets/report.css | Over a slow connection the report does not go to the change | audit 35 command 3 | low | Fixed: Outlines keep their place while a picture loads; browser test |
| R-901 | cli/src/render/docker.ts:379 | --docker with Docker installed but not running says to build an image | audit 35 command 4 | low | Fixed: Asks docker info, and says to start Docker; test with a fake |
| R-902 | cli/src/discovery/crawler.ts | A start page that polls more often than every 500 ms costs the whole pageTimeout without a word | audit 35 command, suspicion 1 | low | Fixed: The eleventh same request is not waited for, and a page that is still busy at the limit is named; test |
| R-903 | cli/src/cli/review-command.ts | Every shot is saved already does not say that a push can be missing | audit 35 command, suspicion 2 | low | Fixed: Prints the push command; test |
| R-904 | cli/README.md:152, CHANGELOG.md:462 | accessibilityIncomplete is named as a reason that a run failed, but it fails none | audit 36 docs 1 | low | Fixed: with a test; see the audit 36 commit |
| R-905 | create-frontguard-plugin/src/templates.ts:188 | The reporter template stops the run when the folder of outputPath is not there | audit 36 docs 2 | low | Fixed: with a test; see the audit 36 commit |
| R-906 | docs/launch | Drafts say that Percy has quote-walled overages, but its prices are public | audit 36 docs 3 | low | Fixed: with a test; see the audit 36 commit |
| R-907 | apps/web/src/routes/comparisons/-data.ts | The answer about SAML of Percy has no source | audit 36 docs 4 | low | Fixed: with a test; see the audit 36 commit |
| R-908 | integrations/netlify/README.md:83 | Points to an Install section on the website that does not exist | audit 36 docs 5 | cosmetic | Fixed: with a test; see the audit 36 commit |
| R-909 | integrations/vercel/README.md | Deploying does not say to replace the two routes of frontguard.dev | audit 36 docs, suspicion 1 | low | Fixed: with a test; see the audit 36 commit |
| R-910 | cli/src/plugins/accessibility.ts | accessibilityIncomplete errors hold the color codes of a terminal | audit 36 docs, side note | cosmetic | Fixed: with a test; see the audit 36 commit |
| R-911 | openapi.json, MonitorScreenshotRef | The contract refuses the real answer of GET /v1/monitors/{id}/runs | audit 36 hosted 1 | low | Fixed: with a test; see the audit 36 commit |
| R-912 | cloud-api/src/run-pipeline.ts | A run whose sandbox never started uses up the plan | audit 36 hosted 2 | low | Fixed: with a test; see the audit 36 commit |
| R-913 | cloud-api/src/routes/dashboard.ts:896 | The address of a refused monitor form shows Page not found | audit 36 hosted 3 | cosmetic | Fixed: with a test; see the audit 36 commit |
| R-914 | cli/src/render/playwright.ts:677 | Nothing waits after actions, so a screenshot shows the page before a click has taken effect | audit 36 command 1 | high | Fixed: with a test; see the audit 36 commit |
| R-915 | cli/src/render/playwright.ts:634 | An action that leads to an error page is saved as a baseline and passes | audit 36 command 2 | medium | Fixed: with a test; see the audit 36 commit |
| R-916 | cli/src/render/playwright.ts:656 | After an action opens another page, animations are not stopped | audit 36 command 3 | medium | Fixed: with a test; see the audit 36 commit |
| R-917 | cli/src/plugins/monitor.ts | A webhook that redirects loses the alert without a word | audit 36 command 4 | low | Fixed: with a test; see the audit 36 commit |
| R-918 | cli/src/core/config.ts:306 | A mistake in the settings of a route says only Invalid input | audit 36 command 5 | low | Fixed: with a test; see the audit 36 commit |
| R-919 | cli/src/cli/review-command.ts | A report without its images folder is refused with the wrong reason | audit 36 command, suspicion 1 | low | Fixed: with a test; see the audit 36 commit |
| R-920 | report.css:203 | Over a slow connection the report shows blank boxes, Loading is out of sight | audit 36 design 1 | medium | Fixed: with a test; see the audit 36 commit |
| R-921 | cloud-api/src/dashboard/styles.ts, .waiting | On the run page Loading is invisible for tall screenshots | audit 36 design 2 | low | Fixed: with a test; see the audit 36 commit |
| R-922 | report.css:224 | With the baseline missing, Current is printed over the screenshot in Swipe and Fade | audit 36 design 3 | low | Fixed: with a test; see the audit 36 commit |
| R-923 | report.css:501 | In a light contrast theme the answer you gave shows no focus ring | audit 36 design 4 | low | Fixed: with a test; see the audit 36 commit |
| R-924 | report.client.js, showArea | Once Changed pixels has failed to load, the other views no longer go to the change | audit 36 design 5 | low | Fixed: with a test; see the audit 36 commit |
| R-925 | report.client.js, currentAreas | With the new screenshot missing, Show change does nothing and Swipe and Fade show no outline | audit 36 design 6 | low | Fixed: with a test; see the audit 36 commit |
| R-926 | cloud-api/src/report-html.ts:70 | On wide screens the hosted report breaks short page names in the middle | audit 36 design 7 | low | Fixed: with a test; see the audit 36 commit |
| R-927 | report.client.js, sayLost | Not loaded: this run reads as if the whole run had not loaded | audit 36 design 8 | cosmetic | Fixed: with a test; see the audit 36 commit |
| R-928 | netlify/lib/core.js, triggerRun | routes written as text instead of a list gives an unreadable error | audit 37 hosted 1 | cosmetic | Fixed: one route may be text; test in core.test.js |
| R-929 | cli/src/render/settling.ts | After actions the screenshot does not wait for pictures, fonts and frames that the steps started | audit 37 docs 1 | medium | Fixed: with a test; docs corrected |
| R-930 | docs-content.ts, CHANGELOG.md | The docs say an error page after actions always fails, but not when it is the baseline already | audit 37 docs 2 | low | Fixed: with a test; docs corrected |
| R-931 | cli/src/render/playwright.ts:652 | A route whose status names the page its actions lead to warns about HTTP 200 on every run | audit 37 docs 3 | cosmetic | Fixed: with a test; docs corrected |
| R-932 | cli/src/cli | Piping the output into head ends the run with an error | audit 37 docs 4 | cosmetic | Fixed: with a test; docs corrected |
| R-933 | cli/src/plugins/monitor.ts | monitor no longer follows a webhook that answers 307 or 308, so the alert is lost (from 95aceb2) | audit 37 command 1 | medium | Fixed: with a test |
| R-934 | cli/src/render/playwright.ts | A page that answers 401 fails although its actions sign in and end on a page that answers 200 | audit 37 command 2 | low | Fixed: with a test |
| R-935 | cli/src/render/route-actions.ts | After a last waitForSelector the screenshot does not wait for the picture of that element | audit 37 command 3 | medium | Fixed: with a test |
| R-936 | report.client.js, show | On low screens the next shot opens with its picture scrolled out of view while the question is asked | audit 37 design 1 | medium | Fixed: with a test in html-review.test.ts |
| R-937 | report.css, print | A report printed while pictures load shows empty boxes without Loading | audit 37 design 2 | cosmetic | Fixed: with a test in html-review.test.ts |
| R-938 | cli/src/storage/image-upload.ts:229 | A global CLI, as in the Action and the render image, does not find the S3 package of the project, and advises to install it | audit 38 docs 1 | low | Fixed: done; code changes with a test |
| R-939 | cli/src/cli/init.ts:562 | init --storybook-url is ignored without a word when no .storybook folder is found | audit 38 docs 2 | low | Fixed: done; code changes with a test |
| R-940 | docs/ARCHITECTURE.md | Lists too few of the modules that integrations import from the cloud API | audit 38 docs 3 | cosmetic | Fixed: done; code changes with a test |
| R-941 | cli/package.json, docker | A second npm pack after the documented build steps would put the first tarball into the new one | audit 38 docs, suspicion | cosmetic | Fixed: done; code changes with a test |
| R-942 | cli/src/plugins/accessibility.ts, auditUrl | The accessibility check ignores blockUrls, so a widget that keeps loading stops the baselines of a healthy project | audit 38 command 1 | medium | Fixed: done, with a test |
| R-943 | cli/src/plugins/monitor.ts | A webhook that takes the alert and then answers 302 or 303 is reported as failed, with wrong advice | audit 38 command 2 | low | Fixed: done, with a test |
| R-944 | mcp, verify_css_patch | Valid nested CSS is called invalid syntax | audit 38 command, suspicion 1 | low | Fixed: done, with a test |
| R-945 | cli/src/templates | init --ci writes port 3000 for Eleventy, which serves on 8080 | audit 38 command, suspicion 3 | low | Fixed: done, with a test |
| R-946 | cloud-api/src/dashboard/styles.ts, .lines .when | Between 316 and 360 px the time in Recent runs breaks into single letters | audit 38 design 1 | low | Fixed: done, with a test |
| R-947 | cloud-api/src/dashboard/render.ts, setStatus | In a window 320 px high or less, saving an ignored region gives no visible answer | audit 38 design 2 | low | Fixed: done, with a test |
| R-948 | cli/src/report/assets/report.css, .toolbar | From 901 to about 1350 px the length of the change's name decides whether the toolbar has one row or two, so the pictures move | audit 38 design 3 | low | Fixed: done, with a test |
| R-949 | cli/src/report/assets/report.client.js:327, 424 | A right-to-left page name with Latin parts reads in another order in the undo line and in Next steps | audit 38 design 4 | cosmetic | Fixed: done, with a test |
| R-950 | cloud-api/src/dashboard/render.ts, setPaintMode | Ignore a region puts the focus in a number field, which opens the keyboard of a phone over the picture | audit 38 design, suspicion | low | Fixed: a finger now gets the focus on the form, not on a field; not tried on a real phone |
| R-951 | cloud-api migration 011, down | After undoing migration 011, the older code compares a monitor with the changed picture of the last failed check and passes | audit 38 hosted 1 | medium | Fixed: done, with a test |
| R-952 | cloud-api/src/routes/dashboard.ts:1002, 1074 | A person who lost the right to review only reads "Forbidden" | audit 38 hosted 2 | cosmetic | Fixed: done, with a test |
| R-953 | integrations/slack-app/src/events.ts, cleanSlackLink | An & that Slack sends as &amp; stays in the address to test | audit 38 hosted, suspicion | low | Fixed: done, with a test |
| R-954 | cloud-api migration 011, down | After undoing 011, a monitor takes the page of a taken-back approval as new and passes | audit 39 hosted 1 | medium | Fixed: done, with a test |
| R-955 | cloud-api, hosted full report | The full report of a hosted run says to keep a change with a command that saves local baselines, and has no way back to the run | audit 39 hosted 2 | low | Fixed: done, with a test |
| R-956 | cloud-api/src/routes/keys.ts, billing.ts | The API keys page calls a key never used when only keys or billing requests used it | audit 39 hosted 3 | cosmetic | Fixed: done, with a test |
| R-957 | integrations/netlify | A 429 on submitting says to fix something, although waiting a minute is enough | audit 39 hosted, suspicion | low | Fixed: done, with a test |
| R-958 | cli/src/cli/init.ts, portOf | init --ci still writes port 3000 for npx @11ty/eleventy | audit 39 docs 1 | low | Fixed: done, with a test |
| R-959 | cli/src/cli/init.ts | init --storybook-url takes an address that the config refuses | audit 39 docs 2 | low | Fixed: done, with a test |
| R-960 | cli/src/core/pipeline-pages.ts, statusProblem | When actions lead to an error page, the error blames the route and gives advice that would remove a good baseline | audit 39 docs 3 | low | Fixed: done, with a test |
| R-961 | cli/src/cli/init.ts:750 | init --ci says the workflow waits for the published Storybook although it starts the local one | audit 39 docs 4 | cosmetic | Fixed: done, with a test |
| R-962 | cli/src/graph/resolver.ts, getChangedPaths | onlyChanged passes a broken page in a clone with depth 1 that sits on a branch | audit 39 command 1 | high | Fixed: done, with a test |
| R-963 | cli/src/cli/init.ts, portOf | init --ci can start the build script instead of the server | audit 39 command 2 | medium | Fixed: done, with a test |
| R-964 | cli/src/cli/init.ts, findStart | Hexo and VuePress projects with their usual script names do not get their port, and Hexo no workflow | audit 39 command 3 | low | Fixed: done, with a test |
| R-965 | cli/src/graph/resolver.ts | A pull request with a checkout of depth 1 is called the branch that others are compared with | audit 39 command 4 | low | Fixed: done, with a test |
| R-966 | cli/src/report | A read-only project folder ends with ENOENT for the report folder | audit 39 command 5 | cosmetic | Fixed: done, with a test |
| R-967 | cli/src/report/assets/report.css, .jump-name | At 1440 and 1480 px the pictures jump 40 px between the views, and around 1024 px between shots with one and several changes | audit 39 design 1 | low | Fixed: done, with a test |
| R-968 | apps/web/src/components/run/Compare.tsx | The focused slider of the comparison is outside the window on phones and at 400% zoom | audit 39 design 2 | low | Fixed: done, with a test |
| R-969 | cli/src/report/assets/report.client.js, listOf | A right-to-left page name reads in the opposite order in the list of shots still to review | audit 39 design 3 | cosmetic | Fixed: done, with a test |
| R-970 | cloud-api/src/dashboard/render.ts, setPaintMode | On a phone only a strip of the picture shows after Ignore a region, although one is to draw on it | audit 39 design, suspicion | low | Fixed: the form goes to the top of the window and its four fields take one row, so more than 200 px of the picture are in view (test at three phone sizes) |
| R-971 | cli/src/plugins/perf-budgets.ts | With freezeTime the budgets for requests, weight, TTFB and blocking time measure nothing and pass | audit 40 docs 1 | medium | Fixed: done, with a test |
| R-972 | cli/src/cli/init.ts, USUAL_PORTS | init --ci takes eleventy --serve and vuepress serve for a server on port 3000 and does not warn | audit 40 docs 2 | low | Fixed: done, with a test |
| R-973 | cli/src/plugins/text-snapshot.ts | An element under ignore is still in the accessibility tree of the text check | audit 40 docs 3 | low | Fixed: done, with a test |
| R-974 | cli/src/cli/init.ts | "vitepress" without "dev" is the dev server too and gets port 3000 | audit 40 docs, suspicion | low | Fixed: done, with a test |
| R-975 | cli/src/cli/index.ts | A plugin whose promise never settles ends the run with exit 0 and without results, although pages changed | audit 40 command 1 | high | Fixed: done, with a test |
| R-976 | cli/src/render/page-scripts.ts, hideIgnored; playwright/src/visual-test.ts, mask | A child with visibility: visible of an ignored element stays in the picture | audit 40 command 2 | medium | Fixed: done, with a test |
| R-977 | cli/src/core/plugins.ts, pipeline-plugins.ts | An error in a plugin does not name the plugin and the hook | audit 40 command 3 | low | Fixed: done, with a test |
| R-978 | cli/src/cli/init.ts | A start script that starts others (run-p) hides a known server, so init writes port 3000 | audit 40 command 4 | low | Fixed: done, with a test |
| R-979 | cloud-api/src/auth, teams/invitation-match.ts | An invitation to a verified address that is not the primary one at GitHub is refused as one for another person | audit 40 hosted 1 | medium | Fixed: done, with a test |
| R-980 | cloud-api/src/routes/auth.ts | Two sign-ins at the same time get in each other's way: two tabs both fail, and a new person can get a 500 | audit 40 hosted 2 | low | Fixed: done, with a test |
| R-981 | cloud-api/src/index.ts, GET /v1/reports/:id | The report over the API does not name the page of the run | audit 40 hosted 3 | cosmetic | Fixed: done, with a test |
| R-982 | cloud-api, PATCH /v1/monitors/:id | A monitor cannot be taken out of its project | audit 40 hosted 4 | cosmetic | Fixed: done, with a test |
| R-983 | cli/src/report/assets/report.css, .wide-only | Between 1008 and 1135 px "Actual size" is gone, and stays on when the window gets narrower | audit 40 design 1 | low | Fixed: done, with a test |
| R-984 | cli/src/report/assets/report.client.js, toPaper | A printed report shows the shots somebody has looked at in their last view, not side by side | audit 40 design 2 | low | Fixed: done, with a test |
| R-985 | apps/web, "What we tested" list | With larger text spacing "2 of 5" covers the sentence beside it | audit 40 design 3 | low | Fixed: done, with a test |
| R-986 | cli/src/report/assets/report.client.js, command box | On a phone a right-to-left address in a command seems to begin with two slashes | audit 40 design 4 | cosmetic | Fixed: done, with a test |
| R-987 | playwright/src/visual-test.ts | A failure does not say how to accept an intended change, and uses jargon | audit 40 design, suspicion | low | Fixed: done, with a test |
| R-988 | playwright/src/visual-test.ts | The pictures are not attached to the test, so the HTML report of Playwright shows none | audit 40 design, suspicion | low | Fixed: done, with a test |
| R-989 | mcp/src/client/cloud.ts | Without a report the MCP server does not say to run frontguard first | audit 40 design, suspicion | cosmetic | Fixed: the message says what to run |
| R-990 | cloud-api/src/monitor-baselines.ts, recordAnswer | An approval in a project lifts the no on a monitor that has left the project, so later changes pass | audit 41 hosted 1 | medium | Fixed: done, with a test |
| R-991 | cloud-api/src/monitor-baselines.ts, recordAnswer | A no in a project blocks a monitor that has moved to another site | audit 41 hosted 2 | low | Fixed: done, with a test |
| R-992 | cli/src/core/plugins.ts, callHook | A fetch that timed out in a plugin gives a TypeError that hides the plugin and the cause | audit 41 docs 1 | medium | Fixed: done, with a test |
| R-993 | mcp/src/client/cloud.ts | The advice for a missing report does not lead to one: a plain run writes no report.json | audit 41 docs 2 | medium | Fixed: done, with a test |
| R-994 | cli/src/cli/index.ts, beforeExit | "There is no result" is printed although baselines or the report were saved | audit 41 docs 3 | low | Fixed: done, with a test |
| R-995 | cli/src/core/plugins.ts, teardown and onError | Errors in teardown and onError do not name the plugin, and one in onError hides the first | audit 41 docs 4 | low | Fixed: done, with a test |
| R-996 | cli/action-run.sh | When the Action refuses its inputs, the output status stays empty | audit 41 docs, suspicion | low | Fixed: done, with a test |
| R-997 | cloud-api, teams answers | Members see the internal field stripeLastEventCreated | audit 41 docs, suspicion | cosmetic | Fixed: done, with a test |
| R-998 | cloud-api/test/helpers/d1-app.ts | A test that does not stub the sandbox can reach the real Daytona | audit 41 docs, side finding | medium | Fixed: done, with a test |
| R-999 | playwright/src/visual-test.ts | The advice to keep a change does not work when CI runs on another system than yours | audit 41 design 1 | low | Fixed: done, with a test |
| R-1000 | playwright/src/visual-test.ts | The advice is out of sight in Playwright's HTML report, because the message is one long line | audit 41 design 2 | low | Fixed: done, with a test |
| R-1001 | playwright/src/visual-test.ts | "Packed into one spot" is said about a change of the whole page | audit 41 design 3 | cosmetic | Fixed: done, with a test |
| R-1002 | playwright/src/visual-test.ts, mask | After `mask`, the next picture of a test shows the element half faded in, so a blank baseline is saved and later changes pass | audit 41 command 1 | high | Fixed: done, with a test |
| R-1003 | cli/src/core/pipeline-run.ts, compare | Memory grows with every changed page (3.3 GB at 200), and Ctrl-C does nothing while comparing | audit 41 command 2 | high | Fixed: a test, and measured on 200 changed pages: 389 MB instead of 3.3 GB, and Ctrl-C ends the run within 2 s |
| R-1004 | cli/src/cli/init.ts, startedPort | `init --ci` takes the port of a docs script that the start command does not run, and loses a port that the started script names | audit 41 command 3 | medium | Fixed: done, with a test |
| R-1005 | cli/src/cli/index.ts | `frontguard help` ends with exit code 2 | audit 41 command 4 | low | Fixed: done, with a test |
| R-1006 | cli/src/plugins | A mistyped option of a built-in plugin is ignored without a word, so a gate can be off | audit 41 command, suspicion | medium | Fixed: done, with a test |
| R-1007 | playwright/src/visual-test.ts, redactSensitive | After `redactSensitive` the text fades back in, so the next picture can show it half transparent | audit 41 command 1 | medium | Fixed: done, with a test |
| R-1008 | cli/src/render/redaction.ts | Text that the page fades (`transition: all`) can still be read in a picture of the Playwright plugin that has to hide it | seen while fixing R-1007 | high | Fixed: done, with a test |
| R-1009 | cloud-api/src/monitor-baselines.ts | Taking back a mistaken no in a project does not free a monitor that has left it, so it raises a false alarm later | audit 42 hosted 1 | low | Fixed: done, with a test |
| R-1010 | cloud-api/src/routes/teams.ts | PATCH of a team still shows stripeLastEventCreated | audit 42 hosted 2 | cosmetic | Fixed: done, with a test |
| R-1011 | cloud-api/src/routes/dashboard.ts, run history | The history covers only the last 30 checks without saying so, fewer than the monitor page shows | audit 42 design 1 | medium | Fixed: done, with a test |
| R-1012 | playwright/src/visual-test.ts, missing baseline | The advice is out of sight in Playwright's HTML report, because the message is one long line | audit 42 design 2 | low | Fixed: done, with a test |
| R-1013 | cli/src/report/assets/report.css, .shot-title | On a phone a long page name is squeezed beside the width buttons and pushes the picture away | audit 42 design 3 | low | Fixed: done, with a test |
| R-1014 | cloud-api/src/dashboard/styles.ts, .strip | The printed run history cuts the film strip in half | audit 42 design 4 | cosmetic | Fixed: done, with a test |
| R-1015 | cloud-api/src/dashboard/styles.ts, .facts | On a phone the list of pages of a monitor takes half the width, one path per line | audit 42 design 5 | cosmetic | Fixed: done, with a test |
| R-1016 | playwright/src/visual-test.ts, attachPictures | With a very long name the pictures are missing in Playwright's report | audit 42 design, suspicion | low | Fixed: done, with a test |
| R-1017 | cli/src/core/plugins.ts, callHook | FRONTGUARD_DEBUG=1 no longer shows the line where a plugin failed | audit 42 docs 1 | medium | Fixed: done, with a test |
| R-1018 | cli/action.template.yml | With a wrong browsers input the Action's status output stays empty | audit 42 docs 2 | low | Fixed: done, with a test |
| R-1019 | cli/src/cli/init.ts, startedBy | init --ci loses a port named inside concurrently, behind npm run or yarn vite | audit 42 docs 3 | low | Fixed: done, with a test |
| R-1020 | cli/src/cli/guide, mcp | An agent that runs frontguard run again after a fix can read the old report | audit 42 docs, suspicion | low | Fixed: the guide and the MCP server say that the report has to be written again |
| R-1021 | cli/src/core/plugins.ts, teardown | A plugin that never finishes its teardown hides the error that ended the run | audit 42 docs, suspicion | low | Fixed: done, with a test |
| R-1022 | cli/src/render/page-scripts.ts, holdTransitionsInPage | After mask or redactSensitive the next picture is faded when the page's transition is !important in a layer or inline | audit 42 command 1 | high | Fixed: done, with a test |
| R-1023 | cli/src/render/redaction.ts, playwright.ts | The placeholder of a redacted field stays readable when ::placeholder has its own transition | audit 42 command 2 | medium | Fixed: done, with a test |
| R-1024 | cli/src/core/pipeline-run.ts | Ctrl-C while comparing big pages waits for a whole batch, and writing the report does not hear it | audit 42 command 3 | medium | Fixed: a test, and tried with pages of 1280×4300: Ctrl-C ends the run after 4.5 s while comparing and 0.7 s while the report is written |
| R-1025 | cli/src/cli, "Done in" | The time at the end leaves out writing the report | audit 42 command 5 | cosmetic | Fixed: the time of the report is added before it is shown |
| R-1026 | cli/src/core/plugins.ts, onError | A plugin that never finishes onError hides the error that ended the run | audit 42 command, suspicion | low | Fixed: done, with a test |
| R-1027 | cli/src/cli/init.ts, startedPort | With two app servers init takes the port of the first script, not of the project's framework | audit 42 command, suspicion | low | Fixed: done, with a test |
| R-1028 | cloud-api/src/monitor-baselines.ts | A yes in a project that a monitor has left cancels a no that still stands, so a rejected bug becomes the baseline without an alert | audit 43 hosted 1 | medium | Fixed: done, with a test; the page remembers which no it waits for, and the reviewer's scripts now end right |
| R-1029 | cloud-api/src/monitor-baselines.ts | When the database fails once during that yes, repeating it does not free the monitor | audit 43 hosted 2 | low | Fixed: done, with a test; the page remembers which no it waits for, and the reviewer's scripts now end right |
| R-1030 | cloud-api/src/dashboard/render.ts | "All 1 check" in the run history of a new monitor | audit 43 hosted 3 | cosmetic | Fixed: done |
| R-1031 | playwright/src/visual-test.ts, missing baseline | The advice is still cut off in Playwright's HTML report, because its line is 250 characters long | audit 43 design 1 | low | Fixed: done, with a test where it is behavior; the logo and the printed page were looked at or measured in Chromium |
| R-1032 | cli/src/report/html-shot.ts, is-long | Page names of 41 to 60 characters are still squeezed beside the widths on a phone | audit 43 design 2 | low | Fixed: done, with a test where it is behavior; the logo and the printed page were looked at or measured in Chromium |
| R-1033 | cloud-api/src/dashboard/render.ts, relativeTime | Older pages of the run history say only "4d ago", up to 24 times in a row | audit 43 design 3 | low | Fixed: done, with a test where it is behavior; the logo and the printed page were looked at or measured in Chromium |
| R-1034 | apps/web/src/routes/brand.tsx | With forced colors on black the logo for light backgrounds is invisible on /brand | audit 43 design 4 | low | Fixed: done, with a test where it is behavior; the logo and the printed page were looked at or measured in Chromium |
| R-1035 | cloud-api/src/dashboard/styles.ts, .strip | The printed film strip is cut at the end of a sheet | audit 43 design 5 | cosmetic | Fixed: done, with a test where it is behavior; the logo and the printed page were looked at or measured in Chromium |
| R-1036 | cloud-api/src/dashboard/styles.ts, .filters | The printed run history does not say which filter it has | audit 43 design, suspicion | cosmetic | Fixed: done, with a test where it is behavior; the logo and the printed page were looked at or measured in Chromium |
| R-1037 | cli/src/core/plugins.ts, callHook | A plugin that cannot reach localhost says only "fetch failed" where localhost has two addresses | audit 43 docs 1 | low | Fixed: done, with a test where it is behavior; the logo and the printed page were looked at or measured in Chromium |
| R-1038 | mcp/src/tools/verify-css-patch.ts and texts for agents | Most places that tell an agent to run again do not say that a local report has to be written again | audit 43 docs 2 | low | Fixed: done, with a test where it is behavior; the logo and the printed page were looked at or measured in Chromium |
| R-1039 | cli/src/core/types.ts | Comments say that discover works together with routes, which it does not, and nothing warns | audit 43 docs 3 | cosmetic | Fixed: done, with a test where it is behavior; the logo and the printed page were looked at or measured in Chromium |
| R-1040 | cli/scripts/sync-root-action.mjs | A comment in action.yml names a tag without its v | audit 43 docs 4 | cosmetic | Fixed: done, with a test where it is behavior; the logo and the printed page were looked at or measured in Chromium |
| R-1041 | cli/src/render/redaction.ts | A placeholder whose transition is !important in a cascade layer stays readable in redacted pictures (gap of R-1023) | audit 43 command 1 | medium | Fixed: done, with a test |
| R-1042 | cli/src/discovery/crawler.ts, readPage | Links in open shadow roots and in SVG are not seen, so those pages are left out without a word | audit 43 command 2 | medium | Fixed: done, with a test |
| R-1043 | cli/src/core/config.ts, CONFIG_FILES | frontguard.config.cjs, .cts and .mts are called missing, and ignored without a word with --url | audit 43 command 3 | low | Fixed: done, with a test |
| R-1044 | cli/src/core/config.ts | A JSON config with a byte order mark does not load, JSON errors do not name the file, a broken package.json counts as no config | audit 43 command 4 | low | Fixed: done, with a test |
| R-1045 | cli/src, story messages | "in the Ladle any more" and "the Histoire" | audit 43 command 5 | cosmetic | Fixed: reworded |
| R-1046 | cli/src/cli/init*, startedBy | init --ci writes port 3000 when scripts run through two levels or the port is set in front of the script | audit 43 command, suspicions 1 and 2 | low | Fixed: done, with a test |
| R-1047 | cli/src/discovery/crawler.ts | A page that redirects to itself stops the search without saying that discover.exclude leaves it out | audit 43 command, suspicion 3 | low | Fixed: done, with a test |
| R-1048 | cloud-api/src/monitor-baselines.ts | A yes no longer frees a monitor that left the project after the no, or after two noes (gap of my fix of R-1028) | audit 44 hosted 1 | low | Fixed: done, with a test |
| R-1049 | cloud-api/src/dashboard, ignored regions | A viewer gets a Delete button that ends in "Region not found", and the page can say deleted when nothing was | audit 44 hosted 2 | low | Fixed: done, with a test |
| R-1050 | cloud-api/src/dashboard/render.ts | "The only check does not match" on an older page of the history | audit 44 hosted 3 | cosmetic | Fixed: done, with a test |
| R-1051 | cli/src/cli/init.ts | init does not see settings in package.json, writes a config file with defaults over them, and routes drop out without a word | audit 44 docs 1 | medium | Fixed: done, with a test |
| R-1052 | integrations/github-app/src/github-api.ts, CONFIG_PATHS | A repository with a .cjs, .cts or .mts config, or settings in package.json, counts as one without a config and gets a pull request that adds one | audit 44 docs 2 | low | Fixed: done, with a test |
| R-1053 | cli/src/discovery/crawler.ts, linksInPage | The search for pages stops on a page that has a global URL of its own (from my fix of R-1042) | audit 44 command 1 | medium | Fixed: done, with a test |
| R-1054 | cli/src/core/config.ts, lookupModeSettings | A mistyped mode name of a route is captured without its settings, and passes | audit 44 command 2 | medium | Fixed: done, with a test |
| R-1055 | mcp/src/client/cloud.ts | A broken local report is blamed on the cloud API, and one with a byte order mark or in UTF-16 cannot be read | audit 44 command 3 | low | Fixed: done, with a test |
| R-1056 | cli/src/render/redaction.ts | The saved accessibility text of the Playwright plugin has blanks instead of [REDACTED] for a placeholder that the mask emptied (from my fix of R-1041) | audit 44 command 4 | low | Fixed: done, with a test |
| R-1057 | cli/src/cli/init.ts, startedPort | init --ci misses the port behind a script that only runs another one | audit 44 command 5 | low | Fixed: done, with a test |
| R-1058 | create-frontguard-plugin/src/index.ts, parseArgs | --option=value and unknown options are ignored without a word | audit 44 command 6 | low | Fixed: done, with a test |
| R-1059 | cloud-api/src/dashboard/styles.ts, run history | With 200% text the dates of the run history make the page scroll sideways or squeeze the last column (from my fix of R-1033) | audit 44 design 1 | low | Fixed: done, with a test |
| R-1060 | cli/src/report/html-shot.ts and report.css | With 200% text on a phone, page names of up to 40 characters are squeezed beside the widths (gap of R-1032) | audit 44 design 2 | low | Fixed: done, with a test |
| R-1061 | cli/src/report/assets/report.client.js, showKeys | In a low window the dialog with the keys opens scrolled to its end | audit 44 design 3 | low | Fixed: done, with a test |
| R-1062 | cloud-api/src/dashboard/render.ts, run history | The printed run history does not say which monitor it is of | audit 44 design 5 | cosmetic | Fixed: done, with a test |
| R-1063 | integrations/github-app/src/github-api.ts, settingsInPackage | A package.json with our settings that does not parse counts as no configuration, so pages go untested (from my fix of R-1052) | audit 45 hosted 1 | medium | Fixed: done, with a test |
| R-1064 | integrations/github-app/src/github-api.ts, getRepoConfig | A package.json that GitHub cannot serve as a file stops the checks of a repository without our settings (from my fix of R-1052) | audit 45 hosted 2 | low | Fixed: done, with a test |
| R-1065 | cloud-api/src/db, listMonitorsOfRun | A no stays when its monitor left the project before a check there, although the run is approved again (gap of R-1048) | audit 45 hosted 3 | low | Fixed: done, with a test |
| R-1066 | skills/frontguard | The skill saves baselines without the options that it then compares with, so pages with private text show as changed and the text is saved uncovered | audit 45 docs 1 | medium | Fixed: done, with a test |
| R-1067 | integrations/github-app/src/run.ts, otherPreviewsNote | The advice on previewMatch leads people with settings in package.json to a file that switches those off (gap of R-1052) | audit 45 docs 2 | low | Fixed: done, with a test |
| R-1068 | apps/web/src/lib/docs-content.ts, options | The docs do not say that a page's own viewport and colorScheme win over the options of a run | audit 45 docs 3 | low | Fixed: done |
| R-1069 | apps/web/src/lib/docs-content.ts, label | The docs give a wrong default label for the start page | audit 45 docs 4 | cosmetic | Fixed: done |
| R-1070 | cli/src/cli/init.ts, followed | init --ci misses the port when dev runs the other script with an option of npm, or after another command | audit 45 docs, observation | low | Fixed: done, with a test |
| R-1071 | cli/src/core/config.ts, modes check | A route with a new mode name such as cart is refused, because it is near to dark (from my fix of R-1054) | audit 45 command 1 | medium | Fixed: done, with a test |
| R-1072 | cli/src/plugins/monitor.ts | A webhook address with a user name and password gets no alert, and is printed whole | audit 45 command 2 | low | Fixed: done, with a test |
| R-1073 | create-frontguard-plugin/src/index.ts, parseArgs | Options after -- are taken as names (from my fix of R-1058) | audit 45 command 3 | low | Fixed: done, with a test |
| R-1074 | cli/action-run.sh | The pull request comment keeps saying that everything matches when a later commit breaks the config | audit 45 command 4 | low | Fixed: done, with a test |
| R-1075 | mcp/src/client/cloud.ts | A report with other lines before it is called not complete, with advice that does not help | audit 45 command 5 | cosmetic | Fixed: done, with a test |
| R-1076 | apps/web/src/styles.css, .fg-split | In dark theme the keyboard focus on the comparison of the home page cannot be seen | audit 45 design 1 | low | Fixed: done, with a test |
| R-1077 | report.css and apps/web/src/styles.css | In contrast themes the focus ring cannot be seen on a selected shot, width and tab | audit 45 design 2 | low | Fixed: done, with a test |
| R-1078 | apps/web/src/styles.css, footer | The links in the footer are 32 px high on wide touch screens | audit 45 design 3 | low | Fixed: done, with a test |
| R-1079 | cli/src/report/assets/report.css, .keys | The list of keys is cut at the right on a 320 px phone with 200% text | audit 45 design 4 | cosmetic | Fixed: done, with a test |
| R-1080 | apps/web/src/routes/brand.tsx | The color swatches of /brand are empty in contrast themes | audit 45 design 5 | cosmetic | Fixed: done, with a test |
| R-1081 | cloud-api/src/db/migrations/011 | After a rollback and the next upgrade, an ignored region of one project hides changes on every site of its owner | audit 46 hosted 1 | low | Fixed: done, with a test |
| R-1082 | cloud-api/src/billing/spend-cap.ts | A person on a personal plan gets a usage warning several times when runs start together | audit 46 hosted 2 | low | Fixed: done, with a test |
| R-1083 | integrations/github-app/src/github-api.ts, settingsInPackage | A script named frontguard counts as settings when package.json does not parse (from my fix of R-1063) | audit 46 hosted 3 | cosmetic | Fixed: done, with a test |
| R-1084 | cloud-api/src/routes/dashboard.ts, attachments | An upload whose file field is text answers 500 instead of 400 | audit 46 hosted 4 | cosmetic | Fixed: done, with a test |
| R-1085 | integrations/netlify/lib/core.js | Texts for GitHub can be cut in the middle of an emoji | audit 46 hosted, suspicion | cosmetic | Fixed: done, with a test |
| R-1086 | skills/frontguard SKILL.md:23, references/mcp.md, MCP messages | After saving with the options of the skill, the bare re-check shows regressions that are not real (gap in R-1066) | audit 46 docs 1 | medium | Fixed: done, with a test |
| R-1087 | packages/cli/action-run.sh, refuse | The pull request comment stays green when the Action refuses an input (gap in R-1074) | audit 46 docs 2 | low | Fixed: done, with a test |
| R-1088 | plugins/perf-budgets.ts trackRegressions | A layout shift that starts from 0 is never reported | audit 46 docs 3 | low | Fixed: done, with a test |
| R-1089 | plugins/third-party-scripts.ts | A script with data-src, which the page does not load, is listed | audit 46 docs 4 | low | Fixed: done, with a test |
| R-1090 | run --color-scheme | Does nothing, without a word, when modes of the config set a color scheme | audit 46 docs 5 | low | Fixed: done, with a test |
| R-1091 | cli/prune-baselines.ts stillStories | prune-baselines --apply deletes the baselines of living stories whose id has letters outside ASCII | audit 46 command 1 | high | Fixed: done, with a test |
| R-1092 | render/crop.ts, page-scripts.ts | A page that scrolls inside an element is checked only down to the window height, and the run passes without a word | audit 46 command 2 | medium | Fixed: done, with a test |
| R-1093 | plugins/monitor.ts webhook login | A password with a plain % gets no alert, only "URI malformed" (gap of R-1072) | audit 46 command 3 | low | Fixed: done, with a test |
| R-1094 | cli/init.ts portOf | init takes a port published by Docker or named in wait-on for that of the app | audit 46 command 4 | low | Fixed: done, with a test |
| R-1095 | storage/undo-baselines.ts broughtBack | --undo prints a raw git error in a shallow clone when the last save was an undo | audit 46 command 5 | low | Fixed: done, with a test |
| R-1096 | core/config.ts isMisspelled | A mode name with one letter added or replaced passes without a word (from my fix of R-1071) | audit 46 command 6 | low | Fixed: done, with a test |
| R-1097 | report.client.js decide | A double click or a held key on Yes, keep it also accepts the next change, which nobody has seen | audit 46 design 1 | medium | Fixed: done, with a test |
| R-1098 | cloud dashboard/render.ts renderDiffViewer keys | Holding A accepts one change after another, and each answer is saved | audit 46 design 2 | medium | Fixed: done, with a test |
| R-1099 | cloud dashboard forms | A double click on Pause, Create key, Create monitor or Join is carried out twice; Pause in an old tab resumes; an accepted invitation says it has expired | audit 46 design 3 | medium | Fixed: done, with a test |
| R-1100 | cloud dashboard, roles | Viewers and members of a team get buttons that can only fail | audit 46 design 4 | low | Fixed: done, with a test |
| R-1101 | apps/web DocsNav.tsx | Show all in the docs search loses the keyboard focus | audit 46 design 5 | cosmetic | Fixed: done, with a test |
| R-1102 | apps/web styles.css comparison table | Two words break in the middle at 320 px with large text | audit 46 design 6 | cosmetic | Fixed: done, with a test |
| R-1103 | report.client.js, render.ts keys | No, it is a bug has the key x in the report and R in the dashboard | audit 46 design 7 | cosmetic | Fixed: done, with a test |
| R-1104 | pr-comment.ts renderFailure | The comment says that nothing was checked also when a run breaks after comparing | audit 46 command and design, suspicion | cosmetic | Fixed: done, with a test |
| R-1105 | cloud-api dashboard/render.ts | A member who may not answer is told to select and save pictures (gap of R-1100) | Audit 47: run page of a monitor, as a member without review rights | low | Fixed: done, with a test |
| R-1106 | cli render/crop.ts hiddenInside | The note that a page scrolls inside comes for ordinary pages whose body has an overflow, and for closed menus (gap of R-1092) | Audit 47 docs and command line: overflow-x:hidden on body | medium | Fixed: done, with a test unless only words changed |
| R-1107 | cli plugins/perf-budgets.ts | deltaPct is null by accident in the JSON when a layout shift starts from 0 (gap of R-1088) | Audit 47 docs: run --output json | low | Fixed: done, with a test unless only words changed |
| R-1108 | docs/retention.md | Leaves out .frontguard-debug/ | Audit 47 docs | cosmetic | Fixed: done, with a test unless only words changed |
| R-1109 | cli/index.ts run | A config that prints breaks --output json, so the Action fails a passing run | Audit 47 command line: console.log in the config | medium | Fixed: done, with a test unless only words changed |
| R-1110 | cli/init.ts portOf | Ignores set PORT= of Windows (gap of R-1094) | Audit 47 command line | low | Fixed: done, with a test unless only words changed |
| R-1111 | cli report/console.ts | Judge mode names a report that it does not write | Audit 47 command line | low | Fixed: done, with a test unless only words changed |
| R-1112 | cli diff/model-judge.ts | An answer without a verdict counts as a pass | Audit 47 command line: fake model | low | Fixed: done, with a test unless only words changed |
| R-1113 | cli utils/local-https.ts | Behind a proxy the pages open, but prune-baselines and Storybook say that nothing answers | Audit 47 command line: HTTP_PROXY | low | Fixed: done, with a test unless only words changed |
| R-1114 | cli plugins/third-party-scripts.ts | Scripts of Partytown are missing from the list (gap of R-1089) | Audit 47 command line, suspicion | low | Fixed: done, with a test unless only words changed |
| R-1115 | cli render/docker.ts | A comment says that shards split the pages of a run, which nothing does | Audit 47 command line, suspicion | cosmetic | Fixed: done, with a test unless only words changed |
| R-1116 | cloud-api routes/dashboard.ts renderHtmlWithCsp | The guard against double clicks drops a click on another form, and a corrected form after Stop (gap of R-1099) | Audit 47 design | low | Fixed: done, with a test unless only words changed |
| R-1117 | cli report.client.js | Steady clicks on Yes, keep it count only once (gap of R-1097) | Audit 47 design: 6 clicks 300 ms apart decide 1 | low | Fixed: done, with a test unless only words changed |
| R-1118 | cli report.client.js | A double click on Undo takes back two answers | Audit 47 design | cosmetic | Fixed: done, with a test unless only words changed |
| R-1119 | cli/index.ts | NO_COLOR is ignored and --no-color refused | Audit 47 design | low | Fixed: done, with a test unless only words changed |
| R-1120 | cli report/console.ts | The table of results breaks in a narrow terminal | Audit 47 design: 40 and 56 columns | cosmetic | Fixed: done, with a test unless only words changed |
| R-1121 | web brand page | Printed, the color boxes are empty and have no codes | Audit 47 design | cosmetic | Fixed: done, with a test unless only words changed |
| R-1122 | cloud-api dashboard/render.ts | A viewer gets the Letter keys switch, which does nothing for them | Audit 47 design | cosmetic | Fixed: done, with a test unless only words changed |
| R-1123 | cli report.client.js | The letter keys do nothing with Caps Lock on | Audit 47 design, suspicion | cosmetic | Fixed: done, with a test unless only words changed |
| R-1124 | cloud-api alerts/index.ts | The 95% email says Upgrade your plan where nothing can be bought | Audit 47 design, suspicion; only the words changed | cosmetic | Fixed: done, with a test unless only words changed |
| R-1125 | package-lock.json | Three new advisories: minimatch and its matcher (moderate, linter only), tar (low, on Windows, in the Daytona client) | npm audit on 2026-12-31 | medium | Fixed: updated in the lock file; npm audit finds nothing |
| R-1126 | cloud-api routes/dashboard.ts | The fix of R-1116 did nothing for buttons, and its test did not see that | Audit 48 hosted: two monitors paused at once on a slow server | low | Fixed: done, with a test unless only words changed |
| R-1127 | vercel webhook.ts triggerRun | A 2xx answer without a run counts as triggered, so the event is never sent again | Audit 48 hosted | low | Fixed: done, with a test unless only words changed |
| R-1128 | cloud-api dashboard/render.ts renderMonitorDetail | The page of a monitor tells a member without review rights to save pictures (gap of R-1105) | Audit 48 hosted | cosmetic | Fixed: done, with a test unless only words changed |
| R-1129 | cli report/console.ts | NO_COLOR leaves the marks of the table in color, and --no-color the marks of the steps (gap of R-1119) | Audit 48 docs: real terminal | low | Fixed: done, with a test unless only words changed |
| R-1130 | cli report/console.ts | At 40 columns the table with three widths still breaks (gap of R-1120) | Audit 48 docs | cosmetic | Fixed: done, with a test unless only words changed |
| R-1131 | docs environment and .env.example | Nothing says that a container has the proxy of Docker, and that the browser follows the variables on Linux only | Audit 48 docs, suspicion | cosmetic | Fixed: done, with a test unless only words changed |
| R-1132 | cloud-api dashboard/render.ts run page | After the browser's Stop no answer can be sent again, and signing out right after an answer does nothing | Audit 48 design: slow server | low | Fixed: done, with a test unless only a mark changed |
| R-1133 | web Compare.tsx, Strip.tsx | The homepage draws its line, labels and red ring on pictures that are not there yet or did not load | Audit 48 design | cosmetic | Fixed: done, with a test unless only a mark changed |
| R-1134 | web styles.css .fg-table | One table scrolls sideways at 320 px with the text spacing of WCAG 1.4.12 | Audit 48 design | cosmetic | Fixed: done, with a test unless only a mark changed |
| R-1135 | cloud-api routes/dashboard.ts | The Worker may drop a change when the browser leaves the request for the next one | Audit 48 design, suspicion | low | Fixed: done, with a test unless only a mark changed |
| R-1136 | cli report/console.ts | With --no-color the marks of the steps differ from those of the table | Audit 48 design, suspicion | cosmetic | Fixed: done, with a test unless only a mark changed |
| R-1137 | cli render/crop.ts hiddenInside | A page that scrolls inside a web component or a frame passes without the note that a part was not checked (gap of R-1092) | Audit 48 command line | medium | Fixed: done with a test |
| R-1138 | cli render/crop.ts hiddenInside | The note comes for closed bottom sheets and folded parts (gap of R-1106) | Audit 48 command line | low | Fixed: done with a test |
| R-1139 | cli core/pipeline-run.ts, diff | A change on every page of a large site takes very long to compare: 300 pages 750 s, on one core | Audit 48 command line | low | Fixed: done with a test |
| R-1140 | cli init.ts portOf | init does not find the port in SET PORT= in capitals or with quotes | Audit 48 command line, suspicion | cosmetic | Fixed: done with a test |
| R-1141 | cli report/console.ts | A CI log says nothing during a long stage | Audit 48 command line | low | Fixed: done with a test |
| R-1142 | slack-app runs.ts | An answer of null shows a raw program error to the person | Audit 49 hosted, suspicion | cosmetic | Fixed: done with a test |
| R-1143 | cloud-api routes/teams.ts usage | A mistyped month answers 200 with zeros | Audit 49 hosted, suspicion | cosmetic | Fixed: done with a test |
| R-1144 | cli report/json.ts, action-run.sh, templates/github-actions.ts | With the Action and the workflow of init, a long stage is still silent in the log (gap of R-1141) | Audit 49 docs | low | Fixed: done with a test |
| R-1145 | cli action-run.sh, pr-comment.ts, html.ts | The comment says that baselines are on this machine only, although the Action pushes them right after. A failed push was not named there | Audit 49 docs | low | Fixed: done with a test |
| R-1146 | cloud-api routes/teams.ts | A write to a team that is not there answers 404 Forbidden | Audit 49 docs | cosmetic | Fixed: done with a test |
| R-1147 | cli render/crop.ts | A frame that nobody can see (folded, opacity 0, below the window, scrolling=no) is named as a part of the page that scrolls | Audit 49 command line | low | Fixed: done with a test that fails without it |
| R-1148 | web run/use-pictures.ts | On a slow connection the homepage still draws its line, shield and rings on empty places, until the script runs (gap of R-1133). One failed frame hides the rings of all frames | Audit 49 design | low | Fixed: done with a test that fails without it |
| R-1149 | cloud-api dashboard/styles.ts | Between 700 and 850 px the list of recent runs squeezes the address to a letter a line | Audit 49 design | low | Fixed: done with a test that fails without it |
| R-1150 | cli report.css | In Swipe, the marks cover the names of the two pictures | Audit 49 design | cosmetic | Fixed: done with a test that fails without it |
| R-1151 | cli plugins/third-party-scripts.ts | Scripts that Partytown has already run (type text/partytown-x) are missing in the list (gap of R-1114). The suffix is confirmed in the source of Partytown, not run with it | Audit 49 command line | low | Fixed: done with a test that fails without it |
| R-1152 | cli cli/init.ts | init misses the port when a Windows script has two quoted set commands | Audit 49 command line | cosmetic | Fixed: done with a test that fails without it |
| R-1153 | cloud-api run-identity.ts, github-app run.ts | After a rename of a GitHub repository its baselines are lost, and a known regression passes a required check as a first run | Audit 50 hosted | medium | Fixed: done with a test (repository-names.test.ts) |
| R-1154 | cloud-api migration 011 | A rollback forgets the name of the database that Stripe has, so later subscriptions made before it are not cancelled | Audit 50 hosted, suspicion | low | Fixed: done with a test (repository-names.test.ts) |
| R-1155 | cli report.client.js, report.css | The red ring stays on every change that was visited, so it does not show the current one | Audit 50 design | low | Fixed: done with a test |
| R-1156 | cli report.client.js | With one picture missing, the first change has no mark on the other picture | Audit 50 design | low | Fixed: done with a test |
| R-1157 | web use-pictures.ts, styles.css | When the script of the homepage does not load, its line and rings never appear (from R-1148) | Audit 50 design | cosmetic | Fixed: done with a test |
| R-1158 | cli action-run.sh | The comment says that the job pushes the baselines when the Action then ends without that (report folder outside the workspace, performance budget) | Audit 50 docs | low | Fixed: done with a test |
| R-1159 | cli init.ts, templates/github-actions.ts | init --ci waits for the port of a Windows set command, which Linux ignores | Audit 50 docs | low | Fixed: done with a test |
| R-1160 | openapi.json | The contract allows months such as 2026-13 | Audit 50 docs | cosmetic | Fixed: done with a test |
| R-1161 | cli cli/index.ts | When saving baselines on a pull request fails, the comment of an earlier run still says that everything matches (gap of R-1074) | Audit 50 command line | low | Fixed: done with a test that fails without it |
| R-1162 | integrations/github-app/README.md, CHANGELOG.md | The docs promise that a moved repository stays checked, but its new installation needs the API key first | Audit 51 hosted | low | Fixed: documented |
| R-1163 | cli cli/index.ts | When a save on a pull request is refused for accessibility violations, a general error replaces the comment that lists them (from my fix of R-1161) | Audit 51 docs | low | Fixed: done |
| R-1164 | cloud-api and vercel README, CHANGELOG.md | The docs do not say that the Vercel integration sends the id of the repository too | Audit 51 docs | cosmetic | Fixed: done |
| R-1165 | cli discovery/crawler.ts, left-out.ts | With a saved login, the search for pages opens the app's "Log out" link. The session ends, login pages become the baselines, and later runs pass | Audit 51 command line | high | Fixed: done with a test |
| R-1166 | cli cli/init.ts | init --ci waits for a port nobody uses when one of several started programs gets it with the Windows form set PORT | Audit 51 command line | low | Fixed: done with a test |
| R-1167 | cli templates/github-actions.ts | Two apps in folders that differ only in letters outside ASCII share one workflow file, so the second is never checked | Audit 51 command line | low | Fixed: done with a test |
| R-1168 | cli report.css | On small phones, notices and long names leave 60 to 120 px for the picture, and the page does not scroll | Audit 51 design | low | Fixed: done with a test |
| R-1169 | cli report.css | The words of a missing picture run out of their box beside a wide picture | Audit 51 design | cosmetic | Fixed: done with a test |
| R-1170 | cli report.css | On paper, a change that was looked at earlier has an outline and a ring | Audit 51 design | cosmetic | Fixed: done with a test |
| R-1171 | cloud-api routes/teams.ts | An invitation to "@octocat" or a profile address is accepted, nobody can use it, and it holds a seat for a week | Audit 52 hosted | low | Fixed: done with a test |
| R-1172 | slack-app handler.ts | An uninstall event that arrives after a new installation deletes the new one (from reading the code) | Audit 52 hosted | low | Fixed: done with a test |
| R-1173 | cli core/pipeline-pages.ts | The advice about a login that ended blames pages such as /blog-offers and misses /users/sign_out (from my fix of R-1165) | Audit 52 docs | low | Fixed: done with a test |
| R-1174 | cli cli/init.ts | init in a folder without package.json recommends init --ci, which then fails | Audit 52 docs | low | Fixed: done with a test |
| R-1175 | cli discovery/crawler.ts, left-out.ts | The search still ends the login over links such as WooCommerce's customer-logout or any other name, and login pages become the baselines (gap of R-1165) | Audit 52 command line | high | Fixed: done with a test |
| R-1176 | cli discovery/left-out.ts, prune-baselines.ts | Pages called sign-off, often approvals, are left out, and prune-baselines deletes their baselines (from my fix of R-1165) | Audit 52 command line | medium | Fixed: done with a test |
| R-1177 | cli discovery/crawler.ts | The search for pages follows links such as /delete/1, and the items are gone | Audit 52 command line | medium | Fixed: done with a test |
| R-1178 | cli cli/init.ts | init does not see the port in set PORT=4000&&next dev when several programs start, and says that a server does not come when it does (gap of R-1166) | Audit 52 command line | low | Fixed: done with a test |
| R-1179 | cli discovery/crawler.ts | A login that works only once saves login pages, and the advice to save a new one does not help | Audit 52 command line | low | Fixed: done with a test |
| R-1180 | cli report/assets/report.css | In a low window or with large text the picture runs over the undo line and under the question (from my fix of R-1168) | Audit 52 design | medium | Fixed: done with a test |
| R-1181 | cli report/assets/report.css | On narrow paper such as A5, screenshots print over each other (from my fix of R-1168) | Audit 52 design | medium | Fixed: done with a test |
| R-1182 | cli report/assets/report.css | Controls that have the keyboard focus can be behind the question on small phones (from my fix of R-1168) | Audit 52 design | low | Fixed: done with a test |
| R-1183 | cli report/assets/report.css | On phones, Undo on the end page and What to do next in a long list are below the screen (from my fix of R-1168) | Audit 52 design | low | Fixed: done with a test |
| R-1184 | cloud-api routes/dashboard.ts | Most dashboard buttons show nothing while a slow request runs | Audit 52 design | low | Fixed: done with a test |
| R-1185 | cloud-api dashboard/render.ts | An ignored region beyond the window is drawn outside its small picture, over the text | Audit 52 design (suspicion, shown) | low | Fixed: done with a test |
| R-1186 | cli discovery/crawler.ts, docs | The docs say links that delete are never followed, but /delete-item/1, /deleteItem/2 and /items/1/delete.html are, and the items are gone (gap of R-1177) | Audit 53 docs | medium | Fixed: done with a test |
| R-1187 | cloud-api billing/subscription.ts | A team with two subscriptions loses its plan when the linked one becomes unpaid, although the other one is paid | Audit 53 hosted | low | Fixed: done with a test |
| R-1188 | cloud-api db/migrations/011 | After a rollback and the next upgrade, a monitor whose address was changed is compared with the picture of its old address | Audit 53 hosted | low | Fixed: done with a test |
| R-1189 | cli discovery/crawler.ts | The login check misses an ended login when the page without a login has only a button, an e-mail field or another language, or comes after three public pages (gap of R-1175) | Audit 53 command line | high | Fixed: done with a test |
| R-1190 | cli discovery/crawler.ts | The message names a link such as /blog-offers as the likely cause | Audit 53 command line | low | Fixed: done with a test |
| R-1191 | cli discovery/crawler.ts | The login check stops good runs when opening pages changes the start page, such as a list of last visited pages, or after HTTP 429 (from my fix of R-1175) | Audit 53 command line | medium | Fixed: done with a test |
| R-1192 | cli report/assets/report.css | A report printed while the list is open has no shots | Audit 53 design | medium | Fixed: done with a test |
| R-1193 | cli report/assets/report.css | Low windows wider than 640 px leave a strip of the picture when there are notices (gap of R-1168) | Audit 53 design | low | Fixed: done with a test |
| R-1194 | cloud-api teams/invite-email.ts | The invitation says as a admin | Audit 53 design | low | Fixed: done with a test |
| R-1195 | cli cli/doctor.ts | The lines of doctor wrap in a narrow terminal | Audit 53 design | low | Fixed: done with a test |
| R-1196 | cli discovery/crawler.ts | The note about links that delete says that a page is not opened although it has a baseline and is checked (from my fix of R-1177) | Audit 53 command line | low | Fixed: done with a test |
| R-1197 | cli core/pipeline-pages.ts, cloud-api expected-pages.ts | A hosted run or monitor passes although every page led to the login of another site, and a monitor keeps that as its first baseline | Audit 54 hosted | medium | Fixed: done with a test |
| R-1198 | integrations netlify, vercel README | Two sites built from one repository overwrite the baselines of each other, and no README says that each needs a projectId | Audit 54 hosted | medium | Fixed: in both README files |
| R-1199 | cloud-api billing/subscription.ts | A team with a second, paid subscription loses its plan when Stripe leaves the first past_due for good (gap of R-1187) | Audit 54 hosted | low | Fixed: done with a test |
| R-1200 | integrations/netlify index.js | With failBuild the plugin ends green when the key or the address is missing, and a required status never comes | Audit 54 hosted | low | Fixed: done with a test |
| R-1201 | cloud-api db/migrations/011 | After a rollback and the next upgrade, usage by member is 0 for everybody | Audit 54 hosted | low | Fixed: done with a test |
| R-1202 | cloud-api db/migrations/011 | An address that is changed while the older code runs after a rollback is not noted (gap of R-1188) | Audit 54 hosted (suspicion, shown) | low | Fixed: done with a test |
| R-1203 | apps/web docs-content.ts discover | The text says to save a baseline with --routes for a page in exclude, which is still left out then (from R-1186) | Audit 54 docs | medium | Fixed: docs and contract |
| R-1204 | cli discovery/crawler.ts | Without a saved login, delete links with ids such as item7, clx8f3k... or A1024, and /DESTROY/7, are still opened (gap of R-1186) | Audit 54 docs | medium | Fixed: with a test |
| R-1205 | cli discovery/login-check.ts | An expired login gives no warning when the login page has another name or the same address, and the login page becomes the baseline | Audit 54 docs | medium | Fixed: with a test |
| R-1206 | apps/web openapi.json | The contract does not say that addresses must be https | Audit 54 docs | low | Fixed: docs and contract |
| R-1207 | cli discovery/login-check.ts | A run of an app that takes more than 3 s to load stops with 'The saved login has ended' (from R-1189) | Audit 54 command line | high | Fixed: with a test |
| R-1208 | cli discovery/login-check.ts | An ended login is missed when the saved state also holds a language or a cookie consent, and logged-out pages become baselines (from R-1191) | Audit 54 command line | high | Fixed: with a test |
| R-1209 | cli discovery/login-check.ts | A good run stops when a later page shows new products or news during the search (from R-1189) | Audit 54 command line | medium | Fixed: with a test |
| R-1210 | cli discovery/crawler.ts | Articles, products and the trash page are not found, because their names begin with delete, remove or trash (from R-1186) | Audit 54 command line | medium | Fixed: with a test |
| R-1211 | cli report.css | In low windows the line with Undo is behind the question (from R-1193) | Audit 54 design | low | Fixed: with a test |
| R-1212 | cli report.client.js | In very low windows the marked change can be behind the question (gap of R-1193) | Audit 54 design | low | Fixed: with a test |
| R-1213 | cli report.css | In low windows the focus ring of the picture is partly behind the question | Audit 54 design | cosmetic | Fixed: with a test |
| R-1214 | cli discovery/crawler.ts | The search opens links such as /trash-message/7 and /invoices/2024/8/delete-invoice, which can delete (from R-1210) | Audit 55 docs | high | Fixed: done |
| R-1215 | apps/web docs-content.ts, cli pipeline-discover.ts | The docs and an error say that Histoire works from a running server, but only a build has its list of stories | Audit 55 docs | low | Fixed: done |
| R-1216 | apps/web openapi.json | The contract says that a 401 has no rate-limit headers, but it has them | Audit 55 docs | cosmetic | Fixed: done |
| R-1217 | apps/web docs-content.ts | The website does not say that several sites of one repository need a project id each | Audit 55 docs (suspicion) | low | Fixed: done |
| R-1218 | cloud-api billing/subscription.ts | A team gets the plan of a subscription that Stripe has given up on when its other one ends (gap of R-1199) | Audit 55 hosted | low | Fixed: with a test |
| R-1219 | cloud-api scheduler.ts | A monitor without its baseline whose page leads to a login checks twice each time (from R-1197) | Audit 55 hosted | low | Fixed: with a test |
| R-1220 | slack-app events.ts | An address with a user name in it is refused as private or internal | Audit 55 hosted | cosmetic | Fixed: with a test |
| R-1221 | apps/web docs-content.ts | npm run verify:static fails since R-1186: an example address in the docs looks like a broken link of our own site | Own check, missed in two full checks | medium | Fixed: another example address |
| R-1222 | cli login-check.ts | An ended login is missed when the login page is in the saved language (gap of R-1208) | Audit 55 command line | high | Fixed: with a test |
| R-1223 | cli login-check.ts | An ended login is missed in an app that keeps its menu and only says 'Please sign in' (from R-1208) | Audit 55 command line | high | Fixed: with a test |
| R-1224 | cli login-check.ts | A good run stops where links are random, such as 'You may also like' (gap of R-1209) | Audit 55 command line | high | Fixed: with a test |
| R-1225 | cli crawler.ts | Links such as /projects/7/delete-api-access-key and /delete.php are opened (from R-1210) | Audit 55 command line | high | Fixed: with a test |
| R-1226 | cli login-check.ts | An ended login is missed, and explained wrongly, where only pages with a login ask for news (from R-1207) | Audit 55 command line | medium | Fixed: with a test |
| R-1227 | cli report.client.js | In low windows an answer scrolls the name and the tools away although the change is in view (from R-1212) | Audit 55 design | low | Fixed: with a test |
| R-1228 | cli report.client.js | On a phone held sideways the change can be below the window after an answer | Audit 55 design | low | Fixed: with a test |
| R-1229 | mcp verify-css-patch.ts | It refuses the target that inspect_diff_cluster_dom names, when the model named none | Audit 55 command line | low | Fixed: with a test |
| R-1230 | cli login-check.ts | The warning that the login makes no difference sounds wrong for saved settings such as a theme | Audit 55 command line | cosmetic | Fixed: with a test |
| R-1231 | cli crawler.ts | With a login, links such as /posts/delete-blog-post-12 are opened (from R-1225) | Audit 56 docs | high | Fixed: with a test, or text only |
| R-1232 | cli crawler.ts | Without a login, /remove-cart-item-12 and /delete-api-key-7 are opened, against the docs | Audit 56 docs | medium | Fixed: with a test, or text only |
| R-1233 | playwright | After an upgrade from 0.2.2 the baselines do not count, and a changed page becomes the new one without a word | Audit 56 docs | high | Fixed: with a test, or text only |
| R-1234 | CHANGELOG.md and those of the packages | The breaking changes for people who come from 0.2.2 are missing: --confirm-baselines, --threshold, new pages, MCP write tools | Audit 56 docs | medium | Fixed: with a test, or text only |
| R-1235 | cloud-api README.md | It says that a team cannot be deleted without the permission for invoices, but that is the one for subscriptions (from R-1219) | Audit 56 docs | low | Fixed: with a test, or text only |
| R-1236 | cloud-api scheduler.ts mustWait | A monitor whose pages all lead to a login checks twice at each turn when one of them is new (gap of R-1219) | Audit 56 hosted | low | Fixed: with a test |
| R-1237 | cli login-check.ts | A good run stops when a title with the word login appears during the search, such as 'Fix login on Safari' (from R-1223) | Audit 56 command line | high | Fixed: with a test |
| R-1238 | cli login-check.ts | An ended login is missed on login pages without a password field or a known word, such as 'Continue with Google' (from R-1222) | Audit 56 command line | high | Fixed: with a test |
| R-1239 | cli crawler.ts | With a login /admin/posts/delete-all-drafts is opened (from R-1225), and older forms such as /deleteuser.php?id=7, /item-delete/7 and /trash/empty | Audit 56 command line | medium | Fixed: with a test |
| R-1240 | cli login-check.ts | No warning about an expired login when the saved state also holds a cookie consent (gap of R-1205) | Audit 56 command line | medium | Fixed: with a test |
| R-1241 | cli report.client.js | In low windows with notices an answer scrolls the name of the next shot below the notices (gap of R-1227) | Audit 56 design | low | Fixed: with a test |
| R-1242 | cloud-api dashboard | An empty field for the hours of quiet time ends the quiet time | Audit 56 design | low | Fixed: with a test |
| R-1243 | cli index.ts | A mistyped --url, --browsers or --routes is blamed on a config, also when there is none | Audit 56 design | cosmetic | Fixed: with a test |
| R-1244 | docs-content.ts, CHANGELOG.md, website changelog | They say that --threshold 1 was 1% in 0.2.2, but it was 100%, so a check would never fail | Audit 57 docs | high | Fixed: with a test, or text only |
| R-1245 | cli crawler.ts | Normal pages such as /stain-remover.php, /blog/remove-windows-11-ads and /trash?page=2 are left out of the search (from R-1239) | Audit 57 docs | medium | Fixed: with a test, or text only |
| R-1246 | cli index.ts | Long fractions in the warning on --threshold; --browsers , and --routes with a full address still blame a config (gap of R-1243) | Audit 57 docs | cosmetic | Fixed: with a test, or text only |
| R-1247 | cli login-check.ts | A good run stops where the user is only a button and the one link of the login goes once it is read, such as an unread topic (from R-1238) | Audit 57 command line | high | Fixed: with a test |
| R-1248 | cli login-check.ts | An ended login is missed in apps that draw their menu from saved browser data | Audit 57 command line | medium | Fixed: with a test |
| R-1249 | cli crawler.ts | /posts/remove-wallpaper-in-5-steps and /destroyers.php are left out, and /del.php?id=3 is opened (from R-1231 and R-1239) | Audit 57 command line | low | Fixed: with a test |
| R-1250 | cli login-check.ts | A good run stops when a link changes the start page to the one that visitors get, or a whole workspace | Audit 57 command line | low | Fixed: with a test |
| R-1251 | cloud-api docker-entrypoint.sh | The log says that scheduled work failed when a round takes more than five minutes, although it succeeds | Audit 57 hosted | low | Fixed: with a test |
| R-1252 | cli report.css | The focus ring around the screenshots is only a line at the top | Audit 57 design | cosmetic | Fixed: with a test |
| R-1253 | netlify core.js | A wrong FRONTGUARD_API_URL that answers 200 makes the build wait for a run without an id | Audit 57 hosted | low | Fixed: with a test |
| R-1254 | cli threshold.ts | --threshold 1% is refused by a message that says percentages are fine, with a hint on stack traces; 1.1 prints a long fraction | Audit 57 design | cosmetic | Fixed: with a test |
| R-1255 | packages/cloud-api/src/alerts/index.ts | A known regression of a monitor whose size moves around a limit (9.9% and 10.1%) alerts again at every check, and opens a new PagerDuty incident each time | audit 58, 8 checks with 8 alerts | Medium | Fixed: with a test |
| R-1256 | integrations/github-app/src/run.ts | A check that waits for its preview while the repository is renamed does not see it for about 30 minutes | audit 58, preview reported under the new name | Low | Fixed: with a test |
| R-1257 | apps/web/src/router.tsx | Going to another page, and Back and Forward, scrolls visibly through the whole page | audit 58, positions every 100 ms | Low | Fixed: with a test |
| R-1258 | packages/cli/src/report/assets/report.css | Pictures and captions cover the focus ring of the screenshots at the top and bottom | audit 58, second half of R-1252 | Cosmetic | Fixed: with a test |
| R-1259 | packages/cloud-api/src/dashboard/styles.ts | After an answer the run opens with its header out of view | audit 58, title at 0.25 px | Cosmetic | Fixed: with a test |
| R-1260 | packages/cli/src/discovery/crawler.ts | The search opens delete scripts with more words in their name, such as /order_item_delete.php | audit 58, caused by R-1249 | Medium | Fixed: with a test |
| R-1261 | apps/web/src/lib/docs-content.ts | The commands page does not say that a page's own threshold and freezeTime win over the options | audit 58, --threshold 0.3 without effect | Low | Fixed: the page names them |
| R-1262 | packages/cli/src/cli/index.ts | --redact-sensitive drops the selectors of redactSensitive in the config, so what they hide shows | audit 58, heading readable | Medium | Fixed: with a test |
| R-1263 | packages/cli/src/cli/index.ts | --wait-for-stability does nothing when the config says false | audit 58 | Low | Fixed: with a test |
| R-1264 | packages/cli/src/cli/index.ts | monitor warns about --threshold 1 with a rule it does not have, and twice about 5 | audit 58 | Cosmetic | Fixed: with a test |
| R-1265 | packages/cli/action-run.sh | The Action refuses viewports and browsers with a space after the comma | audit 58, 375, 1440 | Cosmetic | Fixed: with a test |
| R-1266 | packages/cli/src/cli/index.ts | Wrong --freeze-time and --webhook values are blamed on the config and a plugin | audit 58 | Cosmetic | Fixed: with a test |
| R-1267 | packages/cli/src/discovery/login-check.ts | An ended login is missed when the login page greets the person who was there last | audit 58, app remembered, caused by R-1250 | Medium | Fixed: with a test |
| R-1268 | packages/cli/src/discovery/login-check.ts | An ended login is missed in a single-page shop with more than eight pages | audit 58, app spabig | Medium | Fixed: with a test |
| R-1269 | packages/cli/src/discovery/login-check.ts | The login is blamed when a link switched the team or emptied the cart | audit 58, apps ws403 and cart | Low | Fixed: with a test |
| R-1270 | packages/cli/src/utils/git.ts | No baseline can be saved with core.autocrlf and core.safecrlf | audit 58 | Low | Fixed: with a test |
| R-1271 | packages/cli/src/cli/index.ts | update-baselines --undo ignores --routes and takes back the whole save | audit 58 | Low | Fixed: with a test |
| R-1272 | packages/cli/src/discovery/crawler.ts | The search opens /del/7 and /users/del?id=3 | audit 58, suspicion, confirmed | Low | Fixed: with a test |
| R-1273 | packages/cloud-api/src/alerts | After a person accepts a change, another change on the same page sends no alert when it is not larger than the accepted one | 30% told and accepted, then 16% (or 31%): no message on any channel (audit 59) | medium | Fixed: fixed with tests |
| R-1274 | packages/cloud-api/src/alerts | A snooze or an undelivered check raises the size that counts as told, so later changes are never told | 6% told, 30% while snoozed, 16% told after it, then 30% never told (audit 59) | medium | Fixed: fixed with tests |
| R-1275 | packages/cloud-api/src/alerts | The same problem is told again when it was larger during a snooze or an outage of the channels | 9.9% told, 10.1% while snoozed, 9.9%: told again with a new PagerDuty incident (audit 59) | low | Fixed: fixed with tests |
| R-1276 | integrations/github-app/src/state.ts | A check that waits for its preview while the repository moves to another owner runs with the key of the former owner and never ends | renamePending keeps the old installationId (audit 59) | medium | Fixed: fixed with tests |
| R-1277 | integrations/slack-app/src/handler.ts | /frontguard status refuses a good address when the look-up of its name is slow or down for a moment | DNS answer after 1 s, or 503: "DNS resolution timed out" (audit 59) | low | Fixed: fixed with tests |
| R-1278 | packages/cli/action-run.sh | The Action turns viewports "375 1440" into one screen of 3,751,440 px and passes | All spaces are removed, not only those beside a comma (audit 59, from R-1265) | medium | Fixed: fixed with tests |
| R-1279 | packages/cli/src/discovery/crawler.ts | Articles such as /blog/remove-old-paint.php are not followed, against the configuration page | deletesSomething answers for any file with the word in its name (audit 59, from R-1260) | low | Fixed: fixed with tests |
| R-1280 | packages/cloud-api/README.md | The README says "told once" of a page that is told twice when it starts below 10% | 9.9% then 10.1%: two messages (audit 59) | cosmetic | Fixed: fixed with tests |
| R-1281 | packages/cloud-api/src/dashboard/styles.ts | At 400% zoom the message that something was done is below the window | 320x256: message top 295 px on the API keys page (audit 59, from R-1259) | low | Fixed: fixed with tests |
| R-1282 | apps/web/src/router.tsx | A link to a section of another page scrolls visibly through the whole page | Home page, "What is different": 37 positions in 0.7 s (audit 59) | low | Fixed: fixed with tests |
| R-1283 | apps/web/src/components/docs/OnThisPage.tsx | Back loses the place after a click under "On this page" | Scrolled to 2313, other page, Back: 3813 (audit 59) | low | Fixed: fixed with tests |
| R-1284 | packages/cloud-api/src/dashboard/styles.ts | On a phone the page of a change shows an empty grey area while its pictures load, because "Loading" lies under the question bar | 360x740: word at 666 px, bar from 639 px (audit 59) | low | Fixed: fixed with tests |
| R-1285 | packages/cli/src/cli/index.ts | update-baselines --undo suggests options that it then refuses | --undo --routes / says "with your other options" (audit 59) | cosmetic | Fixed: fixed with tests |
| R-1286 | apps/web/src/router.tsx | Back loses the place when the reader scrolled before the script of the page was ready | Home page, click on Terms right after loading, Back: top of the page (found while testing R-1283) | low | Fixed: fixed with tests |
| R-1287 | packages/cli/src/cli/index.ts | An empty --url (a variable that is not set) checks the address of the config without a word, and a save takes pictures of it | run --url "$NOT_SET": 1 passed, exit 0 (audit 59). The same for --preview-url, --config, --routes, --threshold, --viewports, --browsers | medium | Fixed: fixed with a test |
| R-1288 | packages/cli/src/cli/index.ts | monitor --webhook "" sends no alert and does not say so | regression found, 0 requests (audit 59) | low | Fixed: fixed with a test |
| R-1289 | packages/cli/src/plugins/page-text.ts | Text below ignore or mask is in the markdown and json snapshots, so they differ at each run | Noise0.84...after (audit 59), also in the Playwright plugin | low | Fixed: fixed with a test |
| R-1290 | packages/cli/src/plugins/perf-budgets.ts | trackRegressions warns of a millisecond | ttfb 0.01s (+1357%) for an unchanged page (audit 59) | cosmetic | Fixed: fixed with a test |
| R-1291 | packages/cli/src/discovery/crawler.ts | The search opens /index.php?route=account/address/delete&address_id=3 | deletesSomething does not look into the value of a query (audit 59, suspicion, confirmed) | low | Fixed: fixed with a test |
| R-1292 | packages/cli/src/plugins/third-party-scripts.ts | A script that loads only in the second mode of a page is not listed | The key has no mode and the first picture wins (audit 59, suspicion, confirmed) | low | Fixed: fixed with a test |
| R-1293 | packages/playwright/src/visual-test.ts | A mask selector that the browser cannot read is left out without a word | mask: ["bad[["] (audit 59, suspicion, confirmed) | low | Fixed: fixed with a test |
| R-1294 | integrations/slack-app/wrangler.toml | The Slack app does not start as a Worker: its entry exports two plain strings, which the runtime refuses. No address answers, not even /health | Audit 60: `wrangler dev` with the README's steps: "Incorrect type for map entry 'HELP_TEXT'" | high | Fixed: The entry of the Worker exports only the handler. Checked with wrangler dev, and a test reads the entry of all four Workers. |
| R-1295 | packages/cloud-api/src/scheduler.ts | An open problem of a project's monitor is told again, and on-call is paged again, after each approval of a pull request in which the page differed below the threshold | Audit 60: the same difference, three approvals, three alerts | medium | Fixed: A problem of a project's page is named by the run in which somebody accepted it while it was new or failed. Test on both stores. |
| R-1296 | integrations/github-app/src/handler.ts | A repository moved to another owner while its run is under way leaves the check in progress for good | Audit 60: GitHub answers 404 to the old installation, a day later still in progress | low | Fixed: The app asks GitHub for the installation the repository has now and ends the check there. Test with a fake GitHub. |
| R-1297 | integrations/slack-app/src/runs.ts | After a slow look-up the work in the background can take the full 30 s a Worker has, so the last message can be lost | Audit 60: 5 s look-up, 10 s start, 15 s waiting, read in the code | low | Fixed: The wait for the result is shorter by the time of the look-up. Test. |
| R-1298 | packages/cli/src/render/playwright.ts | Parts of a page that fade in when a visitor scrolls to them are blank in the picture, so a change in them passes without a word | Audit 60: a page with IntersectionObserver sections, one made red with other text: "All pages match", exit 0 | high | Fixed: A page with see-through parts below the first screen is scrolled to them before the picture, also in the plugin and the fix renderer. Parts that hide again are named. Six tests. |
| R-1299 | packages/cli/src/cli/index.ts | A run with an empty option leaves "everything matches" on the pull request | Audit 60: fake GitHub, `run --url=` exits 2 and the older green comment stays | medium | Fixed: An empty option of a run is refused inside the command, as other wrong values are. Test with a fake GitHub. |
| R-1300 | packages/cli/src/report/assets/report.css | Two fingers cannot zoom the picture in Swipe: report, dashboard and the comparison on the home page | Audit 60: page scale stays 1 after a pinch, 5 everywhere else | medium | Fixed: touch-action allows pinch zoom, and a second finger ends the drag. Tests with two fingers in all three places. |
| R-1301 | packages/cloud-api/src/dashboard/styles.ts | Run page: pictures that load are empty black boxes of 460 px with "Loading" out of sight, and everything jumps up afterwards | Audit 60: word at 845 px with the bar from 743 px at 390x844, layout shift 0.21 | low | Fixed: The word stands at the top of the box, and a box without a known size is 120 px high. Test. |
| R-1302 | packages/cloud-api/src/dashboard/styles.ts | Run page on phones: the address of the site breaks in the middle of a word | Audit 60: 148 px wide at 360 px | cosmetic | Fixed: The address has the whole row. Test. |
| R-1303 | apps/web/src/styles.css | Home page on very wide screens: the film strip falls apart into four islands | Audit 60: gap of 412 px at 2560 px, 16 px within a pair | cosmetic | Fixed: The strip is at most a little wider than the text. Journey at 2560 px. |
| R-1304 | apps/web/src/styles.css | Comparison table on phones: text touches the edge of its column | Audit 60: "Partly, off at first" ends on the edge at 360 px | cosmetic | Fixed: 4 px of room at the right of the column. |
| R-1305 | packages/cloud-api/src/scheduler.ts | An open problem is told again when the run in which the page was accepted is deleted, although picture and site are the same | Audit 61: DELETE of an old approved run, or deleting a second monitor of the project; brought in by R-1295 | low | Fixed: The run of the accepted look is kept with the picture at the approval, so it outlives that run. Test on both stores. |
| R-1306 | packages/cloud-api/src/scheduler.ts | A check reads nearly all approved runs of a project once per failing page | Audit 61: 24 s in the store for 100 failing pages and 3000 runs; brought in by R-1295 | low | Fixed: Same change: no query per page any more. |
| R-1307 | packages/cli/src/render/hidden-parts.ts | A list with buttons that show on hover takes 10 s longer for each picture, gives a false warning, and a change in a later part passes | Audit 61: 90 rows with hover buttons; brought in by R-1298 | high | Fixed: The parts are shown with an animation of the browser and the page is not scrolled. What a style shows on hover or focus is left out. Tests, and 22 pages of the reviewer stay the same in 3 runs. |
| R-1308 | packages/cli/src/render/playwright.ts | A menu opened with actions closes again before the picture when the page has parts that fade in | Audit 61: a menu that closes on scroll; brought in by R-1298 | medium | Fixed: The parts are shown with an animation of the browser and the page is not scrolled. What a style shows on hover or focus is left out. Tests, and 22 pages of the reviewer stay the same in 3 runs. |
| R-1309 | apps/web/src/lib/docs-content.ts | The plugin guide shows a named export, and plugin install tells to import the default one | Audit 61: import fails with exit 2 | low | Fixed: The example has a default export. |
| R-1310 | integrations/slack-app/README.md | The README names index.ts as the entry of the Worker | Audit 61 | cosmetic | Fixed: The list names worker.ts. |
| R-1311 | integrations/github-app/README.md | A new sentence splits two that belong together | Audit 61 | cosmetic | Fixed: The sentences are in their order again. |
| R-1312 | packages/cli/src/render/hidden-parts.ts | Healthy pages fail at random: the scroll starts counters, slides and content fetched on view, and the picture is taken while they move | Audit 61: a counter failed 8 of 8 runs; brought in by R-1298 | high | Fixed: The parts are shown with an animation of the browser and the page is not scrolled. What a style shows on hover or focus is left out. Tests, and 22 pages of the reviewer stay the same in 3 runs. |
| R-1313 | packages/cli/src/render/hidden-parts.ts | Parts that fade in inside another such part stay blank without a word | Audit 61: cards with their own reveal in a section with one | high | Fixed: Every part is looked at by itself, by its size without a transform. Tests. |
| R-1314 | packages/cli/src/render/hidden-parts.ts | Parts that grow from nothing (scale 0) stay blank without a word | Audit 61 | high | Fixed: Every part is looked at by itself, by its size without a transform. Tests. |
| R-1315 | packages/cli/src/render/hidden-parts.ts | The run warns of parts that the settings ignore | Audit 61 | low | Fixed: Nothing hides again without a scroll, so the warning is gone. |
| R-1316 | packages/cli/src/render/hidden-parts.ts | Parts that WOW.js hides with visibility stay blank without a word | Audit 61 | medium | Fixed: Every part is looked at by itself, by its size without a transform. Tests. |
| R-1317 | apps/web/src/styles.css | The text of the comparison table still touches the edge on phones of 360 px and less | Audit 61: right padding 0; R-1304 was fixed only above 360 px | low | Fixed: 4 px also at 360 px and less. Journey measures 320, 360 and 390 px. |
| R-1318 | packages/cloud-api/src/dashboard/page.ts | Dashboard pages jump when the font arrives on a first visit | Audit 61: layout shift up to 0.53 at 1024 px | low | Fixed: The font is preloaded. Test. |
| R-1319 | packages/cli/src/render/playwright.ts | The warning about hidden parts names none and does not say what to do | Audit 61 | low | Fixed: The warning names up to two parts and what to do. A part is only left when a style of the page insists with !important. Test. |
| R-1320 | apps/web/src/styles.css | The focus ring of the links in the top bar has no top edge | Audit 61: the ring begins 5 px above the window | cosmetic | Fixed: The ring is inside the link. Journey. |
| R-1321 | apps/web/src/styles.css | The printed home page has a hole in its film strip | Audit 61: A4 | cosmetic | Fixed: No automatic margins in print. Journey. |
| R-1322 | packages/cli/src/report/console.ts | The most common failure line breaks inside a word in a terminal of 80 columns | Audit 61: 2 columns too long | cosmetic | Fixed: The line is 11 characters shorter, also in the README and the sample. |
| R-1323 | packages/cloud-api/src/dashboard/render.ts | The result of a run takes three lines beside an empty half on phones | Audit 61: 320 px | cosmetic | Fixed: The result has the whole row. |
| R-1324 | packages/cli/src/render/hidden-parts.ts | A card, link or button with a hover style stays blank when it fades in, and a change in it passes | Audit 62: a:hover{opacity:.8}; brought in by R-1312 | high | Fixed: Parts are no longer chosen by guesses from their styles: one is shown unless it would cover content that is visible. Test. |
| R-1325 | packages/cli/src/render/hidden-parts.ts | Content over a background layer stays blank when it fades in, and a change in it passes | Audit 62; brought in by R-1312 | high | Fixed: Parts are no longer chosen by guesses from their styles: one is shown unless it would cover content that is visible. Test. |
| R-1326 | packages/cli/src/render/hidden-parts.ts | A closed menu in the header is shown over the page, and a change under it passes | Audit 62; brought in by R-1312 | medium | Fixed: A menu in a layer that begins on the first screen stays hidden, and so does one over content. Test. |
| R-1327 | packages/cli/src/render/hidden-parts.ts | After an action that scrolled, a closed dialog is shown on the page | Audit 62; brought in by R-1312 | medium | Fixed: Parts are no longer chosen by guesses from their styles: one is shown unless it would cover content that is visible. Test. |
| R-1328 | packages/cli/src/render/hidden-parts.ts | Outlined fields of Material UI get a doubled label | Audit 62; brought in by R-1312 | low | Fixed: Parts are no longer chosen by guesses from their styles: one is shown unless it would cover content that is visible. Test. |
| R-1329 | packages/cli/src/render/hidden-parts.ts | A hidden quote is printed over the visible one in the same grid cell | Audit 62; brought in by R-1312 | low | Fixed: Parts are no longer chosen by guesses from their styles: one is shown unless it would cover content that is visible. Test. |
| R-1330 | packages/cli/src/render/hidden-parts.ts | Buttons that show on hover are in the picture when their styles come from another host or through an import | Audit 62; brought in by R-1312 | low | Fixed: Stylesheets of other sites and imported ones are read too. Test. |
| R-1331 | packages/cli/src/render/hidden-parts.ts | The time grows with the square of the number of parts | Audit 62: 30 s for 4000; brought in by R-1312 | low | Fixed: The browser works out the page once instead of once for each part: 4000 in 2 s. Test. |
| R-1332 | packages/cli/src/render/hidden-parts.ts | Parts with a position of their own, in a frame, or smaller than 20 px stay blank when they fade in | Audit 62: a masonry and a frame; single letters found while fixing | medium | Fixed: They are shown too. Test. |
| R-1333 | packages/cli/src/render/playwright.ts | The warning about hidden parts also names parts that the settings leave out | Audit 62: ignore, mask and maxHeight; brought in by R-1319 | low | Fixed: Such a part is shown in the picture, so there is no warning left. Test. |
| R-1334 | apps/web/src/lib/docs-content.ts | The docs do not say which fading parts stay hidden | Audit 62 | low | Fixed: The docs, the changelog and the decision say what stays hidden. |
| R-1335 | packages/cloud-api/src/approve-run.ts | A new problem sends no alert when two pull requests were tested side by side | Audit 62: the accepted look is taken from the baseline at the approval, not from the one the run was compared with | low | Fixed: A picture keeps which accepted look it was compared with, from the moment it is taken. Test. |
| R-1336 | packages/cloud-api/src/dashboard/styles.ts | Dashboard pages still jump on a slow first visit, when the font comes after the first picture | Audit 62: shift of 0.54 at 1.6 Mbit/s; R-1318 was fixed only for fast lines | low | Fixed: A typeface that comes late is not used on that visit. Test with a slow typeface. |
| R-1337 | packages/cloud-api/src/dashboard/render.ts | Long page names break inside a word in the dashboard, the hosted report and the alert email | Audit 62: 375 px; the report of the CLI breaks them after a slash | cosmetic | Fixed: Names break after a slash there too. Test. |
| R-1338 | packages/cloud-api/src/dashboard/styles.ts | The list of monitors wraps short facts beside an empty third of the row on tablets | Audit 62: 900 px | cosmetic | Fixed: The columns are wider. Test. |
| R-1339 | integrations/netlify/index.js | The deploy log does not say that a run found a regression | Audit 63: only 'Run finished: completed' without failBuild | medium | Fixed: The log says the result with a link. Test. |
| R-1340 | packages/cloud-api/README.md | After the local setup no monitor can be created, and nothing says how | Audit 63: 402, monitors need the Business plan | low | Fixed: The README gives the command, which was tried on a local database. |
| R-1341 | packages/cli/src/cli/run.ts | Without Docker, --docker exits with 127, which no table of exit codes has | Audit 63 | low | Fixed: It ends with 2. Test. |
| R-1342 | packages/cli/src/render/hidden-parts.ts | Parts hidden with both opacity and visibility stay blank, and a change in them passes | Audit 63: autoAlpha of GSAP, invisible opacity-0 of Tailwind; brought in by R-1324 | high | Fixed: Shown with their visibility too. Test, and the reviewer's pages report the change. |
| R-1343 | packages/cli/src/render/hidden-parts.ts | Custom checkboxes and selected options further down always look ticked | Audit 63; brought in by R-1324 | medium | Fixed: What a state shows, and marks in controls, stay as they are. Tests. |
| R-1344 | packages/cli/src/render/hidden-parts.ts | Parts that Elementor lets come in stay blank | Audit 63: .elementor-invisible has only visibility | medium | Fixed: Shown like those of WOW.js. Test. |
| R-1345 | packages/cli/src/render/hidden-parts.ts | Parts that come in by a flip or a wipe stay blank | Audit 63: flips of AOS, clip-path | low | Fixed: Shown. The docs name what is not: parts that only move or grow. Test. |
| R-1346 | packages/cloud-api/src/dashboard/styles.ts | With large text on a phone, the result is printed over the next column | Audit 63: 200% text at 360 px; brought in by R-1338 | medium | Fixed: Columns follow the size of the text again on phones, and are wider only from 37.5em. Test with large text. |
| R-1347 | packages/cloud-api/src/dashboard/styles.ts | The label of an empty required field is cut off above the window | Audit 63: 360x740, field at y = 0 | low | Fixed: Every field keeps room for its label. Test. |
| R-1348 | packages/cloud-api/src/dashboard/render.ts | Long page names still break inside a word in two places about ignored regions | Audit 63: left over from R-1337 | cosmetic | Fixed: Names break after a slash there and in every question before a deletion. Test. |
| R-1349 | apps/web/src/styles.css | Rows of a terminal are wider than the smallest phone on computers that round the width of letters | CI of PR 447; 271 instead of 256 px | low | Fixed: Their width is exact everywhere. All website checks pass with both ways of drawing letters. |
| R-1350 | apps/web/browser/check.mjs | The check of the copy buttons clicks before the page is ready on a slow computer | CI of PR 447 | low | Fixed: It waits until the buttons work. |
| R-1351 | packages/cloud-api/src/index.ts | A PagerDuty incident stays open when a check ends while its account is erased | Audit 63: states are read before the images are deleted | low | Fixed: The states are read again after the images are gone, and a check that finds its monitor gone closes what it opened. Tests, and the reviewer's case. |
| R-1352 | packages/cloud-api/src/db/d1-store.ts | An account whose erasure fails while the database is away, or whose Worker dies, stays closed for writing | Automatic review of PR 447 | medium | Fixed: The minute tick opens an account again whose erasure has not ended after an hour. Test with both stores. |
| R-1353 | packages/cli/src/diff/recolor.ts | A link or small text in a new color passes without a word where the browser draws letters with colored edges, as on GitHub's computers | CI of PR 447; 10 tests, seen here with Ubuntu's font settings | high | Fixed: Each color channel is judged by itself. Tests with such letters on every computer. |
| R-1354 | packages/cli/src/diff/pixel.ts | Text that moved by a quarter of a pixel fails a page there, because colored edges count two or three times as many pixels | CI of PR 447; 4 tests | medium | Fixed: The limit for one spot counts brightness when only colored edges moved. Edits and new colors still fail. |
| R-1355 | packages/cli/src/report/assets/report.css | The toolbar of the report wraps at 901 px where the width of letters is rounded | CI of PR 447 | low | Fixed: Text has the same width on every computer. |
| R-1356 | packages/cloud-api/src/dashboard/styles.ts | The address of a site wraps in the list of monitors at 901 px on such a computer | CI of PR 447 | low | Fixed: Text has the same width on every computer. |
| R-1357 | packages/cli/vitest.config.ts | 15 tests fail on GitHub, because CI is set there and Frontguard is stricter then | CI of PR 447; saving baselines, a remote, the plugin | medium | Fixed: The tests run without CI, and those about it set it. |
| R-1358 | packages/cli/test/report/html-review.test.ts | A test reads the color of a button while it is still pressed | CI of PR 447 | low | Fixed: It waits until the button is let go. |
| R-1359 | packages/playwright/src/diff.ts | The Playwright plugin does not load in a CommonJS project | CI of PR 447; came with the fix of R-1354 | high | Fixed: It loads no module of the CLI that only works as an ES module. The test of the packed packages passes. |
| R-1360 | packages/cli/test/render/docker.test.ts | A test takes the trace export from its old file | CI of PR 447 | low | Fixed: The import is right. |
| R-1361 | packages/cli/src/utils/redact.ts | A megabyte of web tokens takes several seconds to redact | CI of PR 447: 4.9 s on Node 24, limit 4 s | low | Fixed: One pass over the text. Same result as before on 300,000 random texts. |
| R-1362 | packages/cloud-api/README.md | The command for the Business plan makes runs without a team fail, and deleting a team undoes it | docs reviewer of audit 64, on a local Worker | medium | Fixed: The plan is given to the account and to its team. Tried with wrangler. |
| R-1363 | packages/playwright/src/visual-test.ts | The plugin names the page around a changed button whose width is a part of a pixel | docs reviewer of audit 64: 101.7 px gives main | medium | Fixed: Boxes are compared in whole pixels. A test with four widths. |
| R-1364 | packages/cloud-api/README.md | The command for the Business plan does not reach the database of the container | docs reviewer of audit 64 | low | Fixed: The README has the command for the container. Not tried in Docker. |
| R-1365 | apps/web/src/lib/docs-content.ts | The guide does not say that parts hidden with visibility stay blank | docs reviewer of audit 64 | low | Fixed: The guide says so. |
| R-1366 | apps/web/src/router.tsx | After a docs search the focus stays in the menu while the page changes | design reviewer of audit 64: 89 Tab presses to leave the list | medium | Fixed: The focus goes to the section. A browser test on two sizes. |
| R-1367 | packages/cloud-api/src/dashboard/render.ts | In a long list of monitors the sites that need a look and the form are hard to find | design reviewer of audit 64, 120 monitors | low | Fixed: Those to look at come first, and the form is above the list. |
| R-1368 | packages/cloud-api/src/dashboard/render.ts | "Compare plans" leads to a page without plans | design reviewer of audit 64 | low | Fixed: The link is called About paid plans. |
| R-1369 | packages/cloud-api/src/dashboard/styles.ts | Phones show a switch for letter keys that they do not have | design reviewer of audit 64 | cosmetic | Fixed: The switch and the keys are off on a phone. |
| R-1370 | apps/web/src/components/Footer.tsx | The footer names a year that is over | design reviewer of audit 64 | cosmetic | Fixed: No year. |
| R-1371 | packages/cli/src/discovery/crawler.ts | Pages more than maxDepth links from the start page are left out without a word | command reviewer of audit 64: 24 of 200 pages checked, exit 0 | medium | Fixed: The run names them. A test. |
| R-1372 | packages/cli/src/render/playwright.ts | A failed action names no mode, so the same line comes once per mode | command reviewer of audit 64 | cosmetic | Fixed: The line names the mode. |
| R-1373 | packages/cli/src/core/config.ts | A width or browser that is listed twice is blamed on the routes | command reviewer of audit 64 | cosmetic | Fixed: Listed twice is once. |
| R-1374 | integrations/github-app/src/run.ts | Three pull requests with one commit and no preview can stay blocked for good | hosted reviewer of audit 64: up to 8 of 10 | medium | Fixed: The newest check does not count one that was only replaced. A test with twelve rounds. |
| R-1375 | packages/cloud-api/src/db/d1-store.ts | A run that ends during an abandoned erasure is told as failed and then as passed | hosted reviewer of audit 64 | low | Fixed: Such a run is not failed. A test with both stores. |
| R-1376 | packages/cloud-api/README.md | The steps for the Business plan say to create a team in the dashboard, which cannot | docs reviewer of audit 65; came with the fix of R-1362 | medium | Fixed: The README gives the request that creates one. The reviewer ran the steps with it. |
| R-1377 | packages/cloud-api/docker-entrypoint.sh | With a SCHEDULE_SECONDS that sleep does not take, monitors never run and only one log line says so. With 0 the loop spins | hosted reviewer of audit 65, ep.sh | medium | Fixed: The container stops with a message. Tests in self-host.test.ts |
| R-1378 | integrations/github-app/src/run.ts whyNotNeutral | Several pull requests with one commit are blocked when the app has no API key and a preview template: each check sees the other one open | hosted reviewer of audit 65, nokey.test.ts: up to 33 of 40 | low | Fixed: A check that blocks because of another is not counted, and the one that ends last looks at the newest again. Test with twelve rounds |
| R-1379 | packages/cloud-api/src/dashboard/render.ts | The title says that 2 of 40 sites are not checked, and these stay somewhere in the list | hosted reviewer of audit 65, plan.test.ts | low | Fixed: They come right after those that need a look. Test in dashboard-people.test.ts |
| R-1380 | packages/cloud-api/src/db/factory.ts isProduction, docker-entrypoint.sh | ENVIRONMENT=Production or prod switches the check of API keys off without a word | hosted reviewer of audit 65, envp.test.ts | low | Fixed: Case and spaces do not count, and the container stops for any other word. Tests in sec-6 and self-host |
| R-1381 | apps/web/src/router.tsx | A search result whose section has the same name as the current one puts the focus at the top of the page, and the next Tab loses the section | design reviewer of audit 65; 13 names occur on several pages | medium | Fixed: The focus follows the section whenever the link names one. Journey in check.mjs |
| R-1382 | packages/cloud-api/src/dashboard/render.ts | Pausing a monitor that needs a look moves its row far down the list, and the page with it | design reviewer of audit 65: row 2 to row 43 | low | Fixed: The order does not depend on the pause. Test in dashboard-people.test.ts |
| R-1383 | packages/cloud-api/src/dashboard/styles.ts | No space between "Add a monitor" and the table below it | design reviewer of audit 65: 0 px | cosmetic | Fixed: A token's space after the form, measured in dashboard-browser.test.ts |
| R-1384 | packages/cloud-api/src/alerts/index.ts sendUsageWarningEmail | The email at 80% advises to upgrade where nothing can be bought, and at 100% says the limit is about to be reached | design reviewer of audit 65 | cosmetic | Fixed: It says what happens at 100%, and that it has happened |
| R-1385 | packages/cli/src/report/console.ts | A first run with only new pages tells to compare each one and speaks of a change | design reviewer of audit 65 | cosmetic | Fixed: It asks to look at each one. Test in console.test.ts |
| R-1386 | packages/playwright/src/visual-test.ts | On phones and sharp screens targetSelector names the wrong element: the changed area is in pixels of the screen, the boxes in pixels of the page | command reviewer of audit 65, t2.mjs | medium | Fixed: The boxes are multiplied by the scale of the screen. Tests with a phone, a broken scale and a part of the page |
| R-1387 | packages/cli/src/render/dom-elements.ts, packages/playwright/src/visual-test.ts | On a right-to-left page wider than the screen the report names the wrong element | command reviewer of audit 65 | low | Fixed: Boxes are measured from where the picture begins. Tests in both packages |
| R-1388 | packages/cli/src/storage/image-upload.ts | An S3 server that takes an image and never answers holds the run for ever, without a report | command reviewer of audit 65: 423 s | low | Fixed: 60 seconds for an image, then one warning and the run goes on without the others |
| R-1389 | packages/cli/src/discovery/crawler.ts | The note "Not opened" names pages with a baseline, which the same run checks | command reviewer of audit 65 | cosmetic | Fixed: The note is written when the saved pages are known |
| R-1390 | packages/cli/src/cli/guide.ts | The setup guide says that the config which init writes needs an install | docs reviewer of audit 66 | cosmetic | Fixed: The guide says which of the two needs it |
| R-1391 | packages/playwright/src/visual-test.ts takeCapture | On a right-to-left page wider than the window the picture of an element or the window shows another part, and a broken element passes | command reviewer of audit 66, sel.mjs; Playwright alone takes the same picture | medium | Fixed: The part is cut out of the picture of the whole page. Three tests with an element, a window and a phone |
| R-1392 | packages/cli/src/render/page-scripts.ts coverRectsInPage | On such a page ignore rects and maskRegions cover the wrong place | command reviewer of audit 66, mask.mjs | medium | Fixed: The cover is placed from where the picture begins. Test in integration.test.ts |
| R-1393 | packages/cli/src/core/config.ts plugins | An entry that is not a plugin (a name, a function not called) is left out without a word, and the run passes | command reviewer of audit 66 | medium | Fixed: The config check refuses it and says what to write. Tests in config-plugins.test.ts |
| R-1394 | integrations/github-app/src/run.ts tellNoRun | One failed GitHub request leaves the newest check blocking for no reason | hosted reviewer of audit 66, look.test.ts; came with R-1378 | low | Fixed: Tried three times, and then by the schedule. Test in commit-history.test.ts |
| R-1395 | packages/cloud-api/src/alerts/index.ts, report-html.ts | The limit is rounded to one decimal, so an alert says 0.06% changed with a limit of 0.1% | hosted reviewer of audit 66, thr.test.ts | cosmetic | Fixed: Limits are written as set. Test in limit-percent.test.ts |
| R-1396 | apps/web/src/router.tsx | A link to the section or page that the reader is on does nothing after they scrolled away | design reviewer of audit 66 | medium | Fixed: The page goes there again, with the focus. Journey in check.mjs |
| R-1397 | packages/cloud-api/src/dashboard/styles.ts | Recent runs sits too close to the form when there are no monitors | design reviewer of audit 66: 24 px in place of 48; came with R-1383 | cosmetic | Fixed: A section keeps its own space. Measured in dashboard-browser.test.ts |
| R-1398 | packages/cloud-api/src/dashboard/render.ts send | Without a connection a decision says "Failed to fetch" | design reviewer of audit 66 | low | Fixed: It says that there is no connection and what to do. Test in dashboard-people.test.ts |
| R-1399 | packages/cloud-api/src/db/d1-store.ts removeMember, updateMemberRole, acceptInvitation | A member who was removed or got a lower role gets back in, or gets the old role again, with an older invitation that is still open | hosted reviewer of audit 67, inv7.test.ts | medium | Fixed: Joining, a new role and a removal close the other open invitations of that person. Tests in left-over-invitations.test.ts for both stores |
| R-1400 | packages/cloud-api/src/alerts/index.ts, dashboard/format.ts | A failing difference below 0.005% is shown as 0.00% (threshold 0%) | hosted reviewer of audit 67, off7.test.ts | cosmetic | Fixed: It says less than 0.01%. Test in limit-percent.test.ts |
| R-1401 | packages/cli/src/core/config.ts whyNoPlugin | The message about a wrong plugin names createA11yPlugin, which does not exist | docs reviewer of audit 67; came with R-1393 | low | Fixed: The name is right, and a test checks that it is exported |
| R-1402 | packages/cli/src/core/config.ts whyNoPlugin | A plugin left out through an unset variable stops the run with "it has no name" and no word on what to write | docs reviewer of audit 67 | low | Fixed: The message says that it is empty and to write false. Tests in config-plugins.test.ts |
| R-1403 | CHANGELOG.md, apps/web releases | The changelog says one message for a missing browser, but with one of several missing every page and width has it | docs reviewer of audit 67 | cosmetic | Fixed: Both say when none is installed; with some, the others are still checked and the run fails |
| R-1404 | integrations/netlify/index.js | With an API on this computer the deploy log says See null | docs reviewer of audit 67 | cosmetic | Fixed: No address is named when there is none. Test in core.test.js |
| R-1405 | packages/cli/src/core/config.ts auth.storageState | An empty login file, as from an unset variable, is accepted and the pages are checked signed out | suspicion of the docs reviewer of audit 67 | low | Fixed: The run stops and says so. Test in config-plugins.test.ts |
| R-1406 | packages/playwright/src/visual-test.ts, cli/src/render/page-scripts.ts | On a phone with a page wider than the screen, selector takes another part of the page and a broken element passes; masks of the window lie in the wrong place | command reviewer of audit 67, d.mjs, e.mjs, f.mjs; Playwright alone takes the same picture | high | Fixed: The part is cut out of the picture of the whole page, and masks have their place on the page. 8 tests with four widths and both directions |
| R-1407 | packages/playwright/src/visual-test.ts | A page that scrolls inside an element passes without a word about what was not checked | command reviewer of audit 67, h.mjs | medium | Fixed: A warning says how many pixels, as in the CLI. Test in integration.test.ts |
| R-1408 | apps/web/src/router.tsx | A link to the top of the page one is on leaves the focus on the link when the address has a section, as after the skip link; a quick Back can lose the place | design reviewer of audit 67, skipfoot.mjs; the second came up with its test | low | Fixed: The focus goes to the heading, and only Back and plain links stay with the browser. In the same journey of check.mjs, which goes back at once |
| R-1409 | packages/playwright/src/visual-test.ts | With fullPage: false on a phone that shows a wide page smaller, targetSelector names another element or none | docs reviewer of audit 68, b.spec, c.spec | low | Fixed: The boxes are scaled like the picture. Three cases in integration.test.ts |
| R-1410 | cloud-api outcome, dashboard, report | The hosted service said "No visual regressions" and "Everything looks the same" for pages of which it had checked only a part, and hid the warning of the CLI | Audit 68: 7,278 px page cut at 5,000, app that scrolls inside an element | Medium | Fixed: test/partly-checked.test.ts |
| R-1411 | cloud-api invitations | Joining with an older invitation silently deleted a newer one with a higher role, and told members to ask for a new link | Audit 68, from the fix of R-1399 | Low | Fixed: test/left-over-invitations.test.ts |
| R-1412 | cli monitor history, console, report; playwright plugin | A tiny change reads "0.00%" | Audit 68: an alert and a pass show the same number | Cosmetic | Fixed: test/plugins/monitor.test.ts |
| R-1413 | playwright visual-test.ts | On a phone with a wide page, and on wide right-to-left pages, `selector` on a dialog, tab bar or floating button saved another part of the page, and a broken one passed | Audit 68: 38 of 48 cases missed, 8 of them new with the fix of R-1406 | High | Fixed: test/integration.test.ts |
| R-1414 | github-app repo-config | A `maxHeight` over 20,000, valid for the CLI, gets the run refused and blocks the pull request | Audit 69, new with R-1410 | Medium | Fixed: the setting was taken out again, see R-1417 |
| R-1415 | cloud-api outcome, report | The notice about partly checked pages advises a setting to runs that have the most already, and to monitors in the short report | Audit 69, new with R-1410 | Low | Fixed: the setting was taken out again, see R-1417 |
| R-1416 | redaction defaults | `redactSensitive` leaves a password in the saved accessibility tree and picture while the page shows what is typed | Audit 69: type=text name=password | Medium | Fixed: test/security/cli-security-reliability.test.ts |
| R-1417 | cloud-api monitors, runs | `maxHeight` or `viewportHeight` on the runs of a project breaks every monitor of it: pictures of two heights are compared for ever | Audit 69, new with R-1410; no approval repairs both | High | Fixed: settings taken out again, see DECISIONS.md |
| R-1418 | slack-app, netlify | Messages say only "No visual regressions" for pages checked in part | Audit 69: only GitHub, the dashboard and the report named them | Low | Fixed: integrations/slack-app/test/runs.test.ts, integrations/netlify/test/core.test.js |
| R-1419 | playwright plugin, parts cut from wide pages | The element is measured before web fonts are there, so the cut is in the wrong place or shows fallback text | Audit 69: wide phone pages and wide right-to-left pages, false failures up to 69% | Medium | Fixed: packages/playwright/test/integration.test.ts |
| R-1420 | cli monitor history | An address of over 255 characters stops the check before any alert; addresses in other alphabets share one folder | Audit 69: ENAMETOOLONG in afterCompare, no webhook | Medium | Fixed: packages/cli/test/plugins/monitor.test.ts |
| R-1421 | cli ignore rect, plugin maskRegions | Covers lie behind open dialogs and popovers, so private or changing parts are in the picture | Audit 69: the top layer is above every z-index | Medium | Fixed: test/render/page-scripts.test.ts, packages/playwright/test/integration.test.ts |
| R-1422 | playwright plugin | The warning calls a dialog larger than the screen that only lies partly beside it | Audit 69: 272 px dialog on a 393 px screen | Low | Fixed: packages/playwright/test/integration.test.ts |
| R-1423 | create-frontguard-plugin | Half a project is left when a file exists | Audit 69: folder with a README.md | Low | Fixed: test/scaffold.test.ts |
| R-1424 | dashboard monitor page | The notice about partly checked pages pushes the name of the monitor off the first screen and repeats a page for each width | Audit 69, new with R-1410 | Low | Fixed: test/partly-checked.test.ts |
| R-1425 | cli report | A sentence starts with a small letter for a change under 0.01% | Audit 69 | Cosmetic | Fixed: test/report/html.test.ts |
| R-1426 | cloud-api outcome | A width is listed once per browser when browsers draw the page at different heights | Audit 70, new with R-1424 | Low | Fixed: packages/cloud-api/test/partly-checked.test.ts |
| R-1427 | cloud-api run page, report | Messages say that the run names the partly checked pages, but it names ten | Audit 70, new with R-1410 | Low | Fixed: packages/cloud-api/test/partly-checked.test.ts |
| R-1428 | cli ignore rect, plugin maskRegions | Styles of the page for popovers shrink or hide the cover, so private parts show | Audit 70, new with R-1421: `[popover]{max-width:240px}` | High | Fixed: packages/cli/test/render/page-scripts.test.ts |
| R-1429 | cli monitor | A history folder that cannot be made stops the check before any alert | Audit 70: rest of R-1420 | Medium | Fixed: packages/cli/test/plugins/monitor.test.ts |
| R-1430 | cloud-api outcome | The first run does not say that pages are checked only in part, where people save the pictures | Audit 70, against openapi.json | Low | Fixed: packages/cloud-api/test/partly-checked.test.ts |
| R-1431 | cli AI, docs | No document says that a custom base URL needs its version, and a 404 there blames the model | Audit 70 | Low | Fixed: packages/cli/test/diff/ai-provider.test.ts |
| R-1432 | skill, create-frontguard-plugin | The lists of redacted fields miss password names, and the scaffold links to the wrong guide | Audit 70 | Low | Fixed: skills/frontguard/references, templates.ts |
| R-1433 | cli report, terminal | The notice about pages that go on below names a page once for each width and hides most pages | Audit 70: 2 of 6 pages named | Low | Fixed: packages/cli/test/report/cut-pages.test.ts |
| R-1434 | cloud-api outcome | "and 1 more" after a list of widths reads like one more width | Audit 70 | Cosmetic | Fixed: packages/cloud-api/test/partly-checked.test.ts |
| R-1435 | cli ignore rect, plugin maskRegions | With a page style for ::backdrop, each cover darkens the whole picture, so a real change passes | Audit 70, new with R-1421 | High | Fixed: packages/cli/test/render/page-scripts.test.ts |
| R-1436 | cli plugins | A plugin whose beforeDiscover returns an incomplete config stops the run with a message about baseUrl | Audit 70 | Low | Fixed: packages/cli/test/core/plugins.test.ts |
