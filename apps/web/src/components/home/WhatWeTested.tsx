import { Link } from '@tanstack/react-router'
import { VALIDATION, partitionRepos } from '../../lib/validation-data'

const { aggregate, cliVersion, repos } = VALIDATION
const { booted, skipped } = partitionRepos()
const errors = repos.reduce((sum, repo) => sum + repo.recheckError, 0)
const attempted = aggregate.recheckRouteCount + errors
const runDate = new Date(VALIDATION.runDate).toLocaleDateString('en-US', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
})

export function WhatWeTested() {
  return (
    <section className="fg-section fg-section-panel">
      <div className="fg-shell">
        <h2>What we tested, and what we haven’t</h2>
        <p className="fg-lead">
          We checked the same pages twice with nothing changed in between, to see how often
          Frontguard raises a false alarm.
        </p>
        <div className="fg-tested">
          <div>
            <h3>Tested</h3>
            <dl>
              <div>
                <dt>{aggregate.recheckPositiveCount}</dt>
                <dd>
                  false alarms on the {aggregate.recheckRouteCount} page checks that finished. We
                  started {attempted}; {errors} stopped with an error.
                </dd>
              </div>
              <div>
                <dt>
                  {aggregate.reposBooted} of {aggregate.reposAttempted}
                </dt>
                <dd>
                  open source projects ran: {booted.map((repo) => repo.name).join(' and ')}. The
                  others did not start in our setup.
                  <details>
                    <summary>Why {skipped.length} did not start</summary>
                    <ul>
                      {skipped.map((repo) => (
                        <li key={repo.name} data-testid="skipped-repo">
                          <strong>{repo.name}</strong>: {repo.skipReason}
                        </li>
                      ))}
                    </ul>
                  </details>
                </dd>
              </div>
            </dl>
            <p className="fg-small">
              {runDate}, version {cliVersion}, on one Mac with AI turned off.
            </p>
          </div>
          <div>
            <h3>Not tested yet</h3>
            <ul>
              <li>How many real regressions it catches. This run had none planted in it.</li>
              <li>Whether pictures taken on a Mac match pictures taken on Linux or Windows.</li>
              <li>How often the AI review is right.</li>
              <li>The packaged GitHub Action in a project that is not ours.</li>
            </ul>
            <p>
              <Link to="/docs/$" params={{ _splat: 'results' }} className="fg-link">
                Read the full results
              </Link>
            </p>
          </div>
        </div>
        <p className="fg-tested-compare">
          Looking at other tools too?{' '}
          <Link to="/comparisons" className="fg-link">
            Compare 15 capabilities across 6 tools
          </Link>
        </p>
      </div>
    </section>
  )
}
