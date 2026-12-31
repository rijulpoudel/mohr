import { describe, expect, it } from 'vitest'
import { calls, installFetchMock, jsonResponse, setCsrfCookie } from '../test/testUtils'
import { parseDashboardSummary } from './dashboard'
import { fetchTransactions, updateTransaction } from './transactions'
import { ApiError } from './types'

const inflow = {
  id: 1,
  account: 1,
  category: 2,
  transaction_type: 'income',
  amount: '25.00',
  date: '2026-09-11',
  note: 'Returned jacket',
  source: 'manual',
  provider_name: '',
  is_planned: false,
  is_pending: false,
  is_pending_initial_import: false,
  is_transfer: false,
  created_at: '2026-09-11T14:52:48.008850Z',
  updated_at: '2026-09-11T14:52:48.008850Z',
}

function recent(row: unknown) {
  return parseDashboardSummary({
    total_balance: '125.00',
    current_month_income: '0.00',
    current_month_expenses: '-25.00',
    total_budgeted: '0.00',
    remaining_budget: '0.00',
    recent_transactions: [row],
  }, 200).recent_transactions
}

describe('refund classification', () => {
  it.each([null, 3])('accepts refund category %j in both transaction lists', async (id) => {
    const row = { ...inflow, refund_category: id }
    installFetchMock(() => jsonResponse([row]))
    expect(await fetchTransactions()).toEqual([row])
    expect(recent(row)).toEqual([row])
  })

  it.each([
    ['missing', {}],
    ['text', { refund_category: '3' }],
    ['zero', { refund_category: 0 }],
    ['unsafe integer', { refund_category: 9007199254740992 }],
    ['expense', { refund_category: 3, transaction_type: 'expense' }],
    ['transfer', { refund_category: 3, is_transfer: true }],
    ['planned', { refund_category: 3, is_planned: true }],
  ])('rejects a bad refund field in both lists (%s)', async (_, changes) => {
    const row = { ...inflow, ...changes }
    installFetchMock(() => jsonResponse([row]))
    await expect(fetchTransactions()).rejects.toBeInstanceOf(ApiError)
    expect(() => recent(row)).toThrow(ApiError)
  })

  it('sends an expense category to classify a refund and null to undo it', async () => {
    const mock = installFetchMock((url, init) => {
      if (url === '/api/auth/csrf/') {
        setCsrfCookie()
        return jsonResponse({ detail: 'CSRF cookie set.' })
      }
      return jsonResponse({ ...inflow, ...JSON.parse(String(init?.body)) })
    })
    const marked = await updateTransaction(1, { refund_category: 3 })
    const restored = await updateTransaction(1, { refund_category: null })
    expect(marked.refund_category).toBe(3)
    expect(restored.refund_category).toBeNull()
    expect(
      calls(mock, '/api/transactions/1/', 'PATCH').map(([, init]) =>
        JSON.parse(String(init?.body)),
      ),
    ).toEqual([{ refund_category: 3 }, { refund_category: null }])
  })
})
