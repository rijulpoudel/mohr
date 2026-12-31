import { isValidAccountOrCategoryName } from '../format/name'
import { normalizeTransactionAmount } from '../format/transactionAmount'
import { addDays, isCalendarDate } from '../planning/calendar'
import { merchant, type Charge } from '../planning/detection'
import type { Bill, Frequency, Payment, PlanningData, SpendPlan } from '../planning/types'
import { DemoError, nextId, type DemoLedger, type DemoMethod } from './model'
import { demoAccounts, newestFirst, posted } from './reports'

export type DemoPlanning = Pick<PlanningData, 'bills' | 'plan'> & {
  // A review stays with the original account and merchant if a charge changes.
  reviews: Map<string, 'dismissed' | number>
  ignored: Pick<Payment, 'bill' | 'transaction' | 'due_date'>[]
  // Use insertion order so even two edits in the same millisecond have a
  // definite order. All sample charges precede the initial schedules.
  lastCharge: number
  chargeOrder: Map<number, number>
  billOrder: Map<number, number>
}

export function reviewKey(account: number, name: string) {
  const normalized = merchant(name)
  return normalized && account + ':' + normalized
}

export function seedPlanning(today: string): DemoPlanning {
  const account = 1
  const bills: Bill[] = []
  function schedule(
    days: number, kind: Bill['kind'], name: string, amount: string, frequency: Frequency = 'monthly',
  ) {
    bills.push({
      id: bills.length + 1, account, kind, name, amount, frequency,
      start_date: addDays(today, days), next_index: 0, paused: false,
    })
  }
  schedule(0, 'bill', 'Ridge Mobile', '56.00')
  schedule(2, 'bill', 'Maplewood Apartments', '1580.00')
  schedule(5, 'bill', 'Coastal Electric', '121.12')
  schedule(8, 'subscription', 'Streamline', '15.99')
  schedule(10, 'bill', 'Fiber Internet', '49.00')
  schedule(14, 'subscription', 'Summit Fitness', '72.00', 'quarterly')
  schedule(21, 'bill', 'City Rail Pass', '80.00')
  schedule(25, 'subscription', 'Cloud Album', '39.99', 'yearly')
  return {
    bills,
    reviews: new Map(),
    ignored: [],
    lastCharge: 0,
    chargeOrder: new Map(),
    billOrder: new Map(),
    plan: {
      account, payday: addDays(today, 14), essentials: '360.00', other: '702.79', cushion: '10000.00',
    },
  }
}

// Rebuild balances and reservations on every read. Posting a planned expense
// moves it from the reserved list into the ledger balance in one step.
export function planningSnapshot(ledger: DemoLedger, planning: DemoPlanning): PlanningData {
  return {
    bills: planning.bills,
    plan: planning.plan,
    accounts: demoAccounts(ledger).map(row => ({
      id: row.id, name: row.name, account_type: row.account_type,
      current_balance: row.current_balance, is_archived: row.is_archived,
      sync_status: row.sync_pending ? 'importing' : 'manual', last_synced_at: null,
    })),
    expenses: ledger.transactions
      .filter(t => t.transaction_type === 'expense' && (t.is_pending || t.is_planned))
      .sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id)
      .map(t => ({
        id: t.id, account: t.account, date: t.date, amount: t.amount,
        note: t.note || t.provider_name, status: t.is_pending ? 'pending' : 'planned',
      })),
  }
}

export function paymentHistory(ledger: DemoLedger, planning: DemoPlanning, today: string): Charge[] {
  const active = new Set(ledger.accounts.filter(a => !a.is_archived).map(a => a.id))
  const charges: Charge[] = []
  for (const row of posted(ledger).sort(newestFirst)) {
    if (!active.has(row.account) || row.transaction_type !== 'expense' ||
        row.is_transfer || row.refund_category !== null || row.date > today) continue
    const name = row.provider_name.trim() || row.note.trim()
    if (!name) continue
    const { id, account, date, amount } = row
    const link = planning.reviews.get(reviewKey(account, name))
    charges.push({ id, account, name, date, amount, review: typeof link === 'number' ? 'tracked' : link ?? null })
  }
  return charges
}

function reviewSource(ledger: DemoLedger, planning: DemoPlanning, today: string, id: unknown) {
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) {
    throw new DemoError('Choose a valid payment.', 'source_transaction')
  }
  const charge = paymentHistory(ledger, planning, today).find(row => row.id === id)
  if (!charge) throw new DemoError('Not found.', undefined, 404)
  const key = reviewKey(charge.account, charge.name)
  if (!key) throw new DemoError('Not found.', undefined, 404)
  if (charge.review === 'tracked') throw new DemoError('This payment is already tracked.')
  return { ...charge, key }
}

export function writeDismissal(
  ledger: DemoLedger,
  planning: DemoPlanning,
  method: 'POST' | 'DELETE',
  id: number,
  today: string,
) {
  if (!Number.isSafeInteger(id) || id < 1) throw new DemoError('Not found.', undefined, 404)
  const { key } = reviewSource(ledger, planning, today, id)
  if (method === 'POST') planning.reviews.set(key, 'dismissed')
  else planning.reviews.delete(key)
}

function reserve(body: Record<string, unknown>, field: 'essentials' | 'other' | 'cushion') {
  const raw = body[field]
  if (typeof raw === 'string' && /^0{1,10}(?:\.0{1,2})?$/.test(raw)) return '0.00'
  const amount = typeof raw === 'string' && normalizeTransactionAmount(raw)
  if (!amount) throw new DemoError('Enter zero or a positive amount with up to two decimal places.', field)
  return amount
}

export function writePlan(
  ledger: DemoLedger,
  planning: DemoPlanning,
  method: 'PUT' | 'DELETE',
  body: Record<string, unknown>,
): SpendPlan | null {
  if (method === 'DELETE') {
    const { account } = body
    if (typeof account !== 'number' || !Number.isSafeInteger(account) || account <= 0) {
      throw new DemoError('Choose a valid account.', 'account')
    }
    if (planning.plan?.account !== account) throw new DemoError('Not found.', undefined, 404)
    planning.plan = null
    return null
  }
  const account = ledger.accounts.find(row => row.id === body.account)
  if (!account || account.is_archived || account.account_type !== 'checking') {
    throw new DemoError('Choose an active checking account.', 'account')
  }
  if (!isCalendarDate(body.payday)) throw new DemoError('Enter a valid payday.', 'payday')
  planning.plan = {
    account: account.id, payday: body.payday, essentials: reserve(body, 'essentials'),
    other: reserve(body, 'other'), cushion: reserve(body, 'cushion'),
  }
  return planning.plan
}

export function writeBill(
  ledger: DemoLedger,
  planning: DemoPlanning,
  method: DemoMethod,
  id: number | null,
  body: Record<string, unknown>,
  today: string,
): Bill | null {
  const { bills } = planning
  const index = bills.findIndex(bill => bill.id === id)
  const previous = bills[index]
  if (method !== 'POST' && !previous) throw new DemoError('Not found.', undefined, 404)
  if (method === 'DELETE') {
    bills.splice(index, 1)
    planning.ignored = planning.ignored.filter(item => item.bill !== id)
    planning.billOrder.delete(previous.id)
    for (const [source, linked] of planning.reviews) {
      if (linked === id) planning.reviews.delete(source)
    }
    return null
  }
  const fields: Record<string, unknown> = { ...previous, ...body }
  const account = ledger.accounts.find(row => row.id === fields.account)
  if (!account || (account.is_archived && 'account' in body)) {
    throw new DemoError('Choose an active account.', 'account')
  }
  const { kind, frequency, start_date, next_index, paused } = fields
  const name = typeof fields.name === 'string' ? fields.name.trim() : ''
  if (!isValidAccountOrCategoryName(name) || name.includes('\u0000') || /[\uD800-\uDFFF]/u.test(name)) {
    throw new DemoError('Enter a name with 1 to 100 characters.', 'name')
  }
  const amount = typeof fields.amount === 'string' && normalizeTransactionAmount(fields.amount)
  if (!amount) throw new DemoError('Enter a positive amount with up to two decimal places.', 'amount')
  if (kind !== 'bill' && kind !== 'subscription') throw new DemoError('Choose a type.', 'kind')
  if (frequency !== 'weekly' && frequency !== 'biweekly' && frequency !== 'monthly' &&
      frequency !== 'quarterly' && frequency !== 'yearly') {
    throw new DemoError('Choose how often this repeats.', 'frequency')
  }
  if (!isCalendarDate(start_date)) throw new DemoError('Enter a valid date.', 'start_date')
  if (typeof next_index !== 'number' || !Number.isInteger(next_index) || next_index < 0 || next_index > 52000) {
    throw new DemoError('Choose a valid occurrence.', 'next_index')
  }
  if (typeof paused !== 'boolean') throw new DemoError('Invalid pause choice.', 'paused')
  const saved: Bill = {
    id: previous?.id ?? nextId(bills), account: account.id,
    name, amount, kind, frequency, start_date, next_index, paused,
  }
  if ('source_transaction' in body) {
    if (method !== 'POST') throw new DemoError('A payment can only be linked when creating a schedule.')
    const charge = reviewSource(ledger, planning, today, body.source_transaction)
    if (charge.account !== account.id) throw new DemoError('Choose the payment’s original account.', 'account')
    if (charge.review === 'dismissed') throw new DemoError('Restore this suggestion before saving it.')
    planning.reviews.set(charge.key, saved.id)
  }
  if (previous) bills[index] = saved
  else {
    planning.billOrder.set(saved.id, planning.lastCharge)
    bills.push(saved)
  }
  return saved
}
