import { screen, within } from '@testing-library/react'
import { NPM_IS_BEHIND, PUBLISHED_VERSION, SITE_VERSION } from '../lib/release'
import { RELEASES } from '../routes/changelog/-releases'
import { renderAt } from './render-at'

const release = (version: string) => within(screen.getByRole('article', { name: version }))

describe('/changelog', () => {
  it('lists every version, newest first', async () => {
    await renderAt('/changelog')
    const versions = ['0.3.0', '0.2.2', '0.2.1', '0.2.0', '0.1.0']
    expect(RELEASES.map(({ version }) => version)).toEqual(versions)
    expect(RELEASES[0].version).toBe(SITE_VERSION)
    expect(
      screen.getAllByRole('article').map((article) => within(article).getByRole('heading', { level: 2 }).textContent),
    ).toEqual(versions)
  })

  it('says which version npm has', async () => {
    await renderAt('/changelog')
    expect(release(PUBLISHED_VERSION).getByText('Latest on npm')).toBeInTheDocument()
    expect(screen.queryAllByText('Not on npm yet')).toHaveLength(NPM_IS_BEHIND ? 1 : 0)
    if (NPM_IS_BEHIND) expect(release(SITE_VERSION).getByText('Not on npm yet')).toBeInTheDocument()
  })

  it('gives every published version its date', async () => {
    await renderAt('/changelog')
    for (const [version, date, text] of [
      ['0.2.2', '2026-06-21', 'June 21, 2026'],
      ['0.2.1', '2026-06-20', 'June 20, 2026'],
      ['0.2.0', '2026-06-17', 'June 17, 2026'],
      ['0.1.0', '2026-01-01', 'January 1, 2026'],
    ]) {
      const time = release(version).getByText(text)
      expect(time.tagName).toBe('TIME')
      expect(time).toHaveAttribute('datetime', date)
    }
    expect(RELEASES[0].date === undefined).toBe(NPM_IS_BEHIND)
  })

  it('starts the newest version with what to do before you upgrade', async () => {
    await renderAt('/changelog')
    const groups = release('0.3.0').getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)
    expect(groups).toEqual(['Before you upgrade', 'Added', 'Changed', 'Fixed'])
    expect(release('0.2.1').getByRole('heading', { name: 'Security' })).toBeInTheDocument()
  })

  it('shows names between backticks as code', async () => {
    const { container } = await renderAt('/changelog')
    expect(release('0.3.0').getByText('frontguard review').tagName).toBe('CODE')
    expect(container.textContent).not.toContain('`')
  })
})
