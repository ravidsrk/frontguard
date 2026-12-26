import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { NPM_IS_BEHIND, PUBLISHED_VERSION, SITE_VERSION } from '../../lib/release'
import { CodeBlock, Unsplit } from '../Code'

type Place = {
  id: string
  name: string
  text: ReactNode
  doc: string
  docLabel: string
  file: string
  note?: string
  code: string
}

const PLACES: Place[] = [
  {
    id: 'terminal',
    name: 'Command line',
    text: (
      <p>
        Check everything, or only the pages you touched. The exit code is 0 when nothing regressed,
        1 when something did, and 2 when the check itself could not run.
      </p>
    ),
    doc: 'cli/commands',
    docLabel: 'All commands',
    file: 'terminal',
    code: `# only two pages, at one width
$ npx -p @frontguard/cli frontguard run --routes /,/checkout --viewports 390

# as JSON, for a script to read
$ npx -p @frontguard/cli frontguard run --output json > result.json

# something off? check the setup
$ npx -p @frontguard/cli frontguard doctor`,
  },
  {
    id: 'actions',
    name: 'GitHub Actions',
    text: (
      <>
        <p>
          <code><Unsplit text="init --ci" /></code> writes a workflow that checks every pull request and uploads the
          report. It compares with your baselines and never changes them.
        </p>
        <p>
          There is also a packaged Action in the repository. It is not ready for you to use yet: we
          still have to try it from an outside project.
        </p>
      </>
    ),
    doc: 'guides/github-actions',
    docLabel: 'Set up GitHub Actions',
    file: '.github/workflows/frontguard.yml',
    note: 'Shortened',
    code: `on: pull_request

steps:${NPM_IS_BEHIND ? '\n  - run: git fetch origin frontguard-baselines:frontguard-baselines' : ''}
  - run: npm run dev &
  - run: npx -p @frontguard/cli frontguard run
  - uses: actions/upload-artifact@v7
    if: always()
    with:
      name: frontguard-report
      path: frontguard-report/`,
  },
  {
    id: 'playwright',
    name: 'Playwright tests',
    text: (
      <p>
        Already have Playwright tests? Compare the page in the middle of one, after the sign-in or
        the five clicks it takes to get there. You commit the baselines with your code.
      </p>
    ),
    doc: 'playwright/setup',
    docLabel: 'Add it to a test',
    file: 'checkout.spec.ts',
    code: `import { test, expect } from '@playwright/test'
import { visualTest } from '@frontguard/playwright'

test('checkout looks right', async ({ page }) => {
  await page.goto('/checkout')
  const result = await visualTest(page, 'checkout')
  expect(result.passed).toBe(true)
})`,
  },
  {
    id: 'agents',
    name: 'Coding agents',
    text: (
      <>
        <p>
          An 8-tool MCP server lets Claude Code, Cursor and other agents read the last run: what
          changed, where, and on which element. Six tools only read. The two that write stay off
          until you turn them on.
        </p>
        {NPM_IS_BEHIND && (
          <p>
            Version {PUBLISHED_VERSION} on npm cannot read a run on your machine yet. This needs{' '}
            {SITE_VERSION}.
          </p>
        )}
      </>
    ),
    doc: 'integrations/mcp',
    docLabel: 'Connect an agent',
    file: '.mcp.json',
    code: `{
  "mcpServers": {
    "frontguard": {
      "command": "npx",
      "args": ["-y", "@frontguard/mcp"],
      "env": {
        "FRONTGUARD_LOCAL_REPORT": "./frontguard-report/report.json"
      }
    }
  }
}`,
  },
]

export function WhereItRuns() {
  const [current, setCurrent] = useState(0)
  const tabs = useRef<(HTMLButtonElement | null)[]>([])

  const onKeyDown = (event: KeyboardEvent) => {
    const last = PLACES.length - 1
    const next = {
      ArrowRight: current === last ? 0 : current + 1,
      ArrowLeft: current === 0 ? last : current - 1,
      Home: 0,
      End: last,
    }[event.key]
    if (next === undefined) return
    event.preventDefault()
    setCurrent(next)
    tabs.current[next]?.focus()
  }

  return (
    <section className="fg-section fg-section-sheet">
      <div className="fg-shell">
        <h2>Run it where you already work</h2>
        <div className="fg-tabs" role="tablist" aria-label="Where to run Frontguard" onKeyDown={onKeyDown}>
          {PLACES.map((place, i) => (
            <button
              key={place.id}
              ref={(tab) => {
                tabs.current[i] = tab
              }}
              type="button"
              role="tab"
              id={`tab-${place.id}`}
              aria-controls={`panel-${place.id}`}
              aria-selected={i === current}
              tabIndex={i === current ? 0 : -1}
              onClick={() => setCurrent(i)}
            >
              {place.name}
            </button>
          ))}
        </div>
        {PLACES.map((place, i) => (
          <div
            key={place.id}
            role="tabpanel"
            id={`panel-${place.id}`}
            aria-labelledby={`tab-${place.id}`}
            hidden={i !== current}
            className="fg-place"
          >
            <div className="fg-place-text">
              {place.text}
              <Link to="/docs/$" params={{ _splat: place.doc }} className="fg-link fg-link-alone">
                {place.docLabel}
              </Link>
            </div>
            <CodeBlock title={place.file} note={place.note} code={place.code} />
          </div>
        ))}
      </div>
    </section>
  )
}
