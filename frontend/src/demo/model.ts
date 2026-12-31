import type { Account } from '../api/accounts'
import type { Budget } from '../api/budgets'
import type { Category } from '../api/categories'
import type { Transaction } from '../api/transactions'

export type DemoAccount = Omit<Account, 'current_balance'>
export type DemoBudget = Omit<Budget, 'spent' | 'remaining'>
export interface DemoLedger {
  accounts: DemoAccount[]
  categories: Category[]
  transactions: Transaction[]
  budgets: DemoBudget[]
}

export type DemoMethod = 'POST' | 'PATCH' | 'DELETE'

export class DemoError extends Error {
  readonly field?: string
  readonly status: number

  constructor(message: string, field?: string, status = 400) {
    super(message)
    this.field = field
    this.status = status
  }
}

export function nextId(rows: { id: number }[]): number {
  return rows.reduce((last, row) => Math.max(last, row.id), 0) + 1
}

export function fromCents(value: bigint): string {
  const magnitude = value < 0n ? -value : value
  return `${value < 0n ? '-' : ''}${magnitude / 100n}.${String(magnitude % 100n).padStart(2, '0')}`
}
