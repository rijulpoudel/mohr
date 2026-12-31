import { afterEach, expect, it, vi } from 'vitest'
import {
  createBill, deleteBill, deleteSpendPlan, fetchPlanning, saveSpendPlan, updateBill,
} from '../api/planning'
import { createTransaction, deleteTransaction, updateTransaction } from '../api/transactions'
import { sumMoney } from '../format/money'
import { reportingDate } from '../format/reporting'
import { addDays, dueDate } from '../planning/calendar'
import type { BillInput } from '../planning/types'
import { planningSnapshot, seedPlanning } from './planning'
import { seedDemo } from './seed'
import { demoRequest } from './transport'

vi.mock('./mode', () => ({ demoDocument: true }))

const bill: BillInput = {
  account: 1, name: 'Music', kind: 'subscription', amount: '7.00',
  frequency: 'monthly', start_date: '2027-01-31', next_index: 0, paused: false,
}
const plan = {
  account: 1, payday: '2027-02-04', essentials: '80.05', other: '0.00', cushion: '200.00',
}

function request(path: string, method: string, body?: unknown) {
  return demoRequest('/api/planning/' + path, { method, body: JSON.stringify(body) })
}

afterEach(() => { vi.unstubAllGlobals() })

it('starts every visitor with an independent plan, including a bill due on payday', () => {
  const first = seedPlanning('2026-12-31')
  expect(first.plan).toEqual({
    account: 1, payday: '2027-01-14', essentials: '360.00', other: '702.79', cushion: '10000.00',
  })
  const due = first.bills.filter(row => row.start_date <= '2027-01-14')
  expect(due[0].start_date).toBe('2026-12-31')
  expect(due.at(-1)?.start_date).toBe('2027-01-14')
  expect(sumMoney(due.map(row => row.amount))).toBe('1894.11')
  first.bills[0].paused = true
  first.plan = null
  const next = seedPlanning('2026-12-31')
  expect(next.bills[0].paused).toBe(false)
  expect(next.plan).not.toBeNull()
})

it('opens the planning snapshot with the demo ledger, without generating posted activity', async () => {
  const snapshot = await fetchPlanning()
  expect(snapshot.accounts[0]).toMatchObject({
    id: 1, current_balance: '13981.72', sync_status: 'manual', last_synced_at: null,
  })
  expect(snapshot.expenses).toEqual([expect.objectContaining({
    account: 1, note: 'Lakeside Lodge', amount: '92.00', status: 'planned',
  })])
  expect(snapshot.bills).toHaveLength(8)
  expect(snapshot.plan?.account).toBe(1)
  expect(await demoRequest('/api/transactions/').json()).toHaveLength(97)
})

it('edits, advances and deletes schedules and updates the plan without posting or calling the server', async () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const before = await fetchPlanning()
  const created = await createBill(bill)
  const advanced = await updateBill(created.id, { next_index: 1, amount: '12.34', paused: true })
  expect(advanced.start_date).toBe('2027-01-31')
  expect(dueDate(advanced)).toBe('2027-02-28')
  expect((await fetchPlanning()).bills.at(-1)).toEqual(advanced)
  await deleteBill(created.id)
  await expect(deleteBill(created.id)).rejects.toMatchObject({ status: 404 })
  await deleteSpendPlan(before.plan!.account)
  expect((await fetchPlanning()).plan).toBeNull()
  await expect(deleteSpendPlan(before.plan!.account)).rejects.toMatchObject({ status: 404 })
  expect(await saveSpendPlan(plan)).toEqual(plan)
  expect((await fetchPlanning()).plan).toEqual(plan)
  await saveSpendPlan(before.plan!)
  expect(await fetchPlanning()).toEqual(before)
  expect(fetch).not.toHaveBeenCalled()
})

it('deletes a plan only when its checking account matches the reviewed account', async () => {
  const before = await fetchPlanning()
  for (const body of [undefined, {}, { account: 0 }, { account: '1' }, { account: true }, { account: 1.5 }]) {
    expect(request('plan/', 'DELETE', body).status).toBe(400)
  }
  await expect(deleteSpendPlan(2)).rejects.toMatchObject({ status: 404 })
  expect((await fetchPlanning()).plan).toEqual(before.plan)
})

it('moves a planned debit into the posted balance exactly once', async () => {
  const today = reportingDate()
  const entry = await createTransaction({
    account: 1, category: 2, amount: '25.00', note: 'Dinner',
    transaction_type: 'expense', date: addDays(today, 3),
  })
  const planned = await fetchPlanning()
  expect(planned.accounts[0].current_balance).toBe('13981.72')
  expect(planned.expenses).toContainEqual(expect.objectContaining({ id: entry.id, status: 'planned' }))
  await updateTransaction(entry.id, { date: today, is_planned: false })
  const posted = await fetchPlanning()
  expect(posted.accounts[0].current_balance).toBe('13956.72')
  expect(posted.expenses.map(row => row.id)).not.toContain(entry.id)
  await deleteTransaction(entry.id)
})

it('reserves pending outgoing transfers, excludes pending credits and flags importing accounts', () => {
  const ledger = seedDemo('2026-12-31')
  const row = { ...ledger.transactions[0], is_transfer: true, is_pending: true }
  ledger.transactions = [
    { ...row, id: 1, date: '2026-12-31', transaction_type: 'expense', note: '', provider_name: 'Card' },
    { ...row, id: 2, transaction_type: 'income' },
    { ...row, id: 3, date: '2026-12-30', transaction_type: 'expense' },
  ]
  ledger.accounts[1].sync_pending = true
  const snapshot = planningSnapshot(ledger, seedPlanning('2026-12-31'))
  expect(snapshot.expenses).toEqual([
    expect.objectContaining({ id: 3, status: 'pending' }),
    expect.objectContaining({ id: 1, status: 'pending', note: 'Card' }),
  ])
  expect(snapshot.accounts[1].sync_status).toBe('importing')
})

it('keeps malformed writes and unavailable routes out of the planning ledger', async () => {
  const before = await demoRequest('/api/planning/').json()
  for (const change of [
    { amount: '0' }, { amount: '0.999' }, { account: 44 }, { name: ' '.repeat(12) },
    { name: 'x'.repeat(101) }, { frequency: 'daily' }, { kind: 'income' },
    { start_date: '2027-02-29' }, { next_index: -1 }, { next_index: 0.5 },
    { next_index: 52001 }, { paused: 1 },
  ]) {
    expect(request('bills/', 'POST', { ...bill, ...change }).status).toBe(400)
  }
  for (const change of [
    { payday: '2026-13-32' }, { account: 2 }, { other: '-0.01' },
    { essentials: '12.345' }, { cushion: '10000000000' },
  ]) {
    expect(request('plan/', 'PUT', { ...plan, ...change }).status).toBe(400)
  }
  expect(request('bills/1234/', 'DELETE').status).toBe(404)
  expect(request('bills/1/', 'POST', bill).status).toBe(405)
  expect(request('plan/', 'PATCH', plan).status).toBe(405)
  expect(request('bills/1/pay/', 'POST', {}).status).toBe(404)
  expect(await demoRequest('/api/planning/').json()).toEqual(before)
})
