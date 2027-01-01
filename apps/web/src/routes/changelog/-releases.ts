import { NPM_IS_BEHIND, PUBLISHED_VERSION } from '../../lib/release'

export interface Release {
  version: string
  /** Left out until the version is on npm. */
  date?: string
  title: string
  summary: string
  groups: { name: string; items: Change[] }[]
}

/** What changed, then what that means for you. Text between backticks is code. */
type Change = readonly [change: string, detail: string]

export const RELEASES: Release[] = [
  {
    version: '0.3.0',
    date: NPM_IS_BEHIND ? undefined : '2026-12-19',
    title: 'Look at a change, then approve it',
    summary:
      'The report is now a place to go through changes one by one. Frontguard also got stricter: a small spot that breaks fails the run, and so does a page nobody has approved yet.',
    groups: [
      {
        name: 'Before you upgrade',
        items: [
          ['You need Node.js 22.', 'Node.js 20 no longer gets security fixes.'],
          [
            'Your GitHub workflow needs replacing.',
            'The one that 0.2.2 wrote uses Node.js 20 and never got your baselines, so it passed without comparing anything. Delete `frontguard.yml` in `.github/workflows` and run `frontguard init --ci` again.',
          ],
          [
            'Small changes fail.',
            'A page also fails when more than 64 pixels change in one 16×16 square, even if the page as a whole is under your limit. Pages that used to pass with a warning may fail now.',
          ],
          [
            'New pages fail until you approve them.',
            'Before, they were only listed as new, and the run passed. In CI, the Playwright plugin now fails without a baseline too.',
          ],
          [
            'The Playwright plugin needs new baselines.',
            'They have new names, with the test file, the test and the operating system in them. Before you upgrade, check that your tests pass. Then run them once with `FRONTGUARD_UPDATE=1` on each system, and delete the old files. Until then those tests fail and say so.',
          ],
          [
            'Saving baselines needs a flag.',
            'Run `frontguard update-baselines --confirm-baselines`. Without the flag nothing is saved.',
          ],
          [
            '`--threshold` is a fraction.',
            '`--threshold 0.01` is 1%, the same as in the config. If a script says `--threshold 1` and means 1%, change it: that is 100%, and always was, although the help said "percentage". Values above 1 still count as percentages, with a warning.',
          ],
          [
            '`list_regressions` in the MCP server has a new format.',
            'It returns 25 regressions at a time, and the details of the run once, at the top.',
          ],
        ],
      },
      {
        name: 'Added',
        items: [
          [
            'A report you can work through.',
            'It opens on the first change that needs a decision, names the element, and shows both versions side by side, as a split, on top of each other or as a pixel diff. At the end it gives you the command that approves what you accepted.',
          ],
          [
            '`frontguard review`',
            'approves pages one at a time, also from the report of a CI run, so a baseline can come from the same machine that compares it.',
          ],
          [
            'Ways to hold a page still.',
            '`waitForStability`, `waitForSelector`, `seedRandom` and `blockUrls`. Clicks, typing and other `actions` run before the screenshot.',
          ],
          [
            'More versions of a page.',
            'Check it in dark mode, with reduced motion, in another language or in another time zone, each with its own baseline.',
          ],
          ['Hidden passwords and card numbers.', '`redactSensitive` covers them before the screenshot is taken.'],
          [
            'Pages that scroll sideways.',
            'The report lists the elements that stick out of the page. They do not fail a run.',
          ],
          ['Ladle and Histoire,', 'next to Storybook.'],
          ['Gemini, and a limit for model calls.', '`ai.maxCalls` sets how many one run may make.'],
          ['Local reports in the MCP server.', 'A coding agent can read your last run without a Cloud API.'],
          [
            'Three more commands.',
            '`guide` shows the docs in your terminal, `ignores` finds ignore rules you may no longer need, and `prune-baselines` removes pictures of pages that are gone.',
          ],
        ],
      },
      {
        name: 'Changed',
        items: [
          [
            'Shorter terminal output.',
            'One summary says which element changed and how far it is over the limit, and ends with the command to run next.',
          ],
          [
            'Clearer errors.',
            'No installed browser, or an app that is not running, gives one message with a way to fix it, not one for every page and width.',
          ],
        ],
      },
      {
        name: 'Fixed',
        items: [
          [
            '`frontguard monitor` finds its baselines.',
            'It passed without comparing anything. It also writes a report now.',
          ],
          [
            'Addresses that end in a slash',
            'find the baseline they saved. They used to be new on every run.',
          ],
        ],
      },
    ],
  },
  {
    version: '0.2.2',
    date: '2026-06-21',
    title: 'Everything in the package',
    summary: 'The published CLI was missing packages it needs to read a config file.',
    groups: [
      {
        name: 'Fixed',
        items: [
          ['Config files load after a fresh install.', ''],
          ['All five packages have their own README on npm.', ''],
        ],
      },
    ],
  },
  {
    version: '0.2.1',
    date: '2026-06-20',
    title: 'Fixes for the first public release',
    summary: 'All five packages again, with the problems of 0.2.0 taken care of.',
    groups: [
      {
        name: 'Fixed',
        items: [
          ['Config files', 'ending in `.ts`, `.js`, `.mjs` and `.cjs` load.'],
          ['The MCP server', 'starts in editors, and no longer mixes its own messages into the results.'],
          ['Storybook 8.6', 'stories are recognized as loaded.'],
          ['Turning telemetry off', 'with an environment variable wins over the config.'],
          ['The Netlify plugin', 'notices failed runs.'],
        ],
      },
      {
        name: 'Security',
        items: [
          ['Dependencies', 'with known high and critical problems were replaced.'],
          ['The Slack app', 'checks the addresses it is asked to open.'],
        ],
      },
    ],
  },
  {
    version: '0.2.0',
    date: '2026-06-17',
    title: 'Storybook, monitoring and suggested fixes',
    summary:
      'The first release of all five packages. It also added the source of the hosted service and its integrations, which are still not ready to use.',
    groups: [
      {
        name: 'Added',
        items: [
          ['Storybook.', 'Every story is checked, after its `play` function has run.'],
          [
            'Suggested fixes.',
            'A model can propose a small CSS change. Frontguard tries it and compares the page again. A fix you accepted three times is used again without asking the model.',
          ],
          ['`frontguard monitor`', 'watches the pages of a live site.'],
          ['`frontguard doctor`', 'finds things that make screenshots differ from run to run.'],
          ['More checks on the same pages.', 'Accessibility, load times and third-party scripts.'],
          ['Settings for single pages.', 'Threshold, ignored areas and widths.'],
          ['An MCP server', 'for coding agents.'],
        ],
      },
      {
        name: 'Fixed',
        items: [['`freezeTime`', 'really stops the clock.']],
      },
    ],
  },
  {
    version: '0.1.0',
    date: '2026-01-01',
    title: 'The first version',
    summary:
      'It finds your pages, takes screenshots of them, and compares those with the ones in your git repository.',
    groups: [
      {
        name: 'Added',
        items: [
          ['`frontguard init` and `frontguard run`.', ''],
          ['Pages found for you,', 'by following links and by reading Next.js, Nuxt, SvelteKit, Astro and Remix projects.'],
          ['Chromium, Firefox and WebKit', 'at the widths you choose.'],
          ['Comparison pixel by pixel,', 'with areas you can ignore.'],
          ['Baselines in your git repository,', 'on a branch of their own.'],
          ['An optional AI review', 'with your own OpenAI or Anthropic key.'],
          ['Plugins,', 'with Figma, performance budgets and monitoring to start with.'],
        ],
      },
    ],
  },
]

/** Where a version stands on npm, if there is something to say about it. */
export function releaseStatus({ version, date }: Release) {
  if (version === PUBLISHED_VERSION) return 'Latest on npm'
  return date ? undefined : 'Not on npm yet'
}
