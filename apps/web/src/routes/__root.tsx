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
import { BAR, THEME_SCRIPT } from '../lib/theme'
import archivo from '../assets/fonts/archivo.woff2?url'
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
      { rel: 'preload', href: archivo, as: 'font', type: 'font/woff2', crossOrigin: 'anonymous' },
      { rel: 'stylesheet', href: appCss },
    ],
    scripts: [{ children: THEME_SCRIPT }],
  }),
  component: RootComponent,
})

function RootComponent() {
  // The theme script may have set data-theme before React sees the page.
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Not in head(), which keeps only one tag per name. */}
        <meta name="theme-color" content={BAR.light} suppressHydrationWarning media="(prefers-color-scheme: light)" />
        <meta name="theme-color" content={BAR.dark} suppressHydrationWarning media="(prefers-color-scheme: dark)" />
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
