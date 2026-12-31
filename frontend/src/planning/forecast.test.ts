import { describe, expect, it } from 'vitest'
import { addDays } from './calendar'
import { estimate } from './estimate'
import { withPurchase } from './forecast'
import type { Bill, PlanningData, ReservedExpense, SpendPlan } from './types'

const today = '2028-02-28'
const now = Date.parse(today + 'T12:00:00Z')
const plan: SpendPlan = {
  account: 1, payday: '2028-03-01', essentials: '0.00', other: '0.00', cushion: '50.00',
}
const bill: Bill = {
  id: 1, account: 1, name: 'Phone', kind: 'bill', amount: '20.00',
  start_date: '2028-01-31', next_index: 1, frequency: 'monthly', paused: false,
}
const debit: ReservedExpense = {
  id: 2, account: 1, note: 'Transit', amount: '5.25', date: plan.payday, status: 'planned',
}

function sample(bills: Bill[] = [], expenses: ReservedExpense[] = []): PlanningData {
  return {
    accounts: [{
      id: 1, name: 'Daily', account_type: 'checking', current_balance: '100.00',
      is_archived: false, sync_status: 'manual', last_synced_at: null,
    }],
    bills, expenses, plan,
  }
}

describe('daily checking forecast', () => {
  it('includes each day through payday, spreads essentials to the cent and keeps the cushion in checking', () => {
    const data = sample([bill], [debit])
    const result = estimate(data, { ...plan, essentials: '10.01', other: '25.00' }, today, now)
    const { opening, days, cushion } = result.forecast!
    expect(opening).toBe(10000n)
    expect(cushion).toBe(5000n)
    expect(days.map(day => [day.date, day.balance])).toEqual([
      [today, 7166n], ['2028-02-29', 4832n], [plan.payday, 3974n],
    ])
    expect(days.map(day => day.items.find(item => item.kind === 'essentials')?.cents))
      .toEqual([334n, 334n, 333n])
    expect(days[0].items).toContainEqual({ name: 'Other payments', kind: 'other', cents: 2500n })
    expect(days[1].items).toContainEqual(expect.objectContaining({ name: 'Phone', kind: 'bill', cents: 2000n }))
    expect(days[2].items).toContainEqual(expect.objectContaining({ name: 'Transit', kind: 'planned', cents: 525n }))
    expect(result.reserved).toBe(2525n)
    expect(days[2].balance).toBe(result.projected)
    expect(result.available).toBe(-1026n)
  })

  it('counts arrears and all holds today and omits paused, other-account and later debits', () => {
    const yesterday = addDays(today, -1)
    const later = addDays(plan.payday, 1)
    const data = sample([
      { ...bill, start_date: yesterday, next_index: 0 },
      { ...bill, id: 2, paused: true }, { ...bill, id: 3, account: 2 },
    ], [
      { ...debit, date: later, status: 'pending' },
      { ...debit, id: 3, date: yesterday, note: '', amount: '3.01' },
      { ...debit, id: 4, date: later }, { ...debit, id: 5, account: 2 },
    ])
    const { days } = estimate(data, plan, today, now).forecast!
    expect(days[0].items).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'pending', originalDate: later, cents: 525n }),
      expect.objectContaining({ kind: 'planned', originalDate: yesterday, cents: 301n }),
      expect.objectContaining({ kind: 'bill', originalDate: yesterday, cents: 2000n }),
    ]))
    expect(days.map(day => day.items.length)).toEqual([3, 0, 0])
    expect(days.map(day => day.balance)).toEqual([7174n, 7174n, 7174n])
  })

  it('requires an overlap decision and counts the largest linked debit once, as soon as it could hit', () => {
    const data = sample([bill], [
      { ...debit, note: 'Phone', amount: '23.00' },
      { ...debit, id: 3, status: 'pending', note: 'Phone', amount: '22.00' },
    ])
    expect(estimate(data, plan, today, now).forecast).toBeNull()
    const matches = { 'expense-2': 'expense-3', 'expense-3': 'bill-1-2028-02-29' }
    const result = estimate(data, plan, today, now, matches)
    expect(result.reserved).toBe(2300n)
    expect(result.forecast!.days[0].items).toEqual([{
      kind: 'bill', name: 'Phone', cents: 2300n, matched: true, originalDate: '2028-02-29',
    }])
    expect(result.forecast!.days.map(day => day.balance)).toEqual([7700n, 7700n, 7700n])
    const separate = { 'expense-2': 'separate', 'expense-3': 'separate' }
    expect(estimate(data, plan, today, now, separate).forecast!.days.map(day => day.balance))
      .toEqual([7800n, 5800n, 3500n])
  })

  it('moves a linked debit to the earlier of two upcoming dates without charging it today', () => {
    const data = sample([{ ...bill, start_date: plan.payday, next_index: 0 }], [{ ...debit, date: '2028-02-29' }])
    const result = estimate(data, plan, today, now, { 'expense-2': 'bill-1-' + plan.payday })
    expect(result.forecast!.days.map(day => day.balance)).toEqual([10000n, 8000n, 8000n])
  })

  it('removes a paid occurrence from its due date and restores it when a match is undone', () => {
    const data = sample([bill])
    data.accounts[0].current_balance = '80.00'
    data.payments = [{
      bill: 1, transaction: 12, index: 1, date: today, due_date: '2028-02-29',
      amount: bill.amount, name: bill.name, ignored: false,
    }]
    expect(estimate(data, plan, today, now).forecast!.days.map(day => day.balance)).toEqual([8000n, 8000n, 8000n])
    data.payments[0].ignored = true
    expect(estimate(data, plan, today, now).forecast!.days.map(day => day.balance)).toEqual([8000n, 6000n, 6000n])
  })

  it('can project just today, including a shortfall, without fabricating a deposit', () => {
    const result = estimate(sample(), { ...plan, payday: today, essentials: '100.01' }, today, now)
    expect(result.forecast!.days).toEqual([{
      date: today, balance: -1n, items: [{ name: 'Essentials', kind: 'essentials', cents: 10001n }],
    }])
    expect(result.available).toBe(-5001n)
  })

  it('preserves cents across a full 366-day horizon including daylight saving changes', () => {
    const data = sample()
    data.accounts[0].current_balance = '90071992547409.93'
    const payday = addDays(today, 366)
    const { days } = estimate(data, { ...plan, payday, essentials: '0.02' }, today, now).forecast!
    expect(days).toHaveLength(367)
    expect(days[0].balance).toBe(9007199254740992n)
    expect(days[1].balance).toBe(9007199254740991n)
    expect(days.slice(2).every(day => !day.items.length)).toBe(true)
    expect(days.at(-1)).toEqual({ date: payday, balance: 9007199254740991n, items: [] })
  })

  it('withholds all days when the balance or plan is unavailable', () => {
    const data = sample()
    expect(estimate(data, { ...plan, payday: addDays(today, 367) }, today, now).forecast).toBeNull()
    data.accounts[0].sync_status = 'stale'
    expect(estimate(data, plan, today, now).forecast).toBeNull()
  })

  it('previews a purchase once today without changing the baseline or any later charges', () => {
    const data = sample([bill])
    const base = estimate(data, plan, today, now).forecast!
    const original = structuredClone(base)
    const preview = withPurchase(base, 9000n)
    expect(base).toEqual(original)
    expect(preview.opening).toBe(base.opening)
    expect(preview.days.map(day => day.balance)).toEqual([1000n, -1000n, -1000n])
    expect(preview.days[0].items).toEqual([{ name: 'Purchase preview', kind: 'purchase', cents: 9000n }])
    expect(preview.days.slice(1).map(day => day.items)).toEqual(base.days.slice(1).map(day => day.items))
    expect(withPurchase(base, 0n)).toEqual(base)
    const result = estimate(data, plan, today, now, {}, 9000n)
    expect(result.forecast).toEqual(preview)
    expect(result.projected).toBe(-1000n)
    expect(result.available).toBe(-6000n)
  })
})
