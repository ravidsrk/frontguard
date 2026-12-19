# @frontguard/playwright

Deterministic pixel visual regression testing for Playwright with an explicit pass/fail assertion and optional advisory AI classification.

[![npm](https://img.shields.io/npm/v/@frontguard/playwright)](https://www.npmjs.com/package/@frontguard/playwright)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

## Install

The latest registry-verified release is `0.2.2`; the repository's next version
is still pre-release until it is published.

```bash
npm install --save-dev @frontguard/playwright@0.2.2 @playwright/test
```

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

<p align="center">
  <img src="https://raw.githubusercontent.com/ravidsrk/frontguard/main/apps/web/public/images/docs/playwright-storybook-workflow.jpg" alt="Frontguard Playwright and Storybook Visual Workflow" width="840"/>
</p>

1. **First run** → takes a screenshot, saves it as the baseline
2. **Subsequent runs** → takes a new screenshot, compares pixel-by-pixel against baseline
3. **If diff exceeds threshold** → test fails with diff image + optional AI explanation

Baselines are plain PNG files in `__visual_baselines__/`. Commit them to git. Review diffs in PRs.

## Features

<p align="center">
  <img src="https://raw.githubusercontent.com/ravidsrk/frontguard/main/apps/web/public/images/docs/perceptual-diff-clusters.jpg" alt="Perceptual Diff Engine and Spatial DOM-Cluster Attribution" width="840"/>
</p>

- 📸 **Pixel-perfect diffs** — pixelmatch + 16×16 localized window guard + SSIM perceptual comparison
- 🤖 **Optional AI classification** — advisory regression / intentional / content_update triage without altering pass/fail
- 🎭 **Element masking** — hide dynamic content (ads, timestamps, avatars)
- ⏱️ **Time freeze** — deterministic screenshots with frozen `Date.now()`
- 📁 **File-based baselines** — commit to git, review in PRs
- 🔌 **Zero config** — works with any Playwright test suite
- 🪶 **Lightweight** — only 2 runtime dependencies (pixelmatch + pngjs)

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

<p align="center">
  <img src="https://raw.githubusercontent.com/ravidsrk/frontguard/main/apps/web/public/images/docs/anti-flake-hermetic-render.jpg" alt="Deterministic Rendering and Anti-Flake Engine" width="840"/>
</p>

```typescript
import { test, expect } from '@playwright/test';
import { visualTest } from '@frontguard/playwright';

test('landing page', async ({ page }) => {
  await page.goto('https://myapp.com');
  const result = await visualTest(page, 'landing', {
    freezeTime: new Date('2024-01-01').getTime(),
  });
  expect(result.passed).toBe(true);
});
```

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
| `threshold` | `number` | `0.01` | Whole-image changed-pixel fraction (0.01 = 1%). The pixelmatch color distance is a separate 0.1. Playwright's own per-pixel default is 0.2. A 16×16 window with more than 64 differing pixels fails. |
| `selector` | `string` | `undefined` | Optional CSS selector to capture a single element/component bounding box instead of the full page |
| `fullPage` | `boolean` | `true` | Capture full page vs viewport only |
| `mask` | `string[]` | `[]` | CSS selectors to hide before screenshot |
| `maskRegions` | `Rect[]` | `[]` | Coordinate regions to mask with gray overlay |
| `redactSensitive` | `boolean \| string[]` | `false` | Automatically redact password, payment, and `[data-frontguard-redact]` inputs (plus optional custom selectors) before capture |
| `waitForStable` | `boolean \| { maxAttempts?: number; intervalMs?: number }` | `false` | Wait for two consecutive animation frames to converge before capturing |
| `freezeTime` | `boolean \| number \| string` | `false` | Freeze `Date.now()` / `new Date()` to a boolean default, epoch ms number, or ISO date string (e.g. `'2026-01-01T00:00:00Z'`) |
| `seedRandom` | `boolean \| number` | `false` | Seed `Math.random()` with a deterministic PRNG (`true` uses default seed, or pass a numeric seed) |
| `blockUrls` | `string[]` | `[]` | URL glob or substring patterns to abort before rendering (e.g. analytics, ads, live chat widgets) |
| `captureAriaSnapshot` | `boolean` | `false` | Store the ARIA tree beside the PNG and diff it as text. A mismatch does not change `passed`. axe-core remains the CLI accessibility plugin. |
| `ai` | `boolean \| { provider: 'openai' \| 'anthropic' \| 'gemini'; model?: string; baseUrl?: string; maxOutputTokens?: number; timeoutMs?: number; allowFallback?: boolean }` | `false` | Enable optional advisory AI analysis of visual diffs (`openai`, `anthropic`, `gemini`, or custom OpenAI-compatible `baseUrl`). Default models: `gpt-6-luna`, `claude-sonnet-5-5`, `gemini-3.5-flash-lite` |
| `textSnapshot` | `{ json?: string; markdown?: string }` | `undefined` | Selectors whose text is stored as `.json` or `.md` beside the PNG. A mismatch does not change `passed`. A selector failure during comparison is `status: "error"`. Update throws before the baseline write. |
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

AI is **always optional** and never changes `passed`: pixels decide. When AI was requested but could not answer — no API key, an invalid or retired model, a timeout — the result carries `aiError` (`provider`, `model`, `kind`, `status`, `message`) and the plugin logs one warning per error kind per run. It uses the same prompt, schema, taxonomy and default models as `@frontguard/cli`, crops screenshots to 5,000 px tall and downscales them to 800 px wide before sending.

## Update Baselines

When you intentionally change your UI:

```bash
# Update all baselines
FRONTGUARD_UPDATE=1 npm exec -- playwright test
```

Or update a single baseline in a test:

```typescript
import { test, expect } from '@playwright/test';
import { visualTest } from '@frontguard/playwright';

test('accept an intentional homepage change', async ({ page }) => {
  await page.goto('https://myapp.com');
  const result = await visualTest(page, 'homepage', { update: true });
  expect(result.passed).toBe(true);
});
```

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
  ssimOverride?: boolean;    // True when a borderline pixel diff passed via SSIM override
  isNewBaseline: boolean;    // True on first local run when baseline was created
  missingBaseline?: boolean; // True when CI failed closed because no baseline existed
  settled?: boolean;         // True when waitForStable frame convergence succeeded
  blockedRequestsCount?: number; // Number of network requests aborted by blockUrls
  clusters?: Array<{         // Connected-component spatial diff clusters
    id: number;
    bbox: { x: number; y: number; width: number; height: number };
    rawDiffPixels: number;
    targetSelector?: string; // Most-specific DOM selector at cluster center
  }>;
  ariaSnapshot?: string;     // Captured ARIA tree when captureAriaSnapshot is enabled
  textSnapshots?: Array<{ kind: 'aria' | 'json' | 'markdown'; status: 'match' | 'mismatch' | 'new' | 'error'; path: string; excerpt?: string }>;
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

Works out of the box in any CI environment. Just commit your baselines:

```gitignore
# .gitignore
__visual_baselines__/*.current.png
__visual_baselines__/*.diff.png
```

Keep baseline PNGs in git. Ignore current/diff files (they're only for debugging).

## License

MIT — [frontguard](https://github.com/ravidsrk/frontguard)
