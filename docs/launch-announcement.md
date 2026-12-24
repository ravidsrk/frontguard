# Frontguard — Launch Announcement Kit

This is the master template + ready-to-post drafts for launching Frontguard
across channels. Each channel has a clearly delimited section below. Longer-form
pieces also live as standalone files under [`docs/launch/`](./launch/) for easy
copy-paste.

**Product one-liner:** Frontguard is a CLI-first, open-source visual regression
testing tool built on Playwright. Deterministic pixelmatch + localized 16×16
window checks control pass/fail, deterministic anti-flake controls (clock
freeze, PRNG seeding, request blocking, frame stability, optional multi-render
consensus) tame rendering noise, optional BYOK AI vision (OpenAI, Anthropic,
Gemini, or custom OpenAI-compatible endpoints) adds advisory diff explanations,
and baselines live on a git orphan branch so your `main` never bloats. MIT
licensed.

**Key links**

- Repo: https://github.com/ravidsrk/frontguard
- Site: https://frontguard.dev

**Channel checklist**

- [ ] Dev.to article — see [`docs/launch/devto-article.md`](./launch/devto-article.md)
- [ ] Show HN — see [`docs/launch/show-hn.md`](./launch/show-hn.md)
- [ ] Reddit (r/webdev, r/reactjs, r/node) — see [`docs/launch/reddit-posts.md`](./launch/reddit-posts.md)
- [ ] X/Twitter thread — see [`docs/launch/twitter-thread.md`](./launch/twitter-thread.md)

---

## 1. Dev.to Article

> Title: **Visual regression testing in 2026 — why existing tools fail and what we built**

Full draft: [`docs/launch/devto-article.md`](./launch/devto-article.md).

---

## 2. Show HN

> Title: **Show HN: Frontguard – open-source CLI visual regression testing with git orphan baselines and optional BYOK AI review**

Full draft: [`docs/launch/show-hn.md`](./launch/show-hn.md).

---

## 3. Reddit

Posts tailored (and non-spammy) for r/webdev, r/reactjs, and r/node.

Full draft: [`docs/launch/reddit-posts.md`](./launch/reddit-posts.md).

---

## 4. X/Twitter Thread

An 8-tweet thread: hook → problem → solution → demo → CTA.

Full draft: [`docs/launch/twitter-thread.md`](./launch/twitter-thread.md).

---

## Posting Notes

- **Be honest.** Lead with the false-positive problem; don't oversell. The
  audience is skeptical engineers who've been burned by flaky tools.
- **Value first on Reddit.** Each subreddit post should teach something even if
  nobody clicks the repo. Engage in comments; don't drop-and-run.
- **Stagger timing.** Dev.to + X on day one, Show HN early morning PT, Reddit
  spread across 2–3 days to avoid looking like a coordinated spam wave.
- **Disclose affiliation** ("I built this") everywhere. Always.
