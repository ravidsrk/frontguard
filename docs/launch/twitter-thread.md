# X / Twitter Thread

> Post this after 0.3.0 is on npm. It describes features that 0.2.2 does not have.

> 8 tweets. Hook → problem → solution (3 pillars) → demo → honesty → CTA.
> Keep each under 280 chars. Attach a real recorded clip before posting.

---

**1/ (hook)**

Everyone adds visual regression tests. Then everyone mutes the channel they post
to.

The problem was never detecting changed pixels. It's noisy renders and baseline
PNG bloat on `main`.

We built Frontguard to fix that. 🧵

---

**2/ (problem)**

The failure mode you know: run goes red, you open the diff, and it's a ticking
clock, a random chart, a third-party widget, or a mid-frame animation.

Once red "usually means nothing," the tool is dead.

---

**3/ (why existing tools don't cut it)**

Percy → starts ~$199/mo, then $0.036 per extra screenshot.
Chromatic → great, but Storybook-centered ($179/mo).
BackstopJS → low activity.
Lost Pixel → archived April 2026.

We wanted a modern, MIT, CLI-first Playwright runner.

---

**4/ (solution — pillar 1)**

Deterministic `pixelmatch` + a 16×16 localized window guard stay the pass/fail
gate — models never silently pass a regression.

Optional BYOK AI vision (OpenAI / Anthropic / Gemini / Ollama) adds advisory
plain-English context on failures.

---

**5/ (solution — pillars 2 & 3)**

🔒 Anti-flake: clock freeze, PRNG seed, request blocking, frame stability, plus
opt-in multi-render consensus.

🌿 Baselines live on a git orphan branch — versioned with your code, zero bloat
on `main`.

CLI-first. Playwright-native.

---

**6/ (demo)**

Capture reviewed baselines, then compare:

  npx -p @frontguard/cli frontguard update-baselines --confirm-baselines
  npx -p @frontguard/cli frontguard run

…or use `visualTest(page, 'home')` in `@frontguard/playwright`, plus
`@frontguard/mcp` for coding agents.

[attach recorded clip]

---

**7/ (honesty)**

Not magic: cross-OS font rendering still favors Linux/Docker baselines, and
optional AI triage is advisory only. Humans stay in control of baseline writes
with explicit confirmation (`--confirm-baselines` / `frontguard review`).

---

**8/ (CTA)**

Frontguard is MIT, local-first, and on npm today (`@frontguard/cli`,
`@frontguard/playwright`, `@frontguard/mcp`).

If you've ever muted a visual-test channel, try it on a real repo and open an
issue where it breaks.

⭐ Repo: github.com/ravidsrk/frontguard
🌐 frontguard.dev
