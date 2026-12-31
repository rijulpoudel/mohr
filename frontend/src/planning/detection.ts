import { decimalToCents } from '../format/money'
import { addDays, cycleDate, dueDate, frequencyLabel, isCalendarDate } from './calendar'
import type { Bill, BillInput, Frequency } from './types'

export type Charge = {
  id: number
  account: number
  date: string
  amount: string
  name: string
  review: null | 'dismissed' | 'tracked'
}

export type Suggestion = {
  input: BillInput
  charges: Charge[]
  sourceId: number
  dismissed: boolean
}

const generic = /^(?:atm(?: withdrawal)?|withdrawal|cash|debit|credit card|(?:card )?(?:purchase|payment)|expense|grocery|groceries|food|gas|shopping|uncategorized)$/
const subscriptions = /\b(?:subscription|membership|streaming|music|fitness|gym|premium|cloud|netflix|spotify|hulu|disney|youtube|audible|apple com bill)\b/

function displayName(name: string) {
  return name.normalize('NFKC').trim().replace(/\s+/g, ' ')
    .replace(/^(?:pos |ach |debit card )?(?:purchase|debit|payment)(?: |$)/i, '')
    .replace(/[#*]\d{4,}$/, '').trim()
}

// Keep the review key in sync with planning/history.py.
export function merchant(name: string) {
  return displayName(name).toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim()
}

function specific(normalized: string) {
  return /\p{L}/u.test(normalized) && !generic.test(normalized)
}

export function isSpecificMerchant(name: string) {
  return specific(merchant(name))
}

// Use the most recent run of similar payments. A previous price or a
// one-off purchase must not set the estimate for the current schedule.
function recentCharges(rows: Charge[]) {
  let start = rows.length - 1
  let low = decimalToCents(rows[start].amount)
  let high = low
  while (start > 0) {
    const cents = decimalToCents(rows[start - 1].amount)
    if (cents < low) low = cents
    if (cents > high) high = cents
    if (high * 10n > low * 11n) break
    start--
  }
  return rows.slice(start)
}

type Pattern = {
  frequency: Frequency
  start_date: string
  next_index: number
  first: number
  error: number
}

// Try up to four recent anchors to retain February 29 for annual bills.
// Prefer the longest consecutive run, then the smallest posting drift.
function fit(rows: Charge[]): Pattern | null {
  const end = rows.length
  if (end < 3) return null
  let best: Pattern | null = null
  for (const frequency of Object.keys(frequencyLabel) as Frequency[]) {
    for (let anchor = Math.max(0, end - 4); anchor < end; anchor++) {
      const start = rows[anchor].date
      let first = end, error = 0
      while (first > 0) {
        const expected = cycleDate(start, frequency, first - 1 - anchor)
        if (!expected) break
        const days = Math.abs(Date.parse(rows[first - 1].date) - Date.parse(expected)) / 86_400_000
        if (days > 2) break
        error += days
        first--
      }
      if (end - first < 3 || rows[first - 1]?.date === rows[first].date) continue
      if (!best || first < best.first || (first === best.first && error < best.error)) {
        best = { frequency, start_date: start, next_index: end - anchor, first, error }
      }
    }
  }
  return best
}

export function detectRecurring(charges: Charge[], bills: Bill[], today: string): Suggestion[] {
  if (!isCalendarDate(today)) return []
  const tracked = new Set(bills.map(bill => bill.account + ':' + merchant(bill.name)))
  const groups = new Map<string, Charge[]>()
  for (const row of charges) {
    const name = merchant(row.name)
    const key = row.account + ':' + name
    if (tracked.has(key) || !specific(name) || row.date > today) continue
    const rows = groups.get(key) ?? []
    rows.push(row)
    groups.set(key, rows)
  }

  const suggestions: Suggestion[] = []
  const earliest = addDays(today, -2)
  for (const group of groups.values()) {
    // Decisions apply to the merchant on this account, even if the user
    // renamed the bill or its original charge is outside the latest run.
    if (group.length < 3 || group.some(row => row.review === 'tracked')) continue
    group.sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id)
    const recent = recentCharges(group)
    const match = fit(recent)
    if (!match) continue
    const last = recent[recent.length - 1]
    const input: BillInput = {
      name: Array.from(displayName(last.name)).slice(0, 100).join(''),
      account: last.account, kind: subscriptions.test(merchant(last.name)) ? 'subscription' : 'bill',
      amount: last.amount, frequency: match.frequency,
      start_date: match.start_date, next_index: match.next_index, paused: false,
    }
    const next = dueDate(input)
    if (!next || next < earliest) continue
    const dismissed = group.some(row => row.review === 'dismissed')
    // A bank sync can bring in older dates, but new rows have higher IDs.
    const source = group.reduce((a, b) => a.id < b.id ? a : b)
    suggestions.push({
      input, charges: recent.slice(match.first), sourceId: source.id,
      dismissed,
    })
  }
  return suggestions.sort((a, b) => dueDate(a.input)!.localeCompare(dueDate(b.input)!) ||
    a.input.name.localeCompare(b.input.name))
}
