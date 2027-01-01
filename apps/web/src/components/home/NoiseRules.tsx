import { Link } from '@tanstack/react-router'
import { SAMPLE_CHANGE } from '../../lib/sample-run'

const SIDE = 16
const cells = Array.from({ length: SIDE * SIDE }, (_, i) => i)

/** 40 changed pixels, spread out the way soft edges on text are. */
const scattered = new Set(cells.filter((i) => (i * 97 + 41) % 256 < 40))

const squares = (included: number[]) =>
  included.map((i) => `M${(i % SIDE) * 10} ${Math.floor(i / SIDE) * 10}h9v9h-9z`).join('')

/** A 16×16 square of pixels, with the changed ones filled in. */
function PixelSquare({ changed, tone }: { changed: number[]; tone: 'pass' | 'fail' }) {
  const isChanged = new Set(changed)
  return (
    <svg viewBox="0 0 159 159" aria-hidden="true" className={`fg-square fg-square-${tone}`}>
      <path d={squares(cells.filter((i) => !isChanged.has(i)))} className="fg-square-same" />
      <path d={squares(changed)} className="fg-square-changed" />
    </svg>
  )
}

const RULES: { group: string; rows: { cause: string; what: string; setting?: string }[] }[] = [
  {
    group: 'Handled from the start',
    rows: [
      { cause: 'CSS animations and transitions', what: 'Stopped before the picture is taken.' },
      { cause: 'Pages that are still loading', what: 'Waits for requests to finish and fonts to load.' },
      { cause: 'Soft edges on text and shapes', what: 'Pixels that differ only in anti-aliasing do not count.' },
      {
        cause: 'Small rendering differences',
        what: 'A borderline page passes if its structure is the same and nothing is packed into one spot.',
      },
    ],
  },
  {
    group: 'One line in your config',
    rows: [
      { cause: 'Content that settles late', what: 'Retakes the picture until two in a row match.', setting: 'waitForStability' },
      { cause: 'Clocks and dates', what: 'Stops the browser clock.', setting: 'freezeTime' },
      { cause: 'Random order or content', what: 'Gives Math.random() the same seed every time.', setting: 'seedRandom' },
      { cause: 'Ads, chat widgets and trackers', what: 'Blocks their requests.', setting: 'blockUrls' },
      { cause: 'Live parts of a page', what: 'Hides them before the picture is taken.', setting: 'ignore' },
      {
        cause: 'Pages that render unevenly',
        what: 'Takes several pictures and keeps the one most of them agree on.',
        setting: 'antiFlakeRenders',
      },
    ],
  },
]

export function NoiseRules() {
  return (
    <>
      <section className="film fg-section fg-why">
        <div className="fg-shell">
          <div>
            <h2>
              {SAMPLE_CHANGE.percent}% changed. The limit is {SAMPLE_CHANGE.limit}%. It still failed.
            </h2>
            <p className="fg-lead">
              A button is a small part of a page, so a percentage alone would let a missing one through.
              Frontguard also checks every 16×16 square of pixels. When more than 64 of those 256
              changed, something real happened there.
            </p>
          </div>
          <div className="fg-squares">
            <figure>
              <PixelSquare changed={[...scattered]} tone="pass" />
              <figcaption>
                <strong>Spread thin</strong>
                40 of 256 pixels, like the edges of text. The run passes.
              </figcaption>
            </figure>
            <figure>
              <PixelSquare changed={cells} tone="fail" />
              <figcaption>
                <strong>Packed into one spot</strong>
                256 of 256, the missing Pay button. The run fails.
              </figcaption>
            </figure>
          </div>
        </div>
      </section>

      <section className="fg-section">
        <div className="fg-shell">
          <h2>Some things look different on every run. They are not regressions.</h2>
          <div className="fg-rules">
            {RULES.map(({ group, rows }) => (
              <table key={group}>
                <caption>{group}</caption>
                <thead className="fg-sr-only">
                  <tr>
                    <th scope="col">What changes</th>
                    <th scope="col">What Frontguard does</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.cause}>
                      <th scope="row">{row.cause}</th>
                      <td>
                        {row.what}
                        {row.setting && <code>{row.setting}</code>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ))}
          </div>
          <p>
            <Link to="/docs/$" params={{ _splat: 'cli/configuration' }} className="fg-link fg-link-alone">
              See every setting
            </Link>
          </p>
        </div>
      </section>
    </>
  )
}
