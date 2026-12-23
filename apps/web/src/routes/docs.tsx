import { createFileRoute, Outlet, useParams } from '@tanstack/react-router'
import { DocsNav } from '../components/docs/DocsNav'
import { articles } from '../lib/docs-content'
import { buildSeoHead, canonicalUrl } from '../lib/seo'
import {
  FRONTGUARD_ORGANIZATION,
  FRONTGUARD_ORGANIZATION_REF,
  FRONTGUARD_WEBSITE_REF,
  breadcrumbListJsonLd,
  jsonLdScript,
} from '../lib/schema-org'

const SEO_TITLE = 'Documentation — Frontguard'
const SEO_DESCRIPTION =
  'Set up Frontguard, approve your pages, and catch visual changes on your machine, in Playwright tests and in CI. Every command and setting, with examples.'
const DOCS_PATH = '/docs'
const DOCS_COLLECTION_ID = `${canonicalUrl(DOCS_PATH)}#collection`

const DOCS_COLLECTION_JSON_LD = {
  '@context': 'https://schema.org',
  '@type': 'CollectionPage',
  '@id': DOCS_COLLECTION_ID,
  name: SEO_TITLE,
  description: SEO_DESCRIPTION,
  url: canonicalUrl(DOCS_PATH),
  isPartOf: FRONTGUARD_WEBSITE_REF,
  author: FRONTGUARD_ORGANIZATION_REF,
  publisher: FRONTGUARD_ORGANIZATION_REF,
  hasPart: articles.map((article) => {
    const path = `/docs/${article.id}`
    return {
      '@type': 'TechArticle',
      '@id': `${canonicalUrl(path)}#techarticle`,
      name: article.label,
      headline: article.label,
      description: article.summary,
      articleSection: article.section,
      url: canonicalUrl(path),
      isPartOf: {
        '@type': 'CollectionPage',
        '@id': DOCS_COLLECTION_ID,
      },
    }
  }),
}

const DOCS_BREADCRUMB_JSON_LD = breadcrumbListJsonLd([
  { name: 'Home', path: '/' },
  { name: 'Documentation', path: DOCS_PATH },
])

export const Route = createFileRoute('/docs')({
  head: () =>
    buildSeoHead({
      title: SEO_TITLE,
      description: SEO_DESCRIPTION,
      path: DOCS_PATH,
      scripts: [
        jsonLdScript(DOCS_COLLECTION_JSON_LD),
        jsonLdScript(FRONTGUARD_ORGANIZATION),
        jsonLdScript(DOCS_BREADCRUMB_JSON_LD),
      ],
    }),
  component: DocsLayout,
})

function DocsLayout() {
  const { _splat: slug = '' } = useParams({ strict: false })

  return (
    <div className="fg-shell fg-docs">
      {/* Opens the two lists on screens that have no room for them. */}
      <div className="fg-docs-bar">
        <button type="button" className="fg-btn fg-btn-small" popoverTarget="docs-nav">
          All {articles.length} articles
        </button>
        {articles.some((article) => article.id === slug) && (
          <button type="button" className="fg-btn fg-btn-small" popoverTarget="docs-toc">
            On this page
          </button>
        )}
      </div>
      <DocsNav activeId={slug} />
      <Outlet />
    </div>
  )
}
