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

export function HowItWorks() {
  return (
    <section className="fg-section fg-section-sheet" id="how-it-works">
      <div className="fg-shell">
        <h2>You approve how it looks. Frontguard tells you when that changes.</h2>
        <p className="fg-lead">
          The strip above is one real run. The app is a small record shop, and someone just renamed a
          color in its stylesheet. This is how you get there.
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
          <li className="fg-step">
            <h3>Set it up</h3>
            <p>
              The first command writes a config file and a GitHub Actions workflow. The second gets the
              browser that takes the pictures.
            </p>
            <Command>npx -p @frontguard/cli frontguard init --ci</Command>
            <Command>npx -p @frontguard/cli playwright install chromium</Command>
            <p>Then list your pages, or let Frontguard follow the links in your app.</p>
            <CodeBlock title="frontguard.config.ts" code={SAMPLE_CONFIG} />
          </li>

          <li className="fg-step">
            <h3>Save the version you approve</h3>
            <p>
              Start your app in another terminal. Frontguard opens it at the <code>baseUrl</code> in your
              config and takes a picture of every page at every width.
            </p>
            <Command>npx -p @frontguard/cli frontguard update-baselines --confirm-baselines</Command>
            <p>
              These pictures are your baselines. They go on a separate git branch, out of your code’s
              history. Push it and CI can use them too.
            </p>
            <Command>git push origin frontguard-baselines</Command>
            <div className="film fg-baselines">
              {BASELINES.map((page) => (
                <figure key={page.route}>
                  <img src={page.src} alt={page.alt} width={390} height={1092} loading="lazy" />
                  <figcaption>{page.route}</figcaption>
                </figure>
              ))}
            </div>
          </li>

          <li className="fg-step fg-step-wide">
            <div>
              <h3>Run it on every change</h3>
              <p>Same pages, new code. Every page gets a mark at every width.</p>
              <Command>npx -p @frontguard/cli frontguard run</Command>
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
            </div>
            <Terminal title="frontguard run" note={`Frontguard ${SAMPLE_VERSION}`} lines={SAMPLE_RUN} />
          </li>

          <li className="fg-step fg-step-wide fg-step-report">
            <div>
              <h3>Look, then decide</h3>
              <p>
                Open the report and compare both versions. If the change is a mistake, fix it and run
                again. If it is right, save it as the new baseline.
              </p>
              <Command>npx -p @frontguard/cli frontguard review --confirm-baselines</Command>
            </div>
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
                This is the report from that run. Open it and click around.
                <span className="fg-btn">Open the report</span>
              </span>
            </a>
          </li>
        </ol>
      </div>
    </section>
  )
}
