import { isDecimalString } from '../format/money'
import { isValidBudgetMonth } from '../format/month'
import { apiFetch } from './client'
import { ApiError } from './types'

export type TrendMonth = {
  month: string
  income: string
  expenses: string
  transaction_count: number
}

// Month 1 is January 0001. Calendar arithmetic avoids local time and DST.
function monthNumber(month: string): number {
  const [year, index] = month.split('-').map(Number)
  return (year - 1) * 12 + index
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isTrendMonth(value: unknown, expected: number): value is TrendMonth {
  if (!isRecord(value) || Object.keys(value).length !== 4) return false
  const { month, income, expenses, transaction_count } = value
  return (
    typeof month === 'string' &&
    isValidBudgetMonth(month) &&
    monthNumber(month) === expected &&
    isDecimalString(income) &&
    !income.startsWith('-') &&
    // Refunds can exceed the amount spent this month.
    isDecimalString(expenses) &&
    typeof transaction_count === 'number' &&
    Number.isSafeInteger(transaction_count) &&
    transaction_count >= 0
  )
}

export async function fetchTrend(month: string, signal?: AbortSignal): Promise<TrendMonth[]> {
  if (!isValidBudgetMonth(month)) {
    throw new ApiError('Invalid month.', null, null, {})
  }
  const end = monthNumber(month)
  const length = Math.min(6, end)
  return apiFetch(
    `/api/dashboard/trend/?month=${month}`,
    { signal },
    (payload, status) => {
      if (
        status !== 200 ||
        !isRecord(payload) ||
        Object.keys(payload).length !== 1 ||
        !Array.isArray(payload.months) ||
        payload.months.length !== length ||
        !payload.months.every((row, i) => isTrendMonth(row, end - length + 1 + i))
      ) {
        throw new ApiError('Unexpected server response.', status, null, {})
      }
      return payload.months
    },
  )
}
