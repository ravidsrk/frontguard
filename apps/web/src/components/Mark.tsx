export type Level = 'full' | 'half' | 'none'

/** A disc that shows how much of something there is: filled, half filled, or only its outline. */
export function Mark({ level }: { level: Level }) {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
      {level === 'half' && <path d="M8 1.75v12.5a6.25 6.25 0 0 1 0-12.5" strokeWidth="0" />}
      <circle cx="8" cy="8" r="6.25" className={level === 'full' ? undefined : 'fg-mark-outline'} />
    </svg>
  )
}
