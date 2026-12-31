import { describe, expect, it } from 'vitest'
import { addDays } from './calendar'
import { estimate, planAmount } from './estimate'
import type { Bill, Payment, PlanningData, ReservedExpense, SpendPlan } from './types'

const today = '2028-02-15'
const now = Date.parse(today + 'T12:00:00Z')
const bill: Bill = {
  id: 1, account: 1, name: 'Bus pass', kind: 'subscription', amount: '15.00',
  start_date: '2028-02-08', next_index: 0, frequency: 'weekly', paused: false,
}
const plan: SpendPlan = {
  account: 1, payday: '2028-02-29', essentials: '75.00', other: '40.00', cushion: '50.00',
}
const debit: ReservedExpense = {
  id: 11, account: 1, note: 'Lunch', date: today, amount: '5.25', status: 'pending',
}
const payment: Payment = {
  bill: bill.id, transaction: 12, index: 1, date: today, due_date: today,
  amount: bill.amount, name: bill.name, ignored: false,
}
function sample(): PlanningData {
  return {
    accounts: [{
      id: 1, name: 'Spending', account_type: 'checking', current_balance: '260.00',
      is_archived: false, sync_status: 'manual', last_synced_at: null,
    }],
    plan, bills: [bill], expenses: [debit],
  }
}

describe('payday estimate', () => {
  it('releases exactly the amount that left checking when a bill posts', () => {
    const data = sample()
    data.bills = [{ ...bill, name: 'Ridge Mobile', amount: '56.00', start_date: today, frequency: 'monthly' }]
    const before = estimate(data, plan, today, now)
    data.accounts[0].current_balance = '204.00'
    data.payments = [{ ...payment, index: 0, name: 'Ridge Mobile', amount: '56.00' }]
    const posted = estimate(data, plan, today, now)
    expect(before.reserved).toBe(6125n)
    expect(posted.reserved).toBe(525n)
    expect(posted.available).toBe(3375n)
    expect(posted.available).toBe(before.available)
    data.payments[0].ignored = true
    expect(estimate(data, plan, today, now).available).toBe(-2225n)
    data.payments[0].ignored = false
    expect(estimate(data, plan, today, now)).toEqual(posted)
    data.payments = []
    data.accounts[0].current_balance = '260.00'
    expect(estimate(data, plan, today, now)).toEqual(before)
  })

  it('preserves older and future payments, pending holds and planned debits', () => {
    const data = sample()
    data.payments = [payment]
    data.expenses.push({ ...debit, id: 13, status: 'planned', note: 'Snack', amount: '0.01' })
    const result = estimate(data, plan, today, now)
    expect(result.rows.filter(row => row.kind === 'subscription').map(row => row.date)).toEqual([
      '2028-02-08', '2028-02-22', '2028-02-29',
    ])
    expect(result.reserved).toBe(5026n)
    expect(estimate(data, plan, today, now, { 'expense-11': 'bill-1-' + today }).available).toBeNull()
    data.accounts[0].sync_status = 'stale'
    expect(estimate(data, plan, today, now).available).toBeNull()
  })

  it('withholds an estimate at the schedule index limit even when the last date was paid', () => {
    const data = sample()
    data.bills = [{ ...bill, start_date: addDays(today, -52000 * 7), next_index: 51999 }]
    data.payments = [{ ...payment, index: 52000 }]
    expect(estimate(data, plan, today, now).available).toBeNull()
  })

  it('counts overdue, today, leap day and payday, excluding pauses, other accounts and later plans', () => {
    const data = sample()
    data.bills.push({ ...bill, id: 2, paused: true }, { ...bill, id: 3, account: 2 })
    data.expenses.push({ ...debit, id: 12, date: '2028-03-01', status: 'planned' },
      { ...debit, id: 13, account: 2 }, { ...debit, id: 14, note: 'Keys', amount: '9.10', status: 'planned' })
    const result = estimate(data, plan, today, now)
    expect(result.problem).toBeNull()
    expect(result.rows).toHaveLength(6)
    expect(result.reserved).toBe(7435n)
    expect(result.projected).toBe(7065n)
    expect(result.available).toBe(2065n)
  })

  it('shows checking and cushion shortfalls separately and keeps the purchase hypothetical', () => {
    const data = sample()
    data.accounts[0].current_balance = '200.00'
    const original = structuredClone(data)
    const result = estimate(data, plan, today, now)
    expect(result.projected).toBe(1975n)
    expect(result.available).toBe(-3025n)
    expect(estimate(data, plan, today, now, {}, 2000n).projected).toBe(-25n)
    expect(data).toEqual(original)
  })

  it('does not silently drop an equal charge, and reserves the larger value for a confirmed match', () => {
    const data = sample()
    data.expenses = [{ ...debit, note: 'BUS PASS', amount: '16.00' }]
    const result = estimate(data, plan, today, now)
    expect(result.problem).toMatch(/overlap/)
    expect(result.available).toBeNull()
    const key = result.rows.find(row => row.kind === 'pending')!.key
    const target = result.rows.find(row => row.kind === 'subscription')!.key
    const once = estimate(data, plan, today, now, { [key]: target })
    expect(once.reserved).toBe(6100n)
    expect(once.available).toBe(3400n)
    expect(estimate(data, plan, today, now, { [key]: 'separate' }).reserved).toBe(7600n)
    expect(estimate(data, plan, today, now, { [key]: 'invalid' }).available).toBeNull()
  })

  it('does not let two pending transactions erase each other', () => {
    const data = sample()
    data.expenses.push({ ...debit, id: 12 })
    const pending = estimate(data, plan, today, now).rows.filter(r => r.kind === 'pending')
    const invalid = { [pending[0].key]: pending[1].key }
    expect(estimate(data, plan, today, now, invalid).available).toBeNull()
  })

  it('requires an active checking account, current dates and complete data', () => {
    for (const patch of [
      { is_archived: true }, { account_type: 'credit_card' }, { account_type: 'savings' },
      { sync_status: 'importing' }, { sync_status: 'stale' }, { sync_status: 'current' },
      { sync_status: 'current', last_synced_at: '2028-02-14T11:59:59Z' },
      { sync_status: 'current', last_synced_at: '2028-02-17T11:59:59Z' },
    ]) {
      const data = sample()
      Object.assign(data.accounts[0], patch)
      expect(estimate(data, plan, today, now).available).toBeNull()
    }
    for (const payday of ['2028-02-14', '2028-02-31', '2029-02-19']) {
      expect(estimate(sample(), { ...plan, payday }, today, now).available).toBeNull()
    }
    expect(estimate(sample(), { ...plan, payday: today }, today, now).reserved).toBe(3525n)
  })

  it('withholds incomplete schedules instead of truncating overdue payments', () => {
    const data = sample()
    data.bills[0] = { ...bill, start_date: '2010-01-01' }
    expect(estimate(data, plan, today, now).available).toBeNull()
  })

  it('keeps cents exact and requires explicit non-negative amounts', () => {
    expect(planAmount('0')).toBe('0.00')
    expect(planAmount('5.1')).toBe('5.10')
    for (const bad of ['', '1e3', '-1', '1.001', '10000000000']) expect(planAmount(bad)).toBeNull()
  })
})
