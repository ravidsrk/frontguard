import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { Command } from '../Code'

/** The last thing on a page: the end of the film, with a frame still to expose. */
export function Closing({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="film fg-closing">
      <div className="fg-shell">
        <div>
          <h2>{title}</h2>
          <p>{children}</p>
          <Command>npx -p @frontguard/cli frontguard init --ci</Command>
          <Link to="/docs/$" params={{ _splat: 'quick-start' }} className="fg-link fg-link-alone">
            Follow the quick start
          </Link>
        </div>
        <div className="fg-unexposed" aria-hidden="true">
          <span>/ 390</span>
          <span>/ 1280</span>
        </div>
      </div>
    </section>
  )
}
