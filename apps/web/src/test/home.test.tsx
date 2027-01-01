import { readFileSync } from 'node:fs'
import { act, fireEvent, screen, within } from '@testing-library/react'
import { NPM_IS_BEHIND, PUBLISHED_VERSION, SITE_VERSION } from '../lib/release'
import { SAMPLE_CHANGE, SAMPLE_CONFIG, SAMPLE_RUN } from '../lib/sample-run'
import { VALIDATION, partitionRepos } from '../lib/validation-data'
import { MATRIX, VENDORS } from '../routes/comparisons/-data'
import { Route } from '../routes/index'
import { renderAt } from './render-at'

const CLI = 'npx -p @frontguard/cli'

describe('home route — real product content', () => {
  beforeEach(async () => {
    await renderAt('/')
  })

  it('renders the hero h1 with exact product copy', () => {
    expect(
      screen.getByRole('heading', {
        level: 1,
        // jsdom 29 renders <br> as display:inline, so the accessible name has no
        // space at the line break; tolerate the missing whitespace.
        name: /^Catch the\s*regression,\s*not the noise\.$/,
      }),
    ).toBeInTheDocument()
  })

  it('renders a semantic main landmark and a skip link to it', () => {
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main-content')
    expect(screen.getByRole('link', { name: 'Skip to main content' })).toHaveAttribute(
      'href',
      '#main-content',
    )
  })

  it('sends people to the quick start or to a real report', () => {
    const main = within(screen.getByRole('main'))
    for (const name of ['Get started', 'Follow the quick start']) {
      expect(main.getByRole('link', { name })).toHaveAttribute('href', '/docs/quick-start')
    }
    for (const name of ['See a real report', /Open the report$/]) {
      expect(main.getByRole('link', { name })).toHaveAttribute('href', '/sample-report/')
    }
    expect(document.body.textContent).not.toMatch(/\bTODO:/)
  })

  it('shows the sample report of a project that shares its baselines', () => {
    expect(readFileSync('public/sample-report/index.html', 'utf8')).toContain('data-remote="origin"')
  })

  it('lets you move the line between the approved page and the changed one', () => {
    const slider = screen.getByRole('slider', { name: /approved page and this change/i })
    expect(slider).toHaveValue('50')
    fireEvent.change(slider, { target: { value: '75' } })
    expect(slider).toHaveValue('75')
    expect(slider.closest<HTMLElement>('.fg-split')?.style.getPropertyValue('--seam')).toBe('75%')
    expect(screen.getByAltText(/approved checkout page .* Pay \$77\.00 button/)).toBeInTheDocument()
    expect(screen.getByAltText(/Where the Pay button was, there is only white/)).toBeInTheDocument()
  })

  it('goes from setup to approving a change in commands you can copy', () => {
    const buttons = screen.getAllByRole('button', { name: /^Copy command: / })
    expect(buttons.map((button) => button.getAttribute('aria-label')?.replace('Copy command: ', ''))).toEqual([
      `${CLI} frontguard init --ci`,
      `${CLI} frontguard init --ci`,
      `${CLI} playwright install chromium`,
      `${CLI} frontguard update-baselines --confirm-baselines`,
      'git push origin frontguard-baselines',
      `${CLI} frontguard run`,
      `${CLI} frontguard review --confirm-baselines`,
      `${CLI} frontguard init --ci`,
    ])
    for (const button of buttons) expect(button).toHaveAttribute('type', 'button')
    expect(screen.getByText(/Start your app in another terminal/)).toHaveTextContent('baseUrl')
    expect(document.body.textContent).not.toContain('frontguard run --url')
  })

  it('shows the config and the output of the sample run', () => {
    expect(screen.getByRole('button', { name: 'Copy frontguard.config.ts' })).toBeInTheDocument()
    expect(document.body.textContent).toContain(SAMPLE_CONFIG)

    const terminal = screen.getByText('frontguard run', { selector: 'figcaption *' }).closest('figure')
    for (const line of SAMPLE_RUN) {
      expect(terminal?.textContent).toContain(line.map(([text]) => text).join('').trim())
    }
    expect(terminal?.textContent).toContain(`${SAMPLE_CHANGE.percent}% of pixels changed (limit ${SAMPLE_CHANGE.limit}%)`)
    expect(terminal?.textContent).toContain(SAMPLE_CHANGE.selector)
    expect(
      screen.getByRole('heading', {
        name: `${SAMPLE_CHANGE.percent}% changed. The limit is ${SAMPLE_CHANGE.limit}%. It still failed.`,
      }),
    ).toBeInTheDocument()
  })

  it('says what the version on npm does differently, for as long as npm is behind', () => {
    const link = screen.queryByRole('link', { name: 'What is different' })
    if (!NPM_IS_BEHIND) {
      expect(link).not.toBeInTheDocument()
      return
    }
    expect(link).toHaveAttribute('href', '/docs/installation#if-you-use-the-npm-version')
    const note = link!.closest('.fg-note')
    expect(note).toHaveTextContent(`This is version ${SITE_VERSION}. npm still has ${PUBLISHED_VERSION}.`)
    expect(note).toHaveTextContent('lets a small change like this pass with a warning')
  })

  it('switches between the places to run it by click and by keyboard', () => {
    const tabs = screen.getAllByRole('tab')
    const shown = () => screen.getByRole('tabpanel')
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      'Command line',
      'GitHub Actions',
      'Playwright tests',
      'Coding agents',
    ])
    expect(shown()).toHaveAccessibleName('Command line')

    fireEvent.click(tabs[2])
    expect(shown()).toHaveAccessibleName('Playwright tests')
    expect(shown()).toHaveTextContent("import { visualTest } from '@frontguard/playwright'")

    fireEvent.keyDown(tabs[2], { key: 'ArrowRight' })
    expect(tabs[3]).toHaveFocus()
    expect(shown()).toHaveTextContent('An 8-tool MCP server')
    expect(shown()).toHaveTextContent('"FRONTGUARD_LOCAL_REPORT": "./frontguard-report/report.json"')

    fireEvent.keyDown(tabs[3], { key: 'ArrowRight' })
    expect(tabs[0]).toHaveFocus()
    fireEvent.keyDown(tabs[0], { key: 'End' })
    expect(tabs[3]).toHaveAttribute('aria-selected', 'true')
    expect(tabs.filter((tab) => tab.tabIndex === 0)).toEqual([tabs[3]])
  })

  it('gates the unvalidated Action and describes AI as optional assistance', () => {
    expect(document.body.textContent).not.toContain('ravidsrk/frontguard@v0')
    expect(screen.getByText(/packaged Action/)).toHaveTextContent('not ready for you to use yet')
    expect(
      screen.getByRole('heading', { name: 'AI can explain a change. It never decides whether the run passes.' }),
    ).toBeInTheDocument()
    expect(screen.getByText(/Leave it off, which is the default/)).toBeInTheDocument()
  })

  it('renders the numbers of the validation run, and what it did not test', () => {
    const { aggregate, repos } = VALIDATION
    const errors = repos.reduce((sum, repo) => sum + repo.recheckError, 0)
    const section = screen.getByRole('heading', { name: /What we tested, and what we haven/ }).closest('section')!
    expect(section).toHaveTextContent(
      `${aggregate.recheckPositiveCount}false alarms on the ${aggregate.recheckRouteCount} page checks that finished. We started ${aggregate.recheckRouteCount + errors}; ${errors} stopped with an error.`,
    )
    expect(within(section).getByText(`${aggregate.reposBooted} of ${aggregate.reposAttempted}`)).toBeInTheDocument()
    expect(within(section).getAllByTestId('skipped-repo')).toHaveLength(partitionRepos().skipped.length)

    const untested = within(section).getByRole('heading', { name: 'Not tested yet' }).parentElement
    for (const limit of [/real regressions/, /Mac match pictures taken on Linux/, /AI review is right/, /GitHub Action/]) {
      expect(untested).toHaveTextContent(limit)
    }
  })

  it('links to the comparison with its real size', () => {
    expect(
      screen.getByRole('link', { name: `Compare ${MATRIX.length} capabilities across ${VENDORS.length} tools` }),
    ).toHaveAttribute('href', '/comparisons')
  })

  it('reports clipboard failure honestly on home copy buttons', async () => {
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    try {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: () => Promise.reject(new Error('denied')) },
      })
      const button = screen.getByRole('button', { name: `Copy command: ${CLI} frontguard run` })
      await act(async () => {
        fireEvent.click(button)
      })
      expect(button.textContent).toBe('Copy failed')
    } finally {
      if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard)
      else Reflect.deleteProperty(navigator, 'clipboard')
    }
  })

  it('exposes privacy, terms, status, and support paths', () => {
    const footer = within(screen.getByRole('contentinfo'))
    expect(footer.getByRole('link', { name: 'Privacy' })).toHaveAttribute('href', '/privacy')
    expect(footer.getByRole('link', { name: 'Terms' })).toHaveAttribute('href', '/terms')
    expect(footer.getByRole('link', { name: 'Status' })).toHaveAttribute('href', '/status')
    expect(footer.getByRole('link', { name: 'Support' })).toHaveAttribute(
      'href',
      'https://github.com/ravidsrk/frontguard/issues',
    )
  })
})

describe('home route — SEO head', () => {
  it('sets the product SEO title, description, canonical, social tags, and JSON-LD', async () => {
    const head = await Route.options.head?.({} as never)
    const meta = head?.meta ?? []

    expect(meta).toEqual(
      expect.arrayContaining([
        { title: 'Frontguard — Catch the regression, not the noise' },
        {
          name: 'description',
          content:
            'Frontguard screenshots every page of your web app, compares it with the version you approved and fails the build when it changed. Free, MIT, for CI and tests.',
        },
        { property: 'og:url', content: 'https://frontguard.dev' },
        { name: 'twitter:card', content: 'summary_large_image' },
      ]),
    )
    expect(head?.links).toEqual(
      expect.arrayContaining([{ rel: 'canonical', href: 'https://frontguard.dev' }]),
    )

    const jsonLdEntry = meta.find((m): m is Record<string, unknown> => !!m && 'script:ld+json' in m)
    const jsonLd = jsonLdEntry?.['script:ld+json'] as {
      '@type': string
      offers: Array<{ name: string; price: string }>
    }
    expect(jsonLd['@type']).toBe('SoftwareApplication')
    expect(jsonLd.offers).toEqual(
      [expect.objectContaining({ name: 'Free CLI', price: '0' })],
    )
    expect(jsonLd).not.toHaveProperty('aggregateRating')
    expect(head?.scripts?.length).toBeGreaterThanOrEqual(2)
  })
})
