# Data Retention and Privacy

This document records the storage, retention, and deletion behavior currently implemented by the local CLI and pre-release cloud code.

_Last updated: 2026-12-25._

## Local CLI

The CLI keeps these artifacts locally unless you separately send them elsewhere:

| Category | Stored where |
|---|---|
| Accepted baseline screenshots | `frontguard-baselines` Git orphan branch |
| Current screenshots, diffs, and HTML report | `frontguard-report/` by default |
| Monitoring history and temporary CLI state | `.frontguard/` |
| Requests to and answers of the AI, only with `FRONTGUARD_DEBUG_AI=1` | `.frontguard-debug/` |
| Route URLs and configuration | Your config and generated reports |

AI analysis sends the configured inputs to OpenAI, Anthropic, Gemini, or a
configured OpenAI-compatible `baseUrl` using your API key. Anonymous usage
telemetry is disabled by default. It is sent only after explicit opt-in, and only
to a collector you name; see [telemetry.md](./telemetry.md). The local CLI does not automatically upload
screenshots to Frontguard Cloud.

### Delete local data

There is no `frontguard reset` command. Delete `frontguard-report/`,
`.frontguard/` and `.frontguard-debug/` to remove local reports, monitoring history and AI logs. Accepted
screenshots live on the orphan branch; remove it locally with
`git branch -D frontguard-baselines` and, if it was pushed, remotely with
`git push origin --delete frontguard-baselines`.

## Pre-release cloud

Frontguard Cloud is not generally available and does not currently provide a
production retention or data-residency commitment. A deployed cloud runner
automatically stores run metadata and captured screenshots/diffs in its
configured database and object store. Team records can include raw member email
addresses or GitHub logins, and activity records can include raw targets and
metadata. The implementation does not perform the ingest-time PII redaction
previously described here.

### Implemented retention and deletion

- Plan-based pruning currently applies to monitor-run history only. The checks a person accepted and the last one that passed are kept, because the monitor compares with them. With `FRONTGUARD_MONITOR_FIXED_BASELINE=1`, the oldest one with a usable screenshot of each page is kept instead of the last one that passed.
- Deleting a monitor deletes its runs and images, except runs that are the baselines of a project.
- General run history, screenshots, and team activity do not have automated
  time-based retention enforcement.
- `DELETE /v1/account` erases the account's own runs, baselines, reports, monitors
  and keys. Finished runs, monitors and ignored regions of a project whose team
  stays go to the other owner who joined first, and their images stay. The
  person's uploads, approvals, answers, activity, unfinished runs and email
  address in alerts are deleted. If that address was the only channel of a
  monitor, the address of the new owner takes its place when it is known. The team
  activity records the hand-over with the monitor's name. A monitor handed to a team on the free plan is
  turned off, and its alert channels hear why. The only owner of a team with other members has to name another owner
  first.
- Earlier email addresses and GitHub logins of an account are kept until the account is deleted, so that the
  deletion finds them everywhere. A GitHub check that still waits for its result is kept for at most 24 hours
  after that, without anything about the person.
- The addresses of pages that were checked are kept until their project, monitor
  or account is deleted.
- After the answer to `DELETE /v1/teams/:id` or the deletion of a project, nobody can open
  it or its runs. The scheduler deletes the images and then the records in the
  background: 300 runs every 15 minutes, so 5,000 runs take about 4 hours. There is no 30-day
  recovery window.
- Images are deleted before records. In the background, one that cannot be deleted
  is tried again in the next round. `DELETE /v1/runs/:id` and `DELETE /v1/account`
  answer 503 then, and the records stay. Send the request again.
- Dashboard export, delayed deletion, recovery, and region-pinning guarantees
  are not implemented.

Storage location and subprocessors depend on how an operator deploys the cloud
components. Do not use the pre-release cloud for regulated or production data
until the deployment has its own reviewed retention, deletion, residency,
backup, and incident-response controls.
