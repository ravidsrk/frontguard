# Baseline storage

`frontguard-baselines` is a git orphan branch in the project repository. The current accepted PNG for each shot is `baselines/<route>/<viewport>/<browser>.png`, or `baselines/<route>/<viewport>/<mode>/<browser>.png` when named capture modes (`modes` in `frontguard.config.ts`) are configured. `manifest.json` records the SHA-256 of those bytes, the viewport, the browser, optional mode, and in `savedFrom` the commit and branch the baseline was first saved from. In `<route>`, letters outside ASCII are written as their codes (`/über` is `_C3_BCber`) and other signs become `_`. When two pages give one path, the SHA-256 in the manifest says whose picture it is, and the other page counts as new. An optional `sourceCommitSha` names the default-branch commit that a whole set represents; the CLI reads it and does not write it yet. Top-level `--color-scheme`, actions, and labels (without named modes) are not part of the path.

With `project: "shop"` in the config, everything is under `projects/shop/` instead, so that several apps in one repository do not overwrite each other. Without it, saving over the baselines of a config in another folder stops with exit code 2.

This store is not:

- Playwright's `__visual_baselines__/` directory in a test project.
- `imageUpload` thumbnails attached to a pull-request comment.
- Cloud monitor-run pruning (`pruneForUser` / `pruneMonitorRuns`), which deletes monitor-run rows for an account. That store is not this branch.

## Take back the last save

`frontguard update-baselines --undo --confirm-baselines` puts the baselines back to how they were before the last save. It
adds a commit and removes none, so nothing is lost. Only the last save of the same `project` is taken back. Run it again to go one save further back.

## Prune

`frontguard prune-baselines` prints a plan and writes nothing unless `--apply` is passed. It leaves the baselines of `frontguard monitor`, of other projects and of configs in other folders alone.

Two configs in one folder share the baselines unless they have a `project`, so give a second one, such as one for stories, a `project` of its own. Without it, prune removes only what its own config compares, and names what another one needs. Baselines of stories that no config here compares need `--confirm-gone`.

When two configs look for pages by themselves, `prune-baselines` keeps a page that is gone in one of them, and prints the command that removes it. Run that command if the page is gone in both. What the other config lists under `routes`, and stories that only the other config compares, always stay. Configs with different logins do not count as seeing the same pages, so a page that is gone for one of them stays.

Frontguard uses the remote `origin` for baselines. Without one it uses your only remote. With several, it uses the one that your baselines branch follows, or that has the newest baselines of this project, or that `main` or your branch follows, in this order. If another remote has baselines, such as `upstream` in a fork, commands say so and go on. If those baselines belong to this project, get them before you save your first ones: `git fetch upstream`, then `git branch frontguard-baselines upstream/frontguard-baselines`.

- Stale shots are tip entries whose route, viewport, and browser are not in the configured routes, effective viewports, and browsers. Two entries for one path union their viewport widths. The command does not consult the git diff.
- Without `routes` in the config the command asks your app, so start it first or pass `--url`. It removes only pages that answer 404 or 410, or that `discover.exclude` names, and stories that `stories` or `exclude` of the story runner leave out. If you narrow these settings only for a while, do not prune with `--apply` in that time. A page that fails to load keeps its baseline. When more than half of the pages (at least 3) are gone, or only `/` is left, `--apply` exits 2 and removes nothing until you add `--confirm-gone`.
- Baselines saved on a branch that is not merged stay. If it is not known whether the branch was merged, they stay too, unless you add `--confirm-gone`. That is so when commits here change the same files, or when this clone lacks part of the history.
- Save from a clean working tree. With uncommitted files, Frontguard cannot tell later which branch a page belongs to, and a missing page is then an error on other branches. Reports and histories that Frontguard writes do not count, unless git tracks them.
- A page with a secret in its address cannot be opened by its name, so its baseline stays unless you add `--confirm-gone`.
- `--routes`, `--shard`, and `FRONTGUARD_SHARD` exit 2 and write nothing. A filtered or sharded run does not see every baseline, so absence is not deletion.
- The command refuses when `frontguard-baselines` is checked out in any worktree, when that branch moved after the plan was read, when the branch exists only on the remote, when the remote has newer baselines than your branch (it then prints the command that gets them), and when both sides have baselines that the other one misses. A missing branch is nothing to prune.
- A stale route whose sanitized path is the same file as a route that stays is removed from the manifest only. The PNG stays.
- A story (Storybook, Ladle, or Histoire) is removed when the index was read and does not have it. Listed `routes` together with a plugin that adds pages, or a viewport list that cannot be resolved, skips the removal of stale shots.
- History commits whose `sourceCommitSha` is an ancestor of the merge base stay reachable. Unknown ancestry stays reachable, including a shallow clone that can see the source object but not the path to the merge base. The tip stays reachable. Other commits can become unreachable. The command does not run `git gc`.
- `approvals.json` records, when present, are `{ baselineSha256, candidateSha256 }` objects. A rewrite that would make either hash unreachable fails the dry run and writes nothing. A commit that still holds those bytes is kept. One kept copy of a repeated approval record is enough.
- Shots that remain on the tip keep their PNG bytes. The command does not change the pixelmatch gate.
