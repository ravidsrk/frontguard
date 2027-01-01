import { useLayoutEffect, useState, type RefObject } from 'react'

/**
 * Whether pictures in this element are still loading or did not load. What is drawn on them waits for that.
 * It is `early` until the script runs. If that never comes, styles.css shows everything after a while.
 */
export function usePictures(inside: RefObject<HTMLElement | null>): 'early' | 'waiting' | 'failed' | undefined {
  const [state, setState] = useState<'early' | 'waiting' | 'failed' | undefined>('early')
  useLayoutEffect(() => {
    const pictures = [...(inside.current?.querySelectorAll('img') ?? [])]
    const look = () => {
      const isFailed = pictures.some((img) => img.complete && img.naturalWidth === 0)
      setState(isFailed ? 'failed' : pictures.every((img) => img.complete) ? undefined : 'waiting')
    }
    look()
    for (const img of pictures) for (const event of ['load', 'error']) img.addEventListener(event, look)
    return () => {
      for (const img of pictures) for (const event of ['load', 'error']) img.removeEventListener(event, look)
    }
  }, [inside])
  return state
}
