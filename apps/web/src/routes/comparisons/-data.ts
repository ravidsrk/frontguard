/** The other tools as we found them on December 24, 2026. The sources are in docs/research.md. */
export const CHECKED_ON = 'December 2026'

export const VENDORS = ['Frontguard', 'Percy', 'Chromatic', 'BackstopJS', 'Lost Pixel', 'Argos'] as const

export interface MatrixRow {
  capability: string
  /** One per vendor, in the order above. ✓ is yes, ◐ partly and ✕ no, and any words follow the mark. */
  cells: readonly [string, string, string, string, string, string]
}

export const MATRIX_GROUPS: { name: string; rows: MatrixRow[] }[] = [
  {
    name: 'How it runs',
    rows: [
      { capability: 'Made for the command line', cells: ['✓', '✕', '✕', '✓', '✓', '✓'] },
      { capability: 'Works without a hosted service', cells: ['✓', '✕', '✕', '✓', '◐', '◐ unsupported'] },
      { capability: 'Same pixels on every system', cells: ['◐ not tested yet', '✓', '✓', '◐ with Docker', '✕', '✕'] },
    ],
  },
  {
    name: 'What it does',
    rows: [
      { capability: 'Checks Storybook', cells: ['✓', '✓', '✓', '✕', '✓', '✓'] },
      { capability: 'Several pictures, to rule out flicker', cells: ['◐ off at first', '◐', '◐', '✕', '✕', '◐'] },
      { capability: 'AI describes the change', cells: ['✓ optional', '✓ paid plans', '✕', '✕', '✕', '✕'] },
      { capability: 'AI suggests a fix and tries it', cells: ['◐ experimental', '◐ beta', '◐ beta', '✕', '✕', '✕'] },
      { capability: 'MCP server for coding agents', cells: ['◐ pre-release', '✓', '✓ beta', '✕', '✕', '✓'] },
      { capability: 'Results in the pull request', cells: ['◐ not released', '◐ summary', '◐ link', '✕', '◐', '◐ link'] },
    ],
  },
  {
    name: 'Price and terms',
    rows: [
      { capability: 'Open source', cells: ['✓ MIT', '✕', '◐', '✓', '◐', '✓ MIT'] },
      { capability: 'Free screenshots', cells: ['No limit', '5,000/mo', '5,000/mo, Chrome', 'No limit', '✕', '5,000/mo'] },
      { capability: 'First paid plan', cells: ['Waitlist', '$199/mo', '$179/mo', 'None', 'None', '$100/mo'] },
      { capability: 'Each extra screenshot', cells: ['Free', '$0.036', '$0.008', 'Free', '—', '$0.003'] },
      { capability: 'Single sign-on (SAML)', cells: ['✕', 'Not confirmed', '✓ Enterprise', '✕', '✕', '✓ costs extra'] },
      { capability: 'Development', cells: ['Active', 'Active', 'Active', 'Low activity', 'Ended', 'Active'] },
    ],
  },
]

export const MATRIX = MATRIX_GROUPS.flatMap((group) => group.rows)

/** When to choose which. The same advice stands in the docs article each one links to. */
export const TOOLS = [
  {
    name: 'Percy',
    about: 'A hosted review service by BrowserStack.',
    chooseThem: 'You want many browsers without running them yourself, and a mature review tool for a larger team.',
    chooseUs: 'Your pages must not leave your own machines, or you do not want to count screenshots.',
    link: { label: 'Frontguard vs Percy', doc: 'comparisons/frontguard-vs-percy' },
  },
  {
    name: 'Chromatic',
    about: 'Hosted reviews, made around Storybook.',
    chooseThem: 'Your design system lives in Storybook, and designers should comment on it in the browser.',
    chooseUs: 'You mostly care about the pages of your app, or want to check your Storybook without uploading it.',
    link: { label: 'Frontguard vs Chromatic', doc: 'comparisons/frontguard-vs-chromatic' },
  },
  {
    name: 'Argos',
    about: 'Open source, with a hosted review service.',
    chooseThem: 'Your team wants to review and approve together, in a web app that somebody else runs.',
    chooseUs: 'You want no account and no uploads, or a coding agent that reads the results on your machine.',
    link: { label: 'Frontguard vs Argos', doc: 'comparisons/frontguard-vs-argos' },
  },
  {
    name: 'BackstopJS',
    about: 'An open source classic, with little recent activity.',
    chooseThem: 'You already have it running, and you like that it is simple and easy to script.',
    chooseUs: 'You want pages found for you, the changed element named, and settings for pages that never hold still.',
    link: { label: 'Move from BackstopJS', doc: 'guides/migrate-from-backstopjs' },
  },
  {
    name: 'Lost Pixel',
    about: 'It ended in 2026, when its team joined Figma.',
    chooseThem: 'Its code is still there to read and run, but nobody works on it any more.',
    chooseUs: 'You need a replacement that checks both pages and a Storybook.',
    link: { label: 'Move from Lost Pixel', doc: 'guides/migrate-from-lost-pixel' },
  },
] as const
