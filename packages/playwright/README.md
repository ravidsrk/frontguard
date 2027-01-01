# @frontguard/playwright

Deterministic pixel visual regression testing for Playwright with an explicit pass/fail assertion and optional advisory AI classification.

[![npm](https://img.shields.io/npm/v/@frontguard/playwright)](https://www.npmjs.com/package/@frontguard/playwright)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

## Install

```bash
npm install --save-dev @frontguard/playwright @playwright/test
```

This page describes 0.3.0. npm still has 0.2.2, which knows only `threshold`, `fullPage`, `mask`, `maskRegions`, `freezeTime`, `ai` (OpenAI, Anthropic), `baselineDir` and `update`, and passes in CI when a baseline is missing.

**Coming from 0.2.2:** baselines have new names, with the test file, the test and the operating system in them. Before you upgrade, check that your tests pass. Then run them once with `FRONTGUARD_UPDATE=1` on each system that runs them, and delete the old files. Until then a test that finds only an old file fails and says so.

## Usage

```typescript
import { test, expect } from '@playwright/test';
import { visualTest } from '@frontguard/playwright';

test('homepage', async ({ page }) => {
  await page.goto('https://myapp.com');
  const result = await visualTest(page, 'homepage');
  expect(result.passed).toBe(true);
});
```

That's it. First local run creates baselines (`isNewBaseline: true`). Subsequent runs compare and flag regressions. In CI (`CI=true` with `update` off), missing baselines fail closed (`passed: false`, `missingBaseline: true`) so missing baselines cannot silently pass.

## How It Works

1. **First run** → takes a screenshot, saves it as the baseline
2. **Subsequent runs** → takes a new screenshot, compares pixel-by-pixel against baseline
3. **If diff exceeds threshold** → test fails with diff image + optional AI explanation

`await expectVisual(page, 'home', options)` takes the same options and fails the test itself, with the reason in the message. You need no `expect` line.

Baselines are plain PNG files in `__visual_baselines__/`. The folder is made where you run Playwright. Commit them to git. Review diffs in PRs.

## Features

- **Pixel comparison** — pixelmatch, plus a check of every 16×16 square so that a small change on a big page still fails
- **Optional AI notes** — a model can describe a change; it never decides whether a test passes
- **Element masking** — hide dynamic content (ads, timestamps, avatars)
- **Time freeze** — deterministic screenshots with frozen `Date.now()`
- **File-based baselines** — commit to git, review in PRs
- **No config file** — works with the Playwright tests you have
- **Small** — only 2 runtime dependencies (pixelmatch + pngjs)

## Examples

### Basic visual test

```typescript
import { test, expect } from '@playwright/test';
import { visualTest } from '@frontguard/playwright';

test('pricing page', async ({ page }) => {
  await page.goto('https://myapp.com/pricing');
  const result = await visualTest(page, 'pricing', { threshold: 0.02 });
  expect(result.passed).toBe(true);
});
```

### Mask dynamic content

```typescript
import { test, expect } from '@playwright/test';
import { visualTest } from '@frontguard/playwright';

test('dashboard', async ({ page }) => {
  await page.goto('https://myapp.com/dashboard');
  const result = await visualTest(page, 'dashboard', {
    mask: ['.ad-banner', '.timestamp', '.avatar'],
    maskRegions: [{ x: 0, y: 0, width: 200, height: 50 }],
  });
  expect(result.passed).toBe(true);
});
```

### Freeze time for deterministic screenshots

```typescript
import { test, expect } from '@playwright/test';
import { visualTest } from '@frontguard/playwright';

test('landing page', async ({ page }) => {
  await page.clock.setFixedTime('2024-01-01T00:00:00Z');
  await page.goto('https://myapp.com');
  const result = await visualTest(page, 'landing');
  expect(result.passed).toBe(true);
});
```

This needs Playwright 1.45 or later. The options `freezeTime` and `seedRandom` act when the picture is taken. That is too late for a date or a random number that the page wrote while it loaded.

### AI-powered diff analysis

```typescript
import { test, expect } from '@playwright/test';
import { visualTest } from '@frontguard/playwright';

test('checkout flow', async ({ page }) => {
  await page.goto('https://myapp.com/checkout');
  const result = await visualTest(page, 'checkout', {
    ai: { provider: 'openai' },
  });

  if (!result.passed) {
    console.log(result.ai?.classification); // 'regression' | 'intentional' | 'content_update'
    console.log(result.ai?.severity);       // 'critical' | 'warning' | 'info'
    console.log(result.ai?.explanation);    // Human-readable explanation
    console.log(result.aiError?.message);   // Why there is no classification, if AI failed
  }
  expect(result.passed).toBe(true);
});
```

## Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `threshold` | `number` | `0.01` | Whole-image changed-pixel fraction (0.01 = 1%). The pixelmatch color distance is a separate 0.1, and in a large even area a step of 4 of the 255 levels of a color counts too. Playwright's own per-pixel default is 0.2. A 16×16 window with more than 64 differing pixels fails. |
| `selector` | `string` | `undefined` | Optional CSS selector to capture a single element/component bounding box instead of the full page |
| `fullPage` | `boolean` | `true` | Capture full page vs viewport only. When the page scrolls inside an element, only what shows of that element is in the picture, and a warning says how much is missing. Use a taller viewport to check all of it |
| `mask` | `string[]` | `[]` | CSS selectors to hide before the screenshot, and to leave out of the text snapshots. A selector that the browser cannot read stops the test |
| `maskRegions` | `Rect[]` | `[]` | Regions to cover with gray. Coordinates count from the top left of the page, also when the test has scrolled. With `fullPage: false` they count from the top left of the visible part |
| `redactSensitive` | `boolean \| string[]` | `false` | Automatically redact password, payment, and `[data-frontguard-redact]` inputs (plus optional custom selectors) before capture. A selector that the browser cannot read stops the test |
| `waitForStable` | `boolean \| { maxAttempts?: number; intervalMs?: number }` | `false` | Wait for two consecutive animation frames to converge before capturing |
| `freezeTime` | `boolean \| number \| string` | `false` | Freeze `Date.now()` / `new Date()` to a boolean default, epoch ms number, or ISO date string (e.g. `'2026-01-01T00:00:00Z'`) when the picture is taken |
| `seedRandom` | `boolean \| number` | `false` | Seed `Math.random()` with a deterministic PRNG (`true` uses default seed, or pass a numeric seed) when the picture is taken |
| `restoreAfter` | `boolean` | `false` | Undo `freezeTime` and `seedRandom` after the capture, so the rest of the test runs at the real time. By default the page keeps the fixed clock and the seeded numbers until it is closed. Without Playwright's clock API (before 1.45) a reload freezes the page again |
| `blockUrls` | `string[]` | `[]` | URL glob or substring patterns to abort before rendering (e.g. analytics, ads, live chat widgets). Your own `page.route` mocks still answer every other request |
| `captureAriaSnapshot` | `boolean` | `false` | Store the ARIA tree beside the PNG and diff it as text. It has what is typed into form fields, also passwords: set `redactSensitive` if a page shows any. Fields are found by their type, `autocomplete` or name: mark a field of another kind with `data-sensitive`. A mismatch does not change `passed`. axe-core remains the CLI accessibility plugin. |
| `ai` | `boolean \| { provider: 'openai' \| 'anthropic' \| 'gemini'; model?: string; baseUrl?: string; maxOutputTokens?: number; timeoutMs?: number; allowFallback?: boolean }` | `false` | Enable optional advisory AI analysis of visual diffs (`openai`, `anthropic`, `gemini`, or custom OpenAI-compatible `baseUrl`). Default models: `gpt-6-luna`, `claude-sonnet-5-5`, `gemini-3.5-flash-lite` |
| `textSnapshot` | `{ json?: string; markdown?: string }` | `undefined` | Selectors whose text is stored as `.json` or `.md` beside the PNG. A mismatch does not change `passed`. An invalid selector is `status: "error"`, and an update throws before it writes a baseline. A page without the element has no such text: there is no entry, only a warning in the console. If it had a text before, that is a `mismatch`. |
| `baselineDir` | `string` | `__visual_baselines__` | Directory for baseline images |
| `update` | `boolean` | `false` | Update baselines instead of comparing |

## AI Analysis

Set your API key and enable AI (`openai`, `anthropic`, `gemini`, or a custom OpenAI-compatible `baseUrl` for OpenRouter / Ollama / vLLM):

```bash
export FRONTGUARD_OPENAI_KEY=sk-...
# or
export FRONTGUARD_ANTHROPIC_KEY=sk-ant-...
# or
export FRONTGUARD_GEMINI_KEY=AIza...
```

```typescript
import { test, expect } from '@playwright/test';
import { visualTest } from '@frontguard/playwright';

test('homepage with AI analysis', async ({ page }) => {
  await page.goto('https://myapp.com');
  const result = await visualTest(page, 'homepage', {
    ai: { provider: 'openai' },
  });
  expect(result.passed).toBe(true);
});
// result.ai = {
//   classification: 'regression',
//   severity: 'warning',
//   explanation: 'The navigation bar has shifted down, pushing all content below the fold.',
//   confidence: 0.82,
// }
```

AI is **always optional** and never changes `passed`: pixels decide. When AI was requested but could not answer — no API key, an invalid or retired model, a timeout — the result carries `aiError` (`provider`, `model`, `kind`, `status`, `message`) and the plugin logs one warning per error kind per run. It uses the same prompt, schema, taxonomy and default models as `@frontguard/cli`, scales screenshots down to 800 px wide before sending. A page too tall for one 2,400 px image is cropped around the change, and the explanation says which rows the model saw.

The plugin makes at most 50 model calls per test process. Set `FRONTGUARD_AI_MAX_CALLS` to change that. Calls over the limit show up in `aiError`.

## Update Baselines

When you intentionally change your UI:

```bash
# Update all baselines
FRONTGUARD_UPDATE=1 npm exec -- playwright test
```

Or update the baselines of some tests, by their title:

```bash
FRONTGUARD_UPDATE=1 npm exec -- playwright test -g "homepage"
```

Or for one screenshot, with an option in the test that takes it. Remove it again after that run:

```typescript
import { test, expect } from '@playwright/test';
import { visualTest } from '@frontguard/playwright';

test('homepage', async ({ page }) => {
  await page.goto('https://myapp.com');
  const result = await visualTest(page, 'homepage', { update: true });
  expect(result.passed).toBe(true);
});
```

Each test has baselines of its own. If you rename a test or move it to another file, it needs a new baseline, and
the option in another test does not change the baseline of this one.

## Result Object

```typescript
interface VisualTestResult {
  passed: boolean;           // Whether diff is within threshold (fails closed on missing baseline in CI)
  diffPercentage: number;    // 0-1 fraction of pixels that differ
  windowMax?: number;        // Largest differing-pixel count in any 16x16 window (> 64 fails)
  baselinePath: string;      // Path to baseline PNG
  currentPath: string;       // Path to current screenshot
  diffPath?: string;         // Path to diff image (if any diff)
  ssim?: number;             // Structural similarity (0-1, 1=identical)
  ssimOverride?: boolean;    // True when more pixels changed than `threshold` allows, but the shapes are the same and no color changed clearly
  isNewBaseline: boolean;    // True on first local run when baseline was created
  missingBaseline?: boolean; // True when CI failed closed because no baseline existed
  message?: string;          // Why it did not pass
  settled?: boolean;         // True when waitForStable frame convergence succeeded
  blockedRequestsCount?: number; // Number of network requests aborted by blockUrls
  clusters?: Array<{         // Connected-component spatial diff clusters
    id: number;
    bbox: { x: number; y: number; width: number; height: number };
    rawDiffPixels: number;
    targetSelector?: string; // The element that overlaps the changed area most
  }>;
  ariaSnapshot?: string;     // Captured ARIA tree when captureAriaSnapshot is enabled
  textSnapshots?: Array<{ kind: 'aria' | 'json' | 'markdown'; status: 'match' | 'mismatch' | 'new' | 'replaced' | 'error'; path: string; excerpt?: string }>;
  ai?: {                     // Optional advisory AI analysis
    classification: 'regression' | 'intentional' | 'content_update';
    severity: 'critical' | 'warning' | 'info';
    explanation: string;
    confidence: number;
    suggestedFix?: string;
  };
  aiError?: {                // Structured reason when requested AI analysis failed
    provider: 'openai' | 'anthropic' | 'gemini';
    model: string;
    kind: string;
    status?: number;
    message: string;
  };
}
```

## CI/CD

Commit your baselines. Each operating system has its own, because text is drawn differently: the file name contains
`platform-darwin`, `platform-linux` or `platform-win32`. A picture made on a Mac or on Windows is not found on Linux, and
in CI a missing baseline fails the test. Make the Linux ones in CI, with
[a workflow you start by hand](https://frontguard.dev/docs/playwright/setup).

```gitignore
# .gitignore
__visual_baselines__/*.current.png
__visual_baselines__/*.diff.png
```

Keep baseline PNGs in git. Ignore current/diff files (they're only for debugging).

## License

MIT — [frontguard](https://github.com/ravidsrk/frontguard)
