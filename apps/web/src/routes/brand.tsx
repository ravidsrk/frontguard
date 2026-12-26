import { createFileRoute } from '@tanstack/react-router'
import { Command } from '../components/Code'
import { CopyButton } from '../components/CopyButton'
import { InfoSection } from '../components/InfoPage'
import { FRONTGUARD_ORGANIZATION, breadcrumbListJsonLd, jsonLdScript } from '../lib/schema-org'
import { buildSeoHead } from '../lib/seo'

const SEO_DESCRIPTION =
  'Download the Frontguard logo for light and dark backgrounds, and see its colors, its type and how we write about the project.'
const BRAND_PATH = '/brand'

const BRAND_ORGANIZATION_JSON_LD = {
  ...FRONTGUARD_ORGANIZATION,
  brand: {
    '@type': 'Brand',
    name: 'Frontguard',
    slogan: 'Catch the regression, not the noise',
    logo: FRONTGUARD_ORGANIZATION.logo,
  },
  knowsAbout: ['visual regression testing', 'frontend testing', 'Playwright'],
}

const BRAND_BREADCRUMB_JSON_LD = breadcrumbListJsonLd([
  { name: 'Home', path: '/' },
  { name: 'Brand', path: BRAND_PATH },
])

export const Route = createFileRoute('/brand')({
  head: () =>
    buildSeoHead({
      title: 'Brand — Frontguard',
      description: SEO_DESCRIPTION,
      path: BRAND_PATH,
      scripts: [jsonLdScript(BRAND_ORGANIZATION_JSON_LD), jsonLdScript(BRAND_BREADCRUMB_JSON_LD)],
    }),
  component: Brand,
})

const DOWNLOADS = [
  { file: '/logo/frontguard-logo.svg', label: 'Logo for dark backgrounds' },
  { file: '/logo/frontguard-logo-dark.svg', label: 'Logo for light backgrounds' },
  { file: '/logo/frontguard-mark.svg', label: 'Shield' },
  { file: '/logo/frontguard-mark-dark.svg', label: 'Shield in one color' },
]

const COLORS = [
  {
    use: 'Amber is the logo, and the seam between two versions. It is not a button color.',
    swatches: [{ name: 'Amber', hex: '#e8862e' }],
  },
  {
    use: 'Everything around a screenshot is a neutral grey, so nothing changes how you see its colors.',
    swatches: [
      { name: 'Booth', hex: '#e3e5e6' },
      { name: 'Paper', hex: '#ffffff' },
      { name: 'Film', hex: '#15181b' },
      { name: 'Text', hex: '#3d4349' },
      { name: 'Notes', hex: '#596067' },
      { name: 'Booth, dark', hex: '#26292c' },
    ],
  },
  {
    use: 'These three only ever show a result, and the pencil only ever rings a change.',
    swatches: [
      { name: 'Pass', hex: '#146c43' },
      { name: 'Regression', hex: '#b81d27' },
      { name: 'New', hex: '#1f55c4' },
      { name: 'Pencil', hex: '#d9261c' },
    ],
  },
]

function Brand() {
  return (
    <main id="main-content">
      <header className="fg-shell fg-page-head">
        <h1>Brand</h1>
        <p className="fg-lead">
          The Frontguard logo, colors and type, for your article, talk or integration.
        </p>
      </header>

      <div className="fg-shell">
        <div className="fg-lockups">
          <div className="film">
            <img src="/logo/frontguard-logo.svg" alt="Frontguard logo: an amber shield and white text" width="1019" height="192" />
          </div>
          <div className="fg-lockup-light">
            <img src="/logo/frontguard-logo-dark.svg" alt="Frontguard logo in one dark color" width="1019" height="192" />
          </div>
        </div>
      </div>

      <div className="fg-shell fg-info">
        <InfoSection title="Download">
          <ul className="fg-plain-list fg-downloads">
            {DOWNLOADS.map(({ file, label }) => (
              <li key={file}>
                <a href={file} download className="fg-link fg-link-alone">
                  {label}
                </a>{' '}
                SVG
              </li>
            ))}
            <li>
              <a href="/logo.png" download="frontguard-mark.png" className="fg-link fg-link-alone">
                App icon
              </a>{' '}
              PNG, 512 pixels
            </li>
          </ul>
        </InfoSection>

        <InfoSection title="The logo">
          <p>
            A shield, split down the middle. One half is the page you approved, the other is the page
            as it is now, and the seam between them is where Frontguard looks.
          </p>
          <p>
            Keep half the width of the shield free around it. Please do not change its colors, close
            the seam, tilt it or put it in a box.
          </p>
        </InfoSection>

        <InfoSection title="The name">
          <p>
            Write Frontguard with one capital in a sentence. In the logo and in commands it is{' '}
            <code>frontguard</code>, all lowercase.
          </p>
        </InfoSection>

        <InfoSection title="Colors">
          {COLORS.map(({ use, swatches }) => (
            <div key={use} className="fg-colors">
              <p>{use}</p>
              <ul className="fg-plain-list">
                {swatches.map(({ name, hex }) => (
                  <li key={hex}>
                    <span style={{ background: hex }} />
                    {name}
                    <CopyButton text={hex} label={`Copy ${hex}`}>
                      {hex}
                    </CopyButton>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </InfoSection>

        <InfoSection title="Type">
          <p className="fg-specimen">Catch the regression, not the noise.</p>
          <p>
            <a
              href="https://fonts.google.com/specimen/Archivo"
              target="_blank"
              rel="noopener noreferrer"
            >
              Archivo
            </a>{' '}
            for everything you read. Headings are bold and a little narrow.
          </p>
          <div className="fg-specimen-mono">
            <Command>npx -p @frontguard/cli frontguard run</Command>
          </div>
          <p>
            <a
              href="https://fonts.google.com/specimen/JetBrains+Mono"
              target="_blank"
              rel="noopener noreferrer"
            >
              JetBrains Mono
            </a>{' '}
            for what you type or find in a file: commands, file names, settings. Nothing else.
          </p>
        </InfoSection>

        <InfoSection title="How we write">
          <h3>Do</h3>
          <ul>
            <li>Use the words you would use to a colleague.</li>
            <li>Say what was tested, and what was not.</li>
            <li>Give the number. “3.86% changed” says more than “a significant change”.</li>
          </ul>
          <h3>Do not</h3>
          <ul>
            <li>Promise that nothing slips through, or that nothing is ever flagged by mistake.</li>
            <li>Call it magic, autonomous or intelligent.</li>
            <li>Say that AI decides. It is optional, uses your own key and never changes a result.</li>
          </ul>
        </InfoSection>
      </div>
    </main>
  )
}
