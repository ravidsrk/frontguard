import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { Command } from '../Code'

/** The last thing on a page: the shield, big enough to stand in. */
export function Closing({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="fg-closing">
      <div className="fg-shell">
        <h2>{title}</h2>
        <div>
          <p>{children}</p>
          <Command>npx -p @frontguard/cli frontguard init --ci</Command>
          <Link to="/docs/$" params={{ _splat: 'quick-start' }}>
            Follow the quick start
          </Link>
        </div>
      </div>
    </section>
  )
}
