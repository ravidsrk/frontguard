/**
 * Built-in offline guide for developers and coding agents (`frontguard guide [topic]`).
 *
 * Exposes task-routed reference guides covering configuration, perceptual
 * diffing, MCP tools, Playwright integration, and CI workflows
 * without requiring network access.
 *
 * @module cli/guide
 */

export interface GuideTopic {
  readonly id: 'setup' | 'diffing' | 'mcp' | 'playwright' | 'ci';
  readonly title: string;
  readonly summary: string;
  readonly content: string;
}

export const GUIDE_TOPICS: readonly GuideTopic[] = [
  {
    id: 'setup',
    title: 'Setup, Discovery & Route Actions',
    summary:
      'Configure frontguard.config.ts, auto-discover routes or Storybook stories, run pre-capture actions, emulate dark mode, and redact sensitive inputs.',
    content: `# Setup, Discovery & Route Actions

## 1. Initialize Configuration
Run \`npx -p @frontguard/cli frontguard init\` or create \`frontguard.config.ts\` yourself. The one below imports the package, so it needs \`npm install -D @frontguard/cli\` first. A plain \`export default { ... }\`, as \`init\` writes it, needs no install:

\`\`\`ts
import { defineConfig } from '@frontguard/cli';

export default defineConfig({
  baseUrl: 'http://localhost:3000',
  routes: [
    '/',
    '/pricing',
    {
      path: '/checkout',
      threshold: 0.01,
      colorScheme: 'dark',
      waitForSelector: '[data-testid="checkout-ready"]',
      actions: [
        { type: 'click', selector: '[data-testid="coupon-toggle"]' },
        { type: 'fill', selector: 'input[name="coupon"]', value: 'SAVE20' },
        { type: 'waitForSelector', selector: '.discount-applied' },
      ],
    },
  ],
  viewports: [375, 768, 1440],
  browsers: ['chromium'],
  smartRender: true,
  redactSensitive: true,
  waitForStability: true,
});
\`\`\`

\`colorScheme\` and \`--color-scheme\` change emulation only on the default baseline file (\`baselines/<route>/<viewport>/<browser>.png\`) and warn when the stored scheme differs without changing the exit code. Use named capture \`modes\` (\`modes: { light: { colorScheme: 'light' }, dark: { colorScheme: 'dark' } }\`) for separate mode-keyed baselines (\`baselines/<route>/<viewport>/<mode>/<browser>.png\`). Two route entries that share a path, viewport, mode, and browser are a config error.

\`onlyChanged\` is off by default, so a run checks every page. \`onlyChanged: true\` or \`--only-changed\` skips pages that the changed files do not seem to reach. That is faster and can miss a change, so do not turn it on for a person who did not ask. The report names the pages that were not checked.

## 2. Automatic Route & Storybook Discovery
- **Filesystem discovery**: Automatically detects Next.js App Router (including route groups and parallel slot filtering), Next.js Pages, Remix (\`_index\` and pathless layouts), SvelteKit, and Nuxt routes when \`routes\` is omitted.
- **Crawler discovery**: Set \`discover: { startUrl: '/', maxDepth: 3, maxRoutes: 50, exclude: ['/admin/*'] }\`.
- **Storybook**: Set \`storybook: { url: 'http://localhost:6006', stories: ['Components/*'] }\`. Storybook 7 is read from \`/stories.json\`. Storybook 8, 9, 10, and 11 share \`/index.json\`, so they use the same parser. The renderer awaits each story's \`play()\` function before capture.
- **Ladle** (off unless set): \`ladle: { dir: 'build' }\` or \`ladle: { url: 'http://localhost:61000' }\` reads \`meta.json\`. Stories open at \`/?story=<id>&mode=preview\` and wait for \`[data-storyloaded]\`.
- **Histoire** (off unless set): \`histoire: { dir: '.histoire/dist' }\` reads \`histoire.json\`. Each variant opens at \`/__sandbox.html?storyId=&variantId=\`.
- **Runner switch**: \`FRONTGUARD_CAPTURE_RUNNER\` or \`captureRunner\` logs a warning when it names a different runner than the one above. Baselines from the previous runner are not comparable. An Argos maintainer reported a Storybook runner switch made 16 of 22 shots 1px wider or taller (https://x.com/gregberge_/status/2110303101538451874). That figure is a vendor measurement, not a Frontguard statistic. Pixelmatch stays the pass/fail gate.

## 3. Sensitive-DOM Redaction, Frame Convergence & Deterministic Anti-Flake Controls
- \`redactSensitive: true\` (or an array of custom CSS selectors) masks \`input[type="password"]\`, credit-card \`autocomplete="cc-*"\` fields, one-time codes, and \`[data-frontguard-redact]\` elements in both screenshots and serialized \`domSnapshot\` HTML while preserving exact box geometry.
- \`waitForStability: true\` polls consecutive frames until two frames in a row converge within subpixel tolerance, and reports spatial bounding boxes (\`motionClusters\`) for any region that fails to settle.
- \`freezeTime: true | number | string\` (\`--freeze-time [timestamp]\`), \`seedRandom: true | number\` (\`--seed-random [seed]\`), and \`blockUrls: string[]\` (\`--block-urls <patterns...>\`) freeze the browser clock, seed \`Math.random()\` with a deterministic Mulberry32 PRNG, and block noisy third-party ad/analytics domains before capture.`,
  },
  {
    id: 'diffing',
    title: 'Perceptual Diffing v2 & Git CAS Baselines',
    summary:
      'Understand pixelmatch + YCbCr Chroma SSIM + Complex Wavelet SSIM, 8-connected diff clustering, and Git orphan branch SHA-256 content-addressable baselines.',
    content: `# Perceptual Diffing v2 & Git CAS Baselines

## 1. Three-Stage Perceptual Diff Engine
1. **Pixel-level YIQ pass (\`pixelmatch\`)**: Fast byte-equality short-circuit followed by YIQ color-space diffing with anti-aliasing detection. In a large even area, a color step of 4 of 255 levels counts as changed too.
2. **8-Connected Component Diff Clustering (\`extractDiffClusters\`) & Spatial DOM Attribution (\`attributeClustersToDom\`)**: Separable box dilation + Union-Find connected-component labeling groups changed pixels into discrete \`DiffCluster[]\` bounding boxes (\`{ id, bbox, rawDiffPixels, density, perimeterRatio, targetSelector, affectedElements }\`), attributing each cluster to the deepest intersecting DOM element selector.
3. **Region-Scoped Perceptual Similarity (\`computeRegionSimilarity\`)**:
   - \`chromaSSIM\`: ITU-R BT.709 YCbCr weighted SSIM (\`0.8*Y + 0.1*Cb + 0.1*Cr\`) evaluated strictly inside each cluster's bounding box, preventing background whitespace dilution and catching isoluminant color regressions.
   - \`cwSSIM\`: Complex Wavelet / Quadrature Gabor Phase SSIM across 4 orientations, invariant to 1–3px subpixel font-hinting shifts across OS renderers while dropping sharply on genuine layout breaks.

## 2. Managing Baselines (\`frontguard-baselines\`)
- Capture or update baselines:
  \`\`\`bash
  npx -p @frontguard/cli frontguard update-baselines --confirm-baselines
  \`\`\`
- Baselines are committed in a single batched worktree transaction to the \`frontguard-baselines\` Git orphan branch alongside \`manifest.json\` (which records SHA-256 digests and \`snapshots\` per viewport/browser). Byte-identical PNG blobs are skipped during writes to deduplicate Git object storage, and your working tree stays 100% free of binary PNG clutter.
- Two apps in one repository need baselines of their own: set \`project: "shop"\` in each config. Without it, a save that would replace the baselines of another folder stops with exit code 2.
- Prune shots the full config no longer declares and, with \`--url\` of the running app, pages that answer 404 or 410. It also drops history that is not a merge-base ancestor. The default is a dry run. When the config has no \`routes\` and most pages are gone, or a page may belong to another branch, \`--apply\` also needs \`--confirm-gone\`, which a person gives after a look at the list. \`--routes\`, \`--shard\`, and \`FRONTGUARD_SHARD\` refuse, because those runs do not see every baseline. See \`docs/baselines.md\`.
  \`\`\`bash
  npx -p @frontguard/cli frontguard prune-baselines
  npx -p @frontguard/cli frontguard prune-baselines --apply
  \`\`\``,
  },
  {
    id: 'mcp',
    title: 'MCP Server for Coding Agents',
    summary:
      'Connect @frontguard/mcp to Claude Code, Cursor, Codex, or Antigravity and use the read tools to inspect, fix, and verify. Baseline writes stay with a human.',
    content: `# MCP server (\`@frontguard/mcp\`)

## 1. Register the MCP Server
Add \`@frontguard/mcp\` to \`.mcp.json\` or \`.cursor/mcp.json\`:

\`\`\`json
{
  "mcpServers": {
    "frontguard": {
      "command": "npx",
      "args": ["-y", "@frontguard/mcp"],
      "env": {
        "FRONTGUARD_LOCAL_REPORT": "./frontguard-report/report.json"
      }
    }
  }
}
\`\`\`

Generate \`./frontguard-report/report.json\` with \`mkdir -p frontguard-report && npx -p @frontguard/cli frontguard run --output json > frontguard-report/report.json\` and set \`FRONTGUARD_LOCAL_REPORT\` for zero-cloud local mode, or set \`FRONTGUARD_API_URL\` and \`FRONTGUARD_API_KEY\` for self-hosted Cloud API mode (there is no hosted default).

## 2. Available Tools (six read tools)
1. \`list_regressions\`: List regression rows for \`pr_id\`: a PR number, a run ID (a local report is \`run_local\` unless it sets an id), or \`"latest"\` for the newest run, which in local-report mode is the report's run. Rows come worst first, each with a \`diffId\` and a \`clusterCount\`. Optional \`repo\`, \`limit\` (default 25, max 200), and \`cursor\` (pass back \`nextCursor\` for the next page).
2. \`inspect_diff_cluster_dom\`: Inspect spatial \`DiffCluster\` bounding boxes, recorded target CSS selectors, AI classification, explanation, and suggested fix for a \`diff_id\`; optional \`cluster_id\`.
3. \`get_suggested_fix\`: Retrieve the stored candidate CSS/HTML patch and its confidence score for a \`diff_id\`. Fixes exist only when the run had an \`ai\` provider and \`generateFixes: true\`.
4. \`verify_css_patch\`: Statically check a candidate patch (\`diff_id\`, \`target_selector\`, \`css_patch\`): balanced braces, selector alignment with the recorded target, and a deny list for rules that load something (\`@import\`, \`url()\`, \`image-set()\`) or hide an element. It renders nothing: \`staticCheck: "pass"\` comes with \`rendered: false\`.
5. \`recent_runs\`: List recent visual test runs and their regression counts; optional \`repo\`, \`branch\`, \`limit\`.
6. \`list_horizontal_overflow\`: List visible unclipped boxes past the right edge, flagged rows only unless \`flagged_only\` is false, paged with \`limit\` and \`cursor\`. It does not change the pixel exit code.

\`promote_baseline\` and \`accept_baseline\` are not part of the agent workflow. They are unregistered unless \`FRONTGUARD_MCP_WRITES=1\`, and refuse to work with a local report. With a Cloud API both approve the whole run and make its screenshots that API's baselines. They never change the \`frontguard-baselines\` git branch. \`confirm_reviewed: true\` is UX only — an agent setting it is not a human review. A human writes baselines with \`npx -p @frontguard/cli frontguard update-baselines --confirm-baselines\`.

## 3. Agent Loop
1. Call \`list_regressions\` with \`{"pr_id": "latest"}\`.
2. For each row, call \`inspect_diff_cluster_dom\` with \`{"diff_id": "<diffId>"}\`.
3. Check a candidate fix with \`verify_css_patch\`, apply it, and re-run \`npx -p @frontguard/cli frontguard run\` to confirm the pixels. With a local report, write it again with the command above, or you read the old one.
4. Stop. A human reviews the report and updates baselines.`,
  },
  {
    id: 'playwright',
    title: 'Playwright Integration (@frontguard/playwright)',
    summary:
      'Add perceptual SSIM visual assertions, component selector scoping, sensitive input redaction, and frame stability settling to Playwright tests.',
    content: `# Playwright Integration (\`@frontguard/playwright\`)

## 1. Full-Page & Component-Scoped Visual Tests
\`\`\`ts
import { test, expect } from '@playwright/test';
import { visualTest } from '@frontguard/playwright';

test('checkout page and summary card match baseline', async ({ page }) => {
  await page.goto('http://localhost:3000/checkout');

  // Full-page assertion with sensitive input redaction & frame stability convergence
  const pageResult = await visualTest(page, 'checkout-full', {
    threshold: 0.01,
    redactSensitive: true,
    waitForStable: true,
  });
  expect(pageResult.passed).toBe(true);

  // Component-scoped assertion targeting a single selector bounding box
  const cardResult = await visualTest(page, 'order-summary', {
    selector: '[data-testid="order-summary"]',
    threshold: 0.005,
  });
  expect(cardResult.passed).toBe(true);
});
\`\`\`

## 2. Updating Playwright Baselines
Run with \`FRONTGUARD_UPDATE=1 npx playwright test\` or pass \`{ update: true }\` to overwrite baselines.`,
  },
  {
    id: 'ci',
    title: 'Hermetic Docker Rendering & CI Workflows',
    summary:
      'Run deterministic Linux rendering via --docker, fetch/update the frontguard-baselines orphan branch in CI, and upload HTML diff reports.',
    content: `# Hermetic Docker Rendering & CI Workflows

## 1. Container Rendering with \`--docker\`
macOS CoreText and Linux FreeType render subpixel font glyphs differently. Build the repository's pinned Linux Playwright image locally (\`https://frontguard.dev/docs/cross-os-rendering\`) and run with \`--docker\` to execute inside that Linux container (cross-host equivalence has not been measured):

\`\`\`bash
npx -p @frontguard/cli frontguard run --docker --url http://localhost:3000
\`\`\`
(\`localhost\` / \`127.0.0.1\` URLs are automatically rewritten to \`host.docker.internal\` inside the container.)

## 2. GitHub Actions Workflow Pattern
1. Check out the whole history (\`fetch-depth: 0\` for \`actions/checkout\`). Without it, a page that another branch added is an error. Then fetch the \`frontguard-baselines\` branch:
   \`git fetch --no-tags origin +refs/heads/frontguard-baselines:refs/remotes/origin/frontguard-baselines\`
2. Run \`npx -p @frontguard/cli frontguard run --url http://127.0.0.1:3000\`
3. Upload \`./frontguard-report/\` as a workflow artifact on failure for side-by-side HTML inspection.`,
  },
] as const;

export function getGuideTopic(topicId: string): GuideTopic | undefined {
  const normalized = topicId.trim().toLowerCase();
  return GUIDE_TOPICS.find((t) => t.id === normalized);
}

export function formatGuideIndex(): string {
  const lines: string[] = [
    '',
    '  Frontguard Developer & Agent Guide',
    '  ==================================',
    '',
    '  Available topics (run `npx -p @frontguard/cli frontguard guide <topic>`, or with --json for all of them):',
    '',
  ];

  for (const topic of GUIDE_TOPICS) {
    lines.push(`    ${topic.id.padEnd(12)} ${topic.title}`);
    lines.push(`    ${''.padEnd(12)} ${topic.summary}`);
    lines.push('');
  }

  return lines.join('\n');
}
