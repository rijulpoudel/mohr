import { describe, expect, it } from 'vitest'
import { writeCollection } from './collections'
import { DemoError, type DemoLedger } from './model'

function ledger(): DemoLedger {
  return { accounts: [], categories: [], transactions: [], budgets: [] }
}

const checking = { name: ' Checking ', account_type: 'checking', opening_balance: '-015.5' }
const food = { name: ' Food ', category_type: 'expense' }
const budget = { month: '2026-12-01', category: 1, budgeted: '350' }

describe('demo accounts and categories', () => {
  it('edits the opening balance exactly and retains archived accounts for history', () => {
    const data = ledger()
    expect(writeCollection(data, 'accounts', 'POST', null, checking)).toBe(1)
    expect(data.accounts[0]).toMatchObject({
      name: 'Checking', opening_balance: '-15.50', sync_pending: false, is_archived: false,
    })
    const created = data.accounts[0].created_at
    writeCollection(data, 'accounts', 'PATCH', 1, { opening_balance: '9999999999.99' })
    expect(writeCollection(data, 'accounts', 'DELETE', 1, {})).toBeNull()
    expect(data.accounts[0]).toMatchObject({
      opening_balance: '9999999999.99', created_at: created, is_archived: true,
    })
    writeCollection(data, 'accounts', 'POST', null, { ...checking, opening_balance: '-0' })
    expect(data.accounts[1].opening_balance).toBe('0.00')
  })

  it.each([
    { account_type: 'bogus' }, { name: '   ' }, { name: '🌳'.repeat(101) },
    { opening_balance: '1.555' }, { opening_balance: '12345678901' },
  ])('rejects an invalid account patch %o without changing the row', patch => {
    const data = ledger()
    writeCollection(data, 'accounts', 'POST', null, checking)
    const original = { ...data.accounts[0] }
    expect(() => writeCollection(data, 'accounts', 'PATCH', 1, patch)).toThrow(DemoError)
    expect(data.accounts).toEqual([original])
  })

  it('keeps category types fixed and checks names within the type, including archives', () => {
    const data = ledger()
    writeCollection(data, 'categories', 'POST', null, food)
    writeCollection(data, 'categories', 'POST', null, { ...food, category_type: 'income' })
    writeCollection(data, 'categories', 'POST', null, { ...food, name: 'Travel' })
    writeCollection(data, 'categories', 'PATCH', 1, { name: '  Dining ', category_type: 'income' })
    writeCollection(data, 'categories', 'DELETE', 1, {})
    expect(data.categories[0]).toMatchObject({
      name: 'Dining', category_type: 'expense', is_archived: true,
    })
    expect(() => writeCollection(data, 'categories', 'PATCH', 3, { name: 'dining' }))
      .toThrow(expect.objectContaining({ field: 'name' }))
    expect(data.categories[2].name).toBe('Travel')
  })

  it('returns a missing row error instead of inserting a partial record', () => {
    const data = ledger()
    expect(() => writeCollection(data, 'accounts', 'PATCH', 3, checking))
      .toThrow(expect.objectContaining({ status: 404 }))
    expect(data.accounts).toHaveLength(0)
  })
})

describe('demo monthly budgets', () => {
  it('checks duplicates against the final edited month and category and only deletes the budget', () => {
    const data = ledger()
    writeCollection(data, 'categories', 'POST', null, food)
    writeCollection(data, 'budgets', 'POST', null, budget)
    writeCollection(data, 'budgets', 'POST', null, { ...budget, month: '2027-01-01' })
    expect(() => writeCollection(data, 'budgets', 'PATCH', 2, { month: budget.month }))
      .toThrow(expect.objectContaining({ field: 'non_field_errors' }))
    expect(data.budgets[1]).toMatchObject({ month: '2027-01-01', budgeted: '350.00' })
    expect(writeCollection(data, 'budgets', 'DELETE', 1, {})).toBeNull()
    expect(data.budgets.map(row => row.id)).toEqual([2])
    expect(data.categories[0].is_archived).toBe(false)
  })

  it('allows amount-only edits on an old budget but prevents new use of an archived category', () => {
    const data = ledger()
    writeCollection(data, 'categories', 'POST', null, food)
    writeCollection(data, 'budgets', 'POST', null, budget)
    writeCollection(data, 'categories', 'DELETE', 1, {})
    writeCollection(data, 'budgets', 'PATCH', 1, { budgeted: '1.5' })
    expect(data.budgets[0].budgeted).toBe('1.50')
    expect(() => writeCollection(data, 'budgets', 'POST', null, { ...budget, month: '2027-01-01' }))
      .toThrow(expect.objectContaining({ field: 'category' }))
  })

  it.each([
    { category: 2 }, { category: 3 }, { month: '2026-12-02' }, { month: '0000-12-01' },
    { budgeted: '0.00' }, { budgeted: '-20' }, { budgeted: '1.333' },
  ])('rejects an invalid budget %o', patch => {
    const data = ledger()
    writeCollection(data, 'categories', 'POST', null, food)
    writeCollection(data, 'categories', 'POST', null, { name: 'Pay', category_type: 'income' })
    expect(() => writeCollection(data, 'budgets', 'POST', null, { ...budget, ...patch }))
      .toThrow(DemoError)
    expect(data.budgets).toHaveLength(0)
  })
})
