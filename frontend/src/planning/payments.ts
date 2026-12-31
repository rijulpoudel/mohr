import { datesThrough, dueDate } from './calendar'
import type { Bill, Payment } from './types'

function paidIndices(bill: Bill, payments: Payment[]) {
  const indices = new Set<number>()
  for (const payment of payments) {
    if (payment.ignored || payment.bill !== bill.id || payment.index < bill.next_index) continue
    if (payment.amount === bill.amount && payment.due_date === dueDate(bill, payment.index)) {
      indices.add(payment.index)
    }
  }
  return indices
}

// Keep the saved index intact. A correction or reversal can reopen an earlier date.
export function nextUnpaid(bill: Bill, payments: Payment[] = []): Bill {
  if (bill.paused || !payments.length) return bill
  const paid = paidIndices(bill, payments)
  let next = bill.next_index
  while (paid.has(next)) next++
  return { ...bill, next_index: next }
}

export function unpaidDatesThrough(bill: Bill, through: string, payments: Payment[] = [], limit = 400): string[] {
  if (!Number.isSafeInteger(limit) || limit <= 0) return []
  const paid = paidIndices(bill, payments)
  if (!paid.size) return datesThrough(bill, through, limit)
  // Later payments can clear before earlier ones. Count only unpaid dates
  // against the limit so a gap cannot hide a future reservation.
  const dates = datesThrough(bill, through, Math.min(Number.MAX_SAFE_INTEGER, limit + paid.size))
  return dates.filter((_, offset) => !paid.has(bill.next_index + offset)).slice(0, limit)
}
