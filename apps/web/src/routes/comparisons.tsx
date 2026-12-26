import { useState } from 'react'
import { createFileRoute, Link } from '@tanstack/react-router'
import { CodeBlock } from '../components/Code'
import { Closing } from '../components/home/Closing'
import { Mark } from '../components/Mark'
import {
  FRONTGUARD_ORGANIZATION_REF,
  FRONTGUARD_WEBSITE_REF,
  breadcrumbListJsonLd,
  jsonLdScript,
} from '../lib/schema-org'
import { buildSeoHead, canonicalUrl } from '../lib/seo'
import { REPO_URL } from '../lib/site'
import { CHECKED_ON, MATRIX_GROUPS, TOOLS, VENDORS } from './comparisons/-data'

const SEO_TITLE = 'Comparisons — Frontguard vs. everyone else'
const SEO_DESCRIPTION =
  'How Frontguard compares to Percy, Chromatic, BackstopJS, Lost Pixel, and Argos — capability by capability, with sources you can check.'
const COMPARISONS_PATH = '/comparisons'
const COMPARISONS_CANONICAL = canonicalUrl(COMPARISONS_PATH)

const COMPARISONS_ARTICLE_JSON_LD = {
  '@context': 'https://schema.org',
  '@type': 'Article',
  '@id': `${COMPARISONS_CANONICAL}#article`,
  name: SEO_TITLE,
  headline: SEO_TITLE,
  description: SEO_DESCRIPTION,
  url: COMPARISONS_CANONICAL,
  mainEntityOfPage: COMPARISONS_CANONICAL,
  articleSection: 'Comparisons',
  isPartOf: FRONTGUARD_WEBSITE_REF,
  author: FRONTGUARD_ORGANIZATION_REF,
  publisher: FRONTGUARD_ORGANIZATION_REF,
  about: 'Visual regression testing tools compared capability by capability.',
  mentions: VENDORS.map((name) => ({
    '@type': 'SoftwareApplication',
    name,
    applicationCategory: 'DeveloperApplication',
  })),
}

const COMPARISONS_BREADCRUMB_JSON_LD = breadcrumbListJsonLd([
  { name: 'Home', path: '/' },
  { name: 'Comparisons', path: COMPARISONS_PATH },
])

export const Route = createFileRoute('/comparisons')({
  head: () =>
    buildSeoHead({
      title: SEO_TITLE,
      description: SEO_DESCRIPTION,
      path: COMPARISONS_PATH,
      ogType: 'article',
      scripts: [
        jsonLdScript(COMPARISONS_ARTICLE_JSON_LD),
        jsonLdScript(COMPARISONS_BREADCRUMB_JSON_LD),
      ],
    }),
  component: Comparisons,
})

const MARKS = {
  '✓': { level: 'full', label: 'Yes' },
  '◐': { level: 'half', label: 'Partly' },
  '✕': { level: 'none', label: 'No' },
} as const

/** Where a word may break, with a hyphen, when large text leaves no room for it on a phone. */
const SOFT_HYPHENS: Record<string, string> = { experimental: 'experi\u00admental', summary: 'sum\u00admary' }

function Cell({ value }: { value: string }) {
  const mark = MARKS[value[0] as keyof typeof MARKS]
  if (!mark) return value
  return (
    <span className="fg-mark" data-level={mark.level}>
      <Mark level={mark.level} />
      {[mark.label, value.slice(1).trim()].filter(Boolean).join(', ').replace(/experimental|summary/g, (word) => SOFT_HYPHENS[word]!)}
    </span>
  )
}

function Matrix() {
  // Six columns do not fit on a phone. There it shows Frontguard next to the one picked here.
  const [picked, setPicked] = useState(1)
  const column = (i: number) => (i === 0 ? 'fg-matrix-us' : i === picked ? 'fg-matrix-picked' : undefined)

  return (
    <div className="fg-matrix-sheet">
      <label className="fg-matrix-pick">
        Compare Frontguard with
        <select value={picked} onChange={(event) => setPicked(Number(event.target.value))}>
          {VENDORS.map(
            (vendor, i) =>
              i > 0 && (
                <option key={vendor} value={i}>
                  {vendor}
                </option>
              ),
          )}
        </select>
      </label>
      <table className="fg-matrix">
        <thead>
          <tr>
            <td />
            {VENDORS.map((vendor, i) => (
              <th key={vendor} scope="col" className={column(i)}>
                {vendor}
              </th>
            ))}
          </tr>
        </thead>
        {MATRIX_GROUPS.map((group) => (
          <tbody key={group.name}>
            <tr className="fg-matrix-group">
              <th scope="rowgroup">{group.name}</th>
              {VENDORS.map((vendor, i) => (
                <td key={vendor} className={column(i)} />
              ))}
            </tr>
            {group.rows.map((row) => (
              <tr key={row.capability}>
                <th scope="row">{row.capability}</th>
                {row.cells.map((value, i) => (
                  <td key={VENDORS[i]} className={column(i)}>
                    <Cell value={value} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        ))}
      </table>
      <div className="fg-matrix-notes">
        <p>
          Checked in {CHECKED_ON}, mostly on each tool’s own pages. Prices change, so look again before
          you decide. Our sources are in{' '}
          <a
            href={`${REPO_URL}/blob/main/docs/research.md`}
            target="_blank"
            rel="noopener noreferrer"
            className="fg-link"
          >
            docs/research.md
          </a>
          .
        </p>
      </div>
    </div>
  )
}

const CONFIG = `export default {
  version: 1,
  baseUrl: 'http://localhost:3000',
  routes: ['/', '/pricing', '/checkout'],
}`

function Comparisons() {
  return (
    <main id="main-content">
      <header className="fg-shell fg-page-head">
        <h1>Frontguard vs. everyone else</h1>
        <p className="fg-lead">
          Frontguard runs on your own machines and keeps everything in your repository. If your team
          wants to review changes together in a web app, one of the others does that better today.
        </p>
      </header>

      <div className="fg-shell">
        <Matrix />
      </div>

      <section className="fg-section fg-section-sheet">
        <div className="fg-shell">
          <h2>Which one to choose</h2>
          <div className="fg-choices">
            {TOOLS.map((tool) => (
              <article key={tool.name}>
                <div>
                  <h3>{tool.name}</h3>
                  <p>{tool.about}</p>
                  <Link to="/docs/$" params={{ _splat: tool.link.doc }} className="fg-link fg-link-alone">
                    {tool.link.label}
                  </Link>
                </div>
                <div>
                  <h4>{tool.name === 'Lost Pixel' ? 'Before you choose it' : `Choose ${tool.name} if`}</h4>
                  <p>{tool.chooseThem}</p>
                </div>
                <div>
                  <h4>Choose Frontguard if</h4>
                  <p>{tool.chooseUs}</p>
                </div>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="fg-section">
        <div className="fg-shell fg-place">
          <div className="fg-place-text">
            <h2>Switching is a config file, not a rewrite.</h2>
            <p>
              Frontguard opens your app by its address, so there are no tests to port. List your
              pages, look at the screenshots, then accept them with one command.
            </p>
            <p>Keep the tool you have running until you trust the results.</p>
          </div>
          <CodeBlock title="frontguard.config.ts" code={CONFIG} />
        </div>
      </section>

      <Closing title="See it on your own pages.">
        Set it up next to the tool you have, approve one page, and see what each of them tells you.
      </Closing>
    </main>
  )
}
