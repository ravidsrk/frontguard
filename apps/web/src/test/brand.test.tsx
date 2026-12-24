import fs from 'node:fs'
import path from 'node:path'
import { act, fireEvent, screen, within } from '@testing-library/react'
import siteCss from '../styles.css?raw'
import { renderAt } from './render-at'

const PUBLIC = path.resolve(process.cwd(), 'public')

describe('/brand', () => {
  it('offers the logo as files that exist', async () => {
    await renderAt('/brand')
    const downloads = screen
      .getAllByRole('link')
      .filter((link) => link.hasAttribute('download'))
      .map((link) => link.getAttribute('href')!)
    expect(downloads).toEqual([
      '/logo/frontguard-logo.svg',
      '/logo/frontguard-logo-dark.svg',
      '/logo/frontguard-mark.svg',
      '/logo/frontguard-mark-dark.svg',
      '/logo.png',
    ])
    for (const file of downloads) {
      expect(fs.existsSync(path.join(PUBLIC, file)), file).toBe(true)
    }
    for (const logo of screen.getAllByRole('img')) {
      expect(downloads).toContain(logo.getAttribute('src'))
    }
  })

  it('names the colors the site really uses, and copies them', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    try {
      await renderAt('/brand')
      const colors = screen.getAllByRole('button', { name: /^Copy #/ })
      expect(colors).toHaveLength(11)
      const tokens = siteCss.match(/tokens: copied[\s\S]*?end of tokens/)?.[0]
      for (const color of colors) expect(tokens).toContain(color.textContent)
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Copy #e8862e' }))
      })
      expect(writeText).toHaveBeenCalledWith('#e8862e')
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard')
    }
  })

  it('shows both typefaces with real text', async () => {
    await renderAt('/brand')
    const type = within(screen.getByRole('heading', { level: 2, name: 'Type' }).closest('section')!)
    expect(type.getByText('Catch the regression, not the noise.')).toBeInTheDocument()
    expect(type.getByRole('link', { name: 'Archivo' })).toBeInTheDocument()
    expect(type.getByRole('link', { name: 'JetBrains Mono' })).toBeInTheDocument()
  })
})
