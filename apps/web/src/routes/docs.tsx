import { createFileRoute, Outlet, useParams } from '@tanstack/react-router'
import { DocsNav } from '../components/docs/DocsNav'
import { articles } from '../lib/docs-content'

// No head here: the router adds a layout's canonical link and scripts to those of the page inside it.
export const Route = createFileRoute('/docs')({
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
