import { useEffect, useState } from 'react'
import { slugifyHeading } from '../../lib/docs-content'
import { Drawer } from './Drawer'

/** The headings of an article. The one you are reading is marked. */
export function OnThisPage({ headings }: { headings: string[] }) {
  const [reading, setReading] = useState('')

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return
    const targets = headings.flatMap((heading) => document.getElementById(slugifyHeading(heading)) ?? [])
    // A heading counts as reached once it is in the top third. The observer reports each crossing.
    const observer = new IntersectionObserver(
      () => {
        const line = window.innerHeight / 3
        const reached = targets.filter((target) => target.getBoundingClientRect().top < line)
        setReading(reached.at(-1)?.id ?? '')
      },
      { rootMargin: '0px 0px -67% 0px' },
    )
    for (const target of targets) observer.observe(target)
    return () => observer.disconnect()
  }, [headings])

  return (
    <Drawer id="docs-toc" className="fg-docs-toc" title="On this page">
      <ul>
        {headings.map((heading) => {
          const id = slugifyHeading(heading)
          return (
            <li key={id}>
              <a href={`#${id}`} aria-current={reading === id ? 'location' : undefined}>
                {heading}
              </a>
            </li>
          )
        })}
      </ul>
    </Drawer>
  )
}
