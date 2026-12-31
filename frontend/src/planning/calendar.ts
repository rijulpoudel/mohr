import type { BillInput, Frequency } from './types'

export const frequencyLabel: Record<Frequency, string> = {
  weekly: 'Weekly',
  biweekly: 'Every 2 weeks',
  monthly: 'Monthly',
  quarterly: 'Quarterly',
  yearly: 'Yearly',
}

const dayLabel = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' })

// ISO date-only strings parse at UTC midnight. Keep all calendar arithmetic
// in UTC so neither daylight saving nor the viewer's zone shifts a due date.
function isoDay(date: Date): string {
  const year = date.getUTCFullYear()
  return year >= 1 && year <= 9999 ? date.toISOString().slice(0, 10) : ''
}

export function isCalendarDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    isoDay(new Date(value)) === value
}

export function formatDay(date: string): string {
  return isCalendarDate(date) ? dayLabel.format(new Date(date)) : ''
}

export function addDays(date: string, n: number): string {
  if (!isCalendarDate(date) || !Number.isSafeInteger(n)) return ''
  const day = new Date(date)
  day.setUTCDate(day.getUTCDate() + n)
  return isoDay(day)
}

export function dueDate(bill: BillInput, index = bill.next_index): string | null {
  if (!Number.isInteger(index) || index < 0 || index > 52000) return null
  if (!isCalendarDate(bill.start_date)) return null

  const date = new Date(bill.start_date)
  if (bill.frequency === 'weekly' || bill.frequency === 'biweekly') {
    const days = bill.frequency === 'weekly' ? 7 : 14
    date.setUTCDate(date.getUTCDate() + index * days)
  } else {
    // Recompute from the original day each time so a short February
    // cannot move a January 31 bill to March 28.
    const months = { monthly: 1, quarterly: 3, yearly: 12 }[bill.frequency]
    const anchor = date.getUTCDate()
    date.setUTCMonth(date.getUTCMonth() + index * months + 1, 0)
    date.setUTCDate(Math.min(anchor, date.getUTCDate()))
  }
  return isoDay(date) || null
}

export function datesThrough(bill: BillInput, through: string, limit = 400): string[] {
  if (bill.paused || !isCalendarDate(through) || !Number.isSafeInteger(limit)) return []
  const dates: string[] = []
  for (let index = bill.next_index; dates.length < limit; index++) {
    const date = dueDate(bill, index)
    if (!date || date > through) break
    dates.push(date)
  }
  return dates
}
