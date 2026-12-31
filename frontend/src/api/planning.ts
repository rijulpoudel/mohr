import { isDecimalString } from '../format/money'
import { isValidAccountOrCategoryName } from '../format/name'
import { reportingTimeZone } from '../format/reporting'
import { frequencyLabel, isCalendarDate } from '../planning/calendar'
import type { Charge } from '../planning/detection'
import type {
  Bill, BillInput, PlanningAccount, PlanningData, ReservedExpense, SpendPlan,
} from '../planning/types'
import { getCsrfToken } from './auth'
import { apiFetch, decodeNoContent } from './client'
import { ApiError } from './types'

const billsUrl = '/api/planning/bills/'
const planUrl = '/api/planning/plan/'
const billFields: (keyof BillInput)[] = [
  'name', 'account', 'kind', 'amount', 'frequency', 'start_date', 'next_index', 'paused',
]
const planFields: (keyof SpendPlan)[] = ['account', 'payday', 'essentials', 'other', 'cushion']

function malformed(status: number): never {
  throw new ApiError('Unexpected server response.', status, null, {})
}

function record(value: unknown, size: number): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) &&
    Object.keys(value).length === size
}

function validId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function amount(value: unknown, allowZero = false): boolean {
  return typeof value === 'string' && /^\d{1,10}\.\d{2}$/.test(value) &&
    (allowZero || !/^0+\.00$/.test(value))
}

function isBill(row: unknown): row is Bill {
  return record(row, billFields.length + 1) && validId(row.id) && validId(row.account) &&
    isValidAccountOrCategoryName(row.name) && (row.kind === 'bill' || row.kind === 'subscription') &&
    amount(row.amount) && typeof row.frequency === 'string' && Object.hasOwn(frequencyLabel, row.frequency) &&
    isCalendarDate(row.start_date) && typeof row.paused === 'boolean' &&
    typeof row.next_index === 'number' && Number.isInteger(row.next_index) &&
    row.next_index >= 0 && row.next_index <= 52000
}

function isPlan(row: unknown): row is SpendPlan {
  return record(row, planFields.length) && validId(row.account) && isCalendarDate(row.payday) &&
    amount(row.essentials, true) && amount(row.other, true) && amount(row.cushion, true)
}

function isAccount(row: unknown): row is PlanningAccount {
  if (!record(row, 7) || !validId(row.id) || !isValidAccountOrCategoryName(row.name) ||
      !isDecimalString(row.current_balance) || typeof row.is_archived !== 'boolean') return false
  const { account_type, sync_status, last_synced_at } = row
  if (account_type !== 'checking' && account_type !== 'savings' &&
      account_type !== 'cash' && account_type !== 'credit_card') return false
  if (sync_status === 'manual') return last_synced_at === null
  if (sync_status !== 'current' && sync_status !== 'stale' && sync_status !== 'importing') return false
  if (last_synced_at === null) return sync_status !== 'current'
  return typeof last_synced_at === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(last_synced_at) &&
    isCalendarDate(last_synced_at.slice(0, 10)) && Number.isFinite(Date.parse(last_synced_at))
}

function isExpense(row: unknown): row is ReservedExpense {
  return record(row, 6) && validId(row.id) && validId(row.account) && amount(row.amount) &&
    isCalendarDate(row.date) && typeof row.note === 'string' &&
    (row.status === 'pending' || row.status === 'planned')
}

function distinctRows<T extends { id: number }>(
  value: unknown, valid: (row: unknown) => row is T,
): value is T[] {
  return Array.isArray(value) && value.every(valid) && new Set(value.map(row => row.id)).size === value.length
}

function parsePlanning(payload: unknown, status: number): PlanningData {
  if (status !== 200 || !record(payload, 4)) malformed(status)
  const { accounts, bills, plan, expenses } = payload
  if (!distinctRows(accounts, isAccount) || !distinctRows(bills, isBill) ||
      !distinctRows(expenses, isExpense) || (plan !== null && !isPlan(plan))) malformed(status)

  // A missing account could silently drop a reservation from the estimate.
  const ids = new Set(accounts.map(row => row.id))
  if ((plan && !ids.has(plan.account)) || bills.some(row => !ids.has(row.account)) ||
      expenses.some(row => !ids.has(row.account))) malformed(status)
  return { accounts, bills, plan, expenses }
}

export function fetchPlanning(signal?: AbortSignal): Promise<PlanningData> {
  return apiFetch('/api/planning/', { signal }, parsePlanning)
}

function isCharge(row: unknown): row is Charge {
  return record(row, 6) && validId(row.id) && validId(row.account) && amount(row.amount) &&
    isCalendarDate(row.date) && typeof row.name === 'string' &&
    (row.review === null || row.review === 'tracked' || row.review === 'dismissed')
}

export function fetchChargeHistory(signal?: AbortSignal): Promise<Charge[]> {
  const headers = { 'X-Mohr-Time-Zone': reportingTimeZone() }
  return apiFetch('/api/planning/history/', { signal, headers }, (rows, status) => {
    if (status !== 200 || !distinctRows(rows, isCharge)) malformed(status)
    return rows
  })
}

function billUrl(id: number): string {
  if (!validId(id)) throw new ApiError('Invalid bill id.', null, null, {})
  return billsUrl + id + '/'
}

async function mutation(method: string, body?: string): Promise<RequestInit> {
  const token = await getCsrfToken()
  return { method, headers: { 'X-CSRFToken': token, 'X-Mohr-Time-Zone': reportingTimeZone() }, body }
}

export async function setDismissed(sourceId: number, dismissed: boolean): Promise<void> {
  if (!validId(sourceId)) throw new ApiError('Invalid transaction id.', null, null, {})
  const options = await mutation(dismissed ? 'POST' : 'DELETE')
  await apiFetch('/api/planning/dismissals/' + sourceId + '/', options, decodeNoContent)
}

export async function createBill(input: BillInput, sourceId?: number): Promise<Bill> {
  if (sourceId !== undefined && !validId(sourceId)) throw new ApiError('Invalid transaction id.', null, null, {})
  const body = JSON.stringify({ ...input, source_transaction: sourceId }, [...billFields, 'source_transaction'])
  const options = await mutation('POST', body)
  return apiFetch(billsUrl, options, (row, status) => {
    if (status !== 201 || !isBill(row)) malformed(status)
    return row
  })
}

export async function updateBill(id: number, patch: Partial<BillInput>): Promise<Bill> {
  const url = billUrl(id)
  const options = await mutation('PATCH', JSON.stringify(patch, billFields))
  return apiFetch(url, options, (row, status) => {
    if (status !== 200 || !isBill(row) || row.id !== id) malformed(status)
    return row
  })
}

export async function deleteBill(id: number): Promise<void> {
  await apiFetch(billUrl(id), await mutation('DELETE'), decodeNoContent)
}

export async function saveSpendPlan(plan: SpendPlan): Promise<SpendPlan> {
  const options = await mutation('PUT', JSON.stringify(plan, planFields))
  return apiFetch(planUrl, options, (row, status) => {
    if (status !== 200 || !isPlan(row) || row.account !== plan.account) malformed(status)
    return row
  })
}

export async function deleteSpendPlan(accountId: number): Promise<void> {
  if (!validId(accountId)) throw new ApiError('Invalid account id.', null, null, {})
  const options = await mutation('DELETE', JSON.stringify({ account: accountId }))
  await apiFetch(planUrl, options, decodeNoContent)
}
