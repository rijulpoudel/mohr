import { useState } from 'react'
import { Link } from 'react-router-dom'
import { demoDocument } from '../demo/mode'
import { formatMoney } from '../format/money'
import { reportingDate } from '../format/reporting'
import { dueDate, formatDay } from './calendar'
import { centsString, estimate } from './estimate'
import { nextUnpaid } from './payments'
import { usePlanning } from './usePlanning'
import styles from './PlanningSummary.module.css'

export function PlanningSummary() {
  const { data, error } = usePlanning()
  const [now] = useState(Date.now)
  if (!data && !error) return null
  const today = reportingDate()
  const next = data?.bills
    .filter(bill => !bill.paused)
    .flatMap(bill => {
      const date = dueDate(nextUnpaid(bill, data.payments))
      return date ? [{ bill, date }] : []
    }).sort((a, b) => a.date.localeCompare(b.date))[0]
  const plan = data?.plan
  // Personal balances and commitments must be reviewed before showing a figure.
  const sample = demoDocument && data && plan ? estimate(data, plan, today, now).available : null
  return (
    <section aria-label="Planning" className={`sheet ${styles.strip}`}>
      <Link to="/bills" aria-label="View upcoming bills">
        <span className={styles.icon}>
          <svg aria-hidden="true" viewBox="0 0 24 24">
            <rect x="3" y="5" width="18" height="16" rx="3" />
            <path d="M3 10h18M8 3v4m8-4v4m-8 8h3" />
          </svg>
        </span>
        <span className={styles.description}>
          <strong>{next ? next.bill.name : 'Bills & subscriptions'}</strong>
          <small>{next ? (next.date < today ? 'Past due · ' : 'Due ') +
            (next.date === today ? 'today' : formatDay(next.date)) : 'Review recurring payments'}</small>
        </span>
        {next && <strong>{formatMoney(next.bill.amount)}</strong>}
        <span className={styles.arrow} aria-hidden="true">→</span>
      </Link>
      <Link to="/safe-to-spend" aria-label="Check safe to spend">
        <span className={styles.icon}>
          <svg aria-hidden="true" viewBox="0 0 24 24">
            <path d="M3 17a10 10 0 1 1 18 0M12 13l5-5M4 18h16M4 10l2 1m6-8v2m8 5-2 1" />
          </svg>
        </span>
        <span className={styles.description}>
          <strong>Safe to spend</strong>
          <small>{!plan || plan.payday < today ? 'Plan for your next payday' :
            (sample !== null && sample >= 0n ? 'Estimate through ' : 'Review for ') + formatDay(plan.payday)}</small>
        </span>
        {sample !== null && sample >= 0n && <strong>{formatMoney(centsString(sample))}</strong>}
        <span className={styles.arrow} aria-hidden="true">→</span>
      </Link>
    </section>
  )
}
