# Playwright Integration (`@frontguard/playwright`)

`@frontguard/playwright` compares a page or one element with an approved PNG from inside a Playwright test. It needs `@playwright/test`: `npm install -D @playwright/test @frontguard/playwright`.

## Full-Page & Component-Scoped Visual Checks

```ts
import { test } from '@playwright/test';
import { visualTest } from '@frontguard/playwright';

test('pricing tier card matches baseline', async ({ page }) => {
  await page.goto('http://localhost:3000/pricing');

  const result = await visualTest(page, 'pricing-pro-card', {
    selector: '[data-testid="tier-pro"]', // Crop to a specific component
    threshold: 0.01,                      // 1% pixel ratio threshold
    mask: ['.live-currency-ticker'],      // Mask volatile dynamic selectors
    redactSensitive: true,                // Mask password/CC/OTP/[data-frontguard-redact]/[data-sensitive]
    waitForStable: true,                  // Poll until 2 consecutive frames converge
  });

  if (!result.passed) {
    throw new Error(`Visual regression: ${result.diffPercentage}`);
  }
});
```

`expectVisual(page, name, options)` takes the same options and fails the test itself, with the reason in the message.

## Options Reference (`VisualTestOptions`)

- **`threshold`** (`number`, default `0.01`): Changed-pixel ratio in `[0, 1]` (`0.01` = 1%).
- **`selector`** (`string`): Optional CSS selector to capture a single component (`page.locator(selector).first().screenshot()`) instead of the full page.
- **`fullPage`** (`boolean`, default `true`): Capture full scrollable page when `selector` is not set.
- **`mask`** (`string[]`): CSS selectors to hide (`visibility: hidden`) during capture.
- **`maskRegions`** (`Array<{ x: number; y: number; width: number; height: number }>`): Explicit coordinate rectangles covered with neutral gray boxes during capture.
- **`redactSensitive`** (`boolean | string[]`): Mask sensitive inputs (`input[type="password"]`, `input[name*="passw" i]` except checkboxes, radios and buttons, `input[autocomplete="current-password"]`, `input[autocomplete="new-password"]`, `input[autocomplete="one-time-code"]`, `input[autocomplete^="cc-"]`, `input[name*="card" i]`, `input[name*="cvv" i]`, `input[name*="cvc" i]`, `[data-frontguard-redact]`, `[data-sensitive]`, plus any custom selectors) while preserving layout geometry.
- **`waitForStable`** (`boolean | { maxAttempts?: number; intervalMs?: number }`): Wait for consecutive frames to settle before returning the screenshot (defaults: `maxAttempts: 3`, `intervalMs: 80`).
- **`freezeTime`** (`boolean | number | string`, default `false`): Stops the clock when the picture is taken, which is too late for a date that the page wrote while it loaded: call `page.clock.setFixedTime` before `goto` for that. `true` is January 1, 2024. Also takes epoch milliseconds or an ISO date.
- **`seedRandom`** (`boolean | number`, default `false`): Makes `Math.random()` repeatable from when the picture is taken. `true` uses the seed 42.
- **`restoreAfter`** (`boolean`, default `false`): Undo `freezeTime` and `seedRandom` after the capture, so the rest of the test runs at the real time.
- **`blockUrls`** (`string[]`): Patterns of requests to block while the picture is taken.
- **`captureAriaSnapshot`** (`boolean`, default `false`): Also saves and compares the accessibility tree as text. A difference does not change `passed`.
- **`textSnapshot`** (`{ json?: string; markdown?: string }`): Also saves and compares the text of these selectors. A difference does not change `passed`.
- **`ai`** (`boolean | { provider: 'openai' | 'anthropic' | 'gemini', model?, baseUrl?, … }`, default `false`): Asks a model to describe a failed comparison. It needs a key in the environment and never changes `passed`. A test process makes at most 50 calls; `FRONTGUARD_AI_MAX_CALLS` changes that.
- **`update`** (`boolean`): Accept current screenshot as the new baseline (also enabled when `FRONTGUARD_UPDATE=1`).
- **`baselineDir`** (`string`, default `'__visual_baselines__'`): Directory for baseline, current, and diff PNG artifacts.
