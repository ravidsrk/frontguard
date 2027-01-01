# Design

How Frontguard looks, and why. It covers the website, the HTML report and the cloud dashboard. The
logo and the name are fixed. Everything else here was decided on 24 December 2026.

The values live in [branding/tokens.css](branding/tokens.css). `npm run sync:tokens` copies them into
each stylesheet, and `npm run check:tokens` fails when a copy is old or a color or a space is written
by hand.

## What the design has to do

Frontguard puts someone in front of screenshots and asks one question: did you mean to change this?
Two things follow.

- **The screenshot is the only colorful thing on the screen.** A tinted page changes how you see the
  colors next to it. The last design was warm black with amber, so every white page glared and every
  color looked cooler than it was.
- **A run is many pictures, and most are fine.** You need to see all of them at once and find the two
  that are not.

People have done this job with prints for a century, in a proofing booth, with a contact sheet and a
red grease pencil.

## Three directions

| | Proofing booth | Split field | Pixel grid |
| --- | --- | --- | --- |
| Idea | Neutral grey surround. A run is a strip of film, and a change gets a red pencil ring. | Every screen is cut down the middle, approved on the left and changed on the right. | The 16×16 square that decides a result becomes the grid for everything. |
| Good at | Showing a whole run at once. Judging color. Works in light and dark. | One very recognizable gesture, taken from the logo. | Explaining the algorithm. |
| Bad at | Needs real screenshots, so it cannot be filled with placeholder art. | Text pages and tables do not have two sides. Falls apart on a phone. | Fights with the screenshots it sits next to. Looks like any developer tool. |
| Verdict | **Chosen** | Kept as one part: the seam you drag | Kept as one figure, where the site explains the rule |

The proofing booth won because it answers the job of the product. The other two are pictures of the
brand and of the algorithm.

## The signature: film, pencil, seam

These three carry the identity. Nothing else decorates.

1. **Film.** Shots of a run sit side by side on a black strip with their route, width and result
   printed along the edge. It is always a real run. Film is black in both themes.
2. **Pencil.** A change is ringed by a loose red stroke that does not quite close. It
   marks the one change you are looking at. The others on the page have a thin straight outline, and the
   ring stays outside the change, so no pixel is covered.
3. **Seam.** The amber line between approved and changed. It comes from the split in the shield, and
   you can drag it wherever two versions overlap.

## Color

Light and dark are tuned one by one, not inverted. Light is the booth with the lamps on. Dark is a mid
grey rather than black, because a white screenshot on black glares.

| Token | Light | Dark | For |
| --- | --- | --- | --- |
| `bg` | `#e3e5e6` | `#26292c` | The booth: page ground, and what surrounds a screenshot |
| `sheet` | `#ffffff` | `#313539` | Paper: panels, tables, long text |
| `raised` | `#eff1f2` | `#3c4146` | Hover, code, a chosen row |
| `film` | `#15181b` | `#131517` | Film strips and terminal output |
| `ink` | `#15181b` | `#f2f3f4` | Headings, the main action, what is selected |
| `body` | `#3d4349` | `#cdd1d5` | Text |
| `mute` | `#596067` | `#abb1b7` | Notes and labels |
| `line` | `#c9cdd0` | `#474c52` | Hairlines |
| `line-strong` | `#767d83` | `#868d94` | Borders of controls |
| `fail` | `#b81d27` | `#ff938a` | A regression, an error |
| `pass` | `#146c43` | `#7bd39b` | A match |
| `new` | `#1f55c4` | `#a3c0ff` | A page without a baseline |
| `warn` | `#825000` | `#f0b35f` | A change within the limit, a flaky shot |
| `pencil` | `#d9261c` | `#ff5a4f` | The ring around a change |
| `amber` | `#e8862e` | `#f09a45` | The logo, the seam, and the chosen frame on film |

Rules:

- Green, red, blue and brown only ever mean a result, and always come with a word or a mark.
- Amber is not a button color. The main action is solid ink. On paper amber is too light to carry
  meaning by itself, so it is always next to ink.
- `ink`, `body`, `mute` and the four results reach 4.5:1 on `bg`, `sheet`, `raised` and film.
  `line-strong` and `pencil` reach 3:1.
- The theme follows the system, and the footer has a switch. `light-dark()` does the work, so there is
  one set of rules.

## Type

**Archivo**, a grotesque with a width axis. Headings are narrow and bold, like the print along the
edge of film. Text is at normal width. One file does both. **JetBrains Mono** is for what you type,
find in a file, or read on the edge of a strip. Both are open source and served from our own domain.

| Token | Size | Used for |
| --- | --- | --- |
| `t-3xl` | 44 to 88 px, width 78%, weight 700, line 0.94 | The one headline of a page |
| `t-2xl` | 32 to 52 px, width 82%, weight 700, line 1.02 | Sections |
| `t-xl` | 26 px, width 88%, weight 650 | Steps, plans, article sections |
| `t-lg` | 20 px | Lead text, small headings |
| `t-md` | 17 px, line 1.6 | Text |
| `t-sm` | 15 px | Tables, notes, controls |
| `t-xs` | 13 px | Edge print, captions, code |

Headings are sentence case. There are no labels above headings, and no word is set in another color.
The report and the dashboard use the same families from 14 px, because they are tools you work in.

## Space, shape and depth

- Space: 4, 8, 12, 16, 24, 32, 48, 72, 112 px (`s1` to `s9`).
- Corners: square for sheets, film and screenshots. 3 px for things you can press or type in.
- Depth: none. Paper on grey is separation enough, and a shadow would fall on a screenshot. Only
  something that covers the page, such as a menu, dims what is behind it.
- Content is at most 1216 px wide, text at most 38 em.

## Motion

Motion shows what caused what. Three things move:

- The seam sweeps across the first comparison once, so you see that the two versions overlap.
- Then the pencil draws its ring, 420 ms.
- A state you changed (hover, press, a chosen frame) settles in 140 ms.

Nothing fades in on scroll. With `prefers-reduced-motion` all of it is instant.

## Icons

There is no icon set. The four result marks are the ones the terminal prints: ✓ match, ⚠ small change,
✘ regression, ★ new. Chevrons and close marks are drawn in CSS. No emoji.
Comments on GitHub and messages in Slack or email are the exception: nothing there can have a color, so their first line
starts with an emoji.

## Layout

Website, wide:

```text
┌ frontguard ─────────── Docs  Pricing  Compare  Changelog  GitHub  [Get started] ┐
│ Catch the             │  Approved ┃ This change                                 │
│ regression,           │           ┃                                             │
│ not the noise.        │  the chosen frame, with the seam                        │
│ $ npx … init --ci     │           ┃                                             │
│ [Get started] [Report]│           ┃       (ring)                                │
├▓ / 390 ▓ / 1280 ▓▓ /checkout 390 ▓ /checkout 1280 ▓▓ /delivery ▓▓ /gift-cards ▓▓┤  film
└─────────────────────────────────────────────────────────────────────────────────┘
```

Website, phone: the headline, the command and the strip come first. The strip scrolls sideways, and
the comparison follows it, full width. Tables become blocks. The menu is a sheet from the top.

Report, wide:

```text
┌ 2 regressions, 2 new ─┬ /checkout   ✘ 390 px  ✘ 1280 px ───────────────────────┐
│ [All][✘ 2][★ 2][✓ 4]  │ 3.86% of pixels changed, in 1 area: button.pay          │
│ ✘ Regressions         │ [Side by side|Swipe|Flip|Fade|Changed pixels]           │
│   /checkout   390 px  │ ░░░░░░░░░░░░░ screenshots on the booth ░░░░░░░░░░░░░░░░ │
│              1280 px  │ ░░░░░░░░░░░░░                          ░░░░░░░░░░░░░░░░ │
│ ★ New pages           │ Did you mean to change this? [Yes, keep it][No, a bug]  │
└───────────────────────┴─────────────────────────────────────────────────────────┘
```

Report, phone: one line says how the run went, the screenshot gets the height, and the question stays
at the bottom under your thumb.

## Every screen

- One main action, in solid ink. Everything else is outlined or a link.
- Every control has hover, focus, pressed, disabled and busy. Focus is a 2 px ink outline with a gap.
- Every list has an empty state that says what to do next, and every failure says what happened and
  how to go on.
- Anything you tap is at least 44 px high on a touch screen.
- Widths and heights in `@media` are in `em`, so that larger text gets the layout of a smaller screen. Look at every
  screen with text of twice the size: `--blink-settings=defaultFontSize=32` in Chromium.
- Long routes, selectors and branch names wrap. They are never cut off without a way to read them.

## What we do not use

Gradients, glass, shadows, rows of identical cards, all-caps labels, numbers for things that have no
order, headlines with one colored word, emoji, and sections that fade in.
