import { describe, expect, it } from 'vitest'
import type { DemoLedger } from './model'
import { writeTransaction } from './transactions'

const today = '2026-12-31'
const future = '2027-01-04'
const expense = { account: 1, category: 2, transaction_type: 'expense', date: today, amount: '4.5' }
const income = { ...expense, category: 3, transaction_type: 'income' }

function sample(): DemoLedger {
  const at = '2026-12-01T00:00:00Z'
  const common = { is_archived: false, created_at: at, updated_at: at }
  return {
    accounts: [{
      ...common, id: 1, name: 'Cash', account_type: 'cash', opening_balance: '0.00', sync_pending: false,
    }],
    categories: [
      { ...common, id: 2, name: 'Food', category_type: 'expense' },
      { ...common, id: 3, name: 'Other', category_type: 'income' },
    ],
    transactions: [],
    budgets: [],
  }
}

describe('manual demo transactions', () => {
  it('creates an independent manual row, edits the amount and removes the row', () => {
    const ledger = sample()
    const original = writeTransaction(ledger, 'POST', null, {
      ...expense, note: '  Tea  ', id: 999, source: 'plaid',
    }, today)
    expect(original).toMatchObject({
      id: 1, amount: '4.50', note: 'Tea', source: 'manual', is_planned: false, refund_category: null,
    })
    writeTransaction(ledger, 'PATCH', 1, { amount: '12', is_transfer: true }, today)
    expect(ledger.transactions).toEqual([
      { ...original, amount: '12.00', is_transfer: true, updated_at: expect.any(String) },
    ])
    expect(writeTransaction(ledger, 'DELETE', 1, {}, today)).toBeNull()
    expect(ledger.transactions).toHaveLength(0)
    expect(() => writeTransaction(ledger, 'PATCH', 1, { note: 'Late' }, today))
      .toThrow(expect.objectContaining({ status: 404 }))
  })

  it('keeps plans unposted until explicit confirmation, even when due or rescheduled', () => {
    const ledger = sample()
    const plan = writeTransaction(ledger, 'POST', null, { ...income, date: future }, today)
    expect(plan?.is_planned).toBe(true)
    expect(() => writeTransaction(ledger, 'PATCH', 1, { is_planned: false }, today))
      .toThrow(expect.objectContaining({ field: 'date' }))
    expect(writeTransaction(ledger, 'PATCH', 1, { note: 'Payday' }, future)?.is_planned).toBe(true)
    expect(writeTransaction(ledger, 'PATCH', 1, { date: today }, today)?.is_planned).toBe(true)
    expect(writeTransaction(ledger, 'PATCH', 1, { is_planned: false }, today)?.is_planned).toBe(false)
    expect(writeTransaction(ledger, 'PATCH', 1, { date: future }, today)?.is_planned).toBe(true)
  })

  it('allows only posted, non-transfer income to offset a spending category', () => {
    const ledger = sample()
    const refund = writeTransaction(ledger, 'POST', null, { ...income, refund_category: 2 }, today)
    expect(refund?.refund_category).toBe(2)
    for (const patch of [{ is_transfer: true }, { date: future }, { refund_category: 3 }]) {
      expect(() => writeTransaction(ledger, 'PATCH', 1, patch, today))
        .toThrow(expect.objectContaining({ field: 'refund_category' }))
    }
    expect(ledger.transactions).toEqual([refund])
    const updated = writeTransaction(ledger, 'PATCH', 1, { refund_category: null, is_transfer: true }, today)
    expect(updated).toMatchObject({ refund_category: null, is_transfer: true })
  })

  it('keeps historical links when a category or account is archived but rejects new assignments', () => {
    const ledger = sample()
    writeTransaction(ledger, 'POST', null, expense, today)
    ledger.accounts[0].is_archived = true
    ledger.categories[0].is_archived = true
    expect(writeTransaction(ledger, 'PATCH', 1, { note: 'Breakfast' }, today)?.note).toBe('Breakfast')
    for (const field of ['category', 'account'] as const) {
      expect(() => writeTransaction(ledger, 'PATCH', 1, { [field]: expense[field] }, today))
        .toThrow(expect.objectContaining({ field }))
    }
  })

  it.each([
    ['date', '2026-02-29'], ['date', '0000-01-01'], ['amount', '0.00'], ['amount', '0.001'],
    ['account', 77], ['category', 3], ['is_planned', 'false'], ['refund_category', 2],
  ])('rejects invalid %s %s before mutating the ledger', (field, value) => {
    const ledger = sample()
    expect(() => writeTransaction(ledger, 'POST', null, { ...expense, [field]: value }, today))
      .toThrow(expect.objectContaining({ status: 400, field }))
    expect(ledger.transactions).toHaveLength(0)
  })
})
