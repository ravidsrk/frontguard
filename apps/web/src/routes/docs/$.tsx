import { useState, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'
import { createFileRoute, Link, notFound, useRouter, type NotFoundRouteProps } from '@tanstack/react-router'
import { CopyButton } from '../../components/CopyButton'
import { OnThisPage } from '../../components/docs/OnThisPage'
import { copyableCode } from '../../lib/code'
import { articles, type Article } from '../../lib/docs-content'
import { buildSeoHead, canonicalUrl } from '../../lib/seo'
import {
  FRONTGUARD_ORGANIZATION,
  FRONTGUARD_ORGANIZATION_REF,
  FRONTGUARD_WEBSITE_REF,
  breadcrumbListJsonLd,
  jsonLdScript,
} from '../../lib/schema-org'
import { FIRST_DOC_SLUG, REPO_URL } from '../../lib/site'

/**
 * The loader and the head are in the script of every page of the site, so they ask for the articles when a
 * docs page needs them. The components have a script of their own and can import them.
 */
const loadArticles = async () => (await import('../../lib/docs-content')).articles

const docArticlePath = (slug: string) => `/docs/${slug}`
const DOCS_PATH = docArticlePath(FIRST_DOC_SLUG)
const DOCS_COLLECTION_ID = `${canonicalUrl(DOCS_PATH)}#collection`

/** The list of all articles, for the first docs page. */
const docsCollectionJsonLd = (articles: Article[]) => ({
  '@context': 'https://schema.org',
  '@type': 'CollectionPage',
  '@id': DOCS_COLLECTION_ID,
  name: 'Frontguard documentation',
  url: canonicalUrl(DOCS_PATH),
  isPartOf: FRONTGUARD_WEBSITE_REF,
  author: FRONTGUARD_ORGANIZATION_REF,
  publisher: FRONTGUARD_ORGANIZATION_REF,
  hasPart: articles.map((article) => ({
    '@type': 'TechArticle',
    '@id': `${canonicalUrl(docArticlePath(article.id))}#techarticle`,
    name: article.label,
    headline: article.label,
    description: article.summary,
    articleSection: article.section,
    url: canonicalUrl(docArticlePath(article.id)),
    isPartOf: { '@type': 'CollectionPage', '@id': DOCS_COLLECTION_ID },
  })),
})

function docArticleJsonLd(article: Article) {
  const canonical = canonicalUrl(docArticlePath(article.id))
  return {
    '@context': 'https://schema.org',
    '@type': 'TechArticle',
    '@id': `${canonical}#techarticle`,
    name: article.label,
    headline: article.label,
    description: article.summary,
    articleSection: article.section,
    keywords: article.toc.join(', '),
    url: canonical,
    mainEntityOfPage: canonical,
    isPartOf: FRONTGUARD_WEBSITE_REF,
    author: FRONTGUARD_ORGANIZATION_REF,
    publisher: FRONTGUARD_ORGANIZATION_REF,
  }
}

function docArticleBreadcrumbJsonLd(article: Article) {
  return breadcrumbListJsonLd([
    { name: 'Home', path: '/' },
    { name: 'Documentation', path: DOCS_PATH },
    ...(article.id === FIRST_DOC_SLUG ? [] : [{ name: article.label, path: docArticlePath(article.id) }]),
  ])
}

export const Route = createFileRoute('/docs/$')({
  loader: async ({ params }) => {
    const slug = params._splat ?? ''
    const idx = (await loadArticles()).findIndex((a) => a.id === slug)
    if (idx === -1) {
      throw notFound({ data: { slug } })
    }
    return { idx }
  },
  head: async ({ params }) => {
    const slug = params._splat
    const articles = await loadArticles()
    const article = articles.find((a) => a.id === slug)
    if (!article) {
      return buildSeoHead({
        title: 'Page not found — Frontguard Docs',
        description: 'No docs article matches this path.',
        path: docArticlePath(slug ?? ''),
        robots: 'noindex',
      })
    }
    return buildSeoHead({
      title:
        article.id === FIRST_DOC_SLUG
          ? 'Frontguard docs: visual regression testing'
          : `${article.label} — Frontguard Docs`,
      description: article.summary,
      path: docArticlePath(article.id),
      ogType: 'article',
      scripts: [
        jsonLdScript(docArticleJsonLd(article)),
        jsonLdScript(docArticleBreadcrumbJsonLd(article)),
        ...(article.id === FIRST_DOC_SLUG
          ? [jsonLdScript(docsCollectionJsonLd(articles)), jsonLdScript(FRONTGUARD_ORGANIZATION)]
          : []),
      ],
    })
  },
  notFoundComponent: DocNotFound,
  component: DocArticle,
})

/** Articles that share a word with an address that does not exist. */
function similarArticles(slug: string): Article[] {
  const words = slug.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 2)
  return articles.filter(({ id, label }) => {
    const name = `${id} ${label}`.toLowerCase()
    return words.some((word) => name.includes(word))
  })
}

function DocNotFound({ data }: NotFoundRouteProps) {
  const slug =
    typeof data === 'object' && data !== null && 'slug' in data && typeof data.slug === 'string'
      ? data.slug
      : ''
  const similar = similarArticles(slug).slice(0, 5)

  return (
    <main id="main-content" className="fg-doc">
      <h1>Page not found</h1>
      <p className="fg-lead">No docs article matches “{slug}”.</p>
      {similar.length > 0 && (
        <>
          <h2>Did you mean one of these?</h2>
          <ul>
            {similar.map((article) => (
              <li key={article.id}>
                <Link to="/docs/$" params={{ _splat: article.id }}>
                  {article.label}
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
      <Link to="/docs/$" params={{ _splat: FIRST_DOC_SLUG }} className="fg-btn">
        Go to the overview
      </Link>
    </main>
  )
}

/** Links in the article's HTML are plain. This follows them without loading the page again. */
function useArticleLinks() {
  const router = useRouter()
  return (event: MouseEvent) => {
    const href = (event.target as Element).closest('a')?.getAttribute('href') ?? ''
    const opensElsewhere = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
    if (opensElsewhere || !/^\/(docs|comparisons)\b/.test(href)) return
    event.preventDefault()
    void router.navigate({ href })
  }
}

/** The text of an article as you see it, without the labels of its copy buttons. */
function readArticle(article: HTMLElement | null): string {
  if (!article) return ''
  const buttons = article.querySelectorAll('button')
  for (const button of buttons) button.hidden = true
  // The text has a line break around everything that is a block or out of the line. Code has its own.
  article.classList.add('is-read')
  const text = article.innerText ?? article.textContent
  article.classList.remove('is-read')
  for (const button of buttons) button.hidden = false
  return text
}

function DocArticle() {
  const { idx } = Route.useLoaderData()
  const article = articles[idx]
  return (
    <ArticlePage key={article.id} article={article} previous={articles[idx - 1]} next={articles[idx + 1]} />
  )
}

function ArticlePage({ article, previous, next }: { article: Article; previous?: Article; next?: Article }) {
  const [body, setBody] = useState<HTMLElement | null>(null)
  const snippets = body ? [...body.querySelectorAll('.fg-code:not(.fg-term)')] : []
  const followLink = useArticleLinks()

  return (
    <>
      <main id="main-content" className="fg-doc">
        <div className="fg-doc-top">
          <span>{article.section}</span>
          <CopyButton text={() => readArticle(body)} label="Copy article content">
            Copy article
          </CopyButton>
        </div>
        <article ref={setBody} onClick={followLink} dangerouslySetInnerHTML={{ __html: article.html }} />
        {snippets.map((snippet, i) =>
          createPortal(
            <CopyButton
              text={() => copyableCode(snippet.querySelector('pre')?.textContent ?? '')}
              label="Copy code snippet"
            />,
            snippet.querySelector('.fg-code-head')!,
            String(i),
          ),
        )}
        <a className="fg-doc-edit" href={`${REPO_URL}/edit/main/apps/web/src/lib/docs-content.ts`}>
          Edit this page on GitHub
        </a>
        <nav className="fg-doc-pager" aria-label="Previous and next article">
          {previous && (
            <Link to="/docs/$" params={{ _splat: previous.id }}>
              <span>Previous</span> {previous.label}
            </Link>
          )}
          {next && (
            <Link to="/docs/$" params={{ _splat: next.id }} className="fg-doc-next">
              <span>Next</span> {next.label}
            </Link>
          )}
        </nav>
      </main>
      <OnThisPage headings={article.toc} />
    </>
  )
}
