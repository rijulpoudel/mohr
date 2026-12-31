import { decimalToCents } from '../format/money'
import { addDays } from './calendar'
import type { Bill, ReservedExpense, SpendPlan } from './types'

export type ForecastItem = {
  name: string
  kind: Bill['kind'] | ReservedExpense['status'] | 'essentials' | 'other' | 'purchase'
  cents: bigint
  matched?: boolean
  originalDate?: string
}
export type ForecastDay = { date: string, balance: bigint, items: ForecastItem[] }
export type Forecast = { opening: bigint, cushion: bigint, days: ForecastDay[] }

export function dailyForecast(
  opening: bigint, plan: SpendPlan, today: string, reservations: (ForecastItem & { date: string })[],
): Forecast {
  const byDate = new Map<string, ForecastItem[]>()
  for (const { date, ...item } of reservations) {
    const items = byDate.get(date) ?? []
    items.push(item)
    byDate.set(date, items)
  }

  // Both endpoints are ISO calendar dates at UTC midnight. Include payday
  // itself because a debit can clear before the deposit arrives.
  const count = (Date.parse(plan.payday) - Date.parse(today)) / 86_400_000 + 1
  const essentials = decimalToCents(plan.essentials)
  const daily = essentials / BigInt(count)
  const extraDays = essentials % BigInt(count)
  const other = decimalToCents(plan.other)
  let balance = opening
  const days = Array.from({ length: count }, (_, index) => {
    const date = addDays(today, index)
    const items = byDate.get(date) ?? []
    if (index === 0 && other > 0n) items.push({ name: 'Other payments', kind: 'other', cents: other })
    // Spend the leftover pennies first so each daily share differs by at most one cent.
    const share = daily + (BigInt(index) < extraDays ? 1n : 0n)
    if (share > 0n) items.push({ name: 'Essentials', kind: 'essentials', cents: share })
    for (const item of items) balance -= item.cents
    return { date, balance, items }
  })
  return { opening, cushion: decimalToCents(plan.cushion), days }
}

export function withPurchase(forecast: Forecast, cents: bigint): Forecast {
  if (cents <= 0n) return forecast
  const preview: ForecastItem = { name: 'Purchase preview', kind: 'purchase', cents }
  const days = forecast.days.map((day, index) => ({
    date: day.date,
    balance: day.balance - cents,
    items: index === 0 ? [...day.items, preview] : day.items,
  }))
  return { ...forecast, days }
}
