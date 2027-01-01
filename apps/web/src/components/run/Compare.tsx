import { useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import approvedPhone from '../../assets/sample/checkout-approved.webp'
import changedPhone from '../../assets/sample/checkout-changed.webp'
import type { SampleShot } from '../../lib/sample-run'
import { Shield } from '../Shield'
import { Ring } from './Ring'
import { usePictures } from './use-pictures'

const PAGES: Record<string, string> = {
  home: 'The shop’s front page',
  delivery: 'The delivery page',
  'gift-cards': 'The new gift card page',
}

/** Where the page sits in the viewer. The middle of its change is as low as the page allows. */
function place(shot: SampleShot): CSSProperties {
  const { area } = shot
  return {
    '--page': `${shot.viewport}px`,
    '--ratio': shot.height / shot.viewport,
    '--focus': area ? (area.y + area.height / 2) / shot.height : 0,
  } as CSSProperties
}

function Page({ shot, src, alt, first }: { shot: SampleShot; src: string; alt: string; first?: boolean }) {
  return (
    <img
      className="fg-view-page"
      style={place(shot)}
      src={src}
      width={shot.viewport}
      height={shot.height}
      alt={alt}
      draggable={false}
      fetchPriority={first ? 'high' : undefined}
    />
  )
}

/** The approved page and the changed one on top of each other, split by a line you can drag. */
function Split({ shot }: { shot: SampleShot }) {
  // Null until someone moves the line, so the opening sweep only plays for a page nobody touched.
  const [seam, setSeam] = useState<number | null>(null)
  const drag = useRef<{ x: number; y: number; started: boolean } | null>(null)
  const view = useRef<HTMLDivElement>(null)
  const pictures = usePictures(view)
  const isPhone = shot.viewport < 700
  const { x, y, width, height } = shot.area!
  const rest = isPhone ? 50 : ((x + width / 2) / shot.viewport) * 100

  const follow = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    const position = ((event.clientX - box.left) / box.width) * 100
    setSeam(Math.min(100, Math.max(0, position)))
  }

  return (
    <div
      ref={view}
      className="fg-view fg-split"
      data-pictures={pictures}
      data-moved={seam === null ? undefined : ''}
      style={{
        '--rest': `${rest}%`,
        ...(seam === null ? {} : { '--seam': `${seam}%` }),
      } as CSSProperties}
      onPointerDown={(event) => {
        // Two fingers zoom.
        if (!event.isPrimary) drag.current = null
        if (event.button !== 0 || !event.isPrimary) return
        event.currentTarget.setPointerCapture(event.pointerId)
        // A finger may be about to scroll the page, so touch waits for a sideways move.
        const started = event.pointerType === 'mouse'
        drag.current = { x: event.clientX, y: event.clientY, started }
        if (started) follow(event)
      }}
      onPointerMove={(event) => {
        const from = drag.current
        if (!from) return
        from.started ||= Math.abs(event.clientX - from.x) > Math.abs(event.clientY - from.y)
        if (from.started) follow(event)
      }}
      onLostPointerCapture={() => {
        drag.current = null
      }}
    >
      <div className="fg-split-side">
        <Page
          shot={shot}
          first={isPhone}
          src={isPhone ? approvedPhone : shot.image.replace('_current', '_baseline')}
          alt="The approved checkout page of a record shop, with a blue Pay $77.00 button."
        />
      </div>
      <div className="fg-split-side fg-split-changed">
        <Page
          shot={shot}
          src={isPhone ? changedPhone : shot.image}
          alt="The same page after a change. Where the Pay button was, there is only white."
        />
      </div>
      <div className="fg-view-page fg-view-marks" style={place(shot)}>
        <Ring
          width={width + 24}
          height={height + 32}
          line={isPhone ? 5 : 11}
          style={{
            left: `${((x - 12) / shot.viewport) * 100}%`,
            top: `${((y - 16) / shot.height) * 100}%`,
            width: `${((width + 24) / shot.viewport) * 100}%`,
            height: `${((height + 32) / shot.height) * 100}%`,
          }}
        />
      </div>
      {pictures === 'failed' && <p className="fg-view-note">The pictures did not load.</p>}
      <div className="fg-split-seam" aria-hidden="true">
        <span>Approved</span>
        <span>This change</span>
        <i>
          <Shield w={30} h={35} line={2} />
        </i>
      </div>
      <input
        type="range"
        className="fg-sr-only"
        aria-label="Move the line between the approved page and this change"
        value={Math.round(seam ?? rest)}
        onChange={(event) => setSeam(Number(event.target.value))}
        // The focus shows on the handle, which can be below the window.
        onFocus={(event) => {
          if (event.target.matches(':focus-visible')) event.target.parentElement?.querySelector('i')?.scrollIntoView({ block: 'nearest' })
        }}
      />
    </div>
  )
}

/** One shot of the run, big enough to judge, and what the result means. */
export function Compare({ shot }: { shot: SampleShot }) {
  return (
    <figure
      className="fg-compare"
      data-size={shot.viewport < 700 ? 'phone' : 'desktop'}
      style={{ '--shape': `${shot.viewport} / ${shot.height}` } as CSSProperties}
      aria-live="polite"
    >
      {shot.area ? (
        <Split shot={shot} />
      ) : (
        <div className="fg-view">
          <Page
            shot={shot}
            src={shot.image}
            alt={`${PAGES[shot.name]} at ${shot.viewport} pixels wide.`}
          />
        </div>
      )}
      <figcaption>
        {shot.status === 'regression' && (
          <>
            <strong>The Pay button vanished.</strong> It is still in the page and still clickable, so a
            test that clicks it passes.
          </>
        )}
        {shot.status === 'pass' && (
          <>
            <strong>Nothing changed.</strong> This page looks the way you approved it.
          </>
        )}
        {shot.status === 'new' && (
          <>
            <strong>A new page.</strong> There is nothing to compare it with, so the run fails until you
            approve it.
          </>
        )}
      </figcaption>
    </figure>
  )
}
