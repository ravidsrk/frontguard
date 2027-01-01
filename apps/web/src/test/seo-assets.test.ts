import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { articles, DOC_SLUGS } from '../lib/docs-content'
import { MARKETING_PATHS, OG_IMAGE, SITE } from '../lib/seo'
import { Route as BrandRoute } from '../routes/brand'
import { Route as ChangelogRoute } from '../routes/changelog'
import { Route as ComparisonsRoute } from '../routes/comparisons'
import { Route as DocsRoute } from '../routes/docs'
import { Route as DocArticleRoute } from '../routes/docs/$'
import { Route as HomeRoute } from '../routes/index'
import { Route as PricingRoute } from '../routes/pricing'
import { Route as RootRoute, SECURITY_HEADERS } from '../routes/__root'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PUBLIC = path.resolve(__dirname, '../../public')
const AGENT_SURFACES = [
  {
    href: 'https://frontguard.dev/agents.md',
    publicPath: '/agents.md',
    file: 'agents.md',
  },
  {
    href: 'https://frontguard.dev/openapi.json',
    publicPath: '/openapi.json',
    file: 'openapi.json',
  },
  {
    href: 'https://frontguard.dev/.well-known/mcp.json',
    publicPath: '/.well-known/mcp.json',
    file: '.well-known/mcp.json',
  },
] as const

type RouteHead = {
  meta?: unknown[]
  links?: unknown[]
  scripts?: Array<{ type?: string; children?: unknown } | undefined>
}

type JsonLdNode = Record<string, unknown>

function readPublic(name: string) {
  return fs.readFileSync(path.join(PUBLIC, name), 'utf8')
}

function expectSeoHead(head: RouteHead | undefined, canonicalPath: string) {
  const meta = (head?.meta ?? []) as Array<Record<string, string>>
  const links = (head?.links ?? []) as Array<Record<string, string>>

  const canonical =
    canonicalPath === '/'
      ? SITE
      : `${SITE}${canonicalPath}`

  expect(links).toEqual(expect.arrayContaining([{ rel: 'canonical', href: canonical }]))
  expect(meta).toEqual(
    expect.arrayContaining([
      { property: 'og:url', content: canonical },
      { property: 'og:image', content: OG_IMAGE },
      { property: 'og:image:width', content: '1200' },
      { property: 'og:image:height', content: '630' },
      { property: 'og:type', content: expect.any(String) },
      { name: 'twitter:card', content: 'summary_large_image' },
      { name: 'twitter:site', content: '@ravidsrk' },
      { name: 'twitter:creator', content: '@ravidsrk' },
      { name: 'twitter:image', content: OG_IMAGE },
    ]),
  )
  expect(meta.some((m) => m.property === 'og:title' && m.content)).toBe(true)
  expect(meta.some((m) => m.name === 'twitter:title' && m.content)).toBe(true)
}

function parseJsonLd(value: unknown): JsonLdNode[] {
  const json = typeof value === 'string' ? value : JSON.stringify(value)
  const parsed = JSON.parse(json) as unknown
  return Array.isArray(parsed) ? parsed as JsonLdNode[] : [parsed as JsonLdNode]
}

function extractJsonLd(head: RouteHead | undefined): JsonLdNode[] {
  const meta = (head?.meta ?? []) as Array<Record<string, unknown>>
  const fromMeta = meta.flatMap((m) =>
    'script:ld+json' in m ? parseJsonLd(m['script:ld+json']) : [],
  )
  const fromScripts = (head?.scripts ?? [])
    .flatMap((script) =>
      script?.type === 'application/ld+json' && script.children
        ? parseJsonLd(script.children)
        : [],
    )

  return [...fromMeta, ...fromScripts]
}

function jsonLdTypes(node: JsonLdNode): string[] {
  const type = node['@type']
  return Array.isArray(type) ? type.map(String) : [String(type)]
}

function findJsonLdByType(nodes: JsonLdNode[], type: string): JsonLdNode {
  const node = nodes.find((item) => jsonLdTypes(item).includes(type))
  expect(node, `missing ${type} JSON-LD`).toBeTruthy()
  return node as JsonLdNode
}

function expectJsonLdTypes(head: RouteHead | undefined, types: readonly string[]): JsonLdNode[] {
  const nodes = extractJsonLd(head)
  expect(nodes.length).toBeGreaterThanOrEqual(types.length)
  for (const node of nodes) {
    expect(node['@context']).toBe('https://schema.org')
    expect(node['@type']).toBeTruthy()
  }
  for (const type of types) {
    findJsonLdByType(nodes, type)
  }
  return nodes
}

describe('public SEO assets', () => {
  it('serves og-image.png in the size the pages say it has', () => {
    const image = fs.readFileSync(path.join(PUBLIC, 'og-image.png'))
    expect(image.length).toBeGreaterThan(10_000)
    expect(image.length).toBeLessThan(300_000)
    // A PNG starts with its width and height, in bytes 16 to 23.
    expect([image.readUInt32BE(16), image.readUInt32BE(20)]).toEqual([1200, 630])
  })

  it('describes each article in llms-full.txt the way the docs do', () => {
    const llms = readPublic('llms-full.txt')
    for (const { id, label, summary } of articles) {
      expect(llms).toContain(`- [${label}](https://frontguard.dev/docs/${id}): ${summary}`)
    }
  })

  it('serves llms.txt', () => {
    const llms = readPublic('llms.txt')
    expect(llms).toContain('https://frontguard.dev/docs')
    expect(llms).not.toContain('uses: ravidsrk/frontguard@v0')
    expect(llms).toContain('external consumer smoke')
    expect(llms).not.toContain('ravidsrk/frontguard@v1')
    const llmsFull = readPublic('llms-full.txt')
    expect(llmsFull).not.toContain('uses: ravidsrk/frontguard@v0')
    expect(llmsFull).toContain('external consumer smoke')
    expect(llmsFull).not.toMatch(/ravidsrk\/frontguard@(v1|main)/)

    for (const surface of AGENT_SURFACES) {
      expect(llms, `llms.txt missing ${surface.publicPath}`).toContain(surface.publicPath)
      expect(llms, `llms.txt missing ${surface.href}`).toContain(surface.href)
      expect(llmsFull, `llms-full.txt missing ${surface.href}`).toContain(surface.href)
      expect(fs.existsSync(path.join(PUBLIC, surface.file)), `${surface.file} should exist`).toBe(true)
    }
    expect(llms).toContain('@frontguard/mcp')
    expect(llms).toContain('no live default hosted endpoint')
    expect(llms).not.toContain('FRONTGUARD_API_URL=https://api.frontguard.dev')

    const mcp = JSON.parse(readPublic('.well-known/mcp.json')) as {
      api: { baseUrl: string }
      tools: Array<{ name: string; description: string }>
    }
    expect(mcp.api.baseUrl).toBe('https://your-frontguard-api.example.com')
    expect(mcp.tools.find((tool) => tool.name === 'accept_baseline')?.description).toContain(
      'Refused in local-report mode',
    )

    const openapi = JSON.parse(readPublic('openapi.json')) as {
      info: { description: string }
      servers: Array<{ url: string }>
    }
    expect(openapi.info.description).toContain('No default hosted endpoint is live')
    expect(openapi.servers).toEqual([
      expect.objectContaining({ url: 'https://your-frontguard-api.example.com' }),
    ])
  })

  it('robots.txt references the sitemap', () => {
    const robots = readPublic('robots.txt')
    expect(robots).toContain('Sitemap: https://frontguard.dev/sitemap.xml')
  })

  it('sitemap.xml lists all marketing routes and doc slugs', () => {
    const sitemap = readPublic('sitemap.xml')
    const locCount = (sitemap.match(/<loc>/g) ?? []).length
    expect(locCount).toBe(MARKETING_PATHS.length + DOC_SLUGS.length)
    // It redirects to /docs/index.
    expect(sitemap).not.toContain(`<loc>${SITE}/docs</loc>`)
    for (const route of MARKETING_PATHS) {
      const loc = route === '/' ? `${SITE}/` : `${SITE}${route}`
      expect(sitemap, `missing ${loc}`).toContain(`<loc>${loc}</loc>`)
    }
    for (const slug of DOC_SLUGS) {
      expect(sitemap, `missing /docs/${slug}`).toContain(`<loc>${SITE}/docs/${slug}</loc>`)
    }
    expect(sitemap).not.toContain('docs.frontguard.dev')
    expect(sitemap).not.toContain('/docs/introduction')
    expect(sitemap).not.toContain('/docs/self-hosting')
  })
})

describe('root route — global head and security headers', () => {
  it('includes sized favicons, apple-touch-icon, global meta tags, and HTTP security headers', async () => {
    const head = await RootRoute.options.head?.({} as never)
    const meta = (head?.meta ?? []) as Array<Record<string, string>>
    const links = (head?.links ?? []) as Array<Record<string, string>>

    expect(links).toEqual(
      expect.arrayContaining([
        { rel: 'icon', href: '/logo-16.png', type: 'image/png', sizes: '16x16' },
        { rel: 'icon', href: '/logo-32.png', type: 'image/png', sizes: '32x32' },
        { rel: 'apple-touch-icon', href: '/logo-180.png' },
      ]),
    )
    expect(meta).toEqual(
      expect.arrayContaining([
        { name: 'author', content: 'Ravindra Kumar' },
        {
          name: 'keywords',
          content:
            'visual regression testing, AI visual testing, Playwright, Storybook visual testing, frontend testing, CSS regression, screenshot testing, open source visual testing, MCP server',
        },
        { name: 'referrer', content: 'strict-origin-when-cross-origin' },
      ]),
    )
    expect(meta.some((m) => m.httpEquiv === 'X-Content-Type-Options')).toBe(false)
    expect(SECURITY_HEADERS).toEqual(
      expect.objectContaining({
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
        'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
        'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
      }),
    )
    expect(SECURITY_HEADERS['Content-Security-Policy']).not.toMatch(/script-src[^;]*unsafe-inline/)
    expect(SECURITY_HEADERS['Content-Security-Policy']).not.toContain('unsafe-eval')
    expect(SECURITY_HEADERS['Content-Security-Policy']).toContain("object-src 'none'")
    expect(SECURITY_HEADERS['Content-Security-Policy']).toContain("frame-ancestors 'none'")
    expect(SECURITY_HEADERS['Content-Security-Policy']).toContain("base-uri 'self'")
    expect(SECURITY_HEADERS['Content-Security-Policy']).toContain('upgrade-insecure-requests')

    const publicHeaders = readPublic('_headers')
    expect(publicHeaders).toContain('X-Content-Type-Options: nosniff')
    expect(publicHeaders).toContain('X-Frame-Options: DENY')
    expect(publicHeaders).toContain('Strict-Transport-Security: max-age=31536000; includeSubDomains; preload')
    expect(publicHeaders).toContain("Content-Security-Policy: default-src 'self'")
    expect(publicHeaders).not.toMatch(/script-src[^;]*unsafe-inline/)
    expect(publicHeaders).not.toContain('unsafe-eval')
    expect(publicHeaders).toContain("object-src 'none'")
    expect(publicHeaders).toContain('upgrade-insecure-requests')
  })
})

describe('route SEO head', () => {
  it('home exposes canonical, OG, Twitter, and SoftwareApplication JSON-LD', async () => {
    const head = await HomeRoute.options.head?.({} as never)
    expectSeoHead(head, '/')
    const jsonLd = findJsonLdByType(expectJsonLdTypes(head, ['SoftwareApplication']), 'SoftwareApplication')
    expect(jsonLd).not.toHaveProperty('aggregateRating')
  })

  it('pricing exposes canonical, OG, Twitter, and FAQPage JSON-LD script', async () => {
    const head = await PricingRoute.options.head?.({} as never)
    expectSeoHead(head, '/pricing')
    expect(head?.scripts?.[0]?.type).toBe('application/ld+json')
    expectJsonLdTypes(head, ['FAQPage'])
  })

  it('comparisons, changelog, and brand expose required JSON-LD', async () => {
    for (const [route, path, types] of [
      [ComparisonsRoute, '/comparisons', ['Article', 'BreadcrumbList']],
      [ChangelogRoute, '/changelog', ['Article', 'BreadcrumbList']],
      [BrandRoute, '/brand', ['Organization', 'BreadcrumbList']],
    ] as const) {
      const head = await route.options.head?.({} as never)
      expectSeoHead(head, path)
      expectJsonLdTypes(head, types)
    }
  })

  it('gives every docs page one canonical address and one breadcrumb list', async () => {
    for (const { id } of articles) {
      const heads = [
        (await DocsRoute.options.head?.({} as never)) as RouteHead | undefined,
        (await DocArticleRoute.options.head?.({ params: { _splat: id } } as never)) as RouteHead | undefined,
      ]
      const canonicals = heads
        .flatMap((head) => (head?.links ?? []) as Array<Record<string, string>>)
        .filter((link) => link.rel === 'canonical')
      expect(canonicals, id).toEqual([{ rel: 'canonical', href: `${SITE}/docs/${id}` }])
      const breadcrumbs = heads
        .flatMap(extractJsonLd)
        .filter((node) => jsonLdTypes(node).includes('BreadcrumbList'))
      expect(breadcrumbs, id).toHaveLength(1)
    }
  })

  it('gives every article a description that fits a search result', () => {
    for (const { id, summary } of articles) {
      expect(summary.length, `${id}: ${summary}`).toBeGreaterThanOrEqual(80)
      expect(summary.length, `${id}: ${summary}`).toBeLessThanOrEqual(160)
    }
  })

  it('docs overview and article routes expose required JSON-LD', async () => {
    const docsHead = await DocArticleRoute.options.head?.({ params: { _splat: 'index' } } as never)
    expectSeoHead(docsHead, '/docs/index')
    const docsJsonLd = expectJsonLdTypes(docsHead, ['CollectionPage', 'Organization', 'BreadcrumbList'])
    const docsCollection = findJsonLdByType(docsJsonLd, 'CollectionPage')
    expect(docsCollection.hasPart).toHaveLength(articles.length)

    const article = articles.find((a) => a.id === 'installation')
    expect(article).toBeTruthy()
    const articleHead = await DocArticleRoute.options.head?.({
      params: { _splat: 'installation' },
    } as never)
    expectSeoHead(articleHead, '/docs/installation')
    const meta = articleHead?.meta as Array<Record<string, string>>
    expect(meta).toEqual(expect.arrayContaining([{ property: 'og:type', content: 'article' }]))
    const articleJsonLd = expectJsonLdTypes(articleHead, ['TechArticle', 'BreadcrumbList'])
    const techArticle = findJsonLdByType(articleJsonLd, 'TechArticle')
    expect(techArticle.headline).toBe(article?.label)
    expect(techArticle.name).toBe(article?.label)
    expect(techArticle.description).toBe(article?.summary)
    expect(techArticle.articleSection).toBe(article?.section)
    expect(techArticle.url).toBe(`${SITE}/docs/${article?.id}`)
  })
})
