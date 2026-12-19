export type GroupKind = 'added' | 'changed' | 'security' | 'testing'

export interface ChangeEntry {
  term: string
  detail: string
}

export interface ChangeGroup {
  kind: GroupKind
  items: ChangeEntry[]
}

export interface Release {
  version: string
  statusLabel: string
  vColor: string
  tagColor: string
  tagBorder: string
  tagBg: string
  date: string
  isoDate?: string
  title: string
  summary: string
  groups: ChangeGroup[]
}

const add = '#4fb477'
const chg = '#5b8def'
const sec = '#e8862e'
const test = '#c678dd'

export const RELEASES: Release[] = [
  {
    version: 'Unreleased',
    vColor: '#e8862e',
    statusLabel: 'IN PROGRESS',
    tagColor: '#e8862e',
    tagBorder: '#3a2a18',
    tagBg: '#1a130b',
    date: 'on main',
    title: '0.3.0 (RC): Node 22, named capture modes, unified AI & full-stack hardening',
    summary:
      'Release candidate 0.3.0 raises minimum Node.js to 22, adds named capture modes, unified multi-provider AI with budget caps and evals, bounded MCP pagination, and full-stack CLI/Playwright/MCP/Cloud API hardening.',
    groups: [
      {
        kind: 'changed',
        items: [
          {
            term: 'Node.js 22 minimum & Playwright 1.65.0',
            detail:
              ': raises engines.node to >=22 across all five packages (Node 20 is EOL), updates Playwright to 1.65.0, and clears all production and dev npm audit advisories.',
          },
          {
            term: 'Fail-closed pipeline, named capture modes & read-only baselines',
            detail:
              ': adds named capture modes (colorScheme, reducedMotion, forcedColors, contrast, locale, timezoneId) with mode-keyed baselines, explicit --confirm-baselines writes, frontguard review, prune-baselines, and ignores commands.',
          },
          {
            term: 'Unified BYOK AI transport, budget caps & eval harness',
            detail:
              ': defaults to gpt-6-luna / claude-sonnet-5-5 / gemini-3.5-flash-lite with schema-constrained JSON, ai.maxCalls budgets, aiUsage telemetry, FRONTGUARD_DEBUG_AI, and npm run eval:ai while keeping pixelmatch as the sole pass/fail gate.',
          },
          {
            term: 'Bounded MCP server & Cloud API hardening',
            detail:
              ': adds pagination (limit/cursor/nextCursor) to list_regressions and list_horizontal_overflow, honest staticCheck/approvalRecorded contracts, post-erasure write guards, pre-write promotion gates, and OpenAPI parity.',
          },
          {
            term: 'Perceptual diffing v2 & spatial DOM-cluster attribution',
            detail:
              ': pixelmatch 8 with 16×16 localized window guard, connected-component diff bounding boxes, spatial cluster targetSelector DOM attribution, region-scoped chroma YCbCr SSIM + 4-orientation CW-SSIM, and optional text snapshots.',
          },
          {
            term: 'CLI agent guide, anti-flake controls & story discovery',
            detail:
              ': adds frontguard guide [topic] (--json), waitForStability multi-frame convergence, redactSensitive DOM/HTML input masking, freezeTime / seedRandom / blockUrls controls, per-route actions, and Storybook 7–11 / Ladle / Histoire discovery.',
          },
        ],
      },
      {
        kind: 'security',
        items: [
          {
            term: 'HTTP security headers, SSRF guards & npm OIDC Trusted Publishing',
            detail:
              ': strict CSP/HSTS/frame-ancestors headers on frontguard.dev, monitor/Slack/Vercel SSRF and auth hardening, 0 npm audit vulnerabilities, and Node 24 OIDC Trusted Publishing support.',
          },
        ],
      },
    ],
  },
  {
    version: '0.2.2',
    vColor: '#4fb477',
    statusLabel: 'LATEST RELEASE',
    tagColor: '#4fb477',
    tagBorder: '#24472f',
    tagBg: '#0e1410',
    date: '2026-06-21',
    isoDate: '2026-06-21',
    title: 'Config loader & package metadata alignment',
    summary:
      'Preserves optional dependencies in the published CLI config loader and aligns README and release metadata across all five published npm packages.',
    groups: [
      {
        kind: 'changed',
        items: [
          {
            term: 'CLI config loader dependencies',
            detail:
              ': keeps optional TypeScript/ESM config loader dependencies intact in the published @frontguard/cli tarball.',
          },
          {
            term: 'Workspace package READMEs & version sync',
            detail:
              ': ships workspace-local READMEs and closes release metadata drift across @frontguard/cli, @frontguard/playwright, @frontguard/mcp, create-frontguard-plugin, and @frontguard/netlify-plugin.',
          },
        ],
      },
    ],
  },
  {
    version: '0.2.1',
    vColor: '#5b8def',
    statusLabel: 'PATCH RELEASE',
    tagColor: '#5b8def',
    tagBorder: '#1f3256',
    tagBg: '#0d1320',
    date: '2026-06-20',
    isoDate: '2026-06-20',
    title: 'Production-close remediation',
    summary:
      'Republishes the five public npm packages with config loader, MCP stdio, Storybook 8.6, supply-chain, SSRF, and documentation fixes.',
    groups: [
      {
        kind: 'changed',
        items: [
          {
            term: 'CLI config loader & telemetry opt-out precedence',
            detail:
              ': resolves .ts/.js/.mjs/.cjs configs cleanly and ensures environment opt-outs override telemetry.enabled.',
          },
          {
            term: 'MCP server & Storybook 8.6 readiness',
            detail:
              ': realpath-safe MCP entry guard with clean stdio JSON-RPC output, and Storybook 8.6 finished-phase parameter discovery.',
          },
          {
            term: 'Netlify plugin & canonical install docs',
            detail:
              ': inspects real cloud-api status values and standardizes scoped @frontguard/cli commands across docs.',
          },
        ],
      },
      {
        kind: 'security',
        items: [
          {
            term: 'Supply-chain & Slack SSRF guards',
            detail:
              ': migrated to @daytona/sdk, cleared high/critical audit findings, and added SSRF validation on Slack slash-command URLs.',
          },
        ],
      },
    ],
  },
  {
    version: '0.2.0',
    vColor: '#c8c0b6',
    statusLabel: 'MINOR RELEASE',
    tagColor: '#c8c0b6',
    tagBorder: '#2a2622',
    tagBg: '#131210',
    date: '2026-06-17',
    isoDate: '2026-06-17',
    title: 'The "earn trust" release',
    summary:
      'The core engine is joined by an AI auto-fix moat, a cloud platform, production monitoring, and a full integration surface.',
    groups: [
      {
        kind: 'added',
        items: [
          {
            term: 'Storybook integration',
            detail:
              ': a storybook config block enumerates stories from a running Storybook (8.x / 7.x) and renders each, with play()-aware capture and per-story overrides. frontguard init auto-detects .storybook.',
          },
          {
            term: 'OpenTelemetry export',
            detail:
              ': run completions emit OTLP/HTTP metrics (runs, comparisons, regressions, duration) to a configurable endpoint; runs on Cloudflare Workers.',
          },
          {
            term: 'Native Slack app',
            detail:
              ': a Hono handler with signing-secret verification, the /frontguard slash command, OAuth v2 install, and result posting.',
          },
          {
            term: 'Run-over-run perf regressions',
            detail:
              ': the perf-budgets plugin can persist each run’s metrics and flag any metric that degraded since the last run.',
          },
          {
            term: 'Accessibility-aware AI',
            detail:
              ': axe-core violations are fused into the AI prompt so the model can correlate a visual change with a known a11y issue.',
          },
          {
            term: 'frontguard doctor',
            detail:
              ': environment diagnostics for sources of non-determinism (Node, Playwright/Chromium, browsers, config, git state).',
          },
          {
            term: 'frontguard monitor',
            detail:
              ': live production URL monitoring with --once, --watch/--interval daemon polling, --history, and webhook alerts.',
          },
          {
            term: 'AI fix generation + sandbox verification',
            detail:
              ': generateFixes produces minimal CSS patches; verifyFixes applies them in a sandbox, re-renders, and re-compares against baseline.',
          },
          {
            term: 'Fix-pattern database (reuse patterns accepted ≥3 times)',
            detail:
              ': a SQLite store with accept-fix / reject-fix / export-patterns; the pipeline reuses patterns accepted ≥3 times before calling the AI.',
          },
          {
            term: 'Accessibility & performance plugins',
            detail:
              ': axe-core WCAG audits and LCP/CLS/TTFB budgets, both correlated inline with the visual diff.',
          },
          {
            term: 'Cloud platform (Hono, D1+R2+GitHub OAuth)',
            detail:
              ': a Hono service with run submission, baseline approval and usage metering; Cloudflare D1 + R2 + GitHub OAuth.',
          },
          {
            term: 'Teams & billing (Stripe)',
            detail:
              ': multi-tenant teams with roles, invitations, approvals, an activity feed, and Stripe billing.',
          },
          {
            term: 'Integrations (Vercel OAuth, Netlify Build Plugin, GitHub App)',
            detail: ': real Vercel OAuth app, Netlify Build Plugin, and a GitHub App with Check Runs.',
          },
        ],
      },
      {
        kind: 'changed',
        items: [
          {
            term: 'docs migrated VitePress → Fumadocs',
            detail: '',
          },
          {
            term: 'reporters render a11y/perf/3rd-party sections',
            detail: '',
          },
        ],
      },
    ],
  },
  {
    version: '0.1.0',
    vColor: '#c8c0b6',
    statusLabel: 'INITIAL RELEASE',
    tagColor: '#c8c0b6',
    tagBorder: '#2a2622',
    tagBg: '#131210',
    date: '2026-01-01',
    isoDate: '2026-01-01',
    title: 'The core engine',
    summary:
      'CLI, route discovery, multi-browser capture, pixel diffing, AI analysis, Git baselines and the plugin architecture: the foundation.',
    groups: [
      {
        kind: 'added',
        items: [
          { term: 'CLI', detail: ': frontguard init and run with proper flow control and exit codes.' },
          {
            term: 'route discovery',
            detail:
              ': auto-crawl plus filesystem detection for Next.js, Nuxt, SvelteKit, Astro and Remix.',
          },
          { term: 'multi-browser capture', detail: ': Chromium, Firefox and WebKit via Playwright.' },
          {
            term: 'pixelmatch diffing (0–100%)',
            detail: ': pixel-level diffing via pixelmatch with a standardized 0–100 diff percentage.',
          },
          {
            term: 'AI analysis (BYOK)',
            detail:
              ': BYOK support for OpenAI and Anthropic vision models on a unified confidence scale.',
          },
          {
            term: 'Git baselines (orphan branch)',
            detail: ': orphan-branch storage for baseline screenshots via worktrees.',
          },
          {
            term: 'plugin architecture (6 hooks + Figma/perf/monitor)',
            detail:
              ': 6 lifecycle hooks with error isolation, plus Figma, perf-budgets and monitoring plugins.',
          },
        ],
      },
      {
        kind: 'security',
        items: [
          {
            term: 'hardened by default',
            detail:
              ': shell-injection prevention, path-traversal guards, API-key redaction, and XSS-escaped HTML reports.',
          },
        ],
      },
      {
        kind: 'testing',
        items: [
          {
            term: '395 tests across 26 test files',
            detail:
              ' covering 27 source files: vision, crawler, Playwright, plugins, reporters, storage and E2E.',
          },
        ],
      },
    ],
  },
]

export const GROUP_COLORS: Record<GroupKind, string> = {
  added: add,
  changed: chg,
  security: sec,
  testing: test,
}

export const GROUP_LABELS: Record<GroupKind, string> = {
  added: 'ADDED',
  changed: 'CHANGED',
  security: 'SECURITY',
  testing: 'TESTING',
}