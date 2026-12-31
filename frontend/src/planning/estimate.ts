import { decimalToCents } from '../format/money'
import { addDays, dueDate, isCalendarDate } from './calendar'
import { dailyForecast, withPurchase } from './forecast'
import { unpaidDatesThrough } from './payments'
import type { Bill, PlanningAccount, PlanningData, ReservedExpense, SpendPlan } from './types'

export type Reservation = {
  key: string
  name: string
  kind: Bill['kind'] | ReservedExpense['status']
  date: string
  cents: bigint
}
export type Matches = Record<string, string>

export function planAmount(value: string) {
  const match = /^(\d{1,10})(?:\.(\d{1,2}))?$/.exec(value.trim())
  if (!match) return null
  return BigInt(match[1]) + '.' + (match[2] ?? '').padEnd(2, '0')
}

export function centsString(value: bigint) {
  const abs = value < 0n ? -value : value
  return (value < 0n ? '-' : '') + abs / 100n + '.' + String(abs % 100n).padStart(2, '0')
}

export function checkingIssue(account: PlanningAccount | undefined, now: number) {
  if (!account || account.is_archived || account.account_type !== 'checking') {
    return 'Select an active checking account to continue.'
  }
  if (account.sync_status === 'manual') return null
  if (account.sync_status === 'importing') return 'Wait for this account to finish importing, then refresh.'
  const age = now - Date.parse(account.last_synced_at ?? '')
  if (account.sync_status !== 'current' || !Number.isFinite(age) || age < 0 || age > 86_400_000) {
    return 'Refresh this bank in Connections. The estimate needs a successful sync within the last 24 hours.'
  }
  return null
}

export function paydayIssue(payday: string, today: string) {
  if (!isCalendarDate(payday) || payday < today || payday > addDays(today, 366)) {
    return 'Choose a payday from today through the next 366 days.'
  }
  return null
}

// A pending debit can match a schedule. A manual plan can match either.
// Never merge two bank holds or infer a match solely from the amount.
export function matchOptions(row: Reservation, rows: Reservation[]) {
  if (row.kind !== 'planned' && row.kind !== 'pending') return []
  return rows.filter(other => other.kind === 'bill' || other.kind === 'subscription' ||
    (row.kind === 'planned' && other.kind === 'pending'))
}

export function possibleOverlap(row: Reservation, options: Reservation[]) {
  return options.some(other => row.cents === other.cents ||
    (row.name !== '' && row.name.trim().toLowerCase() === other.name.trim().toLowerCase()))
}

function reconcile(rows: Reservation[], matches: Matches, today: string) {
  // Each group may have at most one hold, one schedule and one manual plan.
  // A higher hold or revised bill amount remains fully reserved.
  const groups = new Map<string, Reservation[]>()
  for (const row of rows) {
    const options = matchOptions(row, rows)
    const match = matches[row.key]
    if (!match && possibleOverlap(row, options)) return null
    let key = row.key
    if (match && match !== 'separate') {
      if (!options.some(option => option.key === match)) return null
      const parent = matches[match]
      key = parent && parent !== 'separate' ? parent : match
    }
    const group = groups.get(key) ?? []
    if (group.some(other => other.kind === row.kind)) return null
    group.push(row)
    groups.set(key, group)
  }
  return Array.from(groups, ([key, group]) => {
    // Rows arrive in date order. Reserve the largest amount at the first
    // possible debit, treating all pending holds as already committed.
    const date = group[0].date < today || group.some(row => row.kind === 'pending') ? today : group[0].date
    const cents = group.reduce((max, row) => row.cents > max ? row.cents : max, 0n)
    const source = group.find(row => row.key === key)!
    const name = source.name || group.find(row => row.name)?.name ||
      (source.kind === 'pending' ? 'Pending expense' : 'Planned expense')
    return {
      date, cents, name, kind: source.kind,
      ...(group.length > 1 && { matched: true }),
      ...(source.date !== date && { originalDate: source.date }),
    }
  })
}

export function estimate(
  data: PlanningData, plan: SpendPlan, today: string, now: number,
  matches: Matches = {}, purchase = 0n,
) {
  const account = data.accounts.find(item => item.id === plan.account)
  const rows: Reservation[] = []
  const unavailable = (problem: string) => ({
    problem, rows, reserved: null, projected: null, available: null, forecast: null,
  })
  const issue = checkingIssue(account, now) ?? paydayIssue(plan.payday, today)
  if (!account || issue) return unavailable(issue ?? 'Choose a checking account.')
  for (const bill of data.bills) {
    if (bill.paused || bill.account !== account.id) continue
    const dates = unpaidDatesThrough(bill, plan.payday, data.payments, 401)
    // The number of unpaid occurrences no longer tells us the last index.
    const finalDate = dueDate(bill, 52000)
    if (!dueDate(bill) || dates.length > 400 || (finalDate && finalDate <= plan.payday)) {
      return unavailable('Update the next due date for ' + bill.name + ' in Bills.')
    }
    for (const date of dates) {
      rows.push({
        key: 'bill-' + bill.id + '-' + date, name: bill.name, date,
        kind: bill.kind, cents: decimalToCents(bill.amount),
      })
    }
  }
  for (const expense of data.expenses) {
    if (expense.account !== account.id) continue
    if (expense.status === 'planned' && expense.date > plan.payday) continue
    rows.push({
      key: 'expense-' + expense.id, name: expense.note, date: expense.date,
      kind: expense.status, cents: decimalToCents(expense.amount),
    })
  }
  rows.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name))
  const charges = reconcile(rows, matches, today)
  if (!charges) return unavailable('Review possible overlaps below. Match each charge once or count it separately.')
  const reserved = charges.reduce((sum, row) => sum + row.cents, 0n)
  const base = dailyForecast(decimalToCents(account.current_balance), plan, today, charges)
  const forecast = withPurchase(base, purchase)
  const projected = forecast.days.at(-1)!.balance
  return { problem: null, rows, reserved, projected, available: projected - forecast.cushion, forecast }
}
