import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from '@tanstack/react-router'
import { articles, navGroups, type Article } from '../../lib/docs-content'
import { searchDocs, type DocsHit } from '../../lib/docs-search'
import { Drawer } from './Drawer'

function ArticleLink({ article }: { article: Article }) {
  return (
    <Link to="/docs/$" params={{ _splat: article.id }} activeOptions={{ exact: true }}>
      {article.label}
    </Link>
  )
}

function Results({ hits, onClear }: { hits: DocsHit[]; onClear: () => void }) {
  return (
    <div className="fg-docs-results">
      <p role="status">
        {hits.length === 0 ? 'Nothing found' : `${hits.length} ${hits.length === 1 ? 'article' : 'articles'}`}
      </p>
      <button type="button" onClick={onClear}>
        Show all
      </button>
      <ul>
        {hits.map(({ article, sections }) => (
          <li key={article.id}>
            <ArticleLink article={article} />
            {sections.length > 0 && (
              <ul>
                {sections.map((section) => (
                  <li key={section.id}>
                    <Link
                      to="/docs/$"
                      params={{ _splat: article.id }}
                      hash={section.id}
                      activeOptions={{ exact: true, includeHash: true }}
                    >
                      {section.title}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

/** The list of all articles, with a search. */
export function DocsNav({ activeId }: { activeId: string }) {
  const drawer = useRef<HTMLElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const hits = query.trim() ? searchDocs(query) : undefined

  // Keep the current article in view in a list that scrolls on its own.
  useEffect(() => {
    const list = drawer.current
    const link = list?.querySelector('[aria-current]')
    if (!list || !link) return
    const view = list.getBoundingClientRect()
    const { top, bottom } = link.getBoundingClientRect()
    if (top < view.top || bottom > view.bottom) list.scrollTop += top - view.top - view.height / 3
  }, [activeId])

  // The button goes, so the focus needs another place.
  const showAll = () => {
    setQuery('')
    search.current?.focus()
  }

  const openFirst = (event: FormEvent) => {
    event.preventDefault()
    const isSection = hits?.[0] && !hits[0].inName && hits[0].sections.length > 0
    drawer.current?.querySelector<HTMLElement>(`.fg-docs-results ${isSection ? 'li li a' : 'li a'}`)?.click()
  }

  return (
    <Drawer ref={drawer} id="docs-nav" className="fg-docs-nav" title="All articles">
      <form role="search" onSubmit={openFirst}>
        <input
          ref={search}
          type="search"
          aria-label="Search the docs"
          placeholder="Search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </form>
      {hits ? (
        <Results hits={hits} onClear={showAll} />
      ) : (
        navGroups.map((group, i) => (
          <section key={group.label} aria-labelledby={`docs-group-${i}`}>
            <h3 id={`docs-group-${i}`}>{group.label}</h3>
            <ul>
              {articles
                .filter((article) => article.section === group.label)
                .map((article) => (
                  <li key={article.id}>
                    <ArticleLink article={article} />
                  </li>
                ))}
            </ul>
          </section>
        ))
      )}
    </Drawer>
  )
}
