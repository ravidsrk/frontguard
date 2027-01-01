/**
 * The look of every page the Cloud API serves. DESIGN.md says what the tokens are for.
 *
 * @module dashboard/styles
 */

const TOKENS = `
/* tokens: copied from branding/tokens.css by scripts/sync-tokens.mjs. Do not edit here. */
/* The one place colors, type and spacing are decided. DESIGN.md says what each is for. After a change run npm run sync:tokens. */
:root {
  color-scheme: light dark;

  /* Ground: the neutral grey of a proofing booth, so the color of a screenshot is judged against nothing. */
  --bg: light-dark(#e3e5e6, #26292c);
  --sheet: light-dark(#ffffff, #313539);
  --raised: light-dark(#eff1f2, #3c4146);
  --line: light-dark(#c9cdd0, #474c52);
  --line-strong: light-dark(#767d83, #868d94);
  --film: light-dark(#15181b, #131517);
  --film-line: #3a4046;

  /* Text. All three pass 4.5:1 on --bg, --sheet and --raised. */
  --ink: light-dark(#15181b, #f2f3f4);
  --body: light-dark(#3d4349, #cdd1d5);
  --mute: light-dark(#596067, #abb1b7);
  --on-ink: light-dark(#ffffff, #15181b);

  /* Results. Each only ever means one thing. */
  --fail: light-dark(#b81d27, #ff938a);
  --pass: light-dark(#146c43, #7bd39b);
  --new: light-dark(#1f55c4, #a3c0ff);
  --warn: light-dark(#825000, #f0b35f);
  --fail-tint: light-dark(#f8e3e4, #4b3133);
  --pass-tint: light-dark(#dcefe5, #2c4336);
  --new-tint: light-dark(#e0e8f9, #333f56);
  --warn-tint: light-dark(#f7ead6, #4a3f2e);

  /* The grease pencil that rings a change, and the amber of the seam and of what is selected. */
  --pencil: light-dark(#d9261c, #ff5a4f);
  --amber: light-dark(#e8862e, #f09a45);

  --sans: 'Archivo', 'Archivo Fallback', 'Helvetica Neue', Arial, sans-serif;
  --mono: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;

  /* Type */
  --t-xs: 0.8125rem;
  --t-sm: 0.9375rem;
  --t-md: 1.0625rem;
  --t-lg: 1.25rem;
  --t-xl: 1.625rem;
  --t-2xl: min(12vw, clamp(2rem, 1.45rem + 2.2vw, 3.25rem));
  --t-3xl: min(15vw, clamp(2.75rem, 1.6rem + 4.9vw, 5.5rem));

  /* Space */
  --s1: 4px;
  --s2: 8px;
  --s3: 12px;
  --s4: 16px;
  --s5: 24px;
  --s6: 32px;
  --s7: 48px;
  --s8: 72px;
  --s9: 112px;

  /* Shape and motion. Sheets and film have square corners and no shadow. */
  --radius: 3px;
  --target: 44px;
  --quick: 140ms;
  --slow: 420ms;
  --ease: cubic-bezier(0.3, 0, 0.1, 1);
}
/* A strip of film is dark in both themes. Everything inside takes its dark value. */
.film { color-scheme: dark; background: var(--film); color: var(--body); }
/* end of tokens */
`;

/**
 * Only for pages of the Cloud API, which serves this file. `optional`: on a slow first visit the page stays in the typeface
 * of the system, because the other one is narrower and everything would move.
 */
export const FONT_FACE = `
@font-face { font-family: 'Archivo'; src: url('/dashboard/archivo.woff2') format('woff2'); font-weight: 400 750; font-stretch: 78% 100%; font-display: optional; }
`;
/** Without it the typeface would always come after the first picture. */
export const FONT_PRELOAD = '<link rel="preload" href="/dashboard/archivo.woff2" as="font" type="font/woff2" crossorigin/>';

const BASE = `
*, *::before, *::after { box-sizing: border-box; }
* { margin: 0; padding: 0; }
/* Some computers round the width of every letter, and then rows that just fit would wrap. */
body { background: var(--bg); color: var(--body); font: 400 var(--t-sm)/1.5 var(--sans); text-rendering: geometricPrecision; }
h1, h2, h3 { color: var(--ink); text-wrap: balance; overflow-wrap: anywhere; }
h1 { font-size: var(--t-2xl); font-weight: 700; font-stretch: 80%; line-height: 1; letter-spacing: -0.015em; }
h1:focus { outline: none; }
/* After an answer the page opens at its title, with the header in view if there is room for it and the message. */
@media (min-height: 22em) { #title { scroll-margin-top: 100vh; } }
h2 { font-size: var(--t-lg); font-weight: 650; line-height: 1.25; }
a { color: var(--ink); text-decoration-color: var(--line-strong); text-underline-offset: 0.2em; }
@media (hover: hover) { a:hover { text-decoration-color: currentColor; } }
ul, ol { list-style: none; }
strong { color: var(--ink); font-weight: 650; }
code, kbd, .mono { font-family: var(--mono); font-size: var(--t-xs); overflow-wrap: anywhere; }
/* Text can hold an id or an error of another service, which has no spaces to break at. */
p, li, dd, label, [role=alert], [role=status], td:last-child .mute, .reason { overflow-wrap: anywhere; }
[hidden] { display: none !important; }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
.film { color-scheme: dark; background: var(--film); color: var(--body); }
.wrap { max-width: 1080px; margin: 0 auto; padding: var(--s7) var(--s5) var(--s8); }
.mute { color: var(--mute); }
.nums { font-variant-numeric: tabular-nums; }
.outcome { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 0 var(--s2); }

table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
th, td { padding: var(--s3) var(--s4) var(--s3) 0; border-bottom: 1px solid var(--line-strong); text-align: left; vertical-align: middle; }
th { color: var(--mute); font-size: var(--t-xs); font-weight: 500; }

/* A result is a sign and a word, never a color alone. */
.badge { display: inline-flex; align-items: center; gap: var(--s2); color: var(--ink); font-weight: 550; white-space: nowrap; }
/* The space is after a result, so that one on a line of its own starts at the edge. */
.badge:has(+ .badge) { margin-right: var(--s3); }
.badge::before { flex: none; width: 1.1em; font-weight: 700; text-align: center; }
.badge.ok::before { content: "✓" / ""; color: var(--pass); }
.badge.err::before { content: "✘" / ""; color: var(--fail); }
.badge.warn::before { content: "⚠" / ""; color: var(--warn); }
.badge.new::before { content: "★" / ""; color: var(--new); }
.badge.idle::before { content: none; }

:is([data-label="Last run"], [data-label="When"] time) { white-space: nowrap; }

/* A phone or a tablet gets rows of its own, not a table to scroll sideways or squeeze. */
table { --fact: 8rem; }
@media (min-width: 37.5em) { table { --fact: 10rem; } }
@media (max-width: 56.25em) {
  thead { display: none; }
  table, tbody { display: block; }
  tr { display: grid; grid-template-columns: repeat(auto-fill, minmax(var(--fact), 1fr)); gap: var(--s2) var(--s4); padding: var(--s4) 0; border-bottom: 1px solid var(--line-strong); }
  td { display: block; min-width: 0; padding: 0; border: 0; }
  .badge, [data-label="When"] time { white-space: normal; }
  td:first-child, td:last-child:not([data-label]), td:has(.reason) { grid-column: 1 / -1; }
  td[data-label]:not(:first-child)::before { content: attr(data-label); display: block; color: var(--mute); font-size: var(--t-xs); }
}
@media print { tr { break-inside: avoid; } }
/* A contrast theme paints a ground behind each line of text, which would cover the end of a "g" in the line above. */
@media (forced-colors: active) { h1 { line-height: 1.2; } }
`;

/** The document that a stored run links to when the CLI sent no report of its own. */
export const REPORT_STYLES = TOKENS + FONT_FACE + BASE;

/** Everything on the dashboard. */
export const DASHBOARD_STYLES = `${TOKENS}${BASE}
.skip-link { position: absolute; top: var(--s2); left: -9999px; z-index: 100; padding: var(--s3) var(--s4); background: var(--ink); color: var(--on-ink); }
.skip-link:focus { left: var(--s4); }

/* ---- Bar --------------------------------------------------------------- */
.bar { display: flex; flex-wrap: wrap; align-items: center; gap: 0 var(--s5); min-height: 64px; padding: 0 var(--s5); border-bottom: 1px solid var(--line); background: var(--sheet); }
.brand { display: flex; align-items: center; gap: var(--s2); min-height: var(--target); color: var(--ink); font: 600 var(--t-md)/1 var(--mono); letter-spacing: -0.03em; text-decoration: none; }
.bar nav { display: flex; gap: var(--s5); }
.bar nav a { display: inline-flex; align-items: center; min-height: var(--target); border-block: 3px solid transparent; color: var(--body); text-decoration: none; }
@media (hover: hover) { .bar nav a:hover { color: var(--ink); border-bottom-color: var(--line-strong); } }
.bar nav a[aria-current] { border-bottom-color: var(--amber); color: var(--ink); font-weight: 600; }
.bar-end { display: flex; align-items: center; gap: var(--s4); margin-left: auto; }

.spend { display: flex; align-items: center; gap: var(--s3); color: var(--mute); font-size: var(--t-xs); font-variant-numeric: tabular-nums; white-space: nowrap; }
.spend progress { width: 96px; height: 6px; border: 0; background: var(--line); appearance: none; }
.spend ::-webkit-progress-bar { background: var(--line); }
.spend ::-webkit-progress-value { background: var(--ink); }
.spend ::-moz-progress-bar { background: var(--ink); }
.spend.warn ::-webkit-progress-value { background: var(--warn); }
.spend.warn ::-moz-progress-bar { background: var(--warn); }
.spend.crit ::-webkit-progress-value { background: var(--fail); }
.spend.crit ::-moz-progress-bar { background: var(--fail); }
.spend.crit strong { color: var(--fail); }

/* ---- Head of a page ---------------------------------------------------- */
.back, .mname, .group-head .mute { overflow-wrap: anywhere; }
.back { display: inline-flex; align-items: center; min-height: var(--target); margin-top: calc(-1 * var(--s5)); }
.head { display: flex; flex-wrap: wrap; align-items: end; gap: var(--s4) var(--s6); margin-bottom: var(--s6); }
.head > div { flex: 1 1 380px; min-width: 0; }
.head p { margin-top: var(--s3); max-width: 68ch; }
.section { margin-top: var(--s7); }
.section > h2 { margin-bottom: var(--s3); }
.section > p { max-width: 68ch; margin-bottom: var(--s4); }
.facts { display: flex; flex-wrap: wrap; gap: var(--s2) var(--s6); margin-bottom: var(--s6); padding: var(--s4) 0; border-block: 1px solid var(--line-strong); }
.facts summary, .notice summary { width: fit-content; min-height: var(--target); align-content: center; color: var(--ink); font-family: var(--sans); text-decoration: underline; cursor: pointer; }
.facts dt { color: var(--mute); font-size: var(--t-xs); }
.facts dd { color: var(--ink); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
@media (max-width: 37.5em) {
  .facts { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .facts .wide { grid-column: 1 / -1; }
}

/* ---- Buttons and fields ------------------------------------------------ */
button { font: inherit; text-rendering: inherit; cursor: pointer; }
button, .btn { display: inline-flex; align-items: center; justify-content: center; gap: var(--s2); min-height: var(--target); padding: var(--s1) var(--s4); border: 1px solid var(--line-strong); border-radius: var(--radius); background: transparent; color: var(--ink); font-weight: 600; text-decoration: none; white-space: nowrap; transition: background-color var(--quick), border-color var(--quick); }
@media (hover: hover) { :is(button, .btn):hover { border-color: var(--ink); background: var(--raised); } }
:is(button, .btn):active { background: var(--line); }
:is(button, .btn).primary { border-color: var(--ink); background: var(--ink); color: var(--on-ink); }
@media (hover: hover) { :is(button, .btn).primary:hover { border-color: var(--body); background: var(--body); } }
:is(button, .btn).primary:active { border-color: var(--mute); background: var(--mute); }
:is(button, .btn).danger { border-color: var(--fail); color: var(--fail); }
:is(button, .btn).danger:active { background: var(--fail-tint); }
button.danger.solid { background: var(--fail); color: var(--on-ink); }
@media (hover: hover) { button.danger.solid:hover { border-color: var(--ink); background: color-mix(in srgb, var(--fail) 80%, var(--ink)); } }
button.danger.solid:active { background: color-mix(in srgb, var(--fail) 60%, var(--ink)); }
:is([aria-busy=true], .busy button) { opacity: 0.55; cursor: progress; }
button:disabled { opacity: 0.55; cursor: not-allowed; }
kbd { display: inline-block; min-width: 24px; padding: 0 var(--s1); border: 1px solid var(--line-strong); border-radius: var(--radius); font-weight: 500; line-height: 20px; text-align: center; }
form.inline { display: inline; }
label { display: block; margin-bottom: var(--s1); color: var(--ink); font-weight: 550; }
.hint { margin-top: var(--s1); color: var(--mute); font-size: var(--t-xs); }
input:not([type=checkbox], [type=radio], [type=range]) { width: 100%; min-height: var(--target); padding: var(--s2) var(--s3); border: 1px solid var(--line-strong); border-radius: var(--radius); background: var(--sheet); color: var(--ink); font: inherit; }
.field-error { margin-top: var(--s1); color: var(--fail); font-weight: 550; }
input[aria-invalid=true]:not([type=checkbox]) { border-color: var(--fail); box-shadow: inset 0 0 0 1px var(--fail); }
/* The browser scrolls to the field only. This keeps its label and the message below it in the window. */
input { scroll-margin-block: var(--s8); }
input::placeholder { color: var(--mute); opacity: 1; }
input[type=checkbox] { width: 20px; height: 20px; accent-color: var(--ink); }
.fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr)); gap: var(--s5); }
.fields.narrow { grid-template-columns: repeat(auto-fit, minmax(110px, 1fr)); gap: var(--s4); }
.actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s2); }
form:not(.dock) > .actions { margin-top: var(--s5); }
.sheet { padding: var(--s5); border: 1px solid var(--line); background: var(--sheet); }
.add > summary { display: inline-flex; align-items: center; min-height: var(--target); padding: var(--s1) var(--s4); border: 1px solid var(--ink); border-radius: var(--radius); background: var(--ink); color: var(--on-ink); font-weight: 600; list-style: none; cursor: pointer; transition: background-color var(--quick), border-color var(--quick); }
.add > summary::-webkit-details-marker { display: none; }
.add[open] > summary { background: transparent; color: var(--ink); }
@media (hover: hover) {
  .add > summary:hover { border-color: var(--body); background: var(--body); }
  .add[open] > summary:hover { border-color: var(--ink); background: var(--raised); }
}
.add > summary:active { border-color: var(--mute); background: var(--mute); }
.add[open] > summary:active { background: var(--line); }
.add > .sheet { margin-top: var(--s4); }
/* With no monitors a section follows, which has its own. */
.add + :not(.section) { margin-top: var(--s5); }

.notice { margin-bottom: var(--s5); padding: var(--s3) var(--s4); border-left: 4px solid var(--warn); background: var(--warn-tint); color: var(--ink); }
main > p + .notice { margin-top: var(--s5); }
.notice.done { border-color: var(--pass); background: var(--pass-tint); }
.form-error { margin-bottom: var(--s5); padding: var(--s3) var(--s4); border-left: 4px solid var(--fail); background: var(--fail-tint); color: var(--ink); }
.ask { max-width: 560px; padding-block: var(--s8); }
.ask p { margin: var(--s4) 0 var(--s5); font-size: var(--t-md); }
.empty { padding: var(--s6) 0; color: var(--mute); }

/* ---- Lists ------------------------------------------------------------- */
.mname { font-weight: 650; }
/* After a press the page returns to the button. The name and the state above it stay in the window. */
[id^=toggle-] { scroll-margin-top: 40vh; }
td .actions { flex-wrap: nowrap; justify-content: flex-end; }
.lines li { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s2) var(--s4); min-height: 56px; padding: var(--s2) 0; border-bottom: 1px solid var(--line-strong); }
.lines .when { flex: 0 0 5.25rem; color: var(--mute); font-variant-numeric: tabular-nums; }
.lines .what { flex: 1 1 12rem; min-width: 0; overflow-wrap: anywhere; }
.swatch { position: relative; flex: none; width: 72px; height: 48px; border: 1px solid var(--line-strong); background: var(--sheet); }
.swatch i { position: absolute; border: 1px dashed var(--ink); background: repeating-linear-gradient(135deg, transparent 0 3px, var(--line-strong) 3px 4px); }

/* A key that can be read this once. One click or tap selects all of it. */
.new-key { margin-bottom: var(--s6); }
.new-key h2:focus { outline: none; }
.new-key p { margin-top: var(--s2); }
.new-key code { display: block; margin-top: var(--s4); padding: var(--s3) var(--s4); background: var(--raised); color: var(--ink); font-size: var(--t-sm); user-select: all; }
.new-key .actions { margin-top: var(--s4); }

/* The last runs as frames on a strip, newest first. */
.strip { display: flex; gap: var(--s1); padding: var(--s4) var(--s3); overflow-x: auto; background: repeating-linear-gradient(90deg, var(--film-line) 0 6px, transparent 6px 14px) 4px 5px / 100% 5px no-repeat, repeating-linear-gradient(90deg, var(--film-line) 0 6px, transparent 6px 14px) 4px calc(100% - 5px) / 100% 5px no-repeat, var(--film); }
.strip :is(a, span) { display: grid; place-items: center; width: var(--target); height: 56px; border: 1px solid var(--film-line); color: var(--mute); font-weight: 700; text-decoration: none; }
@media (hover: hover) { .strip a:hover { border-color: var(--ink); } }
.strip .ok { color: var(--pass); }
.strip .err { border-color: var(--pencil); color: var(--fail); }

.filters { display: flex; flex-wrap: wrap; gap: var(--s3) var(--s6); margin: var(--s6) 0 var(--s4); }
.filters > div { display: flex; flex-wrap: wrap; align-items: center; gap: 0 var(--s4); }
.filters span { color: var(--mute); }
.filters a { display: inline-flex; align-items: center; min-height: var(--target); text-decoration: none; }
@media (hover: hover) { .filters a:hover { text-decoration: underline; } }
.filters a[aria-current] { font-weight: 650; box-shadow: inset 0 -3px 0 var(--amber); }

/* ---- One run ----------------------------------------------------------- */
.group, .same { margin-bottom: var(--s6); }
main > p + .group { margin-top: var(--s5); }
.group-head { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s2) var(--s4); min-height: var(--target); margin-bottom: var(--s2); }
.group-title { display: flex; align-items: center; gap: var(--s4); min-width: 0; max-width: 100%; }
.group-title h2 { min-width: 0; overflow-wrap: anywhere; font: 700 var(--t-md)/1.3 var(--mono); letter-spacing: -0.03em; }
.group-head .btn { margin-left: auto; }
.pick { display: grid; flex: none; place-items: center; width: var(--target); height: var(--target); margin: 0 calc(-1 * var(--s3)); cursor: pointer; }
.group-decision { font-weight: 650; }
.group-decision.accepted { color: var(--pass); }
.group-decision.rejected { color: var(--fail); }
.shots { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--s4); padding: var(--s4); }
.shots figcaption { margin-bottom: var(--s2); overflow-wrap: anywhere; color: var(--ink); font-size: var(--t-xs); font-weight: 600; }
.shots :is(a, .pic) { display: block; max-height: 460px; overflow: hidden; }
/* The size of the picture on its element keeps its room. Older pictures have none. */
.shots .waiting { position: relative; }
.shots .waiting:has(img:not([height])) { height: 460px; }
/* Here three of them share the width, so they are not as high. */
@media (max-width: 56.25em) { .shots .waiting:has(img:not([height])) { height: 120px; } }
.shots .waiting::before { content: "Loading"; display: grid; position: absolute; z-index: 1; inset: 0; place-items: start center; padding-top: var(--s5); color: var(--mute); }
.shots img { display: block; width: 100%; height: auto; background: var(--film-line); }
.shots .none { display: grid; place-items: center; min-height: 120px; border: 1px dashed var(--film-line); color: var(--mute); }

/* ---- The one question a run asks, on film ------------------------------ */
/* What gets the focus stops above the question, which covers the end of the page. */
html:has(.dock) { scroll-padding-bottom: 8rem; }
.dock { position: sticky; bottom: 0; z-index: 5; display: flex; flex-wrap: wrap; align-items: center; gap: var(--s2) var(--s5); margin-top: var(--s5); padding: var(--s3) var(--s5); }
.dock-q { color: var(--ink); font-size: var(--t-md); font-weight: 650; }
.dock .actions { margin-left: auto; }

/* ---- One change -------------------------------------------------------- */
/* The question is at the bottom of the window from the start, so that no button moves when the pictures arrive. */
body:has(> .viewer) { display: flex; flex-direction: column; min-height: 100vh; }
.viewer { display: flex; flex: 1 0 auto; flex-direction: column; width: 100%; max-width: none; padding: 0; }
.viewer-head { padding: var(--s6) var(--s5) 0; background: var(--sheet); }
.viewer-head h1 { font: 700 var(--t-lg)/1.3 var(--mono); letter-spacing: -0.04em; }
.viewer-title { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s2) var(--s4); }
.nav-arrows { display: flex; gap: var(--s2); margin-left: auto; }
.nav-arrows .disabled { display: inline-flex; align-items: center; min-height: var(--target); padding: 0 var(--s4); color: var(--mute); }
.viewer-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s3) var(--s5); padding: var(--s3) var(--s5); border-bottom: 1px solid var(--line); background: var(--sheet); }
.seg { display: flex; flex-wrap: wrap; border: 0; }
.seg label { position: relative; display: flex; align-items: center; min-height: var(--target); margin: 0 0 0 -1px; padding: 0 var(--s4); border: 1px solid var(--line-strong); color: var(--body); overflow-wrap: normal; cursor: pointer; }
@media (hover: hover) { .seg label:hover { background: var(--raised); color: var(--ink); } }
.seg label:has(:checked) { background: var(--ink); color: var(--on-ink); }
.seg label:has(:focus-visible) { z-index: 1; outline: 2px solid var(--ink); outline-offset: 2px; }
.seg input { position: absolute; opacity: 0; }
.slide { display: flex; align-items: center; gap: var(--s3); margin: 0; }
.slide input { width: 160px; height: var(--target); accent-color: var(--ink); }
label.switch { display: inline-flex; align-items: center; gap: var(--s2); min-height: var(--target); margin: 0; color: var(--body); font-weight: 400; cursor: pointer; }
.no-keys kbd { display: none; }
#region-form { margin: var(--s4) var(--s5) 0; }
.viewer-stage { position: relative; padding: var(--s5); }
.viewer-stage.loading { min-height: 60vh; }
.loading .stage-inner { visibility: hidden; }
.stage-note { margin-bottom: var(--s4); text-align: center; }
.stage-note:empty { display: none; }
.loading .stage-note { position: absolute; inset: 0; display: grid; place-items: start center; margin: 0; padding-top: var(--s7); color: var(--mute); }
/* All pictures lie in one cell, which is as high as the highest of them. */
.stage-inner { color-scheme: light; position: relative; display: grid; grid-template-columns: minmax(0, 1fr); width: min(100%, var(--wide, max-content)); margin: 0 auto; background: var(--sheet); }
.swiping .stage-inner { cursor: ew-resize; touch-action: pan-y pinch-zoom; user-select: none; }
.pane { grid-area: 1 / 1; }
.pane.off { visibility: hidden; }
.viewer-stage img { display: block; max-width: 100%; height: auto; }
.layer { position: absolute; inset: 0; pointer-events: none; }
.pane.diff-overlay { mix-blend-mode: multiply; }
.pane.heatmap { filter: hue-rotate(180deg) saturate(2.5) contrast(1.5); }
#mask-layer { overflow: hidden; }
/* The amber line between the baseline and what is there now. Each side has its name, which stays in view on a long page. */
.seams { overflow: clip; }
.seam { -webkit-print-color-adjust: exact; print-color-adjust: exact; color-scheme: dark; position: absolute; inset: 0 auto 0 var(--seam); display: flex; flex-direction: column; justify-content: space-between; width: 4px; margin-left: -2px; border-inline: 1px solid var(--film); background: var(--amber); }
.seam > div { position: sticky; top: var(--s4); height: 0; }
.seam span { position: absolute; right: var(--s3); padding: var(--s1) var(--s3); background: var(--film); color: var(--ink); font-size: min(var(--t-sm), 4.4vw); font-weight: 600; line-height: 1.4; white-space: nowrap; }
.seam span + span { right: auto; left: var(--s3); }
.seam svg { position: sticky; bottom: calc(var(--dock, 0px) + var(--s2)); flex: none; width: 44px; height: 48px; padding: var(--s2); transform: translateX(-21px); background: var(--film); }
.viewer-stage .mask { position: absolute; border: 2px dashed var(--ink); background: color-mix(in srgb, var(--amber) 30%, transparent); }
.viewer-stage.painting { cursor: crosshair; }
.viewer-stage.painting .layer { pointer-events: auto; touch-action: none; }
.viewer .shots { margin: 0 var(--s5) var(--s5); }
.viewer .dock { margin: auto 0 0; }
.dock [role=status]:empty { display: none; }

@media (max-width: 56.25em) {
  td .actions { justify-content: flex-start; }
  /* The numbers say the same, and with it the bar wraps. */
  .spend progress { display: none; }
}
@media (max-width: 47.5em) {
  .wrap { padding: var(--s6) var(--s4) var(--s7); }
  .bar { padding: 0 var(--s4); }
  .bar { padding-top: var(--s2); }
  .bar nav { flex-wrap: wrap; gap: 0 var(--s4); max-width: 100%; }
  .bar-end { padding-bottom: var(--s2); }
  .head > .btn, .head > form, .head > form button { width: 100%; }
  .viewer { padding: 0; }
  .viewer-head { padding: var(--s5) var(--s4) 0; }
  .viewer-toolbar { padding-inline: var(--s4); }
  .viewer-stage { padding: var(--s4); }
  .nav-arrows { width: 100%; margin: 0; }
  .nav-arrows > * { flex: 1; justify-content: center; }
  #region-form, .viewer .shots { margin-inline: var(--s4); }
  /* All in one row, so that more of the picture is in view. */
  #region-form .fields { grid-template-columns: repeat(auto-fit, minmax(4rem, 1fr)); gap: var(--s2); }
  .shots { gap: var(--s2); padding: var(--s2); }
  .shots:not(:has(> :nth-child(2))) { grid-template-columns: minmax(0, 1fr); }
  .dock { margin-inline: calc(-1 * var(--s4)); padding: var(--s3) var(--s4); }
  /* Its buttons take two rows here. */
  html:has(.dock) { scroll-padding-bottom: 11.5rem; }
  .viewer .dock { margin-inline: 0; }
  .dock .actions { width: 100%; margin: 0; }
  .dock .actions button { flex: 1; }
  kbd { display: none; }
}
/* Nothing here says which letters, and a phone has none. */
@media (max-width: 47.5em) and (pointer: coarse) { .switch:has(#keys-on) { display: none; } }
/* The logo and the button share a line, and the pages get the next one. */
@media (max-width: 35em) {
  .bar nav { flex: 1 0 100%; order: 1; }
  .bar-end { display: contents; }
  .bar-end form { margin-left: auto; }
  .spend { order: 2; margin-left: auto; }
}
/* The address of a run and the text of a region get a line of their own, below the rest. */
@media (max-width: 30em) {
  .lines .when { flex: 1 0 auto; white-space: nowrap; }
  .lines :is(.when, .swatch) ~ .what { order: 1; flex: 1 0 100%; }
  .lines .swatch ~ .btn { margin-left: auto; }
}
/* Large text, or a very low window: the question would hide most of the page, so it waits at the end of it. */
@media (max-width: 15em), (max-height: 20em) {
  html:has(.dock) { scroll-padding-bottom: 0; }
  .dock { position: static; }
  .facts, .shots { grid-template-columns: minmax(0, 1fr); }
  button, .btn { white-space: normal; }
  .slide { flex-wrap: wrap; overflow-wrap: normal; }
}
/* On touch, each link in a list is as high as a button. */
@media (max-width: 56.25em), (pointer: coarse) {
  :is(td, .lines) a:not(.btn), .site, .nobody { display: inline-flex; align-items: center; min-height: var(--target); }
}
/* On paper there is nothing to press, and a bar that stays would cover what is below it. */
.on-paper { display: none; }
@media print {
  .on-paper { display: block; }
  :root, .film { color-scheme: light; }
  .film { background: none; }
  .strip { flex-wrap: wrap; overflow: visible; break-inside: avoid; }
  .filters a:not([aria-current]) { display: none; }
  .facts details::details-content, .notice details::details-content { height: auto; content-visibility: visible; }
  .facts summary, .notice summary { display: none; }
  body:has(> .viewer), .viewer { display: block; }
  /* The versions side by side, each on the sheet with the name of the page. */
  .viewer-stage { display: none; }
  .viewer .shots { grid-template-columns: repeat(3, minmax(0, 1fr)); margin: 0; padding: var(--s4); }
  .viewer .shots .pic { max-height: none; }
  .viewer-head { padding: var(--s4) var(--s4) 0; }
  .viewer .shots img { width: calc(var(--share, 1) * min(100%, var(--wide, 100%), 200mm * var(--slim, 99))); }
  .group { break-inside: avoid; }
  .group-head, .shots figcaption { break-after: avoid; }
  .pick-hint, .bar nav, .bar-end, .skip-link, .back, .dock, .pick, .viewer-toolbar, .nav-arrows, .add, button, .btn { display: none; }
}
/* These only work with the scripts of the page. */
@media (scripting: none) {
  .viewer-toolbar, #select-all, #bulk-count, #copy-key, kbd { display: none; }
  .viewer-head { padding-bottom: var(--s4); }
}
/* A laptop at 200% zoom: narrow like a phone, but low. The question takes one line, and so does a short bar. */
@media (min-width: 35em) and (max-width: 47.5em) {
  .dock .actions { width: auto; margin-left: auto; }
  .dock .actions button { flex: none; }
}
/* A contrast theme replaces colors, so what is selected takes the color the system uses for that. */
@media (forced-colors: active) {
  :is(.bar nav, .filters) a[aria-current], .seg label:has(:checked) { forced-color-adjust: none; border-color: Highlight; background: Highlight; color: HighlightText; }
  .bar nav a:not([aria-current]) { border-color: Canvas; }
  :is(.primary, .add > summary) { border-width: 3px; }
  .dock { border-top: 1px solid CanvasText; }
  .brand svg, .viewer-stage .mask, .seam { forced-color-adjust: none; }
  .spend progress { forced-color-adjust: none; border: 1px solid CanvasText; background: Canvas; }
  .spend ::-webkit-progress-bar { background: Canvas; }
  .spend[class] ::-webkit-progress-value { background: Highlight; }
  .spend[class] ::-moz-progress-bar { background: Highlight; }
}
@media (prefers-reduced-motion: reduce) { * { transition: none !important; } }
`;
