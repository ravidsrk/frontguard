import type { ReactNode } from 'react'

/** A page of plain text, in sections with their headings on the left. */
export function InfoPage({
  title,
  summary,
  children,
}: {
  title: string
  summary: ReactNode
  children: ReactNode
}) {
  return (
    <main id="main-content">
      <header className="fg-shell fg-page-head">
        <h1>{title}</h1>
        <p className="fg-lead">{summary}</p>
      </header>
      <div className="fg-shell fg-info">{children}</div>
    </main>
  )
}

export function InfoSection({
  title,
  note,
  children,
}: {
  title: string
  /** Something short to read before the text, under the heading. */
  note?: ReactNode
  children: ReactNode
}) {
  return (
    <section>
      <div>
        <h2>{title}</h2>
        {note}
      </div>
      <div>{children}</div>
    </section>
  )
}
