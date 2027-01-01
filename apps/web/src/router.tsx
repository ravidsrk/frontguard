import { createRouter } from '@tanstack/react-router'
import { createIsomorphicFn } from '@tanstack/react-start'
import { getResponseHeader } from '@tanstack/react-start/server'
import { extractNonceFromCsp } from './lib/security-headers'
import { routeTree } from './routeTree.gen'

const getSsrNonce = createIsomorphicFn()
  .server(() => {
    try {
      return extractNonceFromCsp(getResponseHeader('Content-Security-Policy'))
    } catch {
      return undefined
    }
  })
  .client(() => undefined)

export function getRouter() {
  const nonce = getSsrNonce()
  const router = createRouter({
    routeTree,
    defaultPreload: 'intent',
    scrollRestoration: true,
    // Only links within a page scroll smoothly. Another page is there at once, where a browser would show it.
    scrollRestorationBehavior: 'instant',
    ...(nonce ? { ssr: { nonce } } : {}),
  })
  router.subscribe('onRendered', ({ fromLocation, pathChanged, hashChanged, toLocation }) => {
    // A link inside the site loads no page, so put the reader at the top of the new one, as a browser would.
    if (!fromLocation || !pathChanged || (hashChanged && toLocation.hash)) return
    const heading = document.querySelector<HTMLElement>('#main-content h1, h1')
    if (!heading) return
    heading.tabIndex = -1
    heading.focus({ preventScroll: true })
  })
  return router
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof getRouter>
  }
}