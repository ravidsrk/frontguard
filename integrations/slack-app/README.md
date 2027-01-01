# Frontguard Slack app

A native Slack app for [Frontguard](https://frontguard.dev) — visual regression
checks invoked from Slack, with results posted back into the channel where you
asked.

## What it does

- `/frontguard status <url>` — submits a visual-regression run to the Frontguard
  Cloud API against `<url>` and acks immediately with a link to the run. With the
  optional `RUN_POLL_QUEUE` queue the result is posted back to the same channel via
  the slash command's `response_url`, for up to 24 minutes. Without the queue the
  worker can only wait 20 seconds, which most runs exceed, so the reply is a link.
- A site is compared with the baselines you approved for the same origin, such as
  `https://example.com`, with the same API key. The first run of a site has nothing to compare
  with: open its link and save the screenshots as baselines.
- When the Cloud API does not answer in time, the app asks again in the background with the same
  `Idempotency-Key`, so one command never starts two runs.
- One Frontguard API key per workspace. The app never lends one workspace's key to
  another, see [API keys](#api-keys).
- **SSRF guard (defense-in-depth).** Before any Cloud API call, the worker
  validates `<url>` with the shared `@frontguard/cloud-api/render-target`
  helpers: private / loopback / link-local host literals (including cloud
  metadata `169.254.169.254`) are rejected in the slash-command parser, and
  hostnames are DNS-resolved and re-checked before `POST /v1/run`. The Cloud
  API applies the same guard again at the render entrypoint.
- `/frontguard help` — shows usage.
- OAuth v2 install per workspace — bot tokens are stored in Workers KV keyed by
  Slack `team_id` so a single deployment serves every workspace that installed
  the app (multi-team aware).

## Architecture

The slack-app is a [Hono](https://hono.dev) handler deployed to Cloudflare
Workers. State lives in a single KV namespace (`SLACK_TEAMS`) and all secrets
are set via `wrangler secret put`.

```
Slack →  POST /slack/commands     ← signed (HMAC-SHA256 over body+timestamp)
Slack →  POST /slack/events       ← signed
Slack →  GET  /slack/oauth/callback
                  ↓
        Cloudflare Worker (this package)
                  ↓ submits run
        Frontguard Cloud API (your FRONTGUARD_API_URL)
                  ↓ ask every 15 s (queue), or for 20 s (no queue)
        Slack response_url (delayed in-channel reply)
```

## Environment

| Name | Source | Purpose |
|------|--------|---------|
| `SLACK_SIGNING_SECRET` | `wrangler secret` | Verifies the HMAC on `POST /slack/*` requests. |
| `SLACK_CLIENT_ID` | `wrangler secret` | OAuth v2 client id. |
| `SLACK_CLIENT_SECRET` | `wrangler secret` | OAuth v2 client secret. |
| `SLACK_REDIRECT_URI` | `wrangler secret` | Exact OAuth redirect URL — must match the manifest. |
| `SLACK_SCOPES` | `wrangler.toml` `vars` | Bot scopes (default `app_mentions:read,chat:write,commands`). |
| `FRONTGUARD_API_URL` | `wrangler secret` | **Required.** Cloud API base URL for your self-hosted deployment. |
| `FRONTGUARD_API_KEY` | `wrangler secret` | API key for a deployment that serves one workspace. |
| `FRONTGUARD_SINGLE_TENANT_SLACK_TEAM_ID` | `wrangler secret` | The Slack team id (`T…`) that may use `FRONTGUARD_API_KEY`. |
| `FRONTGUARD_TEAM_ID` | `wrangler secret` | Optional. Frontguard team those runs are billed to. |
| `FRONTGUARD_WORKSPACE_KEYS` | `wrangler secret` | Keys for several workspaces, as JSON. |
| `SLACK_BOT_TOKEN` | `wrangler secret` | Optional. Bot token for a deployment that serves one workspace without the OAuth install. |
| `FRONTGUARD_CALLBACK_SECRET` | `wrangler secret` | Optional. Bearer secret for `POST /slack/runs/:runId/complete`. Without it that route answers 500. |
| `RUN_POLL_QUEUE` | `wrangler.toml` queue | Optional. Posts results whenever they are ready. |
| `SLACK_TEAMS` | `wrangler.toml` `kv_namespaces` binding | KV namespace storing per-team installs. |

`SLACK_TEAMS` keys are `team:<team_id>`; values are JSON of the form:

```json
{
  "teamId": "T01234567",
  "teamName": "Acme Corp",
  "accessToken": "xoxb-…",
  "botUserId": "U09876543",
  "scope": "app_mentions:read,chat:write,commands",
  "installedAt": "2026-06-15T12:00:00.000Z"
}
```

### API keys

A command runs only when its workspace has an API key. The worker looks for it in:

1. KV: `team:<Slack team id>:credentials` with `{"apiKey": "…", "teamId": "…"}`
2. `FRONTGUARD_WORKSPACE_KEYS`: `{"T0123": "fg_…", "T0456": {"apiKey": "fg_…", "teamId": "…"}}`
3. `FRONTGUARD_API_KEY`, only for the workspace in `FRONTGUARD_SINGLE_TENANT_SLACK_TEAM_ID`

`teamId` is the Frontguard team that is billed. It is needed when the owner of
the key belongs to several paid teams, or uses the paid team of somebody else.

## Deploy (Cloudflare Workers)

1. **Install the toolchain**

   ```bash
   npm install
   npm install --global wrangler
   wrangler login
   ```

2. **Create the KV namespace** that holds per-team installs:

   ```bash
   wrangler kv namespace create SLACK_TEAMS
   ```

   Paste the returned `id` into `wrangler.toml` (replace
   `REPLACE_WITH_KV_NAMESPACE_ID`).

3. **Set secrets** (do not put these in `wrangler.toml`):

   ```bash
   wrangler secret put SLACK_SIGNING_SECRET
   wrangler secret put SLACK_CLIENT_ID
   wrangler secret put SLACK_CLIENT_SECRET
   wrangler secret put SLACK_REDIRECT_URI
   wrangler secret put FRONTGUARD_API_URL
   wrangler secret put FRONTGUARD_API_KEY
   wrangler secret put FRONTGUARD_SINGLE_TENANT_SLACK_TEAM_ID
   ```

   For results that take longer than 20 seconds, also create the queue
   (`wrangler queues create frontguard-slack-runs`) and uncomment its blocks in
   `wrangler.toml`.

4. **Pick a host**. Either:
   - Use the default `*.workers.dev` subdomain (good for dev), or
   - Configure a custom Workers route, `slack.frontguard.dev/*`. Without the star it
     matches only the bare address.

   Whichever you pick, update the three URLs in `manifest.yml` to match —
   they must be identical to what Slack sees.

5. **Deploy**:

   ```bash
   wrangler deploy
   ```

6. **Smoke-test**:

   ```bash
   curl https://<your-host>/health
   # → {"status":"ok","integration":"slack-app"}
   ```

## Register the Slack app

1. Go to <https://api.slack.com/apps> → **Create New App** → **From an app manifest**.
2. Choose your workspace, paste `manifest.yml`, and confirm.
3. On the **Basic Information** page, copy:
   - **Signing Secret** → `wrangler secret put SLACK_SIGNING_SECRET`
   - **Client ID** → `wrangler secret put SLACK_CLIENT_ID`
   - **Client Secret** → `wrangler secret put SLACK_CLIENT_SECRET`
4. On the **OAuth & Permissions** page, confirm:
   - Redirect URL matches `SLACK_REDIRECT_URI` exactly.
   - Bot scopes include `app_mentions:read`, `chat:write` and `commands`.
     Workspaces that installed the app before a scope was added have to reinstall it.
5. On the **Event Subscriptions** page, confirm:
   - Request URL is `https://<your-host>/slack/events`.
   - Slack should auto-verify via the `url_verification` challenge.
6. Open `https://<your-host>/slack/oauth/callback` in a browser and approve. Slack returns to
   the same address with a code; the worker exchanges it, stores the install in KV, and says
   that Frontguard is in your workspace. An install that starts at another address, such as Slack's
   shareable URL, has no `state` cookie. The worker refuses it and offers an "Add to Slack" button.

## Submit to the Slack App Directory

When you are ready to make the app installable by any workspace:

1. <https://api.slack.com/apps/<APP_ID>/distribute>
2. Toggle **Public Distribution** on.
3. Fill out:
   - Direct install URL — your hosted "Add to Slack" landing page (the
     marketing site can point at `<your-host>/slack/oauth/callback` to start
     the flow, since that endpoint auto-redirects to Slack's authorize URL
     when no `code` is present).
   - Short / long description, support email, privacy policy, terms.
4. Submit for review. Slack typically reviews within 5–10 business days.

## Local development

```bash
npm install
npm run typecheck
npm run test
```

The unit tests use vitest + a stubbed `KVNamespace` / `fetch` — no live Slack
or Cloud API calls.

## Layout

```
src/
  handler.ts    — Hono routes, signature checks, OAuth callback, slash dispatch.
  verify.ts     — Slack HMAC signature verification (Web Crypto).
  events.ts     — Pure parsing + decisioning for events + slash commands.
  oauth.ts      — `oauth.v2.access` exchange.
  storage.ts    — KV-backed `team_id → install` store.
  runs.ts       — Cloud-API run submission + delayed `response_url` delivery.
  queue.ts      — Queue consumer that waits for runs.
  credentials.ts — Which API key a workspace uses.
  slack-api.ts  — `chat.postMessage` + Block Kit result blocks.
  worker.ts     — Worker entry point. Exports nothing but the handler, or the runtime refuses it.
  index.ts      — The handler (`fetch` and `queue`), and what other code may import.
test/           — vitest unit tests for every module.
manifest.yml    — Slack app manifest (paste into api.slack.com).
wrangler.toml   — Cloudflare Workers deploy config.
```

## Troubleshooting

- **401 Invalid signature** — the signing secret in `wrangler secret put` does
  not match the one on the Slack app page, or the request body is being
  re-encoded by a proxy. Verify with `wrangler tail`.
- **OAuth not configured (500)** — `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`,
  or `SLACK_REDIRECT_URI` is missing or empty.
- **"The installation was not saved" after installing (`persisted: false` in the JSON answer)** — `SLACK_TEAMS` KV binding is not
  set in `wrangler.toml`, so the install was not durably stored. Add the
  binding and re-deploy.
- **Slash command returns "Slack app is missing …"** — finish setup by adding the
  cloud API URL, or an API key for this workspace.
- **Only a link instead of a result** — bind `RUN_POLL_QUEUE`. Without the queue the
  worker stops waiting after 20 seconds.
- **No follow-up message at all** — check the worker logs (`wrangler tail`) for
  `result was not delivered`. The `response_url` is valid for ~30 minutes after the
  slash command fires.
