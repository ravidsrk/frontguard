# Frontguard for Netlify

[![npm](https://img.shields.io/npm/v/@frontguard/netlify-plugin.svg)](https://www.npmjs.com/package/@frontguard/netlify-plugin)

A [Netlify Build Plugin](https://docs.netlify.com/integrations/build-plugins/)
that runs [Frontguard](https://frontguard.dev) visual-regression checks against
every deploy preview, posts the results to the originating GitHub PR, and
optionally sets a failing commit status that can hold back the pull request.

## What it does

The plugin runs in the `onSuccess` lifecycle (after the deploy is live, so the
preview URL is reachable) and:

1. Resolves the preview URL — `DEPLOY_PRIME_URL`, then `DEPLOY_URL`, then `URL`.
2. POSTs a run to `${apiUrl}/v1/run` using your Frontguard API key.
3. Polls `${apiUrl}/v1/runs/:id` until the run reaches a terminal status
   (`completed` / `failed`), or until `waitMinutes` (10 by default) are over.
4. Posts a Markdown summary to the GitHub PR (when a token is available).
5. If `failBuild = true`, keeps the commit status `frontguard/netlify/<site name>` on GitHub, and
   fails the plugin when the run has a regression or a page that could not be
   compared, or did not finish in time. The deploy itself stays live, see
   [Holding back a pull request](#holding-back-a-pull-request).

Production deploys are skipped by default; set `productionToo = true` to
include them. A local `netlify build` is skipped too, because it deploys nothing.

## Install

```bash
npm install -D @frontguard/netlify-plugin
```

Then add it to `netlify.toml`:

```toml
[[plugins]]
  package = "@frontguard/netlify-plugin"

  [plugins.inputs]
    apiUrl = "https://your-cloud-api.example.com"
    routes = ["/", "/pricing", "/blog"]
    failBuild = false
    productionToo = false
```

## Configuration

### Inputs (`netlify.toml`)

| Input           | Default                      | Description                                                                |
| --------------- | ---------------------------- | -------------------------------------------------------------------------- |
| `apiUrl`        | —                            | Optional Frontguard Cloud API base URL (`https:`). **Prefer the env var `FRONTGUARD_API_URL`, which takes precedence over `netlify.toml`.** |
| `apiKey`        | —                            | Frontguard API key. **Prefer the env var `FRONTGUARD_API_KEY`.**           |
| `routes`        | `["/"]`                      | Routes (paths) to screenshot. Each is appended to the preview URL.         |
| `failBuild`     | `false`                      | Fail the plugin and the GitHub commit status on a regression.               |
| `productionToo` | `false`                      | Also run on the `production` deploy context.                               |
| `githubToken`   | —                            | Token for PR comments and the commit status. **Prefer the env var `GITHUB_TOKEN`.**          |
| `projectId`     | —                            | Optional Frontguard project ID to scope baseline lookups and runs. **Prefer the env var `FRONTGUARD_PROJECT_ID`.** |
| `teamId`        | —                            | Frontguard team the run is billed to. Needed when the owner of the API key belongs to several paid teams, or uses the paid team of somebody else. **Prefer the env var `FRONTGUARD_TEAM_ID`.** |
| `statusContext` | `frontguard/netlify/<site name>` | Name of the commit status. If you set it and several sites are built from one repository, give each site another name. |
| `waitMinutes`   | `10`                         | How long to wait for the result, up to 60. The env var `FRONTGUARD_WAIT_MINUTES` takes precedence. |

### Secrets (Netlify UI → Site settings → Environment variables)

- `FRONTGUARD_API_KEY` — **required**. Create one in your cloud-api dashboard
  or via the API after you deploy `@frontguard/cloud-api`.
- `FRONTGUARD_API_URL` — **recommended**. Base URL of your self-hosted cloud-api
  (`https:`). Takes precedence over `inputs.apiUrl` in `netlify.toml` so
  untrusted deploy-preview branches cannot redirect API requests.
- `FRONTGUARD_PROJECT_ID` — optional. Frontguard project ID to scope runs and baseline lookups (takes precedence over `inputs.projectId`).
- `FRONTGUARD_TEAM_ID` — optional. Id of the Frontguard team that is billed (takes precedence over `inputs.teamId`). Needed when the key belongs to several paid teams. The build log does not list them.
- `FRONTGUARD_WAIT_MINUTES` — optional. Takes precedence over `inputs.waitMinutes`.
- `GITHUB_TOKEN` — optional. Enables PR comments and, with `failBuild`, the commit status. A fine-grained PAT or
  GitHub App token with `pull_requests:write` is enough for comments; the commit status also needs `statuses:write`.

> Never put `FRONTGUARD_API_KEY` or `GITHUB_TOKEN` in `netlify.toml`. The
> file is committed to your repository. Use Netlify environment variables —
> the plugin will pick them up automatically.

## Plugin manifest

The full manifest is in [`manifest.yml`](./manifest.yml). There is no
marketplace listing. Install the plugin as described under [Install](#install).

```yaml
name: "@frontguard/netlify-plugin"
inputs:
  - name: apiUrl
    required: false
  - name: apiKey
  - name: routes
    default: ["/"]
  - name: failBuild
    default: false
  - name: productionToo
    default: false
  - name: githubToken
  - name: projectId
    required: false
  - name: teamId
    required: false
  - name: statusContext
    required: false
  - name: waitMinutes
    default: 10
```

## What a run is compared with

With a `projectId`, a run is compared with the approved baselines of that project, and its
team shares them. Otherwise it is compared with what you approved for the same GitHub
repository with the same API key. A site that is not on GitHub needs a `projectId`, because
every deploy preview has a new address.

**Several sites built from one repository each need their own `projectId`.** Without it, `/` of the
docs site is compared with `/` of the shop, and saving one makes the other fail. Set
`FRONTGUARD_PROJECT_ID` on each Netlify site.

A deploy preview that asks visitors for a password or a login cannot be checked. A page that leads
to the login of another site counts as not compared. The first run has nothing to compare with: open it
in the dashboard and save its screenshots as baselines.

## How it picks the URL

| Variable             | Set when                                  | Used as                            |
| -------------------- | ----------------------------------------- | ---------------------------------- |
| `DEPLOY_PRIME_URL`   | Always                                    | First-choice preview URL.          |
| `DEPLOY_URL`         | Always                                    | Fallback if the prime URL is empty.|
| `URL`                | Always                                    | Last resort (the production URL).  |
| `REVIEW_ID`          | Deploy previews of GitHub PRs             | PR number for the comment.         |
| `REPOSITORY_URL`     | Always                                    | Parsed to `owner/repo` for comments.|
| `CONTEXT`            | Always (inside a real Netlify build)      | Decides skip / run / production-too.|

A local `netlify build` never starts a run, whatever its `--context` is. The Netlify CLI sets the
same variables as a real build there, but the addresses in them do not exist.
`netlify deploy --build` does deploy, so the plugin tests its `DEPLOY_URL`.

## Holding back a pull request

The plugin cannot stop a deploy. It needs the deployed URL, so it runs in `onSuccess`,
when the deploy is already live, and Netlify does not let a plugin fail the build at
that point. With `failBuild = true` it does two things instead:

- It sets the commit status `frontguard/netlify/<site name>`, for example
  `frontguard/netlify/acme-shop`, to `pending` while the run is going on, and
  then to `success`, `failure` or `error`.
  Require that status in a GitHub branch protection rule or ruleset, and the pull
  request cannot be merged while the check fails. This needs `GITHUB_TOKEN` with
  permission to write commit statuses, and pull requests to write comments.
  When several sites are built from one repository, each has a status of its own, so
  require all of them. The deploy log shows the name. It changes when you rename the site,
  unless you set `statusContext`. When Netlify deploys the same commit of a site twice, for
  example for a branch and for its pull request, the check that ends last counts.
- It fails the plugin, which the Netlify deploy log and deploy summary show.

A run fails when **any** of the following holds:

- a page has a regression (over the threshold)
- a page could not be compared, for example because it did not load
- the run itself failed or did not finish in time, so nothing was compared. Retry the deploy to run it again
- the Cloud API cannot be reached, or refuses the run, for example because of its key or a used-up limit
- it is a first run: nothing was compared until you save its screenshots as baselines

A difference under the threshold does **not** fail the run, and neither does a new page beside
pages that were compared.

The verdict comes from the Cloud API (`outcome` in `GET /v1/runs/{id}`). The commit status, the
comment and the deploy log name the pages that could not be compared, and why.

## Local development

```bash
npm test         # vitest
npm run typecheck # tsc --noEmit on the JS sources (checkJs: true)
```

The plugin is pure ESM JavaScript with JSDoc types. The pure decision logic
lives in [`lib/core.js`](./lib/core.js); [`index.js`](./index.js) only wires
the Netlify lifecycle to it. Unit tests live in
[`test/core.test.js`](./test/core.test.js) and use `fakeFetch` injection —
no network calls.

To test locally against a Netlify deploy without merging, point at a branch
of your repo and trigger a deploy preview from GitHub. Watch the Netlify
deploy log for lines prefixed `[frontguard]`.

## Troubleshooting

### "FRONTGUARD_API_URL / FRONTGUARD_API_KEY not set — skipping run."

The plugin requires both an API URL and an API key. With `failBuild = true` it fails without them,
and the commit status is `error`. Confirm
`FRONTGUARD_API_KEY` is set in **Site settings → Environment variables**
and that the deploy is using the right scope (you can scope env vars to a
specific deploy context).

### "Skipped: This is a local build, so there is no deploy to test"

You ran `netlify build` on your own machine or in another CI service. This is expected.
Use `netlify deploy --build` to test a real deploy from there.

### "Skipped: No Netlify CONTEXT set (not running inside a Netlify build)"

Something other than Netlify or the Netlify CLI ran the plugin.

### "Skipped: Skipping production context (set productionToo to enable)"

The plugin skips `production` deploys by default to keep your screenshot
budget on previews where reviewers can actually act on regressions. Set
`productionToo = true` in `netlify.toml` to opt in.

### "Run error: ..."

The plugin could not start or read the run. With `failBuild = true` the commit status
is `error` and the plugin fails. Otherwise the error is only logged.

### The PR comment never appears

The PR comment is best-effort and requires three things:

- `GITHUB_TOKEN` env var with `pull_requests:write` / `issues:write`.
- `REPOSITORY_URL` parseable as a GitHub URL (Netlify sets this for repos
  connected via GitHub).
- `REVIEW_ID` set — Netlify provides this for deploy previews of GitHub PRs
  but not for branch deploys.

The plugin logs `No PR comment:` with what is missing. It logs
`Could not post PR comment (non-blocking).` when GitHub refused the comment: check the
permissions of the token.

### The run did not finish in time

When `waitMinutes` are over, the plugin stops waiting and the run goes on. With
`failBuild = true` the commit status stays `pending` with a link to the run, and the plugin
fails in the deploy log. Without it, the plugin logs the link and continues. Look at the run,
then retry the deploy to update the status.

If this happens often, raise `waitMinutes` or test fewer routes. Netlify stops a build after
15 minutes unless your plan allows more, and the wait counts towards your build minutes.

## Migrating from `@frontguard/netlify-plugin@0.1.x`

`0.2.0` changes how the plugin classifies failures. Before, it inspected a
nonexistent `run.results.changed` field; every build looked clean. After,
it inspects `run.results[].status` per the actual cloud API response shape
(see [`packages/cloud-api/src/types.ts`](https://github.com/ravidsrk/frontguard/blob/main/packages/cloud-api/src/types.ts)).
If you had `failBuild = true` set and assumed it was working, expect real
regressions to be reported after upgrading. Audit recent
deploys against your self-hosted Frontguard dashboard first.

## License

MIT © Frontguard. See [LICENSE](LICENSE).
