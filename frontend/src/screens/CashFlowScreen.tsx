import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import {
  fetchCashFlowSummary,
  type CashFlowCategory,
  type CashFlowSummary,
} from '../api/cashFlow'
import { ApiError, userMessage } from '../api/types'
import { useAuth } from '../auth/AuthContext'
import { BankSyncNotice } from '../components/BankSyncNotice'
import { CategoryMark } from '../components/CategoryMark'
import { FlowTrend } from '../components/FlowTrend'
import { formatMonthLabel } from '../format/month'
import { reportingMonth } from '../format/reporting'
import {
  clampedPercent,
  decimalToCents,
  formatMoney,
  sumMoney,
} from '../format/money'
import styles from './CashFlowScreen.module.css'

const GENERIC_ERROR_MESSAGE = 'Something went wrong. Please try again.'

type SummaryState =
  | { status: 'loading' }
  | { status: 'idle' }
  | { status: 'ready'; summary: CashFlowSummary }
  | { status: 'error'; message: string }

function netValueClassName(net: string): string | undefined {
  const cents = decimalToCents(net)
  if (cents < 0n) return 'cash-flow-metric-value-negative'
  if (cents > 0n) return 'cash-flow-metric-value-positive'
  return undefined
}

function MetricGrid({ summary }: { summary: CashFlowSummary }) {
  const { income, expenses, transaction_count: count } = summary
  // Compare on one scale only when both amounts are nonnegative.
  const compare = count > 0 && decimalToCents(expenses) >= 0n
  const larger = decimalToCents(income) >= decimalToCents(expenses) ? income : expenses
  return (
    <section className="sheet" aria-label={compare ? 'Money in vs money out' : 'Monthly totals'}>
      <dl className={`cash-flow-metrics-grid ${styles.metrics}`}>
        <div className={styles.net}>
          <dt>Net flow</dt>
          <dd className={netValueClassName(summary.net)}>{formatMoney(summary.net)}</dd>
          <dd className={styles.count}>{count} {transactionWord(count)}</dd>
        </div>
        <div>
          <dt>Money in</dt>
          <dd className="cash-flow-metric-value-positive">{formatMoney(income)}</dd>
          {compare && (
            <dd className={styles.track} aria-hidden="true">
              <span
                className="cash-flow-compare-fill"
                style={{ width: `${clampedPercent(income, larger)}%` }}
              />
            </dd>
          )}
        </div>
        <div>
          <dt>Money out</dt>
          <dd>{formatMoney(expenses)}</dd>
          {compare && (
            <dd className={`${styles.track} ${styles.outflow}`} aria-hidden="true">
              <span
                className="cash-flow-compare-fill"
                style={{ width: `${clampedPercent(expenses, larger)}%` }}
              />
            </dd>
          )}
        </div>
      </dl>
    </section>
  )
}

function transactionWord(count: number): string {
  return count === 1 ? 'transaction' : 'transactions'
}

// The money-out composition keeps a bounded number of segments so the palette
// and legend stay readable. When a month has more than five categories the
// four largest keep their own segment and the remainder are aggregated into a
// single truthful "Other (N)" segment whose exact sum is preserved. The API
// returns categories sorted by descending amount.
const MAX_COMPOSITION_SEGMENTS = 5

type CompositionSegment = {
  key: string
  label: string
  amount: string
  cents: bigint
  transactionCount: number
  index: number
}

function buildCompositionSegments(
  categories: CashFlowCategory[],
): CompositionSegment[] {
  const toSegment = (
    category: CashFlowCategory,
    index: number,
  ): CompositionSegment => ({
    key: `category-${category.category_id}`,
    label: category.category_name,
    amount: category.amount,
    cents: decimalToCents(category.amount),
    transactionCount: category.transaction_count,
    index,
  })
  if (categories.length <= MAX_COMPOSITION_SEGMENTS) {
    return categories.map(toSegment)
  }
  const head = categories.slice(0, MAX_COMPOSITION_SEGMENTS - 1)
  const rest = categories.slice(MAX_COMPOSITION_SEGMENTS - 1)
  const other: CompositionSegment = {
    key: 'other',
    label: `Other (${rest.length})`,
    amount: sumMoney(rest.map((category) => category.amount)),
    cents: rest.reduce(
      (sum, category) => sum + decimalToCents(category.amount),
      0n,
    ),
    transactionCount: rest.reduce(
      (sum, category) => sum + category.transaction_count,
      0,
    ),
    index: MAX_COMPOSITION_SEGMENTS - 1,
  }
  return [...head.map(toSegment), other]
}

// Check the exact fraction before rounding so only a true zero or full
// share is labeled 0% or 100%, even alongside a zero-value category.
function compositionPercentLabel(cents: bigint, totalCents: bigint): string {
  if (cents <= 0n || totalCents <= 0n) return '0%'
  if (cents >= totalCents) return '100%'
  const scaled = cents * 100n
  if (scaled < totalCents) return '<1%'
  if (scaled > totalCents * 99n) return '>99%'
  return `${(scaled + totalCents / 2n) / totalCents}%`
}

// Only the decorative bars use a floating-point width.
function compositionWidthPercent(cents: bigint, totalCents: bigint): number {
  if (cents <= 0n || totalCents <= 0n) return 0
  if (cents >= totalCents) return 100
  return Number((cents * 1_000_000n) / totalCents) / 10_000
}

function compositionSegmentClassName(segment: CompositionSegment): string {
  const base = `cash-flow-composition-segment cash-flow-seg-${segment.index}`
  return segment.cents > 0n
    ? `${base} cash-flow-composition-segment-positive`
    : base
}

function GroupedCategories({ label, items }: { label: string; items: CashFlowCategory[] }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        className={styles.other}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {label}
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      </button>
      {open && (
        <dl className={styles.group}>
          {items.map((item) => (
            <div key={item.category_id}>
              <dt>{item.category_name}</dt>
              <dd>{formatMoney(item.amount)}</dd>
            </div>
          ))}
        </dl>
      )}
    </>
  )
}

function Breakdown({
  side, total, children,
}: {
  side: 'in' | 'out'
  total: string
  children: ReactNode
}) {
  const title = `Money ${side} by category`
  return (
    <section className={`sheet ${styles.breakdown}`} aria-label={title}>
      <div className={styles.heading}>
        <h3>{title}</h3>
        <p>Total <span>{formatMoney(total)}</span></p>
      </div>
      {children}
    </section>
  )
}

function ExpenseComposition({ items, total }: { items: CashFlowCategory[]; total: string }) {
  const totalCents = decimalToCents(total)
  // One net refund makes a part-to-whole chart misleading. Keep every
  // category visible so a negative balance cannot disappear into a group.
  if (totalCents < 0n || items.some((item) => decimalToCents(item.amount) < 0n)) {
    return <CategoryBreakdown items={items} total={total} signedExpenses />
  }
  const segments = buildCompositionSegments(items)
  return (
    <Breakdown side="out" total={total}>
      {segments.length === 0 ? (
        <p className={styles.empty}>No spending recorded this month.</p>
      ) : (
        <>
          <div className={`cash-flow-composition-strip ${styles.strip}`} aria-hidden="true">
            {segments.map((segment) => (
              <span
                key={segment.key}
                className={compositionSegmentClassName(segment)}
                style={{ width: `${compositionWidthPercent(segment.cents, totalCents)}%` }}
              />
            ))}
          </div>
          <ul className={styles.list}>
            {segments.map((segment) => (
              <li key={segment.key}>
                <span
                  className={`cash-flow-composition-swatch cash-flow-seg-${segment.index} ${styles.swatch}`}
                  aria-hidden="true"
                />
                {segment.key === 'other' ? (
                  <GroupedCategories
                    label={segment.label}
                    items={items.slice(MAX_COMPOSITION_SEGMENTS - 1)}
                  />
                ) : (
                  <span>{segment.label}</span>
                )}
                <span className={styles.amount}>{formatMoney(segment.amount)}</span>
                <span className={styles.meta}>
                  {segment.transactionCount} {transactionWord(segment.transactionCount)}
                  {' · '}{compositionPercentLabel(segment.cents, totalCents)} of money out
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </Breakdown>
  )
}

function CategoryBreakdown({
  items, total, signedExpenses = false,
}: {
  items: CashFlowCategory[]
  total: string
  signedExpenses?: boolean
}) {
  const totalCents = decimalToCents(total)
  return (
    <Breakdown side={signedExpenses ? 'out' : 'in'} total={total}>
      {signedExpenses && (
        <p className={styles.empty}>
          Negative amounts mean refunds exceeded purchases in that category this month.
        </p>
      )}
      {items.length === 0 ? (
        <p className={styles.empty}>
          {signedExpenses ? 'No category details available.' : 'No income recorded this month.'}
        </p>
      ) : (
        <ul className={styles.list}>
          {items.map((item) => {
            const cents = decimalToCents(item.amount)
            return (
              <li key={item.category_id}>
                <CategoryMark name={item.category_name} kind={signedExpenses ? 'expense' : 'income'} />
                <span>{item.category_name}</span>
                <span className={styles.amount}>{formatMoney(item.amount)}</span>
                <span className={styles.meta}>
                  <span>{item.transaction_count} {transactionWord(item.transaction_count)}</span>
                  {!signedExpenses && (
                    <span>{compositionPercentLabel(cents, totalCents)} of money in</span>
                  )}
                </span>
                {!signedExpenses && (
                  <div className={`cash-flow-category-bar ${styles.track}`} aria-hidden="true">
                    <span
                      className="cash-flow-category-fill"
                      style={{ width: `${compositionWidthPercent(cents, totalCents)}%` }}
                    />
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </Breakdown>
  )
}

function CashFlowSummaryPanel({ summary }: { summary: CashFlowSummary }) {
  const hasActivity = summary.transaction_count > 0
  const monthLabel = formatMonthLabel(summary.month)
  return (
    <div className={styles.report}>
      <MetricGrid summary={summary} />
      {!hasActivity && (
        <p className={styles.empty}>No settled activity in {monthLabel} yet.</p>
      )}
      <FlowTrend month={summary.month} />
      {hasActivity && (
        <div className={styles.categories}>
          <CategoryBreakdown items={summary.income_categories} total={summary.income} />
          <ExpenseComposition items={summary.expense_categories} total={summary.expenses} />
        </div>
      )}
    </div>
  )
}

export function CashFlowScreen() {
  const { clearSession } = useAuth()
  const [month, setMonth] = useState(() => reportingMonth())
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<SummaryState>({ status: 'loading' })

  useEffect(() => {
    if (month === '') return
    let cancelled = false
    void fetchCashFlowSummary(month)
      .then((summary) => {
        if (cancelled) return
        setState({ status: 'ready', summary })
      })
      .catch((error: unknown) => {
        if (cancelled) return
        if (error instanceof ApiError && error.status === 401) {
          clearSession()
          return
        }
        setState({
          status: 'error',
          message:
            error instanceof ApiError
              ? userMessage(error)
              : GENERIC_ERROR_MESSAGE,
        })
      })
    return () => {
      cancelled = true
    }
  }, [month, attempt, clearSession])

  function handleMonthChange(value: string): void {
    setMonth(value)
    if (value === '') {
      if (state.status === 'loading' || state.status === 'error') {
        setState({ status: 'idle' })
      }
      return
    }
    if (value !== month) {
      setState({ status: 'loading' })
    }
  }

  function handleRetry(): void {
    if (month === '') return
    setState({ status: 'loading' })
    setAttempt((current) => current + 1)
  }

  return (
    <div className={`screen ${styles.page}`}>
      <header className="page-heading">
        <div>
          <h2>Cash Flow</h2>
          {state.status === 'ready' && (
            <p className="page-subtitle">
              {formatMonthLabel(state.summary.month)}
            </p>
          )}
        </div>
        <div className={styles.period}>
          <label htmlFor="cash-flow-month">Month</label>
          <input
            id="cash-flow-month"
            className="input"
            type="month"
            value={month}
            onChange={(event) => {
              handleMonthChange(event.target.value)
            }}
          />
        </div>
      </header>
      <BankSyncNotice />
      {state.status === 'loading' && (
        <div className={`sheet ${styles.status}`} role="status">
          <p>Loading cash flow…</p>
        </div>
      )}
      {state.status === 'error' && (
        <div className={`sheet ${styles.status}`} role="alert">
          <p>{state.message}</p>
          <button type="button" className="btn" onClick={handleRetry}>
            Retry
          </button>
        </div>
      )}
      {state.status === 'idle' && (
        <p className={`sheet ${styles.status}`}>
          Choose a month to see its cash flow.
        </p>
      )}
      {state.status === 'ready' && (
        <CashFlowSummaryPanel summary={state.summary} />
      )}
      <Link to="/transactions" className={styles.ledger}>
        Open the full ledger
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M2 8h11m-5-5 5 5-5 5" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      </Link>
    </div>
  )
}
