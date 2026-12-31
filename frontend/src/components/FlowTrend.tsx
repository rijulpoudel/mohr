import { useEffect, useId, useState } from 'react'
import { fetchTrend, type TrendMonth } from '../api/trend'
import { ApiError } from '../api/types'
import { useAuth } from '../auth/AuthContext'
import { decimalToCents, formatMoney } from '../format/money'
import { formatMonthLabel } from '../format/month'
import styles from './FlowTrend.module.css'

const compact = new Intl.NumberFormat('en-US', {
  notation: 'compact',
  maximumFractionDigits: 2,
})

function tickLabel(cents: bigint) {
  const amount = cents < 0n ? -cents : cents
  if (amount >= 10n ** 17n) {
    return new Intl.NumberFormat('en-US', { notation: 'scientific' }).format(cents / 100n)
  }
  const fraction = amount % 100n
  const decimal = fraction === 0n ? '' : `.${String(fraction).padStart(2, '0')}`
  return `${cents < 0n ? '−' : ''}$${compact.format(amount / 100n)}${decimal}`
}

// Aim for four intervals with round labels. Anchor both series at zero,
// reserving space below it only when a month has net refunds.
function chartScale(months: TrendMonth[]) {
  let low = 0n
  let high = 0n
  for (const { income, expenses } of months) {
    for (const cents of [decimalToCents(income), decimalToCents(expenses)]) {
      if (cents > high) high = cents
      if (cents < low) low = cents
    }
  }
  if (low === high) return null
  const target = (high - low + 3n) / 4n
  const unit = 10n ** BigInt(String(target).length - 1)
  const step = ((target + unit - 1n) / unit) * unit
  const start = -((-low + step - 1n) / step) * step
  const end = ((high + step - 1n) / step) * step
  const ticks: bigint[] = []
  for (let value = start; value <= end; value += step) ticks.push(value)

  // Only the relative position on the page needs floating-point precision.
  function percent(value: bigint) {
    return `${Number((value * 1_000_000n) / (end - start)) / 10_000}%`
  }

  return {
    ticks,
    position: (value: bigint) => percent(value - start),
    bar: (value: bigint) => ({
      bottom: percent((value < 0n ? value : 0n) - start),
      height: percent(value < 0n ? -value : value),
    }),
  }
}

function MonthlyBars({ months }: { months: TrendMonth[] }) {
  const [active, setActive] = useState<number | null>(null)
  const scale = chartScale(months)
  if (!scale) {
    return (
      <p className={styles.message}>
        {months.some((row) => row.transaction_count > 0)
          ? 'Income and spending were both zero over this period.'
          : 'No settled activity in this period.'}
      </p>
    )
  }
  const selected = active === null ? null : months[active]

  return (
    <div className={styles.plot} onMouseLeave={() => setActive(null)}>
      {scale.ticks.map((tick) => (
        <div key={tick} className={styles.tick} data-zero={tick === 0n}
          aria-hidden="true" style={{ bottom: scale.position(tick) }}>
          <span>{tickLabel(tick)}</span>
        </div>
      ))}
      {months.map((row, i) => {
        const label = formatMonthLabel(row.month)
        const income = decimalToCents(row.income)
        const spending = decimalToCents(row.expenses)
        return (
          <button
            key={row.month}
            type="button"
            className={styles.column}
            data-emphasis={i === (active ?? months.length - 1)}
            aria-label={`${label}, income ${formatMoney(row.income)}, spending ${formatMoney(row.expenses)}`}
            onMouseEnter={() => setActive(i)}
            onFocus={() => setActive(i)}
            onBlur={() => setActive(null)}
            onClick={() => setActive(i)}
            onKeyDown={(event) => {
              const button = event.currentTarget
              if (event.key === 'Escape') setActive(null)
              if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                event.preventDefault()
                const next = event.key === 'ArrowLeft'
                  ? button.previousElementSibling
                  : button.nextElementSibling
                if (next instanceof HTMLButtonElement) next.focus()
              }
            }}
          >
            {income !== 0n && (
              <span aria-hidden="true" data-series="income" style={scale.bar(income)} />
            )}
            {spending !== 0n && (
              <span aria-hidden="true" data-series="spending" data-negative={spending < 0n}
                style={scale.bar(spending)} />
            )}
            <span className={styles.month}>{label.slice(0, 3)}</span>
          </button>
        )
      })}
      {active !== null && selected && (
        <div className={styles.detail} data-start={active >= months.length / 2} aria-hidden="true">
          <strong>{formatMonthLabel(selected.month)}</strong>
          <span>Income <b>{formatMoney(selected.income)}</b></span>
          <span>Spending <b>{formatMoney(selected.expenses)}</b></span>
        </div>
      )}
    </div>
  )
}

type TrendState = 'loading' | 'error' | TrendMonth[]

function TrendSheet({ month }: { month: string }) {
  const heading = useId()
  const { clearSession } = useAuth()
  const [data, setData] = useState<TrendState>('loading')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    void fetchTrend(month, signal)
      .then((rows) => {
        if (!signal.aborted) setData(rows)
      })
      .catch((error: unknown) => {
        if (signal.aborted) return
        if (error instanceof ApiError && error.status === 401) clearSession()
        else setData('error')
      })
    return () => controller.abort()
  }, [month, attempt, clearSession])

  return (
    <section className={`sheet ${styles.trend}`} aria-labelledby={heading}>
      <div className={styles.header}>
        <h3 id={heading}>Income vs spending</h3>
        {Array.isArray(data) && (
          <div className={styles.legend} aria-hidden="true">
            <span data-series="income">Income</span>
            <span data-series="spending">Spending</span>
          </div>
        )}
      </div>
      {data === 'loading' && <p className={styles.message}>Loading chart…</p>}
      {data === 'error' && (
        <div className={styles.message}>
          The chart is unavailable.
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              setData('loading')
              setAttempt((value) => value + 1)
            }}
          >
            Retry chart
          </button>
        </div>
      )}
      {Array.isArray(data) && <MonthlyBars months={data} />}
    </section>
  )
}

// Reset both the fetched history and the inspection cursor on period changes.
export function FlowTrend({ month }: { month: string }) {
  return <TrendSheet key={month} month={month} />
}
