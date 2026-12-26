# Show HN

> Post this after 0.3.0 is on npm. It describes features that 0.2.2 does not have.

**Title:**

Show HN: Frontguard – open-source CLI visual regression testing with git orphan baselines and optional BYOK AI review

**URL:** https://github.com/ravidsrk/frontguard

**Body:**

I've watched a lot of teams add visual regression tests and then quietly mute the
channel they post to. The reason is usually the same: noisy renders and painful
baseline management — a 2px font shift, a ticking clock, a third-party widget, or
hundreds of megabytes of baseline PNGs committed onto main. Existing options
didn't fit how I wanted to work: Percy starts around $199/mo plus $0.036 per extra
screenshot, Chromatic is great but Storybook-centered ($179/mo), BackstopJS has low
activity, and Lost Pixel was archived in April 2026. So I built Frontguard — a
CLI-first, Playwright-native visual regression toolkit under MIT.

It is built around three ideas. First, deterministic `pixelmatch` (with a 16×16
localized window guard and perceptual SSIM fallback) stays the sole pass/fail
gate, while optional BYOK vision analysis (OpenAI, Anthropic, Gemini, or any
OpenAI-compatible endpoint like Ollama/OpenRouter — images never touch a server I
run) adds plain-English advisory explanations and spatial DOM cluster attribution.
Second, deterministic capture locks (`freezeTime`, `seedRandom`, `blockUrls`,
`waitForStability`, `redactSensitive`, plus opt-in multi-render consensus) cut
flake at render time. Third, baselines live on a dedicated `frontguard-baselines`
git orphan branch with human-confirmed updates, so main never bloats and no
external SaaS is required. It also ships an in-test `@frontguard/playwright`
helper and a read-only-by-default `@frontguard/mcp` server for coding agents.
I'd love feedback on the CLI ergonomics and diff triage — site is
https://frontguard.dev.
