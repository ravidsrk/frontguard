# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- `ignore` with a `rect`, and `maskRegions` of the Playwright plugin, also cover open dialogs and popovers. Before, those showed through, so look at saved pictures of such dialogs if the area was covered because it is private. They show as changed once.
- `frontguard monitor` checks and alerts as usual when it cannot save its history, for example because an address is very long. Pages whose addresses differ only in letters outside a–z have a history of their own.
- `create-frontguard-plugin` writes nothing when one of its files exists, and names all that do.
- After the `actions` of a route, Frontguard waits until the page has loaded what they started. Before, the screenshot could show the page as it was before the click, and miss a change. If the last step is `waitForSelector` or `wait`, that step says which data to wait for, and only pictures and frames are waited for after it. A page that answers 401 and is signed in to by its actions counts by the page they end on. Pictures of such pages can change once: look at them and save them.
- `actions` that lead to a page answering with an error fail the check. Before, the error page was saved as the baseline. If the error is what you want to see, set `status` on the route. If the error page is your baseline already, the run passes with a warning until you save a new one. Animations stop on the page they lead to, too.
- Report: on a low or strongly zoomed screen, the next shot opens at its name and not below its picture.
- Pictures in the pull request comment also work with the GitHub Action and `--docker`: the S3 package is found in your project.
- `--docker` without a running Docker ends with exit code 2, like every check that could not run. Before, it was 127.
- The Netlify plugin writes the result and a link into the deploy log. Before, a run with a regression only said that it was completed.
- `onlyChanged` checks every page in a clone that was cut off (`git clone --depth 1`) on a branch. Before, it could leave out pages that the commit changed, and pass.
- When `actions` lead to an error page, the error names the actions. Before, it advised to take the page out of `routes` and prune its baseline.
- A run whose plugin never finishes ends with exit code 2 and names the plugin and its hook. Before, it ended with 0 and without results. Every other error in a plugin names them too.
- `ignore`, and `mask` of the Playwright plugin, also hide children that set `visibility: visible`, such as the slides of a carousel. Such pages show as changed once.
- With `aria: true`, the accessibility tree leaves out what `ignore` hides. Such a text shows as changed once.
- Performance budgets for requests, weight, first byte and blocking time are measured with `freezeTime` too. Before, they always passed.
- The report: the key `z` shows pictures in their actual size, and a printed report shows every shot side by side.
- The Playwright plugin: a failure says how to keep an intended change, and Playwright's own report shows the three pictures as one comparison.
- Hosted service: an answer about a run of a project no longer changes what a monitor expects that has left the project or moved to another address.
- The GitHub Action sets `status` to `error` also when it refuses its inputs.
- Comparing many changed pages needs far less memory (200 pages took over 3 GB before), and Ctrl-C works meanwhile, also while the report is written. "Done in" counts the time for the report too.
- Built-in plugins, and the Playwright plugin, name an option that they do not have. Before, a mistyped one was ignored without a word.
- The Playwright plugin: an element with a CSS transition no longer fades back in after `mask` or `redactSensitive`, where the next picture could show it half transparent. Text that `redactSensitive` hides no longer fades out while the picture is taken. The same goes for a placeholder with a transition of its own, also in the CLI. If you used either on elements with a transition, look at the saved pictures for secrets.
- `FRONTGUARD_DEBUG=1` shows the line of a plugin that failed, and an error of a plugin that could not reach a server says why. A plugin that never finishes its `teardown` no longer hides the error that ended the run.
- The Playwright plugin says what to do about a missing baseline before the long path of it, and its pictures also show in Playwright's report when the name is very long.
- The run history of a monitor shows a hundred checks at a time, says how far back it goes and leads to older ones. Before it covered the last 30 without a word. A check older than a day shows its time.
- The search for pages also follows links inside web components (open shadow roots) and SVG pictures. Such pages were left out before without a word, so a run can find new ones. Look at them and save their baselines.
- `frontguard.config.cjs`, `.mts` and `.cts` are found without `-c`. A JSON config with a byte order mark loads, and an error in one names the file.
- `init` knows the ports of Eleventy, VuePress, VitePress and Hexo, and starts their server in CI.
- `init` keeps settings that are in `package.json`. Before, it wrote a config file with defaults, which counts instead of them. The GitHub App reads them there too, and knows the configs that end in `.cjs`, `.mts` and `.cts`.
- `init --storybook-url` writes a config for Storybook also when no `.storybook` folder is found. Before, the address was ignored.
- The accessibility check leaves out the addresses in `blockUrls`, as the screenshots do. Before, a chat widget that kept loading could stop it, and with `failOnViolation` no baseline was saved.
- In the report, the pictures stay in place while you step through the changes of a page, and Hebrew and Arabic addresses keep the order of their parts.
- Hosted service: undoing the newest database migration no longer lets the older version accept a change to a monitored page that nobody approved. The pictures are set aside, and come back with the next upgrade.
- `frontguard run | head` no longer ends with an error.
- `frontguard monitor` says when a webhook answers with a 301 or 302, because the alert may not have arrived. Before, it said nothing. It follows a 307 or 308 with the alert, as before.
- A mistake inside a route in the config names the setting. Before, it said only `routes.0: Invalid input`.
- Cloud: a run or a check gives back its quota when Daytona could not start a sandbox.
- API: `POST /v1/baselines/{runId}/approve` refuses fields it does not know.
- Cloud: only an admin or owner of a team can delete a project. A member could before, and all runs and baselines went with it. The team activity records the deletion.
- Cloud: a member who is not a reviewer can no longer delete a run whose screenshots are baselines.
- Cloud: approving a run saves only the pictures it names. `POST /v1/baselines/:runId/approve` and the team review leave out pages that were not compared, list them in `notSaved`, and save them with `saveNotCompared: true`.
- Cloud: `POST /v1/run/validate` says whether `/v1/run` would take these settings, without starting a run.
- A missing page no longer fails other branches when a branch that is not merged added it. The report names it, and `prune-baselines` keeps its baseline. Frontguard needs proof: the file of the page is new on that branch, its baseline was added to an existing set from a clean working tree, and nothing here had the page. Otherwise the run fails and says what is not known. CI needs the whole history for this (`fetch-depth: 0`).
- `prune-baselines --apply` removes nothing when the config has no `routes` and most pages are gone, or only `/` is left, until you add `--confirm-gone`. It also removes stories that are no longer in the index.
- Chromium runs in its sandbox where the system allows it. When it does not start, Frontguard tries once without. `doctor` says whether it does.
- `frontguard review` accepts `y`, asks again when it does not know a word, and shows how many shots are left. Ctrl+C saves nothing.
- Saving baselines that did not change adds no commit.
- A cloud run that fails as a whole blocks a pull request as soon as one of its pages has a baseline. It says that nothing was compared, why, and how to run it again. Without a baseline it stays `neutral`.
- The GitHub check blocks (`action_required`) and says what to do when no run could start: the limit is used up, the API key is refused, the configuration is not valid, or the Cloud API does not answer. Without an API key or a preview it stays `neutral`.
- A monitor fails, and alerts once, while a page that somebody rejected has no approved picture. Before, such a check passed.
- Hosted reports, the page of a run and `GET /v1/runs/{id}` name the pages that were not checked, and why.
- **A page with a baseline is checked until you prune it.** Before, a page that broke, answered 404 or lost its link could drop out of a run, which then passed. Now it is an error that names the status. If the page is gone on purpose, run `frontguard prune-baselines --apply`.
- **A run no longer saves pictures of error pages as baselines.** For a page that answers 404 on purpose, set `status: 404` on its route.
- `prune-baselines` also works without `routes`: it asks your app, and lists pages that answer 404 or 410. New option `--url`.
- The report, the JSON result, the comment and MCP name every page that was not checked, and why. `update-baselines` says how many baselines were saved, replaced and unchanged.
- `init` no longer writes pages that it guessed, such as `/about`.
- **`/` opens exactly the address you give**, with its file name, its query and its `#/` route. Before, `https://example.com/about.html` or `/#/pricing` tested the first page. Such a page has a baseline name of its own (`/about.html`, `/?plan=pro`, `/#/pricing`), so save its baseline once more.
- A change on many pages is compared up to four times as fast: the work is spread over up to four processor cores, with the same results. In a CI log, a long stage says once a minute how far it is.
- Runs are faster: a slow page no longer holds up the others, and a screenshot is unpacked only when it is too tall. In our tests 150 shots took 20 to 45% less time.
- Without `workers` in the config, Frontguard opens 4 to 8 pages at a time, depending on cores and free memory. `init` no longer writes `workers: 4`. Delete that line to get the new default.
- The crawl follows `#/` links.
- MCP: regressions, changes under the limit and errors are counted apart, and pages that were not checked are named.
- The Netlify plugin skips local builds.
- **Every run checks every page.** Before, `smartRender: true`, which `init` wrote into every config, also skipped pages that a change did not seem to reach, and that could miss a real change. Runs of large sites take longer. To skip pages again, set `onlyChanged: true` or pass `--only-changed`. The report then names the pages that were not checked. `smartRender` still freezes animations and waits for fonts.
- A page without a baseline that answers 404 is left out, with a warning. Pages of Next.js in `src/` are ignored when `app/` or `pages/` is at the top, as Next.js does.
- The Action uses a preview address that it detected only for the app. Stories keep the address in your config unless you set `url`.
- A yes is not saved while another reviewer's no stands.
- After a no or a take-back, a page without any other baseline is not compared until somebody saves a picture of it. The dashboard says so.
- `--url` replaces the address of the Storybook, Ladle or Histoire when the config compares stories.
- `DELETE /v1/account` answers 503 when images could not be deleted. Send the request again.
- `POST /v1/run` answers 404 for a `projectId` that is neither a registered project nor the repository in `github`. A typo made every run a first run.
- Deleting a run answers 503 and keeps the records when its images cannot be deleted. Send the request again.
- A flat area that got another color now counts as changed, such as blue to indigo, and in a large area also a small step, such as white to `#fafafa`. Runs that passed before can fail. Look at them once and save the ones that are right. A new color on icons, outlines, small dots and links, and a slightly different shadow, are listed as changed and do not fail the run.
- Images and frames with `loading="lazy"` are loaded before the screenshot, down to `maxHeight`. Pages that had empty boxes show a change once.
- With a path in `baseUrl`, such as `https://example.com/shop/`, routes open below it, and the crawl starts and stays there. Routes that already contain the path work as before.
- Usage events go only to a collector you name in `FRONTGUARD_TELEMETRY_ENDPOINT`. There is no default address any more, so opting in alone sends nothing.
- The HTML report is now a review tool. It opens on the first shot that needs a decision, names the element that changed, and shows baseline and current side by side, as a draggable split, overlaid, or as a pixel diff. Mark each shot as right, a bug, or noise; the last page turns those choices into the exact `frontguard review` command. It works on a phone and by keyboard, and still shows every screenshot with JavaScript off. The report loads nothing from the internet. Its screenshots are in the `images` folder beside it, so share the whole folder.
- The report has light and dark themes, a flip mode that swaps the two versions in place (`f`), one answer for the same change on many shots, undo (`u`), a count of what is decided, a list of only the open shots, and a list of its keys (`?`). When content only moved, it says from where and by how much. Its compare modes are now `1` to `5`; fade moved from `3` to `4` and changed pixels from `4` to `5`.
- `frontguard run` prints one summary instead of two. It says how far each regression is past its limit and which element changed, gives the reason a shot could not be compared, lists new pages by size, and ends with the command to run next. In CI it links to the steps that save the baselines there, and the HTML report has the command, with `--from`. The JSON report and exit codes are unchanged.
- Each stage takes one line in the terminal, and the progress bar moves as screenshots are taken. `--verbose` brings back the details behind each stage; it used to do nothing.
- The pull request comment says whether the check passed, what changed and what to do next, in that order. It uses the same rule and the same words as the report, the terminal and the exit code.
- In CI, a run without any baselines stops before it takes screenshots and says how to make them. The pull request gets that as its comment. The exit code is still 2.
- Some exit codes are different. `frontguard monitor` in CI without any baselines exits 1 instead of 2, because its first pictures are new, not an error. `frontguard review` and `frontguard update-baselines` exit 2 instead of 0 when your baselines have diverged from the ones on origin. `frontguard init` exits 1 instead of 0 when there is a config in another format, because it no longer writes a second one.

### Added

- Self-hosted monitors can catch slow changes. With `FRONTGUARD_MONITOR_FIXED_BASELINE=1`, a page is compared with the screenshot somebody last accepted, or else with its oldest one, so many changes below the threshold add up to an alert. Without the setting nothing changes.
- `outcome` in `GET /v1/runs/:id` says how a run ended. Every form of the dashboard says what it did.
- GitHub App: `previewMatch` in the repo config, or `FRONTGUARD_PREVIEW_MATCH`, names the preview to test when several projects deploy the same commit. Without it, the check says when another project deployed the commit too.
- An API keys page in the dashboard, to list, create and revoke keys, also when you lost your only one.
- Cloud API: a redesigned dashboard with light and dark themes that works on a phone, asks before it deletes, and can approve a first run as a whole. The hosted report looks like it. Runs go through a queue when one is bound.
- Cloud API: `Idempotency-Key` on `POST /v1/run`, so that a retry does not start a second run, and `teamId` on `GET /v1/usage`.
- The GitHub, Vercel and Netlify integrations take a project id, for two apps in one repository or a site that is not on GitHub. Netlify also takes `teamId` and `waitMinutes`.
- `project` in the config gives each app in a repository its own baselines. Without it, saving over the baselines of another folder stops with exit code 2.
- Frontguard says when a page is taller than `maxHeight` and was only checked in part.
- The single-letter keys of the report and the dashboard can be switched off, and both work in a contrast theme. The report prints without its controls.
- `.mcp.json` for contributors: a real browser and Frontguard's own MCP server, with pinned versions.
- `frontguard update-baselines --undo --confirm-baselines` takes back the last save of baselines. It adds a commit, so nothing is lost and a normal push is enough. Run it again to go one save further back.
- In the GitHub Action, the jobs of a matrix get their number as `comment-key` when you set none, so each has its own comment and report. They used to fail on the name of the artifact.

- The demo app is a small invented bike shop instead of a template.

### Fixed

- `frontguard monitor --history`, the warning about a page that does not settle, and the Playwright plugin say "less than 0.01%" for a tiny change. Before, they said "0.00%".
- Hosted service: runs, monitors and checks say which pages were checked only in part, because they are taller than a screenshot or scroll inside an element. So do the messages in Slack and on Netlify. Before, only the full report said so.
- `redactSensitive` also covers a field with "passw" in its name while the page shows what is typed. Before, only its type and `autocomplete` counted. Look at saved accessibility trees and pictures of such pages, and change a password that is in them.
- Playwright plugin: `targetSelector` names the element that changed also with `fullPage: false` on a phone that shows a wide page smaller.
- Playwright plugin: on a phone (`isMobile`) with a page that is wider than the screen, `selector` takes the right element, also a dialog, tab bar or other part that stays on the screen, and `maskRegions` with `fullPage: false` covers the right place. Before, the picture could show another part of the page, and a broken element passed. Look at such baselines and save them again.
- Playwright plugin: a warning says how much of a page is not checked when it scrolls inside an element.
- An empty `auth.storageState` in the config stops the run. Before, the pages were checked signed out without a word.
- Hosted teams: joining, a new role and being removed close the other open invitations of that person. One with a higher role stays open when somebody joins. Before, somebody who was invited twice could come back, or get the old role again, for up to 7 days.
- Playwright plugin: on a right-to-left page that is wider than the window, `selector` and `fullPage: false` take the right part of the page. Before, the picture could miss the element, and a broken one passed. Look at such baselines and save them again.
- `ignore` with a `rect`, and `maskRegions` of the Playwright plugin, cover the right place on a right-to-left page that is wider than the window. Before, they covered another one.
- An entry of `plugins` that is not a plugin, such as a name or a function that was not called, stops the run with exit code 2. Before, its check was left out without a word.
- Dashboard: without a connection, a decision says so and what to do. Alerts and reports of the API write small limits in full, such as 0.05%.
- GitHub App: a check is looked at again later when GitHub does not answer for a moment, so it does not go on blocking for no reason.
- Website: a link to the section or page you are on takes you there again, and the keyboard with you.
- Playwright plugin: `targetSelector` names the right element on phones, sharp screens and with `fullPage: false` on a scrolled page. Before, it could name one further down.
- Report: on a right-to-left page that is wider than the screen, the element named for a change is the right one.
- A run no longer waits for ever for an S3 server that takes an image and does not answer. After 60 seconds it goes on without the images.
- The note about pages that are too many links away leaves out those with a baseline, because they are checked.
- Terminal: after a run with only new pages, the next step no longer speaks of changes to compare.
- Dashboard: a monitor that needs a look keeps its place in the list when you pause it.
- The email at 80% of the monthly runs says what happens at 100%, and no longer advises to upgrade where nothing can be bought.
- GitHub App: several pull requests with one commit are no longer blocked when the app has no API key. Each check blocked because another one was still open.
- Self-hosted API: the container stops with a message when `SCHEDULE_SECONDS` is not a whole number, or `ENVIRONMENT` is neither `production` nor `development`. Before, monitors never ran, or every API key was taken.
- Dashboard: sites that are not checked are listed right after those that need a look.
- A run that finds pages by following links names the pages that are too many links away. Before, it left them out without a word and could pass although one of them was broken. Raise `discover.maxDepth` or list your pages under `routes`.
- After a search in the docs, the keyboard goes on from the section you chose.
- GitHub App: a commit that belongs to several pull requests and gets no preview no longer stays blocked.
- The Playwright plugin named the page around a changed button instead of the button when its width was a part of a pixel.
- Redacting a very long text made of web tokens took several seconds. It takes a fraction of a second.
- On computers that draw letters with colored edges, such as GitHub's Ubuntu runners, a link or small text in a new color passed without a word. It is listed now. Text that only moved by a part of a pixel no longer fails a page there.
- The toolbar of the report and the list of monitors no longer wrap in a window of about 900 px on computers that round the width of letters.
- Parts of a page that fade in when a visitor scrolls to them are in the screenshot, also with the Playwright plugin. Before, they were blank, and a change in them passed without a word. Such pages show as changed once: look at them and save. The page is not scrolled for it. Parts that would cover other content, such as closed menus, stay hidden.
- A run with an empty option also says on the pull request that it stopped. Before, an older comment could still say that everything matches.
- Two fingers zoom the picture in Swipe, in the report and in the dashboard.
- The Slack app starts on Cloudflare. Before, the runtime refused it. Without a queue, its last message no longer comes too late after a slow look-up.
- Hosted service: a monitor of a project tells an open problem once. Before, it told it again after each approval of a pull request in which the page differed a little.
- GitHub App: a check ends also when its repository moved to another owner during the run.
- Hosted service: a run says that its pictures load where it can be seen, and the page jumps less when they arrive.
- An option with an empty value, such as `--url "$PREVIEW"` where the variable is not set, stops with exit code 2. It was left out without a word, so the address of the config was checked.
- With the Playwright plugin, a `mask` selector that the browser cannot read stops the test. It was left out without a word.
- With `auth.storageState`, the search for pages opened the "Log out" link of the app. The server ended the session, and every screenshot showed the login page. Links such as `/logout` are not opened now, unless `routes` lists them, and a run stops when another link has ended the login. Links such as `/items/7/delete` are not followed either. If the baselines of pages behind a login show the login page, save a new login and save them again.
- A route that asks for a mode the config does not have, such as `modes: ['nigth']`, is a config error. It was compared without the settings of the mode, and passed.
- `init --ci` finds the port of the server when `dev` runs another script.
- The skill for agents saves baselines with the options that it compares with, `--wait-for-stability --redact-sensitive`. Without them, private text was saved uncovered and showed as a change. If you used the skill, look at the saved pictures for secrets.
- MCP server: a local report that is empty or not complete is named, instead of an error about the Cloud API. Reports that PowerShell wrote with `>` can be read.
- `NO_COLOR` and `--no-color` print without colors, and the table of results fits into a narrow terminal.
- `--output json` prints only JSON also when your config prints something, as dotenv does. The GitHub Action failed on such a run.
- The judge counts an answer without a verdict as an error, not as a pass, and names no report, because it writes none.
- Report: a double click on “Yes, keep it”, or holding its key, answers one change. It also answered the next one, which nobody had seen.
- `prune-baselines` keeps the baselines of stories whose id has letters such as `ö` or `к`. It took them for gone, and `--apply` removed them.
- A run says when a page scrolls inside an element, such as the main part of a dashboard. Only what shows without scrolling is in the screenshot, and nothing said so. A larger `viewportHeight` shows more. This also counts for web components and frames, and not for closed menus and sheets.
- The comment on a pull request says so when a later run could not start, for example because of a mistake in the config or in an input of the Action. It kept the result of the run before.
- `monitor`: a webhook address with a user name and password works, and is never printed.
- Website and report: the keyboard focus shows on the comparison of the home page in the dark theme, and on what is selected in contrast themes. The links in the footer are 44 px high on every touch screen.
- `create-frontguard-plugin` takes `--template=reporter`, and refuses options that it does not know. It ignored both.
- `--docker` says to start Docker when it is installed but not running. It printed how to build an image.
- Website: links on a line of their own are 44 px high on touch screens.
- The search for pages follows `blockUrls`, waits for the start page as long as a capture may take, and warns when a page still loads after that. A page that a script sends to another site is left out.
- A run says when it found one page only and why, and names linked pages outside the folder of `baseUrl`. Both were printed with `--verbose` alone.
- `frontguard review` does not ask again about shots that it saved from the same report.
- Report, with large text: the widths go below the name of a page when both do not fit, and the list of keys opens at its start in a low window.
- Dashboard: the run history fits the window with large text, and says on paper which monitor it is of.
- Report: a picture that is missing says so. It looked like a white page. Tables fit a phone and paper, and a filter that is on shows the focus.
- Dashboard: selected pages stay selected by name after the Back button, unless they were answered since, a refused form stays filled in, and the changes of a run keep their place while the pictures load.
- Dashboard: the Back button shows your last answer. The page of a change says whether it is a regression and how much differs, also on paper.
- Report: a long page name wraps on the accessibility and overflow pages.
- A run in CI without a remote says once what is missing and how to add it.
- The search for pages waits until the app has drawn its links, also when the start page is slow, loads its menu later, or sends the browser on by itself. It could find only `/` before, and a run passed without the other pages. When the links of the start page cannot be read, the run stops.
- `discover.startUrl` with the full address of your app also follows `--url` into another folder.
- A run stops with exit code 2 when the search for pages fails. It checked only `/` and the pages with a baseline, and passed without a word about new pages.
- `discover.startUrl` with the full address of your app follows `--url` and preview deployments. The start page of a search has the whole `pageTimeout` to answer, not 10 seconds.
- Playwright plugin: a redacted form with a checkbox, radio, hidden or submit field is no longer taken out of the page under test, and redacted or masked elements are visible again afterwards on pages with a strict policy for styles.
- Animations stay stopped on a page that replaces its adopted stylesheets.
- With `redactSensitive`, overflow is measured before texts are written over.
- Performance budgets are checked on pages with Trusted Types, and a page without numbers is named.
- A full disk is reported at once, not as another update that is running.
- Report: printed versions have one scale and fit the paper, also after "Actual size". Dashboard: a printed change shows its versions side by side.
- Cloud: a message about a path that does not work leaves out secrets that are in it.
- Playwright plugin: `seedRandom: 0` is a seed like any other. The README shows how to update the baseline of one test.
- `frontguard monitor` refuses a wrong `--limit` also without `--history`.
- API: a request body with a typing mistake is refused with 400. Before, it counted as empty, so `{"confirmHumanReview": false,}` saved baselines.
- Cloud: Slack no longer refuses alerts of a monitor with a very long address, and an email subject never has a line break.
- API and dashboard: a path that is too long to open is refused before the run is charged, with its length and the limit.
- Dashboard: pictures of different sizes are compared at one scale, and what was removed from a page that got shorter stays visible.
- Dashboard: the keys A, R and I work after a click on a view, the slider or a checkbox.
- Dashboard: scrolling with a finger no longer moves the seam, and its handle stays above the question.
- Dashboard: the viewer says when pictures are loading or could not be loaded, and its buttons no longer move.
- Dashboard: solid buttons react to the pointer and to a press, there is room above the first change, and the seam prints in color.
- `redactSensitive` in the Playwright plugin: field values, alt texts and labels inside a redacted element no longer reach the saved text, and text in drawings, background images and frames no longer show in the screenshot. The plugin now uses the code of the CLI.
- `redactSensitive`: the address of a redacted link, and what is in a shadow root of a redacted element, no longer reach the saved text.
- `redactSensitive`: a redacted picture or frame with a transparent background is a black box now. Its writing stayed readable as black letters. Look at these pictures once and save them again.
- `redactSensitive` also covers elements that the page adds or replaces while the screenshot is taken.
- Pages with a Content-Security-Policy that forbids inline styles can be captured with the default settings.
- Image upload: two jobs of one workflow no longer give pages such as `/製品` and `/会社` one address. Pages with other letters than a to z have a short code in the name of their picture.
- Report: when the two versions have different sizes, Swipe, Fade and Flip show both at one scale, and the ring is on the change.
- Report: an Arabic or Hebrew page name that takes two lines no longer seems to start with two slashes.
- With several `modes`, changed text snapshots, accessibility results and pages that scroll sideways say which mode they are about.
- `update-baselines --undo` skips a save that only gave the files their new names after an upgrade.
- Cloud: pages with long names, for example in Cyrillic or Japanese, are no longer refused as "longer than 255 characters".
- Cloud: the width beside an Arabic or Hebrew page name is readable in the dashboard, reports, emails, Slack and GitHub checks.
- Dashboard: a run says which new pages are saved as baselines while changes still wait for an answer, and "Take back" says what it takes back.
- Dashboard: after you accept a change whose old baseline picture was missing, the run no longer shows the new picture as the old one.
- Dashboard: Swipe shows a seam with "Baseline" and "Current" on its sides, and you can drag it on the picture.
- Cloud API: `POST /v1/cas/check` refuses fields it does not know, as its contract says.
- `redactSensitive` works in text snapshots with a config in TypeScript. Passwords, card numbers and marked text were saved on the baseline branch as they are. If you used both, look at the `.aria.txt`, `.md` and `.json` files there, and change what you find.
- `redactSensitive` also counts for the accessibility plugin. Its results had the HTML of the fields it reported, with their values.
- When `redactSensitive` has a selector that the browser cannot read, the page is an error and nothing of it is saved. The selector was left out without a word. The Playwright plugin does the same.
- Settings that Frontguard does not know give a warning at every depth, such as `exlude` in `discover`.
- The table in the terminal keeps its columns for page names in Japanese, Chinese and Korean.
- Cloud: a page with letters such as `ü` or `製` in its address keeps its baselines, answers, ignored regions and monitor pictures, whether its name was
  stored as `/über` or `/%C3%BCber`, and a run shows it once. Two pages that differ only in such letters each have a baseline of their own.
- A dev server that answers a missing page with its start page is noticed also when the start page shows a clock.
- Cloud: a changed page whose difference picture could not be stored is shown as a change that you can accept or reject. Before, it looked like a new page.
- Cloud: `notSaved` also lists new pages whose screenshot could not be stored.
- Cloud: the page of a run says how many of its changes are the new baselines, and shows a partly counted yes as a notice, not as an error.
- Pages in other scripts, such as `/製品` and `/会社`, no longer share one baseline file, so they can be listed together and one never replaces the other. A page
  has one name, with its letters, however it is found: `/über` in the config, `/%C3%BCber` in a link and on the command line. Baselines
  that an earlier version saved still count, and the next save moves them.
- Pages whose names give one file, such as `/v1.2` and `/v1_2`, are told apart by what the manifest says. The second one is new, where it passed as the
  first one, and saving it is refused, where it replaced the first one.
- A listed page that is gone fails also when the app has the same address with or without a last slash, if its baseline shows the listed one.
- The report prints both pictures of every shot side by side, whatever view was open, and keeps headings with their text.
- The comparison table of the website can be read on a phone without JavaScript.
- `frontguard doctor` no longer asks for a key when your model runs on your own computer.
- Cloud: a monitor or team request with a field that does not exist answers 400 and names it. A mistyped alert channel was dropped, and the monitor alerted nobody.
- Cloud: two reviewers who each rejected a page can now accept the run one after the other. A yes counts for every page that nobody else rejects, and the message names the pages that are still rejected and by whom.
- Cloud: a run that has not finished no longer takes a rejection, which never counted. The answer is 409.
- Cloud: a change whose new screenshot was not stored can no longer be accepted, and the other changes do not wait for it. The API lists it in `notSaved`.
- Cloud: rejecting a run also takes back a page that was saved at the same moment.
- Emails about a failed check no longer have an empty table.
- A page saved with `--routes /docs` is found again after you add it to `routes`, on servers that only have it at `/docs/`. Before, it was
  called gone, or the start page took its place.
- A page is told from the start page also when the server puts a new token into every answer.
- `fixSandbox: 'daytona'` tries fixes on this machine when the app has an address that only its network can reach.
- `review` names the settings that a monitored page with a secret in its address needs.
- `update-baselines --undo` says which screenshots it removed, because the save had added them.
- Report: a printed report has the whole of a long fix, a long error and a long finding.
- Docs: the contents of a page are in reach at every width of the window.
- AI: a model on your own computer, such as Ollama, needs no key. Frontguard asked for `FRONTGUARD_OPENAI_KEY`.
- Cloud: the log says why a check on GitHub stays open when `GITHUB_APP_URL` or `FRONTGUARD_CALLBACK_SECRET` is not set.
- Docs: the steps for a local Cloud API give a key whose runs are in your dashboard.
- Cloud: a reviewer's no to a page stays when they accept another page of the same run. Before, somebody else could then save the rejected page.
- Cloud: when two reviewers reject different saved pages at the same moment, both are taken out.
- Cloud: an accepted page needs another yes if the person who accepted it may no longer review before it is saved. The page of the run says so. Saved pages stay saved.
- Cloud: a change whose new screenshot was not stored says so, and that the run has to be started again. It asked for another yes that could not help.
- Dashboard: the page of a change shows the answer it already has, and after an answer you go to the next change without one.
- Alerts link to the run, which everybody in the project's team can open, in Slack, email and PagerDuty. Without a run they link to the monitor. Set `PUBLIC_BASE_URL` for that.
- Alert and invitation emails fit on a phone, a printed cloud report keeps each page on one sheet, and headings are not cut off in high-contrast themes.
- `--routes /docs` finds the page and its baseline when the baseline is called `/docs/`, or when there is none yet, and does not save the start page for it.
- A run for stories stops when the list of stories cannot be read. It used to check the pages of the app instead, and could pass.
- `review` can save a monitored page with a token in its address while the accessibility plugin is on, when `routes` has the address.
- Flip in the report has its button on narrow screens too, for a keyboard and a screen reader.
- When a job is re-run, the pull request comment shows the pictures of the new run.
- `frontguard ignores` works without `--older-than`, with 90 days. `doctor` says a warning about the config once.
- `--fix-sandbox daytona` tries fixes on your machine, and says why, when Daytona cannot start or cannot open the site. Before, every fix was "unverified" without a reason. The terminal, the report and the comment say why a fix could not be tried.
- `parameters.frontguard.ignore` of a story takes areas (`rect`) too, not only selectors.
- Cloud: two reviewers who rejected the same page can both take it back. A yes withdraws your own rejection, also while another reviewer's stands.
- Cloud: when the owner of a monitor leaves the team and loses their plan with it, the monitor says that they left the team, not that the plan is missing.
- Cloud: a yes to one change is no longer lost when another change of the run gets a no. Once every change has an answer, the accepted ones become baselines, in any order.
- Cloud: one reviewer's no to a page no longer blocks the other pages of a run. Approving a whole run over the API saves the rest and lists the rejected page in `notSaved`.
- Cloud: a person's plan changes together with the team or role it comes from, also when the database fails.
- Cloud: a run whose insert was stored without an answer is started and counted once. A request sent twice no longer gets a `402` for the last run of the month.
- Cloud: an image uploaded while its team is deleted no longer stays in storage.
- Cloud: a long error no longer makes the hosted report scroll sideways.
- `doctor` prints the same marks as `run`.
- `review` checks the accessibility of a page with a token in its address at that address.
- Two apps, or two jobs with a `comment-key`, that upload pictures in one workflow no longer replace each other's pictures.
- Cloud: deleting a team or account that was paid with another Stripe key says which key to set. An account keeps its screenshots when Stripe does not show its subscription.
- Cloud: a run that is deleted while it is running tells GitHub that it was deleted, instead of a storage error that also blocked the next check.
- Cloud: a page whose new screenshot could not be stored no longer asks you to save it.
- The Netlify plugin tries again when the Frontguard API is down for a moment.
- GitHub App, and the Vercel integration when Vercel names the id of the repository: a repository keeps its baselines when it is renamed, or moved to another owner whose installation has the same API key. Before, it started anew, and a known regression could be merged.
- GitHub App: a failure is no longer hidden when a newer check of the same commit ended first without a comparison.
- A page of `--routes`, or one that nothing links to any more, that the app has only with or only without a last slash is opened at the right address, also when a dev server answers the other one with its start page. So `--routes /docs` finds `/docs/`, and no start page is saved for another page. `review` and plugins open a page at the address the run used, with its settings.
- `--generate-fixes` and `--verify-fixes` say when the config has no `ai`, instead of doing nothing.
- The Playwright plugin refuses a page that is too tall to compare on the first run too, and says what to do.
- The report says when more notes follow below, and prints headings together with their text.
- The OpenAPI contract has every limit that the Cloud API checks, and the answers with 409.
- A run names pages with a baseline that `discover.exclude` leaves out, and `prune-baselines` says when that is why a page is stale. The pattern that Frontguard suggests matches only the page it names.
- `discover.exclude` accepts regular expressions with `*`, such as `^/admin/.*`. They left out nothing before. It works without `startUrl`, also for pages found from route files.
- A page with a last slash in its name, and the start page, are left out the same way by runs and by `prune-baselines`. Before, a missing page could pass, and prune could delete a baseline that runs still used. On a server that redirects `/docs` to `/docs/`, the pattern `/docs/*` now leaves out `/docs/` too.
- A run warns about a pattern that matches no page or no story, and fails when `discover.exclude` leaves nothing to check.
- A story with a baseline that `stories`, `exclude` or `frontguard.skip` leaves out is named as not checked. `prune-baselines` now removes the baselines of stories that `stories` or `exclude` leave out, and says why. A run fails when the settings leave out every story.
- `prune-baselines` refuses when origin has newer baselines, and prints the command that gets them. It also refuses when your baselines and those of origin have diverged.
- `prune-baselines` no longer removes the baselines of another config in the same folder. Stories that no config there compares need `--confirm-gone`.
- `prune-baselines` removes unlisted pages when a config has both `routes` and a story runner, and `prune-baselines --url` works without a config file.
- `review` no longer starts a second baselines branch in a clone of one branch. It prints the command to run first.
- Without a connection, commands use the baselines of the last fetch and say so. `update-baselines --undo` says when a shallow clone lacks the older baselines.
- Very long page text can no longer hang or crash the removal of secrets.
- Baselines work with a remote that is not called `origin`. If another remote has baselines too, as in a fork, commands say so and go on.
- `prune-baselines` keeps a page that another config can see only with its login.
- Reports and histories in a folder that git does not ignore no longer mark baselines as saved with uncommitted work. `init` adds a custom report folder to `.gitignore`.
- A changed text snapshot is shown from its first difference. Before, a long text could read the same before and after.
- `review` no longer replaces a baseline that was saved after its report was made. It names the shot and keeps the newer one.
- The crawl opens links with their last slash, so sites that answer only `/about/` are checked, and relative links on such pages lead to the right place. With a dev server that shows its start page for `/nested`, the page `/nested/` was never checked. It is now, and it keeps the name of its baseline. Look at such a page once, because its old baseline shows the start page.
- A warning when the app shows a login or one other page in place of the pages, as after an expired login. The terminal, the report and the pull request comment have it.
- With several git remotes, the newest baselines count, never an old copy in a fork.
- The config from `init` says for Astro, Gatsby and React Router that pages are found by links.
- The first baselines can be saved in a git repository with SHA-256.
- `plugin uninstall` finds a scoped plugin by its short name and says when nothing is installed. With pnpm, a failed `plugin install` says why, also beside a warning.
- Saving names the pages that have no element for a text snapshot, and the pull request comment counts changed, new and not compared texts apart.
- A page without the element of a `json` or `markdown` text snapshot no longer stops `update-baselines`. A text that is gone is reported as a change.
- `doctor` prints advice with several lines in the right order, and `review` says so when there is no finished run yet.
- In the report, "Undo" stays on the screen of a phone when the address of a page is long.
- `doctor` finds baselines that are only on origin, such as in a fresh clone.
- The config file suggested for a run without one works when `--url` holds a login, and never contains the login.
- Judge mode warns about `discover.exclude` patterns that match no page, and reports a setup error instead of judging the start page.
- A token after `12|` or in braces no longer stays in the name of a page.
- A login in an address is removed from all output, also with characters such as `(`, `)` and `'`. All of a token with a `|` is removed.
- Comparisons with a Figma design are named as such in every output, use the tolerance of the plugin, cannot be approved as baselines and are not sent to the AI provider.
- Plugins made with `create-frontguard-plugin` build with TypeScript 6, and their hooks get what they declare.
- The report, the terminal and the pull request comment use the same words for a changed text snapshot.
- Cloud: during an outage of the check itself, each channel is alerted once, not at every check.
- Cloud: pausing a monitor closes its PagerDuty incident. It opens again if the problem is still there when checks go on.
- Cloud: when Frontguard stops a monitor, all of its alert channels hear why, also when its owner was removed from the team, left it or deleted their account, and when the plan ended. An open PagerDuty incident is replaced by one that says so.
- Cloud: a failed database call can no longer turn a monitor off without a message.
- Cloud: a check that was queued or running when a monitor was stopped, paused or resumed no longer sends messages about it.
- Cloud: when a plan is back, or a monitor is resumed, it is checked within about 15 minutes, whatever its interval.
- Cloud: an alert that does not reach a channel is tried again for up to a day, whatever the interval of the monitor. Before, it waited for the next check, up to a week. The other channels do not hear it twice.
- Cloud: a new address, page list, viewport or project makes a monitor due within about 15 minutes, and it shows "Not checked yet" until then. Before, it kept the result of the old address. A new address is not compared with the pictures that the monitor took of the old one.
- Cloud: `GET /v1/monitors` and `GET /v1/monitors/{id}` say in `notChecked` why Frontguard does not check a monitor.
- Cloud: a monitor that Frontguard stopped is called "Not checked" on every page, not "Error". The history has a filter for it, and paused monitors no longer count as problems in the list.
- Cloud: stability is the same in the list, on the page and in the history: the last 30 real checks.
- Cloud: with many monitors, one round of the scheduler no longer goes past Cloudflare's limit of database queries. The monitor that has waited longest goes first.
- Cloud: a team member who may not delete a colleague's run of baselines is told who can.
- Cloud: a monitor that waits for its next check is "Not checked yet" on every page of the dashboard.
- Cloud: a printed run says how many screenshots had not loaded yet, and has them all the next time.
- Cloud: monitors that were not checked because the minutes were used up are checked as soon as there are minutes again. Before, they waited for their next interval.
- Cloud: the dashboard no longer says "Your site looks right" or "No problems so far" when none of the watched sites has been checked.
- Cloud: a check of an earlier address of a monitor no longer offers "Save as baselines", which had no effect. The API answers 409.
- Cloud: a stop is shown as "Not checked" in the history and no longer lowers the stability of a monitor.
- Cloud: removing a team member says how many monitors stop, in the answer (`monitorsStopped`) and in the team activity.
- Cloud: an email about a stopped monitor also arrives when the monitor was renamed between two tries.
- Cloud: when one of two subscriptions of a team ends, the other is linked also while its payment is late or unpaid, so a later checkout does not add a third.
- Cloud: the owner of a team gets its newest plan also when two Stripe events are handled at the same moment.
- The check of a pull request that repairs the configuration says when the Frontguard account needs a correction too. It fails when the new file names a project that the API key may not use.
- Cloud: deleting a team or account cancels all of its subscriptions, also a second one that was paid by mistake.
- Cloud: the PagerDuty incident that says a monitor was turned off stays open until somebody resumes or deletes the monitor.
- Cloud: checks no longer wait when PagerDuty does not answer.
- The check of a pull request that sets a `projectId` of a team that does not pay here says so and blocks. Before, it was neutral and blamed the account.
- Cloud: deleting a team no longer stops at a subscription that expired unpaid. A payment that arrives after the deletion is cancelled whatever its price.
- Cloud: a run prints without the bar of buttons that covered part of it, with dark captions that stay with their pictures.
- Cloud: the title of a run counts regressions and changes that pass separately, as its table does.
- `frontguard review` prints its audit lines only for scripts, not at a terminal.
- Report: with the keyboard, the size that has the focus is in view on a phone, with its whole ring.
- Text snapshots and logs no longer lose the text between an address and an e-mail address. Such a change was reported as a match.
- The error for a missing page says what works: merge the other branch, leave the page out, or prune with `--confirm-gone`. That flag now also removes a page of a branch that is not merged, unless a file proves that the page is new there.
- A preview of a pull request that lacks a new page of main asks you to merge main. It no longer advises to prune that page.
- `review` saves the text snapshots of the pages you accept. `update-baselines` says how many texts it saved, also when no picture changed. The Playwright plugin says `replaced` or `match` for a text that it had saved before, not `new`.
- Chromium is not started a second time after a timeout.
- Long addresses no longer break the route table in the terminal.
- Cloud: each alert channel hears of a problem once and of its end once. A channel added during a problem hears of it within about 15 minutes, whatever the interval. Slack and email now also say when a page is fine again.
- Cloud: a test alert says that it is a test and leaves no PagerDuty incident open.
- Cloud: a monitor that alerts nobody says so, in the list and on its page.
- Cloud: when a member erases their account, the new owner of a monitor gets its alerts if only that member did. The team activity shows the hand-over.
- Cloud: the plan of a team no longer depends on the order in which Stripe sends its events.
- Cloud: a run shows its new, changed and not compared pages together, in lists too.
- The GitHub App no longer blames the settings file for a problem of the account, and public checks and build logs name no teams.
- Cloud: a page that was checked once is never "new" again. Without a baseline it fails until somebody saves a picture.
- Cloud: "No, it's a bug" takes back only that page, not everything saved in the run.
- Cloud: a team project keeps its runs, baselines and monitors when a member erases their account. When both owners erase their accounts at once, the team and its subscription end too.
- Cloud: Enter on a checkbox no longer takes back an approval, the title of a run counts every page that was not compared, and a run with only new pages is not green.
- The GitHub App calls a pull request a repair only when the Cloud API accepts its settings.
- A login in an address (`https://me:password@host`) no longer gets into the HTML report, the names of baselines, `review.json` or the output of `review`. If you used `monitor` with such an address, save those pages again, run `prune-baselines --apply`, and change the password, because it is in the git history. A login with a bare `%` works.
- Text snapshots no longer save tokens from the addresses of links.
- A run that searches for pages no longer stops when `monitor` has saved baselines too, and a page that a plugin adds is no longer also listed as not checked.
- With larger text, the report, the dashboard and the website change to the layout of a smaller screen. Nothing is cut, covered or pushed out of the window with text of twice the size.
- On a phone the report shows your progress above the opened list, and in a low window the list no longer hides what has the focus.
- The MCP tools that approve a run name the pictures that were left out (`notSaved`).
- A secret in a known format, such as a JSON Web Token or an API key, in the path of an address (`/reset/<token>`) or after its `#` (`#access_token=…`) stays out of page names, baselines and reports. The page is called `/reset/:secret`. Save its baseline once more.
- Cloud: a page whose baseline is gone, renamed or rejected can always be saved from the page of the run, also when other pages were compared.
- A pull request that repairs the Frontguard configuration is no longer blocked by it, and one that breaks it is told before the merge.
- The page of a monitor says why its last check failed.
- Cloud: a page with a token in its path can pass, and a new page with a date in its address is not taken for a renamed one.
- `onlyChanged` no longer skips a page that answers with an error.
- Pages outside the folder of `baseUrl`, pages that a plugin removes, stories that are gone, and links beyond the limit of the crawl are named as not checked.
- Secrets in routes from plugins, in nested addresses and in JSON Web Tokens stay out of page names.
- A login in `baseUrl` also works for `prune-baselines` and for waiting on a preview.
- A page whose name changed because of a secret in its address is an error, not a new page.
- Cloud: a page passes only when it was opened and compared with the baseline it should have. A baseline that is gone or cannot be read, a page that is missing in the answer of the sandbox, and a first screenshot that could not be stored are now errors, and a monitor never takes such a picture as its baseline.
- Cloud: a sandbox that does not start is tried a second time.
- Cloud: a page is no longer called new when only the hash in its name came or went.
- The header of the dashboard stays in one row on tablets.
- Cloud: `POST /v1/run` refuses paths that are too long to compare.
- Netlify: each site has a commit status of its own, `frontguard/netlify/<site name>`. Before, a site without a problem could replace the failure of another. `statusContext` changes the name.
- The command in the pull request comment can be pasted. It had an invisible character in it.
- The report keeps the picture in view on a phone with large text, says to screen readers how many pages a search found, and names the page of every link in the list.
- `update-baselines` no longer says "baselines updated" when none changed.
- `prune-baselines` could remove baselines in use when the name of a page differs from its path in the config.
- A preview address that the Action finds keeps the path of `baseUrl`, such as `/shop`.
- Ctrl+C or a cancelled job ends a run at once, without a report or an alert.
- `init` expects Remix with Vite on port 5173.
- Errors no longer include the logs of the browser. `--debug` shows them.
- Tokens and signatures in an address are used to open the page, and are left out of names, baselines, reports, comments, messages and logs.
- Apps of Next.js, Nuxt and SvelteKit without a config file are found by their package.
- Runs of the service, Slack and monitors open exactly the address you give, with its file name, query and `#/` route, like the command line. Before, they tested the first page. Monitors of such pages take a new first picture.
- The workflow that the GitHub App proposes can comment on pull requests, and stops an older run when a new commit arrives.
- A run of the service goes on when the database could not be reached for a moment before the run started.
- A run of an address with a path is compared with the baseline of that page, not with the one of the home page.
- Slack, GitHub and Netlify name the pages that did not load, instead of calling the run a first run.
- When a plan has no monitoring any more, or the sandbox minutes run out, the dashboard says that checks have stopped and why.
- A payment that takes days activates the plan. Deleting a team closes its open checkouts, and people return to the dashboard after paying.
- An image that is uploaded twice at the same moment counts once. Erasing an account deletes only its own attachments.
- The report opens at its top on small windows, and the table in the terminal lines up with light and dark mode.
- Underscores and asterisks in page names and errors stay as they are in the pull request comment.
- The website fits on a phone with text at 200%.
- A page that could not be loaded is named with its reason, and its check fails, also when other pages are new. Before, it could be reported as a first run.
- A "No" to one picture of an approved run can be undone by the same person's "Yes".
- The dashboard overview shows which sites have pages that are not compared, and links the run whose pictures can be saved.
- GitHub App: when the configuration, the preview address or the Cloud API cannot be read, no run starts, and the check asks to be run again. Before, a required check could pass with the default settings.
- GitHub App: when GitHub does not create a check, the app tries again for up to 24 hours. Before, the run went on and the required check never appeared.
- GitHub App: a check no longer stays queued when the Worker stops before the run starts. It goes on within minutes, without a second check or a second run.
- Netlify: the commit status is set again when GitHub does not take it.
- Vercel: a damaged project setting in a credential stops the run. Before, the run could use other baselines.
- GitHub App: a check that waits for a preview ends when its pull request is closed, gets a newer commit or gets a newer check. A finished check is never opened again. A closed setup pull request is not opened again when its branch was deleted.
- `init` uses the port that your script or the config of your dev server names, builds and serves stories that the config reads from a folder, and shows the whole reason when a config does not load.
- Pages of Nuxt 4 and of a `srcDir` of Nuxt are found.
- `https://shop.localhost` works with a self-signed certificate.
- A printed report keeps the heading and the pictures of the first shot together. In a contrast theme, the current article can be read in the docs.
- A run without differences no longer says that its screenshots are missing.
- Preview addresses made from a template fit the limit of 63 characters for a part of a host name. One that is not valid ends the check at once with the reason.
- The GitHub App accepts a private key with `\n` in place of line breaks, reads `target_url` when `environment_url` is empty, and finishes a setup pull request that failed half way.
- Changes to `.env` files, patches, submodules, `.mts` and `.cts` files and the entry of an app no longer skip pages.
- A Next.js project with both `app/` and `pages/` gets all its pages. Routes listed in `app/routes.ts` of React Router are found by a crawl, not made up from file names.
- `init --ci` writes a workflow that starts the server your config compares, with its port and path.
- Local https servers with a self-signed certificate work.
- A page over the limit that passes says why, also in the terminal. Small text with a slightly different color is listed.
- A lazy frame that keeps a request open holds up a shot for 3 seconds at most.
- The Playwright plugin prints why a check failed, and says when only another operating system has a baseline.
- "No, it's a bug" on a small change stops the monitor from comparing with that page. While the page still differs from the picture before it, later checks need your yes too. That ends when the page looks as before, or when you say yes.
- Deleting a run, project, team or account while a run is in progress leaves no images behind.
- When an account is deleted, the subscriptions of its own teams are only cancelled once its images are deleted, and the messages say what is already gone.
- A monitor's alert is sent even if saving something after the check fails.
- Rejecting the baseline of a monitor with many pages works on D1, and so does a run with a very long report.
- The message about a refused field is visible in small windows, and the copy button says "Copied".
- The report and the lists of the docs have targets of 44 px on every touch screen, also on a wide tablet.
- The report no longer says that a change is within the limit when it is over it and passes for another reason.
- The guide of the Playwright plugin says that each operating system has its own baselines, and how to make the ones for CI.
- Pull requests in a repository that is itself a fork are tested.
- GitHub checks no longer stay in progress after one failed request. The result is sent again for 24 hours.
- The GitHub and Slack apps survive a brief failure of the key-value store or the queue without losing a run or an answer.
- Quota is given back when a run or an upload fails half way, and a usage warning that could not be sent is tried again.
- The smart filter checks a page that loads a changed file without a visible import: Astro content collections, files read with `fs`, automatic imports of Nuxt, middleware, API endpoints, build configs, Sass partials and workspace packages.
- A full-page shot waits until a lazy frame has fetched and drawn its content.
- `--debug` also applies to fixes, uploads and Storybook.
- The smart filter works in a folder of a monorepo, follows Astro pages and layouts, and no longer skips pages for files such as `content/security.md`.
- Baselines are saved also when a `.gitignore` covers their name.
- A story that Storybook cannot show gives a warning. One misspelled story in `--routes` no longer opens the others in the app.
- `--docker` finds the baselines of a git submodule.
- The workflow of `frontguard init --ci` compares the pages below the path of `baseUrl`.
- The report shows no answer on the next shot after a tap on a phone, keeps its bars on tidy rows on a tablet, and can be scrolled with the keyboard in every browser.
- The types of `@frontguard/cli` compile without `skipLibCheck`.
- Saving baselines from a git hook no longer writes into the commit that is being made. It could remove your files from that commit.
- A small text change, such as $46 to $48, no longer passes because the rest of the page looks the same or because it was taken for smoothed edges. A page that looks the same still does not fail when it is over the limit, but the difference is always listed (status `changed` in the JSON output, before it was `pass`).
- The list of shots in the report stays usable in a low window and follows the shot you are on. On a phone, the size you are looking at stays in view, and choosing how to compare closes the details.
- The report prints the pictures of every shot and marks its size, says why a shot failed in full on a phone, and lists up to 5 elements for each accessibility rule.
- The smart filter follows `extends` in tsconfig and finds more kinds of imports: a file imported only for its side effects, several on one line, CSS modules, comments for webpack, and paths with a variable. When a path can be any file, or `bun.lock` changed, it checks every page.
- CommonJS projects can import `@frontguard/cli` (Node 22.12 or later) and `@frontguard/playwright`, with matching types.
- `frontguard init --ci` works for an app in a folder of the repository. It writes the workflow to the top of the repository, one file per app, and finds a lockfile higher up. `init` keeps `.env.example` in git. The next steps name the script your project has.
- The Action accepts a threshold written as `.05`.
- New plugins use Vitest 5 and install with npm 10.
- The MCP tool `recent_runs` gives the number of pages and the duration of a local report.
- `--routes` keeps the settings that your config has for the pages you pick. Before, it could compare or save them with other settings. With the path of a story it opens the story. A misspelled setting of a page gives a warning.
- A page that looks the same no longer fails a run, a monitor or the check of a fix, however strict the limit is. It is still listed.
- A Storybook hosted under a path is opened at its real address. If its baselines were pictures of a 404 page, you will see changes once. Stories without a title are found quickly, `parameters.frontguard` is read completely, and `skip: false` on a story undoes `skip: true` on its component.
- `--docker` works from a subfolder and a git worktree, and passes on addresses of your own models and all other settings.
- Picture links work with S3-compatible storage. Set `imageUpload.forcePathStyle` if the server needs the bucket in the path.
- `--repeat-each` in Playwright compares every run with the same baseline.
- Capture modes accept every name of a time zone.
- The Action gives a summary when the whole result is too large for GitHub.
- `update-baselines` runs your plugins and uses the preview address, like `run`. `update-baselines --undo` takes back only the last save of the same project, and works after pruning. Saving and pruning work in a sparse checkout. `update-baselines` saves nothing when it cannot find your pages, and on macOS and Windows refuses two pages that differ only in upper and lower case.
- A failed accessibility check still gives you the whole comparison and report, and names the rules. The exit code is still 2.
- Two found pages that would share one baseline file stop the run with exit code 2.
- An AI fix counts as verified only if a normal run would pass.
- `monitor` keeps your route settings and lists a page without a baseline as new. `prune-baselines` keeps the baselines of monitors, of other folders and of pages that a plugin adds. `review` asks only about pages that the last run checked.
- `init --format js` writes a config that loads in ES module projects, and plugin commands support bun and workspaces. `run --docker` passes on the sign-ins for S3, Figma and Daytona, and the shard.
- Addresses in AI notes and errors no longer become links in pull request comments. MCP `list_regressions` says why the list of a run that is not clean can be empty. Plugins and monitor alerts hear about a run that captured nothing.
- A misspelled option or command exits with code 2, not 1, which means that something regressed. `init --format` refuses formats it does not know.
- `--output json` prints only the JSON, also when a plugin prints something. New plugins from the scaffolder print to standard error and keep their npm scope.
- The report can be used at 200% zoom and on a phone held sideways, keeps the keyboard focus, and does not apply an old answer to a new picture.
- Cloud API: first runs work in the hosted runner, where every run without baselines failed. `ai.provider` works without `ai.model`.
- Cloud API: monitors keep a baseline for every page, report a page that is broken in the first check, and start again when their baseline run is deleted. Taking an approval back also drops the checks that were compared with it. So does rejecting a baseline of the monitor's project. Old monitor screenshots are deleted once they leave the history.
- Cloud API: paths that would share a baseline file are refused with 400, and repeated paths count once. A rejection by someone who may no longer review a run does not block it.
- Dashboard: accepted first runs can be taken back, saved alerts are confirmed, the newest check comes first, and screenshots have a limit of their own. Too many requests give a readable page.
- GitHub checks, the Netlify plugin and the Slack app say what to do after a first run. Slack and Netlify go on after a dropped request, and GitHub checks link to servers with an http address.
- Monitors start again after their project, team or images are deleted. A long history no longer slows them down, and a queued monitor is checked once, even if its message arrives twice.
- Ignored regions no longer fail when a baseline is missing.
- A server without `DAYTONA_API_KEY` says so, instead of reporting a first run. `docker-compose.yml` passes on every setting.
- Billing: usage shows only the runs of the team once a team pays, and a subscription that ended is not brought back by an update from the same second.
- The Vercel integration can be installed from the marketplace and from deploy buttons, and no longer stores the access tokens of Vercel.
- Problems with signing in or installing show a page instead of JSON. The end of a Vercel or Slack install says what is still missing and who has to add it, and a failed sign-in for an API key leads back to the key.
- Vercel can return to the installation, and removing one installation leaves the others in place. Slack shows a short reason when a run is refused.
- A change that was accepted and then taken back stays rejected when its run is deleted, when old history is removed, or when the account of its reviewer is erased. Before, the next check could pass against it.
- Slack, GitHub, Vercel and Netlify say whom to ask or what to set when no paying team is set. The API sends that text as `reason`.
- A webhook from Slack or a waiting GitHub check is not lost when the key-value store fails for a moment.
- The usage figure shows the plan that counts, and a refused run says how to use the plan of your team. Checks of a monitor without a project count on a paid team its owner owns, or else on the owner, never on a team they only belong to. Uploads to `/v1/cas` without a team count where runs count, in the share of the member who sent them. With several paid teams the API asks which one pays.
- Dashboard: changes can be accepted or rejected without JavaScript, a paused monitor can be resumed from its own page, the list of monitors is readable on a tablet, and the history has no links to deleted runs.
- Dashboard: form errors stand next to their field, checks that never started say why, the keyboard focus stays visible on a run, and a completed run shows what it found.
- The OpenAPI document lists every status and query parameter that the API routes use.
- Cloud API: a first run can be accepted in the dashboard, runs of a team are listed, and rejecting a change takes its approval back.
- Cloud API: baselines are found by project, repository or site, so Slack checks can pass. Pages that a later run left out keep theirs. Monitors never compare with a regression, and deleting one deletes its runs and pictures.
- Cloud API: the hosted report no longer says "No visual changes" when there is a regression, an error or a new page.
- Cloud API: a team whose payment failed gets back to its own subscription, and members can leave a team. Ignored regions belong to the project or site they were drawn on.
- `accept-fix` and `reject-fix` take the short name that the terminal and the report now show for each suggested fix. Before, only the JSON report had it.
- The workflow from `init --ci` checks every pull request, not only those into `main` or `master`, and installs the system libraries for Firefox and WebKit also when the browsers come from the cache.
- `frontguard monitor` exits 1 when a page is over a performance budget that fails the run. It used to exit 0.
- A change to a text or data file that a page may read, such as a Markdown post, makes the smart filter check every page. It used to skip them. READMEs, licences and tool settings do not count.
- A suggested CSS fix is checked in full. Declarations after a nested rule used to be skipped.
- The pull request comment names the right report artifact when a job has a `comment-key`.
- Routes that end in a slash (`/about/`) or contain a double slash find the baseline they saved. They used to be reported as new on every run, however often they were approved.
- `frontguard monitor` writes the HTML report, so a monitored page can be looked at and approved with `frontguard review`, in CI and without a config too. It had no way to get a first baseline, so it always failed. The report goes by the alert limit of `monitor`.
- Having none of the browsers installed, or an app that is not running, stops `run` and `update-baselines` with one message and the command to run. It used to print the same browser error for every page and width. The suggested install command now fetches the browser version Frontguard uses; plain `npx playwright install` could fetch another. Scripts, pull request comments and alerts still get a full result, with that message on every page. With `--output json` this now also works for a config without routes, where nothing was printed before.
- Config mistakes print one line per setting, and fatal errors no longer come in a box.
- `frontguard update-baselines` no longer shows overlapping progress lines and a warning about them.
- `frontguard init` lists the steps to a first comparison in order, including installing the browser, and no longer asks for a commit first. Each command is on a line of its own, so it can be copied, and `init` points to `init --ci` when the GitHub workflow is missing.
- `frontguard init --ci` adds the workflow to a project that already has a config, and waits for the port that config uses. It used to stop at the config, so the only way to get the workflow later was to delete the config first. `init` also no longer writes a TypeScript config next to one in another format, where it would have replaced it.
- `frontguard update-baselines` now writes the HTML report it points to, so new baselines can be checked before they are pushed.
- Git's own `fatal:` and `Preparing worktree` messages no longer appear in normal output. A failing git command still reports its error.
- `frontguard review` in a fresh clone goes on from the baselines on origin. It used to start a branch of its own, so origin refused the push.
- When your baselines have diverged from the ones on origin, `review` and `update-baselines` stop before any work and print the command that solves it. They used to save baselines that origin then refused.
- When the baselines come from another system, the terminal, the report and the comment link to the steps for saving them in CI. They used to suggest a command that does not help there.
- A comment that GitHub refuses, as it does for every pull request from a fork, is one warning with the reason instead of two errors.
- An error is called "out of memory" only when the browser was stopped for it. Before, "137" anywhere in the message was enough, such as in port 8137 or `/orders/1137`.
- `frontguard review --help` explains every option, and `frontguard monitor --help` no longer says that Slack takes the alerts as they are.
- Cloud API: approving every change of a run goes by the newest decision of each reviewer. It ignored a rejection that came after an approval, and still counted one the reviewer had taken back. The run page shows the newest decision too, not the first.
- Cloud API: a screenshot that another reviewer rejected in the dashboard is not saved when somebody approves the run through the API, which is what the MCP server uses. Only the dashboard looked at those rejections.
- Cloud API: a failed payment that Stripe reports late is kept in the activity log. It used to be dropped. It still does not change the plan.
- Cloud API: when a change that Stripe reports cannot be saved, the next try from Stripe finishes it. That try used to be taken for a duplicate, so a customer could pay for a plan and not get it.
- Cloud API: when two Stripe events arrive at the same moment, the older one can no longer replace the plan from the newer one.
- Performance budgets take the worst burst of layout shifts as `cls`, as the metric is defined, instead of the sum of all shifts. A page that moves a little now and then no longer goes over its budget.
- Performance budgets keep the numbers of each mode and browser apart. They overwrote each other, so one could be judged, or compared with the last run, by the numbers of another. The reports name the mode and browser, and each `perf` entry in the JSON output has them.
- In the terminal, the lists of changed pages say which mode a page was in, and which browser if there were several.
- `frontguard monitor --help` and the docs say that a config passed with `--config` brings its own alert limit.
- `create-frontguard-plugin --template reporter` writes the numbers of a run to the file in `outputPath`. The option did nothing.
- The smart filter compares with the pull request's target branch, or with the default branch, and counts files you have not committed. It follows more kinds of routes and shared files, so a change no longer skips a page it affects.
- Page discovery finds more pages from your files and links. They show as new, so the first run in CI after an upgrade can fail until you approve them.
- `frontguard run --docker` maps `localhost` in your config to your own computer, and passes the pull request variables on to the container.
- Several Frontguard jobs on one pull request can each keep a comment: set `comment-key` in the action, or `FRONTGUARD_COMMENT_KEY`.
- A wrong value for `--mode`, `--output`, `--interval` or `--limit` stops with exit code 2. Settings that Frontguard does not know give a warning.
- Secrets are hidden in more places, and page addresses such as `/risk-assessment` are no longer taken for keys.
- `frontguard doctor` checks the settings, browser and AI key that a run really uses.
- Comparing long pages takes about a third less time.
- The JSON report says why a run failed when no page did: `perfBudgetFailed`, `fingerprintCheck` and `accessibilityFailure`. `accessibilityIncomplete` lists pages whose accessibility check did not finish.
- `@frontguard/playwright` can put a page back as it was after a check with `restoreAfter`. It is off by default.
- AI review of a tall page says how much of the page it saw.
- A monitor whose checks begin and never finish shows an error and alerts, instead of staying "Passed".
- Projects and teams of any size can be deleted. Access ends at once, and the runs and images are removed within a few hours.
- Deleting a queued run, or its project, team or account, gives the run back to the quota and completes its GitHub check.
- Runs and monitor checks with many changed pages finish within Cloudflare's limits of queries and memory.
- A login with GitHub takes over the current verified email address and login name.
- Approving a run, removing a member and the settings pages work with hundreds of monitors, teams or projects.
- "Last run" in the list of monitors does not count a turn that opened no page.
- On a phone, a report with several notices keeps room for the picture.
- A mistyped command is named as one, with the command that was probably meant.
- `review` says before it asks when the app showed another page, such as its login.
- Deleting a run that has a baseline does not let its pull request pass. The check fails and says that the run was deleted.
- The GitHub checks of an erased account's runs are told later when GitHub cannot be reached.
- A slow image download does not hold up the other runs, the monitors or the deletion of the same account.
- Erasing an account also removes the email addresses and GitHub logins that the person had before.
- A subscription paid while its team is being deleted is cancelled.
- An empty JSON body or a huge `offset` does not cause a server error.
- After a check that did not finish, the monitor page says that it is tried again, and names the older run for what it is.
- `/docs` and `/docs/` are one page in every command: a list of routes, `--routes`, `review`, `prune-baselines`, and a page that no link leads to any more.
- A page of more than 50,000 px can be compared. As for other pages, only its first `maxHeight` px count.
- `--docker` reaches your app when its address follows `-u` without a space.
- In the report, notices leave more room for the picture on small phones and in low windows. Print keeps a page's name with its result.
- GitHub App: a re-run, or a pull request that is reopened or made ready, cannot turn a failed or blocked check of the same commit into a neutral one that lets it merge. The app asks GitHub for the preview again when it does not remember it.
- GitHub App: the check appears in a merge queue, with the results of the pull requests in the group. It takes no new screenshots there. Existing apps need the event "Merge group" and the permission "Merge queues: read".
- GitHub App: deployments such as "Production – web" are not tested as previews.
- Deleting a team or account stops when Stripe does not show its subscription to the configured key. Before, the subscription was forgotten and could go on charging.
- Images that were being stored while an account was erased, or a running run was deleted, are always deleted.
- A paused monitor does not promise another check after one that did not finish.

## [0.3.0] - 2026-12-19

> Not on npm yet: the newest version there is 0.2.2. The date above is the day this section was prepared. It is set again when the version is published, and the changes under [Unreleased] ship with it.
>
> Note: Tag `v0.2.3` created a GitHub Release without publishing to npm because npm authentication failed; `0.3.0` will be the first npm release since `0.2.2` and supersedes `0.2.3`.

### Breaking Changes

- Raise minimum supported Node.js from 20 to 22 (`engines.node: ">=22"`) across all five published npm packages (`@frontguard/cli`, `@frontguard/playwright`, `@frontguard/mcp`, `create-frontguard-plugin`, `@frontguard/netlify-plugin`). Node.js 20 is EOL.
- Coming from 0.2.2, `@frontguard/cli`:
  - `update-baselines` and `run --update-baselines` need `--confirm-baselines`. Without it they end with exit code 2 and save nothing.
  - `--threshold` takes a ratio, as the config does: write `--threshold 0.01` for 1%. Values above 1 still count as percentages, with a warning. `--threshold 1` is 100%, as it was in 0.2.2, although its help said "percentage". A run warns from 0.5 on.
  - A page without a baseline fails the run with exit code 1. Save the baselines before the first run in CI.
- Coming from 0.2.2, `@frontguard/playwright`: baselines have new names, with the test file, the test and the operating system in them, and those from 0.2.2 do not count. Before you upgrade, check that your tests pass. Then run them once with `FRONTGUARD_UPDATE=1` on each system that runs them, and delete the old files. A test that finds only an old file fails and says so. A missing baseline fails in CI.
- Coming from 0.2.2, `@frontguard/mcp`: `promote_baseline` and `accept_baseline` exist only with `FRONTGUARD_MCP_WRITES=1`.
- `@frontguard/mcp` structured output updates:
  - `list_regressions` moves run fields (`runId`, `reportUrl`, `prNumber`, `repo`, `commitSha`) to the top level, adds `clusterCount` per row, adds pagination (`limit` default 25 / max 200, `cursor`, `total`, `count`, `nextCursor`), accepts `pr_id: "latest"`, and drops the ignored `branch` input.
  - `list_horizontal_overflow` adds pagination (`limit`, `cursor`, `total`, `count`, `nextCursor`) and returns flagged rows only unless `flagged_only: false`, largest overflow first.
  - `verify_css_patch` returns `staticCheck` (`pass` | `fail`), `rendered: false`, and `nextStep` instead of `recommendation`.
  - `promote_baseline` returns `approvalRecorded`, `screenshotsPromoted`, and `reviewedRoutes` instead of `promoted` and `promotedRoutes`.

### Added

- `ai.maxCalls` caps model calls per run (analysis, fix generation, and judge mode). Calls past the cap are skipped and reported in the stage summary and JSON report; a skip never changes a pixel result. `ai.maxOutputTokens` and `ai.timeoutMs` set the per-call output cap and HTTP timeout.
- The JSON report includes `aiUsage`: one record per model call (provider, model, input and output tokens, latency, attempts, outcome) plus totals and budget skips. When `OTEL_EXPORTER_OTLP_ENDPOINT` is set, `frontguard.analyze` and `frontguard.fix` spans carry call, error, skip, and token counts.
- `FRONTGUARD_DEBUG_AI=1` writes each model request (images replaced by size and hash, keys redacted) and raw response to `.frontguard-debug/ai/`.
- `npm run eval:ai --workspace=packages/cli` scores a provider and model on synthetic and rendered cases with per-class precision and recall (`--fixes` re-renders patches; `--mock` runs without keys on every PR).
- `@frontguard/playwright` returns `aiError` (`provider`, `model`, `kind`, `status`, `message`) when AI analysis was requested but failed, and logs one warning per error kind per run.
- Named capture modes (`modes` in `frontguard.config.ts`) with `colorScheme`, `reducedMotion`, `forcedColors`, `contrast`, `locale`, and `timezoneId`, mode-keyed baselines (`baselines/<route>/<viewport>/<mode>/<browser>.png`), and full mode propagation across reports, uploads, accessibility audits, and aged-ignore reporting.
- `frontguard update-baselines` now accepts `-v/--viewports`, `-b/--browsers`, `--all-routes`, and `--docker`.
- `create-frontguard-plugin` now supports `--help`/`-h`, `--version`/`-V`, and `--template <basic|lifecycle|reporter>` (`-t`).
- Performance budgets plugin now collects real LCP and CLS measurements via `PerformanceObserver` init scripts alongside TTFB, DOMContentLoaded, transfer size, and resource count.
- Release workflow (`release.yml` + `scripts/release.sh`) supports GitHub Actions npm OIDC Trusted Publishing on Node 24 (`npm >= 11.5.1`) as well as `NPM_TOKEN` fallback with `0600` temp `.npmrc`.

### Changed

- Default AI models are now `gpt-6-luna` (OpenAI), `claude-sonnet-5-5` (Anthropic), and `gemini-3.5-flash-lite` (Gemini). Set `ai.model` to override.
- Provider API requests use schema-constrained JSON (OpenAI strict `response_format`, Anthropic `output_config.format`, Gemini `responseJsonSchema`), `max_completion_tokens` for OpenAI, and `x-goog-api-key` header for Gemini; custom `baseUrl` endpoints retain the prompt-only contract.
- Anthropic server-side refusal fallback (`fallbacks: "default"`) is opt-in via `ai.allowFallback: true` (default `false`).
- Unified AI transport serves CLI analysis, fix generation, judge mode, and `@frontguard/playwright` with typed errors, selective retries, and screenshot cropping/downscaling (2,400 px tall / 800 px wide).
- `@frontguard/playwright` adopts the CLI's prompt, schema, taxonomy (`regression` / `intentional` / `content_update`; severity `critical` / `warning` / `info`), `confidence`, and diff overlay.
- Pin Playwright to `1.66.1` across `@frontguard/cli`, `@frontguard/playwright`, Dockerfiles, and GitHub Actions.
- Update workspace dependencies (`@daytona/sdk` `2.19`, `hono` `5.0`, `better-sqlite3` `13.2`, `vite` `8.4`, `next` `16.4.6`, `wrangler` `4.176`) and overrides to clear all production and dev `npm audit` vulnerabilities (0 vulnerabilities).
- Switch CI and action-smoke workflow jobs from stalled CodeBuild runners to `ubuntu-latest`, and update pinned `actions/checkout` (`v7.0.1`) and `actions/github-script` (`v9.0.0`).
- MCP text blocks are compact JSON; Cloud API errors strip HTML, cap bodies at 300 chars, name method/path, and add status hints; local-report errors include local hints.
- Extract `frontguard guide` into a lazy sibling chunk (`dist/cli/load-guide.js`) so the CLI entrypoint stays well below the 425 KB bundle budget.
- Remove unmaintained `validate-ai*.ts` scripts in favor of `eval:ai`.

### Fixed

- `@frontguard/cli`:
  - Fix `frontguard monitor` end-to-end by allowing `discoveredVia: 'monitor'` URLs through SSRF-checked HTTP validation (keeping strict origin-bound SSRF guard for all other routes) and making polling loops abort cleanly without lingering timers.
  - Fix `perf-budgets` `domContentLoaded` calculation (`nav.startTime || 0`), add mode-aware metric keys, and remove dead code.
  - Fix `fingerprint.ts` to record and detect `ladle` and `histoire` capture runners alongside `storybook` and `playwright`.
  - Fix `PluginManager.runHook('onError')` so boolean returns accumulate without corrupting the `Error` passed to subsequent plugins.
  - Wire generated CSS fix candidates into SQLite `fix-patterns.db` (`recordCandidate` with `accepted = -1`, never overwriting human decisions) and attach `patternId` to `SuggestedFix`.
  - Propagate capture `mode` across error diffs, JSON/HTML/console/GitHub PR reports, image uploads, accessibility dedup/context options, and aged-ignore inventory; remove duplicate projected-capture log line.
  - Validate named capture modes (`modeNameSchema`), non-empty `viewports`/`browsers`, `--fix-sandbox`, `--color-scheme`, and `--viewports`; remove misleading default flag overrides on `--fix-sandbox` and `monitor --threshold`.
  - Fix `frontguard doctor` so broken config imports (`Cannot find module`) report as critical failures instead of "no config file found".
  - Harden `action-run.sh`, `action.template.yml`, `Dockerfile`, and `docker/Dockerfile` (`realpathSync` guard, `set -u` safety, `FRONTGUARD_GEMINI_KEY` + `*_BASE_URL` forwarding, scheme normalization on `VERCEL_URL`/`RAILWAY_STATIC_URL`, `--platform=linux/amd64` + `--omit=optional`).
  - Fix AI analysis default Anthropic model retirement and fix prompt/judge fencing.
- `@frontguard/playwright`:
  - Prevent double-wrapping `FrozenDate` when `page.clock` is absent, tighten `waitForStable` frame-convergence tolerance, and stop dropping AI failures silently.
- `@frontguard/mcp`:
  - Add `verified?: boolean` to `cloudSuggestedFixOutputSchema`, fix `npx -p @frontguard/cli frontguard update-baselines --confirm-baselines` instructions, and align docs/schemas across all 8 tools.
- `@frontguard/cloud-api` & OpenAPI:
  - Enforce post-erasure `accountWritesClosed` guards across teams, invitations, projects, sandbox minutes, and scheduler runs.
  - Return real per-plan limits from `GET /v1/usage` via `getPlan()`.
  - Evaluate promotion gates BEFORE persisting team approvals or dashboard screenshot decisions, and wire multi-user review checks into `scheduler.ts`.
  - Check Stripe `stale_event` BEFORE recording `stripe_events`, only persist alert `lastFingerprint` when at least one delivery succeeds, and fix usage-warning `upgradeUrl`.
  - Align `openapi.json` with live erasure, baseline approval, and team review schemas/status codes.
- Integrations (`@frontguard/netlify-plugin`, Slack, Vercel):
  - Count `'error'`/`'pass'`/`'unchanged'` in Netlify/Slack summaries, resolve relative `reportUrl` against `apiUrl`, forward `github` linkage in Netlify, handle case-insensitive Slack statuses, enforce `VERCEL_INTEGRATION_SECRET`, and harden Vercel preview URL scheme/credential checks.
- Package metadata, web app, docs, skills, and launch kit:
  - Normalize `bin`, `exports` (`types` before `import`), `repository`, `engines`, `publishConfig`, and `LICENSE` files across all five published npm packages.
  - Reconcile web app (`frontguard.dev`), sitemap generator, docs, READMEs, agent skills, and launch drafts with the verified product contract.

### Packages in this version

- `@frontguard/cli@0.3.0`
- `@frontguard/playwright@0.3.0`
- `@frontguard/mcp@0.3.0`
- `create-frontguard-plugin@0.3.0`
- `@frontguard/netlify-plugin@0.3.0`

## [0.2.3] - 2026-11-11

> Note: GitHub Release `v0.2.3` was created without publishing to npm due to npm auth failure; all changes below are included in `0.3.0`.

### Added

- Report horizontal overflow from the capture page: `scrollWidth` against `innerWidth`, and visible elements whose border box passes the right edge with no clipping ancestor. Clipped and transparent overflow is not flagged. Paint containment (`contain: paint`, and computed `content` or `strict`) clips a protrusion even when `overflow-x` is `visible`. `contain: layout` does not. An ancestor with `display: contents` does not clip, including when it sets `contain: paint`. The finding is in the HTML report, JSON output, and the MCP `list_horizontal_overflow` tool. It does not change the exit code.
- Add `frontguard review`, which accepts failing, new, and missing shots one at a time. `--from` copies a downloaded CI report's PNGs byte for byte and exits 2 when the renderer fingerprint does not match. Bulk acceptance needs `--filter` or `--all`. Each acceptance prints an audit line. The command does not fetch origin. An accessibility failure refuses the write the same way `update-baselines` does.
- Optional ARIA, JSON, and Markdown snapshots can be stored next to a PNG and diffed as text. A mismatch is reported on its own. It does not change `comparisonMethod` from pixelmatch and does not pass or fail a pixel regression. axe-core remains the accessibility plugin. Text diff is not a gate.
- Add `frontguard ignores --older-than <days>`, which lists ignore rules whose `since` date is strictly older than that and the shots they cover. Shot coverage comes from configured routes. When routes are omitted, the command says coverage is unavailable and does not discover routes. The command does not remove a rule. The list follows one vendor account, not a consensus.
- Add `frontguard prune-baselines`, which removes tip shots the full config no longer declares and can drop `frontguard-baselines` history that is not a merge-base ancestor. The default is a dry run. A route filter or a shard refuses.
- Export CLI capture, compare, and baseline-write traces as OTLP/HTTP JSON when `OTEL_EXPORTER_OTLP_ENDPOINT` is set. Each span records a screenshot count and no URL, path, or image. This is separate from anonymous usage telemetry and from the cloud-api metrics exporter.
- Add frame stability convergence and spatial motion attribution (`waitForStability` / `--wait-for-stability`) that polls consecutive frames until subpixel convergence and pinpoints `motionClusters` when animations fail to settle.
- Add layout-preserving sensitive-DOM pixel and HTML snapshot redaction (`redactSensitive` / `--redact-sensitive`) across light DOM and open shadow roots for password, credit-card, OTP, and `[data-frontguard-redact]` elements.
- Add declarative pre-capture route interactions (`actions`: `click`, `hover`, `fill`, `press`, `waitForSelector`, `wait`), `waitForSelector`, and `colorScheme` (`light` | `dark`) emulation per route and globally.
- Add component-scoped `selector` capture, `redactSensitive`, and `waitForStable` options to `@frontguard/playwright` (`visualTest` and `expectVisual`).
- Add built-in offline CLI documentation (`frontguard guide [topic] [--json]`) and agent skill package (`skills/frontguard/`).

### Changed

- Compare with pixelmatch 8 (`@frontguard/cli` and `@frontguard/playwright`). The config `threshold` of `0.1` is still 10% of pixels. The pixelmatch color distance stays a separate `0.1`, and Playwright's per-pixel default of `0.2` is a third number. A 16×16 window with more than 64 differing pixels fails, so a compact text or icon edit fails while scattered speckle does not. A dimension mismatch is padded and then judged by that same gate.
- Pin Playwright to `1.64.1` and align the rendering images and browser test
  dependency. The Chromium upgrade comparison is recorded in
  [the dependency review](docs/reviews/dependency-cleanup-2026-10-20.md).

### Fixed

- Pin Storybook to 8.6.19 so the production dependency audit clears GHSA-f2ph-cmg5-wxc8.
- Refuse `frontguard update-baselines` when the accessibility plugin has `failOnViolation: true` and finds a violation at or above `impact`, or when an audit does not complete. The audit uses the same page URL, storage state, color scheme, viewport height, wait, and route actions as the capture. A Ladle or Histoire preview hosted under a directory is audited at that preview, not at the site root. A refused write is reported as not written and is not labeled accepted. The pixel status stays unchanged. A clean audit does not clear a pixel regression. An audit error on a compare run does not replace the pixel result.
- Text comparison keeps the pixel result when capture or browser startup fails, and still refuses a baseline write on update. Text is read in the shot's browser after the same freeze, seed, block, and story-ready steps as the PNG. A stored snapshot is compared after one newline normalization, including leading spaces. A mismatch includes a short excerpt. `prune-baselines` removes the `.aria.txt`, `.json`, and `.md` siblings with the PNG.
- Warn when a run's color scheme differs from the scheme stored on the baseline. The comparison still uses the same baseline file, and the warning does not change the exit code.
- Prevent pull-request CI completions from changing or replacing main failure
  alerts, including fork branches named `main`.
- Correct copied plugin, MCP, Playwright and monitoring documentation, warn
  about unknown accessibility options, and report clipboard failures honestly.
- Delete Daytona verification sandboxes through the SDK's supported API and
  preserve the filesystem receiver when uploading staged CSS.
- Fail closed on empty comparisons, render/storage/AI errors, rejected judge
  calls, stale CI baselines, and unpublished or diverged baseline state.
- Make baseline comparison read-only and require explicit update mode for all
  baseline writes.
- Repair the composite Action result contract, browser-version pinning, output
  mapping, artifacts, and update-only Git identity configuration.
- Reconcile public launch claims with the verified CLI-only product surface and
  keep AI classifications advisory so pass/fail exit codes remain deterministic.
- Resolve Next.js App Router route groups (`(group)`), parallel route slots
  (`@slot`), and Remix `_index` / nested route conventions during filesystem
  route discovery, and support Storybook 8 static parameter cache formats.
- Harden built-in plugins and CLI runtime: inject DOM measurement scripts in
  Perf Budgets, release temporary image buffers in the Figma plugin, wire Judge
  mode configuration into reporters, and batch Git orphan baseline commits with
  deterministic Git identity fallbacks.
- Synchronize Cloud API D1 schema and migrations, enforce monitor run foreign-key
  and SSRF protections, harden GitHub/Vercel/Slack webhook handlers, and attach
  custom-domain routes and HTTP security headers (`_headers`) to `apps/web`.
- Apply supply-chain security updates and align version-sync coverage across
  workspace packages and `SECURITY.md`.

### Packages in this version

- `@frontguard/cli@0.2.3`
- `@frontguard/playwright@0.2.3`
- `@frontguard/mcp@0.2.3`
- `create-frontguard-plugin@0.2.3`
- `@frontguard/netlify-plugin@0.2.3`

## [0.2.2] - 2026-06-21

### Fixed

- Keep the CLI config loader's optional dependencies in the published package.
- Ship workspace-local package READMEs and close remaining release metadata
  drift across the CLI, Playwright plugin, MCP server, plugin scaffold, and
  Netlify integration.

### Published packages

- `@frontguard/cli@0.2.2`
- `@frontguard/playwright@0.2.2`
- `@frontguard/mcp@0.2.2`
- `create-frontguard-plugin@0.2.2`
- `@frontguard/netlify-plugin@0.2.2`

## [0.2.1] - 2026-06-20

Production-close remediation release. npm `v0.2.0` predated remediation PRs
#73–#104; this patch republishes the five public npm packages with every
code-side fix from the adversarial-fresh production-close wave. No breaking
API changes — semver patch.

### Fixed

- **CLI config loader (PR#97)** — `frontguard.config.ts` / `.js` / `.mjs` /
  `.cjs` resolution no longer fails on valid ESM/CJS configs; env opt-outs
  override `telemetry.enabled` in config.
- **MCP server (PR#102)** — realpath-safe entry guard; stderr startup banner
  (stdio JSON-RPC only on stdout); `list_regressions` excludes `status=new`;
  `accept_baseline` requires run-scoped review confirmation; docs corrected
  for `npx -y @frontguard/mcp` init flow.
- **Storybook renderer (PR#96)** — Storybook 8.6 `finished` phase treated as
  ready; parameter discovery and `play()` ready-wait hardened.
- **Supply chain (PR#101)** — migrated to `@daytona/sdk`; cleared
  critical/high `npm audit` findings; added CI audit gate and Dependabot
  config.
- **Slack integration (PR#100)** — defense-in-depth SSRF guard on slash-command
  run URLs.
- **Netlify plugin detection** — reads the real cloud-api result shape
  (`status === 'failed' | 'regression' | 'changed'`), not the non-existent
  `run.results.changed` field.

### Changed

- **Docs & install surfaces (PR#98, PR#99, PR#103)** — bare `npx frontguard`
  replaced with scoped `@frontguard/cli` invocations across live doc surfaces;
  GitHub Action / marketplace doc residuals closed; canonical URLs, README
  links, and regression guards added.
- **Hosted-default mitigations (PR#95)** — removed false `api.frontguard.dev`
  defaults from MCP/Netlify/Slack/CLI; Pro CTA → waitlist `mailto:`; telemetry
  opt-in by default.
- **Marketing claims (PR#104)** — corrected Schema.org structured data and
  README/landing claims (fabricated ratings/stats removed).

### Published packages

- `@frontguard/cli@0.2.1`
- `@frontguard/playwright@0.2.1`
- `@frontguard/mcp@0.2.1`
- `create-frontguard-plugin@0.2.1`
- `@frontguard/netlify-plugin@0.2.1`

## [0.2.0] - 2026-06-17

The "ship it in public" release. Five npm packages went live at 0.2.0
(`@frontguard/cli`, `@frontguard/playwright`, `@frontguard/mcp`,
`@frontguard/netlify-plugin`, `create-frontguard-plugin`). Twenty PRs of
engineering work landed between 2026-06-14 and 2026-06-17 — full punch list
in [`docs/archive/launch-readiness.md`](./docs/archive/launch-readiness.md). Later adversarial
validation found that the Docker and hosted surfaces had not met their release
acceptance contracts; current status pages supersede those original claims.

### Added

- **`@frontguard/mcp` — MCP server for in-IDE agents.** New workspace
  published as `@frontguard/mcp`. Four tools (`list_regressions`,
  `get_suggested_fix`, `accept_baseline`, `recent_runs`) over an stdio MCP
  transport. Per-editor `mcp.json` snippets for Claude Code, Cursor, Copilot
  in `apps/docs/content/docs/integrations/mcp.mdx`.
- **Storybook integration** (CLI) — new `storybook: { url, stories?, exclude? }`
  config block enumerates stories from a running Storybook (8.x via
  `/index.json`, 7.x via `/stories.json`) and renders each via
  `/iframe.html?id=<id>&viewMode=story`. The Playwright renderer is now
  `play()`-aware: it polls `window.__STORYBOOK_PREVIEW__.storyRenders` for
  `phase === 'completed'` (or the SB7 `storyRendered` channel event) before
  capturing, so a story's post-interaction state is what ends up in the
  baseline. Per-story overrides flow through `parameters.frontguard.{viewports,
  threshold, ignore, skip}`. `frontguard init` auto-detects
  `.storybook/main.*` and scaffolds a Storybook-aware config (use
  `--no-storybook` to opt out, `--storybook` / `--storybook-url` to force).
  Ships with a runnable Storybook 8 fixture at
  `packages/cli/__fixtures__/storybook/` (two component stories, one with a
  `play()` function) and a 500-line integration doc at
  `apps/docs/content/docs/integrations/storybook.mdx`.
- **Dockerised renderer source** — pinned Chromium / Firefox / WebKit
  environment at `packages/cli/docker/` + a
  `--docker` CLI flag + 274-line `apps/docs/content/docs/cross-os-rendering.mdx`.
  It was intended to reduce host-OS rendering drift; image publication and
  measured cross-host equivalence were not established by this release.
- **Daytona fix-verification snapshot** — `scripts/build-daytona-snapshot.ts`
  publishes the `frontguard-playwright-v1` Daytona snapshot built on the
  Docker image above, and `frontguard-render` is now a real bin shipped with
  `@frontguard/cli` that the sandbox shells to. `verifyFix` falls back to
  the local sandbox transparently when `DAYTONA_API_KEY` is unset.
- **OpenTelemetry export** (cloud-api) — run completions emit OTLP/HTTP metrics
  (`frontguard.runs`, `comparisons`, `regressions`, `warnings`, `run.duration`)
  to a configurable `OTEL_EXPORTER_OTLP_ENDPOINT`. Implemented as plain
  OTLP/HTTP over `fetch` (no `@opentelemetry/*` SDK) so it runs on Cloudflare
  Workers; no-op when unset, best-effort so it never breaks a run.
- **Native Slack app** (`integrations/slack-app`) — OAuth v2 install persists
  per-team bot tokens in Cloudflare Workers KV (no more "real deployment
  persists tokens" stub). `/frontguard status <url>` actually enqueues a run
  against the cloud-api and posts the result in-channel via `response_url`
  when complete. Slack manifest points at `slack.frontguard.dev`.
- **Real GitHub App preview-URL detection** — listens for `commit_status`
  (Vercel) and `deployment_status` (Netlify / Cloudflare Pages) events,
  forwards the actual preview deploy URL to the cloud-api instead of
  `pull_request.html_url`. Bootstrap PR config now imports from
  `@frontguard/cli`. CI examples reference the `@v1`-tagged action.
- **Vercel integration accepts custom-domain previews** — `*.vercel.app` lock
  removed; any preview hostname for a project the user has authorised via
  Vercel OAuth is accepted. SSRF defences (private/loopback/link-local/
  cloud-metadata IPs) are always on. `manifest.yml` ready for Vercel
  Integration Marketplace.
- **Run-over-run performance regressions** — the perf-budgets plugin can now
  persist each run's metrics (`trackRegressions`) and flag any metric (LCP,
  CLS, TTFB, page weight) that degraded beyond `regressionThreshold` since
  the last run. Regressions surface on `RunResult.perf[].regressions`, inline
  with the visual diff and in a summary table across console/HTML/PR reports.
- **Accessibility-aware AI analysis** — when the accessibility plugin is
  active, axe-core violations for a route × viewport are fused into the AI
  analysis prompt so the model can correlate a visual change with a known
  a11y issue.
- **Cloud dashboard polish** — per-monitor history view with sortable/
  filterable timeline; Argos-style flake-score badge (0–100); side-by-side
  baseline / current / diff viewer with pixel-overlay ↔ heatmap toggle and
  `A`/`R`/`I`/`←/→` keyboard shortcuts; bulk-approve gesture; drag-paint
  ignore-region masks; R2-backed trace / DOM / console attachments per
  regression; spend-cap header bar with 80% / 95% Resend alerts (idempotent
  per tier per month).
- **Self-host story** — multi-stage `packages/cloud-api/Dockerfile` +
  `docker-compose.yml` (Miniflare for Workers + SQLite for D1 +
  local-disk for R2); 472-line `apps/docs/content/docs/self-host.mdx`
  covering Fly.io / AWS / GCP / k8s recipes, HTTPS via Traefik, trade-offs
  vs hosted, privacy / data flows.
- **`scripts/release.sh` release orchestrator** — single source of truth for
  the release flow. Idempotent, `--dry-run` safe (no `NPM_TOKEN` required),
  forces scoped packages public after publish (overrides org defaults that
  silently restrict), emits the marketplace submission checklist as part of
  the run. `.github/workflows/release.yml` runs it on `v*` tag push with
  provenance signing in CI.
- **`vs Argos` comparison + Lost Pixel sunset migration** — 495-line
  `apps/docs/content/docs/comparisons/frontguard-vs-argos.mdx` sourced from
  the v0.2 competitive research (no-AI positioning, MIT licence, cost
  comparison at 5K / 35K / 100K snapshots, migration recipe). Lost Pixel
  migration guide rewritten for the 2026-04-22 Figma acqui-hire reality.

### Changed

- **Cloud-api unified.** The deployed `Math.random()` diff shim
  (`app/src/index.js`) is gone. The Hono source-of-truth at
  `packages/cloud-api/src/` is the only entry; Workers env bindings replace
  every `process.env` / `process.on`. `wrangler.toml` declares
  `api.frontguard.dev/*` so the worker binds the moment the domain moves to
  Cloudflare. `/health` sources its version from `package.json` (no more
  hardcoded `0.1.0`). Stripe webhook now refuses all events when
  `STRIPE_WEBHOOK_SECRET` is unset (returns 503) and verifies signatures
  when set — previously any unauthenticated POST could flip any team to
  `business`.
- **Single canonical npm package name everywhere.** `@frontguard/cli` is
  the published CLI; every install snippet (landing, docs, CI templates,
  generated `init` config, GitHub Action, Daytona snapshot builder, Netlify
  plugin README) now references it. Nine+ places previously referenced a
  non-existent bare `frontguard`.
- **Single env-var convention** — `FRONTGUARD_OPENAI_KEY` /
  `FRONTGUARD_ANTHROPIC_KEY`. Doctor and the runtime agree; CI templates
  emit the same. Previously the doctor checked `OPENAI_API_KEY` /
  `ANTHROPIC_API_KEY` while `ai-vision.ts` read `FRONTGUARD_*_KEY`, so
  "AI configured" and "AI disabled" were both lying half the time.
- **Landing rebuilt** — positioning-led hero with inline live demo GIF,
  Problem / How-it-works / Features / vs Percy & Chromatic & Argos /
  QuickStart (3 tabs, all `@frontguard/cli`) / Validation / Pricing / 8Q FAQ
  / Footer. Stripped every fabricated stat (87%/94% accuracy,
  `aggregateRating`, "2,000 weekly downloads", made-up author bio,
  `@anthropicdev` X handle, `© 2025`).
- **Docs reconciled.** Every "N tests / N source files / N KB bundle"
  number now sources from `scripts/stats.ts` at build time (no more frozen
  numbers in prose). Canonical positioning sentence — "AI-powered frontend
  visual regression testing for web teams — detect, understand, and fix
  visual bugs before they ship to production." — appears verbatim in
  README + docs index + landing hero. Every plugin guide imports from
  `@frontguard/cli/plugins` with real export names.

### Fixed

- **Pipeline bails with one clear error when the base URL is unreachable.**
  Previously discovery would fail with ECONNREFUSED, fall back to `/`, and
  render anyway — producing four stacked ECONNREFUSEDs per run. Now bails
  with one clear `UnreachableBaseUrlError` and exit code 2.
- **Generated `init` config TypeScript-compiles on first build.** The
  generated `frontguard.config.ts` previously imported
  `FrontguardConfig` from a bare `frontguard` package that doesn't exist;
  now imports from `@frontguard/cli`.
- **Netlify plugin actually detects failing runs.** Previously inspected
  `run.results.changed` (a field the cloud-api never returns) so every
  build was marked green. Now reads the real shape
  (`run.results[].status === 'failed' | 'regression' | 'changed'`).
- **Demo GIF rendered.** The README/landing demo GIF is now a clean
  recording showing 7 green doctor checks, real `init` output, and a full
  `run` with AI classification + sandbox-verified fix. Previous GIF was
  unrendered ("the tape exists, the GIF doesn't") and the landing fell
  back to a static terminal mock.

### Validation

- **First real harness run on 2026-06-16** against 5 OSS targets. 2 booted
  end-to-end (tailwind-dashboard, chakra-ui-docs) with 43 recheck routes
  measured: **0 pixel-only false positives → 0.0% FP rate**, well inside
  the `< 15%` launch gate. 3 honest skip reasons documented in
  `validation/results/skip-notes.json`. AI accuracy still gated on an AI
  provider key being present in the run env. Methodology +
  reproduction recipe in [`validation/results-v0.2.md`](./validation/results-v0.2.md).

## [0.2.0-rc] - 2026-06-03

The "earn trust" release-candidate cut. Never published to npm; folded into
the 2026-06-17 `0.2.0` ship above. The work introduced in this draft:

- The core engine joined by an AI auto-fix moat, a cloud platform,
  production monitoring, and a full integration surface.

### Added

- **`frontguard doctor`** — environment diagnostics for sources of
  non-determinism (Node, Playwright/Chromium versions, browser availability,
  config validity, git state)
- **`frontguard monitor`** — live production URL monitoring with `--once`,
  `--watch`/`--interval` daemon polling, `--history` inspection, and webhook alerts
- **Per-route overrides** — `routes` entries may be objects with per-route
  `threshold`, `ignore`, and `viewport`
- **PR thumbnail grid** — PR comments embed before/after/diff thumbnails, backed
  by a 4-backend image-upload layer (Cloudflare R2, AWS S3, GitHub Actions
  artifacts, local) configured via `imageUpload`
- **AI fix generation + sandbox verification** — `generateFixes` produces minimal
  CSS patches; `verifyFixes` applies them in a sandbox (`fixSandbox: 'local' | 'daytona'`),
  re-renders, and re-compares against baseline, marking verified fixes distinctly
- **Fix-pattern database** — `better-sqlite3`-backed store with `accept-fix`,
  `reject-fix`, and `export-patterns` commands; the pipeline reuses patterns
  accepted ≥3 times before calling the AI
- **Accessibility audits** — axe-core plugin running in the same render pass,
  reporting WCAG violations (contrast, alt text, target size, focus, heading
  order) in console, HTML, and PR reports; optional `failOnViolation`
- **Performance budgets + visual correlation** — perf-budgets plugin collects
  LCP/CLS/TTFB/page-weight/requests; budget violations are surfaced on
  `RunResult.perf` and **correlated inline with the visual diff for the same route**
- **Third-party script monitoring** — new plugin inventories `<script src>`
  origins per page and reports third-party origins added/removed since the
  previous run (`RunResult.thirdPartyScripts`)
- **PagerDuty alerts** — cloud monitors deliver to PagerDuty (Events API v2)
  alongside Slack and email, with fingerprint-based deduplication and snooze
- **Cloud platform** (`packages/cloud-api`) — Hono service with run submission,
  status, reports, baseline approval, usage metering; Cloudflare D1 persistence
  and R2 screenshot storage; GitHub OAuth + hashed API keys + rate limiting
- **Production monitoring scheduler** — Cloudflare Workers Cron trigger runs due
  monitors on cadence, retries, prunes history per plan, and meters usage
- **Teams & billing** — multi-tenant teams with roles, invitations, baseline
  approvals, and an activity feed; Stripe billing with per-plan limits/gates
- **Integrations** — real Vercel OAuth app (webhook-driven preview runs), Netlify
  Build Plugin, and GitHub App (signature verification, Check Runs, install flow)
- **Judge mode** — model-as-judge verdicts on a run
- **Docs** — new guides for AI fixes, accessibility, performance budgets,
  third-party scripts, production monitoring, and the cloud API; configuration
  reference extended with per-route overrides and image upload

### Changed

- **Documentation site** migrated from VitePress to Fumadocs (Next.js + MDX)
- **Reporters** (console, HTML, PR, JSON) now render accessibility, performance,
  and third-party-script sections in addition to visual diffs
- Version bumped to **0.2.0**

### Fixed

- **`freezeTime`** now actually freezes the clock during rendering

## [0.1.0] - 2026-01-01

### Added

- **CLI** — `frontguard init` and `frontguard run` commands with proper flow control (no `process.exit()`, return exit codes)
- **Route discovery** — auto-crawl, filesystem detection (Next.js, Nuxt, SvelteKit, Astro, Remix), and manual configuration
- **Multi-browser capture** — Chromium, Firefox, and WebKit via Playwright with configurable viewport height
- **Visual comparison** — pixel-level diffing via pixelmatch with configurable thresholds, standardized 0–100 diff percentage
- **AI analysis** — BYOK support for OpenAI and Anthropic vision models with unified 0–1 confidence scale
- **Smart rendering** — dependency graph for selective page re-rendering with batched `Promise.allSettled` concurrency
- **Git baselines** — orphan branch storage for baseline screenshots with worktree-based implementation
- **GitHub Action** — `frontguard@v1` for CI integration
- **Preview URL detection** — auto-detect Vercel, Netlify, Cloudflare Pages, Railway, and Render
- **PR comments** — automatic diff reports posted to pull requests (broken image placeholders fixed)
- **Multiple viewports** — responsive regression testing at configurable sizes
- **Animation handling** — automatic CSS injection to disable transitions
- **Auth support** — cookie-based and header-based authentication for protected pages
- **Ignore regions** — mask dynamic content via CSS selectors or pixel coordinates
- **Plugin architecture** — 6 lifecycle hooks (`beforeDiscover`, `afterDiscover`, `afterRender`, `afterCompare`, `afterRun`, `onError`) with error isolation and ordering
- **Figma plugin** — design-to-code comparison with Figma API integration, design token extraction
- **Performance budgets plugin** — bundle size checks, LCP/FID/CLS thresholds, budget violation reporting
- **Monitoring plugin** — production visual monitoring with uptime checks, latency tracking, alerting
- **Validation framework** — synthetic (10 cases) and real-world PR validation scripts for AI accuracy benchmarking
- **Documentation site** — VitePress with 10 pages covering setup, configuration, plugins, and API

### Security

- **Shell injection prevention** — all `execSync`/`execFile` calls use parameterized arguments, no string interpolation
- **Path traversal guards** — route paths and filenames sanitized before filesystem access
- **API key redaction** — `redact()` utility strips keys from logs, URLs, and nested objects (12 tests)
- **XSS protection** — `escapeHtml()` applied consistently to all user content in HTML reports
- **No module-level side effects** — CLI wrapped in `main()` function, `program.parseAsync()` called from bin entry only

### Performance & Memory

- **Injectable storage** — `BaselineStorage` accepted via config parameter for pipeline stage isolation
- **Concurrent comparison** — batched `Promise.allSettled` with configurable concurrency for pixel diff stage
- **Concurrent AI analysis** — `Promise.allSettled` with concurrency limit (3) for AI analysis stage
- **Buffer release** — screenshot buffers released after HTML report writes, not held for pipeline lifetime
- **Browser pool reuse** — cached Playwright browser launches across rendering calls
- **Playwright lazy import** — module-level cache variable for crawler's Playwright import
- **AI image downscaling** — `downscaleForAI()` resizes screenshots to ≤800px wide before API calls

### Testing

- **395 tests** across 26 test files covering 27 source files
- **AI vision tests** — 31 tests with mocked fetch for API calls, retries, JSON parsing, error handling
- **Crawler tests** — 27 tests for BFS crawl, canonicalization, depth/route limits, filtering
- **Playwright tests** — 20 tests for screenshot capture, viewport handling, ignore rules
- **Plugin tests** — 62 tests across 3 plugins (perf-budgets 19, figma 17, monitor 11, core 15)
- **Reporter tests** — 48 tests across 4 reporters (console 15, html 12, github-pr 12, json 9)
- **Storage tests** — 17 tests for git-orphan init, read/write, worktree cleanup, sanitization
- **Utility tests** — 43 tests across 4 utils (redact 12, preview-url 12, logger 12, retry 7)
- **E2E pipeline tests** — 5 integration tests for full discover → render → diff → report pipeline

### Fixed

- **Dirty working tree guard** — `git status --porcelain` check before orphan branch creation
- **Worktree implementation** — `createOrphanViaWorktree()` rewritten to use `git worktree add/remove` properly
- **Dead code removal** — dead `reflog` try/catch removed from git-orphan
- **Config schema** — `discover.startUrl` changed to `z.string().min(1)` to accept paths
- **Remote existence check** — `git remote get-url origin` fast-check before diff operations
- **Route deduplication** — extracted `discoverOrFallback()` shared function
- **HTML report images** — eliminated base64 embedding, images written as separate PNGs with relative refs
