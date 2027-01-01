import { useEffect, useRef, useState } from 'react'
import { copyText } from '../lib/clipboard'

type State = 'idle' | 'copied' | 'failed'

export function CopyButton({
  text,
  label,
  children = 'Copy',
}: {
  /** What to copy, or a function that collects it when the button is pressed. */
  text: string | (() => string)
  label: string
  children?: string
}) {
  const [state, setState] = useState<State>('idle')
  const attempt = useRef(0)
  const timer = useRef<number | undefined>(undefined)

  useEffect(
    () => () => {
      attempt.current++
      window.clearTimeout(timer.current)
    },
    [],
  )

  const copy = async () => {
    const current = ++attempt.current
    window.clearTimeout(timer.current)
    const copied = await copyText(typeof text === 'string' ? text : text())
    if (current !== attempt.current) return
    setState(copied ? 'copied' : 'failed')
    timer.current = window.setTimeout(() => setState('idle'), 1800)
  }

  const said = { idle: '', copied: 'Copied', failed: 'Copy failed' }[state]
  return (
    <>
      <button
        type="button"
        className="fg-copy"
        data-state={state}
        aria-label={label}
        onClick={copy}
      >
        {said || children}
      </button>
      {/* The name of the button stays the same, so the result is said here. */}
      <span className="fg-sr-only" aria-live="polite">
        {said}
      </span>
    </>
  )
}
