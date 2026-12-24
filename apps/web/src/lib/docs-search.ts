import { articles, plainText, type Article } from './docs-content'

export type DocsHit = {
  article: Article
  /** Whether its name matches, and not only its text. */
  inName: boolean
  /** Up to three sections that match, best first. */
  sections: { id: string; title: string }[]
}

type Section = { id: string; title: string; text: string }

const splitSections = (article: Article): Section[] =>
  article.html.split(/(?=<h2 )/).map((part) => {
    const [, id = '', title = ''] = part.match(/^<h2 id="([^"]*)">(.*?)<\/h2>/) ?? []
    return { id, title: plainText(title), text: plainText(part).toLowerCase() }
  })

let index: { article: Article; sections: Section[] }[] | undefined

/** Finds articles whose name or text has every word. A name counts most, then a heading, then how often it is used. */
export function searchDocs(query: string): DocsHit[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return []
  index ??= articles.map((article) => ({ article, sections: splitSections(article) }))

  const hasAll = (text: string) => words.every((word) => text.toLowerCase().includes(word))
  const uses = (text: string) => words.reduce((sum, word) => sum + text.split(word).length - 1, 0)

  return index
    .flatMap(({ article, sections }) => {
      const inName = hasAll(article.label)
      const matching = sections
        .filter(({ text }) => uses(text) > 0 && hasAll(`${article.label} ${text}`))
        .map((section) => ({ ...section, score: (hasAll(section.title) ? 1000 : 0) + uses(section.text) }))
        .sort((a, b) => b.score - a.score)
      if (!inName && matching.length === 0) return []
      const score = matching.reduce((sum, section) => sum + section.score, inName ? 10_000 : 0)
      return [{ article, inName, score, sections: matching.filter(({ id }) => id).slice(0, 3) }]
    })
    .sort((a, b) => b.score - a.score)
}
