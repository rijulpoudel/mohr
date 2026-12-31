import { beforeEach, expect, it, vi } from 'vitest'
import { estimate } from '../planning/estimate'
import type { Bill, PlanningData } from '../planning/types'

const clock = vi.hoisted(() => ({ today: '2028-02-01' }))
vi.mock('../format/reporting', () => ({ reportingDate: () => clock.today }))

let request: typeof import('./transport').demoRequest
const charge = { account: 1, category: 1, transaction_type: 'expense', amount: '56.00', note: 'Ridge Mobile' }
const schedule = {
  name: charge.note, account: 1, kind: 'bill', amount: charge.amount, start_date: '2028-02-01',
  frequency: 'monthly', next_index: 0, paused: false,
}

beforeEach(async () => {
  vi.resetModules()
  clock.today = '2028-02-01'
  request = (await import('./transport')).demoRequest
})

function edit(path: string, method: string, body?: unknown) {
  return request('/api/' + path, { method, body: JSON.stringify(body) })
}

async function snapshot(): Promise<PlanningData> {
  return request('/api/planning/', { headers: { 'X-Mohr-Payments': '1' } }).json()
}

async function post(fields: Record<string, unknown> = {}) {
  const result = edit('transactions/', 'POST', { ...charge, date: clock.today, ...fields })
  expect(result.status).toBe(201)
  return (await result.json()).id as number
}

async function add(fields: Record<string, unknown> = {}): Promise<Bill> {
  const result = edit('planning/bills/', 'POST', { ...schedule, ...fields })
  expect(result.status).toBe(201)
  return result.json()
}

it('reports payment when a plan posts and processes corrections without changing bills or the ledger', async () => {
  expect(await request('/api/planning/').json()).not.toHaveProperty('payments')
  const before = await snapshot()
  expect(before.payments).toEqual([])
  expect(estimate(before, before.plan!, clock.today, Date.now())).toMatchObject({
    reserved: 198611n, available: 93282n,
  })
  const id = await post({ date: '2028-02-03' })
  expect((await snapshot()).payments).toEqual([])
  const path = 'transactions/' + id + '/'
  edit(path, 'PATCH', { date: clock.today, is_planned: false })
  const after = await snapshot()
  expect(after.accounts[0].current_balance).toBe('13925.72')
  expect(after.bills).toEqual(before.bills)
  expect(after.payments).toEqual([{
    bill: 1, transaction: id, index: 0, due_date: clock.today, date: clock.today,
    amount: '56.00', name: 'Ridge Mobile', ignored: false,
  }])
  const correction = 'planning/bills/1/payments/' + id + '/'
  const ledger = await request('/api/transactions/').json()
  for (const ignored of [true, true, false, false, true]) {
    expect(edit(correction, 'PUT', { ignored, due_date: clock.today }).status).toBe(204)
    const current = await snapshot()
    expect(current).toEqual({ ...after, payments: [{ ...after.payments![0], ignored }] })
    expect(estimate(current, current.plan!, clock.today, Date.now())).toMatchObject({
      reserved: ignored ? 198611n : 193011n, available: ignored ? 87682n : 93282n,
    })
    expect(await request('/api/transactions/').json()).toEqual(ledger)
  }
  edit(path, 'PATCH', { amount: '56.01' })
  expect((await snapshot()).payments).toEqual([])
  edit(path, 'DELETE')
  expect(await snapshot()).toEqual(before)
  expect(await post()).toBe(id)
  expect(await snapshot()).toEqual(after)
})

it('leaves both sides open for competing charges or schedules, including ignored pairs', async () => {
  const first = await post()
  const otherBill = await add()
  expect((await snapshot()).payments).toEqual([])
  edit('planning/bills/1/', 'PATCH', { paused: true })
  const path = 'planning/bills/' + otherBill.id + '/'
  const body = { ignored: true, due_date: clock.today }
  expect(edit(path + 'payments/' + first + '/', 'PUT', body).status).toBe(204)
  const duplicate = await post()
  expect((await snapshot()).payments).toEqual([])
  edit('transactions/' + duplicate + '/', 'DELETE')
  expect((await snapshot()).payments).toMatchObject([{ bill: otherBill.id, ignored: true }])
  edit(path, 'DELETE')
  expect((await add()).id).toBe(otherBill.id)
  expect((await snapshot()).payments).toMatchObject([{ bill: otherBill.id, ignored: false }])
})

it('keeps a duplicate bill reserved when a user manually handles the first one', async () => {
  const other = await add()
  const id = await post()
  expect((await snapshot()).payments).toEqual([])
  expect(edit('planning/bills/1/', 'PATCH', { next_index: 1 }).status).toBe(200)
  const data = await snapshot()
  expect(estimate(data, data.plan!, clock.today, Date.now())).toMatchObject({
    reserved: 198611n, available: 87682n,
  })
  expect(data.payments).toEqual([])
  expect(edit('planning/bills/' + other.id + '/payments/' + id + '/', 'PUT', {
    ignored: true, due_date: clock.today,
  }).status).toBe(400)
})

it('skips nonmatching, vague and out-of-window activity, including activity from another account', async () => {
  await add({ name: 'Groceries' })
  for (const data of [
    { account: 2 }, { is_transfer: true }, { note: 'Ridge Mobile Plus' }, { note: 'Groceries' },
    { amount: '55.99' }, { date: '2028-01-29' }, { category: 7, transaction_type: 'income' },
  ]) await post(data)
  expect((await snapshot()).payments).toEqual([])
  const id = await post({ note: 'POS PURCHASE Ridge-Mobile #1234', date: '2028-01-30' })
  expect((await snapshot()).payments).toMatchObject([{ bill: 1, transaction: id }])
  expect(edit('accounts/1/', 'DELETE').status).toBe(204)
  expect((await snapshot()).payments).toEqual([])
})

it('uses the original merchant for renamed subscriptions and never reuses early suggestion evidence', async () => {
  const [evidence] = (await request('/api/planning/history/').json())
    .filter((row: { name: string }) => row.name === 'Canopy Music')
  expect(evidence.date).toBe('2028-01-31')
  const saved = await add({
    name: 'My audio', kind: 'subscription', amount: '12.99', source_transaction: evidence.id,
  })
  await post({ note: saved.name, amount: saved.amount })
  expect((await snapshot()).payments).toEqual([])
  const posted = await post({ note: 'Canopy Music', amount: saved.amount })
  expect((await snapshot()).payments).toMatchObject([{ bill: saved.id, transaction: posted }])
})

it('computes dates from the original anchor across gaps and keeps payments newest first', async () => {
  clock.today = '2028-04-02'
  const saved = await add({ start_date: '2027-12-31', name: 'Month end' })
  const march = await post({ note: saved.name, date: '2028-04-02' })
  const leap = await post({ note: saved.name, date: '2028-02-28' })
  expect((await snapshot()).payments).toMatchObject([
    { index: 3, due_date: '2028-03-31', transaction: march },
    { index: 2, due_date: '2028-02-29', transaction: leap },
  ])
  edit('planning/bills/' + saved.id + '/', 'PATCH', { next_index: 3 })
  expect((await snapshot()).payments).toMatchObject([{ transaction: march }])
})

it('distinguishes the posting of an older plan from a later edit to old evidence', async () => {
  const note = 'River Rentals'
  const earlier = await post({ note })
  const planned = await post({ note, date: '2028-02-02' })
  const saved = await add({ name: note, start_date: '2028-02-02' })
  edit('transactions/' + earlier + '/', 'PATCH', { note: 'RIVER RENTALS' })
  expect((await snapshot()).payments).toEqual([])
  edit('transactions/' + planned + '/', 'PATCH', { is_planned: false, date: clock.today })
  expect((await snapshot()).payments).toMatchObject([{ transaction: planned, bill: saved.id }])
})

it('rejects malformed, missing and stale corrections', async () => {
  const id = await post()
  const path = 'planning/bills/1/payments/' + id + '/'
  const body = { ignored: true, due_date: clock.today }
  expect(edit(path, 'GET').status).toBe(405)
  expect(edit(path, 'POST', body).status).toBe(405)
  for (const patch of [{ ignored: 1 }, { due_date: '2028-02-30' }, { due_date: '2028-02-02' }]) {
    expect(edit(path, 'PUT', { ...body, ...patch }).status).toBe(400)
  }
  expect(edit('planning/bills/2/payments/' + id + '/', 'PUT', body).status).toBe(400)
  expect(edit('planning/bills/999/payments/' + id + '/', 'PUT', body).status).toBe(404)
  edit('transactions/' + id + '/', 'DELETE')
  expect(edit(path, 'PUT', body).status).toBe(404)
})
