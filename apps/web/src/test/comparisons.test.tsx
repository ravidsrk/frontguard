import { fireEvent, screen, within } from '@testing-library/react'
import { MATRIX, MATRIX_GROUPS, TOOLS, VENDORS } from '../routes/comparisons/-data'
import { renderAt } from './render-at'

const MARKS: Record<string, string> = { '✓': 'Yes', '◐': 'Partly', '✕': 'No' }

describe('/comparisons', () => {
  it('compares six tools in fifteen rows, with the value from the data in every cell', async () => {
    await renderAt('/comparisons')
    expect(
      screen.getByRole('heading', { level: 1, name: /frontguard vs\. everyone else/i }),
    ).toBeInTheDocument()
    expect(VENDORS).toHaveLength(6)
    expect(MATRIX).toHaveLength(15)

    const table = within(screen.getByRole('table'))
    expect(table.getAllByRole('columnheader').map((header) => header.textContent)).toEqual([...VENDORS])
    for (const { capability, cells } of MATRIX) {
      const row = table.getByRole('rowheader', { name: capability }).closest('tr')!
      expect(within(row).getAllByRole('cell').map((cell) => {
        const mark = within(cell).queryByRole('img')?.getAttribute('aria-label')
        return [mark, cell.textContent].filter(Boolean).join(' ')
      })).toEqual(
        cells.map((value) => {
          const mark = MARKS[value[0]]
          return mark ? `${mark} ${value.slice(1).trim()}`.trim() : value
        }),
      )
    }
    for (const group of MATRIX_GROUPS) {
      expect(table.getByText(group.name)).toHaveAttribute('scope', 'rowgroup')
    }
  })

  it('puts the tool you pick next to Frontguard on a phone', async () => {
    await renderAt('/comparisons')
    const picked = () =>
      screen
        .getAllByRole('columnheader')
        .filter((header) => header.className === 'fg-matrix-picked')
        .map((header) => header.textContent)
    const select = screen.getByRole('combobox', { name: 'Compare Frontguard with' })
    expect(within(select).getAllByRole('option').map((option) => option.textContent)).toEqual(VENDORS.slice(1))
    expect(picked()).toEqual(['Percy'])
    fireEvent.change(select, { target: { value: String(VENDORS.indexOf('Argos')) } })
    expect(picked()).toEqual(['Argos'])
  })

  it('says when to choose each of the other tools, and links to more', async () => {
    await renderAt('/comparisons')
    const choices = screen.getAllByRole('article')
    expect(choices).toHaveLength(VENDORS.length - 1)
    for (const [i, tool] of TOOLS.entries()) {
      expect(VENDORS).toContain(tool.name)
      expect(within(choices[i]).getByRole('heading', { level: 3, name: tool.name })).toBeInTheDocument()
      expect(choices[i]).toHaveTextContent(tool.chooseThem)
      expect(choices[i]).toHaveTextContent(tool.chooseUs)
      expect(within(choices[i]).getByRole('link', { name: tool.link.label })).toHaveAttribute(
        'href',
        `/docs/${tool.link.doc}`,
      )
    }
    expect(choices.at(-1)).toHaveTextContent('nobody works on it any more')
  })

  it('links the facts to docs/research.md and says when they were checked', async () => {
    await renderAt('/comparisons')
    const link = screen.getByRole('link', { name: 'docs/research.md' })
    expect(link).toHaveAttribute('href', expect.stringContaining('/blob/main/docs/research.md'))
    expect(link.parentElement).toHaveTextContent('Checked in June 2026')
  })

  it('describes explicit baseline acceptance', async () => {
    const { container } = await renderAt('/comparisons')
    expect(container.textContent).toContain('look at the screenshots, then accept them with one command')
    expect(container.textContent).not.toContain('you have baselines in one run')
  })
})
