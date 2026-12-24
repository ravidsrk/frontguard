/** A small shield that shows how much of something there is: both halves, one, or only the outline. */
export function Mark({ level, label }: { level: 'full' | 'half' | 'none'; label?: string }) {
  return (
    <svg
      viewBox="0 0 16 19"
      width="16"
      height="19"
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
    >
      {level !== 'none' && <path d="M7.25 .75H.75v11L7.25 17.3z" />}
      {level === 'full' && <path d="M8.75 .75h6.5v11L8.75 17.3z" />}
      <path d="M.75.75h14.5v11L8 18 .75 11.75z" className="fg-mark-outline" />
    </svg>
  )
}
