import { dueDate, isCalendarDate } from '../planning/calendar'
import { isSpecificMerchant } from '../planning/detection'
import type { Bill, Payment } from '../planning/types'
import { DemoError, type DemoLedger } from './model'
import { paymentHistory, reviewKey, type DemoPlanning } from './planning'

// Every supported frequency has at most one due date within two days of a
// charge. Search by index so a long-overdue bill still uses its original day.
function occurrence(bill: Bill, date: string) {
  const posted = Date.parse(date)
  let first = 0
  let last = 52000
  while (first <= last) {
    const index = Math.floor((first + last) / 2)
    const due = dueDate(bill, index)
    if (due && Math.abs(Date.parse(due) - posted) <= 2 * 86_400_000) {
      return { index, due_date: due }
    }
    if (!due || due > date) last = index - 1
    else first = index + 1
  }
}

export function matchedPayments(ledger: DemoLedger, planning: DemoPlanning, today: string): Payment[] {
  const linked = new Map<number, string>()
  for (const [key, id] of planning.reviews) {
    if (typeof id === 'number') linked.set(id, key)
  }
  const active = planning.bills.filter(bill => !bill.paused).map(bill => {
    const original = linked.get(bill.id)
    const key = original?.startsWith(bill.account + ':') ? original : reviewKey(bill.account, bill.name)
    return { bill, key }
  })
  const candidates: Payment[] = []
  const perCharge = new Map<number, number>()
  const perDate = new Map<string, number>()
  for (const { id, account, amount, name, date } of paymentHistory(ledger, planning, today)) {
    if (!isSpecificMerchant(name)) continue
    const key = reviewKey(account, name)
    for (const row of active) {
      const { bill } = row
      if (row.key !== key || amount !== bill.amount) continue
      const due = occurrence(bill, date)
      if (!due) continue
      // A past charge used as evidence for a new schedule cannot also
      // count as an early payment of the next cycle.
      if (date < due.due_date && (planning.chargeOrder.get(id) ?? 0) <= (planning.billOrder.get(bill.id) ?? 0)) continue
      // A manually handled occurrence could have used this charge already.
      // Count it as a competing match before omitting it from the schedule.
      perCharge.set(id, (perCharge.get(id) ?? 0) + 1)
      if (due.index < bill.next_index) continue
      const ignored = planning.ignored.some(item =>
        item.transaction === id && item.bill === bill.id && item.due_date === due.due_date)
      candidates.push({ bill: bill.id, transaction: id, ...due, date, amount, name, ignored })
      const cycle = bill.id + ':' + due.index
      perDate.set(cycle, (perDate.get(cycle) ?? 0) + 1)
    }
  }
  // Count both directions before filtering. Ignoring an assignment must
  // never move the charge to another bill.
  return candidates.filter(item => perCharge.get(item.transaction) === 1 &&
    perDate.get(item.bill + ':' + item.index) === 1)
    .sort((a, b) => b.date.localeCompare(a.date) || b.transaction - a.transaction)
}

export function writePayment(
  ledger: DemoLedger, planning: DemoPlanning, today: string, bill: number,
  transaction: number, body: Record<string, unknown>,
) {
  const { ignored, due_date } = body
  if (typeof ignored !== 'boolean' || !isCalendarDate(due_date)) throw new DemoError('Invalid payment correction.')
  if (!planning.bills.some(row => row.id === bill) || !ledger.transactions.some(row => row.id === transaction)) {
    throw new DemoError('Not found.', undefined, 404)
  }
  const same = (item: Pick<Payment, 'bill' | 'transaction' | 'due_date'>) =>
    item.bill === bill && item.transaction === transaction && item.due_date === due_date
  const current = matchedPayments(ledger, planning, today).find(same)
  if (!current) throw new DemoError('This match changed. Refresh bills and try again.')
  if (current.ignored === ignored) return
  if (ignored) planning.ignored.push({ bill, transaction, due_date })
  else planning.ignored = planning.ignored.filter(item => !same(item))
}
