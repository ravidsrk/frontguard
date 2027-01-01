import { useSyncExternalStore } from 'react'
import { THEMES, readTheme, setTheme, watchTheme } from '../lib/theme'

/** Follow the system, or keep one theme on this site. */
export function ThemeSwitch() {
  const theme = useSyncExternalStore(watchTheme, readTheme, () => 'system')
  return (
    <fieldset className="fg-theme">
      <legend>Theme</legend>
      {THEMES.map((name) => (
        <label key={name}>
          <input
            type="radio"
            name="theme"
            value={name}
            checked={theme === name}
            onChange={() => setTheme(name)}
          />
          {name[0].toUpperCase() + name.slice(1)}
        </label>
      ))}
    </fieldset>
  )
}
