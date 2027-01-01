# @frontguard/vercel-integration

The Vercel-side surface of [Frontguard](https://frontguard.dev) — a small
Cloudflare Worker that receives Vercel deployment webhooks, validates them, and
forwards preview URLs to the Frontguard Cloud API to run visual regression
checks. Custom-domain previews (e.g. `https://preview.acme.com`) are
accepted out of the box once a user installs the integration on their team.

The user-facing docs live at
[frontguard.dev/docs/integrations/vercel](https://frontguard.dev/docs/integrations/vercel).
This README is the contributor / deployer reference.

## What's in here

```
src/
  handler.ts   Hono app: /api/install, /api/webhook, /health
  install.ts   OAuth flow (install URL, token exchange, where to go next)
  webhook.ts   HMAC verify, decision logic, SSRF guard, cloud-api fetch
  credentials.ts  which Frontguard API key an installation uses
test/
  install.test.ts   covers install.ts and the /api/install HTTP shell
  webhook.test.ts   covers webhook.ts and the /api/webhook HTTP shell
manifest.yml    Vercel Marketplace listing source-of-truth
wrangler.toml   Cloudflare Worker deployment config
```

## Endpoints

| Method | Path           | Purpose                                                |
| ------ | -------------- | ------------------------------------------------------ |
| `GET`  | `/health`      | Liveness probe — returns `{status: "ok"}`              |
| `GET`  | `/api/install` | Starts an install (no `code`), and takes over when Vercel returns (`?code=`) |
| `POST` | `/api/install` | Finishes an install that a person confirmed |
| `POST` | `/api/webhook` | Vercel deployment events (HMAC-signed)                 |

## Install / OAuth flow

An install starts in one of two places
([Vercel's description](https://vercel.com/docs/integrations/create-integration/submit-integration)):

- **Here.** `GET /api/install` without a `code` sets an `HttpOnly; Secure; SameSite=Lax` cookie with
  a random `state` and leads to `https://vercel.com/integrations/<VERCEL_INTEGRATION_SLUG>/new?state=…`.
  Vercel returns with `?code=…&state=…&next=…`, and the `state` has to match the cookie.
- **On Vercel**, from the marketplace or a deploy button. Vercel then returns without a `state`, so
  nothing shows that this person started the install, and not somebody who sent them a link. The
  Worker asks "Connect Vercel to Frontguard?", and `POST /api/install` goes on when the token in the
  form matches the one in a cookie.

After that, both do the same:

1. Exchange the code at `POST https://api.vercel.com/v2/oauth/access_token`.
2. Store the installation in KV under the ids in Vercel's answer. `configurationId` and `teamId` in
   the address are ignored, because anybody can change them.
3. Tell the Cloud API (`${FRONTGUARD_API_URL}/v1/integrations/vercel/install`), if that is set. A
   refusal is logged.
4. Lead to `next`, or say that Frontguard is connected. When something is still missing, such as the
   API key of this installation, a person first gets a page that says so, with a link to `next`.

With `?error=…` nothing is exchanged and the answer is 400. Browsers get a page for every answer, other
clients get JSON.

The access token is never logged, stored or returned. The `next` URL
is validated by `safeNextRedirect` — control characters, backslashes, and
protocol-relative URLs are rejected, and only same-origin relative paths and
allowlisted `vercel.com` / `*.vercel.com` `https:` hosts pass; everything else
falls back to `/` to prevent open-redirect abuse.

## Webhook trust model

Why we can accept arbitrary custom-domain preview URLs:

- **HMAC-signed by Vercel.** Every webhook delivery carries an
  `x-vercel-signature` HMAC-SHA1 over the raw body, signed with our integration's
  client secret. The handler fails closed if `VERCEL_CLIENT_SECRET` is missing
  (HTTP 500) or the signature doesn't match (HTTP 401).
- **Install record = consent.** A valid signature proves the event came from
  Vercel for an integration whose secret we hold. The install flow writes a KV
  record per `configurationId` (and per team id). When a webhook arrives, the
  handler looks up `team:<id>`, then `integration:<configurationId>`, then
  `user:<id>` for a personal account, and last the record of the project.
- **SSRF guard, always on.** Even with consent, the handler rejects any host
  in a private / loopback / link-local range (`127.0.0.0/8`, `169.254.0.0/16`
  including the cloud metadata IP `169.254.169.254`, `10.0.0.0/8`, `172.16/12`,
  `192.168.0.0/16`, `localhost`, `::1`, `fe80::/10`, `fc00::/7`, …) and any
  non-`https:` scheme. `*.vercel.app` is always accepted (Vercel owns the suffix).
- **Idempotent.** When a delivery `id` is present and KV is bound, the handler
  records it for 48h and short-circuits duplicates. Runs are requested with the deployment id as
  `Idempotency-Key`, so a repeated delivery never starts a second run, also without KV.
- **Fresh.** An event may be 24 hours old when KV is bound, so that deliveries Vercel
  repeats still count, and 5 minutes old without KV.

This Worker sets no status on Vercel or GitHub, so a Cloud API that refuses a run or cannot be reached never
looks like a check that passed. The reason is in the log, and Vercel repeats the event when that can help.

Revoking an installation deletes the KV record, which immediately causes
subsequent custom-domain webhooks to be rejected with HTTP 400.

## Environment variables

| Var                     | Required          | Used for                                                          |
| ----------------------- | ----------------- | ----------------------------------------------------------------- |
| `VERCEL_CLIENT_ID`      | install flow      | Vercel OAuth client id                                            |
| `VERCEL_CLIENT_SECRET`  | always            | OAuth token exchange + webhook signature verification             |
| `VERCEL_REDIRECT_URI`   | install flow (required) | Public `https:` URL of `/api/install` (required; never derived from request Host) |
| `VERCEL_INTEGRATION_SLUG` | installs that start here | Name of your integration in its Vercel address, `vercel.com/integrations/<name>` |
| `FRONTGUARD_API_URL`    | running tests     | Base URL of the Frontguard Cloud API                              |
| `FRONTGUARD_API_KEY`    | one owner         | API key of a deployment that serves one Vercel team or user       |
| `FRONTGUARD_SINGLE_TENANT_VERCEL_ID` | one owner | The Vercel team, user or configuration id that may use that key |
| `FRONTGUARD_TEAM_ID`    | optional          | Frontguard team that runs with that key are billed to             |
| `FRONTGUARD_PROJECT_ID` | optional          | Frontguard project whose baselines runs with that key are compared with |
| `FRONTGUARD_INSTALLATION_KEYS` | several owners | API keys as JSON, see below                                  |
| `VERCEL_INTEGRATION_SECRET` | production Cloud API | Same value as on the Cloud API, which refuses installations without it |
| `FRONTGUARD_ROUTES`     | optional          | Comma-separated routes to test (default `/`)                      |

A KV binding called `KV` is optional but **strongly recommended** in production
— without it, install records are not persisted (custom-domain previews stay
locked to `*.vercel.app`) and duplicate-delivery dedup is disabled.

### API keys

A preview is tested only when its owner has an API key. One key is never lent to
another installation. The Worker looks for the configuration id, then for the Vercel
team id (or the user id of a personal account), in:

1. KV: `credentials:<id>` with `{"apiKey": "…", "teamId": "…"}`
2. `FRONTGUARD_INSTALLATION_KEYS`: `{"team_a": "fg_…", "team_b": {"apiKey": "fg_…", "teamId": "…"}}`
3. `FRONTGUARD_API_KEY`, only for the id in `FRONTGUARD_SINGLE_TENANT_VERCEL_ID`

`teamId` is the Frontguard team that is billed. It is needed when the owner of
the key belongs to several paid teams, or uses the paid team of somebody else.

### Baselines

A preview is compared with the approved baselines of its GitHub repository. A renamed repository keeps
them when Vercel sends its id (`githubRepoId` in the metadata of a deployment). Previews that
were not deployed from GitHub have a new address each time, so nothing connects them with
an earlier run. For those, or to use the baselines of a team project, name a Frontguard
project next to the key:

```json
{ "apiKey": "fg_…", "projects": { "prj_shop": "<Frontguard project id>" }, "projectId": "<for all other Vercel projects>" }
```

**Several Vercel projects built from one repository each need their own entry in `projects`.** Without it,
`/` of the docs is compared with `/` of the shop, and saving one makes the other fail.

With Deployment Protection, a preview leads visitors to a login at Vercel, and its pages count as not
compared. Turn the protection off for the previews that Frontguard checks, or add an exception for them.

`projects` goes by the Vercel project id. Both fields are optional, but when one of them cannot be read, no run
starts, because it would be compared with something else. With `FRONTGUARD_API_KEY`,
set `FRONTGUARD_PROJECT_ID`. The owner of the key has to be a member of the project's team.

## Local development

```sh
npm install              # at repo root — workspaces install deps
cd integrations/vercel
npm run typecheck
npm test
```

The tests stub `fetch`, time, KV, and `globalThis.crypto.subtle`, so no
external services or secrets are required.

## Deploying

The handler is a Cloudflare Worker. Hosting it as a Vercel function is not supported,
because it keeps installations, API keys and processed deliveries in Workers KV.

First replace the two `[[routes]]` in `wrangler.toml`. They name `frontguard.dev`, and
`wrangler deploy` refuses a zone that is not yours.

```sh
# From integrations/vercel/
wrangler kv namespace create frontguard-vercel   # then add the binding in wrangler.toml
wrangler secret put VERCEL_CLIENT_ID
wrangler secret put VERCEL_CLIENT_SECRET
wrangler secret put VERCEL_INTEGRATION_SECRET # the same value as on the Cloud API
wrangler secret put VERCEL_REDIRECT_URI          # https://<your-host>/api/install
wrangler secret put VERCEL_INTEGRATION_SLUG      # the name of your integration on Vercel
wrangler secret put FRONTGUARD_API_URL
wrangler secret put FRONTGUARD_API_KEY
wrangler secret put FRONTGUARD_SINGLE_TENANT_VERCEL_ID
wrangler deploy
```

## Marketplace listing

There is no marketplace listing. To try the integration, self-host this
handler. `manifest.yml` has the name, scopes, redirect URL, webhook URL and
permissions a listing would need.

## Scope explanation

This package is **scoped to `integrations/vercel/`**. It talks to the rest of
the system over HTTP only:

- The Cloud API for run submission (`POST /v1/run`)
- The Cloud API for install registration (`POST /v1/integrations/vercel/install`,
  best-effort — install still completes if the Cloud API is unreachable)

It only imports the pure SSRF helper from `@frontguard/cloud-api/render-target`, the page
for people from `@frontguard/cloud-api/message-page` and the texts for a refused run from
`@frontguard/cloud-api/refusal`, never runtime code from `apps/web/` or other sibling workspaces.
