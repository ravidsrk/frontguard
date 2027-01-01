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
  // The option above does not reach a link to a section of another page.
  router.subscribe('onBeforeLoad', ({ fromLocation, pathChanged }) => {
    if (fromLocation && pathChanged) document.documentElement.style.scrollBehavior = 'auto'
  })
  // Between places of one page, Back and plain `#section` links stay with the browser.
  let isBrowsersTurn = false
  router.subscribe('onRendered', ({ fromLocation, pathChanged, hrefChanged, toLocation }) => {
    const isBrowsers = isBrowsersTurn
    isBrowsersTurn = false
    requestAnimationFrame(() => {
      document.documentElement.style.removeProperty('scroll-behavior')
      // The router keeps the place only of a page on which it saw a scroll, and the reader can have scrolled before it was there.
      document.dispatchEvent(new Event('scroll'))
    })
    // The browser keeps no key for a plain link such as `#section`, and without one Back does not know where the reader was.
    // Past the router, which would take it for a visit.
    if (!history.state?.__TSR_key) History.prototype.replaceState.call(history, toLocation.state, '')
    // A link inside the site loads no page, so put the reader at the top of the new one, as a browser would.
    // The first render of a page comes from itself to itself.
    if (!fromLocation || fromLocation === toLocation || (isBrowsers && !pathChanged)) return
    // With a section in the link, at that section: the router scrolls to it and leaves the focus in the menu.
    const section = toLocation.hash ? document.getElementById(toLocation.hash) : null
    const heading = section ?? document.querySelector<HTMLElement>('#main-content h1, h1')
    if (!heading) return
    focusOn(heading)
    // A link to where the reader already is changes no address, and the router keeps the place. A browser would go there.
    if (hrefChanged) return
    if (section) section.scrollIntoView()
    else window.scrollTo({ top: 0 })
  })
  if (typeof document !== 'undefined') {
    window.addEventListener('popstate', () => { isBrowsersTurn = true })
    document.addEventListener('click', (event) => {
      isBrowsersTurn = false
      goThereAgain(event)
    }, true)
  }
  return router
}

function focusOn(heading: HTMLElement) {
  heading.tabIndex = -1
  heading.focus({ preventScroll: true })
}

/** The same for a plain `#section` link. The router would stop the scroll that the browser starts for it. */
function goThereAgain(event: MouseEvent) {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href^="#"]') : null
  const section = link?.href === location.href ? document.getElementById(link.hash.slice(1)) : null
  if (!section) return
  event.preventDefault()
  focusOn(section)
  section.scrollIntoView()
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof getRouter>
  }
}