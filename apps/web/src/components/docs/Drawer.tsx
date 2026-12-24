import type { MouseEvent, ReactNode, Ref } from 'react'

function closeAfterLink({ target, currentTarget }: MouseEvent<HTMLElement>) {
  if (!(target as Element).closest('a')) return
  try {
    currentTarget.hidePopover?.()
  } catch {
    // Some browsers throw when it is not open, as on wide screens.
  }
}

/** A list that is part of the page on a wide screen and slides over it on a narrow one. */
export function Drawer({
  ref,
  id,
  className,
  title,
  children,
}: {
  ref?: Ref<HTMLElement>
  /** What a button names in popoverTarget to open it. */
  id: string
  className: string
  title: string
  children: ReactNode
}) {
  return (
    <nav
      ref={ref}
      id={id}
      className={`fg-drawer ${className}`}
      aria-label={title}
      popover="auto"
      onClick={closeAfterLink}
    >
      <div className="fg-drawer-head">
        <h2>{title}</h2>
        <button type="button" className="fg-btn fg-btn-small" popoverTarget={id} popoverTargetAction="hide">
          Close
        </button>
      </div>
      {children}
    </nav>
  )
}
