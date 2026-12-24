import type { CSSProperties } from 'react'

const PATH = 'M64 5C32-2 5 10 2 44c-3 36 28 52 58 53c26 1 38-20 38-46C98 22 80 3 46 6C38 7 31 9 26 13'

/** The same stroke, stretched to a size. The line itself keeps its width. */
function stretched(width: number, height: number): string {
  let isX = false
  return PATH.replace(/-?\d+/g, (value) => {
    isX = !isX
    return ` ${Math.round((Number(value) * (isX ? width : height)) / 100)}`
  })
}

/** A loose ring of red grease pencil around something, like an editor marks a contact sheet. */
export function Ring({
  width = 100,
  height = 40,
  line,
  style,
}: {
  /** Size and line width in the pixels of the picture it is drawn on. */
  width?: number
  height?: number
  line?: number
  style: CSSProperties
}) {
  return (
    <svg
      className="fg-ring"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      aria-hidden="true"
      style={{ ...style, strokeWidth: line }}
    >
      <path pathLength="1" d={stretched(width, height)} />
    </svg>
  )
}
