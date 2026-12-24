import { useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import { Link } from '@tanstack/react-router'
import approved from '../../assets/sample/checkout-approved.webp'
import changed from '../../assets/sample/checkout-changed.webp'
import { SAMPLE_CHANGE } from '../../lib/sample-run'
import { Shield } from '../Shield'

/**
 * One checkout page before and after a change, split by a line you can drag. The area that changed
 * is outlined the way the report does it.
 */
function BeforeAndAfter() {
  // Null until someone moves the line, so the opening sweep only plays for a page nobody touched.
  const [seam, setSeam] = useState<number | null>(null)
  const drag = useRef<{ x: number; y: number; started: boolean } | null>(null)

  const follow = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    const position = ((event.clientX - box.left) / box.width) * 100
    setSeam(Math.min(100, Math.max(0, position)))
  }

  return (
    <div className="fg-demo">
      <div
        className="fg-split"
        data-moved={seam === null ? undefined : ''}
        style={seam === null ? undefined : ({ '--seam': `${seam}%` } as CSSProperties)}
        onPointerDown={(event) => {
          if (event.button !== 0) return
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
          <img
            src={approved}
            width={390}
            height={1092}
            alt="The approved checkout page of a record shop, with a blue Pay $77.00 button."
            draggable={false}
            fetchPriority="high"
          />
        </div>
        <div className="fg-split-side fg-split-changed">
          <img
            src={changed}
            width={390}
            height={1092}
            alt="The same page after a change. Where the Pay button was, there is only white."
            draggable={false}
          />
        </div>
        <div className="fg-split-area" aria-hidden="true">
          <b>{SAMPLE_CHANGE.selector}</b>
        </div>
        <div className="fg-split-seam" aria-hidden="true">
          <span>Approved</span>
          <span>This change</span>
          <i>
            <Shield w={34} h={40} line={0} />
          </i>
        </div>
        <input
          type="range"
          className="fg-sr-only"
          aria-label="Move the line between the approved page and this change"
          value={Math.round(seam ?? 50)}
          onChange={(event) => setSeam(Number(event.target.value))}
        />
      </div>
      <p className="fg-demo-note">
        <strong>The Pay button vanished.</strong> It is still in the page and still clickable, so a
        test that clicks it passes.
      </p>
    </div>
  )
}

export function Hero() {
  return (
    <section className="fg-hero">
      <div className="fg-shell fg-hero-grid">
        <div className="fg-hero-copy">
          <h1>
            Catch the <br />
            regression, <br />
            not the noise.
          </h1>
          <p className="fg-lead">
            Frontguard screenshots every page of your app, compares each one with the last version
            you approved, and fails the build when something visibly changed.
          </p>
          <div className="fg-actions">
            <Link to="/docs/$" params={{ _splat: 'quick-start' }} className="fg-btn fg-btn-main">
              Get started
            </Link>
            <a href="/sample-report/index.html" className="fg-btn">
              See a real report
            </a>
          </div>
          <p className="fg-small">
            Open source under the MIT license. Runs on your machine and in your CI, no account
            needed.
          </p>
        </div>
        <BeforeAndAfter />
      </div>
    </section>
  )
}

