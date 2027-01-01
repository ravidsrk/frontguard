# CI/CD & GitHub Actions Integration

## Git Orphan Branch Baselines (`frontguard-baselines`)

Frontguard stores baseline PNGs and `manifest.json` (with SHA-256 content hashes) in a dedicated git orphan branch named `frontguard-baselines`.

- **Important CI Requirement**: Explicitly fetch `origin/frontguard-baselines` (e.g. `git fetch origin frontguard-baselines:frontguard-baselines || true`), and use `fetch-depth: 0`. Without the history a run cannot tell a page of an unmerged branch from a page that is gone, `prune-baselines` keeps baselines whose branch it does not know, and `onlyChanged` misses the base commit.

## GitHub Actions Workflow (`.github/workflows/frontguard.yml`)

```yaml
name: Visual Regression
on:
  pull_request:
    branches: [main]

permissions:
  contents: read
  pull-requests: write

jobs:
  visual-check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0

      - name: Fetch accepted baselines branch
        run: git fetch origin frontguard-baselines:frontguard-baselines || true

      - uses: actions/setup-node@v7
        with:
          node-version: 22

      - run: npm ci
      # Install the browser build that matches @frontguard/cli's Playwright.
      # GitHub-hosted runner images update browsers on their own, and that
      # drift flaked screenshot tests:
      # https://x.com/karlhorky/status/2082458846031696091
      - run: npx -p @frontguard/cli playwright install --with-deps chromium

      - name: Start app & run Frontguard
        run: |
          npm run build
          npm run start &
          npx wait-on --timeout 60000 http://localhost:3000
          npx -p @frontguard/cli frontguard run --url http://localhost:3000 --wait-for-stability --redact-sensitive
        env:
          # Posts the result as a comment on the pull request.
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}

      - uses: actions/upload-artifact@v7
        if: always()
        with:
          name: frontguard-report
          path: frontguard-report/
```

## Cross-OS Deterministic Rendering (`--docker`)

Font hinting and anti-aliasing differ between macOS (CoreText) and Linux (FreeType). If developers record baselines on macOS and CI runs on Ubuntu, build the repository-source renderer image locally (see `https://frontguard.dev/docs/cross-os-rendering`) and run Frontguard inside the Linux container:

```bash
npx -p @frontguard/cli frontguard run --docker --url http://localhost:3000 --wait-for-stability --redact-sensitive
```

When `--docker` is passed, Frontguard automatically rewrites `localhost` / `127.0.0.1` URLs to `host.docker.internal` inside the container.
