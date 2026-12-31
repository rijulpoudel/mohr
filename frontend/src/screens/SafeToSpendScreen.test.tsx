import { act, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { reportingDate } from '../format/reporting'
import { addDays } from '../planning/calendar'
import type { PlanningData } from '../planning/types'
import { installFetchMock, jsonResponse, renderApp, requestLog, setCsrfCookie } from '../test/testUtils'

const today = reportingDate()
const date = addDays(today, 7)

function data(): PlanningData {
  return {
    accounts: [{ id: 2, name: 'Main', current_balance: '200.00', is_archived: false,
      sync_status: 'manual', last_synced_at: null, account_type: 'checking' }],
    bills: [{ id: 1, kind: 'bill', name: 'Transit', start_date: date, amount: '50.00',
      frequency: 'monthly', next_index: 0, account: 2, paused: false }],
    plan: { account: 2, payday: date, essentials: '25.00', other: '10.00', cushion: '35.00' },
    expenses: [], payments: [],
  }
}

function start(ledger: PlanningData, guest = false) {
  const fetch = installFetchMock((url, init) => {
    if (url === '/api/auth/me/') return guest ? jsonResponse({}, 401) : jsonResponse({ id: 1, email: 'test@example.com' })
    if (url === '/api/auth/csrf/') {
      setCsrfCookie()
      return jsonResponse({})
    }
    if (url === '/api/planning/') return jsonResponse(ledger)
    if (url === '/api/planning/plan/' && init?.method === 'PUT') {
      ledger.plan = JSON.parse(String(init.body))
      return jsonResponse(ledger.plan)
    }
    if (url === '/api/planning/plan/' && init?.method === 'DELETE') {
      expect(JSON.parse(String(init.body))).toEqual({ account: ledger.plan?.account })
      ledger.plan = null
      return new Response(null, { status: 204 })
    }
    return jsonResponse({}, 404)
  })
  renderApp('/safe-to-spend')
  return { user: userEvent.setup(), fetch }
}

const button = (name: string) => screen.findByRole('button', { name })
const estimateCard = () => within(screen.getByRole('region', { name: 'Before payday' }))
const forecastName = { name: 'Daily balance forecast' }

it('keeps daily balances behind the review and previews a purchase without changing the plan', async () => {
  const { user, fetch } = start(data())
  const confirm = await button('Confirm and calculate')
  expect(screen.queryByRole('region', forecastName)).toBeNull()
  await user.click(confirm)
  const forecast = within(await screen.findByRole('region', forecastName))
  const slider = forecast.getByRole('slider', { name: 'Forecast day' })
  expect(slider).toHaveAttribute('aria-valuetext', expect.stringContaining('$186.87'))
  await user.click(forecast.getByRole('button', { name: 'Payday' }))
  expect(slider).toHaveAttribute('aria-valuetext', expect.stringContaining('$115.00'))
  expect(forecast.getByText('Transit')).toBeVisible()
  const input = screen.getByLabelText('Purchase amount')
  await user.type(input, '81')
  expect(slider).toHaveAttribute('aria-valuetext', expect.stringContaining('$34.00'))
  expect(forecast.getByRole('button', { name: /below cushion/i })).toBeVisible()
  expect(estimateCard().getByText('$80.00')).toBeVisible()
  await user.clear(input)
  expect(slider).toHaveAttribute('aria-valuetext', expect.stringContaining('$115.00'))
  await user.type(input, '1.235')
  expect(slider).toHaveAttribute('aria-valuetext', expect.stringContaining('$115.00'))
  expect(requestLog(fetch).every(entry => entry.startsWith('GET '))).toBe(true)
  await user.click(await button('Edit plan'))
  expect(screen.queryByRole('region', forecastName)).toBeNull()
})

it('keeps signed-out visitors out of planning data', async () => {
  const { fetch } = start(data(), true)
  expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument()
  expect(requestLog(fetch)).not.toContain('GET /api/planning/')
})

it('explains a newly posted bill and keeps spending room unchanged after a fresh review', async () => {
  const ledger = data()
  ledger.bills[0].start_date = today
  const { user } = start(ledger)
  const confirm = await button('Confirm and calculate')
  ledger.accounts[0].current_balance = '150.00'
  ledger.payments = [{
    bill: 1, transaction: 77, index: 0, date: today, due_date: today,
    amount: '50.00', name: 'Transit', ignored: false,
  }]
  await user.click(confirm)
  expect(await screen.findByText(/already in your posted balance/i)).toBeVisible()
  expect(screen.getByText(/No scheduled bills/)).toBeVisible()
  expect(screen.queryByText('$80.00')).not.toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Review matched payments' })).toHaveAttribute('href', '/bills#matched-payments')
  await user.click(await button('Confirm and calculate'))
  expect(await estimateCard().findByText('$80.00')).toBeInTheDocument()
})

it('shows the breakdown, requires fresh review and previews a purchase without a write', async () => {
  const { user, fetch } = start(data())
  const confirm = await button('Confirm and calculate')
  expect(screen.queryByText('$80.00')).not.toBeInTheDocument()
  await user.click(confirm)
  expect(await estimateCard().findByText('$80.00')).toBeInTheDocument()
  expect(screen.getByText('Projected checking').nextElementSibling).toHaveTextContent('$115.00')
  await user.type(screen.getByLabelText('Purchase amount'), '125')
  expect(screen.getByText(/\$10.00.*short/i)).toBeInTheDocument()
  expect(requestLog(fetch).every(entry => entry.startsWith('GET '))).toBe(true)
})

it('picks up new payments when returning to the plan without discarding an open form', async () => {
  const ledger = data()
  ledger.bills[0].start_date = today
  const { user } = start(ledger)
  await button('Confirm and calculate')
  ledger.accounts[0].current_balance = '150.00'
  ledger.payments = [{
    bill: 1, transaction: 77, index: 0, date: today, due_date: today,
    amount: '50.00', name: 'Transit', ignored: false,
  }]
  act(() => document.dispatchEvent(new Event('visibilitychange')))
  expect(await screen.findByText(/already in your posted balance/i)).toBeVisible()
  await user.click(await button('Edit plan'))
  const field = await screen.findByLabelText('Next payday')
  act(() => document.dispatchEvent(new Event('visibilitychange')))
  expect(field).toBeVisible()
})

it('refuses to confirm a changed balance until it has been reviewed again', async () => {
  const ledger = data()
  const { user } = start(ledger)
  const confirm = await button('Confirm and calculate')
  ledger.accounts[0].current_balance = '150.00'
  await user.click(confirm)
  await screen.findByText('$150.00')
  expect(screen.queryByText('$80.00')).not.toBeInTheDocument()
  expect(screen.queryByText('$30.00')).not.toBeInTheDocument()
  await user.click(await button('Confirm and calculate'))
  expect(await estimateCard().findByText('$30.00')).toBeInTheDocument()
})

it('requires an overlap decision and counts a matched hold and bill once', async () => {
  const ledger = data()
  ledger.expenses.push({ id: 4, status: 'pending', date: today, amount: '55.00', note: 'Transit', account: 2 })
  const { user } = start(ledger)
  const match = await screen.findByRole('combobox', { name: /Match Transit/ })
  expect(screen.queryByRole('region', forecastName)).toBeNull()
  expect(screen.queryByRole('button', { name: 'Confirm and calculate' })).not.toBeInTheDocument()
  await user.selectOptions(match, 'bill-1-' + date)
  await user.click(await button('Confirm and calculate'))
  expect(await estimateCard().findByText('$75.00')).toBeInTheDocument()
  const forecast = within(screen.getByRole('region', forecastName))
  expect(forecast.getByText('Transit')).toBeVisible()
  expect(forecast.getByText(/Bill · Matched/)).toBeVisible()
  await user.selectOptions(match, 'separate')
  expect(screen.queryByRole('region', forecastName)).toBeNull()
})

it('explains stale data and never shows the estimate', async () => {
  const ledger = data()
  ledger.accounts[0].sync_status = 'stale'
  start(ledger)
  expect(await screen.findByText(/successful sync/)).toBeInTheDocument()
  expect(screen.queryByText('$80.00')).not.toBeInTheDocument()
  expect(screen.queryByLabelText('Purchase amount')).not.toBeInTheDocument()
  expect(screen.queryByRole('region', forecastName)).toBeNull()
})

it('does not mistake an incomplete bank import for a zero balance or a manual account', async () => {
  const ledger = data()
  Object.assign(ledger.accounts[0], { sync_status: 'importing', current_balance: '0.00' })
  const { user } = start(ledger)
  expect(await screen.findByText(/finish importing/)).toBeInTheDocument()
  expect(screen.queryByText(/Manual ledger|\$0\.00/)).not.toBeInTheDocument()
  await user.click(await button('Edit plan'))
  expect(screen.getByRole('option', { name: /Main/ })).toHaveTextContent(/Importing/)
})

it('expires a confirmation when the local reporting day changes', async () => {
  const stamp = new Date()
  stamp.setHours(23, 59, 55, 0)
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(stamp)
    const { user } = start(data())
    await user.click(await button('Confirm and calculate'))
    expect(await estimateCard().findByText('$80.00')).toBeInTheDocument()
    vi.setSystemTime(stamp.getTime() + 10_000)
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(screen.queryByText('$80.00')).not.toBeInTheDocument()
    expect(screen.queryByRole('region', forecastName)).toBeNull()
  } finally {
    vi.useRealTimers()
  }
})

it('sets up and removes a plan, keeping saved bills separate', async () => {
  const ledger = data()
  ledger.plan = null
  const { user, fetch } = start(ledger)
  await user.type(await screen.findByLabelText('Next payday'), date)
  await user.click(await button('Save plan'))
  await button('Confirm and calculate')
  expect(ledger.plan).toMatchObject({ account: 2, payday: date, essentials: '0.00' })
  await user.click(await button('Edit plan'))
  await user.click(await button('Remove plan'))
  await user.click(await button('Confirm removal'))
  await button('Save plan')
  expect(requestLog(fetch)).toContain('DELETE /api/planning/plan/')
  expect(ledger.bills).toHaveLength(1)
})
