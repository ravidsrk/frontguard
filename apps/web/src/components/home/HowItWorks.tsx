import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import home from '../../assets/sample/baseline-home.webp'
import checkout from '../../assets/sample/baseline-checkout.webp'
import delivery from '../../assets/sample/baseline-delivery.webp'
import report from '../../assets/sample/report.webp'
import reportPhone from '../../assets/sample/report-phone.webp'
import { NPM_IS_BEHIND, PUBLISHED_VERSION, SITE_VERSION } from '../../lib/release'
import { SAMPLE_CONFIG, SAMPLE_RUN, SAMPLE_VERSION } from '../../lib/sample-run'
import { CodeBlock, Command, Terminal } from '../Code'

const BASELINES = [
  { route: '/', src: home, alt: 'Shop front page with a record sleeve and a list of new arrivals' },
  { route: '/checkout', src: checkout, alt: 'Checkout page with a blue Pay button' },
  { route: '/delivery', src: delivery, alt: 'Delivery page with prices and times' },
]

function Step({ n, title, text, children }: { n: number; title: string; text: ReactNode; children: ReactNode }) {
  return (
    <li className="fg-step">
      <div className="fg-step-text">
        <h3>
          <span aria-hidden="true">{n}</span>
          {title}
        </h3>
        {text}
      </div>
      {children}
    </li>
  )
}

export function HowItWorks() {
  return (
    <section className="fg-section" id="how-it-works">
      <div className="fg-shell">
        <h2>You approve how it looks. Frontguard tells you when that changes.</h2>
        <p className="fg-lead">
          Here is one real run. The app is a small record shop, and someone just renamed a color in
          its stylesheet.
        </p>
        {NPM_IS_BEHIND && (
          <p className="fg-note">
            <strong>
              This is version {SITE_VERSION}. npm still has {PUBLISHED_VERSION}.
            </strong>{' '}
            That one lets a small change like this pass with a warning, and a few of these commands
            work differently.{' '}
            <Link
              to="/docs/$"
              params={{ _splat: 'installation' }}
              hash="if-you-use-the-npm-version"
              className="fg-link"
            >
              What is different
            </Link>
          </p>
        )}

        <ol className="fg-steps">
          <Step
            n={1}
            title="Set it up"
            text={
              <>
                <p>
                  The first command writes a config file and a GitHub Actions workflow. The second
                  gets the browser that takes the pictures.
                </p>
                <Command>npx -p @frontguard/cli frontguard init --ci</Command>
                <Command>npx -p @frontguard/cli playwright install chromium</Command>
                <p>
                  Then list the pages you care about, or let Frontguard follow the links in your app.
                  Here is the record shop’s config.
                </p>
              </>
            }
          >
            <CodeBlock title="frontguard.config.ts" code={SAMPLE_CONFIG} />
          </Step>

          <Step
            n={2}
            title="Save the version you approve"
            text={
              <>
                <p>
                  Start your app in another terminal. Frontguard opens it at the{' '}
                  <code>baseUrl</code> in your config and takes a picture of every page at every
                  width.
                </p>
                <Command>npx -p @frontguard/cli frontguard update-baselines --confirm-baselines</Command>
                <p>
                  These pictures are your baselines. They go on a separate git branch, out of your
                  code’s history. Push it and CI can use them too.
                </p>
                <Command>git push origin frontguard-baselines</Command>
              </>
            }
          >
            <div className="fg-baselines">
              {BASELINES.map((page) => (
                <figure key={page.route}>
                  <img src={page.src} alt={page.alt} width={390} height={1092} loading="lazy" />
                  <figcaption>{page.route}</figcaption>
                </figure>
              ))}
            </div>
          </Step>

          <Step
            n={3}
            title="Run it on every change"
            text={
              <>
                <p>Same pages, new code.</p>
                <Command>npx -p @frontguard/cli frontguard run</Command>
                <p>Every page gets a mark at every width.</p>
                <ul className="fg-marks fg-plain-list">
                  <li>
                    <span className="t-green" aria-hidden="true">
                      ✓
                    </span>
                    It looks the way you approved it.
                  </li>
                  <li>
                    <span className="t-yellow" aria-hidden="true">
                      ⚠
                    </span>
                    It changed a little, within your limit. The run still passes.
                  </li>
                  <li>
                    <span className="t-red" aria-hidden="true">
                      ✘
                    </span>
                    Something visibly changed. The run fails.
                  </li>
                  <li>
                    <span className="t-blue" aria-hidden="true">
                      ★
                    </span>
                    It is a new page, so there is nothing to compare it with. The run fails until you
                    approve it.
                  </li>
                </ul>
              </>
            }
          >
            <Terminal title="frontguard run" note={`Frontguard ${SAMPLE_VERSION}`} lines={SAMPLE_RUN} />
          </Step>

          <Step
            n={4}
            title="Look, then decide"
            text={
              <>
                <p>
                  Open the report and compare both versions. If the change is a mistake, fix it and
                  run again. If it is right, save it as the new baseline.
                </p>
                <Command>npx -p @frontguard/cli frontguard review --confirm-baselines</Command>
              </>
            }
          >
            <a href="/sample-report/index.html" className="fg-report-shot">
              <picture>
                <source media="(max-width: 700px)" srcSet={reportPhone} width={390} height={760} />
                <img
                  src={report}
                  width={1280}
                  height={800}
                  loading="lazy"
                  alt="The report. Checkout is open with the approved page and the changed page side by side, and the missing Pay button outlined in both."
                />
              </picture>
              <span className="fg-report-bar">
                This is the report from that run. Click around in it.
                <span className="fg-btn fg-btn-main">Open the report</span>
              </span>
            </a>
          </Step>
        </ol>
      </div>
    </section>
  )
}
