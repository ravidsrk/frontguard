// Written by sample/build.mjs from a real run of the CLI. Do not edit by hand.

/** The CLI version that made this run. */
export const SAMPLE_VERSION = '0.3.0'

/** The sample shop's frontguard.config.ts when its baselines were saved. */
export const SAMPLE_CONFIG = `export default {
  version: 1,
  baseUrl: 'http://localhost:3000',
  routes: ['/', '/checkout', '/delivery'],
  viewports: [390, 1280],
  ignore: [
    {
      selector: '.now',
      description: 'Now spinning feed',
    },
  ],
};`

/** A piece of terminal text, and how the CLI styled it. */
export type TerminalPiece = readonly [text: string, style?: string]

/** What `frontguard run` printed for the sample shop. */
export const SAMPLE_RUN: ReadonlyArray<ReadonlyArray<TerminalPiece>> = [
  [['  '], ['Route                         ', 'bold'], [' 390px  ', 'dim'], [' '], [' 1280px ', 'dim']],
  [['  ────────────────────────────────────────────────', 'dim']],
  [['  /                                '], ['✓', 'green'], ['        '], ['✓', 'green'], ['    ']],
  [['  /checkout                        '], ['✘', 'red'], ['        '], ['✘', 'red'], ['    ']],
  [['  /delivery                        '], ['✓', 'green'], ['        '], ['✓', 'green'], ['    ']],
  [['  /gift-cards                      '], ['★', 'blue'], ['        '], ['★', 'blue'], ['    ']],
  [],
  [['  ✘ REGRESSIONS (2)', 'red bold']],
  [],
  [['    /checkout @ 390px', 'red']],
  [['    3.86% of pixels changed '], ['(limit 10%)', 'dim']],
  [['    Within the limit, but packed into one spot: 256 of 256 pixels in a 16×16 square (limit 64)', 'dim']],
  [['    '], ['button.pay', 'bold'], [' '], ['314×55px at (38, 851)', 'dim']],
  [['    Similarity: SSIM 96.8% · Chroma SSIM 3.0% · CW-SSIM 0.0%', 'dim']],
  [],
  [['    /checkout @ 1280px', 'red']],
  [['    1.51% of pixels changed '], ['(limit 10%)', 'dim']],
  [['    Within the limit, but packed into one spot: 256 of 256 pixels in a 16×16 square (limit 64)', 'dim']],
  [['    '], ['button.pay', 'bold'], [' '], ['316×56px at (804, 399)', 'dim']],
  [['    Similarity: SSIM 98.8% · Chroma SSIM 3.0% · CW-SSIM 0.0%', 'dim']],
  [],
  [['  ★ NEW PAGES (2) — no baseline to compare with yet', 'blue bold']],
  [],
  [['    /gift-cards '], ['@ 390px, 1280px', 'dim']],
  [],
  [['  '], ['2 regressions', 'red'], [' · ', 'dim'], ['4 passed', 'green'], [' · ', 'dim'], ['2 new', 'blue']],
  [['  Report: ./frontguard-report/report.html']],
  [['  Done in 2.5s (render 1.9s, compare 0.6s)', 'dim']],
  [],
  [['  Next: open the report to compare each one.']],
  [['  If a change is right, save it as the baseline:']],
  [['    '], ['npx -p @frontguard/cli frontguard review --confirm-baselines', 'cyan']],
]

/** The checkout page at 390 px, from the same output. */
export const SAMPLE_CHANGE = {
  route: '/checkout',
  selector: 'button.pay',
  percent: '3.86',
  limit: '10',
} as const
