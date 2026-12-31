import type { AccountType } from '../api/accounts'

export type Frequency = 'weekly' | 'biweekly' | 'monthly' | 'quarterly' | 'yearly'
export interface BillInput {
  name: string
  account: number
  kind: 'bill' | 'subscription'
  amount: string
  frequency: Frequency
  start_date: string
  next_index: number
  paused: boolean
}

export interface Bill extends BillInput {
  id: number
}

export interface SpendPlan {
  account: number
  payday: string
  essentials: string
  other: string
  cushion: string
}

export interface PlanningAccount {
  id: number
  name: string
  account_type: AccountType
  current_balance: string
  is_archived: boolean
  sync_status: 'manual' | 'current' | 'importing' | 'stale'
  last_synced_at: string | null
}

export interface ReservedExpense {
  id: number
  account: number
  amount: string
  date: string
  note: string
  status: 'pending' | 'planned'
}

export interface Payment {
  bill: number
  transaction: number
  index: number
  due_date: string
  date: string
  amount: string
  name: string
  ignored: boolean
}

export interface PlanningData {
  bills: Bill[]
  plan: SpendPlan | null
  accounts: PlanningAccount[]
  expenses: ReservedExpense[]
  payments?: Payment[]
}
