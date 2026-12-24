import { Link } from '@tanstack/react-router'
import { REPO_URL } from '../lib/site'
import { Shield } from './Shield'
import { ThemeSwitch } from './ThemeSwitch'

type FooterLink = { label: string; to: string } | { label: string; href: string }

const COLUMNS: { head: string; links: FooterLink[] }[] = [
  {
    head: 'Product',
    links: [
      { label: 'Sample report', href: '/sample-report/index.html' },
      { label: 'Pricing', to: '/pricing' },
      { label: 'Compare', to: '/comparisons' },
      { label: 'Changelog', to: '/changelog' },
    ],
  },
  {
    head: 'Docs',
    links: [
      { label: 'Quick start', to: '/docs/quick-start' },
      { label: 'Commands', to: '/docs/cli/commands' },
      { label: 'Configuration', to: '/docs/cli/configuration' },
      { label: 'Validation results', to: '/docs/results' },
    ],
  },
  {
    head: 'Project',
    links: [
      { label: 'GitHub', href: REPO_URL },
      { label: 'npm', href: 'https://www.npmjs.com/package/@frontguard/cli' },
      { label: 'Support', href: `${REPO_URL}/issues` },
      { label: 'Brand', to: '/brand' },
    ],
  },
  {
    head: 'Legal',
    links: [
      { label: 'Privacy', to: '/privacy' },
      { label: 'Terms', to: '/terms' },
      { label: 'Status', to: '/status' },
    ],
  },
]

export function Footer() {
  return (
    <footer className="fg-footer">
      <div className="fg-shell fg-footer-grid">
        <div className="fg-footer-about">
          <Link to="/" className="fg-brand">
            <Shield w={20} h={24} />
            frontguard
          </Link>
          <p>Visual regression testing that runs on your machine and in your CI.</p>
          <p className="fg-small">© 2026 Frontguard · MIT License</p>
          <ThemeSwitch />
        </div>
        {COLUMNS.map((column) => (
          <div key={column.head}>
            <h2>{column.head}</h2>
            <ul className="fg-plain-list">
              {column.links.map((link) => (
                <li key={link.label}>
                  {'to' in link ? (
                    <Link to={link.to}>{link.label}</Link>
                  ) : link.href.startsWith('/') ? (
                    <a href={link.href}>{link.label}</a>
                  ) : (
                    <a href={link.href} target="_blank" rel="noopener noreferrer">
                      {link.label}
                    </a>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </footer>
  )
}
