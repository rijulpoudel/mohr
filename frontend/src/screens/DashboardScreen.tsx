import { useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import {
  fetchDashboardSummary,
  type DashboardSummary,
  type DashboardTransaction,
} from '../api/dashboard'
import { ApiError, userMessage } from '../api/types'
import { useAuth } from '../auth/AuthContext'
import { BankSyncNotice } from '../components/BankSyncNotice'
import { GoogleSignInButton } from '../components/GoogleSignInButton'
import { MohrSeal } from '../components/MohrSeal'
import { MetricCard } from '../components/arc/MetricCard'
import {
  clampedPercent,
  decimalToCents,
  formatMoney,
  formatSignedMoney,
  sumMoney,
} from '../format/money'
import { formatMonthLabel } from '../format/month'
import styles from './DashboardScreen.module.css'

const GENERIC_ERROR_MESSAGE = 'Something went wrong. Please try again.'
const LOGOUT_ERROR_MESSAGE = 'Could not sign out. Please try again.'
const ENTRY_PATH = '/transactions#transaction-create-heading'

const postedDate = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'medium',
  timeZone: 'UTC',
})

type SummaryState =
  | { status: 'loading' }
  | { status: 'ready'; summary: DashboardSummary }
  | { status: 'error'; message: string }

function DetailLink({ to, children }: { to: string; children: string }) {
  return (
    <Link to={to} className={styles.detailLink}>
      {children}
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M2 8h11m-5-5 5 5-5 5" />
      </svg>
    </Link>
  )
}

function FlowAmount({
  label,
  amount,
  maximum,
}: {
  label: string
  amount: string
  maximum: string | null
}) {
  return (
    <div className={styles.flowRow}>
      <dt>{label}</dt>
      <dd>{formatMoney(amount)}</dd>
      {maximum !== null && (
        <dd className={styles.track} aria-hidden="true">
          <span
            data-amount={decimalToCents(amount) > 0n ? 'positive' : 'zero'}
            style={{ width: `${clampedPercent(amount, maximum)}%` }}
          />
        </dd>
      )}
    </div>
  )
}

function CashFlow({ income, expenses }: { income: string; expenses: string }) {
  const spent = decimalToCents(expenses)
  // Both bars use the larger amount as their common scale. A net refund is
  // already signed in the ledger and can't share a positive outflow scale.
  const larger = decimalToCents(income) >= spent ? income : expenses
  const maximum = spent < 0n ? null : larger
  const net = sumMoney([income, expenses.startsWith('-') ? expenses.slice(1) : `-${expenses}`])
  const positive = decimalToCents(net) > 0n
  return (
    <section className={styles.flow} aria-label="Income vs spending this month">
      <dl>
        <FlowAmount label="Income this month" amount={income} maximum={maximum} />
        <FlowAmount label="Spending this month" amount={expenses} maximum={maximum} />
        <div className={styles.net}>
          <dt>Net cash flow</dt>
          <dd className={positive ? styles.positive : undefined}>
            {positive ? '+' : ''}{formatMoney(net)}
          </dd>
        </div>
      </dl>
      {spent < 0n && <p className={styles.caption}>Refunds exceeded purchases.</p>}
    </section>
  )
}

function Overview({ summary }: { summary: DashboardSummary }) {
  const periodLabel = summary.reporting_month
    ? formatMonthLabel(summary.reporting_month)
    : 'This month'
  return (
    <section className={styles.overview} aria-labelledby="overview-title">
      <div className={styles.balance}>
        <div className={styles.balanceHeading}>
          <h3 id="overview-title">Overview</h3>
          <span>USD</span>
        </div>
        <MohrSeal className={styles.seal} />
        <dl>
          <MetricCard
            label="Total balance"
            value={formatMoney(summary.total_balance)}
            className={styles.total}
          />
        </dl>
        <DetailLink to="/accounts">View accounts</DetailLink>
      </div>
      <div className={styles.month}>
        <div className={styles.heading}>
          <span className={styles.period}>
            <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true">
              <rect x="2" y="4" width="16" height="14" rx="3" />
              <path d="M6 2v4m8-4v4M2 9h16" />
            </svg>
            {periodLabel}
          </span>
          <DetailLink to="/cash-flow">View cash flow</DetailLink>
        </div>
        <CashFlow
          income={summary.current_month_income}
          expenses={summary.current_month_expenses}
        />
      </div>
    </section>
  )
}

function BudgetGauge({ budgeted, remaining }: { budgeted: string; remaining: string }) {
  const percent = clampedPercent(remaining, budgeted)
  const left = decimalToCents(remaining)
  const limit = decimalToCents(budgeted)
  // Do not round the last few cents of a budget to "0%" or "100%".
  function label() {
    if (left < 0n) return 'Over budget'
    if (left > limit) return '>100%'
    if (left > 0n && percent === 0) return '<1%'
    if (left < limit && percent === 100) return '>99%'
    return `${percent}%`
  }

  return (
    <div
      className={styles.gauge}
      data-over={left < 0n}
      role="progressbar"
      aria-label="Remaining budget"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      aria-valuetext={`Remaining ${formatMoney(remaining)} of ${formatMoney(budgeted)} budgeted`}
    >
      <svg viewBox="-6 -6 212 108" fill="none" strokeWidth="12" aria-hidden="true">
        <path d="M10 100a90 90 0 0 1 180 0" stroke="var(--color-surface-muted)" />
        <path
          d="M10 100a90 90 0 0 1 180 0"
          stroke="currentColor"
          pathLength="100"
          strokeDasharray={`${percent} 100`}
        />
        <path
          d="M0 100a100 100 0 0 1 200 0"
          stroke="var(--color-copper)"
          strokeWidth="4"
          pathLength="100"
          strokeDasharray=".3 1.7"
          opacity=".65"
        />
      </svg>
      <div className={styles.gaugeText} aria-hidden="true">
        <span>{label()}</span>
        {left >= 0n && <small>left</small>}
      </div>
    </div>
  )
}

function BudgetCard({ budgeted, remaining }: { budgeted: string; remaining: string }) {
  const hasBudget = decimalToCents(budgeted) > 0n
  return (
    <section className={styles.budget} aria-labelledby="budget-heading">
      <div className={styles.heading}>
        <h3 id="budget-heading">Monthly budget</h3>
        {hasBudget && <DetailLink to="/budgets">Manage budgets</DetailLink>}
      </div>
      {hasBudget ? (
        <>
          <BudgetGauge budgeted={budgeted} remaining={remaining} />
          <dl>
            <div>
              <dt>Budgeted this month</dt>
              <dd>{formatMoney(budgeted)}</dd>
            </div>
            <div>
              <dt>Remaining budget</dt>
              <dd className={decimalToCents(remaining) < 0n ? styles.over : undefined}>
                {formatMoney(remaining)}
              </dd>
            </div>
          </dl>
          <p className={styles.caption}>Only categories with a budget count here.</p>
        </>
      ) : (
        <div className={styles.empty}>
          <svg width="32" height="32" viewBox="0 0 32 32" aria-hidden="true">
            <path d="M13 4a12 12 0 1 0 15 15H13zM18 3v11h11A12 12 0 0 0 18 3Z" />
          </svg>
          <p>No budget set for this month.</p>
          <p className={styles.caption}>Choose a category and set a spending limit.</p>
          <DetailLink to="/budgets">Set a budget</DetailLink>
        </div>
      )}
    </section>
  )
}

const transactionArrows = {
  Income: 'M16 4 4 16m0-9v9h9',
  Expense: 'M4 16 16 4m-9 0h9v9',
  Transfer: 'M3 6h14l-3-3m3 11H3l3 3',
  Refund: 'M8 3 3 8l5 5M3 8h9a4.5 4.5 0 0 1 0 9h-2',
}

function transactionLabel(transaction: DashboardTransaction) {
  if (transaction.refund_category !== null) return 'Refund'
  if (transaction.is_transfer) return 'Transfer'
  return transaction.transaction_type === 'income' ? 'Income' : 'Expense'
}

function TransactionItem({ transaction }: { transaction: DashboardTransaction }) {
  const type = transactionLabel(transaction)
  const description = transaction.note || transaction.provider_name
  return (
    <li className={styles.entry} data-type={type}>
      <span className={styles.direction} aria-hidden="true">
        <svg width="18" height="18" viewBox="0 0 20 20">
          <path d={transactionArrows[type]} />
        </svg>
      </span>
      <div className={styles.description}>
        <span>{description || type}</span>
        <div className={styles.details}>
          {description && <span>{type}</span>}
          <time dateTime={transaction.date}>
            {postedDate.format(new Date(`${transaction.date}T00:00:00Z`))}
          </time>
          {transaction.is_transfer && <span>Other side unverified</span>}
        </div>
      </div>
      <strong>{formatSignedMoney(transaction.amount, transaction.transaction_type)}</strong>
    </li>
  )
}

function RecentTransactionsCard({ transactions }: { transactions: DashboardTransaction[] }) {
  return (
    <section className={styles.activity} aria-labelledby="recent-transactions-heading">
      <div className={styles.heading}>
        <h3 id="recent-transactions-heading">Recent transactions</h3>
        <DetailLink to="/transactions">Manage transactions</DetailLink>
      </div>
      {transactions.length === 0 ? (
        <div className={styles.empty}>
          <svg width="32" height="32" viewBox="0 0 32 32" aria-hidden="true">
            <path d="M6 28V4h20v24l-5-3-5 3-5-3zM11 11h10m-10 6h6" />
          </svg>
          <p>No posted transactions yet.</p>
          <p className={styles.caption}>Start with a purchase or a paycheck.</p>
          <DetailLink to={ENTRY_PATH}>Record a transaction</DetailLink>
        </div>
      ) : (
        <ul>
          {transactions.map((transaction) => (
            <TransactionItem key={transaction.id} transaction={transaction} />
          ))}
        </ul>
      )}
    </section>
  )
}

function DashboardSummaryPanel({ onRetry }: { onRetry: () => void }) {
  const { clearSession } = useAuth()
  const [state, setState] = useState<SummaryState>({ status: 'loading' })

  useEffect(() => {
    let cancelled = false
    void fetchDashboardSummary()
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
            error instanceof ApiError ? userMessage(error) : GENERIC_ERROR_MESSAGE,
        })
      })
    return () => {
      cancelled = true
    }
  }, [clearSession])

  if (state.status === 'loading') {
    return (
      <div className={styles.status} role="status">
        <p>Loading your dashboard…</p>
      </div>
    )
  }

  if (state.status === 'error') {
    return (
      <div
        className={styles.status}
        role="alert"
      >
        <p>{state.message}</p>
        <button type="button" className="btn" onClick={onRetry}>
          Retry
        </button>
      </div>
    )
  }

  return (
    <>
      <Overview summary={state.summary} />
      <div className={styles.ledger}>
        <RecentTransactionsCard transactions={state.summary.recent_transactions} />
        <BudgetCard
          budgeted={state.summary.total_budgeted}
          remaining={state.summary.remaining_budget}
        />
      </div>
    </>
  )
}

export function DashboardScreen() {
  const { user, logout } = useAuth()
  const { state } = useLocation()
  const [pending, setPending] = useState(false)
  const [logoutError, setLogoutError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)

  async function handleLogout() {
    if (pending) return
    setLogoutError(null)
    setPending(true)
    try {
      await logout()
    } catch {
      setLogoutError(LOGOUT_ERROR_MESSAGE)
    } finally {
      setPending(false)
    }
  }

  return (
    <div className={`screen ${styles.dashboard}`}>
      <header className={styles.header}>
        <div>
          <h2>Dashboard</h2>
          <p className={styles.caption}>Signed in as {user?.email}</p>
        </div>
        <div className={styles.actions}>
          <GoogleSignInButton
            intent="link"
            linkFailed={state?.googleLinkFailed === true}
          />
          <button
            type="button"
            className="btn btn-secondary"
            onClick={handleLogout}
            disabled={pending}
          >
            {pending ? 'Signing out…' : 'Sign out'}
          </button>
          <Link className={`btn ${styles.add}`} to={ENTRY_PATH}>
            <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
              <path d="M9 3v12M3 9h12" />
            </svg>
            Add transaction
          </Link>
        </div>
      </header>
      {logoutError !== null && (
        <div className="error-summary" role="alert">
          {logoutError}
        </div>
      )}
      <BankSyncNotice />
      <DashboardSummaryPanel
        key={attempt}
        onRetry={() => setAttempt((current) => current + 1)}
      />
    </div>
  )
}
