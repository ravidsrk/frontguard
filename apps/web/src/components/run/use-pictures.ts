import { useEffect, useState, type RefObject } from 'react'

/** Whether pictures in this element are still loading or did not load. What is drawn on them waits for that. */
export function usePictures(inside: RefObject<HTMLElement | null>): 'waiting' | 'failed' | undefined {
  const [state, setState] = useState<'waiting' | 'failed'>()
  useEffect(() => {
    const pictures = [...(inside.current?.querySelectorAll('img') ?? [])]
    const look = () => {
      const failed = pictures.filter((img) => img.complete && img.naturalWidth === 0)
      for (const img of pictures) img.toggleAttribute('data-failed', failed.includes(img))
      setState(failed.length > 0 ? 'failed' : pictures.every((img) => img.complete) ? undefined : 'waiting')
    }
    look()
    for (const img of pictures) for (const event of ['load', 'error']) img.addEventListener(event, look)
    return () => {
      for (const img of pictures) for (const event of ['load', 'error']) img.removeEventListener(event, look)
    }
  }, [inside])
  return state
}
