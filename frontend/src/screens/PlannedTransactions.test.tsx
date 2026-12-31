import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Transaction } from '../api/transactions'
import {
  calls,
  deferred,
  emptyResponse,
  installFetchMock,
  jsonResponse,
  renderApp,
  setCsrfCookie,
  type FetchHandler,
} from '../test/testUtils'

const timestamps = {
  created_at: '2026-12-01T10:00:00Z',
  updated_at: '2026-12-01T10:00:00Z',
}
const payday: Transaction = {
  id: 1,
  account: 1,
  category: 1,
  transaction_type: 'income',
  amount: '850.00',
  date: '2026-12-24',
  note: 'Paycheck',
  source: 'manual',
  provider_name: '',
  is_planned: true,
  is_pending: false,
  is_pending_initial_import: false,
  is_transfer: false,
  refund_category: null,
  ...timestamps,
}
const detail = '/api/transactions/1/'
const today = '2026-12-17'

function openLedger(rows: Transaction[], mutate: FetchHandler) {
  const mock = installFetchMock((url, init) => {
    if (url === '/api/auth/me/') {
      return jsonResponse({ id: 1, email: 'student@example.com' })
    }
    if (url === '/api/auth/csrf/') {
      setCsrfCookie()
      return jsonResponse({ detail: 'CSRF cookie set.' })
    }
    if (url === '/api/accounts/') {
      return jsonResponse([{
        id: 1,
        name: 'Checking',
        account_type: 'checking',
        opening_balance: '200.00',
        current_balance: '200.00',
        sync_pending: false,
        is_archived: false,
        ...timestamps,
      }])
    }
    if (url === '/api/categories/') {
      return jsonResponse([{
        id: 1,
        name: 'Salary',
        category_type: 'income',
        is_archived: false,
        ...timestamps,
      }])
    }
    if (url === '/api/transactions/' && (init?.method ?? 'GET') === 'GET') {
      return jsonResponse(rows)
    }
    if (url.startsWith('/api/transactions/')) return mutate(url, init)
    return jsonResponse({}, 404)
  })
  renderApp('/transactions')
  return mock
}

function changeDate(input: HTMLElement, date: string) {
  fireEvent.change(input, { target: { value: date } })
}

function expectUnpostedTotals() {
  expect(screen.getByText('Money in $0.00')).toBeInTheDocument()
  expect(screen.getByText('In $0.00 · Out $0.00')).toBeInTheDocument()
}

describe('planned transactions', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 17, 12))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('explains a future date before saving and labels the plan outside settled totals', async () => {
    const user = userEvent.setup()
    const rows: Transaction[] = []
    const mock = openLedger(rows, () => {
      rows.push(payday)
      return jsonResponse(payday, 201)
    })
    await user.click(await screen.findByRole('link', { name: 'Add transaction' }))
    expect(screen.getByRole('dialog', { name: 'Add transaction' })).toBeVisible()
    await user.selectOptions(await screen.findByLabelText('New transaction type'), 'income')
    await user.selectOptions(screen.getByLabelText('New transaction account'), '1')
    await user.selectOptions(screen.getByLabelText('New transaction category'), '1')
    await user.type(screen.getByLabelText('Amount'), '850.0')
    await user.type(screen.getByLabelText('Note'), payday.note)
    const date = screen.getByLabelText('Date')
    changeDate(date, payday.date)
    expect(date).toHaveAccessibleDescription(/saved as a plan/i)
    changeDate(date, today)
    expect(date).not.toHaveAccessibleDescription(/saved as a plan/i)
    changeDate(date, payday.date)
    await user.click(screen.getByRole('button', { name: 'Create transaction' }))

    expect(await screen.findByText('Planned')).toBeVisible()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    const notice = screen.getByText(/Plan saved\./)
    expect(notice).toHaveAttribute('role', 'status')
    expect(notice).toBeVisible()
    await waitFor(() => expect(notice).toHaveFocus())
    await user.click(screen.getByRole('button', { name: 'How totals work' }))
    expect(screen.getByText(/plans stay out of totals/i)).toBeVisible()
    expectUnpostedTotals()
    const [request] = calls(mock, '/api/transactions/', 'POST')
    const body = JSON.parse(String(request[1]?.body))
    expect(body.amount).toBe('850.00')
    expect(body).not.toHaveProperty('is_planned')
  })

  it('keeps a corrected plan unposted when the user changes the date again', async () => {
    const user = userEvent.setup()
    const mock = openLedger([payday], () => jsonResponse({ ...payday, date: today }))
    await user.click(await screen.findByRole('button', { name: /^Edit plan/ }))
    const post = screen.getByRole('checkbox', { name: 'Mark as posted' })
    const date = screen.getByLabelText('Edit transaction date')
    expect(post).toBeDisabled()
    expect(post).toHaveAccessibleDescription(/actual posting date/i)
    changeDate(date, '2026-12-16')
    await user.click(post)
    expect(post).toBeChecked()
    changeDate(date, today)
    expect(post).not.toBeChecked()
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    expect(await screen.findByText('Planned')).toBeVisible()
    const [request] = calls(mock, detail, 'PATCH')
    expect(JSON.parse(String(request[1]?.body))).toEqual({ date: today })
    expectUnpostedTotals()
  })

  it.each(['2026-12-16', today])('requires explicit confirmation for a plan dated %s and counts it once', async (date) => {
    const user = userEvent.setup()
    const response = deferred<Response>()
    const row = { ...payday, date }
    const mock = openLedger([row], () => response.promise)
    await user.click(await screen.findByRole('button', { name: /^Edit plan/ }))
    expectUnpostedTotals()
    const post = screen.getByRole('checkbox', { name: 'Mark as posted' })
    expect(post).not.toBeChecked()
    expect(post).toHaveAccessibleDescription(/already imported/i)
    await user.click(post)
    await user.click(screen.getByRole('button', { name: 'Save and post' }))
    expect(post).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Export CSV' })).toBeDisabled()
    fireEvent.submit(post.closest('form')!)
    await waitFor(() => expect(calls(mock, detail, 'PATCH')).toHaveLength(1))
    const [request] = calls(mock, detail, 'PATCH')
    expect(JSON.parse(String(request[1]?.body))).toEqual({ is_planned: false })
    expectUnpostedTotals()

    await act(async () => response.resolve(jsonResponse({ ...row, is_planned: false })))
    expect(screen.getByText('Transaction posted.')).toBeVisible()
    expect(screen.queryByText('Planned')).not.toBeInTheDocument()
    expect(screen.getByText('Money in $850.00')).toBeInTheDocument()
    expect(screen.getByText('In $850.00 · Out $0.00')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Edit transaction/ })).toHaveFocus()
    expect(calls(mock, detail, 'PATCH')).toHaveLength(1)
  })

  it('sends an early posting date in one update and preserves the form on a date error', async () => {
    const user = userEvent.setup()
    const error = 'Choose a date on or before today.'
    const mock = openLedger([payday], () => jsonResponse({ date: [error] }, 400))
    await user.click(await screen.findByRole('button', { name: /^Edit plan/ }))
    const date = screen.getByLabelText('Edit transaction date')
    changeDate(date, today)
    await user.click(screen.getByRole('checkbox', { name: 'Mark as posted' }))
    await user.click(screen.getByRole('button', { name: 'Save and post' }))

    expect(await screen.findByText(error)).toBeVisible()
    expect(date).toHaveAccessibleDescription(error)
    expect(date).toHaveValue(today)
    const [request] = calls(mock, detail, 'PATCH')
    expect(JSON.parse(String(request[1]?.body))).toEqual({ date: today, is_planned: false })
    expectUnpostedTotals()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByText('Dec 24')).toHaveAttribute('datetime', payday.date)
    expect(screen.getByText('Planned')).toBeVisible()
  })

  it('preserves the transfer flag and planned state when editing a note', async () => {
    const user = userEvent.setup()
    const row = { ...payday, date: today, is_transfer: true }
    const mock = openLedger([row], () => jsonResponse({ ...row, note: 'Savings' }))
    await user.click(await screen.findByRole('button', { name: /^Edit plan/ }))
    expect(screen.getByLabelText('Mark as transfer or card payment')).toBeChecked()
    const note = screen.getByLabelText('Edit transaction note')
    await user.clear(note)
    await user.type(note, 'Savings')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText('Planned')).toBeVisible()
    expect(screen.getByText('Transfer')).toBeVisible()
    expectUnpostedTotals()
    const [request] = calls(mock, detail, 'PATCH')
    expect(JSON.parse(String(request[1]?.body))).toEqual({ note: 'Savings' })
  })

  it('keeps a pending bank entry separate from a manual plan', async () => {
    const user = userEvent.setup()
    openLedger(
      [{ ...payday, source: 'plaid', is_planned: false, is_pending: true }],
      () => jsonResponse({}, 400),
    )
    expect(await screen.findByText('Pending')).toBeVisible()
    expect(screen.queryByText('Planned')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /^Edit transaction/ }))
    expect(screen.queryByLabelText('Mark as posted')).not.toBeInTheDocument()
    expect(screen.queryByText(/saved as a plan/i)).not.toBeInTheDocument()
    expectUnpostedTotals()
  })

  it('warns before moving a posted entry to the future and allows deleting the plan', async () => {
    const user = userEvent.setup()
    const row = { ...payday, date: today, is_planned: false }
    const mock = openLedger([row], (_url, init) =>
      init?.method === 'DELETE' ? emptyResponse() : jsonResponse(payday),
    )
    await user.click(await screen.findByRole('button', { name: /^Edit transaction/ }))
    expect(screen.queryByLabelText('Mark as posted')).not.toBeInTheDocument()
    const date = screen.getByLabelText('Edit transaction date')
    changeDate(date, payday.date)
    expect(date).toHaveAccessibleDescription(/saved as a plan/i)
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText('Planned')).toBeVisible()
    expectUnpostedTotals()
    await user.click(screen.getByRole('button', { name: /^Delete plan/ }))
    expect(screen.getByText('Planned')).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Delete transaction' }))
    expect(await screen.findByText('Transaction deleted.')).toBeVisible()
    expect(calls(mock, detail, 'DELETE')).toHaveLength(1)
    expect(screen.queryByText('Planned')).not.toBeInTheDocument()
  })
})
