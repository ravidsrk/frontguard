import { useRef, type FocusEvent } from 'react'
import { Link } from '@tanstack/react-router'
import { REPO_URL } from '../lib/site'
import { Shield } from './Shield'

const PAGES = [
  { label: 'Docs', to: '/docs' },
  { label: 'Pricing', to: '/pricing' },
  { label: 'Compare', to: '/comparisons' },
  { label: 'Changelog', to: '/changelog' },
] as const

function NavLinks({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <>
      {PAGES.map((page) => (
        <Link key={page.to} to={page.to} onClick={onNavigate}>
          {page.label}
        </Link>
      ))}
      <a href={REPO_URL} target="_blank" rel="noopener noreferrer" onClick={onNavigate}>
        GitHub
      </a>
    </>
  )
}

/** The header on every page. On phones the links move into a menu that needs no JavaScript to open. */
export function Nav() {
  const menu = useRef<HTMLElement>(null)
  const closeMenu = () => menu.current?.hidePopover?.()
  /** With Tab the focus goes on into the page, which the open menu would cover. */
  const closeBehindFocus = (event: FocusEvent<HTMLElement>) => {
    const next = event.relatedTarget
    if (next && !event.currentTarget.contains(next) && next.getAttribute('popovertarget') !== 'site-menu') closeMenu()
  }

  return (
    <header className="fg-nav">
      <a href="#main-content" className="fg-skip-link">
        Skip to main content
      </a>
      <div className="fg-shell fg-nav-inner">
        <Link to="/" className="fg-brand">
          <Shield w={20} h={24} />
          frontguard
        </Link>
        <nav className="fg-nav-links" aria-label="Primary">
          <NavLinks />
        </nav>
        <Link to="/docs/$" params={{ _splat: 'quick-start' }} className="fg-btn fg-btn-small">
          Get started
        </Link>
        <button type="button" className="fg-btn fg-btn-small fg-nav-toggle" popoverTarget="site-menu">
          Menu
        </button>
      </div>
      <nav ref={menu} id="site-menu" className="fg-nav-menu" aria-label="Menu" popover="auto" onBlur={closeBehindFocus}>
        <NavLinks onNavigate={closeMenu} />
      </nav>
    </header>
  )
}
