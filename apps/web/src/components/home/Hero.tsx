import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { SAMPLE_CHANGE, SAMPLE_SHOTS } from '../../lib/sample-run'
import { Command } from '../Code'
import { Compare } from '../run/Compare'
import { Strip } from '../run/Strip'

const FIRST = SAMPLE_SHOTS.find((shot) => shot.route === SAMPLE_CHANGE.route) ?? SAMPLE_SHOTS[0]

/** What Frontguard does, next to one whole run of it. */
export function Hero() {
  const [shot, setShot] = useState(FIRST)

  return (
    <section className="fg-hero">
      <div className="fg-hero-copy">
        <h1>
          Catch the <br />
          regression, <br />
          not the noise.
        </h1>
        <p className="fg-lead">
          Frontguard screenshots every page of your app, compares each one with the version you approved,
          and fails the build when something visibly changed.
        </p>
        <Command>npx -p @frontguard/cli frontguard init --ci</Command>
        <div className="fg-actions">
          <Link to="/docs/$" params={{ _splat: 'quick-start' }} className="fg-btn fg-btn-main">
            Get started
          </Link>
          <a href="/sample-report/index.html" className="fg-btn">
            See a real report
          </a>
        </div>
        <p className="fg-small">Free and open source. Runs on your machine and in your CI, no account needed.</p>
      </div>
      <Compare key={`${shot.name}-${shot.viewport}`} shot={shot} />
      <Strip shots={SAMPLE_SHOTS} selected={shot} onSelect={setShot} />
    </section>
  )
}
