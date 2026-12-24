/** Shield outline, shared by the mark and anything shaped like it. */
export const SHIELD_CLIP = 'polygon(0% 0%, 100% 0%, 100% 62%, 50% 100%, 0% 62%)'

/**
 * The Frontguard mark: a shield split down the middle, baseline on one side and the change on the
 * other. The split shows whatever is behind the mark.
 */
export function Shield({ w = 22, h = 26, line = 1.5 }: { w?: number; h?: number; line?: number }) {
  const split = `linear-gradient(90deg, #000 calc(50% - ${line / 2}px), transparent 0 calc(50% + ${line / 2}px), #000 0)`
  return (
    <span
      aria-hidden="true"
      style={{
        display: 'inline-block',
        flex: 'none',
        width: w,
        height: h,
        // A contrast theme would paint it like the page.
        forcedColorAdjust: 'none',
        background: 'var(--amber)',
        clipPath: SHIELD_CLIP,
        WebkitMaskImage: split,
        maskImage: split,
      }}
    />
  )
}
