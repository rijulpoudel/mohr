import type { Account } from '../api/accounts'
import type { Budget } from '../api/budgets'
import type { CashFlowSummary } from '../api/cashFlow'
import type { DashboardSummary } from '../api/dashboard'
import type { Transaction } from '../api/transactions'
import type { TrendMonth } from '../api/trend'
import { isSettledRow } from '../format/ledger'
import { decimalToCents, sumMoney } from '../format/money'
import { fromCents, type DemoLedger } from './model'

function byCreation(a: { created_at: string, id: number }, b: typeof a): number {
  return a.created_at.localeCompare(b.created_at) || a.id - b.id
}

export function newestFirst(a: Transaction, b: Transaction): number {
  return b.date.localeCompare(a.date) || byCreation(b, a)
}

export function demoTransactions(ledger: DemoLedger, query: URLSearchParams): Transaction[] {
  const account = query.get('account')
  const category = query.get('category')
  const type = query.get('transaction_type')
  const start = query.get('start_date')
  const end = query.get('end_date')
  const search = query.get('search')?.trim().toLowerCase()
  return ledger.transactions.filter((t) =>
    (!account || t.account === Number(account)) &&
    (!category || (t.refund_category ?? t.category) === Number(category)) &&
    (!type || t.transaction_type === type) &&
    (!start || t.date >= start) && (!end || t.date <= end) &&
    (!search || t.note.toLowerCase().includes(search) || t.provider_name.toLowerCase().includes(search))
  ).sort(newestFirst)
}

export function posted(ledger: DemoLedger) {
  const pending = new Set(ledger.accounts.filter((a) => a.sync_pending).map((a) => a.id))
  return ledger.transactions.filter((t) => isSettledRow(t, pending))
}

export function demoAccounts(ledger: DemoLedger): Account[] {
  const balances = new Map(ledger.accounts.map((a) => [a.id, decimalToCents(a.opening_balance)]))
  for (const t of posted(ledger)) {
    const amount = decimalToCents(t.amount)
    const balance = balances.get(t.account) ?? 0n
    balances.set(t.account, t.transaction_type === 'income' ? balance + amount : balance - amount)
  }
  return ledger.accounts.map((account) => ({
    ...account, current_balance: fromCents(balances.get(account.id) ?? 0n),
  })).sort(byCreation)
}

type Group = { id: number, name: string, cents: bigint, count: number, income: boolean }

// Reports retain archived categories, skip transfers and offset spending by
// refunds. The ledger above always preserves the actual direction of money.
function monthlyGroups(ledger: DemoLedger) {
  const categories = new Map(ledger.categories.map((c) => [c.id, c]))
  const months = new Map<string, Map<number, Group>>()
  for (const t of posted(ledger)) {
    if (t.is_transfer) continue
    const category = categories.get(t.refund_category ?? t.category)
    if (!category) continue
    const month = t.date.slice(0, 7)
    const groups = months.get(month) ?? new Map<number, Group>()
    const { id, name, category_type } = category
    const group = groups.get(id) ?? { id, name, cents: 0n, count: 0, income: category_type === 'income' }
    const amount = decimalToCents(t.amount)
    group.cents += t.refund_category === null ? amount : -amount
    group.count++
    groups.set(id, group)
    months.set(month, groups)
  }
  return months
}

export function demoBudgets(ledger: DemoLedger): Budget[] {
  const months = monthlyGroups(ledger)
  return ledger.budgets.map((budget) => {
    const group = months.get(budget.month.slice(0, 7))?.get(budget.category)
    const spent = group && !group.income ? group.cents : 0n
    return {
      ...budget, spent: fromCents(spent),
      remaining: fromCents(decimalToCents(budget.budgeted) - spent),
    }
  }).sort((a, b) => b.month.localeCompare(a.month) || byCreation(a, b))
}

function monthTotals(month: string, groups?: Map<number, Group>): TrendMonth {
  let income = 0n
  let expenses = 0n
  let count = 0
  for (const group of groups?.values() ?? []) {
    if (group.income) income += group.cents
    else expenses += group.cents
    count += group.count
  }
  return { month, income: fromCents(income), expenses: fromCents(expenses), transaction_count: count }
}

export function demoCashFlow(ledger: DemoLedger, month: string): CashFlowSummary {
  const groups = monthlyGroups(ledger).get(month)
  const totals = monthTotals(month, groups)
  const ordered = Array.from(groups?.values() ?? []).sort((a, b) => {
    if (a.cents !== b.cents) return a.cents > b.cents ? -1 : 1
    return a.name.localeCompare(b.name) || a.id - b.id
  })
  const categories = (income: boolean) => ordered.filter((g) => g.income === income).map((g) => ({
    category_id: g.id, category_name: g.name, amount: fromCents(g.cents), transaction_count: g.count,
  }))
  return {
    ...totals,
    net: fromCents(decimalToCents(totals.income) - decimalToCents(totals.expenses)),
    income_categories: categories(true),
    expense_categories: categories(false),
  }
}

export function demoTrend(ledger: DemoLedger, month: string): TrendMonth[] {
  const months = monthlyGroups(ledger)
  const rows: TrendMonth[] = []
  const cursor = new Date(month + '-01T00:00:00Z')
  while (rows.length < 6 && cursor.getUTCFullYear() > 0) {
    const key = cursor.toISOString().slice(0, 7)
    rows.unshift(monthTotals(key, months.get(key)))
    cursor.setUTCMonth(cursor.getUTCMonth() - 1)
  }
  return rows
}

export function demoDashboard(ledger: DemoLedger, month: string): DashboardSummary {
  const totals = monthTotals(month, monthlyGroups(ledger).get(month))
  const active = demoAccounts(ledger).filter((a) => !a.is_archived)
  const budgets = demoBudgets(ledger).filter((b) => b.month === month + '-01')
  return {
    total_balance: sumMoney(active.map((a) => a.current_balance)),
    current_month_income: totals.income,
    current_month_expenses: totals.expenses,
    total_budgeted: sumMoney(budgets.map((b) => b.budgeted)),
    remaining_budget: sumMoney(budgets.map((b) => b.remaining)),
    recent_transactions: posted(ledger).sort(newestFirst).slice(0, 5),
  }
}
