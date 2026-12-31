import { describe, expect, it } from 'vitest'
import { parseCashFlowSummary } from '../api/cashFlow'
import type { Transaction } from '../api/transactions'
import { parseDashboardSummary } from '../api/dashboard'
import type { DemoLedger } from './model'
import {
  demoAccounts, demoBudgets, demoCashFlow, demoDashboard, demoTransactions, demoTrend,
} from './reports'
import { seedDemo } from './seed'

const stamp = { created_at: '2026-01-10T00:00:00Z', updated_at: '2026-01-10T00:00:00Z' }

function entry(id: number, patch: Partial<Transaction> = {}): Transaction {
  return {
    ...stamp, id, account: 1, category: 1, amount: '2.05', note: 'Lunch',
    date: '2026-01-06', transaction_type: 'expense', source: 'manual', provider_name: '',
    is_transfer: false, refund_category: null, is_planned: false, is_pending: false,
    is_pending_initial_import: false, ...patch,
  }
}

function ledger(): DemoLedger {
  return {
    accounts: [
      { ...stamp, id: 1, name: 'Current', account_type: 'checking', is_archived: false, sync_pending: false, opening_balance: '10.00' },
      { ...stamp, id: 2, name: 'Old', account_type: 'cash', is_archived: true, sync_pending: false, opening_balance: '30.00' },
    ],
    categories: [
      { ...stamp, id: 1, name: 'Food', category_type: 'expense', is_archived: true },
      { ...stamp, id: 2, name: 'Credits', category_type: 'income', is_archived: false },
      { ...stamp, id: 3, name: 'Bus', category_type: 'expense', is_archived: false },
    ],
    transactions: [
      entry(1),
      entry(2, { transaction_type: 'income', category: 2, amount: '3.10', refund_category: 1, note: 'Lunch refund' }),
      entry(3, { account: 2, transaction_type: 'income', category: 2, amount: '40.00' }),
      entry(4, { is_transfer: true, amount: '9.99' }),
      entry(5, { date: '2025-12-15', amount: '0.01' }),
      entry(6, { is_planned: true }),
      entry(7, { is_pending: true }),
      entry(8, { is_pending_initial_import: true }),
    ],
    budgets: [
      { ...stamp, id: 1, month: '2025-12-01', category: 1, budgeted: '0.01' },
      { ...stamp, id: 2, month: '2026-01-01', category: 1, budgeted: '4.00' },
    ],
  }
}

describe('demo reports', () => {
  it('returns matching dashboard, trend and cash flow values for the sample ledger', () => {
    const data = seedDemo('2026-12-31')
    const summary = parseDashboardSummary(demoDashboard(data, '2026-12'), 200)
    expect(summary).toMatchObject({
      total_balance: '23980.68', current_month_income: '6481.75', current_month_expenses: '3250.68',
      total_budgeted: '3950.00', remaining_budget: '1009.62',
    })
    expect(summary.recent_transactions[0].note).toBe('Juniper Market')
    const totals = { month: '2026-12', income: '6481.75', expenses: '3250.68', transaction_count: 30 }
    expect(demoTrend(data, '2026-12').at(-1)).toEqual(totals)
    const cash = parseCashFlowSummary(demoCashFlow(data, '2026-12'), 200, '2026-12')
    expect(cash).toMatchObject({ ...totals, net: '3231.07' })
  })

  it('moves transfers in balances only, excludes archived balances, and retains posted history', () => {
    const data = ledger()
    expect(demoAccounts(data).map((a) => a.current_balance)).toEqual(['1.05', '70.00'])
    const summary = parseDashboardSummary(demoDashboard(data, '2026-01'), 200)
    expect(summary).toMatchObject({
      total_balance: '1.05', current_month_income: '40.00', current_month_expenses: '-1.05',
      total_budgeted: '4.00', remaining_budget: '5.05',
    })
    expect(summary.recent_transactions.map((t) => t.id)).toEqual([4, 3, 2, 1, 5])
  })

  it('counts refunds as negative spending, sorts category totals, and recomputes after edits', () => {
    const data = ledger()
    data.transactions.push(entry(9, { category: 3, amount: '1.04' }))
    expect(demoCashFlow(data, '2026-01')).toEqual({
      month: '2026-01', income: '40.00', expenses: '-0.01', net: '40.01', transaction_count: 4,
      income_categories: [{ category_id: 2, category_name: 'Credits', amount: '40.00', transaction_count: 1 }],
      expense_categories: [
        { category_id: 3, category_name: 'Bus', amount: '1.04', transaction_count: 1 },
        { category_id: 1, category_name: 'Food', amount: '-1.05', transaction_count: 2 },
      ],
    })
    expect(demoBudgets(data)).toMatchObject([
      { id: 2, spent: '-1.05', remaining: '5.05' },
      { id: 1, spent: '0.01', remaining: '0.00' },
    ])
    data.transactions[0].amount = '12.03'
    expect(demoBudgets(data)[0]).toMatchObject({ spent: '8.93', remaining: '-4.93' })
    expect(demoDashboard(data, '2026-01').recent_transactions).toHaveLength(5)
  })

  it('keeps plans visible and applies direction, refund category, dates and case-insensitive search together', () => {
    const data = ledger()
    const filters = new URLSearchParams({
      account: '1', category: '1', transaction_type: 'income', search: 'REFUND',
      start_date: '2026-01-06', end_date: '2026-01-06',
    })
    expect(demoTransactions(data, filters).map((t) => t.id)).toEqual([2])
    filters.set('category', '2')
    expect(demoTransactions(data, filters)).toEqual([])
    expect(demoTransactions(data, new URLSearchParams()).map((t) => t.id)).toEqual([8, 7, 6, 4, 3, 2, 1, 5])
    expect(data.transactions[0].id).toBe(1)
  })

  it('fills empty months across years and stops at January 0001', () => {
    const data = ledger()
    const trend = demoTrend(data, '2026-02')
    expect(trend.map((row) => row.month)).toEqual(['2025-09', '2025-10', '2025-11', '2025-12', '2026-01', '2026-02'])
    expect(trend.slice(-3)).toEqual([
      { month: '2025-12', income: '0.00', expenses: '0.01', transaction_count: 1 },
      { month: '2026-01', income: '40.00', expenses: '-1.05', transaction_count: 3 },
      { month: '2026-02', income: '0.00', expenses: '0.00', transaction_count: 0 },
    ])
    expect(demoTrend(data, '0001-02').map((row) => row.month)).toEqual(['0001-01', '0001-02'])
  })
})
