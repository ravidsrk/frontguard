# Frontguard — External Validation Harness

This directory contains a dogfooding harness that runs **Frontguard** against a
curated set of real-world, production-grade open-source frontends. The goal is
to measure how Frontguard performs in the wild — specifically its **false
positive rate** and the accuracy of its AI regression classification — rather
than against toy fixtures.

## Why

False positives from rendering noise are a top reason teams abandon visual
regression suites. The only honest way to validate Frontguard's deterministic
capture controls, pixel gate, and optional advisory AI classification is to
point the harness at diverse, real codebases and record exact results and their
limits.

## Files

| File              | Purpose                                                        |
| ----------------- | -------------------------------------------------------------- |
| `repos.json`      | The 5 target repos, their dev commands, URLs, and routes.      |
| `run-external.sh` | The harness: clone → install → boot → run Frontguard → tear down. |
| `results/`        | Per-repo JSON output (`<name>.json`). Git-ignored except `.gitkeep`. |

## Requirements

- **node** (>= 22) and **npx**
- **git**
- **jq**
- Optional: **pnpm** / **yarn** (auto-detected from each repo's lockfile)

## Usage

```bash
# Run all repos defined in repos.json
./validation/run-external.sh

# Run a single repo by its "name"
./validation/run-external.sh taxonomy

# #285 pixel arm: local seeded fixtures, then the same five repos.
# Writes validation/results/pixel-285/ and does not replace this harness.
FRONTGUARD_NODE_MODULES=/path/to/node_modules \
FRONTGUARD_FILTER_SRC=/path/to/checkout-with-321 \
  ./validation/run-external.sh --pixel
```

`--pixel` is a measurement run, not an accuracy claim. Pixelmatch remains the
only pass/fail signal. Recheck passes are not accuracy. The v0.2 0.0% figure,
when cited, keeps its limits: two of five repos, Chromium, one macOS host, AI
off, no true-positive arm, SSIM not exercised, CLI 0.2.0
(`validation/results-v0.2.md`, 2026-06-20). See
[`results-note-template.md`](./results-note-template.md).

Each repo is cloned into an isolated temp directory, dependencies are installed,
the dev server is started, Frontguard is run against every configured route, and
everything is torn down afterward (via a `trap`-based cleanup). A failure in any
single repo is logged as a `WARNING` and skipped — the harness keeps going.

## The 5 Target Repos

| Name                 | Repo                              | Category                | Notes                              |
| -------------------- | --------------------------------- | ----------------------- | ---------------------------------- |
| `taxonomy`           | `shadcn-ui/taxonomy`              | Next.js app             | App Router, marketing + dashboard. |
| `tailwind-dashboard` | `shadcn-ui/next-template`         | Tailwind dashboard      | Tailwind-heavy UI surfaces.        |
| `chakra-ui-docs`     | `chakra-ui/chakra-ui-docs`        | component library docs  | Many components, theming.          |
| `medusa-storefront`  | `medusajs/nextjs-starter-medusa`  | e-commerce storefront   | Cart/checkout flows, port 8000.    |
| `nextra-docs`        | `shuding/nextra`                  | docs site               | MDX docs, dark/light themes.       |

> Repos and routes are intentionally diverse (marketing pages, dashboards,
> component galleries, commerce flows, docs) to stress different rendering
> characteristics.

## Interpreting Results

Each run writes `results/<name>.json` with this shape:

```json
{
  "name": "taxonomy",
  "repo": "shadcn-ui/taxonomy",
  "category": "Next.js app",
  "baseUrl": "http://localhost:3000",
  "timestamp": "2026-01-01T00:00:00Z",
  "runs": [
    {
      "route": "/",
      "url": "http://localhost:3000/",
      "result": { "...": "frontguard run --output json payload" }
    }
  ]
}
```

What to look at in each `result`:

- **status / verdict** — `pass` vs `fail` for the route.
- **classification** — optional advisory AI label for a failing diff (does not change pixel pass/fail):
  - `regression` — an unintended visual change.
  - `intentional` — a deliberate design change.
  - `content_update` — dynamic/data-driven change (e.g. a new blog post).
- **flake / consensus** — whether opt-in multi-render consensus (`antiFlakeRenders`) suppressed a flaky diff.
  Persistent flake across renders is a signal to investigate.

### How to judge a run "good"

1. **Baseline capture** (`frontguard update-baselines --confirm-baselines`) establishes accepted baselines on `frontguard-baselines`.
2. **Re-run with no code changes** (`frontguard run`) should be **100% green**. Any failure here is a false positive on the pixel gate.
3. **Seeded mutations** (`--pixel`) verify recall across single- and multi-viewport mutations (`results-pixel.md`).

Summaries of recorded runs live in [`results-v0.2.md`](./results-v0.2.md),
[`results-pixel.md`](./results-pixel.md), and [`results-overflow.md`](./results-overflow.md).
