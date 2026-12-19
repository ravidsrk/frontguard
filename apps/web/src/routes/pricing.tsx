import { createFileRoute, Link } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { Footer } from '../components/Footer'
import { Nav } from '../components/Nav'
import { copyText } from '../lib/clipboard'
import { s } from '../lib/style'
import { buildSeoHead } from '../lib/seo'

export const Route = createFileRoute('/pricing')({
  head: () => ({
    ...buildSeoHead({
      title: 'Pricing — Frontguard',
      description:
        'The Frontguard CLI is free under MIT. Hosted plans are pre-release and available only for design-partner conversations.',
      path: '/pricing',
    }),
    scripts: [
      {
        type: 'application/ld+json',
        children: JSON.stringify(FAQ_JSONLD).replace(/</g, '\\u003c'),
      },
    ],
  }),
  component: Pricing,
})

const MONO = "'JetBrains Mono', monospace"
const YES = '#4fb477'
const NO = '#a89f94'
const AMBER = '#e8862e'
const INK = '#d8d0c5'

type Tier = {
  name: string
  accent: string
  border: string
  bg: string
  price: string
  per: string
  featured: boolean
  tagline: string
  cta: string
  ctaHref: string
  external: boolean
  featuresLabel: string
  features: string[]
}

const tiers: Tier[] = [
  {
    name: 'OPEN SOURCE',
    accent: '#c8c0b6',
    border: '#2a2622',
    bg: '#131210',
    price: '$0',
    per: '/ forever',
    featured: false,
    tagline: 'The full CLI. Everything you need to catch visual bugs in CI.',
    cta: 'npm install @frontguard/cli',
    ctaHref: '/#install',
    external: false,
    featuresLabel: 'INCLUDES',
    features: [
      'Unlimited screenshots & routes',
      'Multi-browser & multi-viewport',
      'AI analysis (bring your own key)',
      'Experimental fix generation + opt-in verification',
      'Git-native baselines',
      'Generated CI workflow + HTML artifact',
      'All 6 built-in plugins',
    ],
  },
  {
    name: 'HOSTED (PLANNED)',
    accent: '#e8862e',
    border: '#3a2a18',
    bg: '#15110c',
    price: 'Waitlist',
    per: '',
    featured: true,
    tagline: 'Pre-release hosted concepts for teams willing to help validate the workflow.',
    cta: 'Join the waitlist',
    ctaHref: 'mailto:hello@frontguard.dev?subject=Pro%20waitlist',
    external: true,
    featuresLabel: 'PLANNED · NOT GENERALLY AVAILABLE',
    features: [
      'Candidate hosted dashboard & report history',
      'Candidate managed baseline storage',
      'Candidate team notifications',
      'Reference rendering under evaluation',
      'Design-partner feedback channel',
    ],
  },
  {
    name: 'TEAM (PLANNED)',
    accent: '#5b8def',
    border: '#2a2622',
    bg: '#131210',
    price: 'Design partner',
    per: '',
    featured: false,
    tagline: 'A roadmap discussion, not a generally available enterprise service or SLA.',
    cta: 'Contact us',
    ctaHref: 'mailto:hello@frontguard.dev?subject=Enterprise%20Frontguard',
    external: true,
    featuresLabel: 'ROADMAP · NOT GENERALLY AVAILABLE',
    features: [
      'Candidate team roles & invitations',
      'Candidate baseline review workflows',
      'Candidate activity and audit surfaces',
      'No production billing flow today',
      'No production SSO flow today',
      'No support SLA today',
    ],
  },
]

const matrix = [
  { cap: 'CLI: render, diff, report', v1: '✓', c1: YES, v2: '✓', c2: YES, v3: '✓', c3: YES },
  { cap: 'AI analysis (BYOK)', v1: '✓', c1: YES, v2: '✓', c2: YES, v3: '✓', c3: YES },
  { cap: 'AI fix generation & verification', v1: '✓', c1: YES, v2: '✓', c2: YES, v3: '✓', c3: YES },
  { cap: 'Hosted dashboard & history', v1: 'Local only', c1: NO, v2: 'Planned', c2: AMBER, v3: 'Planned', c3: AMBER },
  { cap: 'Managed baseline storage', v1: 'Git', c1: INK, v2: 'Planned', c2: AMBER, v3: 'Planned', c3: AMBER },
  { cap: 'Production monitoring scheduler', v1: 'CLI', c1: INK, v2: '—', c2: NO, v3: 'Planned', c3: AMBER },
  { cap: 'Slack / PagerDuty alerts', v1: 'Webhook', c1: INK, v2: 'Planned', c2: AMBER, v3: 'Planned', c3: AMBER },
  { cap: 'Teams, roles & approvals', v1: 'Local only', c1: NO, v2: 'Single-user', c2: NO, v3: 'Planned', c3: AMBER },
  { cap: 'SSO & audit log', v1: 'Local only', c1: NO, v2: 'Single-user', c2: NO, v3: 'Planned', c3: AMBER },
]

const faqs = [
  {
    q: 'How do I install Frontguard?',
    a: 'Run npm install @frontguard/cli, initialize the config, start your app, and review it before running frontguard update-baselines --confirm-baselines. Push the frontguard-baselines branch before CI comparisons. The Playwright adapter installs with npm install -D @frontguard/cli @frontguard/playwright.',
  },
  {
    q: 'How does Frontguard handle cross-OS rendering differences?',
    a: "Playwright rendering can vary by OS and hardware. The renderer is currently repository-source-only and requires the documented npm pack/tarball preparation before frontguard run --docker; cross-host byte equivalence has not yet been validated and no image is published.",
  },
  {
    q: 'Can I self-host the cloud?',
    a: 'The MIT-licensed cloud source is available for evaluation, but its Docker Compose path is not a verified clean-checkout deployment and no supported self-host quick start or SLA exists yet.',
  },
  {
    q: 'What environment variables does Frontguard read?',
    a: 'For AI: FRONTGUARD_OPENAI_KEY, FRONTGUARD_ANTHROPIC_KEY, or FRONTGUARD_GEMINI_KEY (plus FRONTGUARD_{OPENAI,ANTHROPIC,GEMINI}_BASE_URL for custom endpoints). Both the CLI and Playwright plugin also fall back to unprefixed OPENAI_API_KEY / ANTHROPIC_API_KEY / GEMINI_API_KEY when present. MCP supports zero-cloud local report mode when FRONTGUARD_LOCAL_REPORT is set, or an explicit FRONTGUARD_API_URL and FRONTGUARD_API_KEY; there is no live hosted default.',
  },
  {
    q: 'OpenAI or Anthropic — which should I use?',
    a: 'Choose the provider in frontguard.config.ts and, optionally, the model: OpenAI (default gpt-6-luna), Anthropic (default claude-sonnet-5-5), Google Gemini (default gemini-3.5-flash-lite), and custom OpenAI-compatible baseUrl endpoints (OpenRouter, Ollama, vLLM) are all supported. Run npm run eval:ai to compare a model on your machine before switching. When AI is enabled, Frontguard sends screenshot evidence, basic route metadata, and optional accessibility findings directly to that provider; it does not send a DOM snapshot or console log.',
  },
  {
    q: 'Does Frontguard work with Storybook?',
    a: "Yes. frontguard init detects an existing Storybook (looks for .storybook/main.ts) and scaffolds a Storybook-aware config. The adapter walks the Storybook iframe, runs each story's play() function, and produces one screenshot per story by viewport.",
  },
  {
    q: 'Is there an MCP server for in-IDE agents?',
    a: '@frontguard/mcp registers 6 read tools by default (list_regressions, get_suggested_fix, recent_runs, inspect_diff_cluster_dom, verify_css_patch, list_horizontal_overflow), plus 2 opt-in write tools (accept_baseline and promote_baseline) only when FRONTGUARD_MCP_WRITES=1. Set FRONTGUARD_LOCAL_REPORT=./frontguard-report/report.json for zero-cloud local mode (write tools are refused in local mode), or point FRONTGUARD_API_URL at a self-operated Cloud API deployment.',
  },
  {
    q: "What's the data retention policy for screenshots?",
    a: 'The local CLI keeps baselines in git and reports on disk unless you configure AI or image upload. The pre-release cloud has no production retention commitment: general run images are not automatically pruned, team deletion attempts object cleanup on a best-effort basis, and operators must reconcile failures.',
  },
]

const FAQ_JSONLD = {
  '@context': 'https://schema.org',
  '@type': 'FAQPage',
  mainEntity: faqs.map((f) => ({
    '@type': 'Question',
    name: f.q,
    acceptedAnswer: { '@type': 'Answer', text: f.a },
  })),
}

function TierCta({ tier }: { tier: Tier }) {
  const ghost =
    "border: 1px solid #322d28; color: #f5f1ea; font-family: 'JetBrains Mono', monospace; font-weight: 500; font-size: 13px; padding: 12px; text-align: center; text-decoration: none; display: block;"
  const primary =
    "background: #e8862e; color: #0d0c0b; font-family: 'JetBrains Mono', monospace; font-weight: 700; font-size: 13px; padding: 12px; text-align: center; text-decoration: none; display: block;"
  const cls = tier.featured ? 'fg-btn-primary' : 'fg-btn-ghost'
  const st = s(tier.featured ? primary : ghost)
  if (tier.external) {
    return (
      <a
        href={tier.ctaHref}
        className={cls}
        style={st}
        target="_blank"
        rel="noopener noreferrer"
      >
        {tier.cta}
      </a>
    )
  }
  return (
    <Link to={tier.ctaHref} className={cls} style={st}>
      {tier.cta}
    </Link>
  )
}

function Pricing() {
  const [copyLabel, setCopyLabel] = useState('copy')
  const copyAttemptRef = useRef(0)
  const copyTimerRef = useRef<number | undefined>(undefined)

  useEffect(
    () => () => {
      window.clearTimeout(copyTimerRef.current)
    },
    [],
  )

  const copyInstall = async () => {
    const attempt = ++copyAttemptRef.current
    window.clearTimeout(copyTimerRef.current)
    const copied = await copyText('npm install @frontguard/cli')
    if (attempt !== copyAttemptRef.current) return
    setCopyLabel(copied ? 'copied ✓' : 'copy failed')
    copyTimerRef.current = window.setTimeout(() => {
      if (attempt === copyAttemptRef.current) setCopyLabel('copy')
    }, 1600)
  }

  return (
    <div style={s('background: #0d0c0b; color: #c8c0b6; min-height: 100vh;')}>
      <Nav active="pricing" />

      <main id="main-content">
      <header style={s('max-width: 1200px; margin: 0 auto; padding: 80px 28px 48px; text-align: center;')}>
        <nav
          aria-label="Breadcrumb"
          style={s(
            `display: inline-flex; align-items: center; gap: 8px; font-family: ${MONO}; font-size: 12px; color: #4fb477; margin-bottom: 20px;`,
          )}
        >
          <Link to="/" style={s('color: #a89f94; text-decoration: none;')}>Home</Link>
          <span aria-hidden="true" style={s('color: #a89f94;')}>/</span>
          <span>Pricing · MIT Open Source CLI</span>
        </nav>
        <h1
          style={s(
            'font-size: clamp(36px, 6vw, 54px); line-height: 1.04; letter-spacing: -0.035em; font-weight: 700; color: #f5f1ea; margin: 0 0 18px;',
          )}
        >
          Pricing that respects
          <br />
          open source.
        </h1>
        <p
          style={s(
            'font-size: 18px; line-height: 1.55; color: #c8c0b6; margin: 0 auto; max-width: 560px;',
          )}
        >
          Run the local CLI for free without an account. Hosted plans are not generally
          available; the waitlist is for design-partner conversations, not purchase.
        </p>
      </header>

      <section style={s('max-width: 1200px; margin: 0 auto; padding: 8px 28px 40px;')}>
        <div
          className="fg-responsive-grid"
          style={s(
            'display: grid; grid-template-columns: repeat(3, 1fr); gap: 18px; align-items: stretch;',
          )}
        >
          {tiers.map((t) => (
            <div
              key={t.name}
              data-testid="pricing-tier"
              style={s(
                `border: 1px solid ${t.border}; background: ${t.bg}; padding: 32px 28px; display: flex; flex-direction: column; position: relative;`,
              )}
            >
              {t.featured && (
                <span
                  style={s(
                    `position: absolute; top: -1px; right: 24px; background: #e8862e; color: #0d0c0b; font-family: ${MONO}; font-size: 12px; font-weight: 700; letter-spacing: 0.06em; padding: 4px 10px; white-space: nowrap;`,
                  )}
                >
                  PRE-RELEASE
                </span>
              )}
              <div
                style={s(
                  `font-family: ${MONO}; font-size: 13px; color: ${t.accent}; letter-spacing: 0.04em; margin-bottom: 14px;`,
                )}
              >
                {t.name}
              </div>
              <div style={s('display: flex; align-items: baseline; gap: 6px; margin-bottom: 6px;')}>
                <span
                  data-testid="tier-price"
                  style={s(
                    'font-size: 44px; font-weight: 700; color: #f5f1ea; letter-spacing: -0.03em;',
                  )}
                >
                  {t.price}
                </span>
                <span style={s(`font-family: ${MONO}; font-size: 13px; color: #a89f94;`)}>
                  {t.per}
                </span>
              </div>
              <p
                style={s(
                  'font-size: 14px; line-height: 1.5; color: #b8b0a6; margin: 0 0 22px; min-height: 42px;',
                )}
              >
                {t.tagline}
              </p>
              <TierCta tier={t} />
              <div style={s('height: 1px; background: #211e1b; margin: 24px 0;')} />
              <div
                style={s(
                  `font-family: ${MONO}; font-size: 12px; color: #a89f94; letter-spacing: 0.06em; margin-bottom: 14px;`,
                )}
              >
                {t.featuresLabel}
              </div>
              <ul style={s('list-style: none; padding: 0; margin: 0; display: grid; gap: 11px;')}>
                {t.features.map((f) => (
                  <li
                    key={f}
                    style={s(
                      'display: flex; gap: 11px; font-size: 14px; color: #c8c0b6; line-height: 1.45;',
                    )}
                  >
                    <span style={s(`color: ${t.accent}; font-family: ${MONO}; flex-shrink: 0;`)}>
                      ✓
                    </span>
                    {f}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <p
          style={s(
            `text-align: center; font-family: ${MONO}; font-size: 12.5px; color: #a89f94; margin: 28px 0 0;`,
          )}
        >
          Cloud source is included for evaluation, but the hosted and self-host onboarding paths
          are pre-release and do not carry a production support commitment.
        </p>
      </section>

      <section style={s('max-width: 1100px; margin: 0 auto; padding: 64px 28px;')}>
        <h2
          style={s(
            'font-size: 30px; letter-spacing: -0.03em; font-weight: 700; color: #f5f1ea; margin: 0 0 32px; text-align: center;',
          )}
        >
          Compare plans
        </h2>
        <div style={s('overflow-x: auto;')} data-testid="compare-matrix">
          <table
            style={s(
              'width: 100%; min-width: 600px; border-collapse: collapse; border: 1px solid #2a2622; background: #131210;',
            )}
          >
            <thead>
              <tr style={s('background: #161412; border-bottom: 1px solid #211e1b;')}>
                <th
                  style={s(
                    `padding: 16px 20px; text-align: left; font-family: ${MONO}; font-size: 12px; color: #a89f94; letter-spacing: 0.04em; font-weight: 600;`,
                  )}
                >
                  CAPABILITY
                </th>
                <th
                  style={s(
                    `padding: 16px 14px; text-align: center; font-family: ${MONO}; font-size: 12px; color: #c8c0b6; font-weight: 600;`,
                  )}
                >
                  Open Source
                </th>
                <th
                  style={s(
                    `padding: 16px 14px; text-align: center; font-family: ${MONO}; font-size: 12px; color: #e8862e; font-weight: 700;`,
                  )}
                >
                  Hosted (planned)
                </th>
                <th
                  style={s(
                    `padding: 16px 14px; text-align: center; font-family: ${MONO}; font-size: 12px; color: #c8c0b6; font-weight: 600;`,
                  )}
                >
                  Team (planned)
                </th>
              </tr>
            </thead>
            <tbody>
              {matrix.map((row) => (
                <tr
                  key={row.cap}
                  data-testid="matrix-row"
                  style={s('border-bottom: 1px solid #211e1b;')}
                >
                  <td style={s('padding: 14px 20px; font-size: 14px; color: #d8d0c5;')}>
                    {row.cap}
                  </td>
                  <td
                    style={s(
                      `padding: 14px; text-align: center; font-family: ${MONO}; font-size: 13px; color: ${row.c1};`,
                    )}
                  >
                    {row.v1}
                  </td>
                  <td
                    style={s(
                      `padding: 14px; text-align: center; font-family: ${MONO}; font-size: 13px; color: ${row.c2};`,
                    )}
                  >
                    {row.v2}
                  </td>
                  <td
                    style={s(
                      `padding: 14px; text-align: center; font-family: ${MONO}; font-size: 13px; color: ${row.c3};`,
                    )}
                  >
                    {row.v3}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section style={s('border-top: 1px solid #211e1b; background: #100f0e;')}>
        <div style={s('max-width: 900px; margin: 0 auto; padding: 72px 28px;')}>
          <h2
            style={s(
              'font-size: 30px; letter-spacing: -0.03em; font-weight: 700; color: #f5f1ea; margin: 0 0 32px; text-align: center;',
            )}
          >
            Questions
          </h2>
          <div style={s('display: grid; gap: 12px;')}>
            {faqs.map((item) => (
              <details
                key={item.q}
                className="fg-faq"
                style={s('border: 1px solid #2a2622; background: #131210; padding: 22px 24px;')}
              >
                <summary
                  style={s(
                    'font-size: 16px; color: #f5f1ea; font-weight: 600; margin-bottom: 8px; cursor: pointer;',
                  )}
                >
                  {item.q}
                </summary>
                <p style={s('margin: 8px 0 0; font-size: 14.5px; line-height: 1.6; color: #c8c0b6;')}>
                  {item.a}
                </p>
              </details>
            ))}
          </div>
        </div>
      </section>

      <section style={s('border-top: 1px solid #211e1b;')}>
        <div style={s('max-width: 1200px; margin: 0 auto; padding: 80px 28px; text-align: center;')}>
          <h2
            style={s(
              'font-size: clamp(28px, 4.5vw, 40px); letter-spacing: -0.035em; font-weight: 700; color: #f5f1ea; margin: 0 0 16px;',
            )}
          >
            Start with the free local CLI.
          </h2>
          <p
            style={s(
              'font-size: 17px; color: #c8c0b6; margin: 0 auto 32px; max-width: 460px; line-height: 1.55;',
            )}
          >
            Install the CLI without an account, start your app, explicitly accept reviewed
            baselines, then run the comparison again.
          </p>
          <div
            style={s(
              'display: inline-flex; align-items: center; gap: 8px; border: 1px solid #322d28; background: #161412; padding: 8px 12px; margin-bottom: 22px;',
            )}
          >
            <span style={s(`font-family: ${MONO}; font-size: 14px; color: #e6e0d6; padding: 6px 8px;`)}>
              <span style={s('color: #a89f94;')}>$ </span>npm install @frontguard/cli
            </span>
            <button
              type="button"
              onClick={copyInstall}
              aria-label="Copy command: npm install @frontguard/cli"
              aria-live="polite"
              className="fg-btn-ghost"
              style={s(
                `font-family: ${MONO}; font-size: 12px; color: #c8c0b6; background: #1f1c19; border: 1px solid #322d28; padding: 8px 14px; cursor: pointer;`,
              )}
            >
              {copyLabel}
            </button>
          </div>
          <div style={s('display: flex; gap: 14px; justify-content: center; flex-wrap: wrap;')}>
            <a
              href="/docs"
              className="fg-btn-primary"
              style={s(
                `background: #e8862e; color: #0d0c0b; font-family: ${MONO}; font-weight: 700; font-size: 14px; padding: 14px 26px; text-decoration: none;`,
              )}
            >
              Get started →
            </a>
            <Link
              to="/comparisons"
              className="fg-btn-ghost"
              style={s(
                `border: 1px solid #322d28; color: #f5f1ea; font-family: ${MONO}; font-weight: 500; font-size: 14px; padding: 14px 26px; text-decoration: none;`,
              )}
            >
              See how it compares
            </Link>
          </div>
        </div>
      </section>
      </main>

      <Footer />
    </div>
  )
}
