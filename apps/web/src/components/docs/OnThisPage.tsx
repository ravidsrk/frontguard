import { useEffect, useState } from 'react'
import { slugifyHeading } from '../../lib/docs-content'
import { Drawer } from './Drawer'

/** The headings of an article. The one you are reading is marked. */
export function OnThisPage({ headings }: { headings: string[] }) {
  const [reading, setReading] = useState('')

  useEffect(() => {
    const targets = headings.flatMap((heading) => document.getElementById(slugifyHeading(heading)) ?? [])
    const update = () => {
      // A heading counts as reached once it is in the top third.
      const line = window.innerHeight / 3
      const reached = targets.filter((target) => target.getBoundingClientRect().top < line)
      setReading(reached.at(-1)?.id ?? '')
    }
    update()
    window.addEventListener('scroll', update, { passive: true })
    return () => window.removeEventListener('scroll', update)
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
