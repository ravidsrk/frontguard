import { render, screen, within } from '@testing-library/react'
import { routeTree } from '../routeTree.gen'
import { getRouter } from '../router'
import { Shield } from '../components/Shield'
import { renderAt } from './render-at'

const PAGES = [
  ['Docs', '/docs'],
  ['Pricing', '/pricing'],
  ['Compare', '/comparisons'],
  ['Changelog', '/changelog'],
  ['GitHub', 'https://github.com/ravidsrk/frontguard'],
]

const linksIn = (nav: HTMLElement) =>
  within(nav)
    .getAllByRole('link', { hidden: true })
    .map((link) => [link.textContent, link.getAttribute('href')])

describe('apps/web smoke', () => {
  it('imports the router and the route tree', () => {
    expect(getRouter()).toBeDefined()
    expect(routeTree).toBeDefined()
  })

  it('draws the mark as a shield', () => {
    const { container } = render(<Shield />)
    expect(container.innerHTML).toContain(
      'polygon(0% 0%, 100% 0%, 100% 62%, 50% 100%, 0% 62%)',
    )
  })

  it('puts the same header and footer around every kind of page', async () => {
    for (const path of ['/', '/docs/quick-start', '/pricing', '/nothing-here']) {
      const { unmount } = await renderAt(path)
      const header = within(document.querySelector<HTMLElement>('header.fg-nav')!)
      expect(header.getByRole('link', { name: 'frontguard' }), path).toHaveAttribute('href', '/')
      expect(linksIn(header.getByRole('navigation', { name: 'Primary' })), path).toEqual(PAGES)
      expect(header.getByRole('link', { name: 'Get started' }), path).toHaveAttribute(
        'href',
        '/docs/quick-start',
      )
      expect(
        within(screen.getByRole('contentinfo')).getByText('© 2026 Frontguard · MIT License'),
        path,
      ).toBeInTheDocument()
      unmount()
    }
  })

  it('has every link of the header in the phone menu too', async () => {
    await renderAt('/')
    const button = screen.getByRole('button', { name: 'Menu' })
    const menu = document.getElementById(button.getAttribute('popovertarget') ?? '')
    expect(menu).toHaveAttribute('popover', 'auto')
    expect(linksIn(menu!)).toEqual(PAGES)
  })

  it('shows a way on when an address does not exist', async () => {
    await renderAt('/nothing-here')
    expect(document.title).toBe('Page not found — Frontguard')
    const main = within(screen.getByRole('main'))
    expect(main.getByRole('heading', { level: 1, name: 'Page not found' })).toBeInTheDocument()
    expect(main.getByRole('link', { name: 'Go to the homepage' })).toHaveAttribute('href', '/')
    expect(main.getByRole('link', { name: 'Open the docs' })).toHaveAttribute('href', '/docs')
  })
})
