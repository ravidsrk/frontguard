import { screen, within } from '@testing-library/react'
import { Route } from '../routes/pricing'
import { renderAt } from './render-at'

function planned(heading: string) {
  return within(screen.getByRole('heading', { level: 3, name: heading }).parentElement!)
}

describe('/pricing', () => {
  it('has one price, for what you can use today', async () => {
    await renderAt('/pricing')
    expect(screen.getByRole('heading', { level: 1, name: 'Frontguard is free.' })).toBeInTheDocument()
    expect(screen.getByRole('main').textContent?.match(/\$\d+(\.\d+)?/g)).toEqual(['$0'])
    expect(screen.queryByText(/most popular/i)).not.toBeInTheDocument()
  })

  it('starts with the quick start and a report, not with a form', async () => {
    await renderAt('/pricing')
    const main = within(screen.getByRole('main'))
    expect(main.getByRole('link', { name: 'Get started' })).toHaveAttribute('href', '/docs/quick-start')
    expect(main.getByRole('link', { name: 'See a real report' })).toHaveAttribute(
      'href',
      '/sample-report/index.html',
    )
  })

  it('says that the hosted plans are not for sale, and how to hear about them', async () => {
    await renderAt('/pricing')
    expect(screen.getByText(/You cannot buy either one yet/)).toBeInTheDocument()
    expect(planned('Hosted version').getByRole('link', { name: 'Join the waitlist' })).toHaveAttribute(
      'href',
      'mailto:hello@frontguard.dev?subject=Pro%20waitlist',
    )
    expect(planned('For larger teams').getByRole('link', { name: 'Talk to us' })).toHaveAttribute(
      'href',
      'mailto:hello@frontguard.dev?subject=Enterprise%20Frontguard',
    )
  })

  it('compares today with the hosted version in nine rows', async () => {
    await renderAt('/pricing')
    const table = screen.getByRole('table')
    expect(within(table).getAllByRole('columnheader').map((header) => header.textContent)).toEqual([
      'Today, free',
      'Hosted, planned',
    ])
    expect(within(table).getAllByRole('rowheader')).toHaveLength(9)
    expect(within(table).getByRole('row', { name: /^Watching a live site/ })).toHaveTextContent(
      'On a schedule you set upOn a schedule we run',
    )
  })

  it('answers the same eight questions on the page and for search engines', async () => {
    const { container } = await renderAt('/pricing')
    const asked = [...container.querySelectorAll('.fg-questions dt')].map((term) => term.textContent)
    expect(asked).toHaveLength(8)

    const head = await Route.options.head?.({} as never)
    const faq = JSON.parse(String(head?.scripts?.[0]?.children)) as {
      mainEntity: { name: string; acceptedAnswer: { text: string } }[]
    }
    expect(faq.mainEntity.map((question) => question.name)).toEqual(asked)
    for (const { acceptedAnswer } of faq.mainEntity) {
      expect(container.textContent).toContain(acceptedAnswer.text)
    }
  })
})
