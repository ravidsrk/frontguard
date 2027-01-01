// The docs, in the order of the sidebar. An article's section is its group there.

import { highlightCode, terminalHtml } from './code'
import { NPM_IS_BEHIND, PUBLISHED_VERSION, SITE_VERSION } from './release'
import { SAMPLE_RUN, type TerminalPiece } from './sample-run'

export type Article = {
  id: string
  /** Its name in the sidebar. */
  label: string
  section: string
  /** For search engines: the first paragraph as plain text, or an entry of DESCRIPTIONS. */
  summary: string
  /** The headings, for the list of what is on the page. */
  toc: string[]
  html: string
}

export function slugifyHeading(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
}

export const plainText = (html: string) =>
  html
    .replace(/<[^>]+>/g, '')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')

const h2 = (text: string) => `<h2 id="${slugifyHeading(text)}">${text}</h2>`

const h3 = (text: string) => `<h3>${text}</h3>`

const lead = (text: string) => `<p class="fg-lead">${text}</p>`

const p = (text: string) => `<p>${text}</p>`

/** Code in a sentence. Words with a hyphen, such as --ci, are not split over two lines. */
const ic = (text: string) =>
  `<code>${text.replace(/[^\s<>]*-[^\s<>]*/g, '<span class="fg-nowrap">$&</span>')}</code>`

/** Keeps what follows such a word next to it: a full stop must not stand alone at the start of a line. */
const keepPunctuation = (html: string) =>
  html.replace(/<span class="fg-nowrap">([^<]*)<\/span><\/code>([.,;:!?)]+)/g, '</code><span class="fg-nowrap"><code>$1</code>$2</span>')
    .replaceAll('<code></code>', '')

const a = (href: string, text: string) => `<a href="${href}">${text}</a>`

const list = (items: string[]) => `<ul>${items.map((item) => `<li>${item}</li>`).join('')}</ul>`

const steps = (items: { title: string; body: string }[]) =>
  `<ol class="fg-doc-steps">${items.map((item) => `<li><strong>${item.title}</strong> ${item.body}</li>`).join('')}</ol>`

/** Places to go next. */
const links = (items: { title: string; text: string; href: string }[]) =>
  `<ul class="fg-doc-links">${items.map((item) => `<li>${a(item.href, item.title)}<p>${item.text}</p></li>`).join('')}</ul>`

/** In a table with long names, it can break after the slash. */
const packageName = (name: string) => ic(`@frontguard/${name}`).replace('/', '/<wbr>')

/** Something to know before relying on a page. */
const note = (title: string, body: string) =>
  `<div class="fg-note"><p><strong>${title}</strong> ${body}</p></div>`

/** What to do differently with the version on npm. Empty once npm has the version these pages describe. */
const npmNote = (text: string) =>
  NPM_IS_BEHIND
    ? note(
        `npm still has ${PUBLISHED_VERSION}.`,
        `These docs describe ${SITE_VERSION}. ${text} ${a('/docs/installation#if-you-use-the-npm-version', 'All differences')}`,
      )
    : ''

/** These pages describe a version that gets the baselines itself. The one on npm needs a step for it. */
const npmFetch = (before: string) =>
  NPM_IS_BEHIND ? `${before}git fetch origin frontguard-baselines:frontguard-baselines\n` : ''

/** A file or commands. The docs page adds a copy button to the title bar. */
const code = (title: string, body: string) =>
  `<figure class="fg-code"><figcaption class="fg-code-head"><span>${title.replaceAll('/', '/<wbr>')}</span></figcaption><pre tabindex="0">${highlightCode(body)}</pre></figure>`

/** What a command printed. */
const output = (title: string, html: string) =>
  `<figure class="fg-code fg-term"><figcaption class="fg-code-head"><span>${title}</span></figcaption><pre tabindex="0">${html}</pre></figure>`

const plainOutput = (lines: string[]) => terminalHtml(lines.map((line): TerminalPiece[] => [[line]]))

/** On a phone the cells of a row stack, so a cell can carry the name of its column. */
const tableHtml = (headers: string[], rows: string[][], isLabelled: (column: number) => boolean, name = 'fg-table') =>
  `<div class="${name}"><table><thead><tr>${headers.map((header) => (header ? `<th scope="col">${header}</th>` : '<td></td>')).join('')}</tr></thead><tbody>${rows
    .map(
      (cells) =>
        `<tr>${cells.map((cell, column) => `<td${isLabelled(column) ? ` data-label="${headers[column]}"` : ''}>${cell}</td>`).join('')}</tr>`,
    )
    .join('')}</tbody></table></div>`

const table = (headers: string[], rows: string[][]) =>
  tableHtml(headers, rows, (column) => column > 0 && headers.length > 2)

/** A table of names to type, such as options, with a description in the last column. */
const reference = (headers: string[], rows: string[][]) =>
  tableHtml(
    headers,
    rows.map(([name, ...cells]) => [ic(name), ...cells]),
    (column) => column > 0 && column < headers.length - 1,
    `fg-table fg-table-${headers.length}`,
  )

/** The same, with the type of each value in the second column. */
const typed = (headers: string[], rows: string[][]) =>
  reference(
    headers,
    rows.map(([name, type, ...cells]) => [name, ic(type), ...cells]),
  )

/** For articles whose first paragraph is too long or too short for a search result, which shows about 160 characters. */
const DESCRIPTIONS: Partial<Record<string, string>> = {
  index: 'Set up Frontguard, approve your pages, and catch visual changes on your machine, in Playwright tests and in CI. Every command and setting, with examples.',
  'cli/index': 'What frontguard run does: it finds your pages, takes a screenshot at every width, compares each with its baseline and writes a report.',
  'cli/environment': 'The environment variables of Frontguard: keys for a model, the command line, the Playwright plugin, the MCP server and usage events.',
  'playwright/setup': 'Install the Frontguard plugin for Playwright, compare one page in a test, and commit the picture it saves as the baseline.',
  'playwright/api': 'All options and result fields of visualTest, the Frontguard plugin for Playwright, with their types and defaults.',
  'guides/ai-analysis': 'Let a model describe each change in a sentence or two. It is off until you add your own key, and it never changes whether a run passes.',
  'guides/performance-budgets': 'A plugin that reads how long a page took to load and how much it loaded, and tells you when a page goes over your limits.',
  'guides/third-party-scripts': 'A plugin that lists the sites your pages load scripts from, and tells you what was added or removed since the last run.',
  'guides/figma-and-text': 'Two plugins that come with the CLI: one compares pages with their Figma designs, the other notices when the text of a page changes.',
  'guides/production-monitoring': 'frontguard monitor opens a live address, compares it with a baseline and tells you when it drifts. Run it by hand, from cron or from CI.',
  'guides/custom-plugins': 'A plugin is an object with functions that Frontguard calls at fixed moments in a run, so you can change what it checks or use the result.',
  'comparisons/frontguard-vs-argos': 'Both are open source. Argos is a review service your CI uploads screenshots to. Frontguard is a command that keeps everything in your repository.',
  'comparisons/frontguard-vs-percy': 'Percy draws your pages in its cloud and gives your team a place to approve them. Frontguard takes the screenshots on your own machine.',
  'cross-os-rendering': 'macOS and Linux draw text differently, so a baseline from your Mac may not match your CI. How a Linux container is meant to solve that.',
  'self-host': 'You do not need a server for Frontguard. This page is about hosting the optional Cloud API, which is not a supported path yet.',
}

const makeArticle = (id: string, label: string, section: string, body: string, title = label): Article => ({
  id,
  label,
  section,
  summary: DESCRIPTIONS[id] ?? plainText(body.match(/<p class="fg-lead">([\s\S]*?)<\/p>/)?.[1] ?? label),
  toc: [...body.matchAll(/<h2 [^>]*>([\s\S]*?)<\/h2>/g)].map((match) => plainText(match[1])),
  html: keepPunctuation(`<h1>${title}</h1>${body}`),
})

const exitCodes = table(
  ['Exit code', 'What it means'],
  [
    ['0', 'Every page matches its baseline, or changed too little to fail.'],
    ['1', `Something regressed, a page has no baseline yet, or a performance budget with ${ic('failOnBudgetExceeded')} was exceeded.`],
    ['2', `The check itself could not run, or the accessibility plugin with ${ic('failOnViolation')} found a problem. Read the message, fix that and run it again.`],
  ],
)

/** The options and result of visualTest. npm has the first list of each, and the rest from ${SITE_VERSION} on. */
const PLAYWRIGHT_FREEZE_TIME = NPM_IS_BEHIND
  ? [
      'freezeTime',
      'boolean | number',
      'false',
      `Stops the clock when the picture is taken. ${ic('true')} is January 1, 1970. A number is milliseconds since then.`,
    ]
  : [
      'freezeTime',
      'boolean | number | string',
      'false',
      `Stops the clock when the picture is taken. ${ic('true')} is January 1, 2024. Also takes a date or milliseconds.`,
    ]

const PLAYWRIGHT_AI = [
  'ai',
  NPM_IS_BEHIND
    ? "boolean | { provider: 'openai' | 'anthropic', model?: string }"
    : "boolean | { provider: 'openai' | 'anthropic' | 'gemini', model?, baseUrl?, maxOutputTokens?, timeoutMs?, allowFallback? }",
  'false',
  'Asks a model to describe a failed comparison. Needs your own key.',
]

const PLAYWRIGHT_OPTIONS = [
  ['threshold', 'number', '0.01', 'How much of the picture may differ. 0.01 is 1% of its pixels.'],
  ['fullPage', 'boolean', 'true', 'Takes the whole page, not only the part in view.'],
  PLAYWRIGHT_FREEZE_TIME,
  ['mask', 'string[]', 'none', 'Selectors of elements to hide.'],
  ['maskRegions', '{ x, y, width, height }[]', 'none', 'Rectangles to cover.'],
  PLAYWRIGHT_AI,
  ['baselineDir', 'string', '__visual_baselines__', 'Where the baseline, current, and diff PNGs go.'],
  ['update', 'boolean', 'false', `Replaces the baseline. ${ic('FRONTGUARD_UPDATE=1')} does the same for a whole run.`],
]

const PLAYWRIGHT_NEW_OPTIONS = [
  ['selector', 'string', 'none', `Takes a picture of one element. ${ic('fullPage')} is ignored then.`],
  [
    'waitForStable',
    'boolean | { maxAttempts, intervalMs }',
    'false',
    'Retakes the picture until two in a row match. Tries 3 times, 80 ms apart.',
  ],
  [
    'redactSensitive',
    'boolean | string[]',
    'false',
    `Covers passwords, card fields, one-time codes and elements marked ${ic('data-sensitive')} or ${ic('data-frontguard-redact')}.`,
  ],
  ['seedRandom', 'boolean | number', 'off', `Makes ${ic('Math.random()')} repeatable from when the picture is taken. Numbers that the page used while it loaded stay as they are. ${ic('true')} uses the seed 42.`],
  ['blockUrls', 'string[]', 'none', 'Blocks matching requests while the picture is taken.'],
  [
    'restoreAfter',
    'boolean',
    'false',
    `Lets the clock and ${ic('Math.random()')} go on after the picture, for a test that continues.`,
  ],
  [
    'captureAriaSnapshot',
    'boolean',
    'false',
    `Also saves and compares the accessibility tree as text. What is typed into form fields is in it: set ${ic('redactSensitive')} if a page shows a password. It finds fields by their type, ${ic('autocomplete')} or name: mark others with ${ic('data-sensitive')}. A difference does not change ${ic('passed')}.`,
  ],
  [
    'textSnapshot',
    '{ json?, markdown? }',
    'off',
    `Also saves and compares the text of these selectors. A difference does not change ${ic('passed')}.`,
  ],
]

const PLAYWRIGHT_RESULT = [
  ['passed', 'boolean', 'Whether the picture is within the threshold, or a new baseline was saved.'],
  ['diffPercentage', 'number', 'How much differs, from 0 to 1. 0.015 is 1.5%.'],
  ['ssim', 'number | undefined', 'How alike the two look. 1 is identical.'],
  ['isNewBaseline', 'boolean', 'Whether there was no baseline and one was saved.'],
  ['baselinePath', 'string', 'The approved picture.'],
  ['currentPath', 'string', 'The new picture.'],
  ['diffPath', 'string | undefined', 'The picture of the changed pixels, if there are any.'],
  [
    'ai',
    '{ classification, severity, explanation } | undefined',
    'What the model said, if you asked it and something differed.',
  ],
]

const PLAYWRIGHT_NEW_RESULT = [
  ['windowMax', 'number | undefined', 'The most changed pixels in any 16×16 square.'],
  [
    'ssimOverride',
    'boolean | undefined',
    'Whether it was over the limit and passed because the shapes are the same and no color changed clearly.',
  ],
  ['message', 'string | undefined', 'Why it did not pass.'],
  ['missingBaseline', 'boolean | undefined', 'Whether it failed in CI because there was no baseline.'],
  [
    'clusters',
    'PlaywrightDiffCluster[] | undefined',
    'The changed areas: position, size, changed pixels and the element, if known.',
  ],
  ['settled', 'boolean | undefined', `Whether ${ic('waitForStable')} got two matching pictures.`],
  ['blockedRequestsCount', 'number | undefined', `How many requests ${ic('blockUrls')} stopped.`],
  ['ariaSnapshot', 'string | undefined', 'The accessibility tree, if you asked for it.'],
  [
    'textSnapshots',
    '{ kind, status, path, excerpt? }[] | undefined',
    'Results of the text comparison: match, mismatch, new, replaced (an update saved another text) or error.',
  ],
  ['aiError', 'AIErrorInfo | undefined', 'Why there is no description, if the model failed.'],
]

const OPTION_COLUMNS = ['Option', 'Type', 'Default', 'What it does']
const FIELD_COLUMNS = ['Field', 'Type', 'What it is']

export const articles: Article[] = [
  makeArticle(
    'index',
    'Overview',
    'Start here',
    `${lead(
      'Frontguard takes screenshots of your app, compares them with the versions you approved, and tells you what changed. It runs on your machine and in your CI, and you do not need an account.',
    )}${h2('Where to start')}${links([
      {
        title: 'Quick start',
        href: '/docs/quick-start',
        text: 'Set it up, approve your pages and catch a first change. Start here if you have a web app in a git repository.',
      },
      {
        title: 'Playwright plugin',
        href: '/docs/playwright/index',
        text: 'Compare a page from inside a Playwright test you already have.',
      },
      {
        title: 'GitHub Actions',
        href: '/docs/guides/github-actions',
        text: 'Check every pull request and keep the report with it.',
      },
      {
        title: 'MCP server',
        href: '/docs/integrations/mcp',
        text: 'Let Claude Code, Cursor or another coding agent read what changed and where.',
      },
      {
        title: 'A sample report',
        href: '/sample-report/',
        text: 'See what you get before you install anything.',
      },
    ])}${h2('How it works')}${steps([
      {
        title: 'Find the pages.',
        body: 'Frontguard checks the routes you list. Without a list it looks for them in your framework’s files, then follows the links in your app.',
      },
      {
        title: 'Take the pictures.',
        body: 'It opens every page in a real browser, at every width you set. Animations are stopped and fonts are loaded first.',
      },
      {
        title: 'Compare.',
        body: 'It counts the pixels that differ from your baseline. A page fails when too much of it changed, or when a change is packed into one spot.',
      },
      {
        title: 'Report.',
        body: 'You get a summary in the terminal, an HTML report to look through, and JSON if a script needs the result.',
      },
    ])}${p(`There is more detail in ${a('/docs/cli/index', 'How a run works')}.`)}${h2('Baselines')}${p(
      `A baseline is a screenshot you approved. Baselines live on a git branch called ${ic('frontguard-baselines')}, apart from your code.`,
    )}${p(
      `A run only compares. It never changes a baseline, so a new page or a regression keeps failing until you approve it with ${ic('frontguard review --confirm-baselines')} or ${ic('frontguard update-baselines --confirm-baselines')}.`,
    )}${h2('Exit codes')}${exitCodes}`,
    'Frontguard docs',
  ),

  makeArticle(
    'quick-start',
    'Quick start',
    'Start here',
    `${lead(
      'You need a web app in a git repository and Node.js 22 or newer. You will use two terminals, one for your app and one for Frontguard.',
    )}${npmNote(
      `With ${PUBLISHED_VERSION}, commit your changes before you save baselines, leave out ${ic('--confirm-baselines')}, and run ${ic('frontguard update-baselines')} where you read ${ic('frontguard review')}. The workflow it writes for GitHub always passes. Replace it with ${a('/docs/guides/github-actions#write-it-yourself', 'this one')}.`,
    )}${h2('Set it up')}${p(
      `Run this in your project. It writes ${ic('frontguard.config.ts')}, a GitHub Actions workflow and a ${ic('.gitignore')} entry. Leave out ${ic('--ci')} if you do not use GitHub.`,
    )}${code('terminal', `$ npx -p @frontguard/cli frontguard init --ci`)}${p(
      `Open the config. Check that ${ic('baseUrl')} is where your app runs, and list the pages you want to watch. Two or three are plenty to start with. The workflow waits for the same address, so if you change ${ic('baseUrl')}, delete the workflow and run ${ic('init --ci')} again.`,
    )}${code(
      'frontguard.config.ts',
      `export default {
  version: 1,
  baseUrl: 'http://localhost:3000',
  routes: ['/', '/pricing'],
  viewports: [375, 768, 1440],
}`,
    )}${p('Then install the browser Frontguard takes its screenshots with.')}${code(
      'terminal',
      `$ npx -p @frontguard/cli playwright install chromium`,
    )}${h2('Approve your pages')}${p(
      `Start your app with its own dev command and leave it running. Frontguard looks for it at the ${ic('baseUrl')} in your config, so check that this address opens in your browser.`,
    )}${code('app terminal - leave running', `$ npm run dev`)}${p(
      `In the second terminal, let ${ic('doctor')} check your setup, then take the first screenshots.`,
    )}${code(
      'Frontguard terminal',
      `$ npx -p @frontguard/cli frontguard doctor
$ npx -p @frontguard/cli frontguard update-baselines --confirm-baselines`,
    )}${p(
      `Look through them in ${ic('frontguard-report/report.html')}. Every later run compares with these, so if one is wrong, fix the page and run the last command again.`,
    )}${h2('Catch a change')}${p(
      'Break something you can see. The color of a button will do. Then compare:',
    )}${code('Frontguard terminal', `$ npx -p @frontguard/cli frontguard run`)}${p(
      'Here is a real run from a small shop. Someone renamed one color, and the Pay button turned white on white:',
    )}${output('what it prints', terminalHtml(SAMPLE_RUN))}${p(
      'The two marks to act on are ✘, a regression, and ★, a page with no baseline yet. Both make the run fail. A page marked ⚠ changed, but not enough to fail the run.',
    )}${h2('Look, then decide')}${p(
      `Open ${ic('frontguard-report/report.html')} in a browser. ${a('/sample-report/', 'Try the report from the run above')} to see how it works. For each change you have three choices:`,
    )}${list([
      '<strong>It is a mistake.</strong> Fix it and run again.',
      `<strong>It is right.</strong> Mark it “Yes, keep it” and the report gives you the exact command that saves it. To save everything after looking, run ${ic('npx -p @frontguard/cli frontguard review --all --confirm-baselines')}.`,
      `<strong>It changes every time</strong>, like a clock or an ad. Hide it, freeze it or block it with ${a('/docs/cli/configuration#keep-pages-still', 'one line in your config')}.`,
    ])}${p(
      'When the same element changed on other pages or sizes, tick “Same answer for 3 more” to decide on all of them at once. If you change your mind, press Undo. When a page only moved because something above it grew or went away, the report says where and by how much.',
    )}${p('The report works from the keyboard too:')}${table(
      ['Key', 'What it does'],
      [
        ['j, k', 'Next or previous page'],
        ['n, p', 'Next or previous change on the page'],
        ['f', 'Flip between the baseline and the current page'],
        ['1 to 5', 'Side by side, swipe, flip, fade, or only the changed pixels'],
        ['a, x, u', 'Keep it, mark it as a bug, or undo'],
        ['b, d', 'Show or hide the outlines, or the details'],
        ['z', 'Show the pictures in their actual size, or fitted to the window'],
        ['/', 'Find a page, in a long list'],
        ['?', 'Show this list'],
      ],
    )}${p(
      `Keep the ${ic('images')} folder next to ${ic('report.html')} if you move or share the report. The page loads its pictures from there.`,
    )}${h2('Check every pull request')}${p(
      `${ic('init --ci')} already wrote the workflow. Commit it with your config, and push your baselines so that GitHub can compare with them.`,
    )}${code(
      'terminal',
      `$ git add frontguard.config.ts .gitignore .github
$ git commit -m "Add Frontguard"
$ git push
$ git push origin frontguard-baselines`,
    )}${p(
      `On a Mac or Windows, leave out the last command and ${a('/docs/guides/github-actions#approve-from-github', 'make the baselines on GitHub')}. It runs on Linux, where text looks a little different, so your own could fail although nothing changed.`,
    )}${p(
      `From now on GitHub runs the same comparison on every pull request and keeps the report. ${a('/docs/guides/github-actions', 'More about GitHub Actions')}`,
    )}`,
  ),

  makeArticle(
    'installation',
    'Installation',
    'Start here',
    `${lead(
      `You can run the CLI with ${ic('npx')} and install nothing. Add it to your project when you want everyone, and your CI, on the same version.`,
    )}${h2('Which package')}${table(
      ['Package', 'Use it to', 'Where its baselines are', 'How you approve a change'],
      [
        [
          packageName('cli'),
          'Check whole pages or a Storybook, from your terminal or CI.',
          `On the ${ic('frontguard-baselines')} git branch`,
          `${ic('frontguard review')} or ${ic('frontguard update-baselines')}, both with ${ic('--confirm-baselines')}`,
        ],
        [
          packageName('playwright'),
          'Compare a page inside a Playwright test.',
          `In ${ic('__visual_baselines__/')} in the folder you run Playwright from`,
          `Run your tests with ${ic('FRONTGUARD_UPDATE=1')}`,
        ],
        [
          packageName('mcp'),
          'Let a coding agent read the last CLI run.',
          'It has none. It reads the CLI’s report',
          'You do that with the CLI',
        ],
      ],
    )}${p(
      'The CLI and the Playwright package keep separate baselines. Approving a page in one does nothing in the other.',
    )}${h2('What you need')}${list([
      'Node.js 22 or newer.',
      'A git repository. The CLI keeps its baselines on a branch of it.',
      'The Chromium that belongs to your version of the CLI. The next section installs it.',
    ])}${h2('Add the CLI to your project')}${code(
      'terminal',
      `$ npm install -D @frontguard/cli
$ npx -p @frontguard/cli playwright install chromium`,
    )}${p(
      `On a Linux CI machine, add ${ic('--with-deps')} to the second command so it installs the system libraries the browser needs.`,
    )}${p(
      'Install the browser this way in CI too. The browsers that come with a CI image update on their own, and a new version can draw text slightly differently.',
    )}${p(
      `For the Playwright package, see ${a('/docs/playwright/setup', 'Playwright setup')}.`,
    )}${h2('Check your setup')}${p(
      `${ic('doctor')} checks Node.js, the browser and its sandbox, your config and the baseline branch, and tells you how to fix what is missing. A yellow ⚠ is a hint. Only a red ✘ stops you.`,
    )}${code('terminal', `$ npx -p @frontguard/cli frontguard doctor`)}${output(
      'what it prints',
      plainOutput([
        'Frontguard Doctor',
        '✓ Node.js version: v22.24.0 (>= 22 required)',
        '✓ Playwright installed: playwright package is resolvable',
        '✓ Browser binaries: all required browsers available: chromium',
        '✓ Chromium sandbox: on',
        '✓ Configuration: loaded config (baseUrl: http://localhost:3000)',
        '⚠ AI provider keys: no AI keys found (AI classification disabled)',
        '   → Set FRONTGUARD_OPENAI_KEY, FRONTGUARD_ANTHROPIC_KEY, or FRONTGUARD_GEMINI_KEY, and add ai with a provider to your config, to enable AI analysis.',
        '✓ Git repository: inside a git work tree',
        "✓ Baseline branch: 'frontguard-baselines' exists (local)",
        '✓ All critical checks passed (1 advisory warning(s)).',
      ]),
    )}${
      NPM_IS_BEHIND
        ? `${h2('If you use the npm version')}${p(
            `These docs describe ${SITE_VERSION}, and npm still has ${PUBLISHED_VERSION}. You can set it up and compare pages with it, but these things are different:`,
          )}${table(
            ['What', `How it is in ${PUBLISHED_VERSION}`],
            [
              [
                'What it catches',
                'Only pages where more changed than your limit. It does not look at single spots, so a small thing like the Pay button in our sample passes as a warning.',
              ],
              ['Pages without a baseline', 'Are listed as new, and do not make the run fail.'],
              [
                'Saving baselines',
                `Commit your changes first. Then run ${ic('update-baselines')} without ${ic('--confirm-baselines')}, which it does not know.`,
              ],
              [
                'Approving a change',
                `There is no ${ic('review')}. Look at the report, then run ${ic('update-baselines')}. It saves every page, so check that only the changes you want are there.`,
              ],
              [
                'GitHub Actions',
                `The workflow that ${ic('init --ci')} writes always passes. It does not get your baselines, so every page counts as new. Use ${a('/docs/guides/github-actions#write-it-yourself', 'this one')} instead.`,
              ],
              [
                'Commands',
                `${ic('review')}, ${ic('guide')}, ${ic('ignores')} and ${ic('prune-baselines')} are missing.`,
              ],
              [
                'Limits on the command line',
                `The help says that ${ic('--threshold')} is a percentage, but only values above 1 are: ${ic('5')} is 5%, and ${ic('1')} is 100%, so nothing fails. For 1% write ${ic('0.01')}, as in the config.`,
              ],
              [
                'Settings',
                `${ic('waitForStability')}, ${ic('waitForSelector')}, ${ic('actions')}, ${ic('seedRandom')}, ${ic('blockUrls')}, ${ic('redactSensitive')}, ${ic('colorScheme')}, ${ic('modes')} and ${ic('fingerprint')} are ignored without a warning, and their options for ${ic('run')} do not exist. ${ic('freezeTime')} takes ${ic('true')} or milliseconds, not a date.`,
              ],
              [
                'Monitoring',
                `${ic('monitor')} always passes, because it never finds the pictures you saved. Use ${ic('run --url')} on a schedule.`,
              ],
              ['AI review', `Only OpenAI and Anthropic, and you have to set ${ic('model')} yourself.`],
              [
                'MCP server',
                'It cannot read a local report. It only works with a Cloud API, and we do not run one yet.',
              ],
            ],
          )}`
        : ''
    }`,
  ),

  makeArticle(
    'cli/index',
    'How a run works',
    'Command line',
    `${lead(
      `${ic('frontguard run')} finds your pages, takes a screenshot of each at every width, compares them with your baselines and writes a report. This is what happens along the way.`,
    )}${h2('Find the pages')}${p('Frontguard uses the first of these that you have:')}${list([
      `the ${ic('routes')} in your config`,
      `the stories in your ${a('/docs/integrations/storybook', 'Storybook')}, if you set one up`,
      `a crawl from ${ic('discover.startUrl')}, if you set one`,
      'the route files of your framework',
      'a crawl from your home page, up to 3 links deep and 50 pages',
    ])}${p(
      `If your stories, or a crawl, give no pages, the run stops with exit code 2. It does not go on to the next one, because it would miss pages.`,
    )}${p(
      `Every page is checked. To save time, ${ic('onlyChanged')} or ${ic('--only-changed')} skips pages that your changed files do not seem to reach. It reads your code to tell, and can miss a change, so it is off by default. The report names the pages that were not checked.`,
    )}${h2('Take the pictures')}${p(
      `Four to eight pages are open at a time by default, depending on your machine (${ic('workers')}). Frontguard opens a page, waits until its requests are done and its fonts are loaded, and stops animations. Then it does your ${ic('actions')}, such as opening a menu, and waits until what they load is there. It hides what you told it to ignore, and takes a screenshot of the whole page, up to 5,000 pixels tall.`,
    )}${p(
      'A frame from another website, such as a map or a video, stays blank in the picture when it is below the first screen. Chromium does not draw it there, so Frontguard cannot see changes in it.',
    )}${p(
      `Pages that move on their own need a little help. See ${a('/docs/cli/configuration#keep-pages-still', 'Keep pages still')}.`,
    )}${h2('Compare')}${p(
      'Each screenshot is compared with its baseline, pixel by pixel. A page is a regression when either is true:',
    )}${list([
      `more of the page changed than your ${ic('threshold')} allows, which is 10% unless you set it`,
      'in any 16×16 square, more than 64 of the 256 pixels changed',
    ])}${p(
      `A pixel counts as changed when its color is clearly different. In a large even area, such as a background, a small step is enough: white to ${ic('#fafafa')} counts. Soft shadows, thin lines and icons that got a slightly different color are listed as changed, and do not fail the run.`,
    )}${p(
      'The second rule catches small things that matter, like a missing button. Smaller differences are listed as changed, and do not fail the run. Pixels that differ only in anti-aliasing are listed, but never fail a page, unless the shape they belong to changed, like a 3 that became an 8.',
    )}${p(
      `Changed pixels that touch are grouped into areas, and each area is matched with the element under it. That is where names like ${ic('button.pay')} in the report come from.`,
    )}${p(
      `A page that is over the limit gets a second look (${ic('ssimFallback')}). If the shapes are the same and no color changed clearly, it does not fail the run. That happens with a soft gradient or a photo that moved by a few levels, also when it fills a third of the page. The change is still listed, because in small text a 6 that became an 8 is a single pixel.`,
    )}${h2('Explain, if you want')}${p(
      `With ${ic('ai')} in your config, a model from the provider you choose describes each change. It never changes whether the run passes. ${a('/docs/guides/ai-analysis', 'How the AI review works')}`,
    )}${h2('Report')}${table(
      ['Where', 'What is in it'],
      [
        ['Terminal', 'A table of pages and widths, then each change with its size and element.'],
        [
          ic('frontguard-report/report.html'),
          'Every screenshot next to its baseline, and what to do about each change.',
        ],
        [
          ic('--output json'),
          'The full result on standard output, for scripts and coding agents. The HTML report is still written.',
        ],
      ],
    )}${p('In the terminal, each page gets a mark at every width:')}${table(
      ['Mark', 'What it means'],
      [
        ['✓', 'It looks the way you approved it.'],
        ['⚠', 'It changed, but less than your limit, or only in ways that nobody would call another shape or color. The run passes.'],
        ['✘', 'It is a regression, or it could not be compared. The run fails.'],
        ['★', 'It has no baseline yet. The run fails until you approve it.'],
      ],
    )}${p('The exit code tells your CI how it went:')}${exitCodes}${h2('Where baselines live')}${p(
      `Baselines are PNG files on a git branch of their own, ${ic('frontguard-baselines')}. It shares no history with your code, so your main branch stays free of pictures. A picture that did not change is stored once.`,
    )}${p(
      `Next: ${a('/docs/cli/commands', 'all commands')} and ${a('/docs/cli/configuration', 'every setting')}.`,
    )}`,
  ),

  makeArticle(
    'cli/commands',
    'Commands',
    'Command line',
    `${lead(
      `There are three commands you will use every day: ${ic('run')}, ${ic('review')} and ${ic('update-baselines')}. The rest is for setting up and tidying.`,
    )}${npmNote(
      `${PUBLISHED_VERSION} has no ${ic('review')}, ${ic('guide')}, ${ic('ignores')} or ${ic('prune-baselines')}, and fewer options.`,
    )}${p(
      `Without installing anything, put ${ic('npx -p @frontguard/cli')} in front of a command. If the CLI is in your project, package scripts are shorter to type:`,
    )}${code(
      'package.json',
      `{
  "scripts": {
    "visual": "frontguard run",
    "visual:review": "frontguard review --confirm-baselines"
  }
}`,
    )}${h2('Every day')}${table(
      ['Command', 'What it does'],
      [
        [
          ic('frontguard run'),
          `Takes screenshots and compares them with your baselines. ${ic('--routes /,/checkout')} checks only those pages.`,
        ],
        [
          ic('frontguard review'),
          `Saves changes you approve as the new baselines. It asks about them one at a time, or takes all of them with ${ic('--all')}. ${ic('--filter /checkout')} takes only that page. It needs ${ic('--confirm-baselines')}.`,
        ],
        [
          ic('frontguard update-baselines'),
          `Takes new screenshots of every page and saves all of them as baselines. It needs ${ic('--confirm-baselines')}.`,
        ],
      ],
    )}${h2('Now and then')}${table(
      ['Command', 'What it does'],
      [
        [
          ic('frontguard update-baselines --undo'),
          `Takes back the last save, whether it came from ${ic('review')} or ${ic('update-baselines')}. Run it again to go one save further back. The history is kept, so a normal push shares it. It needs ${ic('--confirm-baselines')}.`,
        ],
        [
          ic('frontguard init'),
          `Writes a config for your framework. ${ic('--ci')} adds a GitHub Actions workflow, also when you have a config already.`,
        ],
        [ic('frontguard doctor'), 'Checks Node.js, the browser, your config and the baseline branch.'],
        [
          ic('frontguard monitor'),
          `Checks a live site, for example ${ic('--url https://example.com --once')}. ${a('/docs/guides/production-monitoring', 'Monitoring a live site')}`,
        ],
        [
          ic('frontguard guide [topic]'),
          `Prints a short guide, or with ${ic('--json')} one for a coding agent. Topics: ${ic('setup')}, ${ic('diffing')}, ${ic('mcp')}, ${ic('playwright')}, ${ic('ci')}.`,
        ],
        [
          ic('frontguard ignores'),
          `Lists ignore rules that are older than 90 days, or ${ic('--older-than &lt;days&gt;')}, so you can remove the ones you no longer need.`,
        ],
        [
          ic('frontguard prune-baselines'),
          `Finds baselines your config no longer uses. It only prints a plan until you add ${ic('--apply')}. Without ${ic('routes')} in the config it asks your running app, and lists pages that answer 404 or 410. It removes no page when the config lists ${ic('routes')} and uses a plugin that adds pages, and it keeps what another config in the same folder compares.`,
        ],
        [
          ic('frontguard plugin'),
          `${ic('install')}, ${ic('uninstall')} or ${ic('list')} ${a('/docs/guides/create-plugin', 'plugins')}.`,
        ],
        [
          ic('frontguard accept-fix'),
          `Records a suggested CSS fix as good. It takes the short name from the report, such as ${ic('3fa94c1e')}. ${ic('reject-fix')} records it as bad, and ${ic('export-patterns')} prints the records as JSON. ${a('/docs/guides/ai-fixes', 'AI fixes')}`,
        ],
      ],
    )}${h2('Options for run')}${p(
      `These replace the matching setting in your config for one run. A page that has a ${ic('viewport')}, ${ic('threshold')}, ${ic('colorScheme')}, ${ic('modes')}, ${ic('freezeTime')} or ${ic('seedRandom')} of its own keeps it, and a color scheme in the ${ic('modes')} of your config wins over ${ic('--color-scheme')}. ${ic('frontguard run --help')} lists nearly all of them, and ${ic('frontguard --help')} has ${ic('--no-telemetry')} and ${ic('--no-color')}.`,
    )}${reference(
      ['Option', 'Value', 'What it does'],
      [
        ['--config', 'path', 'Uses this config file.'],
        ['--url', 'URL', 'Checks this address instead of baseUrl, for example a preview deployment. When your config compares stories, it replaces the address of the Storybook, Ladle or Histoire.'],
        ['--routes', 'paths, comma separated', 'Checks only these pages, with the settings your config has for them.'],
        ['--viewports', 'widths, comma separated', `Checks these widths, except for pages with a ${ic('viewport')} of their own.`],
        ['--browsers', 'chromium, firefox, webkit', 'Browsers to use.'],
        ['--only-changed', '', 'Skips pages that your changed files do not seem to reach. Faster, but it can miss a change.'],
        ['--all-routes', '', 'Checks every page, also when the config has onlyChanged.'],
        ['--threshold', '0 to 1', `How much of a page may change, except for pages with a ${ic('threshold')} of their own.`],
        ['--output', 'console or json', 'json prints the full result to standard output.'],
        [
          '--color-scheme',
          'light or dark',
          `Shows your app in that color scheme. It is compared with the same baselines, so to keep light and dark apart use ${a('/docs/cli/configuration#light-and-dark', 'modes')}.`,
        ],
        ['--wait-for-stability', '', 'Retakes a screenshot until two in a row match.'],
        [
          '--freeze-time',
          'date or milliseconds, optional',
          'Stops the browser clock. Without a value it is January 1, 2024.',
        ],
        [
          '--seed-random',
          'number, optional',
          'Makes Math.random() return the same values every time.',
        ],
        ['--block-urls', 'URL patterns', 'Blocks requests, for example to ads and chat widgets.'],
        [
          '--redact-sensitive',
          '',
          `Covers passwords, card fields, one-time codes and anything marked ${ic('data-sensitive')} before the screenshot is saved.`,
        ],
        [
          '--update-baselines',
          '',
          `Saves the new screenshots as baselines. It needs ${ic('--confirm-baselines')}, which says that a person looked at them.`,
        ],
        ['--generate-fixes', '', `Suggests a CSS fix for each regression. ${a('/docs/guides/ai-fixes', 'AI fixes')}`],
        ['--verify-fixes', '', `Also tries each fix in a browser. ${ic('--fix-sandbox')} is ${ic('local')} or ${ic('daytona')}.`],
        [
          '--mode',
          'compare or judge',
          `${ic('judge')} asks a model about the design instead of comparing. It is experimental and needs ${ic('--experimental')} too.`,
        ],
        ['--no-telemetry', '', `Sends no ${a('/docs/cli/environment#usage-events', 'usage events')}, also when your config turns them on.`],
        ['--no-color', '', `Prints without colors, as ${ic('NO_COLOR=1')} in your environment does.`],
        ['--verbose', '', 'Also prints what each stage is doing.'],
        ['--debug', '', 'Prints more, for a bug report.'],
        [
          '--docker',
          '',
          `Takes the screenshots in a container that you build yourself. ${a('/docs/cross-os-rendering', 'Not ready yet')}`,
        ],
      ],
    )}${h2('Options for the others')}${reference(
      ['Option', 'Command', 'What it does'],
      [
        ['--yes', ic('init'), 'Asks nothing and takes the defaults.'],
        ['--ci', ic('init'), 'Also writes the GitHub Actions workflow.'],
        ['--format', ic('init'), `Writes the config as ${ic('ts')}, ${ic('js')} or ${ic('json')}.`],
        ['--storybook', ic('init'), `Writes a config for Storybook, also when it is not found. ${ic('--no-storybook')} leaves it out.`],
        ['--storybook-url', ic('init'), `The address of your Storybook. It also writes a config for Storybook when none is found. Without it, ${ic('init')} takes the port in your ${ic('storybook')} script, or else 6006.`],
        ['--filter', ic('review'), 'Saves only these pages, without asking.'],
        ['--all', ic('review'), 'Saves everything in the report, without asking.'],
        ['--from', ic('review'), 'Uses a report from CI. Your system and browser have to be the same as there.'],
        ['--url', ic('prune-baselines'), 'Address of your app. Without routes in the config, it is asked which pages are gone.'],
        ['--apply', ic('prune-baselines'), 'Removes what the plan lists. Without it nothing changes.'],
        ['--confirm-gone', ic('prune-baselines'), 'A person checked that the pages are gone on purpose. Needed when the config has no routes and most pages are gone, and when it is not known whether pages belong to another branch. A page that a file proves to be new on another branch stays.'],
      ],
    )}${p(
      `${ic('monitor')} has ${a('/docs/guides/production-monitoring#options', 'options of its own')}. Every command prints its options with ${ic('--help')}.`,
    )}${h2('Threshold units')}${p(
      `Changed-pixel ratio (0-1; 0.01 = 1%). Values over 1 still work as percentages but are deprecated. ${ic('frontguard monitor')} uses the same units, and starts at 0.05 = 5%, or at the ${ic('threshold')} of a config you pass with ${ic('--config')}.`,
    )}${h2('Exit codes')}${exitCodes}${p(
      'When a run has both, errors take precedence over regressions, so the exit code is 2.',
    )}`,
  ),

  makeArticle(
    'cli/configuration',
    'Configuration',
    'Command line',
    `${lead(
      `Everything lives in ${ic('frontguard.config.ts')} at the root of your project. Only ${ic('baseUrl')} is required, and ${ic('frontguard init')} writes a first version for you.`,
    )}${p(
      `The file can also end in ${ic('.js')}, ${ic('.mjs')}, ${ic('.cjs')}, ${ic('.mts')}, ${ic('.cts')} or ${ic('.json')}, and the settings can be under ${ic('frontguard')} in your ${ic('package.json')}.`,
    )}${npmNote(
      `${PUBLISHED_VERSION} ignores settings it does not know, without a warning. It does not find a file that ends in ${ic('.cjs')}, ${ic('.mts')} or ${ic('.cts')} by itself.`,
    )}${h2('Start small')}${code(
      'frontguard.config.ts',
      `export default {
  version: 1,
  baseUrl: 'http://localhost:3000',
  routes: ['/', '/pricing', '/checkout'],
  viewports: [375, 768, 1440],
}`,
    )}${p(
      `If the CLI is in your project, your editor can check the file for you: import ${ic('defineConfig')} from ${ic('@frontguard/cli')} and write ${ic('export default defineConfig({ … })')}.`,
    )}${p(
      `Leave ${ic('routes')} out and Frontguard ${a('/docs/cli/index#find-the-pages', 'looks for your pages')} itself.`,
    )}${p(
      `A page can have settings of its own. Write an object instead of a path. ${ic('threshold')} is how much of the page may change: ${ic('0.01')} is 1% of its pixels.`,
    )}${code(
      'frontguard.config.ts',
      `export default {
  version: 1,
  baseUrl: 'http://localhost:3000',
  routes: [
    '/',
    {
      path: '/checkout',
      threshold: 0.005, // half a percent
      viewport: [375, 1440],
      waitForSelector: '[data-ready]',
    },
  ],
}`,
    )}${h2('Keep pages still')}${p(
      'Most false alarms come from something that changes by itself. Find yours here:',
    )}${table(
      ['What moves', 'What to set'],
      [
        ['CSS animations', 'Nothing. They are stopped for you.'],
        ['A clock, a date, “2 minutes ago”', `${ic('freezeTime')}, with ${ic('true')} or a date`],
        ['Random content or charts', ic('seedRandom: true')],
        ['Ads, chat widgets, analytics', `${ic('blockUrls')}, with a pattern for each address`],
        ['One element you do not want to check', `${ic('ignore')}. The element is hidden and keeps its space`],
        ['Content that arrives late', `${ic('waitForSelector')} on that page`],
        [
          'Something that needs a moment to settle',
          `${ic('waitForStability: true')}. It retakes the screenshot until two in a row match`,
        ],
      ],
    )}${code(
      'frontguard.config.ts',
      `export default {
  version: 1,
  baseUrl: 'http://localhost:3000',
  freezeTime: '2026-01-01T00:00:00Z',
  seedRandom: true,
  blockUrls: ['*googletagmanager.com*', '*intercom.io*'],
  waitForStability: true,
  ignore: [
    {
      selector: '.now-playing',
      description: 'Changes with every song',
      since: '2026-03-01',
    },
  ],
}`,
    )}${p(
      `These change how your pages look, so save new baselines after you turn one on. ${ic('description')} and ${ic('since')} are for you: ${ic('frontguard ignores --older-than 90')} lists rules that have been there for a while.`,
    )}${h2('Do something first')}${p(
      `To check an open dialog, a menu or a filled form, list the steps that lead there in ${ic('actions')}. They run after the page has loaded and before the screenshot.`,
    )}${code(
      'frontguard.config.ts',
      `export default {
  version: 1,
  baseUrl: 'http://localhost:3000',
  routes: [
    {
      path: '/settings',
      actions: [
        { type: 'fill', selector: 'input[name="search"]', value: 'billing' },
        { type: 'click', selector: '#new-key' },
        { type: 'waitForSelector', selector: '[role="dialog"]' },
      ],
    },
  ],
}`,
    )}${reference(
      ['Step', 'What it needs', 'What it does'],
      [
        ['click', ic('selector'), 'Clicks the element.'],
        ['hover', ic('selector'), 'Moves the pointer over it.'],
        ['fill', `${ic('selector')}, ${ic('value')}`, 'Types into a field.'],
        ['press', `${ic('key')}, optional ${ic('selector')}`, 'Presses a key, such as Escape.'],
        [
          'waitForSelector',
          `${ic('selector')}, optional ${ic('state')}`,
          `Waits until the element is ${ic('visible')}, ${ic('attached')} or ${ic('hidden')}.`,
        ],
        ['wait', ic('ms'), 'Waits this many milliseconds, up to 30000. Prefer waiting for an element.'],
      ],
    )}${p(
      `After the last step, Frontguard waits until the page has loaded what the steps started. If yours ends with ${ic('waitForSelector')} or ${ic('wait')}, it waits after that only for pictures and frames. A step can lead to another page, such as after a login. If that page answers with an error, the check fails, unless ${ic('status')} on the route names it. If the error page is your baseline already, the run passes with a warning. Save a new baseline then.`,
    )}${h2('Pages behind a login')}${p(
      'Sign in once in a browser that Playwright opens, and save the session to a file:',
    )}${code(
      'terminal',
      `$ npx -p @frontguard/cli playwright codegen --save-storage=.auth/user.json http://localhost:3000/login`,
    )}${p('Close the browser when you are signed in, and point Frontguard at the file:')}${code(
      'frontguard.config.ts',
      `export default {
  version: 1,
  baseUrl: 'http://localhost:3000',
  routes: ['/dashboard', '/billing'],
  auth: { storageState: '.auth/user.json' },
}`,
    )}${p(
      'The file holds a working session, so keep it out of git and use a test account. When the session runs out, your pages will show the login form. Save a new one then.',
    )}${h2('Light and dark')}${p(
      `Give each look a name in ${ic('modes')}. Every page is then checked in each of them, and each has baselines of its own.`,
    )}${code(
      'frontguard.config.ts',
      `export default {
  version: 1,
  baseUrl: 'http://localhost:3000',
  modes: {
    light: { colorScheme: 'light' },
    dark: { colorScheme: 'dark' },
  },
}`,
    )}${p(
      `A mode can also set ${ic('reducedMotion')}, ${ic('forcedColors')}, ${ic('contrast')}, ${ic('locale')} and ${ic('timezoneId')}. If you only ever want one color scheme, set ${ic('colorScheme')} instead.`,
    )}${h2('All settings')}${h3('Pages')}${reference(
      ['Setting', 'Default', 'What it does'],
      [
        ['version', '1', 'The format of this file. Always 1 for now.'],
        ['baseUrl', 'required', `The address your app runs at. ${ic('/')} is exactly this address, with its file name, its query and its ${ic('#/')} route. Other routes are below its folder, such as ${ic('http://localhost:3000/shop')}.`],
        ['routes', 'found for you', 'The pages to check: paths, or objects with settings of their own.'],
        ['project', 'none', 'A name for this app, when several apps in one repository each need baselines of their own. Lowercase letters, digits, dots, dashes and underscores.'],
        [
          'discover',
          'off',
          `Finds pages by following links from ${ic('startUrl')}. ${ic('maxDepth')} is 3 and ${ic('maxRoutes')} is 50, and a run names pages that are more links away than that. ${ic('exclude')} takes patterns to leave out, and works without ${ic('startUrl')} too. A pattern with ${ic('*')} has to match the whole path: ${ic('/admin/*')} leaves out everything below ${ic('/admin')}. A pattern with signs such as ${ic('^')}, ${ic('$')} or ${ic('.*')} is a regular expression, such as ${ic('^/product$')} for one page. A pattern without these signs and without ${ic('*')} matches anywhere in the address, so ${ic('/product')} also leaves out ${ic('/products/lamp')}. A run names the pages with a baseline that this leaves out. The search opens every other link it finds, so an app that changes something when a link such as ${ic('/archive/7')} is opened needs that link in ${ic('exclude')}. Links with a part that begins with the word delete, remove, destroy, trash or unsubscribe, such as ${ic('/items/7/delete')} or ${ic('/delete-item/7')}, or ends with one before an id, such as ${ic('/item-delete/7')}, are not followed. The run names the first three, and all of them with ${ic('--verbose')}. To check one of them, save its baseline with ${ic('--routes')}. Without a saved login, only addresses with an id count, which is any part with a digit other than a version, and files such as ${ic('/delete.php')} or ${ic('/user_delete.php')} count, because ${ic('/guide/api/delete')} is only a page. An article such as ${ic('/blog/2024/delete-old-files')} and a page such as ${ic('/trash')} are followed. Put every other link that deletes in ${ic('exclude')}. Pages listed under ${ic('routes')} are always checked.`,
        ],
        ['storybook', 'off', `Checks your stories. ${a('/docs/integrations/storybook', 'Storybook')}`],
        ['ladle, histoire', 'off', `The same for Ladle and Histoire, with ${ic('url')} or ${ic('dir')}. A ${ic('dir')} has to be served at ${ic('baseUrl')}.`],
        ['auth', 'off', `${ic('storageState')} is the path of a saved session. A protected preview needs one with its bypass cookie, because only the page of the given address gets the query of that address. When the login has expired, the app shows its login page in place of yours. Frontguard warns you when pages lead to an address such as ${ic('/login')}, when several lead to one other page, or when the search for pages sees no difference between the first pages with the login and without it. The search for pages does not open links that end the login, such as ${ic('/logout')} or ${ic('/auth/sign-out')}. If another link has ended it, the run stops and asks you to put that link in ${ic('discover.exclude')}. If ${ic('routes')} lists such a page, it is opened.`],
      ],
    )}${h3('One page')}${p(
      `An object in ${ic('routes')} takes these. Only ${ic('path')} is required. The others replace the setting with the same name for that page.`,
    )}${reference(
      ['Setting', 'Default', 'What it does'],
      [
        ['path', 'required', `The page, starting with ${ic('/')}.`],
        ['label', 'the path', `A name for the page in the JSON result. The start page is called ${ic('Home')}.`],
        ['status', 'none', 'The HTTP status this page answers with on purpose, such as 404 for your “not found” page. Without it, an answer of 400 or more is an error, unless a page that you listed still looks like its baseline. That passes with a warning.'],
        ['viewport', 'viewports', 'A list of widths.'],
        ['threshold', 'threshold', 'How much of this page may change.'],
        ['ignore', 'none', `Added to the ${ic('ignore')} of the whole config.`],
        ['blockUrls', 'none', `Added to the ${ic('blockUrls')} of the whole config.`],
        ['waitForSelector', 'none', 'Waits for this element before the screenshot.'],
        ['actions', 'none', `Steps to take first. ${a('#do-something-first', 'All steps')}`],
        ['freezeTime, seedRandom', 'as set', 'For a page that needs another clock or seed.'],
        ['colorScheme', 'as set', `${ic('light')} or ${ic('dark')}.`],
        [
          'modes',
          'all modes',
          `The names of the modes to use, or an object with modes for this page only. ${ic('false')} uses none.`,
        ],
      ],
    )}${h3('Screenshots')}${reference(
      ['Setting', 'Default', 'What it does'],
      [
        ['viewports', '375, 768, 1440', 'Widths in pixels.'],
        ['viewportHeight', '720', 'Height of the browser window. When a part of your page scrolls, and not the page itself, only what fits in this height is checked, and the run says so.'],
        ['maxHeight', '5000', `Longer pages are cut off here. The most is 50,000, and 100 million pixels for the whole picture. The rest is not checked, and the run says which pages that is. Lazy images are loaded down to here, and parts that fade in when a visitor scrolls to them are shown, unless they would cover other content, or belong to a state such as hovered, ticked or open. Parts that only move or grow into view are not, and neither are parts hidden with ${ic('visibility')}, except those of WOW.js and Elementor. A hidden text that keeps its room can show too: leave it out with ${ic('ignore')}. The page is not scrolled for that, so numbers that count up in view keep their first value. Images that a script loads on scroll are not. Hover over the box around them first, in ${ic('actions')}: that scrolls there.`],
        ['browsers', 'chromium', `Also ${ic('firefox')} and ${ic('webkit')}. Install the ones you add.`],
        ['colorScheme', 'light', `${ic('light')} or ${ic('dark')}. Both use the same baselines.`],
        ['modes', 'off', 'Named looks, each with baselines of its own.'],
        [
          'redactSensitive',
          'off',
          `Covers passwords, card fields, one-time codes and elements marked ${ic('data-sensitive')} or ${ic('data-frontguard-redact')}. Give a list of selectors to cover more. It counts for screenshots, saved texts and accessibility results.`,
        ],
      ],
    )}${h3('Comparing')}${reference(
      ['Setting', 'Default', 'What it does'],
      [
        ['threshold', '0.1', 'How much of a page may change before it fails. 0.1 is 10% of its pixels.'],
        ['ssimFallback', 'true', 'Gives a page that is over the limit a second look.'],
        ['ssimThreshold', '0.98', 'How alike the two have to be to pass that second look. 1 is identical.'],
        ['ignore', 'none', `Elements (${ic('selector')}) or areas (${ic('rect')}) to leave out.`],
        [
          'fingerprint',
          'warn',
          `What to do when the browser or system differs from the one that made the baselines. ${ic('strict')} stops with exit code 2.`,
        ],
      ],
    )}${h3('Keeping pages still')}${reference(
      ['Setting', 'Default', 'What it does'],
      [
        ['freezeTime', 'off', `Stops the clock. ${ic('true')} is January 1, 2024. Also takes a date or milliseconds.`],
        ['seedRandom', 'off', `Makes ${ic('Math.random()')} repeatable. ${ic('true')}, or a number of your own.`],
        ['blockUrls', 'none', 'Patterns of requests to block.'],
        [
          'waitForStability',
          'off',
          `Retakes until two shots match. Or an object: ${ic('maxAttempts')} (4), ${ic('intervalMs')} (120), ${ic('pixelThreshold')} (0.1, how different a pixel has to be) and ${ic('maxUnstableRatio')} (0.0005).`,
        ],
        [
          'antiFlakeRenders',
          '1',
          `Takes up to 5 shots and keeps the one most agree on. Not used with ${ic('waitForStability')}.`,
        ],
      ],
    )}${h3('Speed and output')}${reference(
      ['Setting', 'Default', 'What it does'],
      [
        ['onlyChanged', 'false', 'Skips pages that your changed files do not seem to reach. Faster, but it can miss a change.'],
        [
          'smartRender',
          'true',
          'Freezes animations and waits for web fonts before a screenshot.',
        ],
        ['workers', '4 to 8', 'Pages open at the same time, up to 16. Without it: two for each core, and fewer when memory is short.'],
        ['pageTimeout', '30000', 'How long a page may take to load, in milliseconds.'],
        ['renderRetries', '0', 'Tries a page again when it fails to load, up to 3 times.'],
        ['outputDir', './frontguard-report', `Where the report goes. Add a folder of your own to ${ic('.gitignore')}.`],
        [
          'imageUpload',
          'off',
          `Shows the pictures in the pull request comment. ${ic('provider')} is ${ic('r2')} or ${ic('s3')} for a bucket. ${ic('github-artifacts')} and ${ic('local')} only copy the pictures to a folder, and the comment shows none. ${a('/docs/guides/github-actions#pictures-in-the-comment', 'How to set it up')}`,
        ],
      ],
    )}${h3('Extras')}${reference(
      ['Setting', 'Default', 'What it does'],
      [
        ['ai', 'off', `Describes each change. ${a('/docs/guides/ai-analysis', 'AI review')}`],
        ['generateFixes', 'off', `Suggests a CSS fix for a regression. ${a('/docs/guides/ai-fixes', 'AI fixes')}`],
        ['verifyFixes', 'off', `Tries a suggested fix in a browser. ${a('/docs/sandbox', 'How fixes are checked')}`],
        ['fixSandbox', 'local', `Where it tries them: ${ic('local')} or ${ic('daytona')}.`],
        ['plugins', 'none', `Extra checks and your own code. ${a('/docs/guides/custom-plugins', 'Writing a plugin')}`],
        ['telemetry', 'false', `Sends anonymous usage events to a collector of your own. It needs ${ic('FRONTGUARD_TELEMETRY_ENDPOINT')}, and we receive nothing.`],
        [
          'captureRunner',
          'off',
          'The story tool that made your baselines. Frontguard warns when you switch to another one.',
        ],
        [
          'judge',
          'off',
          `The Figma file for the experimental ${ic('run --mode judge --experimental')}: ${ic('figmaFileKey')}, ${ic('figmaPages')} and ${ic('figmaScale')}. It needs your Figma token in ${ic('FIGMA_ACCESS_TOKEN')}, and leaves the design out without a word when that is missing. Its notes never change the result.`,
        ],
      ],
    )}`,
  ),

  makeArticle(
    'cli/environment',
    'Environment variables',
    'Command line',
    `${lead(
      `Frontguard needs none of these to compare pages. They hold keys and switch on extras. It does not read ${ic('.env')} files, so set them in your shell or in the secrets of your CI.`,
    )}${h2('Keys for a model')}${p(
      `Set the key of the provider you named in ${ic('ai')}. The usual names ${ic('OPENAI_API_KEY')}, ${ic('ANTHROPIC_API_KEY')} and ${ic('GEMINI_API_KEY')} work too.`,
    )}${reference(
      ['Variable', 'What it does'],
      [
        ['FRONTGUARD_OPENAI_KEY', `Your key for OpenAI, or for a service with the same API. ${a('/docs/guides/ai-analysis', 'AI review')}`],
        ['FRONTGUARD_ANTHROPIC_KEY', 'Your key for Anthropic.'],
        ['FRONTGUARD_GEMINI_KEY', 'Your key for Google Gemini.'],
        ['FRONTGUARD_OPENAI_BASE_URL', `Another address for that API, with its version, such as ${ic('http://localhost:11434/v1')}.`],
        ['FRONTGUARD_ANTHROPIC_BASE_URL', `The same for Anthropic. It ends in ${ic('/v1')} too, unlike ${ic('ANTHROPIC_BASE_URL')} of other tools.`],
        ['FRONTGUARD_GEMINI_BASE_URL', `The same for Gemini. It ends in ${ic('/v1beta')}.`],
        ['FRONTGUARD_DEBUG_AI', `${ic('1')} saves every request and answer in ${ic('.frontguard-debug/ai')}. Pictures are left out.`],
      ],
    )}${h2('Command line')}${reference(
      ['Variable', 'What it does'],
      [
        ['FRONTGUARD_CHROMIUM_NO_SANDBOX', `${ic('1')} starts Chromium without its sandbox. As root, or where the system does not allow the sandbox, Frontguard does so by itself. Only use it for pages you trust.`],
        ['FRONTGUARD_DIFF_BASE', `With ${ic('onlyChanged')}: the commit to compare your code with, to find out which pages a change can reach. If you do not set it, it is the target of the pull request, or the default branch.`],
        ['FRONTGUARD_COMMENT_KEY', `A name for this job, when several jobs check one pull request. Each name gets a comment of its own.`],
        ['FRONTGUARD_URL', `The address to check when ${ic('baseUrl')} is on ${ic('localhost')} and you give no ${ic('--url')}. The variables in which Vercel, Netlify, Cloudflare Pages, Railway, Render, Amplify and Surge put the address of a preview do the same, but not for stories.`],
        ['FRONTGUARD_CAPTURE_RUNNER', `The same as ${ic('captureRunner')} in the config.`],
        ['NODE_USE_ENV_PROXY', `${ic('1')} sends the requests that do not go through the browser, such as those of ${ic('prune-baselines')}, for Storybook and for AI, to the proxy in ${ic('HTTP_PROXY')} and ${ic('HTTPS_PROXY')} too. Needs Node 22.21 or later. List your own machine in ${ic('NO_PROXY')}. A container of ${ic('--docker')} uses the proxy in the settings of Docker.`],
        ['FRONTGUARD_DEBUG', `${ic('1')} prints the full error when something breaks.`],
        ['FIGMA_ACCESS_TOKEN', `Lets Frontguard download your designs. ${a('/docs/guides/figma-and-text', 'Figma and text checks')}`],
        ['FRONTGUARD_S3_ACCESS_KEY', `With ${ic('FRONTGUARD_S3_SECRET_KEY')}, the key of the bucket for ${a('/docs/guides/github-actions#pictures-in-the-comment', 'pictures in the comment')}.`],
        ['DAYTONA_API_KEY', `Needed for ${ic("fixSandbox: 'daytona'")}.`],
        ['FRONTGUARD_DOCKER_IMAGE', `Another image for ${ic('--docker')}. ${ic('FRONTGUARD_DOCKER_PLATFORM')} is ${ic('linux/amd64')} if you do not set it.`],
      ],
    )}${h2('Playwright plugin')}${reference(
      ['Variable', 'What it does'],
      [
        ['FRONTGUARD_UPDATE', `${ic('1')} replaces the baselines of the tests you run.`],
        ['FRONTGUARD_AI_MAX_CALLS', 'The most model calls in one test process. It is 50 if you do not set it.'],
      ],
    )}${h2('MCP server')}${reference(
      ['Variable', 'What it does'],
      [
        ['FRONTGUARD_LOCAL_REPORT', `The report to read, usually ${ic('./frontguard-report/report.json')}. ${a('/docs/integrations/mcp', 'MCP server')}`],
        ['FRONTGUARD_API_URL', `The address of a ${a('/docs/guides/cloud-api', 'Cloud API')}. ${ic('FRONTGUARD_API_KEY')} is its key.`],
        ['FRONTGUARD_MCP_WRITES', `${ic('1')} adds the two tools that approve a run in a Cloud API. Leave it off.`],
      ],
    )}${h2('Usage events')}${p(
      `Nothing is sent unless you turn events on, here or with ${ic('telemetry: true')} in the config, and name a collector. There is no collector of ours.`,
    )}${reference(
      ['Variable', 'What it does'],
      [
        ['FRONTGUARD_TELEMETRY', `${ic('1')} turns on one small event for ${ic('run')}, ${ic('init')}, ${ic('doctor')}, ${ic('monitor')} and ${ic('plugin install')}. ${ic('0')} turns it off, whatever the config says.`],
        ['FRONTGUARD_TELEMETRY_ENDPOINT', 'The address of your own collector.'],
        ['DO_NOT_TRACK', `${ic('1')} also turns the events off.`],
        ['OTEL_EXPORTER_OTLP_ENDPOINT', `Sends timings of a run to your OpenTelemetry collector. ${ic('OTEL_EXPORTER_OTLP_HEADERS')} adds headers. This is separate from the events.`],
      ],
    )}${p(
      `The repository lists every variable the code reads, also those of the parts that are not ready, in ${a('https://github.com/ravidsrk/frontguard/blob/main/.env.example', '.env.example')}.`,
    )}`,
  ),

  makeArticle(
    'playwright/index',
    'Playwright plugin',
    'Playwright',
    `${lead(
      'Already have Playwright tests? Add a line to one of them and it also compares the page with a picture you approved.',
    )}${code(
      'home.spec.ts',
      `import { test, expect } from '@playwright/test'
import { visualTest } from '@frontguard/playwright'

test('home', async ({ page }) =&gt; {
  await page.goto('/')
  const result = await visualTest(page, 'home')
  expect(result.passed).toBe(true)
})`,
    )}${p(
      `Keep the last line. ${ic('visualTest')} tells you what it found and leaves it to your test to fail.`,
    )}${p(`${a('/docs/playwright/setup', 'Set it up')} or see ${a('/docs/playwright/api', 'all options')}.`)}${h2(
      'Its baselines',
    )}${p(
      `They are pictures in ${ic('__visual_baselines__/')}, in the folder you run Playwright from, and you commit them like any other file. They have nothing to do with the CLI’s baselines.`,
    )}${p(
      `The first time you run a test, visualTest creates a missing baseline and passes, with ${ic('isNewBaseline: true')} in the result. Look at the new picture before you commit it.`,
    )}${
      NPM_IS_BEHIND
        ? note(
            'Watch out in CI.',
            `In ${PUBLISHED_VERSION}, a missing baseline is also created in CI, and the test passes without comparing anything. Commit your baselines first. From ${SITE_VERSION} on, a missing baseline fails in CI.`,
          )
        : p(`In CI a missing baseline fails instead, with ${ic('missingBaseline: true')} in the result.`)
    }${h2('Approve a change')}${p(
      'When a page is meant to look different, replace its picture, look at it and commit it:',
    )}${code('terminal', `$ FRONTGUARD_UPDATE=1 npx playwright test home.spec.ts`)}${h2(
      'The plugin or the CLI?',
    )}${table(
      ['You want to check', 'Use', 'Because'],
      [
        [
          'Many pages at several widths',
          'The CLI',
          'It finds the pages, checks several at a time and puts them all in one report.',
        ],
        [
          'Something your tests already get to, such as step three of a checkout or a failed payment',
          'The plugin',
          'It uses the page, the login and the mocked requests of your test.',
        ],
      ],
    )}${p('You can use both in one project.')}`,
  ),

  makeArticle(
    'playwright/setup',
    'Playwright setup',
    'Playwright',
    `${lead('Install the plugin, compare one page, and commit the picture it saves.')}${h2('Install')}${code(
      'terminal',
      `$ npm install -D @playwright/test @frontguard/playwright${NPM_IS_BEHIND ? `@${PUBLISHED_VERSION}` : ''}`,
    )}${h2('Add it to a test')}${p(
      `Call ${ic('visualTest')} when the page looks the way you want to keep it, and give the picture a name.`,
    )}${p(
      'This example also stops the clock before it opens the page, so that dates look the same every day. That needs Playwright 1.45 or later.',
    )}${code(
      'tests/pricing-card.spec.ts',
      `import { test, expect } from '@playwright/test'
import { visualTest } from '@frontguard/playwright'

test('annual pricing view matches its baseline', async ({ page }) =&gt; {
  await page.clock.setFixedTime(Date.UTC(2026, 0, 1))
  await page.goto('/pricing')
  await page.getByRole('tab', { name: 'Annual' }).click()

  const result = await visualTest(page, 'pricing-annual')
  expect(result.passed).toBe(true)
})`,
    )}${p(
      `There is also a ${ic('freezeTime')} option. It stops the clock when the picture is taken, which is too late for an app that reads the date while it loads. ${a('/docs/playwright/api', 'All options')}`,
    )}${h2('Commit the baselines')}${p(
      'The first run saves a picture and passes. Look at it, then commit it. The other two pictures of a run do not belong in git:',
    )}${code(
      '.gitignore',
      `__visual_baselines__/*.current.png
__visual_baselines__/*.diff.png`,
    )}${p(`If you set ${ic("baselineDir: 'artifacts/visual'")}, ignore them there instead:`)}${code(
      '.gitignore',
      `artifacts/visual/*.current.png
artifacts/visual/*.diff.png`,
    )}${p('Paths in this file are relative to the folder it is in.')}${h2('Make the baselines for CI in CI')}${p(
      `Systems draw text differently, so each one has its own baselines: the file name contains ${ic('platform-darwin')}, ${ic('platform-linux')} or ${ic('platform-win32')}. When CI runs on Linux and you work on a Mac or Windows, your own pictures do not count there, and a test fails in CI until its Linux picture is committed. Make those once with a workflow that you start by hand, and again after a change you want to keep. Add it to your default branch first, because GitHub only offers to start workflows it finds there:`,
    )}${code(
      '.github/workflows/visual-baselines.yml',
      `name: Visual baselines
on: workflow_dispatch

permissions:
  contents: write
jobs:
  update:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 24
      - run: npm ci
      - run: npx playwright install --with-deps chromium
      - run: npx playwright test
        env:
          FRONTGUARD_UPDATE: '1'
      - run: |
          git config user.name 'github-actions[bot]'
          git config user.email '41898282+github-actions[bot]@users.noreply.github.com'
          git add __visual_baselines__
          git diff --cached --quiet || git commit -m 'Update visual baselines'
          git push`,
    )}${p('Start it on your branch, then look at the new pictures in its commit. GitHub starts no checks for a commit that a workflow made. Close your pull request and open it again, or push another commit, to check it with the new baselines.')}${npmNote(
      `With ${PUBLISHED_VERSION}, all systems share one file, and a missing baseline passes in CI too. Save the baselines with this workflow only, and do not commit the ones from your own computer.`,
    )}${h2('Use a browser that runs elsewhere')}${p(
      `The plugin works with any Playwright page, also one from ${ic('chromium.connectOverCDP()')}. Save and compare in the same browser, because another one can draw text differently. We tried the example above in a local Chrome and in a ${a('https://cloudbrowser.tv/virtual-browser', 'Cloudbrowser virtual browser')}, each with its own baselines.`,
    )}`,
  ),

  makeArticle(
    'playwright/api',
    'Playwright API',
    'Playwright',
    `${lead(`Everything you can pass to ${ic('visualTest')}, and everything it gives back.`)}${h2('Signature')}${code(
      'typescript',
      `visualTest(
  page: Page,
  name: string,
  options?: VisualTestOptions,
): Promise&lt;VisualTestResult&gt;`,
    )}${h2('Options')}${
      NPM_IS_BEHIND
        ? `${p(
            `The published ${PUBLISHED_VERSION} package takes a picture of the page and knows the options in the first table.`,
          )}${h3('Published package')}${typed(OPTION_COLUMNS, PLAYWRIGHT_OPTIONS)}${h3(
            'In the repository, not on npm yet',
          )}${typed(OPTION_COLUMNS, PLAYWRIGHT_NEW_OPTIONS)}${p(
            `There, ${ic('freezeTime')} also takes a date as text, and ${ic('ai')} also knows Gemini, ${ic('baseUrl')}, ${ic('maxOutputTokens')}, ${ic('timeoutMs')} and ${ic('allowFallback')}.`,
          )}`
        : typed(OPTION_COLUMNS, [...PLAYWRIGHT_OPTIONS, ...PLAYWRIGHT_NEW_OPTIONS])
    }${p(
      `${NPM_IS_BEHIND ? 'There, the' : 'The'} plugin makes at most 50 model calls in one test process. Set ${ic('FRONTGUARD_AI_MAX_CALLS')} to change that. For a call over the limit, ${ic('aiError')} says so.`,
    )}${h2('Result')}${p(
      `${ic('visualTest')} does not fail your test. Check ${ic('passed')} yourself.`,
    )}${
      NPM_IS_BEHIND
        ? `${h3('Published result')}${typed(FIELD_COLUMNS, PLAYWRIGHT_RESULT)}${h3('Also in the repository')}${p(
            'There, a comparison also fails when more than 64 pixels changed in any 16×16 square, as in the CLI.',
          )}${typed(FIELD_COLUMNS, PLAYWRIGHT_NEW_RESULT)}`
        : `${p(
            'A comparison also fails when more than 64 pixels changed in any 16×16 square, as in the CLI.',
          )}${typed(FIELD_COLUMNS, [...PLAYWRIGHT_RESULT, ...PLAYWRIGHT_NEW_RESULT])}`
    }${h2('Let it fail the test for you')}${p(
      `${ic('expectVisual')} takes the same options and fails the test itself, with the reason in the message. You need no ${ic('expect')} line.${NPM_IS_BEHIND ? ` It is not in ${PUBLISHED_VERSION}.` : ''}`,
    )}${code(
      'tests/home.spec.ts',
      `import { test } from '@playwright/test'
import { expectVisual } from '@frontguard/playwright'

test('home', async ({ page }) =&gt; {
  await page.goto('/')
  await expectVisual(page, 'home', { threshold: 0.02 })
})`,
    )}${h2('Find the element that changed')}${p(
      `${NPM_IS_BEHIND ? 'With the version in the repository, a' : 'A'} test can print it:`,
    )}${code(
      'tests/checkout.spec.ts',
      `import { test, expect } from '@playwright/test'
import { visualTest } from '@frontguard/playwright'

test('checkout summary', async ({ page }) =&gt; {
  await page.goto('/checkout')
  const result = await visualTest(page, 'checkout-summary', { waitForStable: true })

  if (!result.passed) {
    console.error('Changed:', result.clusters?.map((area) =&gt; area.targetSelector))
  }
  expect(result.passed).toBe(true)
})`,
    )}`,
  ),

  makeArticle(
    'ci-cd/index',
    'Running in CI',
    'CI',
    `${lead(
      'Frontguard runs in any CI that has Node.js 22. Start your app, run one command and keep the report.',
    )}${h2('Two jobs')}${p('Keep checking and approving apart:')}${list([
      '<strong>A check on every pull request.</strong> It reads your baselines and never changes them.',
      '<strong>An update that a person starts.</strong> It saves new baselines after someone has looked at the change.',
    ])}${p(
      `On GitHub, ${ic('frontguard init --ci')} writes the first one for you, and ${a('/docs/guides/github-actions', 'GitHub Actions')} has the second.`,
    )}${h2('The check')}${p(
      NPM_IS_BEHIND
        ? 'Any other CI needs these steps. The first one gets your baselines:'
        : 'Any other CI needs these steps:',
    )}${code(
      'terminal',
      `${npmFetch('$ ')}$ npm ci
$ npx -p @frontguard/cli playwright install --with-deps chromium
$ npx -p @frontguard/cli frontguard run`,
    )}${p(
      `Before the last one, start your app in the background and wait until it answers. Or check a preview deployment with ${ic('--url')}. Fetch the whole git history too, so that a run can tell a page of an unmerged branch from a page that is gone.`,
    )}${p(
      `Keep the ${ic('frontguard-report')} folder as an artifact, also when the job fails. That is when you need it.`,
    )}${h2('Approve a change')}${p(
      `Look at the report of the failed check first. If the new look is right, save it as the baseline, on the system that runs the check. On GitHub there is ${a('/docs/guides/github-actions#approve-from-github', 'a workflow for it')}. In any other CI, make a job that a person starts. Let it start your app like the check does, then run:`,
    )}${code(
      'terminal',
      `$ npx -p @frontguard/cli frontguard update-baselines --confirm-baselines
$ git push origin frontguard-baselines`,
    )}${
      NPM_IS_BEHIND
        ? note(
            `npm still has ${PUBLISHED_VERSION}.`,
            `With it, leave out ${ic('--confirm-baselines')}. It has no ${ic('review')} command.`,
          )
        : ''
    }${p(
      'The job has to be allowed to push, and to run on the branch whose look you want to keep. It saves every page. Run the check again afterwards.',
    )}${p(
      `Is a page gone on purpose? Its baseline stays until you remove it, and the check fails until then. Run ${ic('frontguard prune-baselines --apply')} before the push. The job needs the whole git history for it. Without that it cannot know which branch a baseline is from, and keeps it.`,
    )}${p(
      `Does your app define its routes in code, for example with React Router? List your pages in ${ic('routes')}. Each branch then says which pages it has, and a page of another branch does not fail your check.`,
    )}${p(
      'Does your computer have the same system and browser as your CI? Then you can save single pages from the report you downloaded, without that job:',
    )}${code(
      'terminal',
      `$ git fetch origin +refs/heads/frontguard-baselines:refs/remotes/origin/frontguard-baselines
$ npx -p @frontguard/cli frontguard review --from frontguard-report --confirm-baselines
$ git push origin frontguard-baselines`,
    )}${p(
      'On another system it stops and changes nothing. If the push is refused, somebody else has saved baselines in the meantime. Run the three lines again, and the second one says how to go on. A baseline that is newer than the report stays, and the command names it. Run the check again and review the new report.',
    )}${h2('Exit codes')}${exitCodes}${h2('For scripts')}${p(
      `${ic('--output json')} prints the result to standard output and messages to standard error, so you can save it to a file. The exit code stays the same.`,
    )}${code('terminal', `$ npx -p @frontguard/cli frontguard run --output json &gt; result.json`)}${p(
      'If your app does not answer, the result lists every page as an error, with the reason. If your config has a mistake, there is only a message and exit code 2.',
    )}${p(
      `Some fields are only there when they matter: ${ic('accessibilityFailure')} says that the accessibility check failed the run, ${ic('accessibilityIncomplete')} lists pages the accessibility check could not finish, ${ic('perfBudgetFailed')} says that a performance budget failed the run, ${ic('otherPages')} says in a sentence where the app showed another page, such as its login, and ${ic('notChecked')} names the pages that were not checked. ${ic('notCheckedReasons')} says why, for pages that ${ic('onlyChanged')} did not leave out. ${ic('fingerprintCheck.lines')} says how the browser or system differs from the one of the baselines. It is empty when nothing differs.`,
    )}${h2(
      'Laptop and CI differ',
    )}${p(
      `macOS, Windows and Linux draw text a little differently. If your CI reports changes that nobody can see, your baselines were made on another system. ${a('#approve-a-change', 'Make them in CI')} instead. A run on your own machine may then show those changes, so let CI decide.`,
    )}${p(
      `Frontguard warns you when the browser or system is not the one that made the baselines. With ${ic("fingerprint: 'strict'")} it stops with exit code 2.`,
    )}`,
  ),

  makeArticle(
    'guides/github-actions',
    'GitHub Actions',
    'CI',
    `${lead(
      `${ic('frontguard init --ci')} writes a workflow that checks your pull requests. This is what it does, and how to approve changes from GitHub too.`,
    )}${npmNote(
      `The workflow that ${PUBLISHED_VERSION} writes never gets your baselines, so it always passes. Use the one under ${a('#write-it-yourself', 'Write it yourself')} instead.`,
    )}${h2('The workflow you get')}${p(
      `If you already have a config, the command keeps it and only adds the workflow. It is comparison-only. With ${ic('contents: read')} it cannot change a baseline.`,
    )}${p(
      `It runs for every pull request. To check only some, add ${ic('branches')} under ${ic('pull_request')} in the file.`,
    )}${steps([
      {
        title: 'Gets your code and your baselines.',
        body: `A normal checkout (${ic('fetch-depth: 1')}) brings one commit and no other branch. So the workflow fetches ${ic('frontguard-baselines')} by name, and your history too. A run needs it to tell a page of an unmerged branch from a page that is gone, and ${ic('onlyChanged')} to see what the pull request changed.`,
      },
      {
        title: 'Starts your app.',
        body: `It runs the script that starts your app, usually ${ic('dev')}, and waits until the app answers.`,
      },
      {
        title: 'Compares.',
        body: 'It leaves a comment on the pull request with what changed, and the job fails if something regressed.',
      },
      {
        title: 'Keeps the report.',
        body: `Download ${ic('frontguard-report')} from the run and open ${ic('report.html')}.`,
      },
    ])}${p(
      `Your ${ic('package.json')} needs a script that starts the app: ${ic('dev')}, or ${ic('start')} or ${ic('develop')} for some frameworks. You also need a lockfile from npm, pnpm, Yarn or Bun. With more than one, set ${ic('packageManager')}.`,
    )}${p(
      `Is your app in a folder of the repository, or do you have several? Run the command in the folder of each app. It writes a file per app, such as ${ic('frontguard-apps-shop.yml')}, to ${ic('.github/workflows')} at the top, and each app gets its own check, comment and report. Two apps also need a ${ic('project')} in their configs, to keep their baselines apart.`,
    )}${p(
      `Commit the workflow it writes, and push your baselines before you open a pull request:`,
    )}${code('terminal', `$ git push origin frontguard-baselines`)}${p(
      `Are you on a Mac or Windows? Text looks a little different there than on GitHub’s Linux machines, so ${a('#approve-from-github', 'make the baselines on GitHub')} instead.`,
    )}${h2('Write it yourself')}${p(
      'If your app needs a build, or other services, start from this:',
    )}${code(
      '.github/workflows/frontguard.yml',
      `name: Frontguard
on:
  pull_request:

permissions:
  contents: read
  pull-requests: write # for the comment

jobs:
  visual-regression:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
${npmFetch('      # Gets your baselines. This fails until you have pushed some.\n      - run: ')}      - uses: actions/setup-node@v7
        with:
          node-version: 22
          cache: npm
      - run: npm ci
      - run: npx -p @frontguard/cli playwright install --with-deps chromium
      - name: Start the app
        run: |
          npm run build
          npm run start &amp;
          npx wait-on http://localhost:3000 --timeout 60000
      - name: Compare
        run: npx -p @frontguard/cli frontguard run
        env:
          GITHUB_TOKEN: \${{ secrets.GITHUB_TOKEN }}
      - uses: actions/upload-artifact@v7
        if: always()
        with:
          name: frontguard-report
          path: frontguard-report/`,
    )}${h2('Pictures in the comment')}${p(
      'The comment says what changed and what to do. The pictures are in the report. If you have a bucket on Amazon S3 or Cloudflare R2, the comment can show them too:',
    )}${code('terminal', `$ npm install --save-dev @frontguard/cli @aws-sdk/client-s3`)}${code(
      'frontguard.config.ts',
      `export default {
  version: 1,
  baseUrl: 'http://localhost:3000',
  imageUpload: {
    provider: 's3', // or 'r2' with its endpoint
    bucket: 'my-screenshots',
    publicUrlPrefix: 'https://screenshots.example.com',
  },
}`,
    )}${p(
      `Give the Compare step the keys, as ${ic('FRONTGUARD_S3_ACCESS_KEY')} and ${ic('FRONTGUARD_S3_SECRET_KEY')}.`,
    )}${p(
      `Other storage that speaks the S3 protocol works too: set ${ic('endpoint')}, and ${ic('forcePathStyle: true')} if the server expects the bucket in the path, as many MinIO servers do.`,
    )}${p(
      'Anyone can open these pictures, because GitHub loads them without signing in. Leave this off if your pages show anything private.',
    )}${h2('Approve from GitHub')}${p(
      'Saving baselines belongs in a separate explicit workflow that a person starts. This one makes them on the same system that checks them. Add it to your default branch, because GitHub only offers to start workflows it finds there.',
    )}${
      NPM_IS_BEHIND
        ? note(
            `npm still has ${PUBLISHED_VERSION}.`,
            `With it, leave ${ic('--confirm-baselines')} out of this file.`,
          )
        : ''
    }${code(
      '.github/workflows/update-baselines.yml',
      `name: Update Frontguard baselines
on:
  workflow_dispatch:
    inputs:
      prune:
        description: Also remove the baselines of pages that are gone
        type: boolean
      confirm_gone:
        description: I checked these pages, remove them even if they are most of the pages
        type: boolean

permissions:
  contents: write

jobs:
  update:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
      - uses: actions/setup-node@v7
        with:
          node-version: 22
          cache: npm
      - run: npm ci
      - run: npx -p @frontguard/cli playwright install --with-deps chromium
      - name: Start the app
        run: |
          npm run build
          npm run start &amp;
          npx wait-on http://localhost:3000 --timeout 60000
      - run: npx -p @frontguard/cli frontguard update-baselines --confirm-baselines
      - if: inputs.prune
        run: npx -p @frontguard/cli frontguard prune-baselines --apply \${{ inputs.confirm_gone && '--confirm-gone' || '' }}
      - run: git push origin frontguard-baselines`,
    )}${p('Use it once for your first baselines. After that, use it when a check fails and the new look is right:')}${steps([
      {
        title: 'Look at the report.',
        body: `Download ${ic('frontguard-report')} from the failed run and open ${ic('report.html')}.`,
      },
      {
        title: 'Save the new look.',
        body: 'In the Actions tab, open “Update Frontguard baselines” and choose “Run workflow”. Pick the branch of the pull request. If you removed a page on purpose, tick the box too.',
      },
      {
        title: 'Run the check again.',
        body: 'Open the failed run and choose “Re-run jobs”.',
      },
    ])}${p(
      'It saves every page the way that branch shows it. All pull requests share these baselines, so do this shortly before you merge.',
    )}${h2('Pull requests from forks')}${p(
      'They are checked like any other, and the report is in the run. Only the comment is missing, because GitHub lets a run from a fork read, but not write.',
    )}${p(
      'When you save baselines, you cannot pick the branch of a fork. If the new look is right, merge the pull request, then run the workflow on your default branch. Is the check required? Then read the code, push their branch to your repository, and pick it there.',
    )}${note(
      `Do not use ${ic('pull_request_target')} to get the comment.`,
      'With it, the code of a stranger could write to your repository.',
    )}${h2('Merge queue')}${p('Run the same job for both events. GitHub waits for a job with that name.')}${code(
      '.github/workflows/frontguard.yml',
      `on: [pull_request, merge_group]`,
    )}${list([
      `Do not put a ${ic('paths:')} filter on a check you require. When nothing matches, the job is skipped and the queue waits forever.`,
      `A run in the queue compares with the latest baselines and checks every page.`,
    ])}`,
  ),

  makeArticle(
    'integrations/storybook',
    'Storybook',
    'Features',
    `${lead(
      'Point Frontguard at your running Storybook and it checks every story, at every width, without a list to keep up to date. Works with Storybook 7 to 11.',
    )}${h2('Set it up')}${p('Add the address of your Storybook. Start it before you run Frontguard.')}${code(
      'frontguard.config.ts',
      `export default {
  version: 1,
  baseUrl: 'http://localhost:3000',
  storybook: { url: 'http://localhost:6006' },
  viewports: [375, 1440],
}`,
    )}${p(
      `Then save baselines and run as usual. Each story is its own page in the report. If you also list ${ic('routes')}, Frontguard checks those and not your stories, so keep the two in separate configs and pick one with ${ic('--config')}. Give the one for stories a ${ic('project')}, such as ${ic("'stories'")}, so that each has its own baselines.`,
    )}${p(
      `Two more settings of ${ic('storybook')} are seldom needed. ${ic('fetchTimeoutMs')} is how long the list of stories may take, 15 seconds unless you change it; ${ic('ladle')} and ${ic('histoire')} have it too. ${ic('projectRoot')} is the folder of the Storybook project, for a Storybook in another folder than your config.`,
    )}${p(
      `If a story has a ${ic('play')} function, Frontguard waits until it has finished before it takes the screenshot.`,
    )}${h2('Choose stories')}${p('Without a filter you get all of them. Use these to check fewer:')}${code(
      'frontguard.config.ts',
      `export default {
  version: 1,
  baseUrl: 'http://localhost:3000',
  storybook: {
    url: 'http://localhost:6006',
    stories: ['Button/*', 'forms-input--filled', 'Marketing'],
    exclude: ['*--loading'],
  },
}`,
    )}${p(
      `Both lists take a pattern (${ic('Button/*')}), the id of a story (${ic('forms-input--filled')}) or the start of a title (${ic('Marketing')}). ${ic('exclude')} wins.`,
    )}${h2('Settings for one story')}${p('You can also keep them next to the story:')}${code(
      'Clock.stories.ts',
      `export const Ticking = {
  parameters: {
    frontguard: {
      viewports: [375, 1280],
      threshold: 0.005,
      ignore: [{ selector: '.seconds' }],
    },
  },
}`,
    )}${p(`Set ${ic('skip: true')} there to leave a story out.`)}${h2('Ladle and Histoire')}${p(
      `Use ${ic('ladle')} or ${ic('histoire')} instead of ${ic('storybook')}. They take the same filters, and either the ${ic('url')} of a running server or the ${ic('dir')} of a build. For Histoire, the ${ic('url')} has to serve a build too, because its list of stories is only there. Frontguard only reads the list of stories from ${ic('dir')}. So serve that folder, and set ${ic('baseUrl')} to its address.`,
    )}`,
  ),

  makeArticle(
    'integrations/mcp',
    'MCP server',
    'Features',
    `${lead(
      'Connect Claude Code, Cursor or another coding agent to your last run. It can then see what regressed, which element it was and where on the page.',
    )}${npmNote(
      `In ${PUBLISHED_VERSION} this server cannot read a report on your machine, so the setup below does not work with it yet.`,
    )}${h2('Set it up')}${p('Save the result of a run where the server can read it:')}${code(
      'terminal',
      `$ mkdir -p frontguard-report
$ npx -p @frontguard/cli frontguard run --output json &gt; frontguard-report/report.json`,
    )}${p(
      'Exit code 1 is fine here. It means there is something to look at. If it is 2, fix the error first.',
    )}${p(
      `Then tell your agent about the server. Claude Code reads ${ic('.mcp.json')} in your project, and Cursor takes the same in ${ic('.cursor/mcp.json')}.`,
    )}${code(
      '.mcp.json',
      `{
  "mcpServers": {
    "frontguard": {
      "command": "npx",
      "args": ["-y", "@frontguard/mcp"],
      "env": {
        "FRONTGUARD_LOCAL_REPORT": "./frontguard-report/report.json"
      }
    }
  }
}`,
    )}${p(
      'Start your agent in the project folder, or write the full path of the report. Nothing leaves your machine, and you do not need an account.',
    )}${h2('Use it')}${p(
      'Ask in your own words, for example “What regressed in the last run, and which element is it?” A good way to work:',
    )}${steps([
      {
        title: 'Find the change.',
        body: `The agent calls ${ic('list_regressions')} with ${ic('{"pr_id": "latest"}')}. The worst come first, each with a ${ic('diffId')}.`,
      },
      {
        title: 'Look closer.',
        body: `With that id it calls ${ic('inspect_diff_cluster_dom')} and gets the changed areas and the elements under them.`,
      },
      {
        title: 'Fix and check.',
        body: `It changes the code and runs the first command again. The report has to be written again after every run, or the agent reads an old one.`,
      },
    ])}${h2('Tools')}${reference(
      ['Tool', 'Arguments', 'What the agent gets'],
      [
        [
          'list_regressions',
          'pr_id; optional repo, limit, cursor',
          'What the run found, worst first, 25 at a time, with separate counts for regressions, changes under the limit and pages that could not be compared. It also names the pages that the run did not check. Takes a pull request number, a run id, or “latest”.',
        ],
        [
          'inspect_diff_cluster_dom',
          'diff_id; optional cluster_id',
          'The changed areas of one page: position, element, and the AI description if there is one.',
        ],
        [
          'get_suggested_fix',
          'diff_id',
          'The suggested CSS fix, if the run made one. That needs a model and generateFixes.',
        ],
        [
          'verify_css_patch',
          'diff_id, css_patch, target_selector',
          'Whether a CSS change is valid, safe and aimed at a changed element. It renders nothing, so run Frontguard again to be sure.',
        ],
        [
          'recent_runs',
          'optional repo, branch, limit',
          'The runs it knows about. With a local report that is one.',
        ],
        [
          'list_horizontal_overflow',
          'optional run_id, flagged_only, limit, cursor',
          'Elements that stick out of the page on the right. They do not change the result of a run.',
        ],
        [
          'promote_baseline',
          'run_id, confirm_reviewed: true; optional routes',
          'Approves a whole run in a Cloud API and makes its screenshots the baselines there, except of pages that were not compared, that another reviewer rejected or whose new screenshot was not stored. It never changes your git baselines. Off by default.',
        ],
        [
          'accept_baseline',
          'run_id, confirm_all_<wbr>regressions_<wbr>reviewed: true',
          'The same approval, without a list of pages. Off by default.',
        ],
      ],
    )}${h2('It cannot approve for you')}${p(
      `An agent can read your report. It cannot change a baseline. The last two tools exist only if you set ${ic('FRONTGUARD_MCP_WRITES=1')}, they refuse to work with a local report, and an agent should not use them: saying that it reviewed something is not a review.`,
    )}${p(
      `You approve with the CLI: ${ic('frontguard update-baselines --confirm-baselines')} or ${ic('frontguard review')}.`,
    )}${h2('With a Cloud API')}${p(
      `The server can also read runs from a Cloud API, with ${ic('FRONTGUARD_API_URL')} and ${ic('FRONTGUARD_API_KEY')}. There is no working hosted default, so that needs a ${a('/docs/guides/cloud-api', 'deployment of your own')}.`,
    )}${p(
      `It speaks the 2025-11-25 and 2026-07-28 versions of the protocol.`,
    )}`,
  ),

  makeArticle(
    'guides/ai-analysis',
    'AI review',
    'Features',
    `${lead(
      'A model can describe each change in a sentence or two, so you know where to look first. It is off until you add a provider and your own key, and it never changes whether a run passes.',
    )}${npmNote(
      `${PUBLISHED_VERSION} knows only OpenAI and Anthropic, and you have to set ${ic('model')} yourself.`,
    )}${h2('Turn it on')}${code(
      'frontguard.config.ts',
      `export default {
  version: 1,
  baseUrl: 'http://localhost:3000',
  ai: { provider: 'openai' },
}`,
    )}${p('Put your key in the environment, not in the config:')}${table(
      ['Provider', 'provider', 'Model unless you set one', 'Key'],
      [
        ['OpenAI', ic('openai'), ic('gpt-6-luna'), ic('FRONTGUARD_OPENAI_KEY')],
        ['Anthropic', ic('anthropic'), ic('claude-sonnet-5-5'), ic('FRONTGUARD_ANTHROPIC_KEY')],
        ['Google Gemini', ic('gemini'), ic('gemini-3.5-flash-lite'), ic('FRONTGUARD_GEMINI_KEY')],
        [
          'OpenRouter, Ollama, vLLM',
          `${ic('openai')} and ${ic('baseUrl')}`,
          'Any model that reads images',
          ic('FRONTGUARD_OPENAI_KEY'),
        ],
      ],
    )}${p(
      `The usual names, such as ${ic('OPENAI_API_KEY')}, work too. Your provider bills you for the calls.`,
    )}${h2('What it tells you')}${p(
      'You see it next to each change in the terminal, the report and the pull request comment:',
    )}${list([
      `what it thinks the change is: ${ic('regression')}, ${ic('intentional')} or ${ic('content_update')}`,
      'how sure it is, and how bad',
      'what changed, in words',
    ])}${p('It is a hint, not a verdict. Pixels decide whether the run passes, also when the model disagrees.')}${h2(
      'What leaves your machine',
    )}${p('For each page that changed, also when the change is under the limit, these go straight to the provider you chose:')}${list([
      'the baseline, the new screenshot and the picture of the changed pixels, at most 800 pixels wide and 2,400 tall. A taller page is cropped around the change',
      'for up to five changed areas, the selector and up to 40 characters of the text in it',
      'the path of the page, its width, the browser, the mode, and how much of it changed',
      'with the accessibility plugin, the names of the rules that the page breaks',
    ])}${p(
      `With ${ic('generateFixes')}, a second request for each regression sends the same again, together with the first answer.`,
    )}${p(
      `Set ${ic('redactSensitive: true')} to cover passwords, card fields and marked elements before the screenshot is taken. To send nothing out at all, use a model on your own machine:`,
    )}${code(
      'frontguard.config.ts',
      `export default {
  version: 1,
  baseUrl: 'http://localhost:3000',
  ai: {
    provider: 'openai',
    model: 'llama3.2-vision',
    baseUrl: 'http://localhost:11434/v1', // Ollama. A model on your computer needs no key
  },
}`,
    )}${h2('Limits')}${reference(
      ['Setting', 'Default', 'What it does'],
      [
        ['maxCalls', '50', 'Requests to the model in one run: one for each changed picture, and one more for each fix. The rest is compared without a description.'],
        ['maxOutputTokens', 'set for you', 'How long an answer may be.'],
        ['timeoutMs', 'set for you', 'How long to wait for an answer, up to 300000.'],
        ['allowFallback', 'false', 'Lets Anthropic answer with another model when the first one refuses.'],
      ],
    )}${p('If the calls themselves fail, for example because of a wrong key, the run prints why. The result and the exit code stay those of the pixels.')}${h2(
      'How accurate is it?',
    )}${p(
      'We have not published an accuracy figure, because we have not measured one that would hold for your pages. In a checkout of our repository you can compare models on a set of made-up cases:',
    )}${code('terminal', `$ npm run eval:ai --workspace=packages/cli`)}${p(
      `Add ${ic('-- --mock')} to try the script without a key.`,
    )}`,
  ),

  makeArticle(
    'guides/ai-fixes',
    'AI fixes',
    'Features',
    `${note(
      'Experimental.',
      'Suggesting a fix and checking it are separate opt-ins. A suggestion can be wrong, checked or not.',
    )}${lead(
      'Frontguard can ask the model for a small CSS change that would undo a regression, and try it in a browser before it shows it to you. It never edits your files.',
    )}${h2('Turn it on')}${p(`This needs an ${a('/docs/guides/ai-analysis', 'AI provider')}.`)}${code(
      'frontguard.config.ts',
      `export default {
  version: 1,
  baseUrl: 'http://localhost:3000',
  ai: { provider: 'openai' },
  generateFixes: true, // suggest a fix
  verifyFixes: true, // and try it out
}`,
    )}${h2('What you get')}${p(
      'The report shows the CSS under the regression it is for, with one of these:',
    )}${table(
      ['It says', 'What it means'],
      [
        ['Verified', 'With this CSS, the page matched its baseline again.'],
        ['Not verified', 'It was tried and did not bring the page back.'],
        ['Not tested yet', `${ic('verifyFixes')} is off.`],
      ],
    )}${p(
      `Verified says something about one page at one width. Read the CSS, put it where it belongs in your code, and run Frontguard again. ${a('/docs/sandbox', 'How fixes are checked')}`,
    )}${h2('Let it learn')}${p(
      `Tell Frontguard which suggestions were good. The terminal and the report show the name of each one, such as ${ic('3fa94c1e')}. Frontguard keeps them on your machine, in ${ic('.frontguard/fix-patterns.db')}, and uses one again without asking the model once it was accepted three times and never rejected.`,
    )}${code(
      'terminal',
      `# this suggestion was good, the other one was not
$ npx -p @frontguard/cli frontguard accept-fix 3fa94c1e
$ npx -p @frontguard/cli frontguard reject-fix b07d52a8

# save them to a file, for example to share them
$ npx -p @frontguard/cli frontguard export-patterns &gt; patterns.json`,
    )}${p('A verified fix still waits for you to accept it. None of this changes a baseline.')}`,
  ),

  makeArticle(
    'sandbox',
    'How fixes are checked',
    'Features',
    `${note(
      'Experimental.',
      'Verified and Not verified describe what one test showed. They are not correctness guarantees.',
    )}${lead(
      `With ${ic('verifyFixes')} on, Frontguard tries a suggested CSS fix in a separate browser and compares the result with your baseline.`,
    )}${h2('The check')}${steps([
      {
        title: 'Read it.',
        body: `CSS that hides things (${ic('display: none')}, ${ic('visibility: hidden')}, ${ic('opacity: 0')}) or loads something from elsewhere (${ic('@import')}, ${ic('url()')}) is refused. Hiding a broken button is not a fix.`,
      },
      {
        title: 'Try it.',
        body: 'Frontguard opens the page at the same width in a browser of its own, adds the CSS and takes a new screenshot.',
      },
      {
        title: 'Compare it.',
        body: `If a normal run would now pass this page, the fix is verified.`,
      },
    ])}${p(
      'If any of this fails or takes too long, the fix is marked as not verified. The regression stays a regression either way, so your CI still fails until the code is fixed.',
    )}${h2('Where it runs')}${reference(
      ['fixSandbox', 'What it does'],
      [
        ['local', 'The default. A separate browser on the same machine.'],
        [
          'daytona',
          `A Daytona sandbox, for a site that Daytona can open. Needs ${ic('DAYTONA_API_KEY')} and a snapshot in your account, which ${ic('npx tsx scripts/build-daytona-snapshot.ts')} makes in a copy of our repository. It does not know your modes, login, ignored areas or frozen clock. If it cannot start, or the site is on your machine, Frontguard says so and uses the local one.`,
        ],
      ],
    )}`,
  ),

  makeArticle(
    'guides/accessibility',
    'Accessibility checks',
    'Features',
    `${lead(
      'Run axe-core on the same pages, at the same widths, in the same run. You get missing labels, low contrast and wrong roles next to the visual changes.',
    )}${h2('Turn it on')}${p(
      'Your config imports the plugin, so the CLI has to be in your project. axe-core comes with it.',
    )}${code('terminal', `$ npm install -D @frontguard/cli`)}${code(
      'frontguard.config.ts',
      `import { createAccessibilityPlugin } from '@frontguard/cli/plugins'

export default {
  version: 1,
  baseUrl: 'http://localhost:3000',
  routes: ['/', '/pricing', '/checkout'],
  plugins: [
    createAccessibilityPlugin({
      impact: 'serious', // leave out smaller problems
      failOnViolation: true,
    }),
  ],
}`,
    )}${p(
      `If your setup skips optional packages, add ${ic('@axe-core/playwright')} yourself.`,
    )}${h2('Options')}${reference(
      ['Option', 'Default', 'What it does'],
      [
        [
          'impact',
          'minor',
          `The mildest problem to report: ${ic('minor')}, ${ic('moderate')}, ${ic('serious')} or ${ic('critical')}.`,
        ],
        [
          'failOnViolation',
          'false',
          `Makes the run fail, with exit code 2, on what it reports. Without ${ic('impact')} it fails on serious and critical problems only.`,
        ],
        ['rules', 'all', `Runs only these axe rules, by id, such as ${ic('color-contrast')}.`],
        ['excludeRules', 'none', 'Skips these axe rules. There is no way to skip an element.'],
      ],
    )}${p(
      `With ${ic('failOnViolation: true')}, ${ic('frontguard update-baselines')} and ${ic('frontguard review')} save nothing either until the problems are gone.`,
    )}${h2('What it cannot tell you')}${p(
      'Automated rules find some problems, not all. They cannot tell whether someone gets stuck with a keyboard, or whether a screen reader makes sense. A page without findings is not a page that meets WCAG, so try it yourself too.',
    )}`,
  ),

  makeArticle(
    'guides/performance-budgets',
    'Performance budgets',
    'Features',
    `${note(
      'Experimental.',
      'Use the numbers as a hint. This is not a verified standalone CI gate.',
    )}${lead(
      'Frontguard already loads every page in a real browser. This plugin reads how long that took and how much was loaded, and tells you when a page goes over your limits.',
    )}${h2('Turn it on')}${p('Add the CLI to your project first, because your config imports the plugin.')}${code(
      'frontguard.config.ts',
      `import { createPerfBudgetPlugin } from '@frontguard/cli/plugins'

export default {
  version: 1,
  baseUrl: 'http://localhost:3000',
  routes: ['/', '/pricing', '/dashboard'],
  plugins: [
    createPerfBudgetPlugin({
      budgets: {
        lcp: 2500,
        cls: 0.1,
        ttfb: 600,
        maxPageWeight: 1500,
      },
    }),
  ],
}`,
    )}${h2('Budgets')}${reference(
      ['Budget', 'Unit', 'What it limits'],
      [
        ['lcp', 'milliseconds', 'Time until the largest thing on the page is visible.'],
        ['cls', 'score', 'How much the page jumps around while it loads.'],
        ['tbt', 'milliseconds', 'A rough guess from how long the HTML took to load. It does not measure blocking time.'],
        ['ttfb', 'milliseconds', 'Time until the server answers.'],
        ['maxPageWeight', 'KB', 'Files the page loads, without the HTML itself. Files from other sites often report no size.'],
        ['maxRequests', 'count', 'Number of files the page loads, without the HTML itself.'],
      ],
    )}${h2('Compare with the last run')}${p(
      `Set ${ic('trackRegressions: true')} to also hear when LCP, CLS, TTFB or the page weight got more than 20% worse since the last run (and a time at least 50 ms), or when the page did not shift before and now does. ${ic('regressionThreshold')} changes the 20%.`,
    )}${p(
      `${ic('failOnBudgetExceeded: true')} makes the run fail, and ${ic('frontguard monitor')} too. Your laptop, your CI and your users are not equally fast, so expect numbers to move, and keep the performance check you trust for releases.`,
    )}`,
  ),

  makeArticle(
    'guides/third-party-scripts',
    'Third-party scripts',
    'Features',
    `${lead(
      'Find out when a page starts loading a script from somewhere new. This plugin keeps a list of the sites your pages load scripts from and tells you what was added or removed since the last run.',
    )}${h2('Turn it on')}${p('Add the CLI to your project first, because your config imports the plugin.')}${code(
      'frontguard.config.ts',
      `import { createThirdPartyScriptPlugin } from '@frontguard/cli/plugins'

export default {
  version: 1,
  baseUrl: 'http://localhost:3000',
  plugins: [createThirdPartyScriptPlugin()],
}`,
    )}${p(
      `The first run only makes the list, in ${ic('.frontguard/script-inventory/')}. From the second run on, changes show up in the terminal and in the report. They do not make a run fail.`,
    )}${p(
      'In CI that folder is gone after each run. Cache it if you want to hear about changes there.',
    )}${h2('Keep scripts out of screenshots')}${p(
      `Chat bubbles and ads also make pages look different every time. ${a('/docs/cli/configuration#keep-pages-still', ic('blockUrls'))} stops them from loading.`,
    )}${h2('What it cannot tell you')}${p(
      'A new script is something to look at. The plugin does not know whether it is harmful, or whether it caused a visual change.',
    )}`,
  ),

  makeArticle(
    'guides/figma-and-text',
    'Figma and text checks',
    'Features',
    `${lead(
      'Two plugins that come with the CLI. One compares your pages with their Figma designs, the other notices when the text of a page changes. Neither changes whether a run passes.',
    )}${p('Add the CLI to your project first, because your config imports the plugins.')}${h2('Compare with Figma')}${p(
      `Set a Figma access token in ${ic('FIGMA_ACCESS_TOKEN')} and say which frame belongs to which page. Without a token the plugin prints a warning and does nothing.`,
    )}${code(
      'frontguard.config.ts',
      `import { createFigmaPlugin } from '@frontguard/cli/plugins'

export default {
  version: 1,
  baseUrl: 'http://localhost:3000',
  routes: ['/', '/pricing'],
  plugins: [
    createFigmaPlugin({
      fileKey: 'abc123', // from the address of your Figma file
      pages: { '/': '1:2', '/pricing': '1:34' }, // the node id of each frame
    }),
  ],
}`,
    )}${reference(
      ['Option', 'Default', 'What it does'],
      [
        ['fileKey', 'required', 'The Figma file.'],
        ['pages', 'required', 'The frame for each page, by its node id.'],
        ['tolerance', '0.05', 'How much may differ before a page is listed. 0.05 is 5% of its pixels.'],
        ['scale', '2', 'The size Figma exports the frame at.'],
      ],
    )}${p(
      `Each page gets a second result beside its own, a comparison with the design. A page over the limit is listed as different from the design. It does not fail the run, cannot be saved as a baseline and is not sent to an AI model. In the JSON it has ${ic('design.tolerance')}. The design is stretched to the size of the screenshot, so make the frame as wide as the page you check. Browsers and Figma draw text differently, so expect some difference on every page.`,
    )}${h2('Notice changed text')}${p(
      'This plugin saves text next to your baselines and compares it on every run. Turn on at least one of the three:',
    )}${code(
      'frontguard.config.ts',
      `import { createTextSnapshotPlugin } from '@frontguard/cli/plugins'

export default {
  version: 1,
  baseUrl: 'http://localhost:3000',
  plugins: [
    createTextSnapshotPlugin({
      aria: true,
      markdown: '#release-notes',
    }),
  ],
}`,
    )}${reference(
      ['Option', 'Default', 'What it does'],
      [
        ['aria', 'false', `Saves the names and roles a screen reader gets, and what is in the form fields. Elements that ${ic('ignore')} hides are not in it. Set ${ic('redactSensitive')} if a page shows a password or a card number. It finds fields by their type, ${ic('autocomplete')} or name: mark others with ${ic('data-sensitive')}.`],
        ['json', 'none', `Saves the text of this selector as ${ic('.json')}. Elements below it that ${ic('ignore')} hides are not in it.`],
        ['markdown', 'none', `Saves the text of this selector as ${ic('.md')}, also without what ${ic('ignore')} hides.`],
      ],
    )}${p(
      'A page without the element has no such text, and that is not an error. If a page had one and the element is gone, the report says that the text changed. If you check all pages and none has the element or a saved text, Frontguard warns you, because the selector may have a typing mistake. When you save, it names the pages without the element. If a text comes late, wait for it first.',
    )}${p(
      `Changed text shows up in the terminal, the report and the pull request comment. If the page is a regression or new, ${ic('frontguard review')} saves the text with the picture. If the picture is within the limit, save the new text with ${ic('frontguard update-baselines --confirm-baselines')}. The plugin opens every page a second time, so a run takes longer.`,
    )}`,
  ),

  makeArticle(
    'guides/production-monitoring',
    'Monitoring a live site',
    'Features',
    `${lead(
      `${ic('frontguard monitor')} opens a live address, compares it with a baseline and tells you when it drifts. You run it: by hand, from cron or from CI. There is no hosted version.`,
    )}${npmNote(
      `Do not use ${ic('monitor')} in ${PUBLISHED_VERSION}. It passes without comparing anything. Save baselines and put ${ic('frontguard run --url https://example.com')} on a schedule instead.`,
    )}${h2('Save the first pictures')}${p('Check the address once. It fails, because there is nothing to compare with yet:')}${code(
      'terminal',
      `$ npx -p @frontguard/cli frontguard monitor --url https://example.com --once`,
    )}${p(
      `Look at the pictures in ${ic('frontguard-report/report.html')}. If the site looks right, save them and push them:`,
    )}${code(
      'terminal',
      `$ npx -p @frontguard/cli frontguard review --all --confirm-baselines
$ git push origin frontguard-baselines`,
    )}${p('Do the same after every release that is meant to change how the site looks.')}${h2('Save them on GitHub')}${p(
      'Text looks a little different on a Mac, on Windows and on Linux. If the pictures come from another system than the check, it may alert you for nothing. So if GitHub runs your schedule, let GitHub take them too, with this workflow:',
    )}${code(
      '.github/workflows/save-live-site.yml',
      `name: Save the look of the live site
on: workflow_dispatch

permissions:
  contents: write

jobs:
  save:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 22
      - run: npx -p @frontguard/cli playwright install --with-deps chromium
      # Exit code 1 means that something is new or looks different. That is fine here.
      - run: |
          npx -p @frontguard/cli frontguard monitor --url https://example.com --once ||
            [ $? -eq 1 ]
      - run: npx -p @frontguard/cli frontguard review --all --confirm-baselines
      - run: git push origin frontguard-baselines
      - uses: actions/upload-artifact@v7
        if: always()
        with:
          name: frontguard-report
          path: frontguard-report/`,
    )}${p(
      'Add it to your default branch and start it in the Actions tab, once now and again after every release that changes the look. Its report shows what it saved.',
    )}${h2('Run it on a schedule')}${p(
      'This GitHub workflow checks every hour. The job fails when the site drifts, and GitHub notifies the person who set the schedule.',
    )}${code(
      '.github/workflows/monitor.yml',
      `name: Check the live site
on:
  schedule:
    - cron: '17 * * * *' # every hour
  workflow_dispatch:

permissions:
  contents: read

jobs:
  monitor:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 22
      - run: npx -p @frontguard/cli playwright install --with-deps chromium
      - run: npx -p @frontguard/cli frontguard monitor --url https://example.com --once
      - uses: actions/upload-artifact@v7
        if: always()
        with:
          name: frontguard-report
          path: frontguard-report/`,
    )}${h2('Options')}${reference(
      ['Option', 'Default', 'What it does'],
      [
        ['--url', 'baseUrl', 'The address to check. Separate several with commas.'],
        [
          '--threshold',
          '0.05',
          `How much of a page may change before it alerts you. 0.05 is 5%. A broken button is often less than that, so choose a lower number for a page that rarely changes. If you pass a config with ${ic('--config')}, its ${ic('threshold')} is the default.`,
        ],
        ['--once', 'on', 'Checks once and stops.'],
        ['--interval', 'off', 'Keeps running and checks again after this many minutes.'],
        [
          '--webhook',
          'off',
          `Posts alerts as JSON to this address. ${a('/docs/integrations/slack', 'Slack needs a small adapter')}`,
        ],
        ['--history', 'off', 'Prints earlier results and stops.'],
        ['--limit', '20', `How many results ${ic('--history')} prints.`],
        ['--history-dir', '.frontguard/monitor-history', 'The folder that keeps the results.'],
      ],
    )}${p(
      `Earlier results are kept in ${ic('.frontguard/monitor-history')}. If a webhook call fails it is reported, but not tried again, so do not make it your only alarm.`,
    )}`,
  ),

  makeArticle(
    'guides/custom-plugins',
    'Writing a plugin',
    'Plugins',
    `${lead(
      'A plugin is an object with a name and one or more functions. Frontguard calls them at fixed moments in a run, so you can change what it checks or do something with the result.',
    )}${h2('Two examples')}${p(
      'Both go straight into your config. Add the CLI to your project first, so that the types are there.',
    )}${h3('Send the result somewhere')}${code(
      'frontguard.config.ts',
      `import type { FrontguardPlugin } from '@frontguard/cli/plugins'

const webhookPlugin: FrontguardPlugin = {
  name: 'ci-webhook',
  async afterRun({ summary }) {
    if (summary.regressions &gt; 0 &amp;&amp; process.env.CI_ALERT_URL) {
      const response = await fetch(process.env.CI_ALERT_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          regressions: summary.regressions,
          total: summary.total,
        }),
      })
      if (!response.ok) throw new Error('Alert delivery failed')
    }
  },
}

export default {
  version: 1,
  baseUrl: 'http://localhost:3000',
  plugins: [webhookPlugin],
}`,
    )}${h3('Change the settings of a run')}${code(
      'frontguard.config.ts',
      `import type { FrontguardPlugin } from '@frontguard/cli/plugins'

const adminPlugin: FrontguardPlugin = {
  name: 'sign-in-as-admin',
  beforeRender({ routes, config }) {
    const auth = { storageState: '.auth/admin.json' }
    return { routes, config: { ...config, auth } }
  },
}

export default {
  version: 1,
  baseUrl: 'http://localhost:3000',
  routes: ['/dashboard', '/billing'],
  plugins: [adminPlugin],
}`,
    )}${h2('When your code runs')}${p(
      'In this order. Every function is optional and may be async. With several plugins, they run in the order of your list.',
    )}${reference(
      ['Function', 'What it is for'],
      [
        ['setup(ctx)', 'Before anything else. Check your options here.'],
        ['beforeDiscover(config)', 'Return the config to look for pages with.'],
        ['afterDiscover(routes, config)', 'Return the pages to check. Add or drop some.'],
        ['beforeRender({ routes, config })', 'Return both, changed as you like, before the screenshots.'],
        ['afterRender(screenshots, ctx)', 'Look at the screenshots, or return other ones.'],
        ['afterCompare(diffs, ctx)', 'Look at the results of the comparison, or return other ones.'],
        ['afterRun(result, ctx)', `The whole result, before the report is written. ${ic('baselineUpdate')} is true when baselines are being saved.`],
        ['onError(error, stage)', 'Something failed. The run ends with exit code 2 and without a report. Return true to print a general message in place of the error, for example when your plugin has reported it already.'],
        ['teardown()', 'At the very end, in reverse order. Close what you opened.'],
      ],
    )}${p('Your code gets settings and results. It does not get the open browser page. Saving baselines calls the same functions, except afterCompare, because nothing is compared.')}${h2('Share it')}${p(
      `To use a plugin in several projects, ${a('/docs/guides/create-plugin', 'make it a package')}. Pin the version of the CLI you tested it with, because these functions can still change.`,
    )}`,
  ),

  makeArticle(
    'guides/create-plugin',
    'Publishing a plugin',
    'Plugins',
    `${lead(
      'Start from a template, export a function that returns your plugin, and publish it on npm like any other package.',
    )}${h2('Start from a template')}${code('terminal', `$ npm create frontguard-plugin my-plugin`)}${p(
      `This makes a folder, ${ic('frontguard-plugin-my-plugin')}, with a plugin in TypeScript, a test and a README.`,
    )}${h2('Write it')}${p(
      `Export a function, so that people can pass options. ${a('/docs/guides/custom-plugins#when-your-code-runs', 'What a plugin can do')}`,
    )}${code(
      'src/index.ts',
      `import type { FrontguardPlugin } from '@frontguard/cli/plugins'

export interface StorageStateOptions {
  path: string
}

export function createStorageStatePlugin(options: StorageStateOptions): FrontguardPlugin {
  return {
    name: 'storage-state',
    beforeRender({ routes, config }) {
      return {
        routes,
        config: { ...config, auth: { storageState: options.path } },
      }
    },
  }
}

export default createStorageStatePlugin`,
    )}${list([
      `Name ${ic('@frontguard/cli')} as a peer dependency, with the versions you tested.`,
      `Test it with a few made-up pages and results.`,
      `Close files and connections in ${ic('teardown')}.`,
    ])}${h2('Publish it')}${p(
      `Call the package ${ic('frontguard-plugin-')} and a name, or put that after your scope. Then this works, in a project that uses npm, pnpm, Yarn or bun:`,
    )}${code('terminal', `$ npx -p @frontguard/cli frontguard plugin install my-plugin`)}${p(
      'We do not keep a list of plugins, and we do not check them. Read the code of one before you install it: it runs with the same rights as your own.',
    )}`,
  ),

  makeArticle(
    'guides/migrate-from-backstopjs',
    'From BackstopJS',
    'Coming from another tool',
    `${lead(
      'You move your scenarios by hand. Most of them become a path in a list. Keep BackstopJS in your CI until you trust the new results.',
    )}${h2('Move your config')}${table(
      ['BackstopJS', 'Frontguard', 'Keep in mind'],
      [
        [
          ic('scenarios[].url'),
          `${ic('baseUrl')} and ${ic('routes')}`,
          'The address goes into one place, the paths into a list.',
        ],
        [ic('viewports'), ic('viewports: [375, 1440]'), `Widths only. ${ic('viewportHeight')} sets the height.`],
        [ic('misMatchThreshold: 1.5'), ic('threshold: 0.015'), 'Divide by 100. BackstopJS counts in percent.'],
        [ic('hideSelectors'), ic("ignore: [{ selector: '.ad' }]"), 'The element is hidden and keeps its space.'],
        [
          ic('removeSelectors'),
          ic("ignore: [{ selector: '.ad' }]"),
          'There is no way to take an element out of the page, so its space stays.',
        ],
        [ic('readySelector'), ic('waitForSelector'), 'Set it on the page it belongs to.'],
        [ic('delay'), ic('waitForStability: true'), 'Waits until the page stops changing, not for a fixed time.'],
        [
          `${ic('clickSelector')}, ${ic('hoverSelector')}`,
          ic('actions'),
          `A list of steps for one page. ${a('/docs/cli/configuration#do-something-first', 'Do something first')}`,
        ],
      ],
    )}${p('A small example. This:')}${code(
      'backstop.json',
      `{
  "viewports": [{ "label": "desktop", "width": 1440, "height": 900 }],
  "scenarios": [
    {
      "label": "Pricing",
      "url": "http://localhost:3000/pricing",
      "hideSelectors": [".chat-widget"],
      "misMatchThreshold": 1
    }
  ]
}`,
    )}${p('becomes this:')}${code(
      'frontguard.config.ts',
      `export default {
  version: 1,
  baseUrl: 'http://localhost:3000',
  routes: ['/pricing'],
  viewports: [1440],
  viewportHeight: 900,
  ignore: [{ selector: '.chat-widget' }],
  threshold: 0.01,
}`,
    )}${h2('Make new baselines')}${p(
      `Do not copy the pictures from ${ic('bitmaps_reference')}. They were taken with another browser version and are named differently. ${a('/docs/quick-start#approve-your-pages', 'Save new ones')} while your app looks right.`,
    )}`,
  ),

  makeArticle(
    'guides/migrate-from-lost-pixel',
    'From Lost Pixel',
    'Coming from another tool',
    `${lead(
      'You move your page shots by hand, and point Frontguard at your Storybook. Keep both tools in your CI until you trust the new results.',
    )}${h2('Move your config')}${table(
      ['Lost Pixel', 'Frontguard', 'Keep in mind'],
      [
        [
          ic('pageShots'),
          `${ic('baseUrl')} and ${ic('routes')}`,
          'A list of paths. A page with its own settings is an object.',
        ],
        [
          ic('storybookShots'),
          ic("storybook: { url: 'http://localhost:6006' }"),
          `Needs a running Storybook. ${a('/docs/integrations/storybook', 'Storybook')}`,
        ],
        [ic('threshold: 0.01'), ic('threshold: 0.01'), 'The same 1%.'],
        [
          ic('waitBeforeScreenshot'),
          ic('waitForStability: true'),
          'Waits until the page stops changing, not for a fixed time.',
        ],
      ],
    )}${p(
      `One config checks pages or stories. When it has ${ic('routes')}, your stories are left out. If you want both, make two:`,
    )}${code(
      'frontguard.config.ts',
      `export default {
  version: 1,
  baseUrl: 'http://localhost:3000',
  routes: ['/', '/pricing', '/login'],
  threshold: 0.01,
}`,
    )}${code(
      'frontguard.stories.config.ts',
      `export default {
  version: 1,
  project: 'stories',
  baseUrl: 'http://localhost:6006',
  storybook: { url: 'http://localhost:6006' },
  threshold: 0.01,
  outputDir: './frontguard-stories-report',
}`,
    )}${p(`Pick the second one with ${ic('--config frontguard.stories.config.ts')}, and add ${ic('frontguard-stories-report')} to ${ic('.gitignore')}. With ${ic('project')}, the stories have baselines of their own, which nothing done with the first config can change.`)}${h2(
      'Make new baselines',
    )}${p(
      `Do not copy the pictures from ${ic('.lostpixel/baseline')}. ${a('/docs/quick-start#approve-your-pages', 'Save new ones')} while your app looks right. Frontguard cannot take over approvals from Lost Pixel.`,
    )}${h2('Switch over')}${p(
      `When your pull requests pass with Frontguard for a while, delete the Lost Pixel workflow and ${ic('.lostpixel')}.`,
    )}`,
  ),

  makeArticle(
    'comparisons/frontguard-vs-argos',
    'Frontguard vs Argos',
    'Coming from another tool',
    `${lead(
      'Both are open source under the MIT license. Argos is a review service that your CI uploads screenshots to. Frontguard is a command that keeps everything in your own repository.',
    )}${table(
      ['', 'Frontguard', 'Argos'],
      [
        ['Where you review', 'In an HTML report on your machine', 'In a web app, with checks on GitHub and GitLab'],
        ['Account', 'None', 'Needed. You can host it yourself, but that is not officially supported'],
        ['Baselines', 'On a branch of your repository', 'In Argos'],
        ['Unsteady pages', 'Freeze, block or hide what moves', 'Stabilizes pages before the screenshot'],
        ['AI review', 'Optional, with your own key', 'Not built in'],
      ],
    )}${h2('Choose Argos if')}${p(
      'your team wants to review and approve together in a web app that somebody else runs. Frontguard has nothing like it today.',
    )}${h2('Choose Frontguard if')}${p(
      'you want no account and no uploads, or you want a coding agent to read the results on your machine.',
    )}${p('<a class="fg-link-alone" href="/comparisons">Compare all six tools</a>')}`,
  ),

  makeArticle(
    'comparisons/frontguard-vs-percy',
    'Frontguard vs Percy',
    'Coming from another tool',
    `${lead(
      'Percy, by BrowserStack, draws your pages in its cloud and gives your team a place to approve them. Frontguard takes the screenshots on your own machine and keeps them there.',
    )}${table(
      ['', 'Frontguard', 'Percy'],
      [
        ['Where pages are drawn', 'On your machine or your CI', 'In BrowserStack’s cloud, from an uploaded copy of the page'],
        ['Where you review', 'In an HTML report on your machine', 'In a web app, with approvals for teams'],
        ['Baselines', 'On a branch of your repository', 'In Percy'],
        ['Price', 'Free', 'Free up to 5,000 screenshots a month, then from $199 a month'],
      ],
    )}${h2('Choose Percy if')}${p(
      'you want many browsers without running them yourself, and a mature review tool for a larger team. Frontguard has neither.',
    )}${h2('Choose Frontguard if')}${p(
      'your pages must not leave your own machines, or you do not want to count screenshots.',
    )}${p('<a class="fg-link-alone" href="/comparisons">Compare all six tools</a>')}`,
  ),

  makeArticle(
    'comparisons/frontguard-vs-chromatic',
    'Frontguard vs Chromatic',
    'Coming from another tool',
    `${lead(
      'Chromatic publishes your Storybook and lets your team review it online. Frontguard checks whole pages of your app, or your stories, from the command line.',
    )}${table(
      ['', 'Frontguard', 'Chromatic'],
      [
        ['Made for', 'Whole pages, Playwright tests and Storybook', 'Storybook, and tests from Playwright or Cypress'],
        ['Where you review', 'In an HTML report on your machine', 'In a web app, with comments and sign-off'],
        ['Baselines', 'On a branch of your repository', 'In Chromatic'],
        ['Price', 'Free', 'Free up to 5,000 snapshots a month, then from $179 a month'],
      ],
    )}${h2('Choose Chromatic if')}${p(
      'your design system lives in Storybook, and designers should look at it and comment in the browser.',
    )}${h2('Choose Frontguard if')}${p(
      `you mostly care about the pages of your app, or you want to check your ${a('/docs/integrations/storybook', 'Storybook')} without uploading it.`,
    )}${p('<a class="fg-link-alone" href="/comparisons">Compare all six tools</a>')}`,
  ),

  makeArticle(
    'ci-cd/github-actions',
    'Packaged GitHub Action',
    'Not ready yet',
    `${note(
      'Pre-release Action.',
      `Do not use it yet. The external consumer smoke test, a run from a project that is not ours, is still to come. Use the ${a('/docs/guides/github-actions', 'workflow the CLI writes for you')}.`,
    )}${lead(
      'Our repository also has an Action that does the same as that workflow in a few lines. This page says what it will need, for people who want to look at it early.',
    )}${h2('Permissions')}${reference(
      ['Permission', 'When', 'What for'],
      [
        ['contents: read', 'Every check', 'To read your code and fetch your baselines.'],
        ['pull-requests: write', 'Only for comments', 'To leave a comment on the pull request.'],
        ['contents: write', 'Only to save baselines', 'To push the frontguard-baselines branch.'],
      ],
    )}${h2('Several jobs')}${p(
      `When more than one job checks a pull request, for example one per app, give each a ${ic('comment-key')}. It gets its own comment, and its report is called ${ic('frontguard-report-KEY')}. The jobs of a matrix are numbered for you.`,
    )}${p(
      `Two apps in one repository also need baselines of their own. Set ${ic('project')} to a different name in each config, and save the baselines of each app again. If you moved an app and Frontguard still refuses to save, set it as well.`,
    )}${h2('How it behaves')}${p('The Action is the repo-root action.yml. It works like this:')}${list([
      `A normal checkout does not bring the baselines, so the Action fetches ${ic('frontguard-baselines')} itself.`,
      `New baselines require the workflow to push that branch, in a run you start for it.`,
      `In a ${a('/docs/guides/github-actions#merge-queue', 'merge queue')} it checks every page and never writes baselines, whatever its other settings say.`,
    ])}`,
  ),

  makeArticle(
    'cross-os-rendering',
    'Cross-OS rendering',
    'Not ready yet',
    `${note(
      'Not validated.',
      'The container is repository-source-only: you build it yourself, and we have not measured whether two machines get the same pixels from it.',
    )}${lead(
      'macOS and Linux draw text differently, so a baseline from your Mac may not match your CI. Taking every screenshot in the same Linux container is meant to solve that.',
    )}${p(
      `Until then, the simple way is to ${a('/docs/guides/github-actions#approve-from-github', 'make your baselines in CI')}.`,
    )}${h2('Build the container')}${p('In a checkout of our repository, with Docker running:')}${code(
      'terminal',
      `$ npm ci
$ npm run build --workspace=packages/cli
$ npm pack ./packages/cli --pack-destination packages/cli/docker
$ mv packages/cli/docker/frontguard-cli-*.tgz packages/cli/docker/frontguard-cli.tgz
$ docker build --platform linux/amd64 -t frontguard/render:0.3.0 packages/cli/docker
$ docker image inspect frontguard/render:0.3.0`,
    )}${p('The image is not yet published, so Docker cannot download it for you.')}${h2('Use it')}${p(
      `In your own project, add ${ic('--docker')}. An app on ${ic('localhost')} is reached from inside the container without changing your config. The container also gets the variables that name the preview and the pull request, among them ${ic('GITHUB_TOKEN')}, so only use an image you built or trust.`,
    )}${code('terminal', `$ npx -p @frontguard/cli frontguard run --docker`)}`,
  ),

  makeArticle(
    'guides/cloud-api',
    'Cloud API',
    'Not ready yet',
    `${note(
      'There is no working hosted default.',
      'We do not run this service, and setting it up yourself is not a supported path yet. Nothing else in these docs needs it.',
    )}${lead(
      'The repository has the source of an API that stores runs and screenshots. This page is for people who want to read it or try it out.',
    )}${h2('What it is')}${p(
      `It lives in ${ic('packages/cloud-api')} and is made for Cloudflare Workers, with D1 for data and R2 for pictures. Tools that use it read its address and a key from the environment:`,
    )}${code(
      'terminal',
      `$ export FRONTGUARD_API_URL=https://your-frontguard-api.example.com
$ export FRONTGUARD_API_KEY=fg_your_key_here`,
    )}${h2('Endpoints')}${p(
      `These are the main ones. ${ic('/health')} and ${ic('/openapi.json')} are open; the rest need the key as a bearer token. The full description is in ${a('/openapi.json', 'openapi.json')}.`,
    )}${reference(
      ['Endpoint', 'What it does'],
      [
        ['GET /health', 'Says whether the service runs. It does not check the database.'],
        ['POST /v1/run', `Submits a run. It is processed later. Send an ${ic('Idempotency-Key')} header, and a retry does not start a second one.`],
        ['GET /v1/runs', 'Lists your recent runs.'],
        ['GET /v1/runs/{id}', 'Returns one run with the result of each page.'],
        ['DELETE /v1/runs/{id}', 'Deletes a run and its screenshots. If a screenshot cannot be deleted, the run stays and the answer is 503. Send it again.'],
        ['GET /v1/reports/{id}', 'Returns the HTML report of a finished run.'],
        [
          'POST /v1/baselines/{runId}/approve',
          'Approves a run and makes its screenshots the baselines of the API. It does not change the baselines in git.',
        ],
        ['GET /v1/usage', `Returns the runs and screenshots of this month. ${ic('teamId')} chooses a team.`],
        ['POST /v1/cas/check', 'Says which of these pictures it already has.'],
        ['PUT /v1/cas/blobs/{sha256}', 'Stores a picture under its checksum.'],
        ['GET /v1/cas/blobs/{sha256}', 'Returns a picture.'],
      ],
    )}${h2('Before you put real data in it')}${p(
      'Check for yourself that deployment, database migrations, backups, deletion and the separation between customers work. We have not.',
    )}`,
  ),

  makeArticle(
    'self-host',
    'Self-hosting',
    'Not ready yet',
    `${lead(
      `You do not need a server for Frontguard. The CLI, the Playwright plugin and the MCP server work on your own machine. This page is about hosting the optional ${a('/docs/guides/cloud-api', 'Cloud API')}.`,
    )}${h2('Where it stands')}${p(
      'There is no supported way to host it yet. The repository has a Docker Compose file on Node.js 26. It updates the database and starts the schedule when the container starts, but nobody has confirmed that it works from a clean checkout. The image that takes the screenshots is not published either.',
    )}${h2('What it is made of')}${table(
      ['Part', 'Where', 'Built on'],
      [
        ['API', ic('packages/cloud-api/'), 'Hono on Cloudflare Workers'],
        ['Data', ic('packages/cloud-api/src/db/'), 'Cloudflare D1. API keys are stored as hashes'],
        ['Pictures', ic('packages/cloud-api/src/routes/cas.ts'), 'Cloudflare R2, each stored under its checksum'],
      ],
    )}${p(
      'If you try it, use it for testing only. Check migrations, backups, deletion, sign-in and the separation between customers before real data goes in.',
    )}`,
  ),

  makeArticle(
    'integrations/netlify',
    'Netlify',
    'Not ready yet',
    `${lead('You can check a Netlify preview today, with the CLI and one option. The Netlify plugin is not ready.')}${h2(
      'Check a preview',
    )}${p('In your CI, after the preview is live, pass its address:')}${code(
      'terminal',
      `${npmFetch('$ ')}$ npx -p @frontguard/cli frontguard run --url "$DEPLOY_PRIME_URL"`,
    )}${p(
      `${ic('DEPLOY_PRIME_URL')} is what Netlify calls it in its own builds. In another CI, put the address there yourself.`,
    )}${h2('The plugin')}${p(
      `It is pre-release and not a verified marketplace plugin. It runs after the deploy, so it cannot stop one. It sets a status on the commit, ${ic('frontguard/netlify/&lt;site name&gt;')}, which your branch protection can require. The settings ${ic('projectId')}, ${ic('teamId')} and ${ic('waitMinutes')} say where the run belongs and how long to wait. A site that is not on GitHub needs a project id, and so does each of several sites built from one repository. It also needs a ${a('/docs/guides/cloud-api', 'Cloud API')}, and there is no working hosted default. The source is in ${ic('integrations/netlify')}.`,
    )}`,
  ),

  makeArticle(
    'integrations/slack',
    'Slack',
    'Not ready yet',
    `${lead(
      `You can send alerts from ${a('/docs/guides/production-monitoring', ic('frontguard monitor'))} to Slack today, with a small script in between. The Slack app is not ready.`,
    )}${h2('Send alerts to Slack')}${p(
      `Monitor posts JSON with ${ic('tool')}, ${ic('timestamp')}, ${ic('alerts')} and ${ic('summary')}. Slack wants a text, so it does not understand that. This script translates one into the other:`,
    )}${code(
      'slack-adapter.mjs',
      `import { createServer } from 'node:http'

if (!process.env.SLACK_WEBHOOK_URL) throw new Error('Set SLACK_WEBHOOK_URL')

createServer(async (req, res) =&gt; {
  if (req.method !== 'POST' || req.url !== '/alerts') {
    res.writeHead(404).end()
    return
  }
  try {
    let body = ''
    for await (const chunk of req) {
      body += chunk
      if (Buffer.byteLength(body) &gt; 65536) {
        res.writeHead(413).end('Alert too large')
        return
      }
    }
    const { summary } = JSON.parse(body)
    const response = await fetch(process.env.SLACK_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        text: 'Frontguard: ' + summary.alerted + ' of ' + summary.total + ' checks alerted',
      }),
      signal: AbortSignal.timeout(10000),
    })
    res.writeHead(response.ok ? 200 : 502).end()
  } catch {
    res.writeHead(502).end('Alert forwarding failed')
  }
}).listen(8788, '127.0.0.1')`,
    )}${p('Leave it running in one terminal:')}${code(
      'terminal',
      `$ SLACK_WEBHOOK_URL='https://hooks.slack.com/services/your/webhook/path' node slack-adapter.mjs`,
    )}${p('And point monitor at it in another:')}${code(
      'terminal',
      `$ npx -p @frontguard/cli frontguard monitor --url https://example.com --once --webhook http://127.0.0.1:8788/alerts`,
    )}${p(
      'It only listens on your own machine. A message that fails is not sent again, so do not make this your only alarm.',
    )}${h2('The Slack app')}${p(
      `It is pre-release and not a verified marketplace app. It is meant to check a page when you type ${ic('/frontguard status')} and its address in a channel. Every workspace needs a key of its own, for a ${a('/docs/guides/cloud-api', 'Cloud API')}, and there is no working hosted default. The source is in ${ic('integrations/slack-app')}.`,
    )}`,
  ),

  makeArticle(
    'integrations/vercel',
    'Vercel',
    'Not ready yet',
    `${lead('You can check a Vercel preview today, with the CLI and one option. The Vercel integration is not ready.')}${h2(
      'Check a preview',
    )}${p('In your CI, after the preview is live, pass its address:')}${code(
      'terminal',
      `${npmFetch('$ ')}$ npx -p @frontguard/cli frontguard run --url https://my-app-git-my-branch.vercel.app`,
    )}${h2('The integration')}${p(
      `It is pre-release and not a verified marketplace integration. It runs on Cloudflare Workers, checks previews only, and needs one key per installation. A site that is not on GitHub also needs a project id, and so does each of several Vercel projects built from one repository. It also needs a ${a('/docs/guides/cloud-api', 'Cloud API')}, and there is no working hosted default. The source is in ${ic('integrations/vercel')}.`,
    )}`,
  ),

  makeArticle(
    'integrations/github',
    'GitHub App',
    'Not ready yet',
    `${note(
      'Pre-release.',
      `This is source code, not a verified marketplace app. Use ${a('/docs/guides/github-actions', 'GitHub Actions')}, which does the same job today.`,
    )}${lead('The app is meant to check the preview of a pull request without a workflow file. Nobody runs it yet.')}${h2(
      'What to know first',
    )}${list([
      'It needs a Cloud API, and we do not run one.',
      `It reads ${ic('.github/frontguard.yml')}, ${ic('frontguard.config.json')} or the ${ic('frontguard')} key of ${ic('package.json')}. It never runs a config written in TypeScript or JavaScript. A ${ic('projectId')} there keeps two apps in one repository apart. One that does not exist is refused. When several projects deploy the same commit, ${ic('previewMatch')} names the environment or the host to test, for example ${ic('"*web*"')}, with the quotes.`,
      'Approving a run changes the baselines in the Cloud API, not the ones in git. Run the check on GitHub again after it.',
    ])}${p(`The source is in ${ic('integrations/github-app')}.`)}`,
  ),

  makeArticle(
    'results',
    'Validation results',
    'About',
    `${lead(
      'We ran Frontguard on five open source apps to see whether it raises false alarms. This is what came out, and what it does not tell you.',
    )}${table(
      ['What we measured', 'Result'],
      [
        ['Date', 'June 20, 2026'],
        ['Apps that started', '2 / 5'],
        ['Page rechecks that finished', '39 / 43'],
        ['False alarms among those', '0'],
        ['Machine', 'one macOS host'],
        ['AI review', 'off'],
        ['Version', '0.2.0'],
      ],
    )}${p(
      `A recheck restarts the app and compares a page that nobody changed with its own baseline. The four that did not finish ended in an error. ${a('https://github.com/ravidsrk/frontguard/blob/main/validation/results-v0.2.md', 'Read the full results')}`,
    )}${h2('What it shows')}${p(
      'On one machine, with nothing changed, the same page gave the same answer every time it could be opened.',
    )}${h2('What it does not show')}${list([
      'Whether Frontguard finds every bug. We did not put any in.',
      'How it does on Windows or Linux, or when two systems are mixed.',
      'How good the AI review is.',
      'Anything about the three apps that did not start.',
      'Whether the parts we call not ready work.',
    ])}`,
  ),

  makeArticle(
    'distribution',
    'Where to find Frontguard',
    'About',
    `${lead(
      `Frontguard is on npm, and its source is on ${a('https://github.com/ravidsrk/frontguard', 'GitHub')} under the MIT license. It is not in any app store or marketplace yet.`,
    )}${h2('Packages')}${table(
      ['Package', 'What it is'],
      [
        [ic('@frontguard/cli'), `The ${ic('frontguard')} command, with six ${a('/docs/guides/custom-plugins', 'plugins')} built in.`],
        [ic('@frontguard/playwright'), `${ic('visualTest')} for your Playwright tests.`],
        [ic('@frontguard/mcp'), 'The server for coding agents. Six tools to read, and two to write that are off.'],
        [ic('create-frontguard-plugin'), 'Starts a new plugin from a template.'],
        [ic('@frontguard/netlify-plugin'), 'Pre-release. Needs a Cloud API that you run.'],
      ],
    )}${h2('For machines')}${p('These files describe Frontguard to coding agents and other tools:')}${list([
      `${a('/llms.txt', '/llms.txt')} and ${a('/llms-full.txt', '/llms-full.txt')}, a summary and a longer one`,
      `${a('/agents.md', '/agents.md')}, instructions for coding agents`,
      `${a('/openapi.json', '/openapi.json')}, the Cloud API`,
    ])}`,
  ),
]

export const navGroups = articles.reduce<{ label: string; ids: string[] }[]>((groups, { section, id }) => {
  const current = groups.at(-1)
  if (current?.label === section) current.ids.push(id)
  else groups.push({ label: section, ids: [id] })
  return groups
}, [])

export const DOC_SLUGS: readonly string[] = articles.map((article) => article.id)
