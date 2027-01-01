import { createFileRoute } from '@tanstack/react-router'
import { InfoPage, InfoSection } from '../components/InfoPage'
import { buildSeoHead } from '../lib/seo'

export const Route = createFileRoute('/terms')({
  head: () =>
    buildSeoHead({
      title: 'Terms — Frontguard',
      description: 'The terms for using Frontguard and this website. The software is open source under the MIT license and comes without a warranty.',
      path: '/terms',
    }),
  component: TermsPage,
})

function TermsPage() {
  return (
    <InfoPage
      title="Open-source software, provided as-is."
      summary="The Frontguard CLI is distributed under the MIT License. These terms describe the current public project, not a generally available hosted product."
    >
      <InfoSection title="Software license">
        <p>Use, modification, and distribution of the open-source packages are governed by their MIT License. The software is provided without warranty, subject to the license text.</p>
      </InfoSection>
      <InfoSection title="Pre-release surfaces">
        <p>Cloud, GitHub Action, and Docker onboarding described as pre-release may be incomplete or unavailable. Do not rely on those surfaces as production services until their documented acceptance checks pass.</p>
      </InfoSection>
      <InfoSection title="Third-party services">
        <p>If you configure a model provider, source-control integration, or hosting platform, your use of that service remains subject to its own terms.</p>
      </InfoSection>
      <InfoSection title="Support">
        <p>Questions and defect reports can be filed in the <a href="https://github.com/ravidsrk/frontguard/issues">public issue tracker</a>.</p>
      </InfoSection>
    </InfoPage>
  )
}
