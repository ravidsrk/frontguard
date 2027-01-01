# Frontguard Cloud API

Pre-release Cloudflare Workers source. It is **not deployed**. `api.frontguard.dev`
does not resolve, and billing is not a live money path. Stripe code under
`src/billing/` is source only.

This change does not deploy the worker, does not point DNS at `api.frontguard.dev`,
and does not turn billing on.

## Deployment gates

`cloud-api` stays undeployed until all three are true:

1. A user-data erasure path exists (`DELETE /v1/account`), including baselines and reports that account owns. What belongs to a project of a team that stays goes over to another owner of the team.
2. A backup has been restored and compared to its source. The check in this repo is the local fixture drill `test/backup-restore-drill.test.ts`. Production `wrangler d1 time-travel restore` and `wrangler d1 export` were not run.
3. A run never reports `completed` without a baseline comparison.

## Layout

- `src/index.ts` — Hono app + Workers `fetch`/`scheduled` exports. This is
  the single source of truth for the worker bundle. It is not deployed.
- `src/db/` — D1 + in-memory store implementations behind one `Store`
  interface (dev/tests use memory; prod uses D1).
- `src/billing/` — Stripe Checkout source and webhook signature verification
  (SDK-free, Workers-compatible). Not a live billing deployment.
- `src/run-pipeline.ts`, `src/queue.ts` — what happens after `POST /v1/run`. With the
  optional `RUN_QUEUE` binding a queue consumer does the work, also for monitors.
  Without it the work happens in `waitUntil`, which Cloudflare ends 30 seconds after
  the response, too soon for a real sandbox run. The cron trigger fails and refunds
  runs that did not finish. `wrangler.toml` has the queue blocks, commented out.
- `src/db/migrations/` — numbered, additive migrations, recorded in `schema_migrations`.
- `src/routes/` — Hono sub-routers (`auth`, `keys`, `screenshots`, `monitors`,
  `dashboard`, `teams`, `billing`, `cas`).
- `src/storage/screenshots.ts` — R2 + metadata persistence for screenshot
  PNGs produced by the sandbox.
- `src/processor.ts` — Run pipeline. Spins up a Daytona sandbox with
  Playwright when `env.DAYTONA_API_KEY` is set. A run is `completed` only
  after a baseline comparison. With no Daytona key the run is `failed`.
- `src/snapshot.ts`, `src/snapshot-cli.ts` — Node CLI for managing the
  pre-baked Daytona snapshot. The Worker does not import them.

## How runs, baselines and usage work

- **What a run is compared with.** The newest approved screenshot of each page, width and browser,
  among the runs of the same site. A run belongs to its `projectId`, else to its GitHub repository,
  else to the origin of its URL. With `github.repositoryId`, which the GitHub App sends, and the
  Vercel integration when Vercel names it, a repository keeps its baselines when it is renamed or moved.
  Without a registered project the baselines stay in one account.
  A `projectId` that is neither a registered project nor the repository in `github` is a 404.
- **Monitors** compare with the newest check somebody accepted, else the newest one that passed,
  never with a regression. A page somebody answered “No, it's a bug” for is left out, with what was
  compared with it, until the answer is yes. After a no, or after an approval is taken back, a later
  check in which the page still differs, however little, needs a yes too. That ends when a check finds
  no difference, or with a yes. Without any other picture of the page its checks fail with the reason, and
  alert once, until somebody saves one. The cleanup keeps what is compared with. Deleting a monitor deletes its runs and
  images. Only runs whose images are baselines of a project stay.
- **Slow changes.** A check that passes with a change below the threshold becomes what the next one is compared with, so
  many small changes in a row never alert. Set `FRONTGUARD_MONITOR_FIXED_BASELINE=1` to compare a page nobody accepted with its
  oldest screenshot instead, until somebody accepts a newer one. The cleanup then keeps that one. It applies to all
  monitors from the next check, which starts from the oldest screenshot they still have. A page that changes often needs a yes
  more often, and while it differs from its oldest screenshot each check stores new images. With `0` or without it, nothing changes.
- **Alerts.** Each channel (Slack, email, PagerDuty) hears of a problem once and of its end once. What they are
  to hear is saved in one batch with the result of the check (`monitor_alert_state.news`). The cron tick (`tellAllNews`) tries
  a channel again that did not answer, up to 8 times within a day, whatever the interval, without telling the others twice.
  One that refuses the message, for example a deleted webhook, is not tried again. The next check replaces what is still to
  be told, so nobody hears an old state. A channel that is added or put right during a problem hears of it within 15 minutes.
  While a monitor is snoozed nothing is sent, but PagerDuty incidents still close. The channels hear the rest once it ends. Pausing a
  monitor closes its PagerDuty incident at once, without a message. If the problem is still there after you resume, the incident
  opens again.
  With `PUBLIC_BASE_URL` set, each message about a problem links to the run, which everybody in the team of the project can open.
  Without a run it links to the monitor, which only its owner can open. The link is a line in Slack, a link in the email and an
  entry in `links` of the PagerDuty event.
- **When a known problem is told again.** When a page joins or leaves it, or when a page gets clearly worse. What a
  channel was told counts, so a page that moves between 9.9% and 10.1% is told once or twice, and then not again. Below half
  of what was told it is another problem, and so is a difference to a baseline that somebody accepted since, where the page was new or had failed. An approved pull
  request in which it differed below the threshold changes nothing.
- **When a monitor changes.** A new address, page list, viewport or project makes its next check due at the next cron tick.
  Until then it has no result, and a check under way does not count. A new address also starts without the pictures, the
  known pages and the open problems of the earlier one: they are over, and the same problem at the new address is told
  again. Pictures that somebody approved for its project still count. The history stays. An address that differs only in a
  secret, such as `token`, keeps its pictures. A new name, channel or threshold changes no result, and a shorter interval
  counts at once. `changeOfMonitor` in `src/db/monitors.ts` decides all of this.
- **What a monitor is called.** `src/monitor-state.ts` decides it for every page: the result of the last real check, "Not
  checked" while Frontguard does not check it, or "Not checked yet". `GET /v1/monitors` says why in `notChecked`.
- **When Frontguard stops a monitor.** Every channel hears why, also while the monitor is snoozed, and so do the history and
  the page of the monitor. An open PagerDuty incident is replaced by one that says so. `stopMonitor` in the store is the only
  way: it changes the monitor, its history and `monitor_alert_state` in one batch, and the cron tick sends the messages like
  those about a check. A Slack message whose answer is
  lost can arrive twice. Email and PagerDuty recognize the repeat. A monitor is turned off when its owner may no longer run
  tests in its project, is not in the team any more, or deleted their account while the team has no paid plan. It then stays
  off, and the incident open, until you resume or delete it. When the plan of its owner has no monitoring any more, the
  monitor stays on, is not checked, and goes on by itself when the plan is back. Pausing it closes the incident. After a
  resume, and once the plan is back, the monitor is due at the next cron tick, whatever its interval. That check ends the
  stop: the channels hear how the page looks, and the incident closes. A stop, a pause and a resume take the lease of a check
  that is queued or running. A check without its lease changes neither the channels nor the result of the monitor, and stays
  in the history. The history shows a stop as "Not checked", and stability does not count it. The first cron tick after the
  plan ended notes it, and the next one sends the messages. There is none for a monitor whose next check was due more than
  two days before that tick (last check, change or resume, plus interval), so one that has not been checked for a long time stays silent. When
  its project or team is deleted, a monitor goes on without the project.
- **When a page is new.** Once. The table `known_pages` keeps every page that a monitor compared, or that somebody
  answered about, for each project, site and monitor. When such a page has no baseline, because of a no, a deleted run,
  old history that went, or an erased account, it is an error until somebody saves a picture of it. It is never new again,
  and never becomes its own baseline. Only deleting the project, the monitor or the account forgets a page. `pagesNotNew` in
  `src/expected-pages.ts` is the one place that decides this.
- **What a page of a run is.** Its result says it: a change to answer yes or no to, a new page, or one that was not compared. The three
  pictures only say what there is to look at and to save, because each of them can fail to be stored. Without the picture that the run
  took, nobody can accept the page. `picturesOfRun` in `src/run-pictures.ts` is the one place that decides this.
- **What an approval saves.** Only the pictures it names. Accepting the differences of a run leaves out its other
  pages. A page whose baseline is gone, renamed or rejected is an error until somebody selects its new picture on the
  page of the run, alone or with the differences. A no takes back the picture of its own page only.
- **Who said what.** Every answer is an answer to one page (`src/page-answers.ts`). Accepting or rejecting a whole run answers each of
  its pages. The newest answer of each person counts, as long as they may review. One no is enough to reject a page. Without a no, one
  yes accepts it. An accepted page waits for a new yes when whoever accepted it may not review any more, and the page of the run says
  so. A picture that is already saved stays saved until somebody rejects it. The list of
  reviews of a run (`GET …/runs/:runId/reviews`) is a record for people. No rule reads it. Answers to single differences
  are saved together once every difference has one. A change whose new screenshot was not stored cannot be accepted, and the others do
  not wait for it. The accepted pictures become baselines and the rejected ones are left
  out, in any order. A yes takes back that person's own no, also while another reviewer still rejects the page: it is
  then not saved, and the answer says which pages are still rejected and by whom. The other pages of the same yes count. A run that has
  not finished takes no answer (409). `POST /v1/baselines/:runId/approve` approves the compared and new pages that no other reviewer rejected,
  lists the others in `notSaved`, also a page whose new screenshot was not stored, and saves those that were not compared too with `"saveNotCompared": true`. An approval changes no check
  that has ended: run it again on GitHub.
- **Ignored regions** apply to the project or site they were drawn on, and the whole team sees those
  of a project. Regions from before migration 011 apply to all sites of their owner.
- **API keys.** The first sign-in at `/auth/github` shows one. After that, `/dashboard/settings/keys` lists,
  creates and revokes them, also for a person who lost the only key. `/v1/keys` does the same with a key.
  An account has up to 10. Only a hash is stored, so a key can be read once, when it is created.
- **When something fails half way.** Quota that was reserved for a run or an upload is given back, also when Daytona
  cannot start a sandbox. A
  result that GitHub did not take is sent again for 24 hours. A run or account is only
  deleted once its images are, so a 503 there means: send it again. A project or team is out of reach at once, and the
  scheduler deletes its images and records within a few hours. A paid subscription is cancelled before that.
- **Sending a run twice.** `POST /v1/run` takes an `Idempotency-Key` header of up to 200 characters. The
  same key and URL give the first run again and count once. The same key with another URL or other
  routes is a 409.
- **Roles.** A member starts runs and creates projects. Only an admin or owner deletes a project, because its runs and
  baselines go with it, and the team activity says who did. A member can delete the runs they started, but the run behind
  approved baselines only as a reviewer. Only an owner deletes the team.
- **Usage.** `GET /v1/usage` shows the pool that the key's runs count against. `?teamId=` names a team.
  The owner of one paid team uses its pool without naming it. Every other member uses their own Free
  quota until a run names the team with `?teamId=` or the `projectId` of one of its projects. A 402
  says so, and lists the teams under `teams`. Uploads to `/v1/cas` count like runs. A monitor without a
  project counts on the best paid team its owner owns, else on the owner, and never on somebody else's team.

## Local dev

```sh
npm run dev               # wrangler dev — Workers runtime
```

For the dashboard, and with it the first API key, it needs a file `.dev.vars` in this folder:

```sh
ENVIRONMENT=production
API_BASE_URL=http://localhost:8787
PUBLIC_BASE_URL=http://localhost:8787
# Any long random text, for example from `openssl rand -hex 32`
DASHBOARD_SESSION_SECRET=
# Of a GitHub OAuth app of your own, with the callback http://localhost:8787/auth/github/callback
GITHUB_CLIENT_ID=
GITHUB_CLIENT_SECRET=
```

Then run `npm run db:migrate:local`, sign in at `http://localhost:8787/auth/github` and make a key at
`http://localhost:8787/dashboard`. `production` makes the API check that key. With any other value it takes every key and
gives each an account of its own, so its runs are not in your dashboard. A run also needs `DAYTONA_API_KEY`; without it, runs fail and everything else works.

Each account starts on the Free plan, which has no monitors. Unless you set up Stripe, nobody can buy a plan on your own server, so
give your account the Business plan. That plan belongs to a team, so first create one team, with the key you made:

```sh
curl http://localhost:8787/v1/teams -H 'Authorization: Bearer fg_your-key' -H 'Content-Type: application/json' -d '{"name": "My team"}'
```

Then save this as `plan.sql`, with your GitHub name in both places:

```sql
UPDATE users SET plan = 'business' WHERE github_login = 'your-github-name';
UPDATE teams SET plan = 'business' WHERE id IN
  (SELECT team_id FROM team_members JOIN users ON users.id = user_id WHERE role = 'owner' AND github_login = 'your-github-name');
```

```sh
npx wrangler d1 execute frontguard --local --file plan.sql
```

For the deployed database, write `--remote` in place of `--local`. In the self-host container the database is in another folder:

```sh
docker compose cp plan.sql cloud-api:/tmp/plan.sql
docker compose exec cloud-api wrangler d1 execute frontguard --local --persist-to /data/wrangler --file /tmp/plan.sql
```

`npm run db:migrate:local` applies pending migrations to the local database,
`npm run db:migrate` to the deployed one. Add `-- --rollback` to undo the newest one.
The self-host container applies them on every start, and triggers the scheduled work
every 15 minutes, because `wrangler dev` does not run cron triggers. A setting may contain any
character except a single quote, a line break, or a backslash at the end. With one of those the container says
so and stops.

`process.env` is not available on Workers; every secret/binding is read
from `env` via Hono's `c.env`. The typecheck does not catch a Node global by accident,
because the package uses the types of Node and describes D1 and R2 itself. Try new code with
`npm run dev`, which runs it in the Workers runtime.

## Tests

```sh
npm test --workspace=packages/cloud-api
npm run typecheck --workspace=packages/cloud-api
npm run lint --workspace=packages/cloud-api
```

## Settings that need an account

All of these are optional, and what they switch on stays off without them:

- `RUN_QUEUE`: `wrangler queues create frontguard-runs`, then uncomment the blocks in `wrangler.toml`.
- Stripe: create the webhook endpoint with API version `2026-12-16.endive` (the one in
  `src/billing/stripe.ts`), and save a billing portal configuration in the Stripe dashboard.
  Teams that already subscribed are sent to the portal. Send these events to
  `<PUBLIC_BASE_URL>/v1/billing/webhook`: `checkout.session.completed`,
  `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`,
  `customer.subscription.created`, `customer.subscription.updated`,
  `customer.subscription.deleted` and `invoice.payment_failed`.
  Each of them makes the Worker read the subscription at Stripe, because events come in any order. A restricted
  `STRIPE_SECRET_KEY` therefore needs the permission to read subscriptions, next to writing subscriptions,
  checkout sessions and portal sessions. Without it the log says so, and the events count in the order of their times.
  Let it read invoices too: only they say that Stripe has given up on a subscription that stays `past_due`. Without that, a
  team with two subscriptions can get the plan of such a one when the other one ends.
  Without the permission to read subscriptions, a team that has paid cannot be deleted either, because the Worker first cancels every subscription it finds for it.
  A team that was paid for with another key, for example in test mode, can only be deleted with that key: set it, delete
  the team, then change the key back. If the subscription is gone there too, because the test data was deleted at Stripe,
  no key can cancel it. Look for its id (`sub_…`) in the Stripe dashboard first, in every mode and account that you ever used
  here: one that is still there goes on charging once this link is gone. Only when you find it nowhere, clear the link and
  then delete the team:

  ```bash
  npx wrangler d1 execute frontguard --remote --command "UPDATE teams SET stripe_subscription_id = NULL, stripe_customer_id = NULL, version = version + 1 WHERE stripe_subscription_id = 'sub_…'"
  ```

  The log names the id. For a team that is deleted already, the scheduled round then stops asking for it.
  After a payment people come back to `<PUBLIC_BASE_URL>/dashboard`, which says whether the
  checkout was completed or cancelled. To use pages of your own, set `BILLING_SUCCESS_URL` and
  `BILLING_CANCEL_URL`. The billing portal always leads back to the dashboard.
  If you copy the database for another installation, run `DELETE FROM installation;` in the copy.
  Otherwise it takes the Stripe subscriptions of the first one for its own, and can cancel them.
- Daytona: `tsx src/snapshot-cli.ts create` builds the sandbox snapshot. Its name contains the CLI
  version, so build a new one after each CLI release. `npm run deploy` first checks that the
  CLI version is on npm.

## Deploy

Use a Workers Paid plan. The free plan gives a scheduled round 10 ms of CPU time and 50 requests to other services, and one
real check needs more. Each round stays below 1,000 D1 queries (`test/tick-queries.test.ts`): the free plan allows that many,
and Workers Paid 10,000 unless you change `limits`.

Do not run `npm run deploy` or `wrangler deploy` for this package. `wrangler.toml`
still lists a route pattern for `api.frontguard.dev`, but that hostname is not
live and the D1 database id is a placeholder. Deploy stays blocked until the
three gates above are met in production. Meeting them in this tree does not
deploy anything.
