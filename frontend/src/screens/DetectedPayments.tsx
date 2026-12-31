import { useEffect, useMemo, useRef, useState } from 'react'
import { fetchChargeHistory, setDismissed } from '../api/planning'
import { formatMoney } from '../format/money'
import { dueDate, formatDay, frequencyLabel } from '../planning/calendar'
import { detectRecurring, merchant, type Charge, type Suggestion } from '../planning/detection'
import type { Bill, PlanningAccount } from '../planning/types'
import styles from './DetectedPayments.module.css'

type Props = {
  accounts: PlanningAccount[]
  bills: Bill[]
  today: string
  busy: boolean
  setBusy: (busy: boolean) => void
  handleError: (cause: unknown) => void
  headingId: string
  onReview: (suggestion: Suggestion) => void
}

export function DetectedPayments({ accounts, bills, today, busy, setBusy, handleError, headingId, onReview }: Props) {
  const [history, setHistory] = useState<Charge[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [showDismissed, setShowDismissed] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const title = useRef<HTMLHeadingElement>(null)

  // A slow or unsuccessful scan should never block the user's saved bills.
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    void fetchChargeHistory(signal).then(rows => {
      if (!signal.aborted) setHistory(rows)
    }).catch((cause: unknown) => {
      if (signal.aborted) return
      handleError(cause)
      setFailed(true)
    })
    return () => controller.abort()
  }, [attempt, handleError])

  const active = useMemo(() => new Map(accounts.filter(row => !row.is_archived)
    .map(row => [row.id, row.name])), [accounts])
  const matches = useMemo(() => history
    ? detectRecurring(history.filter(row => active.has(row.account)), bills, today)
    : [], [active, bills, history, today])
  const pending = matches.filter(match => !match.dismissed)
  const dismissed = matches.filter(match => match.dismissed)
  const visible = pending.slice(0, expanded ? undefined : 3)
  if (showDismissed) visible.push(...dismissed)

  async function toggle(match: Suggestion) {
    if (busy) return
    setBusy(true)
    setError('')
    setMessage('')
    const { sourceId, dismissed, input } = match
    try {
      const rows = await fetchChargeHistory()
      const name = merchant(match.charges[0].name)
      const sameMerchant = (row: Charge) => row.account === input.account && merchant(row.name) === name
      if (!rows.some(row => row.id === sourceId && sameMerchant(row))) {
        setHistory(rows)
        setError('The original charge changed. Check the updated suggestions.')
        return
      }
      await setDismissed(sourceId, !dismissed)
      setHistory(rows.map(row => sameMerchant(row)
        ? { ...row, review: dismissed ? null : 'dismissed' } : row))
      if (dismissed) setExpanded(true)
      setShowDismissed(false)
      setMessage(input.name + (dismissed ? ' restored.' : ' dismissed.'))
      title.current?.focus()
    } catch (cause) {
      handleError(cause)
      setError('Couldn’t update this suggestion. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  if (failed) {
    return (
      <div className={styles.feedback} role="alert">
        Couldn’t check for recurring payments.
        <button type="button" className={styles.action} onClick={() => {
          setFailed(false)
          setAttempt(value => value + 1)
        }}>Retry detection</button>
      </div>
    )
  }
  if (!history) return <p className={styles.feedback} role="status">Checking for recurring payments…</p>
  if (!matches.length) {
    return <p className={styles.feedback}>No new recurring payments found. Mohr looks for at least three similar charges.</p>
  }

  return (
    <section className={`sheet ${styles.panel}`} aria-labelledby="detected-heading">
      <header className={styles.header}>
        <div>
          <h3 ref={title} tabIndex={-1} id="detected-heading">Detected payments</h3>
          <p>{pending.length
            ? 'These suggestions stay out of Safe to spend until you save them.'
            : 'No new suggestions to review.'}</p>
        </div>
        {!!dismissed.length && (
          <button type="button" className={styles.action} aria-expanded={showDismissed}
            onClick={() => setShowDismissed(!showDismissed)}>
            {showDismissed ? 'Hide' : 'Show'} dismissed ({dismissed.length})
          </button>
        )}
      </header>
      {message && <p role="status" className={styles.feedback}>{message}</p>}
      {error && <p role="alert" className={styles.error}>{error}</p>}
      {!!visible.length && (
        <ul className={styles.rows}>
          {visible.map(match => {
            const { input, charges, sourceId, dismissed } = match
            return (
              <li key={sourceId} className={styles.row}>
                <div className={styles.identity}>
                  <span className={styles.mark} aria-hidden="true">
                    <svg width="21" height="21" viewBox="0 0 24 24">
                      <path d="m14 2 4 4-4 4M3 12v-1a5 5 0 0 1 5-5h10M10 22l-4-4 4-4m11-2v1a5 5 0 0 1-5 5H6" />
                    </svg>
                  </span>
                  <div>
                    <strong>{input.name}</strong>
                    <small>{active.get(input.account)} · {charges.length} charges</small>
                  </div>
                </div>
                <div className={styles.pattern}>
                  <span>{input.kind === 'bill' ? 'Bill' : 'Subscription'} · {frequencyLabel[input.frequency]}</span>
                  <small>Expected {formatDay(dueDate(input) ?? '')}</small>
                </div>
                <strong className={styles.amount}>{formatMoney(input.amount)}</strong>
                <div className={styles.actions}>
                  {dismissed ? (
                    <button key="restore" type="button" className="btn btn-secondary" disabled={busy}
                      aria-label={`Restore ${input.name}`} onClick={() => void toggle(match)}>Restore</button>
                  ) : (
                    <>
                      <button key="review" type="button" className="btn" data-entry-trigger={headingId}
                        aria-label={`Review ${input.name}`} aria-disabled={busy} onClick={() => onReview(match)}>Review</button>
                      <button type="button" className={styles.dismiss} disabled={busy}
                        aria-label={`Dismiss ${input.name}`} onClick={() => void toggle(match)}>Dismiss</button>
                    </>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
      {pending.length > 3 && (
        <button type="button" className={styles.action} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? 'Show fewer' : `Show all ${pending.length} suggestions`}
        </button>
      )}
    </section>
  )
}

export function ChargeEvidence({ suggestion }: { suggestion: Suggestion }) {
  const { charges } = suggestion
  const older = charges.slice(0, -3).reverse()
  return (
    <div className={styles.evidence}>
      <strong>{charges.length} matching charges</strong>
      <ol aria-label="Latest charges">
        {charges.slice(-3).map(row => (
          <li key={row.id}>
            <time dateTime={row.date}>{formatDay(row.date)}</time>
            <b>{formatMoney(row.amount)}</b>
          </li>
        ))}
      </ol>
      {!!older.length && (
        <details>
          <summary>Earlier charges ({older.length})</summary>
          {older.map(row => (
            <div key={row.id}>
              <time dateTime={row.date}>{formatDay(row.date)}</time>
              <b>{formatMoney(row.amount)}</b>
            </div>
          ))}
        </details>
      )}
      <p>Check the amount and next date. Mohr estimated both from your transactions.</p>
    </div>
  )
}
