import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { renderApp } from '../test/testUtils'
import { apiFetch } from '../api/client'
import { fetchBudgets, updateBudget } from '../api/budgets'
import { fetchCashFlowSummary } from '../api/cashFlow'
import { fetchDashboardSummary } from '../api/dashboard'
import { createTransaction, deleteTransaction } from '../api/transactions'
import { reportingDate } from '../format/reporting'

vi.mock('./mode', () => ({ demoDocument: true }))

it('opens the sample dashboard and keeps in-app links in the demo', async () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const user = userEvent.setup()
  renderApp('/demo')
  expect(await screen.findByText('$23,980.68')).toBeInTheDocument()
  expect(await screen.findByRole('link', { name: 'View upcoming bills' })).toHaveAttribute('href', '/demo/bills')
  const preview = screen.getByRole('link', { name: 'Check safe to spend' })
  expect(preview).toHaveAttribute('href', '/demo/safe-to-spend')
  expect(await screen.findByText('$932.82')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Reset demo' })).toBeInTheDocument()
  for (const [name, href] of [
    ['Exit demo', '/'], ['Create account', '/register'], ['Sign in', '/login'],
    ['Transactions', '/demo/transactions'], ['Dashboard', '/demo'],
  ]) {
    expect(screen.getByRole('link', { name })).toHaveAttribute('href', href)
  }
  expect(screen.queryByText('Download data')).not.toBeInTheDocument()
  expect(screen.queryByText('demo@mohr.example')).not.toBeInTheDocument()
  await user.click(screen.getByRole('link', { name: 'Transactions' }))
  expect(await screen.findByText('103 transactions shown')).toBeInTheDocument()
  expect(fetch).not.toHaveBeenCalled()
})

it('recalculates reports after edits without a CSRF cookie or a network request', async () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const date = reportingDate()
  const month = date.slice(0, 7)
  const purchase = {
    date, account: 1, category: 2, transaction_type: 'expense' as const,
    amount: '5.00', note: 'Coffee',
  }
  const budgets = await fetchBudgets()
  const food = budgets.find(row => row.category === purchase.category && row.month === month + '-01')!
  const entry = await createTransaction(purchase)
  expect(await fetchDashboardSummary()).toMatchObject({
    total_balance: '23975.68', remaining_budget: '1004.62', reporting_month: month,
  })
  expect(await fetchCashFlowSummary(month)).toMatchObject({ expenses: '3255.68' })
  await updateBudget(food.id, { budgeted: '600.00' })
  expect((await fetchDashboardSummary()).remaining_budget).toBe('1054.62')

  await deleteTransaction(entry.id)
  await updateBudget(food.id, { budgeted: food.budgeted })
  await expect(createTransaction({ ...purchase, amount: '0.00' })).rejects.toMatchObject({
    status: 400, fieldErrors: { amount: expect.any(Array) },
  })
  expect(await fetchDashboardSummary()).toMatchObject({
    total_balance: '23980.68', remaining_budget: '1009.62',
  })
  expect(fetch).not.toHaveBeenCalled()
})

it('rejects malformed, unsupported and cancelled writes without changing the ledger', async () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const original = await apiFetch('/api/transactions/')
  await expect(apiFetch('/api/transactions/', { method: 'POST', body: '{' }))
    .rejects.toMatchObject({ status: 400 })
  await expect(apiFetch('/api/transactions/', { method: 'DELETE' }))
    .rejects.toMatchObject({ status: 405 })
  const controller = new AbortController()
  const request = apiFetch('/api/transactions/1/', { method: 'DELETE', signal: controller.signal })
  controller.abort()
  await expect(request).rejects.toMatchObject({ status: null })
  expect(await apiFetch('/api/transactions/')).toEqual(original)
  expect(fetch).not.toHaveBeenCalled()
})

it('never follows a bank return or sends an unhandled request to a live session', async () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  renderApp('/demo/connections?oauth_state_id=return')
  expect(await screen.findByText('No bank connections yet')).toBeInTheDocument()
  expect(window.location.pathname).toBe('/demo/connections')
  expect(screen.queryByRole('button', { name: 'Connect a bank' })).not.toBeInTheDocument()
  await expect(apiFetch('/api/auth/logout/', { method: 'POST' })).rejects.toMatchObject({ status: 404 })
  await expect(apiFetch('/api/auth/export/')).rejects.toMatchObject({ status: 404 })
  expect(fetch).not.toHaveBeenCalled()
})
