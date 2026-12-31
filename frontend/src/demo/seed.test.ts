import { describe, expect, it } from 'vitest'
import { decimalToCents, sumMoney } from '../format/money'
import { seedDemo } from './seed'

describe('demo ledger', () => {
  it('recreates the sample balances, refund, spending and budget totals', () => {
    const { accounts, categories, transactions, budgets } = seedDemo('2026-12-31')
    expect(accounts).toHaveLength(3)
    expect(categories).toHaveLength(10)
    expect(transactions).toHaveLength(103)
    expect(budgets).toHaveLength(28)
    const posted = transactions.filter(row => !row.is_planned)
    const balances = accounts.map(account => {
      const rows = posted.filter(row => row.account === account.id)
      return sumMoney([account.opening_balance, ...rows.map(row =>
        row.transaction_type === 'expense' ? '-' + row.amount : row.amount,
      )])
    })
    expect(balances).toEqual(['13981.72', '10701.75', '-702.79'])
    const month = posted.filter(row => row.date.startsWith('2026-12'))
    const refund = month.find(row => row.refund_category !== null)
    expect(refund).toMatchObject({ note: 'Northstar Outfitters', amount: '39.95' })
    expect(categories.find(c => c.id === refund?.refund_category)?.name).toBe('Shopping')
    const expenses = month.filter(row => row.transaction_type === 'expense')
    expect(sumMoney(expenses.map(row => row.amount))).toBe('3290.63')
    const income = month.filter(row => row.transaction_type === 'income' && !row.refund_category)
    expect(sumMoney(income.map(row => row.amount))).toBe('6481.75')
    const limits = budgets.filter(budget => budget.month === '2026-12-01')
    expect(sumMoney(limits.map(b => b.budgeted))).toBe('3950.00')
    const spent = expenses.filter(row => limits.some(b => b.category === row.category))
    expect(decimalToCents(sumMoney(spent.map(row => row.amount))) - 3995n).toBe(294038n)
  })

  it.each([
    ['2027-01-01', '2026-07-01', '2027-01-05'],
    ['2028-02-25', '2027-08-01', '2028-02-29'],
    ['2028-02-29', '2027-08-01', '2028-03-04'],
    ['2028-03-31', '2027-09-01', '2028-04-04'],
    ['2028-12-31', '2028-06-01', '2029-01-04'],
  ])('anchors the ledger to the local reporting day %s', (today, start, planned) => {
    const { budgets, transactions } = seedDemo(today)
    const months = [...new Set(budgets.map(b => b.month))].sort()
    expect(months).toHaveLength(7)
    expect(months[0]).toBe(start)
    expect(months[6]).toBe(today.slice(0, 7) + '-01')
    const posted = transactions.filter(row => !row.is_planned)
    expect(posted.every(row => row.date >= start && row.date <= today)).toBe(true)
    expect(posted.filter(row => row.date.startsWith(today.slice(0, 7)))).toHaveLength(30)
    expect(posted.find(row => row.date === today && row.note === 'Juniper Market')).toBeDefined()
    expect(transactions.filter(row => row.is_planned)).toEqual([
      expect.objectContaining({ date: planned, note: 'Lakeside Lodge', amount: '92.00' }),
    ])
  })

  it('keeps new entries ahead of seeded rows even at midnight in UTC+14', () => {
    const { transactions } = seedDemo('2027-01-01')
    const midnight = Date.parse('2027-01-01T00:00:00+14:00')
    expect(transactions.every(row => Date.parse(row.created_at) < midnight)).toBe(true)
  })

  it('splits a monthly subscription from past leisure spending through short months', () => {
    const { transactions } = seedDemo('2028-04-01')
    const music = transactions.filter(row => row.note === 'Canopy Music')
    expect(music.map(row => row.date)).toEqual([
      '2027-10-31', '2027-11-30', '2027-12-31', '2028-01-31', '2028-02-29', '2028-03-31',
    ])
    expect(music.every(row => row.account === 1 && row.amount === '12.99' && !row.is_planned)).toBe(true)
    const leisure = music.map(charge => {
      const month = charge.date.slice(0, 7)
      const rows = transactions.filter(row => row.category === charge.category && row.date.startsWith(month))
      return sumMoney(rows.map(row => row.amount))
    })
    expect(leisure).toEqual(['109.50', '223.47', '92.50', '244.85', '194.78', '226.30'])
  })

  it('starts each visitor and each reset with independent records', () => {
    const initial = seedDemo('2026-12-31')
    const copy = seedDemo('2026-12-31')
    copy.accounts[0].name = 'Changed'
    copy.categories[0].is_archived = true
    copy.transactions[0].note = 'Changed'
    copy.budgets[0].budgeted = '1.00'
    expect(seedDemo('2026-12-31')).toEqual(initial)
    expect(copy).not.toEqual(initial)
  })
})
