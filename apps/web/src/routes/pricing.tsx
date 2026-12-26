import { createFileRoute, Link } from '@tanstack/react-router'
import { jsonLdScript } from '../lib/schema-org'
import { buildSeoHead } from '../lib/seo'

const INCLUDED = [
  'Every page, width and browser you want to check',
  'Baselines in your own git repository',
  'A report to look through, on your machine or from CI',
  'A GitHub Actions workflow for pull requests',
  'The Playwright plugin and the MCP server',
  'Six plugins, and hooks to write your own',
  'AI review with your own model key',
]

/** What there is today, next to what a hosted version is meant to add. */
const COMPARED = [
  { what: 'Comparing pages', today: 'On your machine or in your CI', planned: 'The same command' },
  { what: 'Reports', today: 'A file you open, or an artifact of your CI run', planned: 'A dashboard with history' },
  { what: 'Baselines', today: 'A branch in your git repository', planned: 'Stored for you' },
  { what: 'Approving a change', today: 'One command, after you looked at the report', planned: 'In the browser, with review steps for a team' },
  { what: 'Who can approve', today: 'Whoever can push to your repository', planned: 'Roles and invitations' },
  { what: 'Watching a live site', today: 'On a schedule you set up', planned: 'On a schedule we run' },
  { what: 'Alerts', today: 'A webhook', planned: 'Slack and PagerDuty' },
  { what: 'Single sign-on and audit log', today: 'None', planned: 'For larger teams' },
  { what: 'AI review and CSS fixes', today: 'With your own model key', planned: 'With your own model key' },
]

const FAQS: { q: string; a: string; more?: { doc: string; label: string } }[] = [
  {
    q: 'Is anything missing from the free version?',
    a: 'No. The command line tool, the Playwright plugin, the MCP server and the built-in plugins are all open source, and there is no paid version of any of them.',
  },
  {
    q: 'Can I use it at work?',
    a: 'Yes. The MIT license allows commercial use. There is no limit on people, projects or screenshots, and you do not need an account.',
  },
  {
    q: 'What does it cost in CI?',
    a: 'Only the time your CI charges for. Every page is opened once for each width and browser, so fewer widths make a run shorter.',
    more: { doc: 'ci-cd/index', label: 'Running in CI' },
  },
  {
    q: 'What does the AI review cost?',
    a: 'What your model provider charges you. We add nothing and never see the bill. It is off until you set it up, and you can limit how many calls one run makes.',
    more: { doc: 'guides/ai-analysis', label: 'How the AI review works' },
  },
  {
    q: 'Where do my screenshots go?',
    a: 'Baselines go on a branch of your repository, and reports into a folder on your disk. No screenshot is sent anywhere unless you turn on AI review or image upload.',
  },
  {
    q: 'When will the hosted version be ready?',
    a: 'We do not have a date or a price. The waitlist is how we find teams to try it with. Joining is free and does not commit you to anything.',
  },
  {
    q: 'Can I host it myself?',
    a: 'The command line tool needs no server. The source of the hosted service is in our repository, but there is no supported way to run it yet.',
    more: { doc: 'self-host', label: 'Where self-hosting stands' },
  },
  {
    q: 'What if I stop using it?',
    a: 'Remove the config file and the workflow, and delete the baseline branch. Baselines are ordinary PNG files, so you can also keep them. There is nothing to cancel.',
  },
]

const FAQ_JSON_LD = {
  '@context': 'https://schema.org',
  '@type': 'FAQPage',
  mainEntity: FAQS.map((faq) => ({
    '@type': 'Question',
    name: faq.q,
    acceptedAnswer: { '@type': 'Answer', text: faq.a },
  })),
}

export const Route = createFileRoute('/pricing')({
  head: () =>
    buildSeoHead({
      title: 'Pricing — Frontguard',
      description:
        'Frontguard is free and open source under the MIT license, with no account and no limits. A hosted version is planned and has no price yet.',
      path: '/pricing',
      scripts: [jsonLdScript(FAQ_JSON_LD)],
    }),
  component: Pricing,
})

function Pricing() {
  return (
    <main id="main-content">
      <header className="fg-shell fg-page-head">
        <h1>Frontguard is free.</h1>
        <p className="fg-lead">
          Everything you can use today is open source. There is no account, no limit on screenshots
          and nothing to buy. A hosted version for teams is planned, but it is not ready.
        </p>
      </header>

      <div className="fg-shell fg-plans">
        <section className="fg-plan-today">
          <h2>Today</h2>
          <p className="fg-price">$0</p>
          <p>MIT license, for any number of people and projects.</p>
          <div className="fg-actions">
            <Link to="/docs/$" params={{ _splat: 'quick-start' }} className="fg-btn fg-btn-main">
              Get started
            </Link>
            <a href="/sample-report/" className="fg-btn">
              See a real report
            </a>
          </div>
          <h3>What you get</h3>
          <ul>
            {INCLUDED.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </section>

        <section className="fg-plan-later">
          <h2>Planned</h2>
          <div>
            <h3>Hosted version</h3>
            <p>
              A place where your team looks at reports and approves changes in the browser, with the
              pictures stored for you.
            </p>
            <a href="mailto:hello@frontguard.dev?subject=Pro%20waitlist" className="fg-btn fg-btn-small">
              Join the waitlist
            </a>
          </div>
          <div>
            <h3>For larger teams</h3>
            <p>
              Roles, review steps and a record of who approved what. We want to talk to a few teams
              before we build it.
            </p>
            <a
              href="mailto:hello@frontguard.dev?subject=Enterprise%20Frontguard"
              className="fg-btn fg-btn-small"
            >
              Talk to us
            </a>
          </div>
          <p className="fg-small">
            You cannot buy either one yet. There is no billing, no single sign-on and no support
            contract.
          </p>
        </section>
      </div>

      <section className="fg-section fg-section-sheet">
        <div className="fg-shell">
          <h2>What hosting would change</h2>
          <div className="fg-table fg-compared">
            <table>
              <thead>
                <tr>
                  <td />
                  <th scope="col">Today, free</th>
                  <th scope="col">Hosted, planned</th>
                </tr>
              </thead>
              <tbody>
                {COMPARED.map((row) => (
                  <tr key={row.what}>
                    <th scope="row">{row.what}</th>
                    <td data-label="Today">{row.today}</td>
                    <td data-label="Planned">{row.planned}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section className="fg-section">
        <div className="fg-shell">
          <h2>Questions</h2>
          <dl className="fg-questions">
            {FAQS.map((faq) => (
              <div key={faq.q}>
                <dt>{faq.q}</dt>
                <dd>
                  {faq.a}
                  {faq.more && (
                    <Link to="/docs/$" params={{ _splat: faq.more.doc }} className="fg-link fg-link-alone">
                      {faq.more.label}
                    </Link>
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      </section>
    </main>
  )
}
