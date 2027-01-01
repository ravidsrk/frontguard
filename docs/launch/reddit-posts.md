# Reddit Posts

> Post this after 0.3.0 is on npm. It describes features that 0.2.2 does not have.

> Each post leads with value and discloses affiliation. Engage in the comments;
> don't drop-and-run. Space posts across 2–3 days.

---

## r/webdev

**Title:** How we tamed visual-regression flake and stopped bloating `main` with baseline PNGs

**Body:**

If you've ever added visual regression tests and then muted the channel they post
to, this is for you. The killer isn't pixel detection — pixelmatch has done that
for years — it's noisy renders (clocks, random data, third-party scripts,
mid-frame animations) and messy baseline storage. Once a red run "usually means
nothing," people stop looking.

A few things that actually helped us, regardless of tooling: (1) lock down
render-time nondeterminism (`page.clock`, seeded `Math.random()`, blocking
analytics/chat scripts, waiting for consecutive frames to settle, plus opt-in
multi-render consensus); (2) keep `pixelmatch` as the deterministic pass/fail
gate while optionally adding plain-English cluster context on failures; (3) stop
committing baseline PNGs to `main` (they bloat history forever) — we moved ours
to a git orphan branch.

I ended up building these ideas into an open-source CLI tool called Frontguard
(MIT, Playwright-native, deterministic pixel gate + optional BYOK vision triage).
Repo's here if useful: https://github.com/ravidsrk/frontguard — mostly curious
how others are taming visual flake. What's worked for you?

---

## r/reactjs

**Title:** Visual testing React apps without Storybook — testing real routes instead of isolated components

**Body:**

Most visual testing advice for React assumes Storybook. That's great for a design
system, but a lot of bugs only show up when real data, real routing, and real CSS
cascade collide on an actual page. Component-in-isolation snapshots miss those.

I've been testing deployed routes directly with Playwright instead, and the main
challenge is flake (clocks, animations, third-party scripts, lazy images) plus
reviewing what actually shifted. Two things that helped: deterministic capture
locks (clock freeze, PRNG seed, request blocking, frame-stability convergence,
and opt-in multi-render consensus) plus spatial diff clustering and optional
advisory vision triage so reviewers see what moved while pixelmatch stays the
deterministic gate.

I packaged this as an open-source tool, @frontguard/cli + @frontguard/playwright
(MIT; latest release: 0.3.0). The Playwright integration is a
small helper call plus an explicit assertion:

```ts
import { test, expect } from '@playwright/test';
import { visualTest } from '@frontguard/playwright';

test('home', async ({ page }) => {
  await page.goto('/');
  const result = await visualTest(page, 'home');
  expect(result.passed).toBe(true);
});
```

Repo: https://github.com/ravidsrk/frontguard. Curious whether folks here test full
routes or stick to Storybook-level snapshots — and why.

---

## r/node

**Title:** A CLI-first approach to visual regression testing (BYO model key, self-hostable)

**Body:**

Sharing an approach in case it's useful for anyone wiring visual checks into a
Node CI pipeline. The goal was a tool that runs entirely from the command line, no
mandatory SaaS, with results you actually trust.

The flow: `npm exec --yes --package="@frontguard/cli@0.3.0" -- frontguard run --url <url>` captures screenshots with Playwright
(with optional clock freeze, PRNG seeding, request blocking, frame stability,
and multi-render consensus), compares deterministically with `pixelmatch` + SSIM
fallback, and optionally sends failing diffs to a vision model (OpenAI,
Anthropic, Gemini, or an OpenAI-compatible `baseUrl` — your key, images don't
pass through any server I run) for advisory `regression` / `intentional` /
`content_update` notes. Baselines are stored on a git orphan branch instead of
bloating `main`. It's MIT and runs locally or in your own CI with no hosted
dependency.

Packages (latest release: 0.3.0): @frontguard/cli and
@frontguard/playwright. Repo:
https://github.com/ravidsrk/frontguard. Feedback on the CLI ergonomics and CI
integration especially welcome — what would make this drop cleanly into your
pipeline?
