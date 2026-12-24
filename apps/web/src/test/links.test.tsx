import fs from 'node:fs'
import path from 'node:path'
import { articles } from '../lib/docs-content'
import { getRouter } from '../router'
import { renderAt } from './render-at'

const PUBLIC = path.resolve(process.cwd(), 'public')
const ROUTES = Object.keys(getRouter().routesByPath)

const pages = new Map(articles.map((article) => [`/docs/${article.id}`, article.html]))

/** What is wrong with a link, if anything. A link without a path stays on the page it is on. */
function problem(href: string, ownHtml: string): string | undefined {
  const [address, hash] = href.split('#')
  const html = address ? pages.get(address) : ownHtml
  if (hash) {
    if (html === undefined) return `${href}: cannot check this anchor`
    return html.includes(`id="${hash}"`) ? undefined : `${href}: no such heading`
  }
  if (html !== undefined || ROUTES.includes(address)) return undefined
  return fs.existsSync(path.join(PUBLIC, address)) ? undefined : `${href}: no such page or file`
}

const localLinks = (root: ParentNode) =>
  [...root.querySelectorAll('a[href]')]
    .map((link) => link.getAttribute('href')!)
    .filter((href) => /^[/#]/.test(href))

describe('links inside the site', () => {
  it.each(articles.map((article) => article.id))('all work in /docs/%s', (id) => {
    const html = pages.get(`/docs/${id}`)!
    const links = localLinks(new DOMParser().parseFromString(html, 'text/html'))
    expect(links.flatMap((href) => problem(href, html) ?? [])).toEqual([])
  })

  it.each(['/', '/pricing', '/comparisons', '/changelog', '/brand', '/status', '/privacy', '/terms', '/nothing-here', '/docs/nothing-here'])(
    'all work on %s',
    async (address) => {
      const { container } = await renderAt(address)
      const links = localLinks(container)
      expect(links.length).toBeGreaterThan(10)
      expect(links.flatMap((href) => problem(href, container.innerHTML) ?? [])).toEqual([])
    },
  )

  it('would notice a link to nowhere', () => {
    expect(problem('/docs/nope', '')).toBeDefined()
    expect(problem('/docs/installation#nope', '')).toBeDefined()
    expect(problem('/nope.txt', '')).toBeDefined()
    expect(problem('#nope', '<h2 id="yes">')).toBeDefined()
  })
})
