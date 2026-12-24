import { createFileRoute } from '@tanstack/react-router'
import {
  FRONTGUARD_ORGANIZATION_REF,
  FRONTGUARD_WEBSITE_REF,
  breadcrumbListJsonLd,
  jsonLdScript,
} from '../lib/schema-org'
import { Unsplit } from '../components/Code'
import { buildSeoHead, canonicalUrl } from '../lib/seo'
import { REPO_URL } from '../lib/site'
import { RELEASES, releaseStatus } from './changelog/-releases'

const SEO_TITLE = 'Changelog — Frontguard'
const SEO_DESCRIPTION =
  'What’s new in Frontguard: what each version added, changed and fixed, and what to check before you upgrade.'
const CHANGELOG_PATH = '/changelog'
const CHANGELOG_CANONICAL = canonicalUrl(CHANGELOG_PATH)
const DATED_RELEASES = RELEASES.filter((release) => release.date)
const LATEST_DATED_RELEASE = DATED_RELEASES[0]
const FIRST_DATED_RELEASE = DATED_RELEASES[DATED_RELEASES.length - 1]

const CHANGELOG_ARTICLE_JSON_LD = {
  '@context': 'https://schema.org',
  '@type': 'Article',
  '@id': `${CHANGELOG_CANONICAL}#article`,
  name: SEO_TITLE,
  headline: SEO_TITLE,
  description: SEO_DESCRIPTION,
  url: CHANGELOG_CANONICAL,
  mainEntityOfPage: CHANGELOG_CANONICAL,
  articleSection: 'Changelog',
  datePublished: FIRST_DATED_RELEASE?.date,
  dateModified: LATEST_DATED_RELEASE?.date,
  isPartOf: FRONTGUARD_WEBSITE_REF,
  author: FRONTGUARD_ORGANIZATION_REF,
  publisher: FRONTGUARD_ORGANIZATION_REF,
  hasPart: DATED_RELEASES.map((release) => ({
    '@type': 'CreativeWork',
    name: `Frontguard ${release.version}: ${release.title}`,
    description: release.summary,
    datePublished: release.date,
  })),
}

const CHANGELOG_BREADCRUMB_JSON_LD = breadcrumbListJsonLd([
  { name: 'Home', path: '/' },
  { name: 'Changelog', path: CHANGELOG_PATH },
])

export const Route = createFileRoute('/changelog')({
  head: () =>
    buildSeoHead({
      title: SEO_TITLE,
      description: SEO_DESCRIPTION,
      path: CHANGELOG_PATH,
      ogType: 'article',
      scripts: [
        jsonLdScript(CHANGELOG_ARTICLE_JSON_LD),
        jsonLdScript(CHANGELOG_BREADCRUMB_JSON_LD),
      ],
    }),
  component: Changelog,
})

/** Text between backticks is code. */
function withCode(text: string) {
  return text.split('`').map((part, i) => (i % 2 ? <code key={i}><Unsplit text={part} /></code> : part))
}

function longDate(date: string) {
  return new Date(date).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  })
}

function Changelog() {
  return (
    <main id="main-content">
      <header className="fg-shell fg-page-head">
        <h1>What’s new in Frontguard</h1>
        <p className="fg-lead">
          What each version means for you. The full list, with every fix, is in{' '}
          <a
            href={`${REPO_URL}/blob/main/CHANGELOG.md`}
            target="_blank"
            rel="noopener noreferrer"
            className="fg-link"
          >
            CHANGELOG.md
          </a>
          .
        </p>
      </header>

      <div className="fg-shell fg-releases">
        {RELEASES.map((release) => {
          const id = `v${release.version}`
          const status = releaseStatus(release)
          return (
            <article key={release.version} aria-labelledby={id}>
              <div className="fg-release-version">
                <h2 id={id}>
                  <a href={`#${id}`}>{release.version}</a>
                </h2>
                {release.date && <time dateTime={release.date}>{longDate(release.date)}</time>}
                {status && <p>{status}</p>}
              </div>
              <div className="fg-release-notes">
                <p className="fg-release-title">{release.title}</p>
                <p className="fg-lead">{release.summary}</p>
                {release.groups.map((group) => (
                  <section key={group.name}>
                    <h3>{group.name}</h3>
                    <ul>
                      {group.items.map(([change, detail]) => (
                        <li key={change}>
                          <strong>{withCode(change)}</strong> {withCode(detail)}
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
              </div>
            </article>
          )
        })}
      </div>
    </main>
  )
}
