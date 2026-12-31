import { useLayoutEffect, useRef, useState } from 'react'
import { setPaymentIgnored } from '../api/planning'
import { formatMoney } from '../format/money'
import { formatDay } from '../planning/calendar'
import type { Bill, Payment, PlanningAccount } from '../planning/types'
import styles from './MatchedPayments.module.css'

type Props = {
  payments: Payment[]
  bills: Bill[]
  accounts: PlanningAccount[]
  busy: boolean
  setBusy: (value: boolean) => void
  handleError: (cause: unknown) => void
  reload: () => void
}

const pageSize = 3

export function MatchedPayments({ payments, bills, accounts, busy, setBusy, handleError, reload }: Props) {
  const [limit, setLimit] = useState(pageSize)
  const [failed, setFailed] = useState(false)
  const [message, setMessage] = useState('')
  const title = useRef<HTMLHeadingElement>(null)
  const billNames = new Map(bills.map(bill => [bill.id, bill]))
  const accountNames = new Map(accounts.map(account => [account.id, account.name]))

  useLayoutEffect(() => {
    if (window.location.hash === '#matched-payments') {
      title.current?.focus()
      title.current?.scrollIntoView?.({ block: 'start' })
    }
  }, [])

  async function correct(row: Payment, name: string) {
    if (busy) return
    setBusy(true)
    setFailed(false)
    setMessage('')
    try {
      await setPaymentIgnored(row, !row.ignored)
      const due = formatDay(row.due_date)
      setMessage(row.ignored ? `${name} for ${due} marked paid.` : `${name} for ${due} is back on your schedule.`)
      reload()
    } catch (cause) {
      handleError(cause)
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className={`sheet ${styles.panel}`} aria-labelledby="matched-payments">
      <h3 id="matched-payments" tabIndex={-1} ref={title}>Matched payments</h3>
      <p className={styles.intro}>Mohr marks a bill paid when one posted charge matches its account, merchant, amount and due date.</p>
      {failed && (
        <div role="alert" className={styles.error}>
          Couldn’t update this match. Check the latest payments and try again.
          <button className={styles.action} type="button" onClick={() => { setFailed(false); reload() }}>
            Refresh payments
          </button>
        </div>
      )}
      {!!message && !busy && <p role="status" className={styles.notice}>{message} The transaction is unchanged.</p>}
      <ul className={styles.list}>
        {payments.slice(0, limit).map(row => {
          const bill = billNames.get(row.bill)
          if (!bill) return null
          const action = row.ignored ? 'Restore match' : 'Undo match'
          return (
            <li key={row.transaction} className={styles.row}>
              <div className={styles.title}>
                <strong>{bill.name}</strong>
                <span className={row.ignored ? styles.open : styles.paid}>
                  {!row.ignored && (
                    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16">
                      <path d="m3 8 3 3 7-7" />
                    </svg>
                  )}
                  {row.ignored ? 'Unmatched' : 'Paid'}
                </span>
                <small>{accountNames.get(bill.account)}{bill.name !== row.name && ' · ' + row.name}</small>
              </div>
              <div className={styles.dates} id={`payment-${row.transaction}`}>
                <time dateTime={row.date}>Posted {formatDay(row.date)}</time>
                <time dateTime={row.due_date}>Due {formatDay(row.due_date)}</time>
              </div>
              <strong className={styles.amount}>{formatMoney(row.amount)}</strong>
              <button type="button" className={styles.action} aria-disabled={busy}
                aria-label={`${action} for ${bill.name}`} aria-describedby={`payment-${row.transaction}`}
                onClick={() => void correct(row, bill.name)}>
                {action}
              </button>
            </li>
          )
        })}
      </ul>
      {payments.length > pageSize && (
        <button className={styles.action} type="button" onClick={() => {
          if (limit < payments.length) setLimit(limit + 10)
          else {
            setLimit(pageSize)
            title.current?.focus()
          }
        }}>
          {limit < payments.length ? `Show more (${payments.length - limit})` : 'Show fewer'}
        </button>
      )}
    </section>
  )
}
