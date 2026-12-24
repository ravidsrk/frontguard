# Roadmap

*Last updated: 2026-12-24.* What to build next and what it would cost. What is in the code today is in the
[changelog](../CHANGELOG.md) and in [ARCHITECTURE.md](ARCHITECTURE.md). The research behind these choices, with the
finished items #283 to #321, is in the [roadmap of 2026-12-19](archive/roadmap-2026-12-19.md).

The main job: **tell a team what a change did to the look of its pages, and let a person say whether that was meant.**
Something belongs here when it makes that quicker or more trustworthy.

Effort: S is up to two days, M up to two weeks, L more than that.

## Next

| Idea | Value | Effort | What it takes |
| --- | --- | --- | --- |
| Publish 0.3.0 | High: npm still has 0.2.2, without `review`, the new report and most fixes | S | Tag it. Release needs npm credentials or trusted publishing |
| Approvals per pull request | High: today an approval counts for every branch as soon as it is pushed | L | See [decision 306](decisions/306-pr-scoped-approvals.md). `storage/baseline-selection.ts` chooses by merge base, but no run uses it: every saved baseline first needs its branch and commit, a step that promotes it on merge, and a record of who approved |
| Measure the AI with live models | High: nobody has published numbers for this, and the default models are chosen without them | S | A provider key, then `npm run eval:ai --workspace=packages/cli`. See [AGENT_PLATFORM.md](../AGENT_PLATFORM.md) |
| A smoke test of the packaged Action from another project | High: it is the reason the Action is still called pre-release | S | A public test repository |
| Show the same change on many pages as one | High: a new header is one decision, not forty | M | Compare the changed areas by element and pixels. The report can already give the same answer to the other widths of a page |

## Later

| Idea | Value | Effort | What it takes |
| --- | --- | --- | --- |
| Smart filter for one package of a monorepo | Medium: today such a project always checks every page. That is safe, only slower | M | Read the workspace's package graph |
| A tested Linux container for the same pixels everywhere | Medium: baselines from a Mac do not match CI | M | Publish the image, then measure two machines. Until then baselines come from CI |
| Import baselines of Playwright's `toHaveScreenshot` | Medium: makes trying Frontguard cheaper | S | Copy the files under our names, with a fingerprint |
| JUnit output | Low: some CI systems list results from it | S | One more reporter |
| Pseudo-language and right-to-left capture modes | Low | S | Two more settings for a mode |
| Deploy the Cloud API | Unknown until somebody asks | L | The setup steps in `packages/cloud-api/README.md`, somebody on call, and the three gates in [#293](https://github.com/ravidsrk/frontguard/issues/293) proved on the deployed service |

## Not deployed

The code of the Cloud API (`packages/cloud-api`), its dashboard and billing, and the GitHub, Slack, Vercel and Netlify
integrations is here and tested, but nothing runs it. `api.frontguard.dev` does not exist. No page may offer a hosted plan
as something to buy.

## Not planned

- **A model that decides whether a run passes.** Pixels decide. Models explain. The published numbers for models as a gate
  are poor, and an instruction hidden in a page could sway one.
- **An agent that approves its own change.** The CLI, the Action and the MCP server all ask for a person.
- **Saving a missing baseline in CI without anybody looking**, or skipping the check in a merge queue.
- **Another comparison method to choose from.** One gate that is understood beats three that are not.
- **Screenshots of native mobile apps, browser extensions or video.** Other tools, other people.
- **Git LFS and a cache for browsers.** Baselines are pruned instead, and restoring a browser takes about as long as
  downloading it.
