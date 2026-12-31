import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { fetchPlanning, updateBill } from '../api/planning'
import { ApiError, userMessage } from '../api/types'
import { EntrySheet } from '../components/EntrySheet'
import { clampedPercent, decimalToCents, formatMoney, sumMoney } from '../format/money'
import { reportingDate } from '../format/reporting'
import { addDays, dueDate, formatDay, frequencyLabel } from '../planning/calendar'
import type { Suggestion } from '../planning/detection'
import { nextUnpaid, unpaidDatesThrough } from '../planning/payments'
import type { Bill, BillInput, Payment, PlanningData } from '../planning/types'
import { usePlanning } from '../planning/usePlanning'
import { BillEditor } from './BillEditor'
import { DetectedPayments } from './DetectedPayments'
import { MatchedPayments } from './MatchedPayments'
import styles from './BillsScreen.module.css'

const headingId = 'bill-editor-heading'
const filters = ['All', 'Subscriptions', 'Paused'] as const
const monthName = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' })
const shortDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })

type Change = { id: number, patch: Partial<BillInput> }
type Editor = { id: number, revision: number, suggestion?: Suggestion }
type Notice = { message: string, undo?: Change, focus?: 'add' | number }

function scheduleState(data: PlanningData, id: number) {
  return JSON.stringify([
    data.bills.find(row => row.id === id),
    data.payments?.filter(row => row.bill === id) ?? [],
  ])
}

function dayRange(start: string, end: string) {
  const last = start.slice(0, 7) === end.slice(0, 7)
    ? Number(end.slice(8))
    : shortDate.format(new Date(end))
  return `${shortDate.format(new Date(start))}–${last}`
}

function Outlook({ bills, today, payments }: { bills: Bill[], today: string, payments?: Payment[] }) {
  const end = addDays(today, 29)
  const charges = bills.flatMap(bill => {
    const dates = unpaidDatesThrough(bill, end, payments)
    if (!bill.paused && (!dueDate(nextUnpaid(bill, payments)) || dates.length === 400)) return [null]
    return dates.filter(date => date >= today).map(date => ({ date, bill }))
  })
  if (charges.includes(null)) {
    return <p className="notice">Update older or invalid due dates to see the next 30 days.</p>
  }
  const due = charges.filter(charge => charge !== null)
  const total = sumMoney(due.map(({ bill }) => bill.amount))
  const subscriptions = sumMoney(due.filter(({ bill }) => bill.kind === 'subscription').map(({ bill }) => bill.amount))
  const periods = Array.from({ length: 5 }, (_, i) => {
    const first = addDays(today, i * 6)
    const last = addDays(first, 5)
    const rows = due.filter(({ date }) => first <= date && date <= last)
    return { first, last, amount: sumMoney(rows.map(({ bill }) => bill.amount)) }
  })
  const peak = periods.reduce((max, period) =>
    decimalToCents(period.amount) > decimalToCents(max) ? period.amount : max, '0.00')
  return (
    <section className={`sheet ${styles.outlook}`} aria-labelledby="bills-outlook">
      <div className={styles.figure}>
        <h3 id="bills-outlook">Next 30 days</h3>
        <strong>{formatMoney(total)}</strong>
        <p>{due.length} {due.length === 1 ? 'charge' : 'charges'} · {formatMoney(subscriptions)} in subscriptions</p>
        <Link to="/safe-to-spend">
          Safe to spend
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24">
            <path d="M4 12h16m-6-6 6 6-6 6" />
          </svg>
        </Link>
      </div>
      <dl className={styles.periods} aria-label="Scheduled charges by date">
        {periods.map(({ first, last, amount }) => (
          <div key={first}>
            <dt>{dayRange(first, last)}</dt>
            <dd>
              <span className={styles.track} aria-hidden="true">
                <span style={{ width: clampedPercent(amount, peak) + '%' }} />
              </span>
              <span>{formatMoney(amount)}</span>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

function ScheduleDate({ date, today }: { date: string | null, today: string }) {
  if (!date) return <span className={styles.calendar} aria-label="Missing date">—</span>
  return (
    <time className={styles.calendar} dateTime={date} aria-label={formatDay(date)}>
      <span>{monthName.format(new Date(date))}</span>
      <b>{Number(date.slice(8))}</b>
      {date.slice(0, 4) !== today.slice(0, 4) && <span>{date.slice(0, 4)}</span>}
    </time>
  )
}

export function BillsScreen() {
  const { data, loading, error, reload, handleError } = usePlanning()
  const [filter, setFilter] = useState<typeof filters[number]>('All')
  const [editor, setEditor] = useState<Editor>({ id: 0, revision: 0 })
  const [complete, setComplete] = useState(0)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)
  const add = useRef<HTMLButtonElement>(null)
  const undoAction = useRef<HTMLButtonElement>(null)
  const [failure, setFailure] = useState('')
  const today = reportingDate()
  const busy = saving || loading
  const bills = data?.bills ?? []
  const payments = data?.payments
  const accounts = new Map(data?.accounts.map(account => [account.id, account]))
  const editorBill = bills.find(bill => bill.id === editor.id)
  const editorTitle = editorBill ? 'Edit bill' : editor.suggestion ? 'Review payment' : 'Add bill'
  const canAdd = data?.accounts.some(account => !account.is_archived)
  const visible = bills
    .filter(bill => filter === 'All' || (filter === 'Subscriptions' ? bill.kind === 'subscription' : bill.paused))
    .map(schedule => {
      const bill = nextUnpaid(schedule, payments)
      return { bill, date: dueDate(bill), originalIndex: schedule.next_index }
    })
    .sort((a, b) => Number(a.bill.paused) - Number(b.bill.paused)
      || (a.date ?? '').localeCompare(b.date ?? '') || a.bill.name.localeCompare(b.bill.name))

  // A changed due date moves a row. Deleting or resuming it can remove the
  // trigger altogether, so return focus after the new schedule has loaded.
  useLayoutEffect(() => {
    if (loading || !notice) return
    if (notice.undo) undoAction.current?.focus()
    else if (notice.focus) {
      const row = document.getElementById(`bill-edit-${notice.focus}`)
      const target = row ?? add.current ?? document.getElementById('bills-title')
      target?.focus()
    }
  }, [loading, notice])

  useEffect(() => {
    function refreshOnReturn() {
      if (document.hidden || busy || document.querySelector('dialog[open]')) return
      setNotice(null)
      setFailure('')
      setComplete(previous => previous + 1)
      reload()
    }
    document.addEventListener('visibilitychange', refreshOnReturn)
    return () => document.removeEventListener('visibilitychange', refreshOnReturn)
  }, [busy, reload])

  // A charge can clear or reverse while the user is viewing this schedule.
  // Check the exact occurrence before persisting a manual advance or edit.
  async function checkSchedule(id: number) {
    return !!data && scheduleState(data, id) === scheduleState(await fetchPlanning(), id)
  }

  function openEditor(id: number, suggestion?: Suggestion) {
    if (busy) return
    setEditor(previous => ({ id, revision: previous.revision + 1, suggestion }))
    setFailure('')
  }

  async function change({ id, patch }: Change, message: string, undo?: Change) {
    if (busy) return
    setSaving(true)
    setFailure('')
    try {
      if (patch.next_index !== undefined && !await checkSchedule(id)) {
        setNotice({ message: 'Your payments changed. Review the latest schedule before trying again.', focus: id })
        reload()
        return
      }
      await updateBill(id, patch)
      if (patch.paused === false && filter === 'Paused') setFilter('All')
      setNotice({ message, undo, focus: id })
      reload()
    } catch (cause) {
      handleError(cause)
      setFailure(cause instanceof ApiError
        ? Object.values(cause.fieldErrors).flat().join(' ') || userMessage(cause)
        : 'Couldn’t update this bill. Try again.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className={`screen ${styles.page}`}>
      <header className={`page-heading ${styles.heading}`}>
        <h2 id="bills-title" tabIndex={-1}>Bills &amp; subscriptions</h2>
        {canAdd && (
          <button type="button" ref={add} className="btn" aria-label="Add bill" aria-disabled={busy} data-entry-trigger={headingId}
            onClick={() => openEditor(0)}>
            <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24"><path d="M4 12h16M12 4v16" /></svg>
            <span>Add bill</span>
          </button>
        )}
      </header>
      {error && (
        <div className={`sheet ${styles.empty}`} role="alert">
          <p>{error}</p>
          <button type="button" className="btn btn-secondary" onClick={reload}>Retry</button>
        </div>
      )}
      {!data && loading && <p role="status">Loading bills…</p>}
      {data && (
        <>
          {!canAdd && (
            <div className={`sheet ${styles.empty}`}>
              <h3>Choose where bills are paid from</h3>
              <p>Add an account to start tracking recurring payments.</p>
              <Link className="btn" to="/accounts#account-create-heading">Add account</Link>
            </div>
          )}
          {!!bills.length && <Outlook bills={bills} today={today} payments={payments} />}
          {!!payments?.length && (
            <MatchedPayments payments={payments} bills={bills} accounts={data.accounts} busy={busy}
              setBusy={setSaving} handleError={handleError} reload={() => {
                setNotice(null)
                setFailure('')
                reload()
              }} />
          )}
          {canAdd && (
            <DetectedPayments key={complete} accounts={data.accounts} bills={bills} today={today}
              busy={busy} setBusy={setSaving} handleError={handleError} headingId={headingId}
              onReview={suggestion => openEditor(0, suggestion)} />
          )}
          {canAdd && bills.length === 0 ? (
            <div className={`sheet ${styles.empty}`}>
              <h3>No bills scheduled</h3>
              <p>Add your rent or a subscription to see what’s due over the next 30 days.</p>
            </div>
          ) : (
            !!bills.length && (
              <section className={`sheet ${styles.schedule}`} aria-labelledby="schedule-heading">
                <header className={styles.toolbar}>
                  <h3 id="schedule-heading">Payment schedule</h3>
                  <div role="group" aria-label="Filter schedules" className={styles.filters}>
                    {filters.map(item => (
                      <button type="button" key={item} aria-pressed={item === filter}
                        onClick={() => setFilter(item)}>{item}</button>
                    ))}
                  </div>
                </header>
                <p className={styles.instructions}>
                  Mohr matches posted charges automatically. Use the check mark to skip a date or handle a payment yourself.
                </p>
                {notice && (
                  <div className={styles.notice} role="status">
                    <span>{notice.message}</span>
                    {notice.undo && (
                      <button type="button" ref={undoAction} disabled={busy} onClick={() => {
                        if (notice.undo) void change(notice.undo, 'Schedule restored.')
                      }}>Undo</button>
                    )}
                  </div>
                )}
                {failure && <p role="alert" className={styles.error}>{failure}</p>}
                {visible.length === 0 && <p className={styles.empty}>No {filter === 'Paused' ? 'paused schedules' : 'subscriptions'}.</p>}
                <ul className={styles.list}>
                  {visible.map(({ bill, date, originalIndex }) => {
                    const account = accounts.get(bill.account)
                    const next = dueDate(nextUnpaid({ ...bill, next_index: bill.next_index + 1 }, payments))
                    const status = bill.paused ? 'Paused' : !date ? 'Change date'
                      : date < today ? 'Overdue' : date === today ? 'Today' : ''
                    return (
                      <li key={bill.id} className={styles.row}>
                        <button type="button" id={`bill-edit-${bill.id}`} className={styles.edit}
                          data-entry-trigger={headingId} aria-disabled={busy}
                          aria-label={`Edit ${bill.name}`} aria-describedby={`bill-info-${bill.id}`}
                          onClick={() => openEditor(bill.id)}>
                          <span hidden id={`bill-info-${bill.id}`}>
                            {status} {date && formatDay(date)} · {formatMoney(bill.amount)} · {account?.name}
                            {account?.is_archived && ' (archived)'} · {frequencyLabel[bill.frequency]} {bill.kind}
                          </span>
                          <ScheduleDate date={date} today={today} />
                          <span className={styles.name}>
                            <strong>{bill.name}</strong>
                            {status && <span className={styles.status} data-overdue={status === 'Overdue'}>{status}</span>}
                            <small>{account?.name}{account?.is_archived && ' (archived)'}</small>
                          </span>
                          <span className={styles.frequency}>
                            {frequencyLabel[bill.frequency]}
                            <small>{bill.kind === 'bill' ? 'Bill' : 'Subscription'}</small>
                          </span>
                          <strong className={styles.amount}>{formatMoney(bill.amount)}</strong>
                          <svg className={styles.pencil} aria-hidden="true" width="16" height="16" viewBox="0 0 24 24">
                            <path d="m4 15 12-12a2 2 0 0 1 3 0l2 2a2 2 0 0 1 0 3L9 20l-6 1Zm10-10 5 5" />
                          </svg>
                        </button>
                        {bill.paused ? (
                          <button type="button" className={styles.advance} aria-label={`Resume ${bill.name}`}
                            aria-disabled={busy} disabled={account?.is_archived} title="Resume"
                            onClick={() => void change({ id: bill.id, patch: { paused: false } }, `${bill.name} resumed.`)}>
                            <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M7 4v16l13-8Z" /></svg>
                          </button>
                        ) : (
                          <button type="button" className={styles.advance} aria-label={`Mark ${bill.name} handled`}
                            aria-disabled={busy} disabled={!date || !next} title="Mark handled"
                            onClick={() => {
                              if (next) void change(
                                { id: bill.id, patch: { next_index: bill.next_index + 1 } },
                                `${bill.name} is next due ${formatDay(next)}.`,
                                { id: bill.id, patch: { next_index: originalIndex } },
                              )
                            }}>
                            <svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="m8 12 3 3 5-6" /></svg>
                          </button>
                        )}
                      </li>
                    )
                  })}
                </ul>
              </section>
            )
          )}
          <EntrySheet headingId={headingId} label={editorTitle} completeKey={complete} busy={saving}>
            <section>
              <h3 id={headingId}>{editorTitle}</h3>
              <BillEditor key={editor.revision} bill={editorBill} suggestion={editor.suggestion}
                payments={payments} checkSchedule={checkSchedule}
                accounts={data.accounts} today={today}
                onRefresh={() => {
                  setComplete(previous => previous + 1)
                  setNotice(null)
                  reload()
                }}
                busy={busy} setBusy={setSaving} handleError={handleError} onSaved={(message, removed, addedId) => {
                  setNotice({ message, focus: removed ? 'add' : addedId })
                  setFilter('All')
                  setComplete(previous => previous + 1)
                  reload()
                }} />
            </section>
          </EntrySheet>
        </>
      )}
    </div>
  )
}
