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
  [['  Done in 2.7s (discover 0.0s, render 1.6s, compare 0.8s)', 'dim']],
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

export type SampleShot = {
  route: string
  /** What its pictures are called. */
  name: string
  viewport: number
  /** Height of the screenshot in pixels. */
  height: number
  /** The screenshot this run took. */
  image: string
  status: 'pass' | 'regression' | 'new'
  percent?: string
  selector?: string
  area?: { x: number; y: number; width: number; height: number }
  /** Where its frame on the film strip starts, in pixels from the top of the page. */
  from?: number
}

/** Every shot of the run, in the order of the config. */
export const SAMPLE_SHOTS: readonly SampleShot[] = [
  {
    "route": "/",
    "viewport": 390,
    "status": "pass",
    "name": "home",
    "height": 1189,
    "image": "/sample-report/images/0__root_390_chromium_0_current.png"
  },
  {
    "route": "/",
    "viewport": 1280,
    "status": "pass",
    "name": "home",
    "height": 1255,
    "image": "/sample-report/images/0__root_1280_chromium_1_current.png"
  },
  {
    "route": "/checkout",
    "viewport": 390,
    "status": "regression",
    "percent": "3.86",
    "selector": "button.pay",
    "area": {
      "x": 38,
      "y": 851,
      "width": 314,
      "height": 55
    },
    "name": "checkout",
    "height": 1092,
    "image": "/sample-report/images/1_checkout_390_chromium_0_current.png",
    "from": 316
  },
  {
    "route": "/checkout",
    "viewport": 1280,
    "status": "regression",
    "percent": "1.51",
    "selector": "button.pay",
    "area": {
      "x": 804,
      "y": 399,
      "width": 316,
      "height": 56
    },
    "name": "checkout",
    "height": 873,
    "image": "/sample-report/images/1_checkout_1280_chromium_1_current.png",
    "from": 0
  },
  {
    "route": "/delivery",
    "viewport": 390,
    "status": "pass",
    "name": "delivery",
    "height": 720,
    "image": "/sample-report/images/2_delivery_390_chromium_0_current.png"
  },
  {
    "route": "/delivery",
    "viewport": 1280,
    "status": "pass",
    "name": "delivery",
    "height": 720,
    "image": "/sample-report/images/2_delivery_1280_chromium_1_current.png"
  },
  {
    "route": "/gift-cards",
    "viewport": 390,
    "status": "new",
    "name": "gift-cards",
    "height": 904,
    "image": "/sample-report/images/3_gift_cards_390_chromium_0_current.png"
  },
  {
    "route": "/gift-cards",
    "viewport": 1280,
    "status": "new",
    "name": "gift-cards",
    "height": 720,
    "image": "/sample-report/images/3_gift_cards_1280_chromium_1_current.png"
  }
]
