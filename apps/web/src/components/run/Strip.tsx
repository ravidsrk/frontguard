import { useEffect, useRef } from 'react'
import { frameOf } from '../../lib/sample-frames'
import type { SampleShot } from '../../lib/sample-run'
import { Ring } from './Ring'
import { usePictures } from './use-pictures'

const RESULT = {
  pass: { mark: '✓', text: () => 'match' },
  regression: { mark: '✘', text: (shot: SampleShot) => `${shot.percent}%` },
  new: { mark: '★', text: () => 'new' },
} as const

/** A frame shows the top of a phone page and all of a desktop one. Same crop as sample/build.mjs. */
const shownHeight = (shot: SampleShot) => (shot.viewport < 700 ? shot.viewport / 0.6 : shot.viewport / 1.6)

/** The ring goes loosely around the change, with a line about 2 px wide on the small frame. */
function FrameRing({ shot }: { shot: SampleShot }) {
  if (!shot.area) return null
  const { viewport, area, from = 0 } = shot
  const loose = viewport * 0.05
  const width = area.width + 2 * loose
  const height = area.height + 2 * loose
  const across = (value: number) => `${(value / viewport) * 100}%`
  const down = (value: number) => `${(value / shownHeight(shot)) * 100}%`
  return (
    <Ring
      width={width}
      height={height}
      line={viewport / (viewport < 700 ? 36 : 95)}
      style={{
        left: across(area.x - loose),
        top: down(area.y - from - loose),
        width: across(width),
        height: down(height),
      }}
    />
  )
}

function FrameShot({ shot }: { shot: SampleShot }) {
  const frame = useRef<HTMLSpanElement>(null)
  return (
    <span ref={frame} className="fg-frame-shot" data-pictures={usePictures(frame)}>
      <img src={frameOf(shot)} alt="" width={shot.viewport < 700 ? 78 : 208} height={130} />
      <FrameRing shot={shot} />
    </span>
  )
}

/** The browser itself scrolls the strip only until a part of the frame shows. */
const showWhole = (frame: HTMLElement) => frame.scrollIntoView({ block: 'nearest', inline: 'nearest' })

/** Every shot of a run on a strip of film. Pick one to look at it. */
export function Strip({
  shots,
  selected,
  onSelect,
}: {
  shots: readonly SampleShot[]
  selected: SampleShot
  onSelect: (shot: SampleShot) => void
}) {
  const strip = useRef<HTMLDivElement>(null)

  // On a phone the strip is wider than the screen, so start it at the frame that is open.
  useEffect(() => {
    // The keyboard can be on the strip before this script is there. That frame stays in view.
    const focused = strip.current?.querySelector<HTMLElement>(':focus')
    if (focused) return showWhole(focused)
    const frame = strip.current?.querySelector<HTMLElement>('[aria-pressed="true"]')
    if (frame && strip.current) strip.current.scrollLeft = frame.offsetLeft - 20
  }, [])

  return (
    <div ref={strip} className="film fg-strip" role="group" aria-label="All 8 shots of this run">
      {shots.map((shot) => {
        const { mark, text } = RESULT[shot.status]
        return (
          <button
            key={`${shot.name}-${shot.viewport}`}
            type="button"
            className="fg-frame"
            data-size={shot.viewport < 700 ? 'phone' : 'desktop'}
            aria-pressed={shot === selected}
            onClick={(event) => {
              onSelect(shot)
              showWhole(event.currentTarget)
            }}
            // Only for the keyboard: a frame that moves away while a finger is on it gets no click.
            onFocus={(event) => event.currentTarget.matches(':focus-visible') && showWhole(event.currentTarget)}
          >
            <span className="fg-frame-edge">
              {shot.route} <span>{shot.viewport}</span>
            </span>
            <FrameShot shot={shot} />
            <span className={`fg-frame-edge fg-is-${shot.status}`}>
              <span aria-hidden="true">{mark}</span> {text(shot)}
              {shot.status === 'regression' && <span className="fg-sr-only"> changed</span>}
            </span>
          </button>
        )
      })}
    </div>
  )
}
