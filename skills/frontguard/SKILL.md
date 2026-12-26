---
name: frontguard
description: "Visual regression testing with Frontguard: compare pages with approved screenshots, find the element that changed, cover sensitive fields, check one component in a Playwright test, and read the report through MCP. Activate when setting up visual regression tests, verifying UI changes after frontend edits, debugging visual regressions, or configuring @frontguard/cli, @frontguard/playwright, or @frontguard/mcp."
---

# Frontguard

Frontguard takes screenshots of a web app and compares them with approved ones. It runs on your machine and in CI, and keeps the approved screenshots on a git branch called `frontguard-baselines`. Pixels decide whether a run passes. `@frontguard/mcp` lets an agent read the report.

## Quick Decision Tree

1. **Need offline CLI documentation at any time?**
   Run `npx -p @frontguard/cli frontguard guide` or `npx -p @frontguard/cli frontguard guide <topic> --json` (`setup`, `diffing`, `mcp`, `playwright`, `ci`).
2. **Verifying a live dev server across routes & viewports?**
   Use `@frontguard/cli`:
   ```bash
   npx -p @frontguard/cli frontguard init --yes
   npx -p @frontguard/cli frontguard run --url http://localhost:3000 --wait-for-stability --redact-sensitive
   ```
3. **Writing or running Playwright E2E / component visual assertions?**
   Use `@frontguard/playwright` (`visualTest`) with `selector`, `waitForStable`, and `redactSensitive`.
4. **Operating as an AI coding agent inspecting visual regressions?**
   Stop at evidence. Use `@frontguard/mcp` reads: start with `list_regressions` and `{"pr_id": "latest"}`, then `inspect_diff_cluster_dom` → `verify_css_patch` (a static check that renders nothing; re-run `npx -p @frontguard/cli frontguard run` with the same options as before to confirm the pixels, and write the report file again if you read one). Do not call `promote_baseline` or `accept_baseline`, and do not run `update-baselines`. Tell a human to run `npx -p @frontguard/cli frontguard update-baselines --confirm-baselines --wait-for-stability --redact-sensitive` after they review the report, with the same options as the check. `confirm_reviewed: true` is UX only; an agent setting it on itself is not a human review.

---

## Core Workflows

### 1. Pre-Flight & Baseline Capture
```bash
# Diagnose Node, Playwright browsers, config, and git repository state
npx -p @frontguard/cli frontguard doctor

# A human records or updates baselines on the git orphan branch (frontguard-baselines).
# With the options of the check below. Without them, private text is saved as it is and pages show as changed.
# The agent stops before this command. Judge mode and an advisory caption cannot confirm it.
# An agent setting confirm_reviewed: true on itself is not a human review.
npx -p @frontguard/cli frontguard update-baselines --confirm-baselines --url http://localhost:3000 --wait-for-stability --redact-sensitive
```

### 2. Running Deterministic Visual Regression Checks
```bash
# Compare current render against baseline (exit 0 = pass, 1 = regression/new, 2 = error)
npx -p @frontguard/cli frontguard run --url http://localhost:3000 --wait-for-stability --redact-sensitive

# Emulate dark mode and emit machine-readable JSON.
# Uses the same baseline files as the default scheme unless named capture modes (`modes` in frontguard.config.ts) are configured. A stored scheme that differs warns; the exit code stays a pixel result.
npx -p @frontguard/cli frontguard run --url http://localhost:3000 --wait-for-stability --redact-sensitive --color-scheme dark --output json
```

### 3. Pre-Capture Route Actions & Sensitive Input Redaction
Configure `frontguard.config.ts` to open menus, modals, or drawers before capture and automatically mask sensitive inputs. A config that imports `@frontguard/cli` needs it in the project: `npm install -D @frontguard/cli`.
```ts
import { defineConfig } from '@frontguard/cli';

export default defineConfig({
  baseUrl: 'http://localhost:3000',
  viewports: [375, 768, 1440],
  redactSensitive: true,
  waitForStability: { maxAttempts: 4, intervalMs: 120 },
  routes: [
    '/',
    {
      path: '/settings/security',
      label: 'security-drawer-dark',
      colorScheme: 'dark',
      waitForSelector: '[data-testid="security-panel"]',
      actions: [
        { type: 'click', selector: '[data-testid="open-api-keys"]' },
        { type: 'waitForSelector', selector: '[role="dialog"]' },
      ],
    },
  ],
});
```

### 4. Playwright Component-Scoped Visual Assertions
```ts
import { test } from '@playwright/test';
import { visualTest } from '@frontguard/playwright';

test('checkout form stays visually stable', async ({ page }) => {
  await page.goto('http://localhost:3000/checkout');

  const result = await visualTest(page, 'checkout-card', {
    selector: '[data-testid="checkout-form"]',
    redactSensitive: true,
    waitForStable: true,
    threshold: 0.01,
  });

  if (!result.passed) {
    throw new Error(`Regression: ${(result.diffPercentage * 100).toFixed(2)}%`);
  }
});
```

---

## Reference Guides

- [Setup & Configuration (`references/setup.md`)](references/setup.md)
- [How it compares, frame stability & redaction (`references/diffing.md`)](references/diffing.md)
- [MCP server (`references/mcp.md`)](references/mcp.md)
- [Playwright Integration (`references/playwright.md`)](references/playwright.md)
- [CI/CD & GitHub Actions (`references/ci.md`)](references/ci.md)
