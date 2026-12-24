export const THEMES = ['system', 'light', 'dark'] as const
export type Theme = (typeof THEMES)[number]

const KEY = 'frontguard-theme'
const listeners = new Set<() => void>()

/** `--sheet` of branding/tokens.css, for the bar of the browser. */
export const BAR = { light: '#ffffff', dark: '#313539' }
const BAR_TAGS = `meta[name="theme-color"]`

/** Runs in the head, before the first paint, so a saved theme never flashes. Mirrors setTheme(). */
export const THEME_SCRIPT = `try{var t=localStorage.getItem('${KEY}');if(t==='light'||t==='dark'){document.documentElement.dataset.theme=t;document.querySelectorAll('${BAR_TAGS}').forEach(function(m){m.content=t==='dark'?'${BAR.dark}':'${BAR.light}'})}}catch(e){}`

export function readTheme(): Theme {
  const theme = document.documentElement.dataset.theme
  return theme === 'light' || theme === 'dark' ? theme : 'system'
}

export function setTheme(theme: Theme): void {
  const root = document.documentElement
  if (theme === 'system') delete root.dataset.theme
  else root.dataset.theme = theme
  for (const tag of document.querySelectorAll<HTMLMetaElement>(BAR_TAGS)) {
    const system = tag.media.includes('dark') ? 'dark' : 'light'
    tag.content = BAR[theme === 'system' ? system : theme]
  }
  try {
    if (theme === 'system') localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, theme)
  } catch {
    // Storage can be blocked. The choice then lasts until the page is loaded again.
  }
  for (const listener of listeners) listener()
}

export function watchTheme(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
