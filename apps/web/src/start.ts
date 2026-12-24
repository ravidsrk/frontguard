import { createCsrfMiddleware, createMiddleware, createStart } from '@tanstack/react-start'
import { setResponseHeaders } from '@tanstack/react-start/server'
import { redirect } from '@tanstack/react-router'
import { FIRST_DOC_SLUG } from './lib/docs-content'
import { buildSecurityHeaders, generateCspNonce } from './lib/security-headers'

const csrfMiddleware = createCsrfMiddleware({
  filter: (ctx) => ctx.handlerType === 'serverFn',
})

/**
 * Applies HTTP security headers and a per-request CSP nonce to every SSR
 * response — including 200 renders, thrown redirects (e.g. /docs/), 404s,
 * and server errors.
 */
export const securityHeadersMiddleware = createMiddleware().server(async ({ next, request }) => {
  const nonce = generateCspNonce()
  setResponseHeaders(new Headers(buildSecurityHeaders(nonce)))
  // The router would send this to /docs first, and that to the first article.
  if (new URL(request.url).pathname === '/docs/') {
    throw redirect({ to: '/docs/$', params: { _splat: FIRST_DOC_SLUG } })
  }
  return next({
    context: {
      nonce,
    },
  })
})

export const startInstance = createStart(() => ({
  requestMiddleware: [securityHeadersMiddleware, csrfMiddleware],
}))
