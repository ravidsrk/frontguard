# Frontguard for GitHub

The Frontguard GitHub App is a pre-release worker intended to turn pull
requests into visual-regression Check Runs. It is not currently an end-to-end
alternative to the CLI or composite Action.

> **Current limitation:** the bootstrap workflow does not start the target application.

When a PR opens or its head commit changes, the app:

1. Resolves the **preview URL** the PR deployed to (Vercel, Netlify or
   Cloudflare Pages — or a configurable template).
2. Creates a Check Run on the commit: **in progress** when the preview is known,
   otherwise **queued** until a deployment event reports one.
3. Reads the repo's configuration from the base branch (see below). Only when GitHub says that there
   is no such file, the defaults are used.
4. Calls the Frontguard Cloud API to run visual-regression checks against
   that URL.
5. Completes the Check Run when the run finishes, with a summary of pages
   tested, regressions, warnings and pages that could not be compared.

| The check ends as | when |
| --- | --- |
| `success` | the pages were compared and none has a regression |
| `failure` | a page has a regression or could not be compared, or the whole run failed (the sandbox did not start, the run was cut off) and there is a baseline for one of its pages |
| `neutral` | nothing was compared and there is no baseline yet, such as on a first run. Also when no run was started, because no API key is set up, no preview was reported, or the pull request repairs the configuration. Never after another check of the same commit that has a result, see [below](#checks-of-the-same-commit) |
| `action_required` | no run was started and somebody has to act: the limit of the plan is used up, the API key is refused or its stored entry is damaged, the configuration or the preview address is not valid, the pull request would break the configuration, or something that the run depends on could not be read in three tries: the configuration, whether the pull request changes it, the previews that were reported, or the Cloud API did not answer. Also instead of `neutral` when an earlier check of the same commit has a result |

GitHub lets a required check pass when it is `success`, `skipped` or `neutral`, so `failure` and
`action_required` block it. The text says what to do. When a whole run failed, the check says that nothing was compared and why. Choose **Re-run** to try again.

When GitHub does not create the check in three tries, no run starts, because nobody would hear of its
result. The app tries it again every five minutes for a day, while the pull request is open and has no newer
commit. Until then a required check is missing, which blocks the merge.

A check never stays open without a run. It waits up to 30 minutes for the preview.
A check that still waits also ends when the pull request is closed or gets a newer
commit, unless an open pull request still has that commit.

**Re-run** on the check, and **Re-run all checks**, test the same commit again.
So does reopening a pull request or marking it as ready. Each time a new check is made,
and it replaces one of the same commit that still waits for its preview. When the base
branch of a pull request changes, only a check that still waits starts again, with the
configuration of the new base branch.
GitHub does not name the pull request for checks on forks, so those are ignored.

### Checks of the same commit

GitHub looks at the newest check of a commit only. So a check that compared nothing never lets a commit pass that
was tested or blocked before:

| Earlier checks of the commit | A new check that gets no run | A new run that finds no baseline |
| --- | --- | --- |
| none, or only `neutral` | `neutral` | `neutral` |
| one is not finished yet | `action_required` | `neutral` |
| the last comparison was a `failure` | `action_required` | `action_required` |
| the last comparison was a `success` | `action_required` | `neutral` |
| only `action_required` | `action_required` | `neutral` |

A pull request that repairs the configuration is only blocked by a `failure`, or by a check that is not finished yet.
The app reads the earlier checks from GitHub, so this also holds without `KV`. While GitHub does not list them, the new
check stays open.

A new check needs the preview again. The app asks GitHub for the deployments and statuses of the commit when it does not
remember one. If the preview is gone, deploy the commit again and choose **Re-run**, or push a new commit.

### Merge queue

GitHub wants the required checks on the commits of a merge queue too. The app creates the check there at once, with what
the newest checks of the pull requests say. It **takes no new screenshots**: it does not notice when two pull requests look right
alone and wrong together, or when the base branch has changed what a pull request shows. The next pull request does.

The check covers the pull request and all those before it in the queue, because GitHub can merge them as one group. It is
`failure` when one of them failed, `action_required` when one has no visual check, has one that is not finished or that
blocks, or cannot be read, `neutral` when nothing was compared for one, and `success` when all passed.
Pull requests from forks have no check unless `FRONTGUARD_ALLOW_FORK_PRS` is set, so they are blocked in the queue if this
check is required.

An app that was registered before December 2026 needs the permission **Merge queues: read** and the event **Merge group**.
Each installation has to accept the new permission. Until then the check never appears in the queue, which merges nothing.

### Configuration

The app reads the first of these files from the base branch:

1. `.github/frontguard.yml` or `.github/frontguard.yaml`
2. `frontguard.config.json`
3. `package.json`, when it has a `frontguard` key and there is no other config

and passes on `routes`, `viewports`, `browsers`, `threshold`, `maxHeight`,
`viewportHeight` and `projectId`. A `maxHeight` over 20000, which the CLI allows, counts as 20000. `previewMatch` stays
with the app and [chooses the preview to test](#several-previews-of-one-commit). The check names
other settings in the file, because cloud runs do not use them.

A pull request is always tested with the settings of its base branch. When it changes the file, the app
reads the new one too, but only to check it: the Cloud API says at `POST /v1/run/validate` whether it accepts the settings.
A pull request that would break the file is blocked before the merge. One that repairs a broken file is not
blocked by the broken one, is not tested, and counts after the merge. It is only called a repair when the Cloud API
accepts the new settings. One that replaces a mistake with another one is blocked, with both reasons.

`frontguard.config.ts`, `.js`, `.mjs`, `.cjs`, `.mts` and `.cts` are code. The app does not execute code
from a repository, so the check then says that the file was not read and that the
defaults were used. Add one of the files above to change the settings of cloud runs.

On install the app can open a **bootstrap PR** with a `frontguard.config.json` in a
repo that has no config. Its generated workflow is pinned to `ravidsrk/frontguard@v0`,
but it is only a scaffold: it must be adapted to start the app or provide a reachable
preview URL before Frontguard can capture screenshots. When an attempt fails half-way, the next
one goes on with its branch. A bootstrap PR that somebody closed is not opened again, also when its
branch was deleted.

## Install

There is no marketplace listing, so there is no one-click install. The worker can be self-hosted for development from
[`integrations/github-app/`](./), but the limitations above still apply. Use
the CLI or composite Action for working visual comparisons today.

### Choose repositories

The app supports either "All repositories" or a hand-picked subset. The
`installation_repositories` event is honoured, so adding a repo later still
triggers the bootstrap flow.

### Baseline status

A run is compared with the baselines you approved in the Frontguard dashboard for the
same repository, with the same API key. They stay when you rename the repository or move it to
another owner, once it had a run with this version. Another owner has another installation id, so give
that one the same API key, best before the move. Until then its checks are `neutral`, which a required
check lets pass. A check whose run is under way during the move still ends, if the app is installed there. To share the baselines of a team project, put its
id in the configuration file. The owner of the API key has to be a member of that team:

```yaml
# .github/frontguard.yml
projectId: <Frontguard project id>
```

Baseline-branch selection and automatic refresh after merge are not implemented
for GitHub App runs yet. Use the CLI or composite Action workflow to manage
git-orphan baselines until that App flow ships.

## Self-hosting

The handler is a Cloudflare Worker (see [`wrangler.toml`](./wrangler.toml)).
It works with github.com only. GitHub Enterprise Server is not supported yet.

### Deploy target

Use a Workers Paid plan. The free plan allows 50 requests to other services for one event, and a pull request that
changes the settings needs about 40 to GitHub.

```bash
cd integrations/github-app
wrangler deploy
```

The default route is `github-app.frontguard.dev/*`; change `[[routes]]` in
`wrangler.toml` to your own hostname before deploying. Whatever hostname
you pick must match the webhook URL configured on the GitHub App.

### Environment variables

| Variable                       | Required | Purpose                                                                   |
| ------------------------------ | -------- | ------------------------------------------------------------------------- |
| `GITHUB_WEBHOOK_SECRET`        | yes      | HMAC secret GitHub signs webhook deliveries with. Fail-closed — without it every webhook is rejected. |
| `GITHUB_APP_ID`                | yes      | Numeric App id from the App settings page.                                |
| `GITHUB_APP_PRIVATE_KEY`       | yes      | PEM-encoded private key (PKCS#1 `RSA PRIVATE KEY` from GitHub or PKCS#8 `PRIVATE KEY`). `\n` in place of the line breaks works too. |
| `FRONTGUARD_API_URL`           | yes      | Base URL of the Cloud API the app forwards runs to.                       |
| `FRONTGUARD_API_KEY`           | single-tenant | Bearer token used only when `FRONTGUARD_SINGLE_TENANT_INSTALLATION_ID` matches the installation. |
| `FRONTGUARD_SINGLE_TENANT_INSTALLATION_ID` | single-tenant | Explicit GitHub installation ID bound to `FRONTGUARD_API_KEY`. |
| `FRONTGUARD_TEAM_ID`           | no       | Team that runs with `FRONTGUARD_API_KEY` are billed to. Needed when the key's owner belongs to several paid teams, or uses the paid team of somebody else. |
| `FRONTGUARD_INSTALLATION_KEYS` | multi-tenant | JSON map `{ "<installationId>": "<apiKey>" }`, or `{ "<installationId>": { "apiKey": "…", "teamId": "…" } }`. In KV, store `{ "apiKey": "…", "teamId": "…" }` under `installation:<id>:credentials`. |
| `FRONTGUARD_CALLBACK_SECRET`   | yes      | Shared secret sent on `POST /v1/run` (`X-Frontguard-Callback-Secret`) and required on `/runs/:id/complete` callbacks. Fail-closed. The Cloud API needs the same value, and `GITHUB_APP_URL` with the address of this worker. Without both, checks never end. |
| `FRONTGUARD_PREVIEW_URL_TEMPLATE` | no    | Fallback `https:` URL template (e.g. `https://pr-{prNumber}.preview.example.com`) used when no Vercel/Netlify/Cloudflare deployment event has been observed for the PR's head commit. `{branch}` is slugified to a safe DNS label. |
| `FRONTGUARD_PREVIEW_MATCH`     | no       | Which preview to test when several projects deploy the same commit, for repositories without `previewMatch`. See [below](#several-previews-of-one-commit). |
| `FRONTGUARD_ALLOW_FORK_PRS`    | no       | Set to `"true"` to opt in to running checks on fork PRs (disabled by default). |
| `KV`                           | recommended | Cloudflare Workers KV namespace for durable preview caches, pending PRs, Check Run bindings, and per-installation credentials. Without it a pull request that waits for its preview is only known to one isolate, and its check can stay queued. |

The cron trigger in `wrangler.toml` runs every five minutes. It ends the checks of pull
requests whose preview never came, and goes on with a check that a worker began and could
not finish. For that the app keeps an entry in `KV` until the run has started or the check
has ended. It asks GitHub first whether the check exists, so there is no second check, and
the Cloud API starts one run per check.

Set secrets with `wrangler secret put <NAME>`. Non-secret vars (the template)
can live in `[vars]` in `wrangler.toml`.

### Permissions and scopes

Configured in [`manifest.yml`](./manifest.yml):

| Permission       | Scope  | Why                                                       |
| ---------------- | ------ | --------------------------------------------------------- |
| `pull_requests`  | write  | Read pull requests; open the bootstrap PR.                |
| `checks`         | write  | Create / update the visual-regression Check Run.          |
| `contents`       | write  | Read the configuration (settings from `base.ref`, the file of the pull request only to check it); open the bootstrap PR. |
| `workflows`      | write  | Plant `.github/workflows/frontguard.yml` in the bootstrap PR. |
| `metadata`       | read   | Implicit on every GitHub App.                             |
| `merge_queues`   | read   | Receive `merge_group` events.                             |
| `statuses`       | read   | Pick up Vercel preview URLs from `commit_status` events, and from the commit on a re-run. |
| `deployments`    | read   | Pick up Netlify / Cloudflare Pages preview URLs from `deployment_status` events, and from the commit on a re-run. |

### Webhook events

The app subscribes to:

- `pull_request` (opened / synchronize / reopened / ready_for_review) — main trigger. `closed` and a changed base branch only matter while a check waits.
- `check_run`, `check_suite` (rerequested) — test the commit again.
- `merge_group` (checks_requested) — the check of a [merge queue](#merge-queue).
- `installation`, `installation_repositories` — for the bootstrap PR flow.
- `status` — Vercel posts a `success` commit status with `context: "Vercel"` and the preview URL in `target_url`.
- `deployment_status` — Netlify and Cloudflare Pages publish here; we cache the URL keyed by head commit SHA.

## Preview URL detection

The app looks for the address of the preview deployment in this order:

1. **Provider-observed URL** — a `commit_status` (Vercel) or `deployment_status`
   (Netlify / Cloudflare Pages) seen earlier on the same commit SHA. Kept
   for seven days in KV, or in the memory of the worker instance without KV. After that the app
   asks GitHub for the deployments and statuses of the commit. Deployments to production are never used. Only addresses on
   `*.vercel.app`, `*.netlify.app` and `*.pages.dev` are used. For previews on a domain of your
   own, set `FRONTGUARD_PREVIEW_URL_TEMPLATE`.
2. **`FRONTGUARD_PREVIEW_URL_TEMPLATE`** — rendered with the PR's
   `{owner}`, `{repo}`, `{prNumber}`, `{commitSha}`, `{commitShortSha}`, and
   `{branch}`.
   In the host name, a long branch is cut so that the whole part between two dots
   has at most 63 characters, as DNS requires: `preview-{branch}` keeps 55 characters of the
   branch. Your deployment has to cut the name in the same way. If the address is still not
   valid, the check ends at once with the reason.
3. **Nothing** — the check stays queued until a deployment event arrives, for at
   most 30 minutes. We deliberately never fall back to the github.com URL.

### Several previews of one commit

In a monorepo, each project can deploy a preview of the same commit. Name the one to test in the
configuration file on the base branch:

```yaml
# .github/frontguard.yml
previewMatch: "Preview – web"
```

The text is compared with the whole deployment environment (for a Vercel commit status, its
context, such as `Vercel – web`) and with the whole host name. `*` stands for any text, and upper
and lower case are the same: `"*– web"` or `"web-*.vercel.app"`. Other previews are ignored, also
on a re-run. If none matches within 30 minutes, the check ends and names those that were reported.

`FRONTGUARD_PREVIEW_MATCH` does the same for all repositories without `previewMatch`.
Without either, the first preview is tested, and when another project deploys the commit too, the
check says so.

## Development

```bash
cd integrations/github-app
npm install
npm test          # vitest
npm run typecheck # tsc --noEmit
```

The handler is a pure Hono app; tests exercise it without spinning up a real
worker. Mock fetches via `globalThis.fetch = …` in the test scope — see
`test/webhook.test.ts` for the pattern.

## Marketplace listing

There is no marketplace listing. `manifest.yml` has the fields one would need:

- `name: Frontguard`
- `url: https://frontguard.dev`
- `hook_attributes.url` — must match the deployed worker route above.
- `default_permissions` — must match the table above; widening these later
  forces existing installs to re-consent.

## License

MIT — see the repo root [`LICENSE`](../../LICENSE) for full terms.
