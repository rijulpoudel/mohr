import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it } from 'vitest'
import { DailyForecast } from './DailyForecast'
import type { Forecast } from './forecast'

afterEach(cleanup)

const forecast: Forecast = {
  opening: 12000n, cushion: 6000n,
  days: [
    { date: '2028-02-28', balance: 12000n, items: [] },
    { date: '2028-02-29', balance: 6000n, items: [{ name: 'Power', kind: 'bill', cents: 6000n }] },
    { date: '2028-03-01', balance: 500n, items: [{ name: 'Transit', kind: 'planned', cents: 5500n }] },
    { date: '2028-03-02', balance: -1n, items: [{ name: 'Postage', kind: 'bill', cents: 501n }] },
  ],
}

it('jumps to the first cushion breach and negative day and shows the expenses behind each', async () => {
  const user = userEvent.setup()
  render(<DailyForecast forecast={forecast} purchase={0n} />)
  const slider = screen.getByRole('slider', { name: 'Forecast day' })
  expect(screen.getByText(/No charges/)).toBeVisible()
  await user.click(screen.getByRole('button', { name: /Below cushion.*Mar 1/i }))
  expect(slider).toHaveValue('2')
  expect(screen.getByText('Transit')).toBeVisible()
  await user.click(screen.getByRole('button', { name: /Below zero.*Mar 2/i }))
  expect(slider).toHaveValue('3')
  expect(slider).toHaveAttribute('aria-valuetext', expect.stringContaining('-$0.01'))
  expect(screen.getByText('Postage')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Next day' })).toBeDisabled()
  fireEvent.change(slider, { target: { value: '1' } })
  expect(screen.getByText('Power')).toBeVisible()
  await user.click(screen.getByText('Daily balances'))
  const rows = within(await screen.findByRole('table')).getAllByRole('row')
  expect(rows).toHaveLength(5)
  expect(rows[2]).toHaveTextContent(/Feb 29.*-\$60\.00.*\$60\.00/)
  expect(rows[4]).toHaveTextContent(/Mar 2.*-\$5\.01.*-\$0\.01/)
})

it('shows a same-day payday without adding a second point', () => {
  render(<DailyForecast forecast={{ ...forecast, days: forecast.days.slice(0, 1) }} purchase={0n} />)
  expect(screen.queryByRole('slider')).toBeNull()
  expect(screen.getByText(/Payday is today/)).toBeVisible()
  expect(screen.getByRole('region', { name: 'Daily balance forecast' })).toHaveTextContent('$120.00')
})

it('handles a flat forecast at the cushion and values beyond number precision', () => {
  const huge = 9007199254740993n
  const days = forecast.days.map(({ date }) => ({ date, balance: huge, items: [] }))
  const { container } = render(<DailyForecast forecast={{ opening: huge, cushion: huge, days }} purchase={0n} />)
  expect(screen.getByRole('slider')).toHaveAttribute('aria-valuetext', expect.stringContaining('$90,071,992,547,409.93'))
  expect(screen.queryByRole('button', { name: /below/i })).not.toBeInTheDocument()
  expect(container.innerHTML).not.toMatch(/NaN|Infinity/)
})
