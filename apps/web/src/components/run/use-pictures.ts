import { useLayoutEffect, useState, type RefObject } from 'react'

/**
 * Whether pictures in this element are still loading or did not load. What is drawn on them waits for that,
 * from the first paint on. A browser without scripts never hears that they are there, so styles.css leaves it alone.
 */
export function usePictures(inside: RefObject<HTMLElement | null>): 'waiting' | 'failed' | undefined {
  const [state, setState] = useState<'waiting' | 'failed' | undefined>('waiting')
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
