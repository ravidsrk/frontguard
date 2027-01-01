import { createFileRoute } from '@tanstack/react-router'
import { Unsplit } from '../components/Code'
import { InfoPage, InfoSection } from '../components/InfoPage'
import { buildSeoHead } from '../lib/seo'

export const Route = createFileRoute('/privacy')({
  head: () =>
    buildSeoHead({
      title: 'Privacy — Frontguard',
      description: 'What the Frontguard CLI and this website do with your data: screenshots stay on your machine unless you add a model, and we receive no usage events.',
      path: '/privacy',
    }),
  component: PrivacyPage,
})

function PrivacyPage() {
  return (
    <InfoPage
      title="Your project stays local by default."
      summary="Frontguard's open-source CLI performs screenshot capture and pixel comparison on the machine where you run it."
    >
      <InfoSection title="Optional AI providers">
        <p>
          Model-assisted analysis is opt-in. When configured, screenshot evidence, route metadata, and optional
          accessibility findings are sent directly from your machine or CI runner to the provider account you select:
          OpenAI, Anthropic, Google Gemini, or a custom OpenAI-compatible <code>baseUrl</code> endpoint (such as
          OpenRouter, Ollama, or vLLM).
        </p>
        <p>
          Enable <code>redactSensitive: true</code> in <code>frontguard.config.ts</code> (or pass{' '}
          <code><Unsplit text="--redact-sensitive" /></code> on the CLI) to mask password, credit-card (<code>autocomplete=&quot;cc-*&quot;</code>),
          one-time-code, and <code><Unsplit text="[data-frontguard-redact]" /></code> / <code><Unsplit text="[data-sensitive]" /></code> elements with everything in them,
          and to write over their values, texts, labels and link addresses. That happens on your machine, before
          anything is saved or sent to an AI provider.
        </p>
      </InfoSection>
      <InfoSection title="Telemetry">
        <p>
          CLI usage telemetry is disabled by default (<code>telemetry: false</code>). We run no collector and receive no
          events. If you explicitly opt in (via <code>FRONTGUARD_TELEMETRY=1</code> or <code>telemetry: true</code> in{' '}
          <code>frontguard.config.ts</code>) and name a collector of your own in{' '}
          <code>FRONTGUARD_TELEMETRY_ENDPOINT</code>, Frontguard sends it at most one bounded, anonymous event for a command, containing only sanitized operational
          fields: <code>command</code>, <code>version</code>, <code>routes</code>, <code>regressions</code>,{' '}
          <code>aiProvider</code>, <code>antiFlake</code>, <code>ci</code>, <code>durationMs</code>,{' '}
          <code>errorType</code>, and <code>ts</code>. It never includes screenshots, source code, URLs, file paths,
          repository names, config contents, or provider API keys.
        </p>
        <p>
          You can disable or override telemetry at any time via <code><Unsplit text="--no-telemetry" /></code>,{' '}
          <code>FRONTGUARD_TELEMETRY=0</code>, <code>DO_NOT_TRACK=1</code>, or <code>telemetry: false</code> in{' '}
          <code>frontguard.config.ts</code>.
        </p>
      </InfoSection>
      <InfoSection title="Website infrastructure and third-party resources">
        <p>
          This website (<code>frontguard.dev</code>) is hosted on Cloudflare Workers, which processes standard HTTP
          request logs (such as IP address, requested path, and user agent) to serve and protect the site.
        </p>
        <p>
          Fonts, images and scripts all come from this website itself. It does not load third-party analytics
          trackers or advertising scripts, and no fonts from Google or anyone else. If you pick a theme in the footer, your browser remembers it on
          your device and does not send it to us.
        </p>
      </InfoSection>
      <InfoSection title="Data retention and erasure">
        <p>
          For the local CLI, accepted baselines stay in your repository&apos;s <code><Unsplit text="frontguard-baselines" /></code> git
          orphan branch, reports stay in <code><Unsplit text="frontguard-report/" /></code>, and monitoring history stays in{' '}
          <code>.frontguard/</code>. You can delete local artifacts directly from disk and remove the baseline branch
          with <code><Unsplit text="git branch -D frontguard-baselines" /></code> (and{' '}
          <code><Unsplit text="git push origin --delete frontguard-baselines" /></code> if pushed).
        </p>
        <p>
          There is no generally available hosted Frontguard cloud endpoint today. In self-operated deployments of the
          pre-release <code><Unsplit text="packages/cloud-api" /></code> service, authenticated accounts can erase their account record
          along with owned baselines, runs, and reports via <code>DELETE /v1/account</code> (and remove individual runs
          via <code>DELETE /v1/runs/:id</code> or teams via <code>DELETE /v1/teams/:id</code>). General run images do
          not yet enforce automated time-based retention windows. A deleted team or project is out of reach at once, and its images and records go within a few hours. Images are deleted before their records;
          see <a href="https://github.com/ravidsrk/frontguard/blob/main/docs/retention.md">docs/retention.md</a> for
          implemented retention details.
        </p>
      </InfoSection>
      <InfoSection title="Contact">
        <p>
          For privacy or data-handling questions, email{' '}
          <a href="mailto:hello@frontguard.dev?subject=Privacy%20inquiry">hello@frontguard.dev</a> or open an issue in
          the <a href="https://github.com/ravidsrk/frontguard/issues">public issue tracker</a>. Report security
          vulnerabilities privately to <a href="mailto:security@frontguard.dev">security@frontguard.dev</a>.
        </p>
      </InfoSection>
    </InfoPage>
  )
}
