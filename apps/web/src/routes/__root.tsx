import {
  createRootRoute,
  HeadContent,
  Outlet,
  Scripts,
} from '@tanstack/react-router'
import { Footer } from '../components/Footer'
import { Nav } from '../components/Nav'
import { NotFound } from '../components/NotFound'
import { buildSecurityHeaders } from '../lib/security-headers'
import appCss from '../styles.css?url'

// Workers SSR handles routing — no Cloudflare Pages _redirects SPA fallback needed.
// Per-request security headers and CSP nonces are applied globally in src/start.ts
// so SSR pages, redirects (/docs/), 404s, and errors all receive them.

export const SECURITY_HEADERS: Record<string, string> = buildSecurityHeaders()

export const Route = createRootRoute({
  notFoundComponent: NotFound,
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { name: 'theme-color', content: '#0d0c0b' },
      { name: 'author', content: 'Ravindra Kumar' },
      {
        name: 'keywords',
        content:
          'visual regression testing, AI visual testing, Playwright, Storybook visual testing, frontend testing, CSS regression, screenshot testing, open source visual testing, MCP server',
      },
      { name: 'referrer', content: 'strict-origin-when-cross-origin' },
    ],
    links: [
      { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' },
      { rel: 'icon', href: '/favicon.ico', type: 'image/x-icon' },
      { rel: 'icon', href: '/logo-32.png', type: 'image/png', sizes: '32x32' },
      { rel: 'icon', href: '/logo-16.png', type: 'image/png', sizes: '16x16' },
      { rel: 'apple-touch-icon', href: '/logo-180.png' },
      { rel: 'preconnect', href: 'https://fonts.googleapis.com' },
      {
        rel: 'preconnect',
        href: 'https://fonts.gstatic.com',
        crossOrigin: 'anonymous',
      },
      {
        rel: 'stylesheet',
        href: 'https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600&family=JetBrains+Mono:wght@400;600&display=swap',
      },
      { rel: 'stylesheet', href: appCss },
    ],
  }),
  component: RootComponent,
})

function RootComponent() {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        <div className="fg-site">
          <Nav />
          <Outlet />
          <Footer />
        </div>
        <Scripts />
      </body>
    </html>
  )
}
